// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  detectAddedUnusedVars,
  detectAddedUnusedFunctions,
  detectAddedDeadCode,
  declaredVars,
  declaredFunctions,
  isWriteOnly,
  isUncalled
} from "../scripts/lib/dead-code-scan.mjs";

// FEEDBACK BI3: catch a variable the run NEWLY declares and only ever writes (declaration +
// assignments) but never reads — dead code that node --check and the self-report miss (class C18,
// e.g. `savedTickMs` declared and reset but never read because restore went through recalcTickMs).

test("declaredVars / isWriteOnly: basic extraction", () => {
  // Captures the first declared name per statement (comma-lists with initializers yield the first).
  assert.deepEqual([...declaredVars("let a=1;\nconst c=3;\nvar d;")].sort(), ["a", "c", "d"]);
  assert.equal(isWriteOnly("let x=0; x=1;", "x"), true);
  assert.equal(isWriteOnly("let x=0; use(x);", "x"), false);
});

test("detectAddedUnusedVars: flags a newly-declared write-only variable (BI3 / C18)", () => {
  const before = `function resetGame(){ score=0; }`;
  const after =
    `let savedTickMs = 0;\nfunction resetGame(){ score=0; savedTickMs = recalc(); }\nfunction tick(){ recalcTickMs(); }`;
  assert.deepEqual(detectAddedUnusedVars(before, after), [{ name: "savedTickMs", kind: "variable" }]);
});

test("detectAddedUnusedVars: a var read only inside a template literal ${...} is NOT write-only (FEEDBACK DH #3)", () => {
  const before = "function send(res){}";
  const after = "function send(res, state){ const payload = JSON.stringify(state); res.write(`data: ${payload}\\n\\n`); }";
  assert.deepEqual(detectAddedUnusedVars(before, after), [], "payload is used via the interpolation");
});

test("detectAddedUnusedFunctions: flags a newly-declared, never-called function (FEEDBACK BL2)", () => {
  const before = `function tick(){ spawnInline(); }`;
  const after = before + `\nfunction spawnMagnetPickup(){ /* never called */ }`;
  assert.deepEqual(detectAddedUnusedFunctions(before, after), [{ name: "spawnMagnetPickup", kind: "function" }]);
  // A called function is not flagged.
  const used = `function tick(){ spawnMagnetPickup(); }\nfunction spawnMagnetPickup(){}`;
  assert.deepEqual(detectAddedUnusedFunctions(before, used), []);
  assert.equal(declaredFunctions(`const f = () => {}; function g(){}`).size, 2);
  assert.equal(isUncalled(`function g(){}`, "g"), true);
  assert.equal(isUncalled(`function g(){}\ng();`, "g"), false);
});

test("detectAddedDeadCode: combines write-only vars and uncalled functions", () => {
  const before = `function tick(){}`;
  const after = `let deadVar=0; deadVar=1;\nfunction tick(){}\nfunction deadFn(){}`;
  assert.deepEqual(detectAddedDeadCode(before, after), [
    { name: "deadFn", kind: "function" },
    { name: "deadVar", kind: "variable" }
  ]);
});

test("detectAddedUnusedVars: a read variable is not flagged", () => {
  const before = `function r(){}`;
  const after = `let warpTicks = 0;\nfunction tick(){ if (warpTicks > 0) warpTicks--; }`;
  assert.deepEqual(detectAddedUnusedVars(before, after), []);
});

test("detectAddedUnusedVars: a compound assignment counts as a read", () => {
  const after = `let acc = 0;\nacc += delta;`;
  assert.deepEqual(detectAddedUnusedVars(``, after), []);
});

test("detectAddedUnusedVars: a pre-existing dead var (not added this run) is not flagged", () => {
  const t = `let legacy = 0;\nlegacy = 1;`;
  assert.deepEqual(detectAddedUnusedVars(t, t), []);
});

test("detectAddedUnusedVars: an exported variable is not flagged", () => {
  assert.deepEqual(detectAddedUnusedVars(``, `export let cfg = 0;\ncfg = 1;`), []);
});
