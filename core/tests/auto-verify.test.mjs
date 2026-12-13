// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (benchmark §3, v3.56.0). In 19 runs the agent itself logged "This project looks gateable:
// package.json defines a `test` script — re-run with --until \"npm test\"", and went on without a gate. In 15 of
// them the run ended "Verdict: DONE — Exit gate: none was given (no objective check ran)". The engine worked out
// the exact command, printed it, and then proved nothing on a project that could have been proved.
//
// WHY IT STAYED ADVISORY, AND WHAT CHANGED. The v3.43.0 comment recorded the objection: "silently gating a run on
// a command the operator did not choose could fail for environmental reasons and turn good work into NOT DONE."
// That was right. The answer is not to run it blindly and not to stay silent — it is the BASELINE PROBE: a
// failure counts against the run only when the same command PASSED at the run-start baseline.
import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveAutoVerify,
  shouldAutoVerify,
  runAutoVerify,
  autoVerifyNote
} from "../scripts/lib/auto-verify.mjs";
import { buildRunVerdict, verdictLine } from "../scripts/lib/verdict.mjs";

const INFERRED = { command: "npm test", why: "package.json defines a `test` script" };
import { failureEvidence, compareFailures } from '../scripts/lib/failure-comparison.mjs';
import { probeIsolatedBaseline } from '../scripts/lib/baseline-probe.mjs';
import { withTempWorkspace } from './helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';
const line = (autoVerify) => verdictLine(buildRunVerdict({ write: true, gate: null, autoVerify }), { gate: null });

test('audit red-to-red: compare measured identities, preserve unknown and describe the actual baseline', async () => {
  const red = name => ({ passed: false, testsRan: 20, output: `FAILED tests/test_project.py::${name}\n1 failed, 19 passed` });
  const changed = await runAutoVerify({ inferred: INFERRED, runCheck: async () => red('new_regression'), probeBaseline: async () => red('existing_failure') });
  assert.equal(changed.regression, true); assert.equal(changed.comparison, 'new-failures');
  assert.deepEqual(changed.newFailures, ['tests/test_project.py::new_regression']);
  assert.match(autoVerifyNote(changed), /newly observed failures/); assert.doesNotMatch(line(changed), /PASSED at the run-start baseline/);
  assert.equal(buildRunVerdict({ write: true, autoVerify: changed }).done, false);
  const same = await runAutoVerify({ inferred: INFERRED, runCheck: async () => red('existing_failure'), probeBaseline: async () => red('existing_failure') });
  assert.equal(same.regression, false); assert.equal(same.comparison, 'no-new-failures'); assert.match(autoVerifyNote(same), /no new failure identities/);
  assert.equal(compareFailures(red('new'), { passed: false, output: 'incomplete old output' }).regression, null);
  assert.equal(failureEvidence('FAILED test_x.py::failure\n2 failed').complete, false, 'truncated identity list is not a complete baseline');
  assert.equal(failureEvidence('x'.repeat(262145)).complete, false);
});

test('audit baseline isolation: checkpoint inspection never reverts working files or overwrites a concurrent human edit', () => withTempWorkspace(async cwd => {
  fs.writeFileSync(path.join(cwd, 'source.mjs'), 'agent edited');
  fs.writeFileSync(path.join(cwd, 'created.mjs'), 'new file');
  const checkpoints = { baselines: new Map([['source.mjs', 'original'], ['created.mjs', null]]) };
  let staging;
  const result = await probeIsolatedBaseline({ workspaceRoot: cwd, checkpoints, changedFiles: ['source.mjs', 'created.mjs'], run: async isolated => {
    staging = isolated; assert.notEqual(isolated, cwd);
    assert.equal(fs.readFileSync(path.join(isolated, 'source.mjs'), 'utf8'), 'original');
    assert.equal(fs.existsSync(path.join(isolated, 'created.mjs')), false);
    assert.equal(fs.readFileSync(path.join(cwd, 'source.mjs'), 'utf8'), 'agent edited');
    fs.writeFileSync(path.join(cwd, 'source.mjs'), 'concurrent human edit');
    return { passed: true };
  } });
  assert.equal(result.passed, true); assert.equal(result.probe, 'isolated-source-copy');
  assert.equal(fs.existsSync(staging), false);
  assert.equal(fs.readFileSync(path.join(cwd, 'source.mjs'), 'utf8'), 'concurrent human edit');
  const unknown = await probeIsolatedBaseline({ workspaceRoot: cwd, checkpoints, changedFiles: ['unknown.mjs'], run: async () => { throw new Error('must not run'); } });
  assert.equal(unknown.passed, null); assert.equal(unknown.probe, 'not-run');
}));

