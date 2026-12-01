import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRequest } from '../src/openrouter.js';
import { choiceQuestion, normalizeAnswer, parseOption, predicateVerdict, rawQuestions, scoreQuestion } from '../src/decide.js';
import { clipKind, voiceLine } from '../src/fx.js';
import { plainText } from '../src/hud.js';
import { parseCli } from '../src/cli.js';
import { fxLevel } from '../src/config.js';

const Q = [{ name: 'odds', type: 'noul', instructions: 'q' }];

test('text-only request sends state as a plain string and questions as a map', () => {
  const body = buildRequest({ input: 'ctx', questions: Q, model: 'm/x' });
  assert.deepEqual(body, { model: 'm/x', state: 'ctx', questions: { odds: { type: 'noul', instructions: 'q' } } });
});

test('images become image_url parts in a state array; zdr goes to provider', () => {
  const body = buildRequest({ input: 'ctx', images: ['data:image/png;base64,AAA'], data: { a: 1 }, questions: Q, model: 'm/x', zdr: true });
  assert.deepEqual(body.state, ['ctx', { data: { a: 1 } }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }]);
  assert.deepEqual(body.provider, { zdr: true });
  assert.deepEqual(buildRequest({ input: 'ctx', data: { a: 1 }, questions: Q }).state, { context: 'ctx', data: { a: 1 } });
});

test('empty context still sends a non-empty state; names must be unique', () => {
  assert.equal(buildRequest({ input: '  ', questions: Q }).state, '(no additional context)');
  assert.throws(() => buildRequest({ input: 'x', questions: [...Q, ...Q] }), /Duplicate/);
});

test('raw questions accept a map or an array, and "predicate" as an alias for noul', () => {
  assert.deepEqual(rawQuestions({ a: { type: 'predicate', instructions: 'q' } }), [{ name: 'a', type: 'noul', instructions: 'q' }]);
  const [s] = rawQuestions([{ type: 'score', instructions: 'q', criteria: ['low: fine', 'high'] }]);
  assert.equal(s.name, 'q1');
  assert.deepEqual(s.labels, ['low', 'high']);
});

test('predicate verdict band', () => {
  assert.equal(predicateVerdict(0.95), 'positive');
  assert.equal(predicateVerdict(0.6), 'positive');
  assert.equal(predicateVerdict(0.5), 'uncertain');
  assert.equal(predicateVerdict(0.4), 'negative');
  assert.equal(predicateVerdict(0.35, [0.3, 0.7]), 'uncertain');
});

test('options and levels parse "value: description"', () => {
  assert.deepEqual(parseOption('billing: refunds and payments'), { value: 'billing', description: 'refunds and payments' });
  assert.deepEqual(parseOption('plain'), { value: 'plain' });
  assert.deepEqual(choiceQuestion('q', ['a', 'b: B']).criteria, { a: 'a', b: 'B' });
  assert.throws(() => scoreQuestion('q', ['only-one']));
});

test('score answers map to the nearest level', () => {
  const q = scoreQuestion('how bad', ['low', 'medium', 'high']);
  const a = normalizeAnswer({ type: 'score', score: 1.6, confidence: 0.5, probabilities: { 0: 0.1, 1: 0.3, 2: 0.6 } }, q);
  assert.equal(a.level, 'high');
  assert.equal(a.verdict, 'high');
  assert.deepEqual(a.probabilities[0], { value: '0', label: 'low', probability: 0.1 });
});

test('refusals are kept in place', () => {
  assert.equal(normalizeAnswer({ type: 'refusal' }, { name: 'x', type: 'noul', instructions: 'q' }).verdict, 'refused');
  assert.equal(normalizeAnswer({ type: 'noul', noul: 0.7 }, Q[0]).verdict, 'positive');
});

test('voice line and clip mapping', () => {
  const r = { answers: [{ type: 'predicate', probability: 0.05, verdict: 'negative' }] };
  assert.equal(voiceLine(r), 'Probability: 5 percent. Negative.');
  assert.equal(clipKind(r), 'negative');
  assert.equal(clipKind({ ...r, conflict: true }), 'uncertain');
  assert.equal(clipKind({ answers: [{ type: 'choice', choice: 'a' }] }), null);
});

test('plain HUD text shows probability and verdict', () => {
  const t = plainText({
    model: 'typesafe/jev-1.14',
    answers: [{ type: 'predicate', question: 'Will you pull the trigger?', probability: 0.05, verdict: 'negative' }],
  });
  assert.match(t, /PROBABILITY: 5\.0%/);
  assert.match(t, /VERDICT: NEGATIVE/);
  assert.doesNotMatch(t, /\x1b\[/);
});

test('--second-opinion takes an optional model id', () => {
  assert.equal(parseCli(['q', '-2', 'openai/gpt-6-luna-decisions']).values['second-model'], 'openai/gpt-6-luna-decisions');
  const p = parseCli(['-2', 'Will it rain?']);
  assert.equal(p.values['second-opinion'], true);
  assert.deepEqual(p.positionals, ['Will it rain?']);
  assert.equal(parseCli(['choose', 'q', '-o', 'a']).command, 'choose');
  assert.equal(parseCli(['q', '-2', '~typesafe/jev-latest']).values['second-model'], '~typesafe/jev-latest');
});

test('fx level: CI and env switch effects off', () => {
  assert.equal(fxLevel({}), 'on');
  assert.equal(fxLevel({ CI: 'true' }), 'off');
  assert.equal(fxLevel({ CI: 'true', TERMINATOR_ODDS_FX: 'on' }), 'on');
  assert.equal(fxLevel({ TERMINATOR_ODDS_FX: 'visual' }), 'visual');
});
