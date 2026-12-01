import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { BIN, cliEnv, fakeGateway, runCli } from './helpers.js';

let gw;
before(async () => {
  gw = await fakeGateway((body) =>
    body.questions.map((q) => {
      // The second-opinion model always disagrees, to exercise CONFLICT.
      const contrarian = body.model.startsWith('openai/');
      if (q.type === 'predicate') return { type: 'predicate', name: q.name, probability: contrarian ? 0.9 : 0.05 };
      if (q.type === 'choice')
        return {
          type: 'choice',
          name: q.name,
          choice: q.choices[1].value,
          confidence: 0.8,
          probabilities: q.choices.map((c, i) => ({ value: c.value, probability: i === 1 ? 0.8 : 0.2 / (q.choices.length - 1) })),
        };
      return {
        type: 'score',
        name: q.name,
        score: 1.2,
        confidence: 0.6,
        probabilities: q.levels.map((l, i) => ({ value: i, label: l.label, probability: 1 / q.levels.length })),
      };
    }),
  );
});
after(() => gw.close());

test('ask: JSON when piped, default model jev-1.14.0, context from stdin', async () => {
  const r = await runCli(['Will John pull the trigger?'], { env: cliEnv(gw), stdin: 'John is shaking.' });
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.verdict, 'negative');
  assert.equal(out.probability, 0.05);
  assert.equal(out.model, 'typesafe-ai/jev-1.14.0');
  const req = gw.requests.at(-1);
  assert.equal(req.url, '/v1/decisions');
  assert.equal(req.auth, 'Bearer test-key');
  assert.equal(req.body.input, 'John is shaking.');
  assert.equal(req.body.questions[0].instructions, 'Will John pull the trigger?');
});

test('--exit-code maps negative to 1', async () => {
  const r = await runCli(['q', '-c', 'ctx', '--quiet', '--exit-code'], { env: cliEnv(gw) });
  assert.equal(r.code, 1);
});

test('choose and score', async () => {
  const c = JSON.parse((await runCli(['choose', 'Which team?', '-o', 'billing', '-o', 'shipping: parcels', '-c', 'box arrived broken'], { env: cliEnv(gw) })).stdout);
  assert.equal(c.choice, 'shipping');
  assert.deepEqual(gw.requests.at(-1).body.questions[0].choices[1], { value: 'shipping', description: 'parcels' });
  const s = JSON.parse((await runCli(['score', 'How urgent?', '--levels', 'low,medium,high', '-c', 'site down'], { env: cliEnv(gw) })).stdout);
  assert.equal(s.level, 'medium');
});

test('images are sent as data URLs', async () => {
  const img = join(tmpdir(), `tod-${process.pid}.png`);
  writeFileSync(img, Buffer.from('89504e470d0a1a0a', 'hex'));
  const r = await runCli(['Is there an error dialog?', '-i', img, '-c', 'screenshot'], { env: cliEnv(gw) });
  assert.equal(r.code, 0, r.stderr);
  const part = gw.requests.at(-1).body.input[0].content[1];
  assert.equal(part.type, 'input_image');
  assert.match(part.image_url, /^data:image\/png;base64,/);
});

test('second opinion reports conflict', async () => {
  const out = JSON.parse((await runCli(['q', '-c', 'ctx', '-2'], { env: cliEnv(gw) })).stdout);
  assert.equal(out.conflict, true);
  assert.equal(out.second_opinion.model, 'openai/gpt-6-luna-decisions');
});

test('gateway errors exit 2 with a JSON error', async () => {
  const r = await runCli(['q', '-c', 'ctx', '-m', 'bad/model'], { env: cliEnv(gw) });
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(r.stdout).error.message, 'Model not found');
});

test('missing key is a clear error', async () => {
  const env = cliEnv(gw);
  delete env.AI_GATEWAY_API_KEY;
  const r = await runCli(['q', '-c', 'ctx'], { env });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /AI_GATEWAY_API_KEY/);
});

test('text format', async () => {
  const r = await runCli(['Will it work?', '-c', 'ctx', '--text'], { env: cliEnv(gw) });
  assert.match(r.stdout, /VERDICT: NEGATIVE/);
});

test('MCP server: initialize, list, call', async () => {
  const p = spawn(process.execPath, [BIN, 'mcp'], { env: cliEnv(gw), stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [];
  let buf = '';
  const waiters = [];
  p.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
      waiters.shift()?.();
    }
  });
  const next = () => (lines.length ? Promise.resolve(lines.shift()) : new Promise((r) => waiters.push(() => r(lines.shift()))));
  const send = (m) => p.stdin.write(`${JSON.stringify(m)}\n`);

  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
  const init = await next();
  assert.equal(init.result.serverInfo.name, 'terminator-odds');
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const list = await next();
  assert.deepEqual(list.result.tools.map((t) => t.name), ['odds', 'choose', 'score', 'decide']);
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'odds', arguments: { question: 'Will it rain?', context: 'clear sky' } } });
  const call = await next();
  assert.equal(call.result.isError, false);
  assert.equal(call.result.structuredContent.verdict, 'negative');
  assert.match(call.result.content[0].text, /VERDICT: NEGATIVE/);
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'score', arguments: { question: 'q', levels: ['only'] } } });
  assert.equal((await next()).result.isError, true);
  p.stdin.end();
  await new Promise((r) => p.on('exit', r));
});
