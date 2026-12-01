import { fstatSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { resolveConfig } from './config.js';
import { choiceQuestion, decide, NEGATIVE, POSITIVE, predicateQuestion, rawQuestions, scoreQuestion, UNCERTAIN } from './decide.js';
import { launchFx, pickClip, which } from './fx.js';
import { plainText, renderHud } from './hud.js';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `terminator-odds ${VERSION} — calibrated decisions with a cyborg attitude

Usage
  terminator-odds [ask] "<yes/no question>" [options]   probability + POSITIVE / NEGATIVE
  terminator-odds choose "<question>" -o <opt> -o <opt>   pick one option (opt = "value" or "value: description")
  terminator-odds score "<question>" -l low -l mid -l high   rate on an ordered scale (2-10 levels)
  terminator-odds batch <file.json | ->                 several questions about one input
  terminator-odds mcp                                   run as an MCP server on stdio
  terminator-odds demo [positive|negative|uncertain]    play the show with a fake result (no API call)
  terminator-odds doctor                                check keys, players and clips

Context (what the question is about)
  -c, --context <text|@file|->   text, a file, or - for stdin (piped stdin is read automatically)
  -i, --image <path|url>         image input, repeatable (Jev 1.14 reads png and jpeg)
  -d, --data <json|@file>        structured JSON input

Model
  -m, --model <id>               any OpenRouter decisions model; default ${'$'}TERMINATOR_ODDS_MODEL or typesafe/jev-1.14
  -2, --second-opinion [id]      also ask another model (default openai/gpt-6-luna-decisions), flag CONFLICT
      --uncertain <lo,hi>        predicate band reported as INSUFFICIENT DATA (default 0.4,0.6)
      --zdr                      zero data retention providers only

Output
  -q, --quiet                    agent mode: JSON, no animation, no sound, no clips
      --json                     JSON output (default when stdout is not a terminal)
      --text                     plain text output
      --no-anim                  HUD without animation
      --no-sound                 no voice and no clips
      --no-voice / --no-clip     turn off one of them
      --exit-code                exit 0 positive, 1 negative, 3 insufficient data (2 = error)
  -h, --help / -v, --version

Env: OPENROUTER_API_KEY (required), ELEVENLABS_API_KEY (voice), TERMINATOR_ODDS_FX=off|visual|on, CI=1 turns fx off.
Clips: put positive*.mp4 / negative*.mp4 / uncertain*.mp4 in ~/.terminator-odds/clips/.`;

const OPTIONS = {
  context: { type: 'string', short: 'c' },
  image: { type: 'string', short: 'i', multiple: true },
  data: { type: 'string', short: 'd' },
  option: { type: 'string', short: 'o', multiple: true },
  options: { type: 'string' },
  level: { type: 'string', short: 'l', multiple: true },
  levels: { type: 'string' },
  model: { type: 'string', short: 'm' },
  'second-opinion': { type: 'boolean', short: '2' },
  'second-model': { type: 'string' },
  uncertain: { type: 'string' },
  zdr: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  json: { type: 'boolean' },
  text: { type: 'boolean' },
  'no-anim': { type: 'boolean' },
  'no-sound': { type: 'boolean' },
  'no-voice': { type: 'boolean' },
  'no-clip': { type: 'boolean' },
  'exit-code': { type: 'boolean' },
  raw: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
};

const COMMANDS = new Set(['ask', 'choose', 'score', 'batch', 'mcp', 'demo', 'doctor', 'help']);

export function parseCli(argv) {
  // "--second-opinion <model>" : allow an optional value without breaking "-2 <question>".
  const args = [...argv];
  const i = args.findIndex((a) => a === '--second-opinion' || a === '-2');
  let secondModel;
  if (i >= 0 && args[i + 1] && /^~?[a-z0-9-]+\/[\w.:-]+$/.test(args[i + 1])) {
    secondModel = args.splice(i + 1, 1)[0];
  }
  const { values, positionals } = parseArgs({ args, options: OPTIONS, allowPositionals: true });
  if (secondModel) values['second-model'] = secondModel;
  let command = 'ask';
  if (positionals.length && COMMANDS.has(positionals[0])) command = positionals.shift();
  return { command, values, positionals };
}

function stdinHasData() {
  try {
    const st = fstatSync(0);
    return st.isFIFO() || st.isFile() || st.isSocket();
  } catch {
    return false;
  }
}

/** Read stdin. With waitFirstByteMs, give up if nothing arrives (agent shells keep stdin open). */
function readStdin(waitFirstByteMs) {
  return new Promise((resolve) => {
    const chunks = [];
    let timer;
    if (waitFirstByteMs) timer = setTimeout(() => { process.stdin.pause(); resolve(''); }, waitFirstByteMs);
    process.stdin.on('data', (c) => { clearTimeout(timer); chunks.push(c); });
    process.stdin.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks).toString('utf8')); });
    process.stdin.on('error', () => { clearTimeout(timer); resolve(''); });
  });
}

async function textArg(v) {
  if (v === undefined) return undefined;
  if (v === '-') return readStdin();
  if (v.startsWith('@')) return readFile(v.slice(1), 'utf8');
  return v;
}

async function jsonArg(v, what) {
  const t = await textArg(v);
  if (t === undefined) return undefined;
  try {
    return JSON.parse(t);
  } catch (err) {
    throw new Error(`${what} is not valid JSON: ${err.message}`);
  }
}

function parseBand(s) {
  if (!s) return undefined;
  const [lo, hi] = s.split(',').map(Number);
  if (!(lo >= 0 && hi <= 1 && lo <= hi)) throw new Error('--uncertain must look like 0.4,0.6');
  return [lo, hi];
}

