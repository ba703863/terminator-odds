import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

export class DecisionError extends Error {
  constructor(message, { status, param, code } = {}) {
    super(message);
    this.name = 'DecisionError';
    this.status = status;
    this.param = param;
    this.code = code;
  }
}

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** Turn a file path, http(s) URL or data URL into a base64 data URL (the gateway only takes data URLs). */
export async function toImageDataUrl(ref) {
  if (typeof ref !== 'string' || !ref) throw new DecisionError('Image reference must be a non-empty string');
  if (ref.startsWith('data:image/')) return ref;
  if (/^https?:\/\//i.test(ref)) {
    const res = await fetch(ref);
    if (!res.ok) throw new DecisionError(`Could not fetch image ${ref}: HTTP ${res.status}`);
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!Object.values(MIME).includes(type)) {
      throw new DecisionError(`Unsupported image type "${type || 'unknown'}" at ${ref} (png, jpeg, webp, gif)`);
    }
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
  }
  const type = MIME[extname(ref).toLowerCase()];
  if (!type) throw new DecisionError(`Unsupported image file ${ref} (png, jpg, webp, gif)`);
  return `data:${type};base64,${(await readFile(ref)).toString('base64')}`;
}

/** Build the /v1/decisions request body. */
export function buildRequest({ input, images = [], data, questions, model, zdr, fallbackModels }) {
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new DecisionError('At least one question is required');
  }
  const text = input && String(input).trim() ? String(input) : '(no additional context)';
  let body;
  if (images.length === 0 && data === undefined) {
    body = { model, input: text, questions };
  } else {
    const content = [{ type: 'input_text', text }];
    if (data !== undefined) content.push({ type: 'input_json', data });
    for (const url of images) content.push({ type: 'input_image', image_url: url, detail: 'auto' });
    body = { model, input: [{ role: 'user', content }], questions };
  }
  const gateway = {};
  if (zdr) gateway.zeroDataRetention = true;
  if (fallbackModels?.length) gateway.models = fallbackModels;
  if (Object.keys(gateway).length) body.providerOptions = { gateway };
  return body;
}

/** POST /decisions. Returns the parsed response body. */
export async function callDecisions(body, { apiKey, baseUrl, timeoutMs = 60_000, fetchImpl = fetch }) {
  if (!apiKey) {
    throw new DecisionError(
      'No AI Gateway credentials. Set AI_GATEWAY_API_KEY (or VERCEL_OIDC_TOKEN), or put it in ~/.terminator-odds/.env',
      { code: 'missing_api_key' },
    );
  }
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/decisions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new DecisionError(`Request to ${baseUrl}/decisions failed: ${err.message}`, { code: 'network_error' });
  }
  const raw = await res.text();
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new DecisionError(`Gateway returned non-JSON (HTTP ${res.status}): ${raw.slice(0, 300)}`, {
      status: res.status,
    });
  }
  if (!res.ok || json.error) {
    const e = json.error || {};
    throw new DecisionError(e.message || `Gateway error HTTP ${res.status}`, {
      status: res.status,
      param: e.param,
      code: e.code || e.type,
    });
  }
  return json;
}
