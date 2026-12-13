# User guide

<img src="../assets/pets/pet-fox-idle.png" alt="A pixel fox, ready to help" width="64" height="64" align="right">

Welcome back! 👋 You've installed Reckon and the [first test](../../README.md#-first-test) went green. This guide
walks you through a normal working day with it: how to write a task worth delegating, how to start and watch a run,
how to read what comes back, and how to keep going from there. Every step shows the Claude Code command first, then
the OpenCode, Codex CLI and engine CLI equivalents. Take it one section at a time. 🙂

## 📑 On this page

- [The everyday loop](#-the-everyday-loop)
- [Before you delegate](#-before-you-delegate)
- [Start a run](#-start-a-run)
- [Choose the check](#-choose-the-check)
- [Watch and steer](#-watch-and-steer)
- [Read the outcome](#-read-the-outcome)
- [Ask for a review](#-ask-for-a-review)
- [Keep going](#-keep-going)
- [Where to go next](#-where-to-go-next)

## 🔄 The everyday loop

Most days look the same. You prepare a task, hand it over with a check, keep an eye on it, read the verdict and
decide what's next:

```mermaid
flowchart TD
    P["Prepare: real paths, a check, a commit"] --> S["Start a run with a gate"]
    S --> W["Watch it: status or watch"]
    W --> Q{"Going the wrong way?"}
    Q -->|"yes"| ST["Steer it, or cancel it"]
    ST --> W
    Q -->|"no"| R["Read the verdict and the diff"]
    R --> V{"DONE?"}
    V -->|"yes"| RV["Review it, then commit"]
    V -->|"no"| C["Resume, narrow the task or fix it yourself"]
    C --> S
```

Good to know: your main agent stays in charge the whole time. It plans and reviews; Reckon does the execution, and
the gate tells you both whether the work really landed.

## 🤔 Before you delegate

A few minutes of preparation saves a lot of tokens. A good task has three things:

- 📁 **Real file paths.** Reckon sees the file system, not your conversation. "Fix the retry in
  `src/http/client.ts`" works; "fix the thing we talked about" does not.
- 🚦 **A check command.** Name the command that proves the work, such as `npm test` or
  `pytest -q tests/test_tz.py`. Without one, nothing objective proves the run.
- 💾 **A commit first.** Commit before you delegate, so every edit can be reverted with plain git. By default
  Reckon is not a sandbox: a command the agent runs has your file and network access.

Delegate when the work is substantial and checkable: a multi-file change, a bug with a failing test, a scattered
feature, a migration, a deep review. Keep it yourself when it's a one-line edit you can finish faster than you can
describe it. For a very large multi-file refactor, your main agent may still be the better tool.

💡 Tip: not sure the task is ready? From the engine CLI, `refine "<task>"` writes your rough task up as a task card,
asks only what blocks a good card and runs nothing. In OpenCode use `/reckon-refine`; in Codex, the `reckon_refine`
tool. And `task --dry-run` prints the whole plan (tier, flags, gate chain, protected paths, balance) with no model
call and no writes.

A few more options for an unfamiliar task:

- `--read-only` for diagnosis only: no edits, no shell commands beyond read-only ones.
- `--worktree` to work on a branch `reckon/<job-id>` in a separate worktree, leaving your working copy alone. See
  [Working in a separate worktree](04-gates-and-methods.md#-working-in-a-separate-worktree).

## 🚀 Start a run

Here's the same task in each host. Write mode is the default for a delegated task.

**Claude Code:**

```text
/reckon:rescue --until "npm test" "add a retry with backoff to src/http/client.ts"
```

**OpenCode:** name the check in your words, and the command passes it on as the gate.

```text
/reckon-rescue add a retry with backoff to src/http/client.ts, until `npm test` passes
```

You can also hand a task to the `@reckon-rescue` subagent from any conversation.

**Codex CLI:** ask Codex to call the `reckon_rescue` tool.

```text
Use reckon_rescue on this repository: add a retry with backoff to src/http/client.ts,
until "npm test" passes.
```

**Engine CLI**, from a clone of this repository, inside your project:

```bash
node <path-to-reckon-agent>/core/scripts/reckon-companion.mjs task --write --until "npm test" "add a retry with backoff to src/http/client.ts"
```

### Foreground or background

A short task can run in the foreground: you wait and the result appears when it's done. For anything longer, run
it in the background and carry on with your own work.

| Host | Background run | Foreground run |
|---|---|---|
| Claude Code | `/reckon:rescue --background ...` | the default, or `--wait` |
| OpenCode and Codex CLI | `background: true` on `reckon_rescue` | the default |
| Engine CLI | `task --background ...` | the default |

A background run gives you a job id. You'll use it in the next sections.

Good to know: for a fresh, non-trivial write task with no tuning flags, `/reckon:rescue` asks a few short questions
once (task kind, rigour against speed and cost, compute budget, whether tests are required). Pass `--auto` to let
the engine infer the flags from the task text instead, or `--no-interview` to skip it. See
[/reckon:rescue](03-commands.md#-reckonrescue).

## 🚦 Choose the check

The check is the heart of a run. A write run ends DONE only when its exit gate passes against the final files.
If the gate fails, the agent gets the output, fixes the cause and the gate runs again, up to
`RECKON_MAX_GATE_LOOPS` loops (default 3).

| You want | Use |
|---|---|
| One command | `--until "npm test"` |
| Several named steps, in order | `--until-all "lint=npm run lint" --until-all "test=npm test"` |
| A common script by name | `--gate-preset test`, `lint`, `build` or `typecheck` |
| Reckon to find the project's test command | `--gate-preset auto` (Claude Code and the engine CLI) |
| A default for every write run in this shell | `RECKON_GATE="npm test"` |

In Codex and OpenCode the same choices are the `until`, `until_all` and `gate_preset` arguments of
`reckon_rescue`.

Then, if you like, shape *how* the agent works:

- 🧪 **A method.** `--method tdd`, `bugfix`, `reproduce`, `optimize` and others change the approach and what the
  finish checks require. For example `--method bugfix` reproduces first against an existing failing test, which
  stays read-only.
- 🎛️ **A tier.** One word sets a whole configuration: `--tier quick` for mechanical one-liners, `deep` for careful
  work, `campaign` for big jobs with best-of-3, `auto` to classify the task.

```text
/reckon:rescue --method bugfix --until "pytest -q tests/test_tz.py" "fix the DST off-by-one in scheduler.py"
```

💡 Tip: a gate proves exactly what it runs, nothing more. If `npm test` covers one module, the rest can still be
broken, so gate the artifact itself where you can: a build, a type-check, a smoke test. More in
[A gate proves only what it runs](01-overview.md#-a-gate-proves-only-what-it-runs).

When a failing test belongs to someone else's change, name it rather than ignoring the exit code:
`--gate-allow-fail <pattern>`. The allowance is always printed on the verdict line. See
[Allowing a known red test](04-gates-and-methods.md#-allowing-a-known-red-test).

For every gate option, method and tier in depth, see [Gates and methods](04-gates-and-methods.md).

## 👀 Watch and steer

A background job moves through a few simple states:

```mermaid
stateDiagram-v2
    state "⏳ queued" as Queued
    state "🔄 running" as Running
    state "✅ completed" as Completed
    state "❌ failed" as Failed
    state "🚫 cancelled" as Cancelled
    [*] --> Queued
    Queued --> Running: the run starts
    Queued --> Cancelled: cancel
    Running --> Completed: exit 0
    Running --> Failed: non-zero exit
    Running --> Cancelled: cancel
    Completed --> [*]
    Failed --> [*]
    Cancelled --> [*]
```

Good to know: "failed" here is the job's state, not a crash. A run that ends NOT DONE or PARTIAL exits non-zero, so
its job shows as failed, and the status names the reason.

| What you want | Claude Code | OpenCode | Codex CLI | Engine CLI |
|---|---|---|---|---|
| See your jobs | `/reckon:status` | `/reckon-status` | `reckon_status` | `status` |
| See one job in full | `/reckon:status <job-id>` | `/reckon-status <job-id>` | `reckon_status` with `job_id` | `status <job-id>` |
| Follow the log live | — | — | — | `watch <job-id>` |
| Correct a running job | `/reckon:steer <message>` | `/reckon-steer <message>` | `reckon_steer` | `steer [job-id] <message>` |
| Stop a job | `/reckon:cancel <job-id>` | `/reckon-cancel` | `reckon_cancel` | `cancel <job-id>` |
| Read the final output | `/reckon:result <job-id>` | `/reckon-result` | `reckon_result` | `result <job-id>` |

**Status.** Without an id you get a table of current and recent jobs. With an id you get the full record. A running
write job also carries live counters: iteration, budget, edits, files, the gate state, the cost so far and the
elapsed time. In Claude Code, `/reckon:status <job-id> --wait` waits for the job to finish.

**Watch.** From the engine CLI, `watch <job-id>` prints each new log line as it lands. It exits 0 when the job ends
and 2 at `--timeout-ms`. Add `--from-start` to replay the log from the beginning.

**Steer.** Noticed the run heading the wrong way? Steer it instead of cancelling and paying for a new run:

```text
/reckon:steer the retry must not wrap POST requests; only GET and HEAD
```

The message is picked up at the next iteration boundary and ranks above the original brief where they disagree.
It's delivered at most once. Two steer lines have a special meaning:

- `ALLOW-FAIL: <pattern>` lets a named failing test through the gate from the next gate run.
- `ALLOW-PATH: <path>` lifts one path that the brief both targets and forbids. When that happens, the run stops and
  asks you instead of guessing.

💡 Tip: with `RECKON_ASK_USER=1`, a tracked job may ask you a blocking question. The status shows the question and
the exact `/reckon:steer` line that answers it. If nobody answers within `RECKON_ASK_TIMEOUT_MS` (default 10
minutes), the run carries on with a stated assumption.

## 🏁 Read the outcome

Every write run ends with a verdict line and a footer. Start with the verdict:

| Verdict | What it means | Exit code |
|---|---|---|
| **DONE** | The gate passed against the final files and the finish checks found nothing missing. | 0 |
| **NOT DONE** | A named reason blocks completion: the gate is still red, nothing was applied, tests were asked for and not added, and so on. | non-zero |
| **PARTIAL** | The run stopped at a limit: the wall clock, the iteration budget, the cost ceiling or an exhausted balance. | non-zero |

The verdict line always shows the gate's own result beside the verdict, for example
``Verdict: ✅ DONE — Exit gate: ✅ GREEN (`npm test`).`` A NOT DONE line lists each reason. A DONE with no gate
says that nothing objective proves the run and suggests adding `--until`.

### 🧾 The reasons

Read a NOT DONE reason as a to-do item, not a failure of yours. Some common ones:

- 🔴 **The gate is still red.** The fix loop ran out. Look at the failing step named in the footer.
- 🫙 **Zero edits applied.** A run that planned or attempted edits but landed none can't pass. A run that left the
  tree identical to `HEAD` is labelled NO-OP.
- 🧪 **Tests asked for, none added.** The task asked for tests and only source changed.
- 📋 **Parts of the brief untouched.** A multi-part brief named a file or identifier the run never touched.
- 🔒 **A protected file changed.** Existing tests the verdict depends on are read-only in a gated run.

A PARTIAL report lists the files edited so far, the gate state, what is unverified, what remains and the command to
resume. It's printed, stored with the job and saved to `.reckon/partial-report.json`.

### ✋ Finish holds, and lifting one on purpose

A finish hold is a check that stops a premature DONE. Each hold names its reason and has exactly one variable that
lifts it, printed right on the line as `[lift with RECKON_...]`. For example:

| Hold | Lift |
|---|---|
| Tests were asked for but none were added | `RECKON_ALLOW_MISSING_TESTS=1` |
| A multi-part brief left parts untouched | `RECKON_ALLOW_PARTIAL_BRIEF=1` |
| The agent's own checklist still has open items | `RECKON_ALLOW_UNFINISHED_PLAN=1` |
| A test file the request never asked for is still there | `RECKON_ALLOW_UNREQUESTED_TESTS=1` |
| An `optimize` run never ran a profiler | `RECKON_ALLOW_NO_PROFILE=1` |
| A gate step exited 0 after running zero tests | `RECKON_GATE_ALLOW_ZERO_TESTS=1` |

Lift a hold only when the check doesn't fit the task, never just to make a run green. For example, a lint-only chain
legitimately runs no tests. The lifts are environment variables, so set one for a single run from the engine CLI:

```bash
RECKON_GATE_ALLOW_ZERO_TESTS=1 node <path-to-reckon-agent>/core/scripts/reckon-companion.mjs task --write --until-all "lint=npm run lint" "fix the lint errors in src/"
```

In Claude Code, Codex CLI and OpenCode, set it in the shell that launches the host. The full list is in
[Completion holds](07-configuration.md#-completion-holds).

### 🔎 The diff

The verdict tells you whether the check passed; the diff tells you what changed. Read it before you rely on the
work:

```bash
git diff
```

Reckon checks the edits it reports against the real working-tree diff and corrects a summary that disagrees. If you
committed before delegating, `git checkout -- <file>` or `git restore <file>` puts any file back.

### 💸 The cost line

The footer prints an estimate such as `cost: ≈$… this run` and a `tokens: … (N cached)` line. To cap spending, set
`RECKON_MAX_USD` (default 0, no cap): once the recorded spend for a task chain reaches it, no new model request is
sent, and the run stops PARTIAL with its edits kept. `RECKON_SHOW_BALANCE=1` adds your account balance. See
[Cost](05-models-and-editing.md#-cost).

At the very end comes **Suggested next steps** 💡: ranked follow-ups based on what happened, such as "resume to fix
it" for a red gate step.

## 🔍 Ask for a review

Reviews are read-only. They never edit files, and they return the review as written.

```text
/reckon:review                         # the working tree
/reckon:review --base main             # this branch against main
/reckon:adversarial-review --base main is the retry policy safe under load?
```

| | `/reckon:review` | `/reckon:adversarial-review` |
|---|---|---|
| Asks | Are there defects in this change? | Is this the right approach at all? |
| Default model | `deepseek-v4-flash`, standard thinking | `deepseek-v4-pro`, maximum reasoning |
| Focus text | No | Yes, after the flags |
| Other model | `--model pro` for a slower, more thorough pass | `--model flash` for a cheaper run |
| OpenCode | `/reckon-review` | `/reckon-adversarial-review` |
| Codex CLI | `reckon_review` | `reckon_adversarial_review` |

Without `--wait` or `--background`, the Claude Code command estimates the review size and asks you once whether to
wait.

Good to know: every finding's cited file, line range and quote is checked against the real tree. A citation that
can't be confirmed is re-anchored or marked unverified, so treat a marked finding with suspicion. If files were
excluded or the diff was too large, the output says so in a "Review coverage" warning.

💡 Tip: for a panel of parallel critics (correctness, security, regressions, tests, formal logic), set
`RECKON_REVIEW_PANEL=on` (or `2` to `5`). In Codex, the `panel` argument of `reckon_adversarial_review` does the same
for one call. To have Claude Code review the work every time a session ends, run
`/reckon:setup --enable-review-gate`.

## 🔁 Keep going

### ⏩ Resume a run

A NOT DONE or PARTIAL run doesn't have to start over. Continue the same thread:

```text
/reckon:rescue --resume --patch-only "the gate is still red on test_backoff; fix the jitter bound"
```

- `--resume` continues the last Reckon thread in this repository; `--fresh` starts a new one. With neither, Claude
  Code asks once when a resumable thread exists.
- `--patch-only` lets existing files change only through surgical edits, so a continuation can't rewrite working
  code from memory. Prefer it on every resume.
- In Codex and OpenCode, pass `resume: true` with `patch_only: true` to `reckon_rescue`.
- From the engine CLI, `task --resume-last --write` continues and reads `.reckon/partial-report.json` to seed it.

💡 Tip: for a small fix late in a long thread, a `--fresh` run with the exact `file:line` is often quicker than a
resume.

### 🧠 Memory

After write runs that applied edits, Reckon remembers where they landed, so the next task can find known targets
without searching again. Memory is a hint, never evidence, and you can inspect and correct it:

```text
/reckon:memory list                # what the store holds and which hints paid off
/reckon:memory why src/parser.ts   # every record about one file
/reckon:memory forget src/parser.ts
```

In OpenCode use `/reckon-memory`; in Codex, the `reckon_memory` tool. Use `forget` when a hint is live but wrong,
for example when the code moved inside a file. Add `.reckon/` to your `.gitignore`. More in
[Project memory](06-memory-and-skills.md#-project-memory).

### 🌱 What to do next

- ✅ **DONE:** read the diff, run a review if the change matters, then commit.
- 🔴 **NOT DONE:** follow the reason. Resume with `--patch-only`, narrow the task, or lift a hold on purpose if the
  check really doesn't fit.
- ⏳ **PARTIAL:** resume from the report, or raise the limit that stopped it, such as `--max-iterations`.

Looking for ideas? From the engine CLI, `insights` gives local, evidence-backed tips about your project with no key
needed, and `suggest --paths <path>` offers three to five task suggestions for the files you pick.

## 🧭 Where to go next

You've got the whole loop now. 🎉 Here's where to dig deeper:

- [Handbook](15-handbook.md) — the next step after this guide, in more depth.
- [Cookbook](16-cookbook.md) — ready-made recipes for common tasks.
- [Commands](03-commands.md) — every command and its equivalent in each host.
- [Gates and methods](04-gates-and-methods.md) — exit gates, methods, tiers and orchestration in depth.
- [Overview](01-overview.md#-what-done-requires) — exactly what DONE requires.
- [Configuration](07-configuration.md) — every `RECKON_*` variable with its default.
- [Safety and isolation](08-safety-and-isolation.md#-the-short-version) — what the agent may and may not do.
- [Codex CLI](10-codex.md) and [OpenCode](11-opencode.md) — host-specific setup and troubleshooting.
- [Features](12-features.md) — every feature on one page.
