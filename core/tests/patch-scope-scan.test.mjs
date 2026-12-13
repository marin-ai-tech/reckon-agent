// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectWidePatch, resolvePatchScopeMax } from "../scripts/lib/patch-scope-scan.mjs";

test("detectWidePatch: flags a bugfix touching more than the threshold of source files", () => {
  const files = ["src/a.py", "src/b.py", "src/c.py", "src/d.py", "src/e.py", "src/f.py"];
  const rows = detectWidePatch({ methodId: "bugfix", files, threshold: 5 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sourceFiles, 6);
  assert.equal(rows[0].threshold, 5);
});

test("detectWidePatch: a minimal bugfix (<= threshold source files) is not flagged", () => {
  assert.deepEqual(detectWidePatch({ methodId: "bugfix", files: ["src/a.py", "src/b.py"], threshold: 5 }), []);
  // exactly at the threshold does not fire (strictly greater)
  const five = ["a.js", "b.js", "c.js", "d.js", "e.js"];
  assert.deepEqual(detectWidePatch({ methodId: "bugfix", files: five, threshold: 5 }), []);
});

test("detectWidePatch: test files and scratch repros do NOT count toward the blast radius", () => {
  const files = [
    "src/fix.py",
    "tests/test_a.py",
    "tests/test_b.py",
    "spec/c.spec.js",
    "repro_bug.py",
    "reproduce.mjs"
  ];
  // only src/fix.py is a real source file -> well under threshold
  assert.deepEqual(detectWidePatch({ methodId: "bugfix", files, threshold: 5 }), []);
});

test("detectWidePatch: only fires for bugfix/reproduce methodology", () => {
  const wide = ["a.py", "b.py", "c.py", "d.py", "e.py", "f.py", "g.py"];
  assert.deepEqual(detectWidePatch({ methodId: "tdd", files: wide, threshold: 5 }), [], "feature build spans files legitimately");
  assert.deepEqual(detectWidePatch({ methodId: "", files: wide, threshold: 5 }), []);
  assert.equal(detectWidePatch({ methodId: "reproduce", files: wide, threshold: 5 }).length, 1);
});

test("detectWidePatch: non-source files (config/data/docs) are ignored", () => {
  const files = ["a.json", "b.yaml", "c.md", "d.txt", "e.toml", "f.csv", "g.lock"];
  assert.deepEqual(detectWidePatch({ methodId: "bugfix", files, threshold: 5 }), []);
});

test("detectWidePatch: threshold 0 disables the scanner", () => {
  const wide = ["a.py", "b.py", "c.py", "d.py", "e.py", "f.py"];
  assert.deepEqual(detectWidePatch({ methodId: "bugfix", files: wide, threshold: 0 }), []);
});

test("resolvePatchScopeMax: defaults to 5, respects override, floors at 0", () => {
  assert.equal(resolvePatchScopeMax({}), 5);
  assert.equal(resolvePatchScopeMax({ RECKON_PATCH_SCOPE_MAX: "8" }), 8);
  assert.equal(resolvePatchScopeMax({ RECKON_PATCH_SCOPE_MAX: "0" }), 0);
  assert.equal(resolvePatchScopeMax({ RECKON_PATCH_SCOPE_MAX: "junk" }), 5);
});
