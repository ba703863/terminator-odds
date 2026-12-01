import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { BIN, cliEnv, fakeOpenRouter, runCli } from './helpers.js';

let gw;
before(async () => {
  gw = await fakeOpenRouter((body) =>
    Object.fromEntries(
      Object.entries(body.questions).map(([name, q]) => {
        // The second-opinion model always disagrees, to exercise CONFLICT.
        const contrarian = body.model.startsWith('openai/');
        if (q.type === 'noul') return [name, { type: 'noul', noul: contrarian ? 0.9 : 0.05 }];
        if (q.type === 'choice') {
          const keys = Object.keys(q.criteria);
          return [name, {
            type: 'choice',
            choice: keys[1],
            confidence: 0.8,
            probabilities: Object.fromEntries(keys.map((k, i) => [k, i === 1 ? 0.8 : 0.2 / (keys.length - 1)])),
          }];
        }
        return [name, {
          type: 'score',
          score: 1.2,
          confidence: 0.6,
          legend: Object.fromEntries(q.criteria.map((c, i) => [String(i), c])),
          probabilities: Object.fromEntries(q.criteria.map((c, i) => [String(i), 1 / q.criteria.length])),
        }];
      }),
    ),
  );
});
after(() => gw.close());

test('ask: JSON when piped, default model jev-1.14, context from stdin', async () => {
  const r = await runCli(['Will John pull the trigger?'], { env: cliEnv(gw), stdin: 'John is shaking.' });
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.verdict, 'negative');
  assert.equal(out.probability, 0.05);
  assert.equal(out.model, 'typesafe/jev-1.14');
  assert.equal(out.cost, 0.00000042);
  const req = gw.requests.at(-1);
  assert.equal(req.url, '/api/alpha/decisions');
  assert.equal(req.auth, 'Bearer test-key');
  assert.equal(req.body.state, 'John is shaking.');
  assert.deepEqual(req.body.questions, { odds: { type: 'noul', instructions: 'Will John pull the trigger?' } });
});

test('--exit-code maps negative to 1', async () => {
  const r = await runCli(['q', '-c', 'ctx', '--quiet', '--exit-code'], { env: cliEnv(gw) });
  assert.equal(r.code, 1);
});

test('choose and score', async () => {
  const c = JSON.parse((await runCli(['choose', 'Which team?', '-o', 'billing', '-o', 'shipping: parcels', '-c', 'box arrived broken'], { env: cliEnv(gw) })).stdout);
  assert.equal(c.choice, 'shipping');
  assert.deepEqual(gw.requests.at(-1).body.questions.choice.criteria, { billing: 'billing', shipping: 'parcels' });
  assert.deepEqual(c.probabilities[1], { value: 'shipping', probability: 0.8 });
  const s = JSON.parse((await runCli(['score', 'How urgent?', '--levels', 'low,medium,high', '-c', 'site down'], { env: cliEnv(gw) })).stdout);
  assert.equal(s.level, 'medium');
  assert.deepEqual(gw.requests.at(-1).body.questions.score.criteria, ['low', 'medium', 'high']);
  assert.equal(s.probabilities[2].label, 'high');
});

test('images are sent as data URLs', async () => {
  const img = join(tmpdir(), `tod-${process.pid}.png`);
  writeFileSync(img, Buffer.from('89504e470d0a1a0a', 'hex'));
  const r = await runCli(['Is there an error dialog?', '-i', img, '-c', 'screenshot'], { env: cliEnv(gw) });
  assert.equal(r.code, 0, r.stderr);
  const { state } = gw.requests.at(-1).body;
  assert.equal(state[0], 'screenshot');
  assert.equal(state[1].type, 'image_url');
  assert.match(state[1].image_url.url, /^data:image\/png;base64,/);
});

test('second opinion reports conflict', async () => {
  const out = JSON.parse((await runCli(['q', '-c', 'ctx', '-2'], { env: cliEnv(gw) })).stdout);
  assert.equal(out.conflict, true);
  assert.equal(out.second_opinion.model, 'openai/gpt-6-luna-decisions');
});

test('API errors exit 2 with a JSON error', async () => {
  const r = await runCli(['q', '-c', 'ctx', '-m', 'bad/model'], { env: cliEnv(gw) });
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(r.stdout).error.message, 'Model not found');
});

test('missing key is a clear error', async () => {
  const env = cliEnv(gw);
  delete env.OPENROUTER_API_KEY;
  const r = await runCli(['q', '-c', 'ctx'], { env });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /OPENROUTER_API_KEY/);
});

test('batch file takes an OpenRouter questions map', async () => {
  const f = join(tmpdir(), `tod-batch-${process.pid}.json`);
  writeFileSync(f, JSON.stringify({
    input: 'box arrived crushed, refund please',
    questions: {
      refund: { type: 'predicate', instructions: 'Refund request?' },
      queue: { type: 'choice', instructions: 'Which queue?', criteria: { billing: 'money', shipping: 'parcels' } },
    },
  }));
  const out = JSON.parse((await runCli(['batch', f], { env: cliEnv(gw) })).stdout);
  assert.deepEqual(out.verdict, ['negative', 'shipping']);
  assert.equal(gw.requests.at(-1).body.questions.refund.type, 'noul');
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
