// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  detectResetOmissions,
  detectUnresetTimers,
  detectResetIssues,
  findFunctionBody,
  extractResetVars
} from "../scripts/lib/reset-scan.mjs";

// FEEDBACK BE2: the AZ2 "reset in every init path" directive was defeated by a confabulated claim — the
// agent reset `hintTicks` in resetGame but not startLevel while reporting it did both. Detect such
// omissions programmatically from the code (HEAD vs current) instead of trusting the claim.

test("findFunctionBody / extractResetVars: pull a function body and its reset assignments", () => {
  const text = `function resetGame(){ score=0; combo=0; flag=false; arr=[]; name="x"; level=1; }`;
  const body = findFunctionBody(text, "resetGame");
  assert.match(body, /score=0/);
  const vars = extractResetVars(body);
  // Clear-state literals (0, false, []) count; name="x" and level=1 are not reset literals.
  assert.deepEqual([...vars].sort(), ["arr", "combo", "flag", "score"]);
});

test("detectResetOmissions: flags a newly-reset var added to one init path but not the other (BE2)", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const after = `function resetGame(){ score=0; hintTicks=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const omissions = detectResetOmissions(before, after);
  assert.equal(omissions.length, 1);
  assert.deepEqual(omissions[0], { var: "hintTicks", resetIn: "resetGame", missingFrom: "startLevel" });
});

test("detectResetOmissions: reset added to BOTH init paths is not flagged", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const after = `function resetGame(){ score=0; hintTicks=0; }\nfunction startLevel(){ levelOrbs=0; hintTicks=0; }`;
  assert.deepEqual(detectResetOmissions(before, after), []);
});

test("detectResetOmissions: a pre-existing asymmetry (not added this run) is not flagged", () => {
  const text = `function resetGame(){ score=0; legacyVar=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  assert.deepEqual(detectResetOmissions(text, text), []);
});

test("detectResetOmissions: when one init function delegates to the other, no omission", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const after = `function resetGame(){ score=0; hintTicks=0; startLevel(); }\nfunction startLevel(){ levelOrbs=0; }`;
  assert.deepEqual(detectResetOmissions(before, after), []);
});

test("detectResetOmissions: symmetric — a var reset only in startLevel is flagged too", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const after = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; trailIdx=0; }`;
  assert.deepEqual(detectResetOmissions(before, after), [
    { var: "trailIdx", resetIn: "startLevel", missingFrom: "resetGame" }
  ]);
});

test("detectResetOmissions: a per-run boolean mode flag is not a per-level omission (FEEDBACK CI2)", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ orbs=0; }`;
  // endlessMode is reset in resetGame but NOT startLevel — correct (resetting it per level would turn
  // the mode off). It is a boolean mode flag set by input, not a leaking per-level counter.
  const endless =
    `function resetGame(){ score=0; endlessMode=false; }\nfunction startLevel(){ orbs=0; }\n` +
    `function onKey(e){ if (e.key === "E") { endlessMode = true; } }`;
  assert.deepEqual(detectResetOmissions(before, endless), [], "boolean mode flag -> not flagged");
  // But a numeric per-level counter reset only in one path is still flagged.
  const hint =
    `function resetGame(){ score=0; hintTicks=0; }\nfunction startLevel(){ orbs=0; }\n` +
    `function tick(){ if (hintTicks>0) hintTicks--; }`;
  assert.equal(detectResetOmissions(before, hint).length, 1, "numeric counter omission still flagged");
});

test("detectResetOmissions: a `// per-run` opt-out marker suppresses a numeric per-run accumulator (FEEDBACK CK4)", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ orbs=0; }`;
  // A numeric per-run accumulator (boon) reset only in resetGame, marked // per-run -> suppressed.
  const marked =
    `function resetGame(){ score=0; boonShiftBonus=0; }\nfunction startLevel(){ orbs=0; }\n` +
    `let boonShiftBonus = 0; // per-run accumulator\nfunction collect(){ boonShiftBonus += 2; }`;
  assert.deepEqual(detectResetOmissions(before, marked), [], "marked per-run var -> not flagged");
  // Without the marker it is still flagged (no false negative on unmarked numeric state).
  const unmarked = marked.replace(" // per-run accumulator", "");
  assert.equal(detectResetOmissions(before, unmarked).length, 1, "unmarked numeric accumulator still flagged");
});

test("detectResetOmissions: no relevant init functions -> nothing (e.g. non-game code)", () => {
  const text = `function add(a,b){ return a+b; }`;
  assert.deepEqual(detectResetOmissions(text, text), []);
});

test("detectUnresetTimers: flags a new per-tick timer reset in NEITHER init path (FEEDBACK BL2)", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const after =
    `let magnetTicks = 0;\nfunction resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }\n` +
    `function tick(){ if (magnetTicks > 0) magnetTicks--; }`;
  assert.deepEqual(detectUnresetTimers(before, after), [{ var: "magnetTicks", missingFrom: "any init path" }]);
});

test("detectUnresetTimers: a timer reset in at least one init path is NOT a never-reset (asymmetry owns it)", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const after =
    `let magnetTicks = 0;\nfunction resetGame(){ score=0; magnetTicks=0; }\nfunction startLevel(){ levelOrbs=0; }\n` +
    `function tick(){ if (magnetTicks > 0) magnetTicks--; }`;
  assert.deepEqual(detectUnresetTimers(before, after), []);
  // detectResetIssues still surfaces it as an asymmetry instead.
  const issues = detectResetIssues(before, after);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].resetIn, "resetGame");
});

test("detectUnresetTimers: a name in a comment / a block-local counter is not a module timer (FEEDBACK BV3)", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  // `cleared` appears in a comment ("---- … cleared ----" → looks like `cleared--`) AND is a
  // block-local counter in a handler — neither makes it module game state.
  const after =
    before +
    `\nfunction collectBomb(){\n  // ---- Lifetime levels cleared ----\n  let cleared = 0;\n  for (const h of hazards) { cleared++; }\n  return cleared;\n}`;
  assert.deepEqual(detectUnresetTimers(before, after), [], "no false positive from a comment or a block-local counter");
});

test("extractResetVars / detectUnresetTimers: a reset to a NAMED constant counts as a reset (FEEDBACK CH6)", () => {
  // `shiftCharges = SHIFT_CHARGES` is a legitimate reset to a named cap — only matching bare literals
  // missed it, producing a false "reset in no init path".
  assert.deepEqual([...extractResetVars("shiftCharges = SHIFT_CHARGES; lives = MAX_LIVES; score = 0;")].sort(), [
    "lives",
    "score",
    "shiftCharges"
  ]);
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ orbs=0; }`;
  const after =
    `function resetGame(){ score=0; shiftCharges=SHIFT_CHARGES; }\nfunction startLevel(){ orbs=0; shiftCharges=SHIFT_CHARGES; }\n` +
    `function tick(){ if (shiftCharges>0) shiftCharges--; }`;
  assert.deepEqual(detectUnresetTimers(before, after), [], "reset to a named const in both init paths -> no omission");
});

test("detectUnresetTimers: a non-decremented new var (preference/pointer) is not flagged", () => {
  const before = `function resetGame(){ score=0; }\nfunction startLevel(){ levelOrbs=0; }`;
  const after = `let showMiniMap = false;\n` + before;
  assert.deepEqual(detectUnresetTimers(before, after), []);
});
