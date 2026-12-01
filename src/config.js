import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_MODEL = 'typesafe/jev-1.14';
export const DEFAULT_SECOND_MODEL = 'openai/gpt-6-luna-decisions';
export const DEFAULT_BASE_URL = 'https://openrouter.ai/api';
export const DEFAULT_BAND = [0.4, 0.6];
// Stock ElevenLabs "Adam" voice; the accent comes from eleven_v3 audio tags.
export const DEFAULT_VOICE_ID = 'pNInz6obpgDQGcFmaJgB';
export const DEFAULT_VOICE_MODEL = 'eleven_v3';
export const DEFAULT_VOICE_STYLE = '[strong Austrian German accent][flat, emotionless, robotic]';

export function homeDir(env = process.env) {
  return env.TERMINATOR_ODDS_HOME || join(homedir(), '.terminator-odds');
}

/** Load KEY=VALUE lines from ~/.terminator-odds/.env into env, without overriding. */
export function loadEnvFile(env = process.env) {
  const file = join(homeDir(env), '.env');
  if (!existsSync(file)) return;
  const fromFile = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) fromFile[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); // later lines win, like a shell
  }
  for (const [k, v] of Object.entries(fromFile)) if (env[k] === undefined) env[k] = v;
}

function readKeyFile(path) {
  try {
    return readFileSync(path, 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Effects level: "on" (HUD + voice + clips), "visual" (HUD only), "off" (nothing).
 * CI and TERMINATOR_ODDS_FX=off switch everything off for agents and pipelines.
 */
export function fxLevel(env = process.env) {
  const v = (env.TERMINATOR_ODDS_FX || '').toLowerCase();
  if (['off', '0', 'false', 'no', 'quiet'].includes(v)) return 'off';
  if (['visual', 'hud', 'silent'].includes(v)) return 'visual';
  if (['on', '1', 'true', 'yes'].includes(v)) return 'on';
  if (env.CI) return 'off';
  return 'on';
}

export function resolveConfig(env = process.env) {
  loadEnvFile(env);
  const home = homeDir(env);
  return {
    home,
    apiKey: env.OPENROUTER_API_KEY || readKeyFile(join(homedir(), '.config', 'openrouter', 'api_key')),
    baseUrl: (env.TERMINATOR_ODDS_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: env.TERMINATOR_ODDS_MODEL || DEFAULT_MODEL,
    secondModel: env.TERMINATOR_ODDS_SECOND_MODEL || DEFAULT_SECOND_MODEL,
    fx: fxLevel(env),
    clipsDir: env.TERMINATOR_ODDS_CLIPS || join(home, 'clips'),
    cacheDir: join(home, 'cache'),
    elevenLabsKey:
      env.ELEVENLABS_API_KEY || readKeyFile(join(homedir(), '.config', 'elevenlabs', 'api_key')),
    voiceId: env.TERMINATOR_ODDS_VOICE_ID || DEFAULT_VOICE_ID,
    voiceModel: env.TERMINATOR_ODDS_VOICE_MODEL || DEFAULT_VOICE_MODEL,
    voiceStyle: env.TERMINATOR_ODDS_VOICE_STYLE ?? DEFAULT_VOICE_STYLE,
  };
}
