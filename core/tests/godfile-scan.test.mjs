// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectGodFileGrowth, resolveGodFileThreshold, resolveGodFileMinGrowth } from "../scripts/lib/godfile-scan.mjs";

// FEEDBACK ET: flag a run that GREW an already-large code file (god-file). Advisory; applies to any file.
const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

test("detectGodFileGrowth: flags a run that grew a file past the threshold", () => {
  const before = lines(1490);
  const after = lines(1520);
  assert.deepEqual(detectGodFileGrowth(before, after, 1500), [{ lines: 1520, added: 30 }]);
});

// FEEDBACK D4: an already-huge file (the architectural home of a class) growing a LITTLE each feature is by
// design — only a substantial dump (or crossing the threshold) is flagged.
test("detectGodFileGrowth: D4 — a small append to an already-huge file is NOT flagged", () => {
  assert.deepEqual(detectGodFileGrowth(lines(3000), lines(3050), 1500), [], "+50 to an established home is noise, not a dump");
  // but a SUBSTANTIAL dump (>= minGrowth) still fires
  assert.deepEqual(detectGodFileGrowth(lines(3000), lines(3300), 1500), [{ lines: 3300, added: 300 }]);
  // crossing the threshold this run always fires, even by a little (it just became "large")
  assert.deepEqual(detectGodFileGrowth(lines(1490), lines(1510), 1500), [{ lines: 1510, added: 20 }]);
  // minGrowth=0 restores the flag-any-growth behavior
  assert.deepEqual(detectGodFileGrowth(lines(3000), lines(3050), 1500, 0), [{ lines: 3050, added: 50 }]);
});

test("detectGodFileGrowth: a small file is not flagged", () => {
  assert.deepEqual(detectGodFileGrowth(lines(100), lines(140), 1500), []);
});

test("detectGodFileGrowth: SHRINKING a big file (a split) is never flagged", () => {
  assert.deepEqual(detectGodFileGrowth(lines(3000), lines(800), 1500), []);
});

test("detectGodFileGrowth: a big file edited without net growth is not flagged", () => {
  // same line count (in-place edit) -> after is not > before
  assert.deepEqual(detectGodFileGrowth(lines(2000), lines(2000), 1500), []);
});

test("detectGodFileGrowth: a new/untracked file (before == null) is not flagged", () => {
  assert.deepEqual(detectGodFileGrowth(null, lines(3000), 1500), []);
});

test("resolveGodFileThreshold: default 1500, env-overridable, 0 disables, floored", () => {
  assert.equal(resolveGodFileThreshold({}), 1500);
  assert.equal(resolveGodFileThreshold({ RECKON_GODFILE_LINES: "" }), 1500);
  assert.equal(resolveGodFileThreshold({ RECKON_GODFILE_LINES: "2000" }), 2000);
  assert.equal(resolveGodFileThreshold({ RECKON_GODFILE_LINES: "0" }), 0, "disabled");
  assert.equal(resolveGodFileThreshold({ RECKON_GODFILE_LINES: "50" }), 400, "floored");
  assert.equal(resolveGodFileThreshold({ RECKON_GODFILE_LINES: "junk" }), 1500);
});

test("resolveGodFileMinGrowth: default 200, env-overridable, 0 flags any growth (D4)", () => {
  assert.equal(resolveGodFileMinGrowth({}), 200);
  assert.equal(resolveGodFileMinGrowth({ RECKON_GODFILE_MIN_GROWTH: "500" }), 500);
  assert.equal(resolveGodFileMinGrowth({ RECKON_GODFILE_MIN_GROWTH: "0" }), 0, "flag any growth");
  assert.equal(resolveGodFileMinGrowth({ RECKON_GODFILE_MIN_GROWTH: "junk" }), 200);
  assert.equal(resolveGodFileMinGrowth({ RECKON_GODFILE_MIN_GROWTH: "-5" }), 200);
});
