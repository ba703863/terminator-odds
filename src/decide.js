import { DEFAULT_BAND } from './config.js';
import { buildRequest, callDecisions, DecisionError, toImageDataUrl } from './gateway.js';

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
  return { type: 'predicate', name, instructions };
}

export function choiceQuestion(instructions, options, name = 'choice') {
  const choices = options.map(parseOption);
  if (choices.length < 1) throw new DecisionError('choose needs at least one option');
  return { type: 'choice', name, instructions, choices };
}

export function scoreQuestion(instructions, levels, name = 'score') {
  const parsed = levels.map(parseLevel);
  if (parsed.length < 2 || parsed.length > 10) throw new DecisionError('score needs 2 to 10 levels');
  return { type: 'score', name, instructions, levels: parsed };
}

export function predicateVerdict(p, band = DEFAULT_BAND) {
  if (typeof p !== 'number' || Number.isNaN(p)) return UNCERTAIN;
  if (p >= band[1]) return POSITIVE;
  if (p <= band[0]) return NEGATIVE;
  return UNCERTAIN;
}

/** Normalize one gateway answer against the question that produced it. */
export function normalizeAnswer(answer, question, band = DEFAULT_BAND) {
  const base = { name: answer?.name ?? question?.name ?? null, type: answer?.type, question: question?.instructions };
  switch (answer?.type) {
    case 'predicate':
      return { ...base, probability: answer.probability, verdict: predicateVerdict(answer.probability, band) };
    case 'choice':
      return {
        ...base,
        verdict: answer.choice,
        choice: answer.choice,
        confidence: answer.confidence ?? null,
        probabilities: answer.probabilities ?? null,
      };
    case 'score': {
      const levels = question?.levels || [];
      const idx = Math.min(Math.max(Math.round(answer.score), 0), Math.max(levels.length - 1, 0));
      const level = levels[idx]?.label ?? null;
      return {
        ...base,
        verdict: level,
        score: answer.score,
        level,
        confidence: answer.confidence ?? null,
        probabilities: answer.probabilities ?? null,
      };
    }
    case 'refusal':
      return { ...base, verdict: 'refused' };
    default:
      return { ...base, verdict: null, raw: answer };
  }
}

function costOf(resp) {
  const c = resp?.provider_metadata?.gateway?.cost;
  return c === undefined ? null : c;
}

async function runOne(model, { input, images, data, questions, zdr, band, config, fetchImpl }) {
  const body = buildRequest({ input, images, data, questions, model, zdr });
  const resp = await callDecisions(body, { apiKey: config.apiKey, baseUrl: config.baseUrl, fetchImpl });
  const answers = (resp.answers || []).map((a, i) => normalizeAnswer(a, questions[i], band));
  return { model: resp.model || model, answers, usage: resp.usage ?? null, cost: costOf(resp), raw: resp };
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
