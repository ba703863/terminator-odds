# terminator-odds

> "Probability of pulling the trigger: 5%. Negative."

Hand it some context and a question. A **decision model** on [OpenRouter](https://openrouter.ai) (default: TypeSafe **Jev 1.14**, reads images) returns a **calibrated probability**, a choice, or a score. You get the answer in a red cyborg HUD, read aloud by a robot voice, followed by a movie clip if you've added one.

Agents and scripts get the same answer as plain JSON, with no sound or animation (`--quiet`, `TERMINATOR_ODDS_FX=off`, or `CI=1`).

```
▓▒░ MODEL 101 // DECISION SUBROUTINE ░▒▓
> ANALYZING CONTEXT .... TYPESAFE/JEV-1.14
> QUERY: WILL THIS MIGRATION LOCK THE USERS TABLE?
> PROBABILITY: 87.0%  [█████████████████████░░░]
 VERDICT: POSITIVE
> SECOND OPINION (OPENAI/GPT-6-LUNA-DECISIONS): 31.0% NEGATIVE
 MACHINES DISAGREE: CONFLICT
```

## Why

LLMs are bad at producing their own probabilities. Decision models (Jev, GPT decisions, Gemini Decision and others on OpenRouter's Decisions API) skip text generation. You give them typed questions and they return calibrated probabilities directly. Each call costs a fraction of a cent. That makes them good for everyday judgment calls and for gates in agent workflows:

- Does this diff change public API behavior?
- Is this log line a real outage or noise?
- Which team owns this ticket?
- How urgent is this email?
- Does this screenshot show an error dialog?

## Install

```bash
npx -y github:ba703863/terminator-odds "Will it rain on my parade?" -c "Forecast: 80% showers"
```

Or clone it and `npm link`. It needs Node 20+ and has no dependencies.

**Claude Code plugin** (adds a skill plus MCP tools `odds`, `choose`, `score` and `decide`):

```
/plugin marketplace add ba703863/terminator-odds
/plugin install terminator-odds@terminator-odds
```

**Any MCP client:**

```json
{ "mcpServers": { "terminator-odds": { "command": "npx", "args": ["-y", "github:ba703863/terminator-odds", "mcp"] } } }
```

### Keys

| Variable | Needed for |
|---|---|
| `OPENROUTER_API_KEY` | **Required.** [OpenRouter](https://openrouter.ai/settings/keys) key. One key works for Jev, GPT decisions and every other decisions model. |
| `ELEVENLABS_API_KEY` | Optional. The cyborg voice. Without it, the system voice (`say -v Fred` on macOS) reads the verdict. |

Put them in your shell profile or in `~/.terminator-odds/.env` (`KEY=value` lines). A key file at `~/.config/openrouter/api_key` also works. Run `terminator-odds doctor` to check your setup.

## Usage

```bash
# yes / no
terminator-odds "Will John pull the trigger?" -c "His hand is shaking. He has never killed anyone."
git diff | terminator-odds "Does this diff introduce a SQL injection?"

# choose one option (probability for each)
terminator-odds choose "Which queue?" -o billing -o "shipping: lost or damaged parcels" -o other -c @ticket.txt

# score on an ordered scale
terminator-odds score "How urgent?" -l low -l medium -l high -l "page someone" -c @alert.log

# images (Jev 1.14 reads png and jpeg)
terminator-odds "Is there an error dialog on screen?" -i screenshot.png

# structured data, several questions at once
terminator-odds batch questions.json

# second opinion from GPT decisions, flags CONFLICT
terminator-odds "Is this email phishing?" -c @mail.eml -2
```

| Option | |
|---|---|
| `-c, --context <text\|@file\|->` | What the question is about. Piped stdin is read automatically. |
| `-i, --image <path\|url>` | Image input, repeatable. |
| `-d, --data <json\|@file>` | Structured JSON input. |
| `-m, --model <id>` | Any [OpenRouter decisions model](https://openrouter.ai/models?output_modalities=decisions). Default `typesafe/jev-1.14`. |
| `-2, --second-opinion [id]` | Ask a second model in parallel. Default `openai/gpt-6-luna-decisions`. |
| `--uncertain lo,hi` | Band reported as INSUFFICIENT DATA. Default `0.4,0.6`. |
| `--zdr` | Only use zero-data-retention providers. |
| `-q, --quiet` | Agent mode: JSON only, no animation, no sound. |
| `--json` / `--text` | Output format. JSON is the default when stdout is not a terminal. |
| `--no-anim`, `--no-sound`, `--no-voice`, `--no-clip` | Turn off individual effects. |
| `--exit-code` | Exit 0 for positive, 1 for negative, 3 for insufficient data, 2 for an error. |

### Batch file

Questions use OpenRouter's Decisions shape: a map keyed by name. `noul` is a yes/no probability (`predicate` also works).

```json
{
  "input": "Customer: my package arrived crushed and I want my money back",
  "questions": {
    "refund": { "type": "noul", "instructions": "Is the customer asking for a refund?" },
    "queue": { "type": "choice", "instructions": "Which queue?", "criteria": { "billing": "Charges and refunds", "shipping": "Lost or damaged parcels" } },
    "anger": { "type": "score", "instructions": "How angry?", "criteria": ["calm", "annoyed", "furious"] }
  }
}
```

### JSON output

```json
{
  "model": "typesafe/jev-1.14",
  "provider": "TypeSafe",
  "name": "odds",
  "type": "predicate",
  "question": "Will John pull the trigger?",
  "probability": 0.05,
  "verdict": "negative",
  "answers": [ ... ],
  "usage": { "input_tokens": 41, "output_tokens": 0 },
  "cost": 0.0000017
}
```

`verdict` is `positive`, `negative` or `uncertain` for a yes/no question, the chosen value for `choose`, and the level label for `score`. With `-2`, the output also has `second_opinion` and `conflict`.

### Shell gates

```bash
git diff --staged | terminator-odds "Does this diff contain a secret or credential?" --quiet --exit-code \
  && echo "clean" || echo "blocked"
```

## The show (on by default for humans)

1. **HUD.** Red scan, typewriter text and a blinking verdict in your terminal.
2. **Voice.** The verdict is read aloud ("Probability: 5 percent. Negative."). It uses the ElevenLabs `eleven_v3` model with a stock deep voice and the audio tags `[strong Austrian German accent][flat, emotionless, robotic]`, and caches each line in `~/.terminator-odds/cache/`. You can change it with `TERMINATOR_ODDS_VOICE_ID`, `TERMINATOR_ODDS_VOICE_MODEL` and `TERMINATOR_ODDS_VOICE_STYLE`. It does not clone any real person's voice.
3. **Movie clip.** Put your own short clips in `~/.terminator-odds/clips/`:
   - `positive*.mp4`
   - `negative*.mp4`
   - `uncertain*.mp4` (also played on a second-opinion CONFLICT)

   When several files match, one is picked at random. Clips play in a small always-on-top `ffplay` window (or `mpv`), or as audio only if neither is installed. **No movie footage ships with this repo**, so bring your own.

Sound runs in a detached process, so the answer never waits for it. Only one show plays at a time.

| `TERMINATOR_ODDS_FX` | Effect |
|---|---|
| `on` (default) | HUD + voice + clips |
| `visual` | HUD only, silent |
| `off` | Nothing (also the default when `CI` is set) |

Try it without an API key: `terminator-odds demo negative`.

## Claude Code extras

- **Skill** (`skills/terminator-odds/SKILL.md`): tells Claude when to ask for odds, how to write the context, and to use `--quiet` in loops.
- **Danger hook** (optional): before a Bash command runs, the hook estimates how likely it is to destroy data. Above the threshold (default 0.5, set with `TERMINATOR_ODDS_DANGER_THRESHOLD`), Claude Code asks you first and the cyborg reads the odds aloud. It fails open. Add it to `~/.claude/settings.json`:

  ```json
  { "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": "node /path/to/terminator-odds/hooks/danger-odds.js" } ] } ] } }
  ```

  Each Bash call adds one decision request, roughly 0.3–1 s.

## Caveats

Calibration is statistical. Probabilities are well calibrated on average but can drift on text unlike what the model was trained on. Use the numbers as strong signals, add `-2` for important calls, and don't let them be the only basis for irreversible, medical, legal or financial decisions.

## Development

```bash
npm test   # unit tests + end-to-end against a fake OpenRouter server, no network
```

## License

MIT. Inspired by the movie. Not affiliated with or endorsed by the rights holders of *The Terminator* franchise, TypeSafe, OpenAI or OpenRouter.
