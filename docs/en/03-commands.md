# 💬 Commands

<img src="../assets/pets/pet-robot-idle.png" alt="A pixel robot" width="64" height="64" align="right">

Here's your command cheat sheet! 🧭 This page lists the Claude Code commands, their equivalents in Codex CLI and
OpenCode, and the engine CLI that all of them call.

## 📑 On this page

- [Commands in each host](#-commands-in-each-host)
- [/reckon:rescue](#-reckonrescue)
- [/reckon:review and /reckon:adversarial-review](#-reckonreview-and-reckonadversarial-review)
- [Background jobs: status, result, cancel](#-background-jobs-status-result-cancel)
- [/reckon:steer](#-reckonsteer)
- [/reckon:memory](#-reckonmemory)
- [/reckon:setup](#-reckonsetup)
- [The engine CLI](#-the-engine-cli)
- [The service: serve](#-the-service-serve)
- [See also](#-see-also)

## 🔌 Commands in each host

| Claude Code | OpenCode | Codex CLI (MCP tool) | What it does |
|---|---|---|---|
| `/reckon:rescue` | `/reckon-rescue`, `@reckon-rescue` | `reckon_rescue` | Delegate a task (write mode by default). |
| `/reckon:review` | `/reckon-review` | `reckon_review` | Read-only review of the working tree or a branch. |
| `/reckon:adversarial-review` | `/reckon-adversarial-review` | `reckon_adversarial_review` | Challenge review of the approach and design. |
| `/reckon:status` | `/reckon-status` | `reckon_status` | List jobs or show one job. |
| `/reckon:result` | `/reckon-result` | `reckon_result` | Show a finished job's stored output. |
| `/reckon:cancel` | `/reckon-cancel` | `reckon_cancel` | Cancel a running job. |
| `/reckon:steer` | `/reckon-steer` | `reckon_steer` | Send a correction to a running job. |
| `/reckon:memory` | `/reckon-memory` | `reckon_memory` | Inspect and correct project memory. |
| `/reckon:setup` | `/reckon-setup` | `reckon_setup` | Check the key and the API. |
| — (engine CLI `refine`) | `/reckon-refine` | `reckon_refine` | Turn a rough task into a task card without running it. |
| — (engine CLI `advise`) | — | `reckon_advise` | The configuration interview or a flag recommendation. |
| — (engine CLI `skills`) | — | `reckon_skills` | Manage learned skills. |

OpenCode shows the MCP tools with the server prefix, for example `reckon_reckon_rescue`.

## 🚑 /reckon:rescue

```text
/reckon:rescue [--background|--wait] [--resume|--fresh] [--write|--read-only] [--patch-only]
               [--tier <quick|deep|campaign|auto>] [--auto|--interview|--no-interview]
               [--model <name>] [--effort <none|minimal|low|medium|high|xhigh>]
               [--method <name>] [--until "<cmd>"] [task ...]
```

Hands the task to the `reckon-rescue` subagent, which forwards it to the engine and returns the engine's output
unchanged. The agent can read files, list directories, write files, apply patches and run safe shell commands.

- Write mode is the default. Pass `--read-only` for diagnosis only.
- `--background` runs the job detached; follow it with `/reckon:status` and `/reckon:result`.
- `--resume` continues the last Reckon thread in this repository; `--fresh` starts a new one. If neither is given
  and a resumable thread exists, the command asks once.
- On a resume, prefer `--patch-only`: existing files may then change only through surgical edits, so a
  continuation cannot rewrite working code from memory.
- `--until`, `--until-all`, `--gate-preset`, `--method`, `--tier`, `--contract`, `--max-iterations`, `--auto` and
  `--config-answers` are forwarded to the engine. See [Gates and methods](04-gates-and-methods.md).

**The interview.** For a fresh, write-capable, non-trivial task with no tuning flags, the command asks a few
questions once (task kind, rigour against speed and cost, compute budget, whether tests are required) and passes the
answers on. It is skipped when you pass a tuning flag, on a resume or a read-only run, or with `--no-interview`.
`--auto` skips the questions and lets the engine infer flags from the task text.

```text
/reckon:rescue --method bugfix --until "pytest -q tests/test_tz.py" "fix the DST off-by-one in scheduler.py"
```

## 🔍 /reckon:review and /reckon:adversarial-review

```text
/reckon:review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch] [--model <name>]
/reckon:adversarial-review [--wait|--background] [--base <ref>] [--scope auto|working-tree|branch] [--model <name>] [focus ...]
```

Both are read-only and return the review as written.

- `/reckon:review` reviews the working tree, or the branch against `--base <ref>`. It runs on `deepseek-v4-flash`
  with standard thinking; pass `--model pro` for a slower, more thorough pass. It takes no focus text.
- `/reckon:adversarial-review` questions the chosen approach, design choices, trade-offs and assumptions. It runs on
  `deepseek-v4-pro` with maximum reasoning and accepts free-form focus text after the flags. Use `--model flash`
  for a cheaper run.
- Without `--wait` or `--background`, the command estimates the review size and asks once whether to wait.
- Every finding's cited file, line range and quote is checked against the real tree. A citation that cannot be
  confirmed is re-anchored or marked unverified.
- If files were excluded or the diff was too large to include, the output says so in a "Review coverage" warning.

For a panel of parallel critics (correctness, security, regressions, tests, formal logic), set
`RECKON_REVIEW_PANEL=on` (or `2` to `5`). Other review settings are in [Configuration](07-configuration.md#-reviews).

## ⏳ Background jobs: status, result, cancel

```text
/reckon:status [job-id] [--wait] [--timeout-ms <ms>] [--all]
/reckon:result [job-id]
/reckon:cancel [job-id]
```

`/reckon:status` without an id shows the current and recent jobs as a table; with an id it shows the full record,
including the model, the thinking setting and token usage. A running write job also carries counters: iteration,
budget, edits, files, the gate state, the cost so far and the elapsed time.

If a running job asked you a question (see `RECKON_ASK_USER`), the status shows the question and the exact
`/reckon:steer` line that answers it.

## 🧭 /reckon:steer

```text
/reckon:steer [job-id] <what the run should do differently>
```

Sends a correction to a job that is still running, instead of cancelling it and paying for a new run. The message is
claimed at the next iteration boundary and enters the conversation as your instruction, ranking above the
original brief where they disagree. A message is delivered at most once; one queued for a finished job is never
claimed.

Two steer lines have a special meaning:

- `ALLOW-FAIL: <pattern>` lets a named failing test through the gate from the next gate run.
- `ALLOW-PATH: <path>` lifts one path that the brief both targets and forbids.

## 🧠 /reckon:memory

```text
/reckon:memory [list | search <query> | why <file> | forget <file> | prune]
```

Inspects and corrects what past runs learned about this repository. See
[Memory and skills](06-memory-and-skills.md#-project-memory).

## ✅ /reckon:setup

```text
/reckon:setup [--enable-review-gate|--disable-review-gate]
```

Checks `RECKON_API_KEY`, pings the API and reports readiness. The two flags turn the optional **stop-time review
gate** on or off for this repository. When it is on, ending a Claude Code session first runs a Reckon review of the
work; a review that finds issues blocks the stop and says why. The review has a 15-minute limit.

## 🧰 The engine CLI

Every host calls the same command-line engine. From a clone of the repository:

```bash
node core/scripts/reckon-companion.mjs <command> [options]
```

Inside the Claude Code plugin the same file is at `$CLAUDE_PLUGIN_ROOT/core/scripts/reckon-companion.mjs`. Useful
commands beyond the ones above:

| Command | What it does |
|---|---|
| `task [options] "<task>"` | Run a task. The flags are in [Gates and methods](04-gates-and-methods.md). |
| `review`, `adversarial-review` | The reviews. `adversarial-review --debate` stages a critic/defender/judge debate (needs `RECKON_DEBATE_JUDGE_MODEL`). |
| `refine "<task>" [--answers <json>] [--assume] [--json]` | Write a rough task up as a task card, asking only what blocks a good card. One model request per round; writes nothing. |
| `advise [--interview \| --answers '<json>' \| --json] ["<task>"]` | Recommend flags for a task, with the reason for each. |
| `status`, `result`, `cancel`, `steer` | Job control, as above. `status <job-id> --json` includes the counters. |
| `watch <job-id> [--from-start] [--json] [--timeout-ms <n>]` | Print each new log line as it lands. Exits 0 when the job ends, 2 at the timeout. |
| `watch --events <job-id>`, `events <job-id> [--from <seq>]` | Stream or replay the job's typed events (NDJSON). |
| `memory ...`, `skills ...` | Project memory and learned skills. |
| `trust list \| add <mcp\|hook\|skill> <name> \| drop ...` | Approve files that arrived with a checkout. See [Safety](08-safety-and-isolation.md#-project-trust). |
| `research [--implement [--until <cmd>]] [--out <file.md>] [--rounds <n>] "<question>"` | Iterative web research that writes a cited brief; `--implement` then builds from it. Needs web search: a search key or a forwarded MCP server. |
| `port-manifest --source <lang> --target <lang>` | Derive a port's manifest from the source tree, with no model. |
| `insights [--json]` | Local, evidence-backed tips about this project (no key needed). |
| `suggest --paths <path> [--paths <path> ...]` | Three to five task suggestions for the selected files. |
| `help-config [--all]` | The full settings catalog, plus a check of your current environment. |
| `capabilities --json [--skip-api-check]` | The engine's setup state and supported features. |
| `mcp` | Run the engine as an MCP server over stdio with the `reckon_*` tools, for any MCP client: Cursor, Qwen Code, Gemini CLI, Cline and others. The service's Agents page gives the ready server block. |

## 🛰 The service: serve

`serve` runs Reckon as a background service that other agents reach over A2A, with a dashboard and a tray.

| Command | What it does |
|---|---|
| `serve --workspace <dir>` | Starts the service on 127.0.0.1 for the allowed workspaces. |
| `serve open` | Opens the dashboard in your browser with a one-time sign-in link. |
| `serve doctor [--quick]` | The self-check: Node, git, the key, the provider, workspaces, start at logon and the tray. |
| `serve clients add\|list\|revoke` | Tokens for agent clients that may use A2A only. |
| `serve autostart enable\|status\|disable` | Start at logon on Windows, Linux and macOS. |
| `board configure\|mode\|take\|drop\|rate\|status` | Takes GitHub issues and finishes them as pull requests: [Work from a GitHub board](18-github-board.md), [Share knowledge across an epic](19-github-epics.md). |

All flags, the dashboard and the one-click installer: [Reckon as a service](17-a2a-and-serve.md).

## 🔗 See also

- [Gates and methods](04-gates-and-methods.md) — the `task` flags in detail.
- [Codex CLI](10-codex.md) and [OpenCode](11-opencode.md) — the MCP tools and their arguments.
- [Features](12-features.md) — which command or flag turns on each feature.
