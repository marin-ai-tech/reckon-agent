// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectSelfCancel } from "../scripts/lib/self-cancel-scan.mjs";

// FEEDBACK DE4: a "set-then-undo" dead effect — fire ignition wrote `nf = 1` then immediately, in the same
// straight-line scope, undid it (`nf = Math.max(0, nf - 1)` -> 0) before use, so the hazard was dead and
// passed every gate. Flag a positive-const set unconditionally reduced to <= 0 before any read.

test("detectSelfCancel: flags the dead-fire set-then-undo signature (DE4)", () => {
  const before = "function tick(){ let nf = 0; return nf; }";
  const after = "function tick(){ let nf = 0; nf = 1; nf = Math.max(0, nf - 1); return nf; }";
  assert.deepEqual(detectSelfCancel(before, after), [{ var: "nf" }]);
  // also the plain subtraction and decrement forms when they fully cancel.
  assert.deepEqual(detectSelfCancel("", "function t(){ let x = 0; x = 1; x = x - 1; }"), [{ var: "x" }]);
  assert.deepEqual(detectSelfCancel("", "function t(){ let x = 0; x = 1; x--; }"), [{ var: "x" }]);
});

test("detectSelfCancel: a CONDITIONAL reduce is not flagged (the value can persist)", () => {
  assert.deepEqual(detectSelfCancel("", "function t(){ let x = 0; x = 5; if (hit) x = Math.max(0, x - 1); return x; }"), []);
});

test("detectSelfCancel: a normal countdown (set elsewhere, decremented per tick) is not flagged", () => {
  assert.deepEqual(detectSelfCancel("", "function tick(){ ticks = Math.max(0, ticks - 1); render(ticks); }"), []);
  assert.deepEqual(detectSelfCancel("", "function start(){ timer = 60; } function tick(){ timer = Math.max(0, timer - 1); }"), []);
});

test("detectSelfCancel: a value read BEFORE the reduce is not flagged (it's used)", () => {
  assert.deepEqual(detectSelfCancel("", "function t(){ let x = 0; x = 3; use(x); x = Math.max(0, x - 3); }"), []);
});

test("detectSelfCancel: a reduce that does NOT fully cancel is not flagged", () => {
  assert.deepEqual(detectSelfCancel("", "function t(){ let x = 0; x = 5; x -= 1; return x; }"), []);
});

test("detectSelfCancel: a pre-existing self-cancel (not added this run) is not flagged", () => {
  const t = "function tick(){ let nf = 0; nf = 1; nf = Math.max(0, nf - 1); }";
  assert.deepEqual(detectSelfCancel(t, t), []);
});
