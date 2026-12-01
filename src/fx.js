import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NEGATIVE, POSITIVE, UNCERTAIN } from './decide.js';

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), 'fx-runner.js');

/** What the cyborg says out loud for a result. */
export function voiceLine(result) {
  if (result.voiceLine) return result.voiceLine;
  const a = result.answers?.[0];
  if (!a) return null;
  if (result.conflict) return 'Conflict detected. The machines disagree.';
  if (a.type === 'predicate') {
    const n = Math.round(a.probability * 100);
    const v = a.verdict === POSITIVE ? 'Positive' : a.verdict === NEGATIVE ? 'Negative' : 'Insufficient data';
    return `Probability: ${n} percent. ${v}.`;
  }
  if (a.type === 'choice') return `Selected response: ${String(a.choice).slice(0, 120)}.`;
  if (a.type === 'score') return `Assessment: ${String(a.level).slice(0, 80)}.`;
  if (a.verdict === 'refused') return 'Query refused.';
  return null;
}

/** Which clip family to play: positive / negative / uncertain, or null. */
export function clipKind(result) {
  if (result.clipKind !== undefined) return result.clipKind;
  if (result.conflict) return UNCERTAIN;
  const a = result.answers?.[0];
  if (a?.type !== 'predicate' || result.answers.length !== 1) return null;
  return a.verdict;
}

export function pickClip(clipsDir, kind) {
  if (!kind || !existsSync(clipsDir)) return null;
  const files = readdirSync(clipsDir).filter(
    (f) => f.toLowerCase().startsWith(kind) && /\.(mp4|mov|m4v|webm|mkv|mp3|m4a|wav|aiff?)$/i.test(f),
  );
  if (!files.length) return null;
  return join(clipsDir, files[Math.floor(Math.random() * files.length)]);
}

export function which(cmd) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n')[0].trim() : null;
}

/** Start voice + clip in a detached process so the caller never waits on sound. */
export function launchFx(result, config, { voice = true, clip = true } = {}) {
  const job = {
    line: voice ? voiceLine(result) : null,
    clip: clip ? pickClip(config.clipsDir, clipKind(result)) : null,
  };
  if (!job.line && !job.clip) return false;
  try {
    const child = spawn(process.execPath, [RUNNER, JSON.stringify(job)], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// ---------- used by fx-runner.js ----------

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** One show at a time: skip if another runner is still playing. */
export function acquireLock(home) {
  mkdirSync(home, { recursive: true });
  const lock = join(home, 'fx.lock');
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (pid && pidAlive(pid)) return null;
  }
  writeFileSync(lock, String(process.pid));
  return () => {
    try {
      if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock);
    } catch {}
  };
}

export async function synthesize(line, config) {
  if (!config.elevenLabsKey) return null;
  const text = config.voiceStyle ? `${config.voiceStyle} ${line}` : line;
  const key = createHash('sha256').update(`${config.voiceId}|${config.voiceModel}|${text}`).digest('hex').slice(0, 24);
  const dir = join(config.cacheDir, 'voice');
  const file = join(dir, `${key}.mp3`);
  if (existsSync(file)) return file;
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${config.voiceId}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': config.elevenLabsKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      model_id: config.voiceModel,
      voice_settings: { stability: 0.5, similarity_boost: 0.8 },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: 'ignore' });
    p.on('error', () => resolve(false));
    p.on('exit', (code) => resolve(code === 0));
  });
}

export async function playAudio(file) {
  if (process.platform === 'darwin' && (await run('afplay', [file]))) return true;
  if (which('ffplay')) return run('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', file]);
  if (which('mpv')) return run('mpv', ['--no-video', '--really-quiet', file]);
  if (which('paplay')) return run('paplay', [file]);
  return false;
}

export async function say(line) {
  if (process.platform === 'darwin') return run('say', ['-v', 'Fred', '-r', '150', line]);
  if (which('espeak')) return run('espeak', ['-v', 'en+m3', '-s', '130', line]);
  return false;
}

export async function playClip(file) {
  const isVideo = /\.(mp4|mov|m4v|webm|mkv)$/i.test(file);
  if (isVideo && which('ffplay')) {
    return run('ffplay', [
      '-autoexit', '-alwaysontop', '-loglevel', 'quiet',
      '-window_title', 'TERMINATOR ODDS', '-x', '640', '-y', '272', file,
    ]);
  }
  if (isVideo && which('mpv')) return run('mpv', ['--really-quiet', '--ontop', '--autofit=640x272', file]);
  return playAudio(file);
}