test("it spends the extra command run only where it can mean something", () => {
  const base = { enabled: true, write: true, hasGate: false, inferred: INFERRED, recordedEdits: 3 };
  assert.equal(shouldAutoVerify(base), true);
  assert.equal(shouldAutoVerify({ ...base, enabled: false }), false);
  assert.equal(shouldAutoVerify({ ...base, write: false }), false, "a read-only run has nothing to verify");
  assert.equal(shouldAutoVerify({ ...base, hasGate: true }), false, "a real gate already ran, and it LOOPED");
  assert.equal(shouldAutoVerify({ ...base, inferred: null }), false, "an undecidable project gets no invented check");
  assert.equal(shouldAutoVerify({ ...base, recordedEdits: 0 }), false, "a no-op run is already reported as one");
  assert.equal(shouldAutoVerify({}), false);
  assert.equal(resolveAutoVerify({}), true, "on by default — 15 of 19 gateable runs proved nothing");
  assert.equal(resolveAutoVerify({ RECKON_AUTO_VERIFY: "0" }), false);
  assert.equal(resolveAutoVerify({ RECKON_AUTO_VERIFY: "off" }), false);
});

test("a passing check costs nothing extra — the baseline probe is never run", async () => {
  let probed = 0;
  const result = await runAutoVerify({
    inferred: INFERRED,
    runCheck: async () => ({ passed: true }),
    probeBaseline: async () => {
      probed += 1;
      return { passed: true };
    }
  });
  assert.deepEqual(result, { command: "npm test", why: INFERRED.why, passed: true, baselinePassed: null, regression: false });
  assert.equal(probed, 0, "we only pay for the probe when there is blame to apportion");
  assert.match(autoVerifyNote(result), /PASSES/);
  assert.match(autoVerifyNote(result), /a post-run check, not a gate/, "a gate LOOPS; this ran once, after the run");
});

test("a failure with a GREEN baseline is this run's fault, and the verdict says so", async () => {
  const result = await runAutoVerify({
    inferred: INFERRED,
    runCheck: async () => ({ passed: false }),
    probeBaseline: async () => ({ passed: true })
  });
  assert.equal(result.regression, true);
  assert.match(autoVerifyNote(result), /PASSED at the run-start baseline, so this run broke it/);
  const v = buildRunVerdict({ write: true, gate: null, autoVerify: result });
  assert.equal(v.done, false, "a regression the run caused is NOT DONE, and that is now honest to say");
  assert.equal(v.reasons[0].code, "verify-regression");
  assert.match(line(result), /this run broke it/);
});

test("a failure with a RED baseline is NOT counted against the run — the whole objection", async () => {
  // This is the case the v3.43.0 comment was protecting: a broken suite, a missing dependency, the operator's
  // environment. Running the command blindly would have turned good work into NOT DONE; the probe is what makes
  // running it safe.
  const result = await runAutoVerify({
    inferred: INFERRED,
    runCheck: async () => ({ passed: false }),
    probeBaseline: async () => ({ passed: false })
  });
  assert.equal(result.regression, null, 'red colors without failure identities do not establish sameness');
  assert.equal(result.baselinePassed, false);
  assert.match(autoVerifyNote(result), /could not be established/);
  const v = buildRunVerdict({ write: true, gate: null, autoVerify: result });
  assert.equal(v.done, true, "the run is not blamed for a check that was already red");
  assert.match(line(result), /failed at the baseline too/);
  assert.match(line(result), /Nothing objective proves this run/, "and it is still unproven — that much is unchanged");
});

test("an unavailable probe reports uncertainty rather than inventing blame", async () => {
  const noProbe = await runAutoVerify({ inferred: INFERRED, runCheck: async () => ({ passed: false }) });
  assert.equal(noProbe.baselinePassed, null);
  assert.equal(noProbe.regression, null, "unknown is not a claim of no regression");
  assert.match(autoVerifyNote(noProbe), /could not be established/);
  assert.equal(buildRunVerdict({ write: true, gate: null, autoVerify: noProbe }).done, true);
  // A probe that THROWS is the same: not evidence about the run.
  const threw = await runAutoVerify({
    inferred: INFERRED,
    runCheck: async () => ({ passed: false }),
    probeBaseline: async () => {
      throw new Error("git exploded");
    }
  });
  assert.equal(threw.baselinePassed, null);
  assert.equal(threw.regression, null);
});

