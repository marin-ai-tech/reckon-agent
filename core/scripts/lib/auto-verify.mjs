// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit A04/A07 supersedes the historical revert policy below: typed tasks use agreed checks; legacy
// baseline probes use isolated bounded copies and complete failure identities, with explicit unknown.
// POST-RUN VERIFICATION OF A GATELESS RUN (benchmark §3).
//
// THE MEASUREMENT. In 19 benchmark runs the agent itself logged "This project looks gateable: package.json
// defines a `test` script — re-run with --until \"npm test\"", and went on without a gate. In 15 of them the run
// ended "Verdict: DONE — Exit gate: none was given (no objective check ran)". The engine worked out the exact
// command, printed it, and then proved nothing — on a project that could have been proved.
//
// WHY IT WAS ADVISORY, AND WHY THAT OBJECTION IS NOW ANSWERED. The v3.43.0 comment said it plainly: "silently
// gating a run on a command the operator did not choose could fail for environmental reasons and turn good work
// into NOT DONE." That was right, and it is exactly what the baseline probe removes. If the inferred command
// fails, we revert to the run-start baseline and run it AGAIN:
//
//   red after, GREEN at baseline  -> this run broke it. A regression, and NOT DONE is the honest verdict.
//   red after, RED at baseline    -> it was already failing (a broken suite, a missing dependency, the operator's
//                                    environment). Reported, and the run is NOT blamed for it.
//
// WHAT THIS IS NOT. It is not a gate. A gate LOOPS: the agent sees the failure and gets to fix it. This runs
// once, after the agent has stopped, and can only report. Every surface says so, because calling it a gate would
// claim the run had a chance it never had.

import { countTestsRun } from "./gate.mjs";
import { compareFailures } from './failure-comparison.mjs';

export const AUTO_VERIFY_ENV = "RECKON_AUTO_VERIFY";

/** On by default. `0`/`off`/`false` disables. */
export function resolveAutoVerify(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.[AUTO_VERIFY_ENV] ?? "").trim());
}

/**
 * Whether to spend the extra command run: enabled, a WRITE run, no gate was given, the project turned out to be
 * gateable, and the run actually changed something. A run that changed nothing has nothing to verify — its
 * report already says it was a no-op, and a green check would only decorate that.
 */
export function shouldAutoVerify({ enabled, write, hasGate, inferred, recordedEdits, relevantChange = true, verificationPolicy = null } = {}) {
  // task-result-contract round 2: `relevantChange: false` - the caller established from the typed contract and the
  // ACTUAL diff that nothing but the declared artifacts/documentation changed, so the project's code suite judges
  // nothing this run delivered. Omitted (every legacy caller) it is true and the old rule holds unchanged.
  return Boolean(enabled) && Boolean(write) && !hasGate && Boolean(inferred?.command) && Number(recordedEdits) > 0 && relevantChange !== false && (!verificationPolicy || verificationPolicy.inferRegression);
}

/**
 * Run the inferred check, and only on failure pay for the baseline probe. Effects are injected:
 *   runCheck()      => { passed } — the inferred command against the CURRENT tree
 *   probeBaseline() => { passed } — the same command against the run-start baseline, edits restored afterwards
 * Returns { command, why, passed, baselinePassed, regression } — `baselinePassed` is null when the probe was not
 * needed or could not run. Regression needs an observed green baseline, collection collapse or a new measured
 * failure absent from a complete baseline set. Unknown comparison is null, never a claim of no regression.
 */
export async function runAutoVerify({ inferred, runCheck, probeBaseline } = {}) {
  if (!inferred?.command || typeof runCheck !== "function") return null;
  const base = { command: inferred.command, why: inferred.why ?? null };
  // The executed-test count from whatever evidence the probe carries: an explicit number, a gate-chain step,
  // or the raw OUTPUT (the module parses it itself — a caller should not have to pre-digest the evidence for
  // the comparison to be honest; this is the shape the tester's BP1 fixture demands).
  const ranOf = (r) => {
    const n = r?.testsRan ?? r?.chain?.[0]?.testsRan;
    if (Number.isFinite(n)) return n;
    if (typeof r?.output === "string" && r.output) return countTestsRun(r.output);
    return null;
  };
  let result;
  try {
    result = await runCheck();
  } catch {
    return null; // a check we could not run tells us nothing; say nothing
  }
  if (result?.passed) return { ...base, passed: true, baselinePassed: null, regression: false };
  const testsRanAfter = ranOf(result);

  let baselinePassed = null;
  let testsRanBaseline = null;
  let baselineResult = null;
  if (typeof probeBaseline === "function") {
    try {
      const probe = await probeBaseline();
      baselineResult = probe;
      baselinePassed = typeof probe?.passed === 'boolean' ? probe.passed : null;
      testsRanBaseline = ranOf(probe);
    } catch {
      baselinePassed = null; // the probe failing is not evidence about the run
    }
  }
  // FEEDBACK (benchmarks §7 #1 — the harness's oldest rule pointed back at us: compare failure SETS, not
  // booleans): "red at the baseline too" excused a run under which the suite went from RUNNING 779 TESTS to
  // not loading at all (a collection error). Red-to-worse is not "already red" — it is a different failure.
  // The cheap first cut needs no output parsing: the executed-test count. A baseline that ran tests and an
  // after-state that runs ZERO is this run's doing, whatever colour the baseline was.
  const collapsed = baselinePassed === false && testsRanBaseline != null && testsRanBaseline > 0 && testsRanAfter === 0;
  const comparison = compareFailures(result, baselineResult);
  return {
    ...base,
    passed: false,
    baselinePassed,
    testsRanAfter,
    testsRanBaseline,
    ...(collapsed ? { collapsed: true } : {}),
    ...comparison,
    ...(collapsed ? { regression: true, comparison: 'collection-collapsed' } : {})
  };
}

/** The operator-facing line, or null. Never says "gate" — it is a post-run check and the wording carries that. */
export function autoVerifyNote(result) {
  if (!result?.command) return null;
  const cmd = `\`${result.command}\``;
  if (result.passed) {
    return (
      `No exit gate was given, so the project's own check ran once after the run: ${cmd} PASSES. ` +
      "That is a post-run check, not a gate — the agent never saw a failure it could fix — but the run is no " +
      "longer unproven."
    );
  }
  if (result.collapsed) {
    return (
      `No exit gate was given, so the project's own check ran once after the run: ${cmd} ran ` +
      `${result.testsRanBaseline} test(s) at the run-start baseline and runs ${result.testsRanAfter ?? 0} now — ` +
      "the suite no longer loads. The baseline was red too, but a red baseline does not excuse a DIFFERENT " +
      "failure; this run is counted as having broken the suite. Re-run with `--until` on that command."
    );
  }
  if (result.regression) {
    if (result.newFailures?.length) return `${cmd} FAILS with newly observed failures absent from the measured baseline: ${result.newFailures.join('; ')}. The baseline was red too; this run introduced a different failure.`;
    return (
      `No exit gate was given, so the project's own check ran once after the run: ${cmd} FAILS — and it PASSED ` +
      "at the run-start baseline, so this run broke it. Re-run with `--until` on that command to let the agent " +
      "fix what it broke."
    );
  }
  if (result.comparison === 'no-new-failures') {
    return (
      `${cmd} FAILS after this run; complete measured failure sets contain no new failure identities. ` +
      "Not counted as a newly observed regression; the project's check was already red before it started."
    );
  }
  return (
    `${cmd} FAILS after this run. Whether this run caused it could not be established (the baseline probe did ` +
    "not yield a complete comparable failure set), so it is reported rather than counted against the run."
  );
}
