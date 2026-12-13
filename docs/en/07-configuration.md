# 🔧 Configuration

<img src="../assets/pets/pet-robot-needs-setup.png" alt="A pixel robot with a wrench" width="64" height="64" align="right">

Good news: Reckon is configured with plain environment variables. 🎛️ Set them in the shell that launches your host
(Claude Code, Codex CLI or OpenCode); the engine inherits them. Flags on a single run, such as `--until` or
`--model`, override them.

```bash
node core/scripts/reckon-companion.mjs help-config         # the catalog, grouped, plus a check of your environment
node core/scripts/reckon-companion.mjs help-config --all   # also internal and debug settings
```

A run warns, without stopping, about a misspelled, mistyped, out-of-range or ineffective `RECKON_*` variable.
Boolean settings take `1`/`true`/`on` or `0`/`false`/`off`.

## 📑 On this page

- [Connection and models](#-connection-and-models)
- [Run budgets and pacing](#-run-budgets-and-pacing)
- [Cost](#-cost)
- [Exit gates](#-exit-gates)
- [Completion holds](#-completion-holds)
- [Methods, planning and jobs](#-methods-planning-and-jobs)
- [Ports and large builds](#-ports-and-large-builds)
- [Verification probes](#-verification-probes)
- [Scanners](#-scanners)
- [Orchestration and judges](#-orchestration-and-judges)
- [Reviews](#-reviews)
- [Memory, skills and rules](#-memory-skills-and-rules)
- [Safety](#-safety)
- [Tools, MCP and web](#-tools-mcp-and-web)
- [Host integration](#-host-integration)

## 🌐 Connection and models

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_API_KEY` | — | API key. Required unless `RECKON_API_KEYS` is set. Never passed to a subprocess. |
| `RECKON_API_KEYS` | — | JSON array of 1 to 16 keys for the main provider. Rotated only on rate-limit or quota responses, within the normal retry budget. |
| `RECKON_BASE_URL` | `https://api.deepseek.com` | Any OpenAI-compatible endpoint. Alibaba Cloud Model Studio (DashScope) is recognised: reasoning is sent as its `enable_thinking`. |
| `RECKON_AUX_MODEL` | `deepseek-v4-flash` | Model for the engine's helper calls (classification, the task-contract check, the result assessment). Required on Model Studio, for example `qwen3.8-flash`. |
| `RECKON_PROFILE` | `standard` | `lean`: a short system prompt, no advice preambles and eight basic tools in short form; every guard, the agreed check and the result assessment stay. Experimental. |
| `RECKON_STRICT_TOOLS` | off | Strict JSON-schema tool calling (DeepSeek beta endpoint). |
| `RECKON_JSON_PREFIX` | off | Pin structured review output to a leading `{` (beta). |
| `RECKON_TIMEOUT_MS` | 1200000 (20 min) | Budget for one API request. |
| `RECKON_STREAM_IDLE_MS` | 120000 | Abort a streamed response that is silent this long. `0` disables. |
| `RECKON_LANGUAGE` | `auto` | Language for questions, cards and answers. `auto` follows the locale; a tag such as `en-US` overrides it. A language you ask for in the task always wins. Code and keys stay unchanged. |
| `RECKON_RO_EFFORT` | `low` | Effort for read-only tasks when `--effort` is not given. `off` uses the engine default. |
| `RECKON_THINKING_SPLIT` | off | Plan with thinking on, edit with thinking off. |
| `RECKON_REASONING_PASSBACK` | `off` | Send earlier reasoning back in thinking-mode tool loops, as DeepSeek's reference template does. |
| `RECKON_LOG_REASONING` | `brief` | How much reasoning reaches the job log: `off`, `brief`, `full`. |
| `RECKON_MAX_OUTPUT_TOKENS` | provider default | The completion's `max_tokens` (at least 256). |
| `RECKON_VISION_MODEL` | `deepseek-v4-flash-vision-exp` | Model that transcribes `--image` attachments. |
| `RECKON_IMAGE_DETAIL` | API default | `low`, `high`, `original` or `auto`. |
| `RECKON_EXECUTOR_VISION` | off | Send images to the executor model directly. Set only if the endpoint accepts images. |

## ⏳ Run budgets and pacing

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_MAX_ITERATIONS` | 16 (30 for open or read-only tasks) | Tool-use iterations per run, up to 400. Also `--max-iterations`. |
| `RECKON_RUN_TIMEOUT_MS` | sized at start | Whole-run wall clock. Unset: sized from the budget and measured pace, at least 60 min. `0` disables. |
| `RECKON_RUN_TIMEOUT_MAX_MS` | 14400000 (4 h) | Cap on the sized clock. `0` removes the cap. |
| `RECKON_AUTO_RETRY` | on | Resume automatically after a zero-edit or partial finish at the budget. |
| `RECKON_MAX_RESUME_RETRIES` | 3 | Chained automatic resumes (1 to 10). |
| `RECKON_BACKGROUND_MAX_MS` | 3600000 | Hard cap on one background command. |
| `RECKON_PROGRESS_EVERY` | 10 | Progress line in the log every N steps. `0` mutes it. |
| `RECKON_SELF_STATUS_EVERY` | 10 | Give the agent its own budget and clock every N steps. `0` mutes it. |
| `RECKON_LOOP_LIMIT` | 4 | Identical consecutive tool calls that count as a loop. `0` disables. |
| `RECKON_TOOL_ERROR_LIMIT` | 3 | Same-tool, same-error streak before a nudge to change tactics. `0` disables. |
| `RECKON_LOCKIN_WINDOW` | 8 | Window for detecting churn on one target without a new edit. `0` disables. |
| `RECKON_EXPLORATION_RATIO` | 8 | Read and search calls per applied edit before reads turn into outlines. `0` disables. |
| `RECKON_FOCUS_CHAIN_INTERVAL` | 8 | Iterations before an untouched checklist is shown again. `0` disables. |
| `RECKON_READ_PAGING_CAP` | 3 | Consecutive whole-file reads before the next becomes an outline. |
| `RECKON_READ_RUN_CAP` | 30 | Whole-file reads per run before outlines. |
| `RECKON_READ_DEDUP` | on | A byte-identical re-read returns a short reference. |
| `RECKON_COMPACTION_RECOVER` | on | Save compacted history to `.reckon/compaction/` for exact lookup. |

## 💸 Cost

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_MAX_USD` | 0 (no cap) | Hard ceiling in USD on new model requests for one task chain or review. An invalid value refuses the run. |
| `RECKON_PRICE_INPUT_HIT` | 0.07 | USD per million cache-hit input tokens. |
| `RECKON_PRICE_INPUT_MISS` | 0.27 | USD per million cache-miss input tokens. |
| `RECKON_PRICE_OUTPUT` | 1.1 | USD per million output tokens. A complete set of the three prices any model. |
| `RECKON_SHOW_BALANCE` | off | Print the account balance in the run footer. |

## 🚦 Exit gates

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_GATE` | — | Default gate command for every write run (same as `--until`). |
| `RECKON_MAX_GATE_LOOPS` | 3 | Fix-and-recheck loops (1 to 10). |
| `RECKON_GATE_REGRESSION_STOP` | 2 | Stop after this many consecutive runs that raise the failing-test count. `0` disables. |
| `RECKON_GATE_REPEAT_STOP` | 2 | Stop after this many consecutive identical failures. `0` disables. |
| `RECKON_GATE_STEP_TIMEOUT_MS` | from the ledger | Per-step limit. Unset: three times the last measured duration, at least 120 s. `0` disables. |
| `RECKON_GATE_BASELINE` | off | Measure the chain once before the first model turn (same as `--gate-baseline`). |
| `RECKON_GATE_ALLOW_ZERO_TESTS` | off | Let a step that ran 0 tests pass. |
| `RECKON_GATE_ALLOW_FAIL` | — | Comma-separated failing-test patterns allowed through the gate (same as `--gate-allow-fail`). |
| `RECKON_HIDDEN_GATE` | — | A held-out check the model never sees. Red is a NOT DONE reason. |
| `RECKON_HIDDEN_GATE_REVEAL` | off | Show a red held-out check to the model for one fix loop. |
| `RECKON_AUTO_VERIFY` | on | For a write task without a gate, infer and run one project check after the run. |
| `RECKON_DEBUG_GATE` | off | Trace each gate step: command, directory, exit code, output tail. |

## ✋ Completion holds

Each of these lifts one finish check. Use them when the check does not fit the task, not to make a run green.

| Variable | Default | Lifts |
|---|---|---|
| `RECKON_ALLOW_MISSING_TESTS` | off | A task that asked for tests but added none. |
| `RECKON_ALLOW_PARTIAL_BRIEF` | off | A multi-part brief whose parts name files or identifiers the run never touched. |
| `RECKON_ALLOW_UNFINISHED_PLAN` | off | Finishing with open items on the agent's own checklist. |
| `RECKON_ALLOW_UNREQUESTED_TESTS` | off | Leaving a test file the request never asked for. |
| `RECKON_ALLOW_UNVERIFIED_DOCS` | off | A documentation-heavy run that ended before its docs were checked against the code. |
| `RECKON_ALLOW_NO_PROFILE` | off | An `optimize` run that never ran a profiler. |
| `RECKON_ALLOW_ORACLE_UPDATE` | off | Editing existing tests the verdict depends on (each edit is still reported). |
| `RECKON_ALLOW_DESTRUCTIVE_MIGRATION` | off | A migration that drops or truncates data when the brief did not ask for it. |
| `RECKON_ALLOW_UNREADY` | off | A DONE run the readiness review judged not ready on high-severity concerns. |
| `RECKON_ALLOW_UNCLASSIFIED` | off | Running a brief that could not be classified and that the fallback patterns cannot read. |
| `RECKON_PROTECT_TESTS` | auto | Force the protection of existing tests on or off. Unset: on for bugfix, reproduce, tdd and any gated run. |
| `RECKON_COMPLETENESS` | `default` | `strict` makes every open, claimed, declared or blocked obligation a NOT DONE reason; `auto` is strict for ports. |

## 🧪 Methods, planning and jobs

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_METHOD` | — | `tdd`, `ddd`, `bugfix`, `reproduce`, `measure`, `optimize`, `research`, `port` or `auto` (same as `--method`). |
| `RECKON_TIER_DEFAULT` | — | Tier for runs that name none: `quick`, `deep`, `campaign` or `auto`. |
| `RECKON_SEMANTIC_CLASSIFY` | on | Classify the brief by meaning with one cheap model call; patterns are the fallback. |
| `RECKON_PLAN` | on | The plan and self-critique stage before open write edits. |
| `RECKON_DEEP_REASON` | off | A heavier structured reflection when a write run stalls. |
| `RECKON_CONTRACT` | — | Path to an external spec the work must conform to (same as `--contract`). |
| `RECKON_PATCH_ONLY` | off | Existing files change only through surgical edits (same as `--patch-only`). |
| `RECKON_WORKTREE` | off | Run in a separate worktree (same as `--worktree`). |
| `RECKON_PLAN_HANDOFF` | off | On an incomplete run, write `.reckon/plan.md` for a clean restart. |
| `RECKON_ASK_USER` | off | Let a tracked job ask you a blocking question; answer with `/reckon:steer`. |
| `RECKON_ASK_TIMEOUT_MS` | 600000 | How long a job waits for the answer before proceeding on its stated assumption. |
| `RECKON_REFINE_MODEL` | runtime model | Model used by `refine`. |
| `RECKON_REFINE_MAX_QUESTIONS` | 5 | Questions per `refine` round (1 to 8). |
| `RECKON_EVENTS` | on | Write a typed event stream (`<job>.events.ndjson`) beside each job log. |
| `RECKON_SERVE_PORT` | `7710` | Port for `serve`. `--port` overrides it; `--port 0` picks a free one. |
| `RECKON_SERVE_WORKSPACES` | — | Allowed workspaces for `serve`, separated by `:` on Linux and macOS, `;` on Windows. `--workspace` can be repeated instead. |
| `RECKON_SERVE_BIND` | — | Extra private address(es) for `serve` on the same port (same as `--bind`). For a client on the same host that cannot reach loopback, such as a container on the Docker bridge (`172.17.0.1`). Serves the Agent Card and A2A only. |
| `RECKON_SERVE_ASSISTANT` | on | `off` turns off the dashboard's help assistant. |
| `RECKON_SERVE_ASSISTANT_DAILY` | `50` | Most help-assistant questions per local day; each answer is a paid model call on `RECKON_API_KEY`. |

## 📦 Ports and large builds

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_ALLOW_PARTIAL_PORT` | off | Accept a `port` run with source symbols neither ported nor declared skipped. |
| `RECKON_ALLOW_UNDOCUMENTED_PORT` | off | Accept a `port` run that created target code but no user documentation. |
| `RECKON_PORT_BLOCKS` | on | Split a large port into dependency-ordered blocks, each with its own gate step. |
| `RECKON_PORT_BLOCK_LINES` | 3000 | Source lines per port block (500 to 8000). |
| `RECKON_SPEC_BLOCKS` | on | Split a build from documentation into blocks of documented units. |
| `RECKON_SPEC_BLOCK_UNITS` | 8 | Documented units per spec block (3 to 40). |

## 🔬 Verification probes

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_AUTO_MUTATION` | on | Small mutation probe when the green gate rests on a test written in this run. |
| `RECKON_MUTATION_CHECK` | `off` | Mutation testing of changed lines: `on` (6) or 1 to 20 mutants. |
| `RECKON_LUCKY_PASS_CHECK` | off | On a bugfix green, revert and re-run the gate to prove it exercises the fix. |
| `RECKON_DIVERSE_TESTS` | off | Independent acceptance tests written from the task, run against the result. |
| `RECKON_PARITY_CHECK` | off | Run mirrored JavaScript and Python functions in both runtimes and compare. Executes project code. |
| `RECKON_METAMORPHIC` | `off` | `spec`/`cma`, `check`/`mpt`, or `on`/`both`. |
| `RECKON_METAMORPHIC_FN` | — | The function for `check` mode. |
| `RECKON_DIAGNOSTICS` | off | Run the project's compiler or linter on the changed files after the run. |
| `RECKON_LIVE_DIAGNOSTICS` | on | Syntax-check each file right after it is edited. |
| `RECKON_FORMAT` | off | Run the project's own formatter on each edited file. |
| `RECKON_SMOKE` | `off` | Load changed JavaScript files in a VM and flag a top-level `ReferenceError`. |
| `RECKON_BRIEF_JUDGE` | off | A checklist from the brief, judged after the run against the diff. Two model calls. |
| `RECKON_READINESS` | off | A readiness judgement beside the verdict. Also runs when the brief asks for maximum rigour. |

## 🔍 Scanners

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_SCANNERS` | `all` | `core` runs only the language-general scanners. |
| `RECKON_LOOKUP_TABLE_MIN` | 60 | Size of a literal table that is flagged as a possible hardcoded answer. `0` disables. |
| `RECKON_GODFILE_LINES` | 1500 | Size above which growing a file is flagged. `0` disables. |
| `RECKON_GODFILE_MIN_GROWTH` | 200 | Lines added before that advisory fires. |
| `RECKON_PATCH_SCOPE_MAX` | 5 | Source files a bugfix may touch before a wide-diff advisory. `0` disables. |
| `RECKON_METRICS` | on | Project size and test-count baseline in `.reckon/metrics.json`, with a note when a run worsens it. |
| `RECKON_SHARED_CODE_PATHS` | — | Extra globs of shared code, beside the built-in list (auth, guards, middleware, permissions, errors, status). |

## 🎯 Orchestration and judges

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_SAMPLES` | 1 | Best-of-N in isolated worktrees (up to 8). Needs a gate and a clean tracked tree. |
| `RECKON_JUDGES` | `0` | Faithfulness judges over best-of-N passers: `on` (3) or 1 to 5. Needs `RECKON_SAMPLES` above 1. |
| `RECKON_EVOLVE` | off | Genetic loop over best-of-N. |
| `RECKON_GENERATIONS` | 2 | Generations for `RECKON_EVOLVE` (1 to 5). |
| `RECKON_SUBTASKS` | 0 | Split into up to 6 fresh-context sub-tasks. |
| `RECKON_PLAN_PANEL` | `0` | Draft and pick among approaches before coding: `on` (3) or 1 to 5. |
| `RECKON_AUTO_REVERT` | off | Roll back a change that broke a previously passing gate. |
| `RECKON_JUDGE_LOGPROBS` | on | Continuous judge scores from token probabilities, where available. |
| `RECKON_JUDGE_MODEL` | executor model | Model for judges, selectors and primary review critics. |
| `RECKON_JUDGE_BASE_URL` | main endpoint | Endpoint for the judge. Another origin needs its own key. |
| `RECKON_JUDGE_API_KEY` | main key (same origin only) | Judge credential. Never passed to subprocesses. |

## 📝 Reviews

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_REVIEW_PANEL` | `0` | Parallel critics with separate lenses: `on` (3) or 2 to 5. |
| `RECKON_REVIEW_MODEL` | — | An additional generalist reviewer on another model. |
| `RECKON_REVIEW_BASE_URL` | main endpoint | Endpoint for that reviewer. |
| `RECKON_REVIEW_API_KEY` | main key (same origin only) | Key for that reviewer. |
| `RECKON_CROSS_EXAM` | on | A finding whose citation fails every check goes back to its author once; a correction is re-verified. |
| `RECKON_ADVERSARIAL_VECTORS` | 0 | Each critic must account for at least N failure hypotheses (1 to 10). Reported, never a verdict. |
| `RECKON_DEBATE` | off | Critic, defender and judge debate over the most severe findings (same as `--debate`). |
| `RECKON_DEBATE_ROUNDS` | 2 | Exchanges per finding (1 to 3). |
| `RECKON_DEBATE_MAX_FINDINGS` | 3 | Findings debated, critical and high only (1 to 5). |
| `RECKON_DEBATE_JUDGE_MODEL` | — | Required for a debate; must differ from the critic's and defender's model. |
| `RECKON_DEBATE_JUDGE_BASE_URL` | main endpoint | Endpoint for the debate judge. |
| `RECKON_DEBATE_JUDGE_API_KEY` | main key | Key for the debate judge. |

## 🧠 Memory, skills and rules

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_MEMORY` | on | Project memory in `.reckon/memory.json`. |
| `RECKON_LEARN_SKILLS` | off | Learn candidate skills from runs that passed their gate. |
| `RECKON_LEARN_SKILLS_ENRICH` | off | Write the learned procedure from the real diff with a separate model call. |
| `RECKON_SKILL_TTL_DAYS` | 30 | Prune stale candidates and demote long-unused skills. `0` disables. |
| `RECKON_PROJECT_RULES` | on | Inject the repository's rules files as labelled project rules. |

## 🔒 Safety

See [Safety and isolation](08-safety-and-isolation.md) for what these protect and what they do not.

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_PROTECT_PATHS` | — | Globs of judging files the agent may not change. |
| `RECKON_FORBIDDEN_PATHS` | — | Paths the agent may never write (same as `--forbidden`). |
| `RECKON_ALLOW_OUTBOUND` | off | Allow outbound shell actions such as `git push`, publish and deploy. |
| `RECKON_ENV_KEEP` | — | Secret-shaped variable names to keep in gate and command environments. Reckon's own keys are always removed. |
| `RECKON_ISOLATION` | `off` | `required` or `experimental` OS isolation for every project command. |
| `RECKON_ISOLATION_NETWORK` | `deny` | `allow` gives isolated commands network access (needed by installs such as `npm ci`). |
| `RECKON_ISOLATION_PATHS` | — | Extra directories an isolated command may read. |
| `RECKON_ISOLATION_WRITE_PATHS` | — | Extra directories an isolated command may write. |
| `RECKON_PROJECT_TRUST` | `ask` | Trust for MCP servers, hooks and skills that arrive with a checkout: `ask`, `allow` or `deny`. |
| `RECKON_GUARD_BASH` | off | Arm the Claude Code hook that denies catastrophic Bash commands in your own session. |
| `RECKON_HOOKS` | — | Operator hook modules: `1` loads `.reckon/hooks/*.mjs`, a path loads that directory. |
| `RECKON_PROVENANCE` | on | Stamp files the agent creates with one provenance line. |

## 🔌 Tools, MCP and web

| Variable | Default | Meaning |
|---|---|---|
| `RECKON_CODEGRAPH_MCP` | discovered | Force the CodeGraph MCP server (JSON `{command,args,env}` or a command). |
| `RECKON_MCP_SERVERS` | — | Comma-separated stdio MCP servers to forward to the agent, or `*`. |
| `RECKON_MCP_TOOL_POLICY` | — | JSON map of forwarded tool names to their effect (`read`, `local-write`, `local-delete`, `external-write`, `external-delete`, `send`). |
| `RECKON_MCP_DISCOVERY` | off | Tell the agent which configured servers exist but are not forwarded. |
| `RECKON_WEB_ALLOWLIST` | — | Hosts that forwarded web fetches may reach. |
| `TAVILY_API_KEY` / `RECKON_TAVILY_KEY` | — | Enables the native `web_search` tool with Tavily. |
| `KEENABLE_API_KEY` / `RECKON_KEENABLE_KEY` | — | Enables `web_search` with Keenable. |
| `RECKON_KEENABLE_PUBLIC` | off | Use Keenable's keyless, rate-limited endpoint. |
| `RECKON_WEB_PROVIDER` | — | `keenable` or `tavily` when both are configured. |
| `RECKON_PAPER_SEARCH` | auto | `paper_search` over OpenAlex: mounted for `--method research`; `1` or `0` forces it. |
| `RECKON_OPENALEX_MAILTO` | — | Contact address for OpenAlex's polite pool. |
| `RECKON_RESEARCH_ROUNDS` | 3 | Search and critique rounds for the `research` command (1 to 6). |
| `RECKON_RESEARCH_VERIFY` | on | Check each claim in a research brief against its sources. |
| `RECKON_EVAL_MODE` | off | Block fetches to version-control hosts during benchmarks. |
| `RECKON_EVAL_VCS_HOSTS` | — | Extra hosts to block in eval mode. |
| `RECKON_CODE_MODE` | off | Offer `run_program`, a bounded JSON program over the tools already mounted. |
| `RECKON_MCP_SOCKET_PORT` | — | Serve MCP over a loopback (`127.0.0.1`) socket instead of stdio; `0` picks a free port. Needs `RECKON_MCP_SOCKET_TOKEN`. |
| `RECKON_MCP_SOCKET_TOKEN` | — | Shared secret for that socket (32 to 256 characters). |

## 🤝 Host integration

These are read by the port glue rather than the engine catalog.

| Variable | Meaning |
|---|---|
| `RECKON_WORKSPACE` | The project the Codex or OpenCode MCP server works on when a tool call gives no `workspace`. Set by the installers. |
| `RECKON_COMPANION_ROOT` | Where the MCP server finds the engine, if the checkout moved. The engine root (`<repo>/core`) or the repository root. |
| `CLAUDE_PLUGIN_DATA` | Set by Claude Code. Job and thread state live under it; without it, under the OS temp directory. |
