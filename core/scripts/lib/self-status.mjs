// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator): "the agent should see the work log, so it can judge how the work is going — people use
// that trick all the time."
//
// It could not. The run's own accounting was OPERATOR-ONLY: `buildProgressLine` (v3.128.0) had exactly one
// consumer in the engine — `emit(onProgress, …)` — and every MODEL-facing injection carried at most a bare
// iteration count with no denominator and never the clock. The sharpest instance is v3.129.0's own fix:
// `budgetExceedsClock` warns "271 steps at this workspace's pace is ≈2h, but 60 minutes remain" — to the
// operator, once, before the loop. The party that can actually narrow the plan in response was never told.
//
// WHAT THE MODEL IS GIVEN is the subset it can ACT on: where it stands in the step budget, whether the clock
// will let it get there, what it has landed, and its own checklist. Money is deliberately absent. An operator
// acts on dollars — widen the budget, steer, cancel; a model cannot, and a spend figure only invites thrift it
// has no way to evaluate. The plan fraction rides along labelled as the model's own claim, for the same reason
// it is labelled in the operator's line: this product exists because a model's account of its progress is not
// evidence.
//
// IT NEVER SAYS "HURRY". When the clock binds, the instruction is to NARROW — land a smaller change completely
// — because the exit gate is objective: a rushed finish over incomplete work returns NOT DONE either way, so
// "go faster" is advice that cannot help and can only produce a worse artifact.
//
// The clock question is not re-derived here. `budgetExceedsClock` already answers "can this many steps fit that
// much clock" and is fed a SAMPLE: before the run there is no pace yet, so the workspace ledger is the only
// evidence; mid-run this run's own measured pace is better evidence about this run. Same arithmetic, two
// samples — re-deriving it in a second surface is the mistake v3.125.0 already paid for once.
import { budgetExceedsClock } from "./cost.mjs";
import { formatDuration } from "./progress-stats.mjs";
import { resolveEveryInterval } from "./env.mjs";

const DEFAULT_EVERY = 10;

/** How often the model is handed its own status, in iterations. 0 (or off/false/no) disables it. */
export function resolveSelfStatusEvery(env = process.env) {
  return resolveEveryInterval(env, "RECKON_SELF_STATUS_EVERY", DEFAULT_EVERY);
}

/**
 * Whether the wall clock will stop this run before its step budget does — the clash object, or null.
 *
 * FEEDBACK (QA harness, A/B protocol §1): the status block is really TWO treatments. Regime A is facts and a
 * pace projection; Regime B adds the ⚠️ NARROW directive, and it is the behavioural one the whole question is
 * about. Their §4 instruments the experiment on how many injections carried the clause — and an A/B whose runs
 * never enter Regime B "measures Regime A and reports 'no effect' about a treatment that never fired", which
 * looks exactly like a real null.
 *
 * So the predicate is exported and the block CALLS it, rather than the counter re-deriving it from the rendered
 * text. One implementation, two readers: the clause and the count cannot disagree about whether the clock bound
 * — which is the v3.125.0 rule (two contradictory verdicts in one footer) applied before it can happen.
 */
export function clockBindsNow({ iteration = 0, limit = 0, elapsedMs = 0, clockLeftMs = 0 } = {}) {
  const stepsLeft = limit > iteration ? limit - iteration : 0;
  const paced = iteration >= 2 && elapsedMs > 0;
  if (!paced || stepsLeft <= 0 || !(clockLeftMs > 0)) return null;
  return budgetExceedsClock(stepsLeft, clockLeftMs, { stepped_iterations: iteration, stepped_ms: elapsedMs });
}

/**
 * The model-facing status block, or null when there is nothing worth saying. Pure: every input is passed in, so
 * the wording is testable without running an agent.
 *
 * Every field abstains rather than guesses. No `limit` means no denominator and no projection; a disabled wall
 * clock (`clockLeftMs` 0 or absent) means the clock is not mentioned AT ALL — silence, never "you have plenty
 * of time". A single step is not a pace, so the projection waits for the second one.
 */
export function buildSelfStatus({
  iteration = 0,
  limit = 0,
  elapsedMs = 0,
  clockLeftMs = 0,
  editsApplied = 0,
  touchedFiles = [],
  plan = null
} = {}) {
  if (!(iteration > 0)) return null;

  const facts = [limit > 0 ? `${iteration}/${limit} steps used` : `${iteration} steps used`];
  const files = Array.isArray(touchedFiles) ? touchedFiles.length : 0;
  const edits = Number(editsApplied) || 0;
  facts.push(
    edits > 0
      ? `${edits} edit${edits === 1 ? "" : "s"} recorded${files > 0 ? ` in ${files} file${files === 1 ? "" : "s"}` : ""}`
      : "no edits yet"
  );
  if (elapsedMs > 0) facts.push(`${formatDuration(elapsedMs)} elapsed`);
  const steps = Array.isArray(plan) ? plan : [];
  if (steps.length > 0) {
    const done = steps.filter((s) => s?.status === "completed").length;
    facts.push(`plan ${done}/${steps.length} by your own checklist`);
  }

  const lines = [
    "RUN STATUS (the engine's own accounting of this run, not your recollection of it): " + facts.join(" · ") + ".",
    "This is how the work is actually going. Use it to decide what to do next, not to hurry."
  ];

  const stepsLeft = limit > iteration ? limit - iteration : 0;
  const paced = iteration >= 2 && elapsedMs > 0;
  if (paced && stepsLeft > 0) {
    lines.push(
      `At this run's measured pace (≈${formatDuration(elapsedMs / iteration)}/step) the remaining ${stepsLeft} ` +
        `step${stepsLeft === 1 ? "" : "s"} would take ≈${formatDuration((elapsedMs / iteration) * stepsLeft)}.`
    );
  }

  // The clock, only when there is one. Same question as the pre-run warning, asked of this run's own pace.
  const clash = clockBindsNow({ iteration, limit, elapsedMs, clockLeftMs });
  if (clockLeftMs > 0) {
    lines.push(`≈${formatDuration(clockLeftMs)} of the run's wall clock remains.`);
  }
  if (clash) {
    lines.push(
      `⚠️ THE CLOCK BINDS BEFORE THE BUDGET DOES: about ${clash.reachableSteps} more step` +
        `${clash.reachableSteps === 1 ? " is" : "s are"} reachable before the run is stopped, not ${stepsLeft}. ` +
        "NARROW the remaining work now: pick the smallest change that still satisfies the task, land it " +
        "completely, and verify it. A partial change that passes the exit gate is worth more than a broad one " +
        "that does not — the gate is objective and does not soften for a run that ran out of time."
    );
  }

  // The step budget can still be extended while edits are landing (the adaptive extension), so a small
  // remainder is a warning and never a promise that the run ends here. Said once, where it could mislead.
  if (!clash && limit > 0 && stepsLeft > 0 && stepsLeft <= Math.max(2, Math.ceil(limit / 10))) {
    lines.push(
      `Only ${stepsLeft} step${stepsLeft === 1 ? "" : "s"} of the budget remain${stepsLeft === 1 ? "s" : ""} (it may be extended if you keep ` +
        "landing edits, but do not plan on it): finish the change you have started and verify it rather than " +
        "opening a new one."
    );
  }

  return lines.join("\n");
}
