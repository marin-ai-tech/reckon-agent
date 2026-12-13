// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectUndoCoverageGaps } from "../scripts/lib/undo-coverage-scan.mjs";

// FEEDBACK CO1: new state reset in an init path but left out of snapshot/undo is silently lost on undo
// (the v0.71 soft directive failed its live behavioral test, so this is the structural net).

const BEFORE = `function resetGame(){ score=0; }\nfunction snapshotState(){ return { score }; }\nfunction undoMove(s){ score = s.score; }`;

test("detectUndoCoverageGaps: flags new init-reset state absent from snapshot and undo (CO1)", () => {
  const after =
    `let flipZones = [];\nlet flipCooldown = 0;\n` +
    `function resetGame(){ score=0; flipZones=[]; flipCooldown=0; }\n` +
    `function snapshotState(){ return { score }; }\n` +
    `function undoMove(s){ score = s.score; }`;
  assert.deepEqual(detectUndoCoverageGaps(BEFORE, after), [{ var: "flipCooldown" }, { var: "flipZones" }]);
});

test("detectUndoCoverageGaps: state covered by snapshot and undo is not flagged", () => {
  const after =
    `let flipZones = [];\n` +
    `function resetGame(){ flipZones=[]; }\n` +
    `function snapshotState(){ return { flipZones: [...flipZones] }; }\n` +
    `function undoMove(s){ flipZones = s.flipZones.slice(); }`;
  assert.deepEqual(detectUndoCoverageGaps("function snapshotState(){} function undoMove(){}", after), []);
});

test("detectUndoCoverageGaps: a project without snapshot/undo is skipped", () => {
  const after = `let flipZones = [];\nfunction resetGame(){ flipZones=[]; }`;
  assert.deepEqual(detectUndoCoverageGaps("", after), []);
});

test("detectUndoCoverageGaps: pre-existing state (not new this run) is not flagged", () => {
  const after =
    `let flipZones = [];\nfunction resetGame(){ flipZones=[]; }\nfunction snapshotState(){ return {}; }\nfunction undoMove(){}`;
  assert.deepEqual(detectUndoCoverageGaps(after, after), []);
});
