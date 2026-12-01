// Minimal MCP server (JSON-RPC 2.0 over newline-delimited stdio). No dependencies.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { choiceQuestion, decide, predicateQuestion, rawQuestions, scoreQuestion } from './decide.js';
import { launchFx } from './fx.js';
import { plainText } from './hud.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const contextProps = {
  context: {
    type: 'string',
    description:
      'Everything the decision depends on: the situation, diff, log, ticket, plan, conversation excerpt. Be complete; the model sees nothing else.',
  },
  images: {
    type: 'array',
    items: { type: 'string' },
    maxItems: 8,
    description: 'Optional images: local file paths, http(s) URLs or data URLs (png or jpeg for Jev; webp for some other models).',
  },
  data: { type: 'object', description: 'Optional structured JSON input asked about along with the context.' },
  model: { type: 'string', description: 'OpenRouter decisions model id. Default typesafe/jev-1.14.' },
  second_opinion: {
    type: ['boolean', 'string'],
    description: 'Also ask a second model (true = openai/gpt-6-luna-decisions, or a model id). Reports conflict when they disagree.',
  },
  zero_data_retention: { type: 'boolean', description: 'Route only to zero-data-retention providers (sensitive input).' },
  fx: { type: 'boolean', description: 'Play the voice and movie clip for the human. Default follows TERMINATOR_ODDS_FX.' },
};

export const TOOLS = [
  {
    name: 'odds',
    description:
      'Calibrated probability that a yes/no statement is true, from a decision model. Use for gates and judgment calls: "Does this diff change public API behavior?", "Is this log a real outage?", "Is the user asking for a refund?". Returns probability (0-1) and verdict positive / negative / uncertain (uncertain inside 0.4-0.6 by default). Cheaper and better calibrated than asking an LLM for a number.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'A yes/no question or statement, e.g. "Will this migration lock the users table?"' },
        ...contextProps,
        uncertain_band: {
          type: 'array',
          items: { type: 'number' },
          minItems: 2,
          maxItems: 2,
          description: 'Probabilities inside [lo, hi] are reported as uncertain. Default [0.4, 0.6].',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'choose',
    description:
      'Pick exactly one option with a probability for every option. Use for routing and classification: which team owns a ticket, which of several fixes is safest, which reply fits.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        options: {
          type: 'array',
          minItems: 1,
          maxItems: 255,
          items: {
            anyOf: [
              { type: 'string' },
              { type: 'object', properties: { value: { type: 'string' }, description: { type: 'string' } }, required: ['value'] },
            ],
          },
          description: 'Options as strings or {value, description}.',
        },
        ...contextProps,
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'score',
    description:
      'Rate on an ordered scale (2-10 levels, lowest first) with a probability per level. Use for severity, urgency, risk, quality. score is the probability-weighted level index starting at 0.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string' },
        levels: {
          type: 'array',
          minItems: 2,
          maxItems: 10,
          items: {
            anyOf: [
              { type: 'string' },
              { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] },
            ],
          },
          description: 'Levels from lowest to highest, e.g. ["low","medium","high"].',
        },
        ...contextProps,
      },
      required: ['question', 'levels'],
    },
  },
  {
    name: 'decide',
    description:
      'Ask several typed questions about the same context in one call. questions is a map keyed by name, in OpenRouter Decisions shape: {"is_bug": {"type": "noul", "instructions": "..."}, "team": {"type": "choice", "instructions": "...", "criteria": {"payments": "description", "frontend": "description"}}, "urgency": {"type": "score", "instructions": "...", "criteria": ["low", "medium", "high"]}}. noul = yes/no probability. Answers come back in the same order.',
    inputSchema: {
      type: 'object',
      properties: {
        questions: { type: 'object', additionalProperties: { type: 'object' } },
        ...contextProps,
      },
      required: ['questions'],
    },
  },
];

const asLevel = (l) => (typeof l === 'string' ? l : `${l.label}${l.description ? `: ${l.description}` : ''}`);

export async function callTool(name, args, config, deps = {}) {
  const { decideImpl = decide, launch = launchFx } = deps;
  const common = {
    config,
    input: args.context,
    images: args.images || [],
    data: args.data,
    model: args.model,
    zdr: args.zero_data_retention,
    secondModel: args.second_opinion ? (typeof args.second_opinion === 'string' ? args.second_opinion : config.secondModel) : undefined,
  };
  let questions;
  if (name === 'odds') questions = [predicateQuestion(args.question)];
  else if (name === 'choose') questions = [choiceQuestion(args.question, args.options || [])];
  else if (name === 'score') questions = [scoreQuestion(args.question, (args.levels || []).map(asLevel))];
  else if (name === 'decide') questions = rawQuestions(args.questions);
  else throw new Error(`Unknown tool ${name}`);

  if (!common.input && name !== 'decide') common.input = args.question;
  const result = await decideImpl({ ...common, questions, band: args.uncertain_band });
  const fx = args.fx ?? config.fx === 'on';
  if (fx) launch(result, config);
  return result;
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

export async function handle(msg, config, deps) {
  const { id, method, params = {} } = msg;
  const reply = (result) => (id === undefined ? undefined : { jsonrpc: '2.0', id, result });
  const fail = (code, message) => (id === undefined ? undefined : { jsonrpc: '2.0', id, error: { code, message } });

  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'terminator-odds', version: VERSION },
        instructions:
          'Decision tools backed by calibrated decision models. Put all relevant context in `context`; ask one crisp question. Use odds for yes/no, choose for routing, score for severity.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      try {
        const result = await callTool(params.name, params.arguments || {}, config, deps);
        return reply({
          content: [{ type: 'text', text: `${plainText(result)}\n\n${JSON.stringify(result)}` }],
          structuredContent: result,
          isError: false,
        });
      } catch (err) {
        return reply({ content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true });
      }
    }
    default:
      if (method?.startsWith('notifications/')) return undefined;
      return fail(-32601, `Method not found: ${method}`);
  }
}

export function serveMcp(config) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin });
    rl.on('line', async (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      const out = await handle(msg, config);
      if (out) send(out);
    });
    rl.on('close', resolve);
  });
}
