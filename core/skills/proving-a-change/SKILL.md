---
name: proving-a-change
description: How to finish a task in this engine so the result is provable rather than asserted — what counts as evidence, which finish-time checks will refuse a premature finish() and why, and the concrete shape of a bug fix, a new feature with tests, and a refactor. Use when planning or completing any write task, when a finish() has been refused, when deciding what test to write, or when unsure what "done" has to mean here. Triggers on "am I done", "finish", "what should I test", "the run was held", "not done", "acceptance criteria", "how do I prove this works".
license: AGPL-3.0-or-later (part of reckon-agent)
compatibility: Designed for the reckon engine; the rules generalise, the named checks do not.
metadata:
  origin: authored
---

# Proving a change

This engine does not accept a claim that work is done. It accepts **a command that passed over a real diff**.
Everything below follows from that one rule, and every check named here exists because a run once claimed
completion it could not support.

Read a workflow below for the shape you are actually in. Do not read all of them.

| You are… | Read |
|---|---|
| fixing a defect | [`workflows/fix-a-defect.md`](workflows/fix-a-defect.md) |
| adding behaviour that needs tests | [`workflows/add-behaviour.md`](workflows/add-behaviour.md) |
| changing structure without changing behaviour | [`workflows/refactor-safely.md`](workflows/refactor-safely.md) |

## What counts as evidence

Evidence is a command this run executed that **exited 0**, and whose output mentions the thing you are
claiming. Nothing else is evidence:

- A checkmark you wrote on your own plan is not evidence.
- "The tests should pass" is not evidence. Run them.
- A suite that timed out is not a suite that passed — an exit code that was never reported is not a zero.
- A number in your summary ("12% faster", "40 tests") that appears in no command you ran is unsupported. Either
  run the command that produces it, or do not state the number.

## What will refuse your finish()

These fire once each, and every one of them has a cheap honest exit. They are not obstacles to get around;
each marks a specific way a run has previously reported success it did not have.

- **Your test builds its own wiring.** A test that constructs the feature object directly and never drives the
  entry point its sibling tests use stays green even when the feature is disconnected from the real pipeline.
  Measured on a benchmark: across 21 solutions, exactly one caught a system unregistered from its pipeline —
  the one that drove the documented entry point. Add a case that goes through the real entry point.
- **A completed step names a check that never passed.** If you wrote an acceptance criterion, run the thing it
  names. If it genuinely cannot be run — a visual or manual behaviour — say so plainly and state what you
  observed instead.
- **You marked work complete with no criterion at all and ran nothing.** Then every claim rests on your own
  checkmark. Name what would prove it and run that, or say plainly that nothing here is runnable.
- **Your own checklist still lists targets as not done.** Finish the work, or mark the step done and say which
  and why. An operator cannot check a `finish()` that its own plan contradicts.
- **You changed source and added no test when tests were asked for**, or changed one backend and left its
  mirror untested.
- **Your summary reports on a state you never observed** ("this was already in place") while your own edits
  landed this run.

## The two rules behind all of it

1. **Write the test so that it can fail.** A test that would pass with the feature deleted proves nothing. If
   you cannot say what change to the code would turn your test red, you have not written a test yet.
2. **A green check is a claim about what it covers, not about the task.** Before finishing, ask which layer
   would have caught this if it were wrong — and if the answer is "none", that is the gap to close.
