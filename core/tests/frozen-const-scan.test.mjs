// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectFrozenConsts } from "../scripts/lib/frozen-const-scan.mjs";

// FEEDBACK CO2: a top-level `const X = …G…` froze a mutable global's load-time value (board dims set
// later on level load) → the feature it sizes is dead. Invisible to node --check and the other scanners.

test("detectFrozenConsts: flags a new top-level const computed from a reassigned mutable global (CO2)", () => {
  const before = `let ROWS = 15, COLS = 15;\nfunction loadLevel(l){ ROWS = l.rows; COLS = l.cols; }`;
  const after = before + `\nconst FLIP_ZONES_COUNT = Math.floor(ROWS * COLS * 0.004);`;
  assert.deepEqual(detectFrozenConsts(before, after), [{ name: "FLIP_ZONES_COUNT", global: "ROWS" }]);
});

test("detectFrozenConsts: a const from an immutable const, or an unmodified let, is not flagged", () => {
  assert.deepEqual(detectFrozenConsts("", `const ROWS = 15, COLS = 15;\nconst CELL = ROWS * COLS;`), []);
  assert.deepEqual(detectFrozenConsts("", `let base = 10;\nconst x = base * 2;`), [], "let never reassigned -> safe");
});

test("detectFrozenConsts: a const computed inside a function (not top-level) is not flagged", () => {
  const after = `let ROWS = 15;\nfunction f(){ ROWS = 20; const c = Math.floor(ROWS * 0.1); return c; }`;
  assert.deepEqual(detectFrozenConsts("", after), []);
});

test("detectFrozenConsts: a pre-existing const (not added this run) is not flagged", () => {
  const t = `let ROWS = 15; ROWS = 20; const C = ROWS * 2;`;
  assert.deepEqual(detectFrozenConsts(t, t), []);
});
