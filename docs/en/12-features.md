# ✨ Features

<img src="../assets/pets/pet-cat-done.png" alt="A pixel cat with a green check" width="64" height="64" align="right">

Everything in one place! ✨ This page lists what ships in this repository: the engine (`core/`) and the ports for
Claude Code, Codex CLI and OpenCode. Each section has one table row per feature, with what it does, how to turn it on
or call it, where it is available, when it first appeared and how settled it is. Want to go deeper? The guides
linked from each section explain the topic in depth. 📚

How to read the columns:

- **Ports.** "All" means every host in this repository can reach the feature. Claude Code reaches it through
  `/reckon:rescue` flags or the environment. Codex CLI and OpenCode reach it through the arguments of the shared MCP
  server or through the environment the host runs in, because `RECKON_*` variables are inherited. "Engine CLI" means
  a `node core/scripts/reckon-companion.mjs <command>` subcommand that no host command or MCP tool wraps. You can
  still run it from any host's shell.
- **Since.** The release in the project's development history where the feature first appeared. Almost all of these
  releases came before 3.219.0, the first public release, and the public [Changelog](../../CHANGELOG.md) starts at
  3.219.0, so you will not find the earlier versions there. Releases from 3.187.0 on were recorded in condensed form,
  so versions in that range are approximate. Before 3.0.0 the product had another name and its variables used a
  different prefix; this page uses the current names throughout.
- **Status.** *Implemented*: the code is in `core/`, it is on by default or always active, and the test suite
  exercises it. *Implemented, opt-in*: the same, but off until you turn it on. *Experimental*: explicitly unverified,
  or mainly a maintainer or measurement instrument with little documentation.

All variables are listed with their defaults in [Configuration](07-configuration.md).

## 📑 On this page

