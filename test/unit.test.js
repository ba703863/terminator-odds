import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRequest } from '../src/gateway.js';
import { choiceQuestion, normalizeAnswer, parseOption, predicateVerdict, scoreQuestion } from '../src/decide.js';
import { clipKind, voiceLine } from '../src/fx.js';
import { plainText } from '../src/hud.js';
import { parseCli } from '../src/cli.js';
import { fxLevel } from '../src/config.js';

test('text-only request uses a plain string input', () => {
  const body = buildRequest({ input: 'ctx', questions: [{ type: 'predicate', instructions: 'q' }], model: 'm/x' });
  assert.deepEqual(body, { model: 'm/x', input: 'ctx', questions: [{ type: 'predicate', instructions: 'q' }] });
});

test('images and data become content parts; zdr goes to providerOptions', () => {
  const body = buildRequest({
    input: 'ctx',
    images: ['data:image/png;base64,AAA'],
    data: { a: 1 },
    questions: [{ type: 'predicate', instructions: 'q' }],
    model: 'm/x',
    zdr: true,
  });
  assert.deepEqual(body.input[0].content, [
    { type: 'input_text', text: 'ctx' },
    { type: 'input_json', data: { a: 1 } },
    { type: 'input_image', image_url: 'data:image/png;base64,AAA', detail: 'auto' },
  ]);
  assert.deepEqual(body.providerOptions, { gateway: { zeroDataRetention: true } });
});

test('empty context still sends a non-empty input', () => {
  assert.equal(buildRequest({ input: '  ', questions: [{ type: 'predicate', instructions: 'q' }] }).input, '(no additional context)');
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
  assert.deepEqual(choiceQuestion('q', ['a', 'b: B']).choices, [{ value: 'a' }, { value: 'b', description: 'B' }]);
  assert.throws(() => scoreQuestion('q', ['only-one']));
});

test('score answers map to the nearest level', () => {
  const q = scoreQuestion('how bad', ['low', 'medium', 'high']);
  const a = normalizeAnswer({ type: 'score', name: 'score', score: 1.6, confidence: 0.5, probabilities: [] }, q);
  assert.equal(a.level, 'high');
  assert.equal(a.verdict, 'high');
});

test('refusals are kept in place', () => {
  assert.equal(normalizeAnswer({ type: 'refusal', name: 'x' }, { instructions: 'q' }).verdict, 'refused');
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
    model: 'typesafe-ai/jev-1.14.0',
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
});

test('fx level: CI and env switch effects off', () => {
  assert.equal(fxLevel({}), 'on');
  assert.equal(fxLevel({ CI: 'true' }), 'off');
  assert.equal(fxLevel({ CI: 'true', TERMINATOR_ODDS_FX: 'on' }), 'on');
  assert.equal(fxLevel({ TERMINATOR_ODDS_FX: 'visual' }), 'visual');
});