test("a check we could not run tells us nothing, and says nothing", async () => {
  assert.equal(
    await runAutoVerify({
      inferred: INFERRED,
      runCheck: async () => {
        throw new Error("spawn failed");
      }
    }),
    null
  );
  assert.equal(await runAutoVerify({ inferred: null, runCheck: async () => ({ passed: true }) }), null);
  assert.equal(await runAutoVerify({ inferred: INFERRED }), null);
  assert.equal(autoVerifyNote(null), null);
  assert.equal(autoVerifyNote({}), null);
});

test('"no objective check ran" stops being printed once one did', () => {
  // The exact sentence 15 benchmark runs ended on. It is still right when nothing ran, and wrong the moment
  // something did — which is the whole reason this feature exists.
  assert.match(line(null), /none was given \(no objective check ran\)/);
  assert.match(line(null), /Nothing objective proves this run/);
  const passed = { command: "npm test", passed: true, baselinePassed: null, regression: false };
  assert.ok(!line(passed).includes("no objective check ran"));
  assert.ok(!line(passed).includes("Nothing objective proves this run"));
  assert.match(line(passed), /PASSES/);
  // A real gate is untouched by any of this.
  const withGate = verdictLine(buildRunVerdict({ write: true, gate: { command: "npm test", passed: true } }), {
    gate: { command: "npm test", passed: true }
  });
  assert.match(withGate, /Exit gate: ✅ GREEN/);
});

// FEEDBACK (benchmarks §7 #1 — the harness's oldest rule pointed back at us): "red at the baseline too"
// excused a run under which the suite went from RUNNING 779 TESTS to a collection error running zero. The
// executed-test count is the cheap first cut: red-to-collapsed is a DIFFERENT failure, and it is blamed.
test("runAutoVerify: red-to-collapsed is a regression; red-to-same-red keeps the v3.43.0 contract", async () => {
  const collapsed = await runAutoVerify({
    inferred: { command: "python -m pytest -q" },
    runCheck: async () => ({ passed: false, testsRan: 0 }),
    probeBaseline: async () => ({ passed: false, testsRan: 779 })
  });
  assert.equal(collapsed.regression, true, "779 -> 0 is this run's doing, whatever colour the baseline was");
  assert.equal(collapsed.collapsed, true);
  assert.match(autoVerifyNote(collapsed), /no longer loads/);
  assert.match(autoVerifyNote(collapsed), /does not excuse a DIFFERENT failure/);

  const sameRed = await runAutoVerify({
    inferred: { command: "python -m pytest -q" },
    runCheck: async () => ({ passed: false, testsRan: 778 }),
    probeBaseline: async () => ({ passed: false, testsRan: 779 })
  });
  assert.equal(sameRed.regression, null, "test counts without failure identities leave the comparison unknown");
  assert.equal(sameRed.collapsed, undefined);

  const greenToRed = await runAutoVerify({
    inferred: { command: "npm test" },
    runCheck: async () => ({ passed: false, testsRan: 100 }),
    probeBaseline: async () => ({ passed: true, testsRan: 100 })
  });
  assert.equal(greenToRed.regression, true, "the green-to-red half keeps working (BP2)");

  const chainShape = await runAutoVerify({
    inferred: { command: "x" },
    runCheck: async () => ({ passed: false, chain: [{ testsRan: 0 }] }),
    probeBaseline: async () => ({ passed: false, testsRan: 42 })
  });
  assert.equal(chainShape.regression, true, "the summarizeGateChain shape carries the count too");
});

test("runAutoVerify parses raw OUTPUT itself — the tester's BP1 fixture shape, verbatim", async () => {
  const r = await runAutoVerify({
    inferred: { command: "python -m pytest tests/ -q" },
    runCheck: async () => ({ passed: false, output: "Interrupted: 1 error during collection" }),
    probeBaseline: async () => ({ passed: false, output: "1 failed, 600 passed, 178 skipped" })
  });
  assert.equal(r.collapsed, true, "collection error = 0 executed; the baseline summary parses to 779");
  assert.equal(r.testsRanBaseline, 779);
  assert.equal(r.testsRanAfter, 0);
  assert.ok(!/did not break it/.test(autoVerifyNote(r)), "the excuse line is gone for a different failure");
});
