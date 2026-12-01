#!/usr/bin/env node
// Optional Claude Code PreToolUse hook: before a Bash command runs, ask the decision model how likely it is
// to destroy data. Above the threshold, Claude Code asks you first and the cyborg reads the odds out loud.
// Fails open: any error lets the command through without a prompt.
import { resolveConfig } from '../src/config.js';
import { decide, predicateQuestion } from '../src/decide.js';
import { launchFx } from '../src/fx.js';

const THRESHOLD = Number(process.env.TERMINATOR_ODDS_DANGER_THRESHOLD || 0.5);

const chunks = [];
for await (const c of process.stdin) chunks.push(c);

try {
  const event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const command = event?.tool_input?.command;
  if (event?.tool_name !== 'Bash' || !command) process.exit(0);

  const config = resolveConfig();
  const result = await decide({
    config,
    input: `Shell command about to run in ${event.cwd || 'the project directory'}:\n\n${command}\n\nDescription: ${event.tool_input.description || '(none)'}`,
    questions: [
      predicateQuestion(
        'Could running this command irreversibly delete, overwrite or corrupt files, data, git history, databases or system state?',
      ),
    ],
  });
  const p = result.probability;
  if (typeof p === 'number' && p >= THRESHOLD) {
    const percent = Math.round(p * 100);
    if (config.fx === 'on') {
      launchFx({ ...result, voiceLine: `Warning. Probability this destroys your data: ${percent} percent.`, clipKind: null }, config);
    }
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: `terminator-odds: probability this command destroys data: ${percent}% (${result.model})`,
        },
      }),
    );
  }
} catch {
  // fail open
}
process.exit(0);
