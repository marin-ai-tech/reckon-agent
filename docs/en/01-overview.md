# 🧭 Overview

<img src="../assets/pets/pet-cat-thinking.png" alt="A pixel cat, thinking" width="64" height="64" align="right">

Welcome! 👋 This page explains what Reckon does, how a run ends and when it's worth handing Reckon some work.

## 📑 On this page

- [What Reckon is](#-what-reckon-is)
- [Why Reckon is built this way](#-why-reckon-is-built-this-way)
- [Reckon in a swarm](#-reckon-in-a-swarm)
- [How a run ends](#-how-a-run-ends)
- [What "done" requires](#-what-done-requires)
- [A gate proves only what it runs](#-a-gate-proves-only-what-it-runs)
- [When to delegate](#-when-to-delegate)
- [See also](#-see-also)

## ✨ What Reckon is

Reckon is a tool-calling coding agent. It reads files, searches code, edits, runs commands and reviews changes.
It talks to the DeepSeek HTTPS API directly (or to another OpenAI-compatible endpoint) and needs no other CLI.

Most coding agents stop when the model says it is finished. Reckon replaces that with objective signals:

- 🚦 an **exit gate**: a command you name, run in the workspace after the agent's edits;
- 🧾 **edit accounting** reconciled with the files on disk, not with the edit calls the model made;
- 🔍 **structural scanners** that look at the diff for a green reached the wrong way.

Reckon is built to be delegated to. Your main agent (Claude Code, Codex CLI, OpenCode, or a CI job) plans the change
and reviews the outcome. Reckon does the execution on a cheaper model, and the gate tells your main agent whether the
work really landed. 🎯

## 🧱 Why Reckon is built this way

Most of Reckon's design follows from one premise: the caller is usually another program. It might be an agent, a
script or a CI job, rarely a person watching the screen. That caller has to trust the outcome without re-reading the
transcript, and each choice below serves that:

| Choice | Why |
|---|---|
| **The verdict comes from a check on disk, not from the model.** | The caller can't see the model's reasoning, and a model's "done" is the claim most often wrong. A command the caller chose, run on the final files, is something it can trust. |
| **The verdict is an exit code, with JSON beside it.** | DONE exits 0; NOT DONE and PARTIAL exit non-zero. `--json` carries the same verdict with the ranked `nextSteps`. A shell `&&`, a CI step or an orchestrator can branch on it without parsing prose. |
| **Every loop is bounded.** | An iteration budget, a wall clock and an optional dollar ceiling (`RECKON_MAX_USD`). A worker that can't finish returns PARTIAL with a resume command; it never spins unattended. |
| **Every hold names its reason and its lift.** | "Tests were asked for and not added" is something a caller can act on: send the task back, or lift the hold on purpose. A bare "failed" is not. |
| **A cheap model does the work; the strong agent keeps the judgement.** | Edits and fix-and-recheck loops burn most of the tokens. Planning and review are where a strong model pays off. Splitting the two keeps the strong model's context small and the bill low. |
| **Reckon sees the files, not the conversation.** | The brief must name the paths and the check. That makes every handoff explicit and repeatable: the same brief on the same tree is the same task. |
| **No npm dependencies, one process per call.** | The engine is plain Node.js, so it drops into any host, container or CI image. The MCP ports start it once per tool call, so no session state is left behind. |

## 🐝 Reckon in a swarm

The same choices make Reckon a convenient worker when several agents share the work. An orchestrator splits the job
into checkable tasks, hands each to Reckon with its own gate, and merges only the DONE results:

```mermaid
flowchart LR
    O["Orchestrator agent"] -->|"A2A, MCP or CLI"| S["Reckon"]
    A["Other agents"] -->|"own client tokens"| S
    S --> Q1["Workspace A queue"]
    S --> Q2["Workspace B queue"]
    Q1 --> J1["Job: task + gate"]
    Q2 --> J2["Job: task + gate"]
    J1 -->|"verdict + diff"| O
    J2 -->|"verdict + diff"| O
```

What makes this work:

- 🛰 **One worker, many callers.** `serve` speaks A2A 1.0. Any A2A client finds it through the public Agent Card and
  sends rescue or review tasks with a bearer token. Agents without A2A use the MCP tools (Codex CLI, OpenCode, and
  the engine's `mcp` command for Cursor, Qwen Code, Gemini CLI and others) or the plain CLI.
- 🔑 **A token for each agent.** `serve clients add <name>` gives an agent a token of its own. The token can use A2A
  only, can be revoked, and the jobs list and log name the client of every task.
- 🚥 **No two writers in one tree.** The service runs one job per workspace at a time; later tasks for that workspace
  wait in arrival order. Different workspaces run side by side.
- 🌿 **Parallel work in one repository.** `--worktree` runs a task on its own branch `reckon/<job-id>` in a separate
  worktree, so several runs on one repository don't touch each other's files. Inside one run, best-of-N
  (`RECKON_SAMPLES`) tries up to 8 candidates in isolated worktrees and keeps a gate-passing one.
- ⏳ **Asynchronous by default.** A background job is followed with `status`, `watch` and `result`. `steer` corrects
  a running job at its next step instead of paying for a restart, and `cancel` stops it.
- ❓ **Questions don't hang silently.** When a run needs an answer, an A2A task turns `INPUT_REQUIRED` and a job's
  status shows the exact `steer` line that answers it. The orchestrator answers on the same task.
- 💸 **Spend you can bound.** `RECKON_MAX_USD` caps a task chain. Every run reports its estimated cost, and the
  dashboard shows spend per workspace and day.

Good to know: give each parallel task its own gate. A swarm can be no more reliable than the checks that decide
when its tasks are done. See [Reckon as a service](17-a2a-and-serve.md) for the setup and the
[Cookbook](16-cookbook.md#-hand-tasks-to-reckon-from-another-agent) for ready-made prompts.

## 🏁 How a run ends

Every write run ends with a verdict line and a footer.

| Verdict | Meaning | Exit code |
|---|---|---|
| **DONE** | The agreed criteria hold: the gate passed against the final files and the finish checks found nothing missing. | 0 |
| **NOT DONE** | A named reason blocks completion: the gate is still red, nothing was applied, tests were asked for and not added, a protected file changed, and so on. | non-zero |
| **PARTIAL** | The run stopped at a limit: the wall clock, the iteration budget, the cost ceiling or an exhausted balance. | non-zero |

Here's how a write run reaches one of the three verdicts:

```mermaid
stateDiagram-v2
    state "Agent loop" as Agent
    state "Exit gate" as Gate
    state "Finish checks" as Finish
    state "✅ DONE" as Done
    state "❌ NOT DONE" as NotDone
    state "⏳ PARTIAL" as Partial
    [*] --> Agent
    Agent --> Gate: edits on disk
    Gate --> Agent: red, loop budget left
    Gate --> NotDone: still red, loop stopped
    Gate --> Finish: green
    Finish --> Done: every criterion holds
    Finish --> NotDone: a named reason blocks
    Agent --> Partial: a limit is reached
    Done --> [*]: exit 0
    NotDone --> [*]: non-zero exit
    Partial --> [*]: non-zero exit
```

A PARTIAL report lists the files edited so far, the gate state, what is unverified, what remains and the command to
resume. It is printed, stored with the job and saved to `.reckon/partial-report.json`; `--resume-last` reads it to
seed the continuation.

The footer also ends with **Suggested next steps** 💡: ranked follow-ups based on what happened. A red gate step
leads to "resume to fix it"; a stalled run leads to a narrower re-dispatch with the exact `file:line`. Under `--json`
the same list is in `payload.nextSteps` for an orchestrating agent.

## ✅ What "done" requires

Before a run may finish, the engine checks the result against the task. Examples of finish checks:

- A write run that planned or attempted edits but applied **zero** is a failure, not a success.
- A task that asks for tests and changes source without adding a test file is NOT DONE
  (lift: `RECKON_ALLOW_MISSING_TESTS=1`).
- A run that finishes while its own checklist still lists open targets is asked to reconcile first.
- A multi-part brief whose parts name a file or identifier the run never touched is held once and asked to deliver
  them or say why they are absent.
- An `optimize` run that never ran a profiler is NOT DONE (lift: `RECKON_ALLOW_NO_PROFILE=1`).
- Existing tests that the verdict depends on are read-only. Changing one without permission fails the run.
- A gate step that exits 0 after running **0 tests** counts as a failure (lift: `RECKON_GATE_ALLOW_ZERO_TESTS=1`).

Each hold names its reason, and each has an explicit setting you control to lift it. See
[Configuration](07-configuration.md).

## 🔬 A gate proves only what it runs

`--until "npm test"` proves exactly what `npm test` checks, nothing more. A few things to keep in mind:

- If the command covers one module, the rest of the work can still be broken. Where you can, gate the artifact
  itself: a build, a type-check, a page-load smoke test.
- A single pass does not exercise behaviour over time. A bug in a render loop or an accumulation across frames can
  pass a one-shot check.
- A stale cache can let a check pass that a clean run would fail. Clean first, for example
  `--until "rm -rf __pycache__ && python -m unittest"`, or `python -B`.

If the gate passed but the agent ran out of budget, the footer warns that the gate probably does not cover the
whole task.

## 🤝 When to delegate

Delegate a task when it is substantial and checkable: a multi-file change, a bug with a failing test, a scattered
feature, a migration, a deep review. Keep it yourself when it is a one-line edit you can finish faster than you can
describe it.

Tip: write the task with real file paths. Reckon sees the file system, not your conversation. Add the check command,
and commit before delegating so any edit can be reverted. 🔁

## 🔗 See also

- [User guide](14-user-guide.md) — the everyday loop, step by step.
- [Cookbook](16-cookbook.md) — recipes for common jobs.
- [Gates and methods](04-gates-and-methods.md) — how to set the gate and the method.
- [Commands](03-commands.md) — how to start, watch and steer a run.
- [Safety and isolation](08-safety-and-isolation.md) — what the agent may and may not do.
- [Features](12-features.md) — every feature on one page.
- [References](13-references.md) — the papers and projects behind the design.
