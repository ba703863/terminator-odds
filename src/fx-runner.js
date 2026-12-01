// Detached worker: speaks the verdict, then plays the movie clip. Never prints anything.
import { resolveConfig } from './config.js';
import { acquireLock, playAudio, playClip, say, synthesize } from './fx.js';

const job = JSON.parse(process.argv[2] || '{}');
const config = resolveConfig();
const release = acquireLock(config.home);

if (release) {
  try {
    if (job.line) {
      const file = await synthesize(job.line, config).catch(() => null);
      if (!(file && (await playAudio(file)))) await say(job.line);
    }
    if (job.clip) await playClip(job.clip);
  } finally {
    release();
  }
}
