---
description: Delegate investigation, an explicit fix request, or follow-up rescue work to the DeepSeek rescue subagent
argument-hint: "[--background|--wait] [--resume|--fresh] [--write|--read-only] [--patch-only] [--tier <quick|deep|campaign|auto>] [--auto|--interview|--no-interview] [--model <name>] [--effort <none|minimal|low|medium|high|xhigh>] [--method <tdd|ddd|bugfix|reproduce|measure|optimize|auto>] [--until \"<cmd>\"] [what DeepSeek should investigate, solve, or continue]"
allowed-tools: Bash(node:*), AskUserQuestion, Agent
---

Invoke the `reckon:reckon-rescue` subagent via the `Agent` tool (`subagent_type: "reckon:reckon-rescue"`), forwarding the raw user request as the prompt.
The final user-visible response must be DeepSeek's output verbatim.

Raw user request:
$ARGUMENTS

Execution mode:

- If the request includes `--background`, run the `reckon:reckon-rescue` subagent in the background.
- If the request includes `--wait`, run the `reckon:reckon-rescue` subagent in the foreground.
- If neither flag is present, default to foreground.
- `--background` and `--wait` are execution flags for Claude Code. Do not forward them to `task`, and do not treat them as part of the natural-language task text.
- `--model`, `--effort`, `--max-iterations`, `--write`, `--read-only`, `--patch-only`, `--tier`, `--method`, `--until`, `--until-all`, `--gate-preset`, `--contract`, `--auto`, and `--config-answers` are runtime-selection flags. Forward each as its own separate argument to the `task` call (e.g. `task --max-iterations 30 --read-only "<text>"`, or `task --write --method tdd --until "npm test" "<text>"`); never leave them embedded inside the quoted natural-language task text. A flag's value (the command after `--until`, the name after `--method`/`--gate-preset`, the path after `--contract`, the JSON after `--config-answers`) is its own following argument. `--interview` and `--no-interview` are command-level controls (handled above) — do NOT forward them to `task`.
- If the request includes `--resume`, do not ask whether to continue. The user already chose.
- On a `--resume` follow-up, prefer adding `--patch-only` unless the user explicitly asked for a rewrite: it locks existing files to surgical edits (edit_file/edit_range/apply_patch), so the continuation cannot wholesale-rewrite working code from memory.
- If the request includes `--fresh`, do not ask whether to continue. The user already chose.
- Otherwise, before starting DeepSeek, check for a resumable rescue thread from this Claude session by running:

```bash
node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" task-resume-candidate --json
```

- If that helper reports `available: true`, use `AskUserQuestion` exactly once to ask whether to continue the current DeepSeek thread or start a new one.
- The two choices must be:
  - `Continue current DeepSeek thread`
  - `Start a new DeepSeek thread`
- If the user is clearly giving a follow-up instruction such as "continue", "keep going", "resume", "apply the top fix", or "dig deeper", put `Continue current DeepSeek thread (Recommended)` first.
- Otherwise put `Start a new DeepSeek thread (Recommended)` first.
- If the user chooses continue, add `--resume` before routing to the subagent.
- If the user chooses a new thread, add `--fresh` before routing to the subagent.
- If the helper reports `available: false`, do not ask. Route normally.

Pre-run auto-configuration (the plugin has many tuning flags — help the user pick them):

- **Skip auto-configuration entirely** (route the task normally) whenever ANY of these holds: the request already carries an explicit tuning flag (`--method`, `--until`, `--until-all`, `--gate-preset`, `--max-iterations`, or a `RECKON_*` env var the user set), or it is `--read-only`, or a `--resume`/`--fresh` continuation, or `--no-interview` is present, or the ask is a trivial one-line fix.
- If the request includes `--auto`, do NOT run the interview — just forward `--auto` to `task` (the plugin infers flags from the task text itself).
- Otherwise, for a FRESH, write-capable, non-trivial task, run the short configuration interview BEFORE handing off:
  1. Fetch the questions:

```bash
node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" advise --interview --json
```

  2. Ask them with exactly ONE `AskUserQuestion` call — one question per interview item (use each item's `question` text and its `options[].label` as the choices). Keep track of the `value` behind each chosen label. Put the option that best fits the user's request first and mark it `(Recommended)`.
  3. Build a JSON object mapping each item `id` to the chosen `value`, e.g. `{"kind":"bugfix","rigor":"max","compute":"single","tests":"required"}`, and forward it to the run by adding ONE argument to the `task` call: `--config-answers '<json>'`. Do not set any `RECKON_*` environment variables yourself, and do not also pass `--auto`.
- `--auto` and `--config-answers '<json>'` are runtime-selection controls: forward each to the subagent / `task` as its own argument (the value after `--config-answers` is a single quoted JSON string). The plugin applies them non-destructively — anything the user set explicitly still wins.

Operating rules:

- The subagent is a thin forwarder only. It should use one `Bash` call to invoke `node "${CLAUDE_PLUGIN_ROOT}/core/scripts/reckon-companion.mjs" task ...` and return that command's stdout as-is.
- Return the DeepSeek companion stdout verbatim to the user.
- Do not paraphrase, summarize, rewrite, or add commentary before or after it.
- Leave `--effort` unset unless the user explicitly asks for a specific reasoning effort. Effort maps onto the V4 thinking parameter (`none|minimal|low` → thinking off, `medium|high` → thinking high, `xhigh` → thinking max).
- Leave the model unset unless the user explicitly asks for one. The rescue/task path now defaults to `deepseek-v4-pro` (it edits reliably; flash often applies no edits). Pass `--model flash` only when the user explicitly wants the fast/cheap model.
- The agent runs up to 16 tool-use iterations by default. Hitting that limit is not a failure — the output still includes the work done and a clear note. Raise it with `--max-iterations <n>` (or `RECKON_MAX_ITERATIONS`) for large tasks; for a small fix prefer `--fresh` with the exact location over `--resume` on a long thread.
- Leave `--resume` and `--fresh` in the forwarded request. The subagent handles that routing when it builds the `task` command.
- The DeepSeek rescue agent runs in `--write` (workspace-write) mode by default. Pass `--read-only` to disable file writes and shell commands beyond read-only ones.
- If the helper reports that `RECKON_API_KEY` is missing, stop and tell the user to run `/reckon:setup`.
- If the user did not supply a request, ask what DeepSeek should investigate or fix.
