import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const BIN = new URL('../bin/terminator-odds.js', import.meta.url).pathname;

/**
 * Fake AI Gateway. `answer(body)` returns the answers array for a request.
 * Records every request body in `requests`.
 */
export async function fakeGateway(answer) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push({ url: req.url, auth: req.headers.authorization, body });
      if (body.model === 'bad/model') {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Model not found', type: 'invalid_request_error', param: 'model' } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model,
          answers: answer(body),
          usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 },
          provider_metadata: { gateway: { cost: '0.00000042' } },
        }),
      );
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise((r) => server.close(r)) };
}

export function cliEnv(gw, extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    AI_GATEWAY_API_KEY: 'test-key',
    TERMINATOR_ODDS_BASE_URL: gw.url,
    TERMINATOR_ODDS_HOME: mkdtempSync(join(tmpdir(), 'tod-')),
    TERMINATOR_ODDS_FX: 'off',
    ...extra,
  };
}

export function runCli(args, { env, stdin } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (c) => (stdout += c));
    p.stderr.on('data', (c) => (stderr += c));
    p.on('exit', (code) => resolve({ code, stdout, stderr }));
    if (stdin !== undefined) p.stdin.end(stdin);
    else p.stdin.end();
  });
}
