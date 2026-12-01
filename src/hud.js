import { NEGATIVE, POSITIVE, UNCERTAIN } from './decide.js';

const ESC = '\x1b[';
const paint = (on) => ({
  red: (s) => (on ? `${ESC}31m${s}${ESC}0m` : s),
  bright: (s) => (on ? `${ESC}1;91m${s}${ESC}0m` : s),
  dim: (s) => (on ? `${ESC}2;31m${s}${ESC}0m` : s),
  inverse: (s) => (on ? `${ESC}1;97;41m${s}${ESC}0m` : s),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function verdictLabel(verdict) {
  if (verdict === POSITIVE) return 'POSITIVE';
  if (verdict === NEGATIVE) return 'NEGATIVE';
  if (verdict === UNCERTAIN) return 'INSUFFICIENT DATA';
  if (verdict === 'refused') return 'QUERY REFUSED';
  return String(verdict ?? 'UNKNOWN').toUpperCase();
}

export function pct(p, digits = 1) {
  if (typeof p !== 'number') return '--';
  const v = p * 100;
  return `${v >= 99.95 || v <= 0.05 ? v.toFixed(2) : v.toFixed(digits)}%`;
}

function bar(p, width = 24) {
  const n = Math.round((typeof p === 'number' ? p : 0) * width);
  return `[${'█'.repeat(n)}${'░'.repeat(width - n)}]`;
}

/** HUD lines for one normalized answer. Each entry is [kind, text]. */
function answerLines(a, c) {
  const q = (a.question || '').toUpperCase();
  const out = [];
  if (q) out.push(['line', c.dim(`> QUERY: ${q}`)]);
  if (a.type === 'predicate') {
    out.push(['line', c.red(`> PROBABILITY: ${pct(a.probability)}  ${bar(a.probability)}`)]);
    out.push(['verdict', `> VERDICT: ${verdictLabel(a.verdict)}`]);
  } else if (a.type === 'choice') {
    out.push(['line', c.red('> RESPONSE OPTIONS:')]);
    const probs = [...(a.probabilities || [])].sort((x, y) => y.probability - x.probability);
    for (const p of probs) {
      const pick = String(p.value) === String(a.choice);
      const row = `${pick ? '▶' : ' '} ${pct(p.probability).padStart(7)}  ${String(p.value).toUpperCase()}`;
      out.push(['line', pick ? c.bright(row) : c.dim(row)]);
    }
    if (!probs.length) out.push(['line', c.bright(`▶ ${String(a.choice).toUpperCase()}`)]);
    out.push(['verdict', `> SELECTED: ${String(a.choice).toUpperCase()}${a.confidence != null ? ` (${pct(a.confidence)})` : ''}`]);
  } else if (a.type === 'score') {
    for (const p of a.probabilities || []) {
      const pick = p.label === a.level;
      const row = `${pick ? '▶' : ' '} ${String(p.label).toUpperCase().padEnd(12)} ${bar(p.probability, 16)} ${pct(p.probability)}`;
      out.push(['line', pick ? c.bright(row) : c.dim(row)]);
    }
    out.push(['verdict', `> ASSESSMENT: ${String(a.level).toUpperCase()}  (SCORE ${a.score?.toFixed?.(2) ?? a.score})`]);
  } else {
    out.push(['verdict', `> VERDICT: ${verdictLabel(a.verdict)}`]);
  }
  return out;
}

export function hudLines(result, { color = true } = {}) {
  const c = paint(color);
  const lines = [
    ['line', c.dim('▓▒░ MODEL 101 // DECISION SUBROUTINE ░▒▓')],
    ['scan', c.dim(`> ANALYZING CONTEXT .... ${String(result.model || '').toUpperCase()}`)],
  ];
  result.answers.forEach((a, i) => {
    if (i) lines.push(['line', '']);
    lines.push(...answerLines(a, c));
  });
  if (result.second_opinion) {
    const so = result.second_opinion;
    lines.push(['line', '']);
    if (so.error) {
      lines.push(['line', c.dim(`> SECOND OPINION (${so.model}): OFFLINE — ${so.error}`)]);
    } else {
      const v = so.answers
        .map((a) => (a.type === 'predicate' ? `${pct(a.probability)} ${verdictLabel(a.verdict)}` : verdictLabel(a.verdict)))
        .join(' / ');
      lines.push(['line', c.red(`> SECOND OPINION (${so.model.toUpperCase()}): ${v}`)]);
      lines.push(['verdict', result.conflict ? '> MACHINES DISAGREE: CONFLICT' : '> MACHINES CONCUR']);
    }
  }
  if (result.cost != null) lines.push(['line', c.dim(`> COST: $${result.cost}`)]);
  return lines.map(([kind, text]) => [kind, kind === 'verdict' ? c.inverse(` ${text.replace(/^> /, '')} `) : text]);
}

/** Plain, uncolored, non-animated text for logs and non-TTY output. */
export function plainText(result) {
  return hudLines(result, { color: false })
    .map(([, t]) => t)
    .join('\n');
}

export async function renderHud(result, { stream = process.stdout, animate = true, color = true } = {}) {
  const lines = hudLines(result, { color });
  if (!animate) {
    stream.write(`${lines.map(([, t]) => t).join('\n')}\n`);
    return;
  }
  stream.write(`${ESC}?25l`); // hide cursor
  try {
    for (const [kind, text] of lines) {
      if (kind === 'scan') {
        const frames = ['▖', '▘', '▝', '▗'];
        for (let i = 0; i < 14; i++) {
          stream.write(`\r${text} ${paint(color).red(frames[i % 4])}`);
          await sleep(45);
        }
        stream.write(`\r${text}  \n`);
      } else if (kind === 'verdict') {
        await sleep(180);
        for (let i = 0; i < 3; i++) {
          stream.write(`\r${text}`);
          await sleep(110);
          stream.write(`\r${' '.repeat(Math.min(80, text.length))}`);
          await sleep(70);
        }
        stream.write(`\r${text}\n`);
      } else {
        // Typewriter: write visible characters one by one, keep ANSI codes intact.
        const parts = text.split(/(\x1b\[[0-9;?]*[A-Za-z])/);
        for (const part of parts) {
          if (part.startsWith('\x1b[')) stream.write(part);
          else
            for (const ch of part) {
              stream.write(ch);
              await sleep(4);
            }
        }
        stream.write('\n');
      }
    }
  } finally {
    stream.write(`${ESC}?25h`);
  }
}
