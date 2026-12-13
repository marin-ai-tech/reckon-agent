// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM "agentic uncertainty" (arXiv:2602.06948), through its ASYMMETRY rather than its instrument.
//
// The paper measures how well an agent predicts its own success on SWE-bench Pro, in four interrogation modes,
// across three frontier models. The headline is that every model is badly calibrated — on tasks they FAILED the
// agents still forecast success 62% of the time. The number worth building on is the other one: on tasks they
// PASSED they expressed doubt only 11% of the time. Confidence is cheap and constant, so it carries almost no
// information; DOUBT is rare, so when it appears it is worth something. The paper's own best configuration
// (adversarial post-execution) still leaves 45% of assessments overconfident, which is why none of its
// instruments can gate anything here — a probability that wrong would be authority without information.
//
// This engine already refuses model confidence: `finish()` proves nothing, a passing command over a real diff
// does. But it had no use for the other half. The run's PLAN is expressed doubt in mechanical form — the model's
// own checklist, written BEFORE the patch existed (the paper's pre-execution view, which it measures as better
// calibrated than the post-patch one, because seeing the patch anchors the assessor on its surface plausibility).
// `planAllComplete` was consulted three times mid-run to nudge the model ONWARD, and never once at finish() to
// test the claim. A run could call finish with two of its own three targets still marked pending and be reported
// `✅ DONE`.
//
// The asymmetry is the safety property, and it is why this reads only one direction: a plan marked fully
// complete proves NOTHING and is never treated as evidence of anything. Only the model's own admission that it
// is not finished is used, and only to ask it to reconcile.

/** Steps the model itself has not marked completed. Order-preserving; descriptions only. */
export function pendingPlanSteps(plan) {
  if (!Array.isArray(plan)) return [];
  return plan
    .filter((s) => s && typeof s === "object" && s.status !== "completed")
    .map((s) => (typeof s.description === "string" ? s.description.trim() : ""))
    .filter(Boolean);
}

/**
 * A snapshot of the checklist for the report and the verdict. `incomplete` is deliberately NOT "not every step
 * is completed" — a one-step plan is a formality, and an empty plan is a run that never planned. Both are
 * silence, not doubt.
 */
export function planCompletionState(plan) {
  const steps = Array.isArray(plan) ? plan.filter((s) => s && typeof s === "object") : [];
  const pending = pendingPlanSteps(steps);
  return {
    steps: steps.length,
    completed: steps.length - pending.length,
    pending,
    incomplete: steps.length > 1 && pending.length > 0
  };
}

/**
 * The one-shot hold. Fires when the model calls finish() with edits applied while its OWN checklist still lists
 * targets as unfinished. It is a reconciliation, not an accusation: the two honest answers (do the work, or say
 * the step is obsolete and mark it) both end the run, so a model that simply forgot to tick a box is not
 * punished for it — it just has to say so once, on the record.
 */
export function planPendingHoldMessage(state) {
  if (!state?.incomplete) return null;
  const shown = state.pending.slice(0, 6);
  const more = state.pending.length - shown.length;
  return (
    `finish refused (one-time check). You planned ${state.steps} targets and ${state.completed} ` +
    `${state.completed === 1 ? "is" : "are"} marked completed. By YOUR OWN checklist these are not done:\n` +
    shown.map((d) => `  - ${d}`).join("\n") +
    (more > 0 ? `\n  …and ${more} more` : "") +
    `\n\nA finish() while your own plan disagrees is the one thing an operator cannot check for you: they see ` +
    `"done", the checklist says otherwise, and nothing reconciles the two. Do exactly ONE of these now:\n` +
    `  1. Do the remaining work, then call finish.\n` +
    `  2. If a step turned out to be unnecessary or was already satisfied by another edit, call update_plan to ` +
    `mark it completed — and say WHICH and WHY in your finish summary.\n` +
    `Then call finish once more; it will be accepted either way. Do not re-read files you have already seen.`
  );
}

/** The verdict reason's text, used only when the run finished with the plan still unreconciled AFTER the hold. */
export function planUnfinishedReason(state) {
  if (!state?.incomplete) return null;
  const n = state.pending.length;
  return (
    `the run's own checklist still lists ${n} of ${state.steps} planned target${state.steps === 1 ? "" : "s"} ` +
    `as not done (${state.pending.slice(0, 2).map((d) => `"${d}"`).join(", ")}${n > 2 ? ", …" : ""}) — ` +
    `it was asked to reconcile this and finished anyway`
  );
}

/** RECKON_ALLOW_UNFINISHED_PLAN=1 — the operator's "yes, I know, that is fine" for the verdict reason above. */
export function allowUnfinishedPlan(env = process.env) {
  const raw = String(env?.RECKON_ALLOW_UNFINISHED_PLAN ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "on" || raw === "yes";
}
