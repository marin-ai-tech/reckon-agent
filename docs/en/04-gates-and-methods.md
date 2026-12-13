# 🚦 Gates and methods

<img src="../assets/pets/pet-fox-working.png" alt="A pixel fox at work" width="64" height="64" align="right">

This is where "done" gets real! 🚦 You'll see how to make completion objective with exit gates, how to pick a
methodology, how to let Reckon choose its own settings, and how to run several attempts under one gate.

## 📑 On this page

- [Exit gates](#-exit-gates)
- [The fix loop](#-the-fix-loop)
- [Gate step timeouts](#-gate-step-timeouts)
- [Allowing a known red test](#-allowing-a-known-red-test)
- [Off-limits paths](#-off-limits-paths)
- [Working in a separate worktree](#-working-in-a-separate-worktree)
- [Methodologies](#-methodologies)
- [Auto-configuration](#-auto-configuration)
- [Extra checks on a green result](#-extra-checks-on-a-green-result)
- [Orchestration](#-orchestration)
- [Running in CI](#-running-in-ci)
- [See also](#-see-also)

The examples use the engine CLI (`node core/scripts/reckon-companion.mjs task ...`). The same flags work after
`/reckon:rescue` in Claude Code. Settings named `RECKON_*` are environment variables: set them in the shell that
launches your host.

## 🚦 Exit gates

An exit gate is a command that must exit 0 after the agent's edits. Gates require write mode.

```bash
task --write --until "npm test" "add a power operator to the calculator"
task --write --gate-preset test "..."
```

| Way to set it | Notes |
|---|---|
| `--until "<cmd>"` | One command. Chain with `&&` to require several; the shell stops at the first failure. |
| `--until-all "name=cmd"` (repeatable) | An ordered, named chain. Steps run in order and stop at the first failure; the agent resumes against that step, and the footer shows each step's result. The name is optional. |
| `--gate-preset <name>` | `test` and `tests` (`npm test`), `lint` (`npm run lint`), `build` (`npm run build`), `typecheck` (`npm run typecheck`), or `auto`. |
| `RECKON_GATE` | A default command for every write run in this shell. |

`--until` wins over `--gate-preset`, which wins over `RECKON_GATE`.

```bash
task --write --until-all "lint=npm run lint" --until-all "test=npm test" --until-all "build=npm run build" "..."
```

**`--gate-preset auto`** reads the project and uses what is there: an npm `test` script, a pytest configuration or
`tests/` directory, `Cargo.toml`, `go.mod`, a Gemfile with specs, Maven, Gradle, `mix.exs`, `Package.swift`, a
composer `test` script, a .NET project, a Bun project with test files, or a Makefile with a `test` target. It also
finds a package one level down and adds the `cd`. It refuses rather than guesses when a monorepo has several
candidates, and it never uses npm's `no test specified` placeholder. For Bazel and CMake it reports the build system
and tells you to pass `--until` yourself.

A gate step that exits 0 after running **zero tests** is a failure: the suite never ran. Set
`RECKON_GATE_ALLOW_ZERO_TESTS=1` for a chain that legitimately runs no tests, such as lint and build only.

## 🔁 The fix loop

After the agent run, the gate runs in the workspace. If it fails, the agent resumes the same thread with the
command's output, fixes the cause and the gate runs again, until it passes or the loop budget is spent. The
continuation forbids weakening the command, for example by deleting the failing test.

```mermaid
flowchart TD
    A["Agent run: edits on disk"] --> G["Gate runs in the workspace"]
    G --> Q{"Exit 0?"}
    Q -->|"yes"| V["Finish checks, then the verdict"]
    Q -->|"no"| S{"A stop condition hit?"}
    S -->|"no"| R["Resume the same thread with the gate output"]
    R --> F["Agent fixes the cause"]
    F --> G
    S -->|"yes"| N["Stop named in the footer: NOT DONE"]
    N -.->|"RECKON_AUTO_REVERT=1"| RV["Roll back a change that broke the gate"]
```

The loop stops early when:

- a pass made no new edits;
- `RECKON_MAX_GATE_LOOPS` loops have run (default 3, range 1 to 10);
- the failing-test count rose on `RECKON_GATE_REGRESSION_STOP` consecutive runs (default 2; `0` disables);
- the same failure signature repeated on `RECKON_GATE_REPEAT_STOP` consecutive runs despite code changes
  (default 2; `0` disables). A failure that does not move when the code does is usually a setup problem.

Each stop is named in the footer. `RECKON_AUTO_REVERT=1` rolls the edits back when the gate is still red and the
change introduced the failure (the gate passed before the run).

## ⏰ Gate step timeouts

Each gate step has a time limit. With `RECKON_GATE_STEP_TIMEOUT_MS` unset, the limit is three times the step's last
measured duration in this workspace, never under 120 seconds; an unknown step gets 120 seconds. Setting the
variable gives every step that limit; `0` disables it. A step that times out is killed with its whole process tree
and reported as a failure.

`--gate-baseline` (or `RECKON_GATE_BASELINE=1`) runs the chain once before the model's first turn, each step on its
own, to measure the steps and to show which were already red before the run:

```bash
task --write --gate-baseline --until-all "build=npm run build" --until-all "e2e=npm run e2e" "..."
```

`--gate-preset auto` implies `--gate-baseline`.

## 🚧 Allowing a known red test

When a failing test belongs to another change, name the test rather than ignoring the exit code:

```bash
task --write --until-all "e2e=npm run e2e" --gate-allow-fail zz-runtime-install "..."
```

`--gate-allow-fail <pattern>` is repeatable; `RECKON_GATE_ALLOW_FAIL` takes a comma-separated list. A pattern is a
case-insensitive substring or a `*` glob of the failing test's printed name. A red step passes only when **every**
test it failed matches a pattern. The failing tests are read from the runner's output (node:test, Jest, Vitest,
Mocha, Playwright, pytest, go test, RSpec, cargo test); a red the parser cannot read stays red. The allowance is
always printed on the chain trail and the verdict line.

## 🚫 Off-limits paths

| Setting | Effect |
|---|---|
| `--forbidden <paths>`, `RECKON_FORBIDDEN_PATHS` | A machine list of paths the agent may never write. Always enforced; prose in the brief never lifts it. |
| `RECKON_PROTECT_PATHS` | Globs of judging files (a probe, an oracle). All write tools refuse them, shell writes to them are refused, and a change by any route fails the run. |
| Read-only or off-limits paths named in the brief | Protected the same way. A path the brief asks to create or update is never protected. |

If the brief both targets and forbids the same path, the run stops and asks instead of guessing. Answer with a
steer line `ALLOW-PATH: <path>`.

## 🌳 Working in a separate worktree

```bash
task --write --worktree "..."
task --write --worktree --carry --setup "npm ci" --setup-timeout-ms 600000 "..."
```

`--worktree` (or `RECKON_WORKTREE=1`) creates a worktree on the branch `reckon/<job-id>` from `HEAD` under the OS
temp directory, runs the task there and keeps it. The footer names the path and branch; merge or remove it
yourself. Your working copy is not touched.

- `--carry` also copies your uncommitted tracked files and eligible untracked files into the worktree.
- `--setup "<cmd>"` runs a preparation command in the worktree before any model request; `--setup-timeout-ms`
  bounds it. A failed preparation keeps the tree for inspection.
- Resume a stopped run with `--cwd <worktree>`.

## 🧪 Methodologies

`--method <name>` (or `RECKON_METHOD`) changes how the agent works and what the finish checks require.

| Method | What it does |
|---|---|
| `tdd` | Test first: write the covering test, then the code. |
| `ddd` | Domain first. |
| `bugfix` | Reproduce first against an existing failing test; that test stays read-only. |
| `reproduce` | Issue only: write and run your own reproduction first, and see it fail. |
| `measure` | Works against a noisy measurement gate. |
| `optimize` | Profile, optimize the real hotspot, re-measure. A run that never ran a profiler is NOT DONE. |
| `research` | Look up the canonical approach and existing implementations before implementing an unfamiliar algorithm. |
| `port` | Language-to-language migration with the source as the oracle: DONE only when every public symbol is ported or declared skipped. Engages on its own when the brief reads as a port. |
| `auto` | Pick from the task text. |

```bash
task --write --method tdd "add a token-bucket rate limiter to api/client.ts"
task --write --method bugfix "fix the failing test_parse_timezone"
task --write --method optimize --until "pytest tests/test_import_perf.py" "speed up the CSV import"
```

`--contract <path>` (or `RECKON_CONTRACT`) names an external spec the implementation must conform to.

## 🤖 Auto-configuration

Reckon has many settings. You do not have to choose them by hand.

**Tiers.** `--tier quick|deep|campaign|auto` sets a whole configuration in one word.

| Tier | Configuration |
|---|---|
| `quick` | flash, thinking off. For mechanical one-liners. |
| `deep` | pro, maximum thinking, the plan panel and the review panel. |
| `campaign` | `deep` plus best-of-3 with judges and a wider iteration budget. |
| `auto` | Classifies the task. The brief's structure sets a floor: four or more requirements is at least `campaign`; two or more, a port or an open-ended brief is at least `deep`. |

`RECKON_TIER_DEFAULT` gives every run that names no tier a preset.

**`--auto`.** Classifies the task by meaning and fills a sensible flag set, for example `--method bugfix` with the
mutation and lucky-pass probes for a "carefully fix this critical bug". It never turns on multi-run modes such as
best-of-N on its own.

**The interview.** `advise --interview` prints a few questions; `advise --answers '<json>'` turns the answers into
flags. This is where the expensive modes are offered, behind an explicit budget question. `/reckon:rescue` runs the
interview automatically (see [Commands](03-commands.md#-reckonrescue)).

```bash
node core/scripts/reckon-companion.mjs advise "fix the flaky login test"   # prints export lines and why
```

In every case an explicit flag or an already-set `RECKON_*` variable wins, and every recommended flag is checked
against the settings catalog.

**`--dry-run`.** Resolves everything a run would use and prints it, with no model call and no writes: the tier and
its reason, the filled flags, the gate chain and whether each step's program is on `PATH`, the method, the brief's
requirements, the rules files found, trust states, protected paths, the endpoint, its model list and the account
balance. It exits 1 when a finding is an error, such as a missing gate program or an exhausted balance.

## 🔍 Extra checks on a green result

A green gate proves the tests pass, not that they pin the behaviour. These checks are advisory unless noted.

| Setting | Check |
|---|---|
| `RECKON_AUTO_MUTATION` (default on) | When the green gate rests on a test the agent wrote or edited in this run, a small mutation probe runs automatically. A surviving mutant means the test does not pin the change. |
| `RECKON_MUTATION_CHECK` | Mutation testing on the changed lines: `on` (6 mutants) or a number from 1 to 20. |
| `RECKON_LUCKY_PASS_CHECK=1` | On a bugfix or reproduce run, revert the change and re-run the gate. If it still passes, the gate never exercised the fix. |
| `RECKON_DIVERSE_TESTS=1` | An independent model call writes acceptance tests from the task, not the code, and runs them. |
| `RECKON_HIDDEN_GATE` | A held-out command the model never sees, run once at the end. Red is a NOT DONE reason. |
| `RECKON_PARITY_CHECK=1` | For mirrored JavaScript and Python files, run the shared functions in both runtimes on one input set and flag disagreement. |
| `RECKON_METAMORPHIC` | `spec`: reason with metamorphic relations; `check`: generate several implementations and flag divergence; `on`: both. |
| `RECKON_DIAGNOSTICS=1` | Run the project's own `node --check`, `tsc`, `ruff` or `pyflakes` on the changed files. |
| `RECKON_SMOKE=1` | Load each changed JavaScript file in a sandboxed VM and flag a top-level `ReferenceError`. |
| `RECKON_BRIEF_JUDGE=1` | A yes/no checklist derived from the brief before the run, judged afterwards against the diff and gate output. |
| `RECKON_READINESS=1` | A readiness judgement beside the verdict, quoting the run's own material. |

The `deep` and `campaign` tiers turn some of these on.

## 🎯 Orchestration

All of these run under the same gate, and the gate picks the winner. Model opinion never overrides it.

| Setting | What it does |
|---|---|
| `RECKON_SAMPLES=N` | Best-of-N (up to 8): N independent runs in isolated worktrees; the gate-passing winner's diff is replayed onto your tree. Needs a gate and a clean tracked tree; the gate must be worktree-relative. |
| `RECKON_JUDGES` | With best-of-N and two or more passing candidates, a panel of judges checks them for reward hacking. |
| `RECKON_EVOLVE=1` | A genetic loop over best-of-N: partial-credit fitness from test counts, hunk crossover, `RECKON_GENERATIONS` generations. |
| `RECKON_SUBTASKS=N` | Split the task into up to 6 sub-tasks, each in a fresh context; only a short summary is carried forward. |
| `RECKON_PLAN_PANEL` | Draft several approaches and pick one before coding. |
| `RECKON_AUTO_REVERT=1` | Roll back a change that broke a gate that passed before. |

```bash
export RECKON_SAMPLES=5
task --write --until "pytest -q tests/test_tz.py" "fix the DST off-by-one in the scheduler"
```

Here's how best-of-N and sub-tasks fit together under the one gate:

```mermaid
flowchart TD
    T["Task + gate"] --> P{"Best-of-N preconditions met?"}
    P -->|"no"| ONE["Run once, footer says so"]
    P -->|"yes, RECKON_SAMPLES=N"| W["N runs in isolated worktrees"]
    W --> G["Gate runs in each worktree"]
    G --> J{"Two or more pass?"}
    J -->|"yes, RECKON_JUDGES"| JP["Judges check for reward hacking"]
    J -->|"one passes"| WIN["Gate-passing winner"]
    JP --> WIN
    WIN --> RP["Winner's diff replayed onto your tree"]
    T -.->|"RECKON_SUBTASKS=N"| ST["Up to 6 sub-tasks, each in a fresh context"]
    ST --> SUM["Only a short summary is carried forward"]
```

Good to know: if the preconditions for best-of-N are not met, Reckon runs once and says so in the footer.

## 🏭 Running in CI

Everything here runs headless from the engine CLI. The exit code is the verdict:

```bash
node core/scripts/reckon-companion.mjs task --write --method tdd --until "npm test" "<task>"
```

`RECKON_EVAL_MODE=1` blocks fetches to version-control hosts during benchmarks, so an agent with web or MCP access
cannot read a published fix instead of solving the task.

## 🔗 See also

- [Overview](01-overview.md) — what DONE requires.
- [Configuration](07-configuration.md) — every setting with its default.
- [Safety and isolation](08-safety-and-isolation.md) — protected paths and outbound actions.
