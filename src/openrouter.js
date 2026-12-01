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

// Jev reads PNG and JPEG; some other decision models also take WebP.
const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** Turn a file path, http(s) URL or data URL into a base64 data URL (decision models don't fetch URLs). */
export async function toImageDataUrl(ref) {
  if (typeof ref !== 'string' || !ref) throw new DecisionError('Image reference must be a non-empty string');
  if (ref.startsWith('data:image/')) return ref;
  if (/^https?:\/\//i.test(ref)) {
    const res = await fetch(ref);
    if (!res.ok) throw new DecisionError(`Could not fetch image ${ref}: HTTP ${res.status}`);
    const type = (res.headers.get('content-type') || '').split(';')[0].trim();
    if (!Object.values(MIME).includes(type)) {
      throw new DecisionError(`Unsupported image type "${type || 'unknown'}" at ${ref} (png, jpeg, webp)`);
    }
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
  }
  const type = MIME[extname(ref).toLowerCase()];
  if (!type) throw new DecisionError(`Unsupported image file ${ref} (png, jpg, webp)`);
  return `data:${type};base64,${(await readFile(ref)).toString('base64')}`;
}

/**
 * Build the POST /alpha/decisions body.
 * questions: [{ name, type: 'noul'|'choice'|'score', instructions, criteria }] (extra keys are dropped).
 */
export function buildRequest({ input, images = [], data, questions, model, zdr }) {
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new DecisionError('At least one question is required');
  }
  const text = input && String(input).trim() ? String(input) : '(no additional context)';
  let state;
  if (images.length === 0) state = data === undefined ? text : { context: text, data };
  else {
    state = [text];
    if (data !== undefined) state.push({ data });
    for (const url of images) state.push({ type: 'image_url', image_url: { url } });
  }
  const wire = {};
  for (const q of questions) {
    if (!q?.name) throw new DecisionError('Every question needs a name');
    if (wire[q.name]) throw new DecisionError(`Duplicate question name "${q.name}"`);
    wire[q.name] = {
      type: q.type,
      ...(q.instructions !== undefined ? { instructions: q.instructions } : {}),
      ...(q.criteria !== undefined ? { criteria: q.criteria } : {}),
    };
  }
  const body = { model, state, questions: wire };
  if (zdr) body.provider = { zdr: true };
  return body;
}

/** POST {baseUrl}/alpha/decisions. Returns the parsed response body. */
export async function callDecisions(body, { apiKey, baseUrl, timeoutMs = 60_000, fetchImpl = fetch }) {
  if (!apiKey) {
    throw new DecisionError('No OpenRouter key. Set OPENROUTER_API_KEY, or put it in ~/.terminator-odds/.env', {
      code: 'missing_api_key',
    });
  }
  const url = `${baseUrl}/alpha/decisions`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new DecisionError(`Request to ${url} failed: ${err.message}`, { code: 'network_error' });
  }
  const raw = await res.text();
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new DecisionError(`OpenRouter returned non-JSON (HTTP ${res.status}): ${raw.slice(0, 300)}`, {
      status: res.status,
    });
  }
  if (!res.ok || json.error) {
    const e = json.error || {};
    const detail = typeof e.metadata?.raw === 'string' ? `: ${e.metadata.raw.slice(0, 300)}` : '';
    throw new DecisionError(`${e.message || `OpenRouter error HTTP ${res.status}`}${detail}`, {
      status: res.status,
      param: e.param,
      code: e.code ?? e.type,
    });
  }
  return json;
}
