---
name: terminator-odds
description: Get a calibrated probability or a typed decision from a decision model (Jev 1.14, GPT decisions) instead of guessing. Use when the user asks "what are the odds", "will this work", "should I", "is it likely", wants a yes/no verdict, wants to pick between options, rate severity/urgency/risk, or says /terminator-odds; also use inside agent workflows as a cheap judgment gate (is this diff risky, is this log an outage, which team owns this ticket). Plays a red HUD, a cyborg voice and movie clips for humans; run with --quiet in loops.
---

# terminator-odds

Ask a decision model a typed question about some context and get calibrated numbers back.
Three question types:

| Need | Command | MCP tool |
|---|---|---|
| Yes/no probability | `terminator-odds "<question>" -c <context>` | `odds` |
| Pick one option | `terminator-odds choose "<question>" -o a -o "b: description" -c <context>` | `choose` |
| Rate on a scale | `terminator-odds score "<question>" -l low -l medium -l high -c <context>` | `score` |
| Several at once | `terminator-odds batch file.json` | `decide` |

If the MCP tools (`odds`, `choose`, `score`, `decide` from the `terminator-odds` server) are loaded, prefer them.
Otherwise run the CLI: `node ${CLAUDE_PLUGIN_ROOT}/bin/terminator-odds.js` inside the plugin, or `npx -y github:ba703863/terminator-odds` / `terminator-odds` if installed.

## How to ask well

1. **Write the context first.** The model sees only `context` (plus images/data). Summarize the relevant facts from the conversation, files, diffs or logs, completely and neutrally. Do not include your own guess at the answer.
2. **One crisp question.** Phrase a yes/no question so "yes" is the outcome being measured: "Will this migration lock the users table for more than a second?" not "Is this OK?".
3. **Images:** pass screenshots or photos with `-i path.png` (repeatable) or `images: [...]` in MCP. The default model `typesafe-ai/jev-1.14.0` accepts images.
4. **Second opinion:** add `-2` (or `second_opinion: true`) for important calls; it asks `openai/gpt-6-luna-decisions` in parallel and reports `CONFLICT` when the machines disagree.
5. **Sensitive input:** add `--zdr` / `zero_data_retention: true`.

## Reading the result

- `probability` is the model's calibrated chance the statement is true. `verdict` is `positive` (≥ 0.6), `negative` (≤ 0.4) or `uncertain` (shown as INSUFFICIENT DATA). Change the band with `--uncertain 0.3,0.7`.
- Report the number, the verdict, and one sentence on what drove it. Calibration is statistical; treat it as a strong signal, not a guarantee, and never as the only basis for irreversible, medical, legal or financial actions.
- Costs are fractions of a cent per call (`cost` field).

## Fun vs. quiet

By default a human gets the full show: red HUD in a terminal, the cyborg voice reading the verdict, and a movie clip (positive → "Affirmative", negative → "Hasta la vista", uncertain/conflict → "I'll be back") if clips exist in `~/.terminator-odds/clips/`. Sound runs in a detached process and never slows the answer.

In agent loops, CI, or when calling many times, turn it off:
- CLI: `--quiet` (JSON only, no sound) — always use this when you call the CLI more than once in a task.
- Env: `TERMINATOR_ODDS_FX=off` (or `visual` for HUD without sound). `CI=1` turns effects off automatically.
- MCP: pass `fx: false`.

For shell gates use `--exit-code` (0 positive, 1 negative, 3 insufficient data, 2 error):

```bash
git diff --staged | terminator-odds "Does this diff contain a secret or credential?" --quiet --exit-code || echo "blocked"
```

## Setup problems

Run `terminator-odds doctor`. It needs `AI_GATEWAY_API_KEY` (Vercel AI Gateway) in the environment or in `~/.terminator-odds/.env`. Never ask the user to paste keys into the chat; ask them to set the variable themselves.
