import { DEFAULT_BAND } from './config.js';
import { buildRequest, callDecisions, DecisionError, toImageDataUrl } from './openrouter.js';

export const POSITIVE = 'positive';
export const NEGATIVE = 'negative';
export const UNCERTAIN = 'uncertain';

/** "a", "a: description" or {value, description} -> {value, description?} */
export function parseOption(opt) {
  if (opt && typeof opt === 'object') return { value: opt.value, ...(opt.description ? { description: opt.description } : {}) };
  const s = String(opt);
  const i = s.indexOf(':');
  if (i > 0 && s.slice(i + 1).trim()) return { value: s.slice(0, i).trim(), description: s.slice(i + 1).trim() };
  return { value: s.trim() };
}

export function parseLevel(level) {
  const { value, description } = parseOption(level);
  return { label: String(value), ...(description ? { description } : {}) };
}

export function predicateQuestion(instructions, name = 'odds') {
  return { name, type: 'noul', instructions };
}

export function choiceQuestion(instructions, options, name = 'choice') {
  const choices = options.map(parseOption);
  if (choices.length < 1) throw new DecisionError('choose needs at least one option');
  const criteria = {};
  for (const c of choices) criteria[c.value] = c.description || c.value;
  return { name, type: 'choice', instructions, criteria };
}

export function scoreQuestion(instructions, levels, name = 'score') {
  const parsed = levels.map(parseLevel);
  if (parsed.length < 2 || parsed.length > 10) throw new DecisionError('score needs 2 to 10 levels');
  return {
    name,
    type: 'score',
    instructions,
    criteria: parsed.map((l) => (l.description ? `${l.label}: ${l.description}` : l.label)),
    labels: parsed.map((l) => l.label),
  };
}

const TYPE_ALIASES = { predicate: 'noul', yesno: 'noul', boolean: 'noul' };

/**
 * Raw questions from a batch file or the MCP decide tool, in OpenRouter's shape:
 * a map { name: { type, instructions, criteria } } or an array of { name, type, instructions, criteria }.
 * "predicate" is accepted as an alias for "noul".
 */
export function rawQuestions(questions) {
  const list = Array.isArray(questions)
    ? questions.map((q, i) => ({ ...q, name: q?.name ?? `q${i + 1}` }))
    : Object.entries(questions || {}).map(([name, q]) => ({ ...q, name }));
  if (!list.length) throw new DecisionError('At least one question is required');
  return list.map((q) => {
    const type = TYPE_ALIASES[q.type] || q.type;
    const out = { name: q.name, type, instructions: q.instructions };
    if (q.criteria !== undefined) out.criteria = q.criteria;
    if (type === 'score' && Array.isArray(q.criteria)) {
      out.labels = q.criteria.map((c) => (typeof c === 'string' ? c.split(':')[0].trim() : JSON.stringify(c)));
    }
    return out;
  });
}

export function predicateVerdict(p, band = DEFAULT_BAND) {
  if (typeof p !== 'number' || Number.isNaN(p)) return UNCERTAIN;
  if (p >= band[1]) return POSITIVE;
  if (p <= band[0]) return NEGATIVE;
  return UNCERTAIN;
}

/** Turn { key: p } into [{ value, probability }] (the order the provider sent). */
function probList(probs, label) {
  if (!probs || typeof probs !== 'object') return null;
  if (Array.isArray(probs)) return probs;
  return Object.entries(probs).map(([value, probability]) => ({ value, ...(label ? { label: label(value) } : {}), probability }));
}

/** Normalize one OpenRouter answer against the question that produced it. */
export function normalizeAnswer(answer, question, band = DEFAULT_BAND) {
  const base = { name: question?.name ?? null, question: question?.instructions };
  switch (answer?.type) {
    case 'noul':
      return {
        ...base,
        type: 'predicate',
        probability: answer.noul,
        verdict: predicateVerdict(answer.noul, band),
        ...(answer.confidence !== undefined ? { confidence: answer.confidence } : {}),
      };
    case 'choice':
      return {
        ...base,
        type: 'choice',
        verdict: answer.choice,
        choice: answer.choice,
        confidence: answer.confidence ?? null,
        probabilities: probList(answer.probabilities),
      };
    case 'score': {
      const labels = question?.labels || Object.values(answer.legend || {}).map(String);
      const labelAt = (i) => labels[Number(i)] ?? answer.legend?.[i] ?? String(i);
      const idx = Math.min(Math.max(Math.round(answer.score), 0), Math.max(labels.length - 1, 0));
      const level = labels.length ? labelAt(idx) : null;
      return {
        ...base,
        type: 'score',
        verdict: level,
        score: answer.score,
        level,
        confidence: answer.confidence ?? null,
        probabilities: probList(answer.probabilities, labelAt),
      };
    }
    case 'refusal':
      return { ...base, type: question?.type === 'noul' ? 'predicate' : question?.type, verdict: 'refused' };
    default:
      return { ...base, type: answer?.type ?? null, verdict: null, raw: answer ?? null };
  }
}

async function runOne(model, { input, images, data, questions, zdr, band, config, fetchImpl }) {
  const body = buildRequest({ input, images, data, questions, model, zdr });
  const resp = await callDecisions(body, { apiKey: config.apiKey, baseUrl: config.baseUrl, fetchImpl });
  const answers = questions.map((q) => normalizeAnswer(resp.answers?.[q.name], q, band));
  const u = resp.usage;
  return {
    model: resp.model || model,
    provider: resp.provider ?? null,
    answers,
    usage: u ? { input_tokens: u.input_tokens ?? null, output_tokens: u.output_tokens ?? null } : null,
    cost: u?.cost ?? null,
    raw: resp,
  };
}

/**
 * Ask decision questions about one input.
 * opts: { input, images[], data, questions[], model, secondModel, zdr, band, config, fetchImpl, includeRaw }
 */
export async function decide(opts) {
  const { config, secondModel, includeRaw = false } = opts;
  const band = opts.band || DEFAULT_BAND;
  const images = await Promise.all((opts.images || []).map(toImageDataUrl));
  const shared = { ...opts, images, band, config };
  const model = opts.model || config.model;

  const [primary, second] = await Promise.all([
    runOne(model, shared),
    secondModel ? runOne(secondModel, shared).catch((err) => ({ model: secondModel, error: err.message })) : null,
  ]);

  const result = {
    model: primary.model,
    provider: primary.provider,
    ...(primary.answers.length === 1 ? primary.answers[0] : {}),
    answers: primary.answers,
    usage: primary.usage,
    cost: primary.cost,
  };
  if (primary.answers.length > 1) result.verdict = primary.answers.map((a) => a.verdict);

  if (second) {
    const conflict = second.error
      ? null
      : second.answers.some((a, i) => String(a.verdict) !== String(primary.answers[i]?.verdict));
    result.second_opinion = second.error
      ? { model: second.model, error: second.error }
      : { model: second.model, answers: second.answers, cost: second.cost };
    result.conflict = conflict;
  }
  if (includeRaw) result.raw = primary.raw;
  return result;
}