function listArg(many, csv) {
  return [...(many || []), ...(csv ? csv.split(',').map((s) => s.trim()).filter(Boolean) : [])];
}

function exitCodeFor(result) {
  const v = result.answers?.[0]?.verdict;
  if (v === POSITIVE) return 0;
  if (v === NEGATIVE) return 1;
  if (v === UNCERTAIN) return 3;
  return 0;
}

async function emit(result, values, config) {
  const quiet = values.quiet || config.fx === 'off';
  const tty = process.stdout.isTTY;
  const format = values.json || values.quiet ? 'json' : values.text ? 'text' : tty ? 'hud' : 'json';

  const sound = !quiet && config.fx === 'on' && !values['no-sound'];
  if (sound) launchFx(result, config, { voice: !values['no-voice'], clip: !values['no-clip'] });

  if (format === 'json') process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else if (format === 'text') process.stdout.write(`${plainText(result)}\n`);
  else await renderHud(result, { animate: !values['no-anim'] && config.fx !== 'off', color: !process.env.NO_COLOR });
}

async function gatherInput(values, positionalsRest) {
  let context = await textArg(values.context);
  if (context === undefined && stdinHasData()) context = await readStdin(1500);
  if (context === undefined && positionalsRest.length) context = positionalsRest.join(' ');
  return context;
}

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseCli(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${HELP}\n`);
    return 2;
  }
  const { command, values, positionals } = parsed;
  if (values.version) return process.stdout.write(`${VERSION}\n`), 0;
  if (values.help || command === 'help' || (command === 'ask' && !positionals.length)) {
    process.stdout.write(`${HELP}\n`);
    return values.help || command === 'help' ? 0 : 2;
  }

  const config = resolveConfig();
  if (values.quiet) config.fx = 'off';

  try {
    if (command === 'mcp') {
      const { serveMcp } = await import('./mcp.js');
      await serveMcp(config);
      return 0;
    }
    if (command === 'doctor') return doctor(config);
    if (command === 'demo') {
      const kind = positionals[0] || NEGATIVE;
      const p = kind === POSITIVE ? 0.95 : kind === UNCERTAIN ? 0.5 : 0.05;
      const result = {
        model: 'demo (no API call)',
        type: 'predicate',
        question: positionals[1] || 'Will you pull the trigger?',
        probability: p,
        verdict: kind,
        answers: [{ name: 'odds', type: 'predicate', question: positionals[1] || 'Will you pull the trigger?', probability: p, verdict: kind }],
        usage: null,
        cost: null,
      };
      await emit(result, values, config);
      return 0;
    }

    const common = {
      config,
      model: values.model,
      secondModel: values['second-opinion'] || values['second-model'] ? values['second-model'] || config.secondModel : undefined,
      zdr: values.zdr,
      band: parseBand(values.uncertain),
      images: values.image || [],
      data: await jsonArg(values.data, '--data'),
      includeRaw: values.raw,
    };

    let result;
    if (command === 'batch') {
      const src = positionals[0] || '-';
      // A bare path reads the file; "-" reads stdin; inline JSON and @file also work.
      const spec = await jsonArg(src === '-' || /^[@{[]/.test(src) ? src : `@${src}`, 'batch file');
      const req = Array.isArray(spec) || !spec?.questions ? { questions: spec } : spec;
      result = await decide({
        ...common,
        input: req.input ?? (await textArg(values.context)),
        images: [...common.images, ...(req.images || [])],
        data: common.data ?? req.data,
        model: common.model || req.model,
        questions: rawQuestions(req.questions),
      });
    } else {
      const [question, ...rest] = positionals;
      if (!question) throw new Error(`${command} needs a question`);
      const input = (await gatherInput(values, rest)) ?? question;
      let q;
      if (command === 'choose') q = choiceQuestion(question, listArg(values.option, values.options));
      else if (command === 'score') q = scoreQuestion(question, listArg(values.level, values.levels));
      else q = predicateQuestion(question);
      result = await decide({ ...common, input, questions: [q] });
    }

    await emit(result, values, config);
    return values['exit-code'] ? exitCodeFor(result) : 0;
  } catch (err) {
    if (values.quiet || values.json || !process.stdout.isTTY) {
      process.stdout.write(`${JSON.stringify({ error: { message: err.message, code: err.code ?? null, status: err.status ?? null, param: err.param ?? null } })}\n`);
    }
    process.stderr.write(`terminator-odds: ${err.message}\n`);
    return 2;
  }
}

function doctor(config) {
  const ok = (b) => (b ? 'ok ' : '-- ');
  const lines = [
    `${ok(config.apiKey)} OpenRouter key (OPENROUTER_API_KEY)`,
    `    model ${config.model}, second opinion ${config.secondModel}, base ${config.baseUrl}`,
    `${ok(config.elevenLabsKey)} ElevenLabs key (voice; falls back to the system voice)`,
    `${ok(which('ffplay') || which('mpv'))} video player (ffplay or mpv) for clips`,
    `${ok(process.platform === 'darwin' || which('ffplay') || which('paplay'))} audio player`,
  ];
  for (const k of [POSITIVE, NEGATIVE, UNCERTAIN]) {
    const f = pickClip(config.clipsDir, k);
    lines.push(`${ok(f)} ${k} clip ${f || `(none: add ${config.clipsDir}/${k}.mp4)`}`);
  }
  lines.push(`    effects: ${config.fx} (TERMINATOR_ODDS_FX)`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return config.apiKey ? 0 : 2;
}