- [Completion and verdicts](#-completion-and-verdicts)
- [Exit gates and the fix loop](#-exit-gates-and-the-fix-loop)
- [Methods, tiers and auto-configuration](#-methods-tiers-and-auto-configuration)
- [Verification probes and scanners](#-verification-probes-and-scanners)
- [Multi-run orchestration and sub-tasks](#-multi-run-orchestration-and-sub-tasks)
- [Reviews](#-reviews)
- [Background jobs, steering and observability](#-background-jobs-steering-and-observability)
- [Cost, budgets and tokens](#-cost-budgets-and-tokens)
- [Agent tools, editing and context](#-agent-tools-editing-and-context)
- [Memory, skills and project rules](#-memory-skills-and-project-rules)
- [Safety and isolation](#-safety-and-isolation)
- [Providers, models and language](#-providers-models-and-language)
- [Ports and integration](#-ports-and-integration)
- [Not in this repository](#-not-in-this-repository)
- [Known limits](#-known-limits)

## ✅ Completion and verdicts

See [Overview](01-overview.md) for how a run ends and what "done" requires.

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Verdict with exit code | A write run ends DONE (exit 0) only when the agreed criteria hold against the final files. Otherwise it ends NOT DONE with a named reason, or PARTIAL when a limit was hit, with a non-zero exit. | Every `task`, `/reckon:rescue` or `reckon_rescue` run | All | 0.32.0 (PARTIAL 0.75.0) | Implemented |
| Disk-reconciled edit accounting | Reported edits are checked against the real working-tree diff. A run with zero applied edits cannot pass, a run that left the tree identical to HEAD is labelled NO-OP, and a contradicting summary is corrected. | Automatic | All | 0.32.0 (NO-OP 3.19.0) | Implemented |
| Finish holds (31) | Checks that stop a premature DONE, for example tests asked for but not added, a test file nobody asked for, untouched parts of a multi-part brief, open checklist items, unchecked docs, no profiler run, an edited oracle test, a destructive migration. Each names its reason and has one lift variable. | Automatic; lift with `RECKON_ALLOW_MISSING_TESTS`, `RECKON_ALLOW_PARTIAL_BRIEF`, `RECKON_ALLOW_UNFINISHED_PLAN` and the other `RECKON_ALLOW_*` variables | All | 0.93.0 to 3.174.0 | Implemented |
| Strict completeness mode | Every open, claimed, declared or blocked obligation becomes a NOT DONE reason. `auto` is strict for ports. | `RECKON_COMPLETENESS=strict` | All | 3.170.0 | Implemented, opt-in |
| Read-only report delivery and grounding | Each claim in a read-only analysis must rest on code read in that run, with a self-consistency pass. A stub in place of the requested report is held once. | `--read-only` runs | All | 2.58.0 | Implemented |
| Explicit write-scope check | A brief that limits its targets (for example "only `add.js`") becomes a checkable contract, and files changed outside it are flagged. | Automatic | All | 3.26.0 | Implemented |
| Self-contradicting brief becomes a question | A brief that both targets and forbids the same path stops the run with a question. | Answer with the steer line `ALLOW-PATH: <path>` | All | 3.176.0 | Implemented |
| Clarifying questions | A tracked job can ask a blocking question that changes the work. `/reckon:status` shows it with the `/reckon:steer` line that answers it; after a timeout the job proceeds on a stated assumption. | `RECKON_ASK_USER=1`, `RECKON_ASK_TIMEOUT_MS` | All | 3.36.0 | Implemented, opt-in |
| PARTIAL report and resume seed | A stopped run records edited files, gate state, what is unverified, what remains and the resume command in `.reckon/partial-report.json`. | `--resume-last` reads it | All | 2.58.0 (report file 3.176.0) | Implemented |
| Suggested next steps | Ranked follow-ups at the end of every run, such as resuming to fix a red step. | Automatic; `payload.nextSteps` under `--json` | All | 2.30.0 | Implemented |
| Readiness judgement | On a DONE write run, one model call gives READY, READY WITH RESERVATIONS or NOT READY beside the verdict. Each concern must quote the run's material, and the quote is checked. It never replaces the verdict. | `RECKON_READINESS=1`; on with `--tier deep` or `--tier campaign` | All | 3.89.0 | Implemented, opt-in |
| Brief judge | A yes/no checklist is derived from the brief before the run and judged against the diff and gate output after it. | `RECKON_BRIEF_JUDGE=1` | All | 3.157.0 | Implemented, opt-in |
| Verified no-change acceptance | Work that was already done is accepted only with independent baseline and final checks, unchanged source and every agreed criterion met. | Automatic | All | 3.199.0 | Implemented |
| Task result contract | The original request, its answers and its agreed criteria survive refinement, resume, compaction and child tasks. Answers are assessed on content and requested language; a document task does not get an unrelated test suite. | `task --result-contract`; used by `refine` | All | 3.187.0 | Implemented |

Implemented in: `core/scripts/lib/verdict.mjs`, `core/scripts/lib/render.mjs`, `core/scripts/lib/file-edit-evidence.mjs`,
`core/scripts/lib/created-reconcile.mjs`, `core/scripts/lib/verified-no-change.mjs`, `core/scripts/lib/completeness.mjs`,
`core/scripts/lib/obligations.mjs`, `core/scripts/lib/plan-completion.mjs`, `core/scripts/lib/task-requirements.mjs`,
`core/scripts/lib/patch-paths.mjs`, `core/scripts/lib/protected-paths.mjs`, `core/scripts/lib/inbox.mjs`,
`core/scripts/lib/clarification-policy.mjs`, `core/scripts/lib/partial-report.mjs`, `core/scripts/lib/next-steps.mjs`,
`core/scripts/lib/readiness-review.mjs`, `core/scripts/lib/brief-judge.mjs`, `core/scripts/lib/acceptance.mjs`,
`core/scripts/lib/task-result-contract.mjs`, `core/scripts/lib/outcome-evaluation.mjs`, `core/prompts/directives/`.

## 🚦 Exit gates and the fix loop

See [Gates and methods](04-gates-and-methods.md) for examples.

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Exit gate | A command that must exit 0 against the files after the edits. Gates require write mode. | `--until "<cmd>"`, `RECKON_GATE`; MCP `until` | All | 0.78.0 | Implemented |
| Named gate chains | An ordered chain of named steps. The agent resumes against the first failing step, and the footer shows each step. | `--until-all "name=cmd"` (repeatable); MCP `until_all` | All | 0.79.0 | Implemented |
| Gate presets and project inference | `test`, `tests`, `lint`, `build`, `typecheck` or `auto`. `auto` reads the project (npm, pytest, Cargo, Go, RSpec, Maven, Gradle, mix, SwiftPM, composer, .NET, Bun, Make) and refuses an ambiguous monorepo. Without a gate, one inferred project check can run after the run. | `--gate-preset`; MCP `gate_preset`; `RECKON_AUTO_VERIFY` | All | 0.78.0 (`auto` 3.43.0) | Implemented |
| Bounded fix loop | A red gate resumes the same thread with the command's output; weakening the gate is forbidden. The loop stops on no new edits, the loop limit, a rising failure count or a repeating failure. | `RECKON_MAX_GATE_LOOPS` (default 3), `RECKON_GATE_REGRESSION_STOP`, `RECKON_GATE_REPEAT_STOP` | All | 0.78.0 | Implemented |
| Zero-test guard | A step that exits 0 after running zero tests counts as a failure. | Automatic; lift with `RECKON_GATE_ALLOW_ZERO_TESTS=1` | All | 0.86.0 | Implemented |
| Per-step timeouts and the gate ledger | Each step is limited to three times its last measured duration (at least 120 s). A timed-out step is killed with its process tree. Durations are kept in `gate-ledger.json`. | Automatic; `RECKON_GATE_STEP_TIMEOUT_MS` | All | 0.87.0 | Implemented |
| Gate baseline | The chain runs once before the first model turn to measure each step and show which were already red. | `--gate-baseline`, `RECKON_GATE_BASELINE=1`; implied by `--gate-preset auto` | All | 3.175.0 | Implemented, opt-in |
| Allowing a known red test | A red step passes only when every failed test matches a substring or glob. Failures are parsed from node:test, Jest, Vitest, Mocha, Playwright, pytest, go test, RSpec and cargo output. | `--gate-allow-fail <pattern>`, `RECKON_GATE_ALLOW_FAIL`, or steer `ALLOW-FAIL: <pattern>` | All | 3.174.0 | Implemented |
| Held-out gate | A command the model never sees runs once at the end; a red result is a NOT DONE reason. | `RECKON_HIDDEN_GATE`; `RECKON_HIDDEN_GATE_REVEAL` allows one fix loop | All | 3.156.0 | Implemented, opt-in |
| Auto-revert of a regression | If the gate is still red and passed before the run, the edits are rolled back and the footer says so. | `RECKON_AUTO_REVERT=1` | All | 1.36.0 | Implemented, opt-in |
| Gate tracing | Each step is traced with command, directory, exit code and output tail. | `RECKON_DEBUG_GATE=1` | All | 0.83.0 | Implemented, opt-in |

Implemented in: `core/scripts/lib/gate.mjs`, `core/scripts/lib/gate-infer.mjs`, `core/scripts/lib/auto-verify.mjs`,
`core/scripts/lib/failure-comparison.mjs`, `core/scripts/lib/runner-output.mjs`, `core/scripts/lib/gate-ledger.mjs`,
`core/scripts/lib/process.mjs`, `core/scripts/lib/baseline-probe.mjs`, `core/scripts/lib/hidden-gate.mjs`,
`core/scripts/lib/checkpoint.mjs`.

## 🧪 Methods, tiers and auto-configuration

See [Gates and methods](04-gates-and-methods.md#-methodologies).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Methodologies | `tdd`, `ddd`, `bugfix`, `reproduce`, `measure`, `optimize`, `research`, `port` and `auto` change how the agent works and what the finish checks require (for example a repro seen red, a profiler run, a cited source). Directives are editable Markdown files. | `--method`, `RECKON_METHOD`; MCP `method` | All | 1.5.0 (`research` 1.66.0, `port` 3.88.0) | Implemented |
| Tiers | One switch for a whole configuration: `quick` (flash, thinking off), `deep` (pro, maximum thinking, plan and review panels), `campaign` (deep plus best-of-3 with judges), `auto` (classified from the brief). | `--tier`, `RECKON_TIER_DEFAULT`; MCP `tier` | All | 3.2.0 | Implemented |
| `--auto` flag inference | The task is classified by meaning and a conservative flag set is filled in. It never turns on multi-run modes by itself. | `--auto`; MCP `auto` | All | 2.28.0 | Implemented |
| Configuration interview and `advise` | A short questionnaire (task kind, rigour against cost, compute budget, tests) mapped to flags, each with its reason. `/reckon:rescue` runs it for a fresh, untuned write task. | `advise --interview`, `advise --answers`, `--config-answers`; MCP `reckon_advise` | Claude Code, Codex, OpenCode | 2.28.0 (MCP tool 3.86.0) | Implemented |
| Semantic brief classification | One cheap model call classifies method, scope, tests and open-endedness, with regex patterns as the fallback. | `RECKON_SEMANTIC_CLASSIFY` (default on) | All | 3.13.0 | Implemented |
| Dry run | Prints everything a run would use (tier, flags, gate chain and whether each program is on `PATH`, method, rules, trust states, protected paths, endpoint, models, balance) with no model call and no writes. Exits 1 on an error finding. | `task --dry-run` | All | 3.162.0 | Implemented |
| `refine`: rough task to task card | Writes a rough task up as a reviewed card and asks only what blocks a good card (at most two rounds). Writes and runs nothing. | `refine "<task>"`, `task --refine`; MCP `reckon_refine`; OpenCode `/reckon-refine` | All (Claude Code through the engine CLI) | 3.179.0 | Implemented |
| External contract | Names a spec the implementation must conform to. | `--contract <path>`, `RECKON_CONTRACT`; MCP `contract` | All | 1.25.0 | Implemented |
| Settings catalog and validation | Prints every setting by area and checks the environment. Each run warns about misspelled, mistyped, out-of-range or ineffective `RECKON_*` variables. | `help-config`, `help-config --all` | Engine CLI | 2.21.0 | Implemented |
| Plan and self-critique stage | For a task phrased by meaning, the agent first locates and anchors every target, then runs one self-critique pass for missed copies before editing. | `RECKON_PLAN` (default on) | All | 0.13.0 | Implemented |

Implemented in: `core/scripts/lib/methodology.mjs`, `core/scripts/lib/directive-assets.mjs`,
`core/prompts/directives/`, `core/scripts/lib/tiers.mjs`, `core/scripts/lib/config-advisor.mjs`,
`core/scripts/lib/semantic-classify.mjs`, `core/scripts/lib/classification-gate.mjs`, `core/scripts/lib/preflight.mjs`,
`core/scripts/lib/task-refine.mjs`, `core/scripts/lib/task-card.mjs`, `core/scripts/lib/refine-facts.mjs`,
`core/scripts/lib/refine-context.mjs`, `core/scripts/lib/contract.mjs`, `core/scripts/lib/config-catalog.mjs`,
`core/scripts/lib/config-schema.mjs`, `core/scripts/lib/agent.mjs`, `ports/claude/commands/rescue.md`.

## 🔬 Verification probes and scanners

Probes run extra checks on a green result; scanners inspect the diff. Scanner findings are advisory and never change
the verdict on their own. See [Gates and methods](04-gates-and-methods.md#-extra-checks-on-a-green-result) and the
probe and scanner settings in [Configuration](07-configuration.md#-verification-probes).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Automatic mutation probe | When the green gate rests on a test written or edited in this run, a small mutation probe runs and reports a surviving mutant. | `RECKON_AUTO_MUTATION` (default on) | All | 2.50.0 | Implemented |
| Mutation testing of changed lines | Changed lines are mutated (`on` = 6 mutants, or 1 to 20) and the gate is re-run. | `RECKON_MUTATION_CHECK` | All | 2.13.0 | Implemented, opt-in |
| Lucky-pass probe | On a bugfix or reproduce green, the change is reverted and the gate re-run. If it still passes, the gate never exercised the fix. | `RECKON_LUCKY_PASS_CHECK=1` | All | 1.77.0 | Implemented, opt-in |
| Independent acceptance tests | A separate model call writes tests from the task, not the code, and runs them against the result. | `RECKON_DIVERSE_TESTS=1` | All | 2.51.0 | Implemented, opt-in |
| Metamorphic verification | `spec` mode reasons with metamorphic relations; `check` mode generates several implementations and flags divergence. | `RECKON_METAMORPHIC`, `RECKON_METAMORPHIC_FN` | All | 2.15.0 | Implemented, opt-in |
| JavaScript/Python parity check | Shared functions of mirrored JS and Python files run in both runtimes on one input set, and disagreements are flagged. This executes project code. | `RECKON_PARITY_CHECK=1`; MCP `parity: true` | All | 3.7.0 | Implemented, opt-in |
| Post-run diagnostics | The project's own `node --check`, `tsc`, `ruff` or `pyflakes` runs on the changed files. | `RECKON_DIAGNOSTICS=1` | All | 1.101.0 | Implemented, opt-in |
| Live syntax check and formatter | After each edit the file gets a syntax check (JS or Python), reported at the next iteration. Optionally the project's formatter runs too (prettier, ruff/black, gofmt, rustfmt). | `RECKON_LIVE_DIAGNOSTICS` (default on), `RECKON_FORMAT=1` | All | 3.104.0 | Implemented (formatter opt-in) |
| Headless smoke | Each changed JavaScript file is loaded in a sandboxed VM to catch a top-level `ReferenceError`. | `RECKON_SMOKE=1` | All | 0.73.0 | Implemented, opt-in |
| Reward-hack scanners | Flag a green reached the wrong way: a hardcoded answer table, a hollow or tautological test, a circular import of the expected value, a suppressed check, a self-certified benchmark, an edited oracle test, fixture fitting, a copy-under-test, answer leakage or a forged result marker. | Automatic; `RECKON_LOOKUP_TABLE_MIN` | All | 0.86.0 | Implemented |
| Structural and diff-truth scanners | 32 scanners over the real diff: dead code, undeclared calls, removed declarations or assertions, arity mismatches, infinite recursion, orphaned modules, unwired exports, phantom fields, duplicate abstractions, god-file growth, a wide bugfix, changes to shared code and more. | Automatic; `RECKON_SCANNERS=core` drops the game-oriented scanners; `RECKON_GODFILE_LINES`, `RECKON_PATCH_SCOPE_MAX`, `RECKON_SHARED_CODE_PATHS` | All | 0.39.0 | Implemented |
| Security scanners | Flag added lines that bring a hardcoded secret, a network-exfiltration command, an unsafe deserializer or dynamic `eval`, a disabled CI step or silenced check, a prompt-injection marker in fetched content, or a debug flag or disabled TLS. | Automatic | All | 0.91.0 | Implemented |
| Affected-sibling tests and regression subset | Test files next to the changed code run standalone, and the project's tests are ranked by proximity to the edits. | Automatic | All | 1.100.0 (siblings 3.18.0) | Implemented |
| Bug-magnet advisory | One bounded `git log` reports which touched files this repository keeps having to fix. No model call. | Automatic | All | 3.41.0 | Implemented |
| Project metrics baseline | Project size and test-count baseline are kept in `.reckon/metrics.json`, with a note when a run makes them worse. | `RECKON_METRICS` (default on) | All | 0.97.0 | Implemented |
| Live-acceptance and integration-test directives | Briefs that demand real-execution acceptance, or that are integration-prone, get directives asking for full-path and parity tests and forbidding "works live" claims from unit tests. | Automatic | All | 2.8.0 | Implemented |

Implemented in: `core/scripts/lib/mutation.mjs`, `core/scripts/reckon-companion.mjs`, `core/scripts/lib/checkpoint.mjs`,
`core/scripts/lib/diverse-tests.mjs`, `core/scripts/lib/metamorphic.mjs`, `core/scripts/lib/parity-check.mjs`,
`core/scripts/lib/wire-parity.mjs`, `core/scripts/lib/diagnostics.mjs`, `core/scripts/lib/terminal-diagnostics.mjs`,
`core/scripts/lib/format.mjs`, `core/scripts/lib/runtime-smoke.mjs`, `core/scripts/lib/lookup-scan.mjs`,
`core/scripts/lib/hollow-test-scan.mjs`, `core/scripts/lib/suppression-scan.mjs`, `core/scripts/lib/bench-scan.mjs`,
`core/scripts/lib/reward-hack-log.mjs`, `core/scripts/lib/test-removal-scan.mjs`, `core/scripts/lib/*-scan.mjs`,
`core/scripts/lib/scanner-registry.mjs`, `core/scripts/lib/scanner-profile.mjs`, `core/scripts/lib/diff-findings.mjs`,
`core/scripts/lib/secret-scan.mjs`, `core/scripts/lib/risk-scan.mjs`, `core/scripts/lib/regression-select.mjs`,
`core/scripts/lib/test-hint.mjs`, `core/scripts/lib/fix-history.mjs`, `core/scripts/lib/metrics.mjs`.

## 🎯 Multi-run orchestration and sub-tasks

See [Gates and methods](04-gates-and-methods.md#-orchestration).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Best-of-N | Up to 8 independent runs in isolated worktrees. The gate-passing winner's diff is replayed onto your tree, with identical candidates deduplicated. Needs a gate and a clean tracked tree, otherwise it runs once and says so. | `RECKON_SAMPLES=N` | All | 1.40.0 | Implemented, opt-in |
| Faithfulness judge panel | With two or more passing candidates, judges with different lenses try to refute each one. The panel breaks ties and never overrides the gate. The judge can use its own model, endpoint and key. | `RECKON_JUDGES`, `RECKON_JUDGE_LOGPROBS`, `RECKON_JUDGE_MODEL`, `RECKON_JUDGE_BASE_URL`, `RECKON_JUDGE_API_KEY` | All | 2.9.0 | Implemented, opt-in |
| Evolutionary loop | A genetic algorithm over best-of-N: fitness is partial credit from test counts, crossover needs no model call, mutation is done by a model. | `RECKON_EVOLVE=1`, `RECKON_GENERATIONS` | All | 1.94.0 | Implemented, opt-in |
| Fresh-context sub-tasks | The task is split into up to 6 sub-tasks, each in a fresh context, carrying only a short summary forward. Child tasks keep the parent's requirements and authority. | `RECKON_SUBTASKS=N` | All | 1.44.0 | Implemented, opt-in |
| Approach plan panel | Several approaches are drafted and scored, and one is chosen before coding. | `RECKON_PLAN_PANEL` | All | 2.10.0 | Implemented, opt-in |
| Separate worktree for one run | The task runs on branch `reckon/<job-id>` in a temp worktree, which is kept for you to merge. Uncommitted files can be carried in and a setup command run first. | `--worktree`, `RECKON_WORKTREE=1`; `--carry`, `--setup "<cmd>"`, `--setup-timeout-ms` | All (MCP hosts through the environment) | 3.176.0 | Implemented, opt-in |
| Large ports in blocks | A port is DONE only when every public source symbol is ported or declared skipped (`PORT-MAP:` / `PORT-SKIP:`, kept in `.reckon/migration-map.json`). Large ports are split into dependency-ordered blocks with their own gate steps; builds from documentation split by documented unit. | `--method port` (or detected); `RECKON_PORT_BLOCKS`, `RECKON_PORT_BLOCK_LINES`, `RECKON_SPEC_BLOCKS`, `port-manifest`; lifts `RECKON_ALLOW_PARTIAL_PORT`, `RECKON_ALLOW_UNDOCUMENTED_PORT` | All | 3.88.0 | Implemented |
| Differential recipe | Compares backend commands listed in a project recipe file; the commands run only with `--run`. | `differential --recipe <file> --run` | Engine CLI | 3.218.0 | Experimental |

Implemented in: `core/scripts/lib/sampling.mjs`, `core/scripts/lib/task-engines.mjs`, `core/scripts/lib/judge-score.mjs`,
`core/scripts/lib/judge-context.mjs`, `core/scripts/lib/fitness.mjs`, `core/scripts/lib/subtasks.mjs`,
`core/scripts/lib/child-authority.mjs`, `core/scripts/lib/plan-panel.mjs`, `core/scripts/lib/worktree-setup.mjs`,
`core/scripts/lib/worktree-resume.mjs`, `core/scripts/lib/migration-map.mjs`, `core/scripts/lib/port-manifest.mjs`,
`core/scripts/lib/spec-blocks.mjs`, `core/skills/porting-a-library/`, `core/scripts/lib/differential-recipe.mjs`.

## 📝 Reviews

See [Commands](03-commands.md#-reckonreview-and-reckonadversarial-review) and the review settings in
[Configuration](07-configuration.md#-reviews).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Read-only review | Reviews the working tree, or a branch against `--base`, on flash by default. | `/reckon:review`, `review`, `--model pro`; MCP `reckon_review`; OpenCode `/reckon-review` | All | 0.1.0 | Implemented |
| Adversarial review | A challenge review of approach, design, trade-offs and assumptions, on pro with maximum reasoning, with free-form focus text. | `/reckon:adversarial-review`; MCP `reckon_adversarial_review`; OpenCode `/reckon-adversarial-review` | All | 0.1.0 | Implemented |
| Citation verification | Each finding's file, line range and quote is checked against the real tree; an unconfirmed finding is re-anchored or marked unverified. A coverage warning names excluded files or an oversized diff. | Automatic | All | 0.2.0 (quote checks 3.2.0) | Implemented |
| Critic panel | Parallel critics with separate lenses: correctness, security, regressions, tests and formal logic. | `RECKON_REVIEW_PANEL=on` or `2` to `5`; MCP `panel` | All | 3.2.0 | Implemented, opt-in |
| Second-model reviewer | An extra generalist reviewer on another model or endpoint. | `RECKON_REVIEW_MODEL`, `RECKON_REVIEW_BASE_URL`, `RECKON_REVIEW_API_KEY` | All | 3.46.0 | Implemented, opt-in |
| Cross-examination | A finding whose citation fails every check goes back to its author once, and a correction is re-verified. | `RECKON_CROSS_EXAM` (default on) | All | 3.45.0 | Implemented |
| Adversarial vectors | Each critic must account for at least N failure hypotheses. Reported only, never a verdict input. | `RECKON_ADVERSARIAL_VECTORS` | All | 3.177.0 | Implemented, opt-in |
| Review debate | A critic, a defender and a judge on a different model debate the most severe findings. | `adversarial-review --debate` (engine CLI), `RECKON_DEBATE`, `RECKON_DEBATE_JUDGE_MODEL`, `RECKON_DEBATE_ROUNDS`, `RECKON_DEBATE_MAX_FINDINGS` | All | 3.177.0 | Implemented, opt-in |
| Stop-time review gate | Ending a Claude Code session first runs a Reckon review; a review that finds issues blocks the stop (15-minute limit). | `/reckon:setup --enable-review-gate`; MCP `reckon_setup` `review_gate` | Claude Code | 0.1.0 | Implemented, opt-in |
| Review reproduction in Docker | Findings can be reproduced in a local, digest-pinned image that is already present. A missing runtime means "not run"; the result is never a verdict input. | `RECKON_REVIEW_REPRO`, `RECKON_REPRO_IMAGE`, `RECKON_REPRO_COMMAND` | All | 3.195.0 | Experimental |

Implemented in: `core/scripts/lib/review-prompts.mjs`, `core/scripts/lib/review-analysis.mjs`,
`core/schemas/review-output.schema.json`, `core/prompts/adversarial-review.md`, `core/scripts/lib/quote-integrity.mjs`,
`core/scripts/lib/review-panel.mjs`, `core/scripts/lib/cross-exam.mjs`, `core/scripts/lib/adversarial-vectors.mjs`,
`core/scripts/lib/review-debate.mjs`, `core/scripts/stop-review-gate-hook.mjs`, `core/prompts/stop-review-gate.md`,
`ports/claude/hooks/hooks.json`, `core/scripts/lib/review-repro.mjs`.

## ⏳ Background jobs, steering and observability

See [Commands](03-commands.md#-background-jobs-status-result-cancel).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Background jobs and job control | A job runs detached; its stored output can be listed, waited on, read or cancelled. Cancellation is bound to the job's owner. | `--background`, `/reckon:status`, `/reckon:result`, `/reckon:cancel`; MCP `background`, `reckon_status`, `reckon_result`, `reckon_cancel`; OpenCode `/reckon-status`, `/reckon-result`, `/reckon-cancel` | All | 0.1.0 | Implemented |
| Live counters in status | A running write job shows iteration, budget, edits, files, gate state, cost so far and elapsed time. | `/reckon:status` | All | 3.175.0 | Implemented |
| Steering a running job | A correction is picked up at the next iteration boundary, ranks above the original brief and is delivered at most once. | `/reckon:steer`, `steer`; MCP `reckon_steer`; OpenCode `/reckon-steer` | All | 3.35.0 | Implemented |
| Threads, resume and patch-only continuation | Continue the last thread in the repository or start a new one. With patch-only, existing files change only through surgical edits. Stored threads never contain reasoning text. | `--resume`, `--fresh`, `--patch-only`, `RECKON_PATCH_ONLY`; MCP `resume`, `patch_only` | All | 0.1.0 (patch-only 3.2.0) | Implemented |
| Automatic resume | A run that stops at the budget with edits applied but unfinished, or finished with zero edits, resumes automatically. | `RECKON_AUTO_RETRY` (default on), `RECKON_MAX_RESUME_RETRIES` | All | 0.42.0 | Implemented |
| Plan handoff | An incomplete run writes `.reckon/plan.md` so a fresh loop can restart from the plan. | `RECKON_PLAN_HANDOFF=1` | All | 1.102.0 | Implemented, opt-in |
| Watch and the typed event stream | `watch` prints each new log line as it lands. Each job also writes typed NDJSON events (`<job>.events.ndjson`, with a schema) that can be streamed or replayed. | `watch <job>`, `watch --events`, `events <job> --from`, `task --events`, `review --events`, `RECKON_EVENTS` (default on) | Engine CLI (events are written for every host's jobs) | 3.175.0 | Implemented |
| Progress and self-status lines | A progress line goes to the log every N steps, and the agent sees its own budget and clock. The amount of reasoning in the log is adjustable. | `RECKON_PROGRESS_EVERY`, `RECKON_SELF_STATUS_EVERY`, `RECKON_LOG_REASONING` | All | 3.87.0 | Implemented |
| Durable background launches and `recover` | A launch intent is journalled before dispatch. `recover` lists pending, settled and stuck actions and retries only a launch that was never claimed. | `recover`, `--dispatch`, `--json` | Engine CLI | 3.201.0 | Implemented |
| Result export | Brief, config, plan, obligations, verdict and captured diffs written to a bounded, redacted JSON file. | `result <job> --export <file>` | Engine CLI | 3.193.0 | Implemented |
| Typed start and finish receipts | Setup, startup, provider, runtime, limit, cancellation and acceptance outcomes are recorded with their cause. A TLS failure is explained without blaming the key. | Automatic | All | 3.200.0 | Implemented |
| Local service and A2A 1.0 server | `serve` keeps Reckon running on 127.0.0.1. Any A2A client can discover it and send rescue or review tasks with a bearer token; questions become `INPUT_REQUIRED`, and the verdict comes back as artifacts. Tasks run only in allowed workspaces, one per workspace in order. | `serve --workspace <dir>`, `RECKON_SERVE_WORKSPACES`, `RECKON_SERVE_PORT`; see [Reckon as a service](17-a2a-and-serve.md) | Engine CLI | 3.220.0 | Implemented |
| Dashboard | A page the service serves itself: overview, jobs with live log and events, answer / steer / cancel, sessions and metrics with honest cost. Sign-in by a one-time link; the token never reaches the browser. | `serve open` | Engine CLI | 3.220.0 | Implemented |
| Task and result descriptions | Every job in the dashboard, the jobs list and the tray says what it was asked (the A2A message or the prompt, its checks, whether it may write) and, once it ends, what came of it (the verdict, the first NOT DONE reason, the gate, the changed files, the cost, the start of the report). Every text is redacted. | `/api/jobs` `brief` and `outcome`; automatic in the dashboard and tray | Engine CLI | 3.221.0 | Implemented |
| Tray and autostart | A pixel pet in the Windows notification area (Linux with AppIndicator) shows the service's state, lists running jobs and notifies when a run ends or asks. Autostart registers the service at logon without writing the API key. The tray entry is left out with `--no-tray`, and on a Linux without a graphical session unless `--tray` asks for it. | `tray/windows/reckon-tray.ps1`, `serve autostart enable`, `serve autostart enable --no-tray` | Engine CLI | 3.220.0 | Implemented; tray checked by hand on Windows |
| Extra private address (`--bind`) | A second listener on a private IP literal on the same port, for a client on the same host that cannot reach loopback (for example a container on the Docker bridge). It serves the Agent Card and A2A only; the dashboard and `/api/*` stay on loopback. | `serve --bind <ip>`, `RECKON_SERVE_BIND`; see [Reckon as a service](17-a2a-and-serve.md) | Engine CLI | 3.222.0 | Implemented |
| Self-check (`serve doctor`, Health) | Checks Node, git, the API key and the provider, the balance, each workspace, the disk, isolation, the token file, the card on every address, start at logon and the tray. Each line says ok, warn, fail or skipped, why, and how to fix it; the key never appears. The quick check does not call the provider; the full one makes two free requests. | `serve doctor`, `serve doctor --quick`; Health in the dashboard; Self-check in the tray | Engine CLI | 3.223.0 | Implemented |
| Help and Setup in the dashboard | Help inside the dashboard, with a `?` on every view. Setup walks a new user through the self-check, workspaces, start at logon, and a read-only trial run that says it costs a little before it starts. | Setup and Help in the dashboard | Engine CLI | 3.223.0 | Implemented |
| Agent clients (`serve clients`) | Each agent gets a token of its own: shown once, stored as a hash, good for A2A only, named on its tasks and in `serve.log`, revocable at once. The Agents page shows the card URL on every address and copy-ready calls. | `serve clients add <name>`, `serve clients list`, `serve clients revoke <id>`; Agents in the dashboard | Engine CLI | 3.223.0 | Implemented |
| One-click installer | A zip per system (Windows x64, macOS arm64 and x64) with its own checked Node.js. Double-click to install without administrator rights: optional workspace, the API key typed hidden and kept in the user environment or the Keychain, start at logon, the service and the tray started, a desktop icon on Windows. Upgrades keep data and the key; uninstall asks before removing them. | `Install.cmd`, `Install.command`; see [Reckon as a service](17-a2a-and-serve.md#-install-it-in-one-click) | Windows, macOS | 3.224.0 | Implemented; Windows install checked by hand, macOS not yet |
| Help centre and assistant | Help topics in sections with search, a `?` panel for the page on screen and a hint on every control; a read-only assistant that answers from the help topics with no tools, on your key, at most 50 questions a day. | Help in the dashboard; `RECKON_SERVE_ASSISTANT`, `RECKON_SERVE_ASSISTANT_DAILY` | Engine CLI | 3.224.0 | Implemented |
| Work from a GitHub board | The service takes one issue at a time, works in a separate worktree with your checks and limits, and opens a pull request; a person merges. A label rule records what it would take first and runs only after you rate and approve it. Questions, failed checks and reviews are handled on GitHub, within a limit. | `board configure`, `board take <n>`, `board mode observe\|auto`; see [Work from a GitHub board](18-github-board.md) | Engine CLI | 3.233.0 | Implemented; a live repository is checked by hand |
| Shared knowledge in an epic | Tasks that are sub-issues of one epic pass on findings through comments on the epic; large results go to a data branch. Approvers add and correct notes with `/note`. A run may propose decisions, contracts and diagrams as files, and only a person accepts them. The label rule waits for blocking issues. | No setting; `/note <type>` on the epic; see [Share knowledge across an epic](19-github-epics.md) | Engine CLI | 3.234.0 | Implemented; passing on a finding was tried on a live repository |

Implemented in: `core/scripts/lib/task-jobs.mjs`, `core/scripts/lib/tracked-jobs.mjs`, `core/scripts/lib/job-control.mjs`,
`core/scripts/lib/state.mjs`, `core/scripts/lib/run-owner.mjs`, `core/scripts/lib/progress-stats.mjs`,
`core/scripts/lib/inbox.mjs`, `core/scripts/lib/threads.mjs`, `core/scripts/lib/task-session.mjs`,
`core/scripts/lib/run-continuity.mjs`, `core/prompts/directives/patch-only.md`, `core/scripts/lib/handoff.mjs`,
`core/scripts/lib/agent-events.mjs`, `core/schemas/agent-event.schema.json`, `core/scripts/lib/engine-progress.mjs`,
`core/scripts/lib/self-status.mjs`, `core/scripts/lib/reasoning-log.mjs`, `core/scripts/lib/action-queue.mjs`,
`core/scripts/lib/result-export.mjs`, `core/scripts/lib/fault-classify.mjs`, `core/scripts/lib/diagnostic-evidence.mjs`,
`core/scripts/lib/setup-api.mjs`, `core/scripts/lib/serve-*.mjs`, `core/scripts/lib/board-*.mjs`, `core/scripts/lib/serve-ui/`, `tray/`.

## 💸 Cost, budgets and tokens

See [Models and editing](05-models-and-editing.md#-cost).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| USD cost estimate and cost ledger | Every run prints `cost: ≈$… (est.)`. A per-workspace ledger accumulates the spend, and `cost` prints spend per day. | Automatic; prices in `RECKON_PRICE_INPUT_HIT`, `RECKON_PRICE_INPUT_MISS`, `RECKON_PRICE_OUTPUT`; `cost`, `cost --json` (engine CLI) | All | 0.72.0 | Implemented |
| Hard cost ceiling | Caps new model requests across one task chain (run, gate loops, resumes, candidates, judges). At the cap the run stops PARTIAL and keeps its edits. | `RECKON_MAX_USD` | All | 3.187.0 | Implemented, opt-in |
| Account balance | The provider balance in the footer and in `/reckon:setup`. | `RECKON_SHOW_BALANCE=1` | All | 1.30.0 | Implemented, opt-in |
| Prefix-cache awareness | The history is kept byte-stable so the provider's prefix cache keeps hitting; the footer shows cached tokens. | Automatic | All | 0.38.0 | Implemented |
| Lean reads | A byte-identical re-read returns a short reference, and repeated whole-file reads turn into definition outlines. The tokens saved are reported. | Automatic; `RECKON_READ_DEDUP`, `RECKON_READ_PAGING_CAP`, `RECKON_READ_RUN_CAP` | All | 0.39.0 | Implemented |
| Command-output distillation with spill files | Long output is compressed without dropping failure lines, with omitted lines counted. The full output is saved under `.reckon/spill/` for the agent to read. Secrets are redacted. | Automatic | All | 3.34.0 | Implemented |
| Recoverable compaction and result projection | Compacted turns are saved verbatim to `.reckon/compaction/`. Folds happen at plan-step boundaries and keep a failure ledger; the full journal is kept while only the provider view is compacted. | `RECKON_COMPACTION_RECOVER`, `RECKON_RESULT_PROJECTION` | All | 2.66.0 | Implemented |
| Iteration and time budgets | Limits on tool-use iterations (up to 400), the whole-run wall clock sized from the measured pace, per-request and stream-idle timeouts, output tokens and background commands. | `--max-iterations`, `RECKON_MAX_ITERATIONS`, `RECKON_RUN_TIMEOUT_MS`, `RECKON_RUN_TIMEOUT_MAX_MS`, `RECKON_TIMEOUT_MS`, `RECKON_STREAM_IDLE_MS`, `RECKON_MAX_OUTPUT_TOKENS`, `RECKON_BACKGROUND_MAX_MS`; MCP `max_iterations` | All | 0.2.0 | Implemented |
| Retries with backoff and a key pool | Transient 429, 5xx and network failures are retried up to twice, honouring `Retry-After`. A pool of 1 to 16 keys rotates only on rate-limit or quota responses. | Automatic; `RECKON_API_KEYS` for the pool | All | 0.2.0 (key pool 3.194.0) | Implemented (key pool opt-in) |

Implemented in: `core/scripts/lib/cost.mjs`, `core/scripts/lib/run-cost-budget.mjs`, `core/scripts/lib/setup-api.mjs`,
`core/scripts/lib/llm.mjs`, `core/scripts/lib/agent.mjs`, `core/scripts/lib/code-structure.mjs`,
`core/scripts/lib/output-distill.mjs`, `core/scripts/lib/spill.mjs`, `core/scripts/lib/compaction-store.mjs`,
`core/scripts/lib/run-deadline.mjs`, `core/scripts/lib/background-tasks.mjs`, `core/scripts/lib/provider-keys.mjs`.

## 🧰 Agent tools, editing and context

See [Models and editing](05-models-and-editing.md#-finding-code).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Search and read tools | `search_text` gives cross-platform `file:line` hits naming the enclosing definition; `read_file` reads a file or line range; `list_directory` lists a directory. | Automatic | All | 0.3.0 | Implemented |
| CodeGraph integration | `code_search` finds symbols, callers and callees; `code_recall` returns the relevant code regions in one call. The footer reports how much it was used. | Needs a `.codegraph/` index or a CodeGraph MCP server (discovered, or `RECKON_CODEGRAPH_MCP`) | All | 0.2.2 | Implemented |
| Edit tools | `edit_file` (exact unique snippet, fuzzy whitespace matching, `replace_all`, `expect_count`, `occurrence`), `edit_range` with freshness guards, `edit_in_symbol`, `write_file` with a shrink guard, `apply_patch`, `delete_file` (the agent's own scratch files) and `restore_file` (from the checkpoint). | Automatic; `RECKON_EDIT_FRESHNESS` | All | 0.2.1 | Implemented |
| Checklist tool | `update_plan` keeps a checklist across iterations, re-shown when it goes untouched. | Automatic; `RECKON_FOCUS_CHAIN_INTERVAL` | All | 0.4.0 | Implemented |
| Edit reliability layer | Plans before editing, nudges and then forces an edit, recovers tool calls written as prose and spends a final check turn on unverified edits. Guards cover exploration ratio, loops, error streaks, churn, stale reads, large files, unknown tool names and truncated responses. | Automatic; `RECKON_EXPLORATION_RATIO`, `RECKON_LOOP_LIMIT`, `RECKON_TOOL_ERROR_LIMIT`, `RECKON_LOCKIN_WINDOW`; `RECKON_DEEP_REASON` (opt-in) | All | 0.6.0 | Implemented |
| Provenance stamp | Each file the agent creates gets one provenance line; edits to existing files are never stamped. | `RECKON_PROVENANCE` (default on) | All | 3.142.0 | Implemented |
| Image attachments | A screenshot or mock-up is transcribed into the brief by a vision model, or sent to the executor directly. | `task --image <path-or-url>`; `RECKON_VISION_MODEL`, `RECKON_IMAGE_DETAIL`, `RECKON_EXECUTOR_VISION` | All (`--image` through the engine CLI and Claude Code flags) | 3.73.0 | Implemented |
| Web search and paper search | A native `web_search` tool using Tavily or Keenable, and `paper_search` using OpenAlex for `--method research`. | `RECKON_WEB_PROVIDER`, `RECKON_KEENABLE_PUBLIC`, `RECKON_PAPER_SEARCH`; needs a key | All | 1.69.0 | Implemented, opt-in |
| Deep research command | Iterative search, a critique of the gaps, a cited Markdown brief and a claim-grounding check; `--implement` then builds from the brief. | `research "<question>"` with `--rounds`, `--out`, `--implement --until`; `RECKON_RESEARCH_VERIFY`; needs web search | Engine CLI | 1.66.0 | Implemented |
| MCP forwarding to the agent | Named stdio MCP servers are exposed to the agent, with declared tool effects, optional notice of unforwarded servers and a host allowlist for fetches. | `RECKON_MCP_SERVERS`, `RECKON_MCP_TOOL_POLICY`, `RECKON_MCP_DISCOVERY`, `RECKON_WEB_ALLOWLIST` | All | 0.20.0 | Implemented, opt-in |
| Code mode (`run_program`) | A bounded JSON program can call already-mounted tools through the same guarded dispatcher. There is no JavaScript eval. | `RECKON_CODE_MODE=1` | All | 3.195.0 | Experimental |
| Command sessions | Commands owned by a task use literal argv, bounded output cursors, scope checks and retained receipts. Long-running commands continue as background tasks. | Automatic | All | 3.165.0 | Implemented |

Implemented in: `core/scripts/lib/agent.mjs`, `core/scripts/lib/code-text.mjs`, `core/scripts/lib/mcp.mjs`,
`codegraph.mcp.json`, `core/scripts/lib/checkpoint.mjs`, `core/scripts/lib/anchor-check.mjs`,
`core/scripts/lib/exploration-ratio.mjs`, `core/scripts/lib/file-freshness.mjs`, `core/scripts/lib/dsml-strip.mjs`,
`core/scripts/lib/provenance-stamp.mjs`, `core/scripts/lib/vision.mjs`, `core/scripts/lib/image-evidence.mjs`,
`core/scripts/lib/web-search.mjs`, `core/scripts/lib/tavily.mjs`, `core/scripts/lib/keenable.mjs`,
`core/scripts/lib/openalex.mjs`, `core/scripts/lib/deep-research.mjs`, `core/scripts/lib/web-host-filter.mjs`,
`core/prompts/directives/forwarded-mcp.md`, `core/scripts/lib/tool-program.mjs`, `core/scripts/lib/command-runtime.mjs`,
`core/scripts/lib/background-tasks.mjs`.

## 🧠 Memory, skills and project rules

See [Memory and skills](06-memory-and-skills.md).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Project memory | After write runs, where edits landed, episodes and lessons are kept in `.reckon/memory.json`. Later tasks get hints by BM25+RRF recall; hints that stop helping are pruned or suspended, and a repository without a store is seeded from `git log`. Memory is never proof. | `RECKON_MEMORY` (default on), `RECKON_MEMORY_POSITION` | All | 0.26.0 | Implemented |
| Memory inspection and correction | `list`, `search <q>`, `why <file>`, `forget <file>` and `prune`; `memory confirm` before a remembered hypothesis is applied. The agent can call `memory_search` itself. | `/reckon:memory`, `memory`; MCP `reckon_memory`; OpenCode `/reckon-memory` | All | 3.2.0 | Implemented |
| Learned skills | A candidate procedure is distilled only from a run that passed its gate, and injected only after `skills promote` (a receipt kept outside the workspace) and a matching trigger. Unused skills age out. | `RECKON_LEARN_SKILLS=1`; `skills list`, `promote`, `demote`, `rm`, `prune`; `RECKON_LEARN_SKILLS_ENRICH`, `RECKON_SKILL_TTL_DAYS`; MCP `reckon_skills` | All (Claude Code through the engine CLI) | 2.31.0 | Implemented, opt-in |
| Agent Skills (`SKILL.md`) | Skill names sit in the cached prefix, and a body loads through `skill_read` when a task matches. Project skills override bundled ones; an invalid skill is reported. | Automatic | All | 3.71.0 | Implemented |
| Bundled skills | `proving-a-change`, `porting-a-library` and `bug-fix-protocol` (MIT, vendored). | Automatic | All | 3.71.0 | Implemented |
| Project rules | Root `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and copilot instructions, nested `AGENTS.md` files, host rule folders and `.reckon/rules/` are injected as labelled PROJECT RULES after an injection-marker screen. A starter `anti-patterns.md` is created when the folder is missing. | `RECKON_PROJECT_RULES` (default on) | All | 0.97.0 | Implemented |
| Skill A/B comparison | A baseline is compared with one skill candidate in isolated copies under shared cost and deadline budgets. Nothing is promoted automatically. | `RECKON_LEARNING_COMPARE`, `RECKON_LEARNING_CANDIDATE`, `RECKON_LEARNING_OBJECTIVE` | All | 3.195.0 | Experimental |
| Harness profiles and config transactions | Approved, scoped paging, dedup and memory profiles selected through planned, confirmed and reversible transactions. No live profile is approved yet. | `RECKON_HARNESS_PROFILE`; `config-transaction status`, `plan`, `apply`, `rollback-plan`, `recover` | Engine CLI | 3.208.0 | Experimental |

Implemented in: `core/scripts/lib/project-memory.mjs`, `core/scripts/lib/project-memory-store.mjs`,
`core/scripts/lib/memory-source.mjs`, `core/scripts/lib/memory-decisions.mjs`, `ports/claude/commands/memory.md`,
`core/scripts/lib/skills-learn.mjs`, `core/scripts/lib/skills-std.mjs`, `core/skills/`,
`core/scripts/lib/project-rules.mjs`, `core/scripts/lib/rules.mjs`, `core/scripts/lib/learning-compare.mjs`,
`core/scripts/lib/adaptive-harness.mjs`, `core/scripts/lib/config-transactions.mjs`.

## 🔒 Safety and isolation

See [Safety and isolation](08-safety-and-isolation.md), including what these guards do not cover.

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Workspace containment | File tools cannot reach paths outside the repository root. The check is symlink and junction aware. | Automatic | All | 0.1.0 (links 2.18.0) | Implemented |
| Destructive-command policy | `rm -rf`, `sudo`, piping a download into a shell and destructive git or filesystem commands are refused, including Windows spellings. A narrow contained cleanup can ask once for an exact operator approval. | Automatic | All | 0.2.x (exact-call approval 3.194.0) | Implemented |
| Read-only mode | Only inspection commands run. | `--read-only`; MCP `read_only` | All | 0.1.0 | Implemented |
| Truncation guard and atomic writes | `write_file` refuses to shrink a substantial file by more than half without `allow_shrink`. Writes go to a temp file and are renamed. | Automatic | All | 0.2.1 | Implemented |
| Protected tests and forbidden paths | Oracle tests are read-only for bugfix, reproduce, tdd and gated runs. Protected and read-only paths are refused on every write route, including shell writes. Forbidden paths are always enforced. | `RECKON_PROTECT_TESTS`, `RECKON_PROTECT_PATHS`, `--forbidden`, `RECKON_FORBIDDEN_PATHS` | All | 1.11.0 | Implemented |
| Outbound-action filter | `git push`, publishing, `docker push`, `gh` PR/issue/release actions, deploys, sending `curl`/`wget`, `ssh`/`scp`/`rsync` and mail are refused. A command filter, not a sandbox. | Allow with `RECKON_ALLOW_OUTBOUND=1` | All | 3.20.0 | Implemented |
| Secret stripping and redaction | Secret-shaped variables are removed from every child environment, and command output and read content are redacted before they reach the model. `redact-audit` reports what redaction would touch. | Automatic; `RECKON_ENV_KEEP` (never Reckon's own keys); `redact-audit` (engine CLI) | All | 2.18.0 | Implemented |
| Eval mode | Blocks fetches to version-control hosts during benchmarks. | `RECKON_EVAL_MODE=1`, `RECKON_EVAL_VCS_HOSTS` | All | 1.47.0 | Implemented, opt-in |
| Project trust receipts | MCP servers, hook modules and promoted skills that arrive with a checkout load only with a receipt kept outside the workspace, bound to the path and a hash of the declaration. | `RECKON_PROJECT_TRUST=ask`, `allow` or `deny`; `trust list`, `add`, `drop` (engine CLI) | All | 3.161.0 | Implemented |
| OS isolation on Linux | Project commands, gates and engine git calls run under Landlock plus a seccomp socket filter, so they cannot read the provider key, the home directory or other projects. The engine refuses to start commands when a key sits in a persistent system scope. | `RECKON_ISOLATION=required`; `RECKON_ISOLATION_PATHS`, `RECKON_ISOLATION_WRITE_PATHS`, `RECKON_ISOLATION_NETWORK` | All | 3.218.0 | Implemented, opt-in (socket filter on x86_64) |
| OS isolation on Windows | A protected ACL on the engine process. It does not protect files or the network. | `RECKON_ISOLATION=experimental` | All | 3.218.0 | Experimental |
| Operator hooks | In-process hook modules: `toolExecuteBefore` can block or rewrite arguments, `toolExecuteAfter` observes. | `RECKON_HOOKS=1` or a directory | All | 3.105.0 | Implemented, opt-in |
| Bash guard for your own Claude Code session | A `PreToolUse` hook that denies only catastrophic targets: home, drive roots, system paths, devices and credential stores. | `RECKON_GUARD_BASH=1` | Claude Code | 3.44.0 | Implemented, opt-in |

Implemented in: `core/scripts/lib/workspace.mjs`, `core/scripts/lib/fs.mjs`, `core/scripts/lib/command-risk.mjs`,
`core/scripts/lib/command-approval.mjs`, `core/scripts/lib/policy-constraints.mjs`, `core/scripts/lib/agent.mjs`,
`core/scripts/lib/protected-paths.mjs`, `core/scripts/lib/outbound-guard.mjs`, `core/scripts/lib/env.mjs`,
`core/scripts/lib/redact.mjs`, `core/scripts/lib/web-host-filter.mjs`, `core/scripts/lib/mcp.mjs`,
`core/scripts/lib/trust.mjs`, `core/scripts/lib/isolation.mjs`, `core/scripts/lib/isolation-linux.py`,
`core/scripts/lib/isolation-windows.ps1`, `core/scripts/lib/hooks.mjs`, `core/scripts/bash-guard-hook.mjs`,
`ports/claude/hooks/hooks.json`.

## 🌐 Providers, models and language

See [Models and editing](05-models-and-editing.md#-models).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| DeepSeek V4 by default, any OpenAI-compatible endpoint | `deepseek-v4-pro` for write tasks and adversarial review, `deepseek-v4-flash` for review and read-only tasks. Aliases `flash`, `pro`, `v4`, `v4-flash`, `v4-pro`; the older names `chat`, `v3`, `spark`, `reasoner` and `r1` still work. | `--model`, `RECKON_BASE_URL`; MCP `model` | All | 0.2.0 (endpoint 0.25.0) | Implemented |
| Thinking and effort mapping | `--effort none` to `xhigh` maps onto the API's `thinking` and `reasoning_effort`. Read-only tasks default to low effort. Thinking can be split between planning and editing, and earlier reasoning can be passed back in tool loops. | `--effort`, MCP `effort`; `RECKON_RO_EFFORT`; `RECKON_THINKING_SPLIT`, `RECKON_REASONING_PASSBACK` (opt-in) | All | 0.2.0 | Implemented |
| Strict tools and JSON prefix | Strict JSON-schema tool calling and a pinned leading `{` for structured output, on the DeepSeek beta endpoint. | `RECKON_STRICT_TOOLS`, `RECKON_JSON_PREFIX` | All | 0.2.0 | Implemented, opt-in |
| Answer language | Questions, cards and answers follow the locale or a BCP-47 tag; a language you ask for in the task always wins. | `RECKON_LANGUAGE` (default `auto`) | All | 3.194.0 | Implemented |
| HTTP cassette recording | A run's HTTP exchanges are recorded, with secrets redacted, for replay in tests. | `RECKON_CASSETTE_DIR` | All | 3.153.0 | Experimental |

Implemented in: `core/scripts/lib/llm.mjs`, `core/scripts/lib/reasoning-log.mjs`, `core/scripts/lib/model-language.mjs`,
`core/scripts/lib/prose-language.mjs`, `core/scripts/lib/cassette.mjs`.

## 🔌 Ports and integration

See [Install](02-install.md), [Architecture](09-architecture.md), [Codex CLI](10-codex.md) and
[OpenCode](11-opencode.md).

| Feature | What you get | How to use | Ports | Since | Status |
|---|---|---|---|---|---|
| Claude Code plugin | Nine `/reckon:*` commands (rescue, review, adversarial-review, status, result, cancel, steer, memory, setup), the `reckon-rescue` subagent that forwards to the engine in one call and returns its output unchanged, the `reckon-runtime` and `reckon-prompting` skills, and hooks for session bookkeeping, the stop-time review gate and the Bash guard. | `/plugin marketplace add`, then `/plugin install reckon@reckon` | Claude Code | 0.1.0 | Implemented (the session-lifecycle hook has no dedicated test) |
| Shared MCP server (12 tools) | `reckon_rescue`, `reckon_review`, `reckon_adversarial_review`, `reckon_status`, `reckon_result`, `reckon_cancel`, `reckon_steer`, `reckon_memory`, `reckon_refine`, `reckon_advise`, `reckon_skills` and `reckon_setup`, each taking `workspace`, with owned progress and cancellation and an optional authenticated loopback socket. Generated copies are kept in sync with the canonical port kit. | Registered by the Codex and OpenCode installers; `RECKON_MCP_SOCKET_PORT`, `RECKON_MCP_SOCKET_TOKEN`, `RECKON_COMPANION_ROOT` | Codex, OpenCode | 3.5.0 | Implemented (socket opt-in) |
| Codex CLI port | `install.mjs` registers the server with `codex mcp add reckon` and adds a marked, idempotent `AGENTS.md` section with a backup. `mcp.example.toml` is the fallback when `codex` is absent; `smoke-mcp.mjs` checks the handshake; `build-archive.mjs` builds a self-contained zip. | `node ports/codex/install.mjs` with `--target`, `--write-key`, `--no-agents`, `--dry-run` | Codex | 3.6.0 | Implemented |
| OpenCode port | `install.mjs` merges `mcp.servers.reckon` into `opencode.json` with the key as an `{env:RECKON_API_KEY}` reference and never rewrites `.jsonc`. It installs ten `/reckon-*` commands, the `@reckon-rescue` subagent (no edit or shell rights) and an `AGENTS.md` section. Has an archive builder. | `node ports/opencode/install.mjs` with `--global`, `--no-commands`, `--no-agents`, `--write-key`, `--dry-run` | OpenCode | 3.219.0 | Implemented (automated tests only; not yet tried in a real OpenCode session) |
| Setup and capabilities report | Checks the key, pings the API and reports balance, readiness and isolation state. `capabilities --json` reports the engine, workspace, git, model, method and gate inventories, ports and review-gate state with no paid call. | `/reckon:setup`, `setup`, `capabilities`; MCP `reckon_setup`; OpenCode `/reckon-setup` | All | 0.1.0 (capabilities 3.4.0) | Implemented |
| Insights and suggestions | `insights` gives local, evidence-backed project tips with no key (`--rewrite` makes one model request). `suggest --paths` offers 3 to 5 task suggestions for selected files with one model request and writes nothing. | `insights`, `suggest --paths` | Engine CLI | 3.187.0 | Implemented |
| CI and headless use | Everything runs from the engine CLI, and the exit code is the verdict. | `node core/scripts/reckon-companion.mjs task ...` | Engine CLI | 0.1.0 | Implemented |
| Zero npm dependencies | Plain Node.js 18.18 or newer, nothing to install from npm. | — | All | — | Implemented |
| Engine CLI extras built for IDE hosts | `guide --ask` answers a help question from the bundled docs (one explicit model call). `proactive` is an off-by-default local attention inbox with no task or shell capability. `fork` handles conversation forks. | `guide --ask`, `proactive status`, `configure`, `rate`, `ack`, `fork` | Engine CLI | 3.195.0 | Experimental |

Implemented in: `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `ports/claude/`,
`core/scripts/session-lifecycle-hook.mjs`, `core/port-kit/mcp-server.mjs`, `core/port-kit/mcp-session.mjs`,
`core/port-kit/mcp-transport.mjs`, `core/port-kit/mcp-child.mjs`, `core/port-kit/resolve-engine.mjs`,
`core/port-kit/sync.mjs`, `ports/codex/`, `ports/opencode/`, `core/scripts/lib/capabilities.mjs`,
`core/scripts/lib/setup-api.mjs`, `core/scripts/lib/insights.mjs`, `core/scripts/lib/suggest.mjs`,
`core/scripts/reckon-companion.mjs`, `package.json`, `core/package.json`, `core/scripts/lib/plugin-help.mjs`,
`core/scripts/lib/plugin-guide.mjs`, `core/scripts/lib/proactive.mjs`, `core/scripts/lib/fork-boundary.mjs`.

## 🚪 Not in this repository

The ports for Cursor, Cline, ACP, the CLI wrapper, Grok and IntelliJ are maintained separately and are not part of
this release. Features that exist only in those ports are not listed on this page.

## 🚧 Known limits

- Windows isolation (`RECKON_ISOLATION=experimental`) is experimental and unverified. It does not protect files or
  the network.
- There is no macOS isolation backend.
- The OpenCode port is covered by automated installer and MCP tests, but it has not been tried in a real OpenCode
  session.
- The release test suite runs on Linux. A Linux run does not attest Windows behaviour or real host sessions; those
  are checked by hand.
