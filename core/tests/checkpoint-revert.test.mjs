// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { withTempWorkspace } from "./helpers.mjs";
import { createCheckpointStore, captureBaseline, snapshotCurrent, revertAllToBaseline, restoreContentMap, listCheckpointed } from "../scripts/lib/checkpoint.mjs";
import { trialAutoRevert, shouldAttemptAutoRevert } from "../scripts/lib/gate.mjs";

// FEEDBACK (audit #4 — orchestration wiring untested, slice 2): checkpoint + auto-revert was covered only with
// fake injected effects. This composes the REAL checkpoint store + REAL disk revert + a REAL subprocess gate, so
// the whole "edit breaks a gate that passed before → roll the change back to baseline on disk" path is exercised
// end-to-end (the regression-safety guarantee behind RECKON_AUTO_REVERT).

// A real gate: a fresh node process that requires the file and checks its export. Baseline exports 1 (passes);
// a broken edit exports something else (fails). Fresh process each run → no require cache across runs.
function makeGate(absFile) {
  const script = `process.exit(require(${JSON.stringify(absFile)}) === 1 ? 0 : 1);`;
  return async () => {
    try {
      execFileSync(process.execPath, ["-e", script], { stdio: "ignore" });
      return { passed: true };
    } catch {
      return { passed: false };
    }
  };
}

function wireEffects(store, cwd, absFile) {
  return {
    captureEdited: () => snapshotCurrent(store, cwd),
    revertAll: () => revertAllToBaseline(store, cwd),
    restoreEdited: (edited) => restoreContentMap(edited, cwd),
    runGate: makeGate(absFile)
  };
}

test("auto-revert integration: a change that breaks a previously-green gate is rolled back to baseline on disk", async () => {
  await withTempWorkspace(async (cwd) => {
    const rel = "mod.js";
    const abs = path.join(cwd, rel);
    const baseline = "module.exports = 1;\n"; // gate-green
    fs.writeFileSync(abs, baseline, "utf8");

    const store = createCheckpointStore();
    captureBaseline(store, rel, baseline); // the run-start snapshot, before the agent edits

    // The agent edits the file into a regression (gate would now fail).
    fs.writeFileSync(abs, "module.exports = 2;\n", "utf8");
    assert.equal((await makeGate(abs)()).passed, false, "the edited file fails the gate");

    // Preconditions the companion checks before attempting the trial revert.
    assert.equal(shouldAttemptAutoRevert({ enabled: true, hasGate: true, finalPassed: false, revertableCount: listCheckpointed(store).length }), true);

    const outcome = await trialAutoRevert(wireEffects(store, cwd, abs));
    assert.equal(outcome.reverted, true, "the regression was reverted (baseline is green → the change broke it)");
    assert.equal(outcome.baselinePassed, true);
    assert.equal(fs.readFileSync(abs, "utf8"), baseline, "the file on disk is back to its baseline content");
  });
});

test("auto-revert integration: a pre-existing gate failure is NOT blamed on the change — edits are restored", async () => {
  await withTempWorkspace(async (cwd) => {
    const rel = "mod.js";
    const abs = path.join(cwd, rel);
    const baseline = "module.exports = 99;\n"; // baseline ALREADY fails the gate (expects 1)
    fs.writeFileSync(abs, baseline, "utf8");

    const store = createCheckpointStore();
    captureBaseline(store, rel, baseline);

    // The agent's edit — still not gate-green, but it's not the cause of the (pre-existing) failure.
    const edited = "module.exports = 2;\n";
    fs.writeFileSync(abs, edited, "utf8");

    const outcome = await trialAutoRevert(wireEffects(store, cwd, abs));
    assert.equal(outcome.reverted, false, "baseline was ALSO red → not a regression we introduced → keep the edit");
    assert.equal(outcome.baselinePassed, false);
    assert.equal(fs.readFileSync(abs, "utf8"), edited, "the agent's edit is restored on disk (not reverted)");
  });
});

test("shouldAttemptAutoRevert: only when enabled + a gate exists + the final gate FAILED + there are edits to revert", () => {
  const base = { enabled: true, hasGate: true, finalPassed: false, revertableCount: 1 };
  assert.equal(shouldAttemptAutoRevert(base), true);
  assert.equal(shouldAttemptAutoRevert({ ...base, enabled: false }), false, "off unless RECKON_AUTO_REVERT");
  assert.equal(shouldAttemptAutoRevert({ ...base, hasGate: false }), false, "needs a gate to judge a regression");
  assert.equal(shouldAttemptAutoRevert({ ...base, finalPassed: true }), false, "a passing gate never reverts");
  assert.equal(shouldAttemptAutoRevert({ ...base, revertableCount: 0 }), false, "nothing to revert");
});
