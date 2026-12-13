# 🧠 Models and editing

<img src="../assets/pets/pet-blob-thinking.png" alt="A pixel blob, thinking" width="64" height="64" align="right">

Let's talk models and edits. 🧠 This page covers the models and the thinking setting, the tools the agent uses to
find and edit code, how Reckon keeps edits reliable, and what a run costs.

## 📑 On this page

- [Models](#-models)
- [Thinking and effort](#-thinking-and-effort)
- [Images](#-images)
- [Finding code](#-finding-code)
- [Editing code](#-editing-code)
- [Edit reliability](#-edit-reliability)
- [Budgets and limits](#-budgets-and-limits)
- [Cost](#-cost)
- [See also](#-see-also)

## 🧠 Models

Both DeepSeek V4 models support thinking and non-thinking modes, a 1M-token context and long outputs.

| Model | Default for | Notes |
|---|---|---|
| `deepseek-v4-flash` | `review`, read-only tasks | Fast and cheap. Reliable at reading and reviewing; weak in the agentic edit loop. |
| `deepseek-v4-pro` | write tasks (`/reckon:rescue`, `task --write`), `adversarial-review` | Edits reliably. |

`--model` accepts the ids and these aliases: `flash`, `pro`, `v4`, `v4-flash`, `v4-pro`. Legacy names still work:
`chat`, `v3` and `spark` map to flash without thinking; `reasoner` and `r1` map to flash with thinking.

Pass `--model flash` on a write task only when speed matters more than edit reliability.

To use another provider, set `RECKON_BASE_URL` to an OpenAI-compatible endpoint and pass its model id with
`--model`. Alibaba Cloud Model Studio (DashScope, the Qwen models) is recognised: reasoning is sent as its
`enable_thinking`. Set `RECKON_AUX_MODEL` there too (for example `qwen3.8-flash`): the engine's helper calls
(classification, the task-contract check, the result assessment) otherwise ask for `deepseek-v4-flash`, which Model
Studio does not serve, and the run is refused with a reason naming the setting. Judges and extra reviewers can use separate models and endpoints; see
[Configuration](07-configuration.md#-reviews).

## 💭 Thinking and effort

`--effort` maps onto the API's `thinking` parameter:

| `--effort` | Sent to the API |
|---|---|
| `none`, `minimal`, `low` | thinking disabled |
| `medium`, `high` (default) | thinking enabled, `reasoning_effort: "high"` |
| `xhigh` | thinking enabled, `reasoning_effort: "max"` |

`xhigh` is accurate but slow for long edit loops. Read-only tasks default to `low` (`RECKON_RO_EFFORT`) so a simple
question is not run at full effort.

Thinking works together with tool calls: the agent reasons before and between calls. How much reasoning reaches the
job log is set by `RECKON_LOG_REASONING` (`off`, `brief`, `full`). Stored threads never contain the model's
reasoning text. `RECKON_THINKING_SPLIT=1` plans with thinking on and edits with thinking off.

## 📷 Images

`task --image <path-or-url>` attaches a screenshot, mock-up or photo (repeatable). A vision model
(`RECKON_VISION_MODEL`, default `deepseek-v4-flash-vision-exp`) transcribes it into the brief. Set
`RECKON_EXECUTOR_VISION=1` only if the executor endpoint itself accepts images.

## 🔎 Finding code

The tools are built to avoid the failure where an agent pages through whole files and never edits.

| Tool | What it does |
|---|---|
| `search_text` | Built-in, cross-platform content search. Returns `file:line` matches, so the agent reads only a narrow range. Works on Windows, where `grep` and `cat` may be missing. |
| `read_file` | Reads a file or a line range. A repeated byte-identical read returns a short reference instead of the content. |
| `list_directory` | Lists a directory. |
| `code_search` | Symbols, callers and callees, through [CodeGraph](https://www.npmjs.com/package/codegraph) when the workspace has a `.codegraph/` index or a CodeGraph MCP server is configured. |
| `code_recall` | Describe what you want to change and get the relevant code regions in one call. Needs a CodeGraph MCP server. |
| `memory_search` | Search what past runs recorded about this project. |

`run_command` is for tests, builds and verification, not for reading or searching code.

On a large file, the agent must first record an edit map before paging it whole. When the agent keeps reading
without editing (more read and search calls per applied edit than `RECKON_EXPLORATION_RATIO`, default 8), it is
told so, and whole-file reads turn into definition outlines until an edit lands.

The CodeGraph MCP server is discovered from `.mcp.json` or `~/.claude.json`; `RECKON_CODEGRAPH_MCP` overrides it.
On Windows, write the server command with forward slashes, or just `codegraph` on `PATH`.

## 📝 Editing code

| Tool | What it does |
|---|---|
| `edit_file` | The preferred editor: replace an exact, unique snippet. `replace_all` reports how many sites changed; `expect_count` rejects an unexpected number of matches; `occurrence: N` targets one of several identical matches; `new_string_command` takes the replacement from a command's output. |
| `edit_range` | Replace a line range. `expect_first_line` and `expect_last_line` guard against a stale range; without them the file must have been read in this run. |
| `edit_in_symbol` | Edit inside a named function, method or class, so an identical line in another function stays untouched. Works on any repository; a CodeGraph index improves it. |
| `write_file` | Create a file, or append with `append: true`. Refuses to shrink a substantial existing file by more than half unless `allow_shrink: true`. `content_command` takes the content from a command's output. |
| `apply_patch` | Apply a unified diff. |
| `delete_file` | Remove the agent's own scratch files. Obvious leftovers it created are cleaned at the end; your files never are. |
| `restore_file` | Restore a file from the run's checkpoint. |
| `update_plan` | A checklist the agent keeps across iterations. |

With `--patch-only` (or `RECKON_PATCH_ONLY=1`), existing files can change only through `edit_file`, `edit_range` and
`apply_patch`; `write_file` may only create new files.

Every file the agent **creates** gets one provenance line (a header comment in code, a footer line in
documentation). Edits to existing files, fixtures, generated output and files without comment syntax are never
stamped. `RECKON_PROVENANCE=0` turns this off.

## 🎯 Edit reliability

DeepSeek's edit loop is less reliable than its review. A model can describe an edit instead of making it. Reckon
handles this mechanically:

- **Plan, then edit.** For a task phrased by meaning, the agent first locates every target and records each one's
  exact anchor or line range, then runs one self-critique pass for a missed second copy or cross-file reference.
  Recorded anchors are checked against the file before editing. Large plans are applied in batches.
  `RECKON_PLAN=0` disables this stage.
- **Nudge, then force.** A run that keeps inspecting without editing is told to edit. If it still does not, the
  harness forces a fresh read of the target and then the edit.
- **Recovered tool calls.** A tool call the model wrote as prose is recovered and executed.
- **Landed edits count, not edit calls.** A run that applied zero edits is NOT DONE; it cannot pass as finished.
- **Final check.** A run that reaches its limit with unverified edits spends one turn on a quick check
  (`node --check` or the project's test) before summarising.
- **Live syntax check.** After each edit, a JavaScript file gets `node --check` and a Python file a parse check
  (`RECKON_LIVE_DIAGNOSTICS`, default on). `RECKON_FORMAT=1` also runs the project's own formatter.

The failure mode is safe: no destructive git commands, no silent truncation, and an honest "no edits applied" with
the changes it would have made. For very large multi-file refactors, your main agent may still be the better tool.

## 📏 Budgets and limits

| Setting | Default | What it limits |
|---|---|---|
| `--max-iterations`, `RECKON_MAX_ITERATIONS` | 16 for an anchored write, 30 for an open write or read-only task | Tool-use iterations (up to 400). A planning budget is added for open tasks, and the budget extends while edits are landing. |
| `RECKON_MAX_RESUME_RETRIES` | 3 | Automatic resumes when edits are applied but unfinished at the budget. `RECKON_AUTO_RETRY=0` disables them. |
| `RECKON_RUN_TIMEOUT_MS` | sized at start | The whole-run wall clock. Unset, it is sized from the budget and this workspace's measured pace, at least 60 minutes and at most `RECKON_RUN_TIMEOUT_MAX_MS` (4 hours). |
| `RECKON_TIMEOUT_MS` | 20 minutes | One API request. |
| `RECKON_STREAM_IDLE_MS` | 2 minutes | Silence on a streamed response before it is aborted. |
| `RECKON_MAX_OUTPUT_TOKENS` | provider default | The completion's `max_tokens`. Raise it for runs that write large files in one call. |
| `RECKON_BACKGROUND_MAX_MS` | 1 hour | A background command. A `run_command` still running at its timeout keeps running as a background task instead of being killed; every background task is stopped at the end of the run. |

Transient API failures (429, 5xx, network) are retried up to twice with backoff, honouring `Retry-After`.

## 💸 Cost

- **Prefix caching.** DeepSeek caches a repeated message prefix. Reckon keeps the history byte-stable on normal
  runs so the prefix stays cached, and compacts it only when it grows large. The footer shows
  `tokens: … (N cached)`.
- **Lean reads.** Repeated reads are deduplicated and repeated whole-file reads turn into outlines. The footer
  reports the tokens saved.
- **Cost estimate.** Every run prints `cost: ≈$… (est.)`, priced with `RECKON_PRICE_INPUT_HIT`,
  `RECKON_PRICE_INPUT_MISS` and `RECKON_PRICE_OUTPUT` (USD per million tokens).
- **Hard ceiling.** `RECKON_MAX_USD` caps new model requests for one task chain: the run, its gate loops, resumes,
  best-of-N candidates and judges. When the recorded spend reaches it, the run stops with a PARTIAL report and keeps
  its edits. A request already in flight is still billed.
- **Balance.** `RECKON_SHOW_BALANCE=1` prints the account balance beside the estimate (one free request).

## 🔗 See also

- [Gates and methods](04-gates-and-methods.md) — what the agent is asked to prove.
- [Memory and skills](06-memory-and-skills.md) — how past runs shorten the search.
- [Configuration](07-configuration.md) — every setting.
