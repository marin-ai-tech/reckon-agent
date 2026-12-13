// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolveBoolFlag } from "../scripts/lib/env.mjs";
import { CODE_FILE_RE, IGNORE_DIRS } from "../scripts/lib/scan-filters.mjs";

// resolveBoolFlag now backs ~16 RECKON_* opt-in flags — lock the accepted spellings so a dedup can't silently
// change what counts as ON.
test("resolveBoolFlag: 1/true/on (case-insensitive, trimmed) are ON; everything else OFF", () => {
  for (const v of ["1", "true", "on", "TRUE", "On", " on ", "\ttrue\n"]) {
    assert.equal(resolveBoolFlag({ F: v }, "F"), true, `"${v}" should be ON`);
  }
  for (const v of ["0", "false", "off", "no", "yes", "2", "", "  ", "enabled", undefined]) {
    assert.equal(resolveBoolFlag({ F: v }, "F"), false, `"${v}" should be OFF`);
  }
  // missing env object / missing key are safe
  assert.equal(resolveBoolFlag(undefined, "F"), false);
  assert.equal(resolveBoolFlag({}, "F"), false);
});

test("scan-filters: CODE_FILE_RE matches JS/TS/py, not others; IGNORE_DIRS covers the usual suspects", () => {
  for (const f of ["a.js", "a.mjs", "a.cjs", "a.jsx", "a.ts", "a.tsx", "a.mts", "a.cts", "a.py"]) {
    assert.ok(CODE_FILE_RE.test(f), `${f} is code`);
  }
  for (const f of ["a.md", "a.txt", "a.json", "a.java", "a.rs", "a.go", "noext"]) {
    assert.ok(!CODE_FILE_RE.test(f), `${f} is not in the core code set`);
  }
  // shared instance is stateless (no `g` flag) — repeated tests must be consistent
  assert.equal(CODE_FILE_RE.test("x.py"), CODE_FILE_RE.test("x.py"));
  for (const d of ["node_modules", ".git", "dist", "build", "coverage", "__pycache__", ".venv", ".next"]) {
    assert.ok(IGNORE_DIRS.has(d), `${d} ignored`);
  }
  assert.ok(!IGNORE_DIRS.has("src"), "src is NOT ignored");
});
