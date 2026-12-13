// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { stripMarkdownEmphasis } from "../scripts/lib/md-text.mjs";
import { taskScopesToOneBackend, briefLimitsWriteTargets, testCountClaimMismatch } from "../scripts/lib/test-hint.mjs";
import { resolveAutoMethodology, briefParts, taskDemandsLiveAcceptance } from "../scripts/lib/methodology.mjs";
import { extractForbiddenPaths } from "../scripts/lib/protected-paths.mjs";
import { classifyByKeywords } from "../scripts/lib/config-advisor.mjs";
import { summaryUnderstatesEdits } from "../scripts/lib/render.mjs";

// FEEDBACK (benchmark T01 — markdown emphasis silently disarms brief matchers): the literal field case
// is pinned in test-hint-markdown.test.mjs (the tester's dispatched fix). This file pins the CATEGORY:
// every multi-token keyword matcher over brief/summary prose must read an emphasised word like the
// plain spelling — and the sites that are immune BY CONSTRUCTION are pinned too, so the boundary of
// the class is documented, not guessed.

test("stripMarkdownEmphasis: strips emphasis, preserves structure and code idioms", () => {
  // The three emphasis forms.
  assert.equal(stripMarkdownEmphasis("Create a **new** test file"), "Create a new test file");
  assert.equal(stripMarkdownEmphasis("Create a *new* test file"), "Create a new test file");
  assert.equal(stripMarkdownEmphasis("edit `add.js` only"), "edit add.js only");
  // Bold+italic nesting.
  assert.equal(stripMarkdownEmphasis("***both***"), "both");
  // Underscores are NEVER touched — snake_case / dunder files must not merge.
  assert.equal(stripMarkdownEmphasis("cover __init__.py and snake_case_helper"), "cover __init__.py and snake_case_helper");
  // A bullet list survives — the * are LIST MARKERS; a cross-line italic match would weld two bullets.
  assert.equal(stripMarkdownEmphasis("* item one\n* item two"), "* item one\n* item two");
  // Arithmetic and glob spellings survive (opener/closer next to whitespace is not emphasis).
  assert.equal(stripMarkdownEmphasis("compute 2 * 3 * 4"), "compute 2 * 3 * 4");
  assert.equal(stripMarkdownEmphasis("only *.js and *.py"), "only *.js and *.py");
  // Bold enumerators unwrap to countable line-start markers.
  assert.equal(stripMarkdownEmphasis("**1.** add\n**2.** remove"), "1. add\n2. remove");
});

test("taskScopesToOneBackend: emphasis does not hide a single-backend scope", () => {
  assert.equal(taskScopesToOneBackend("change only **python**, do not touch node"), "python");
  assert.equal(taskScopesToOneBackend("только **python**, вторую сторону не трогай"), "python");
  assert.equal(taskScopesToOneBackend("**js only** — leave server-py alone"), "node");
  // Unemphasised behavior unchanged.
  assert.equal(taskScopesToOneBackend("change only python"), "python");
  assert.equal(taskScopesToOneBackend("update both backends"), null);
});

test("extractForbiddenPaths: an emphasised prohibition still protects; backtick extraction still keys on the RAW line", () => {
  // "do **not** edit" — the negation..verb sequence must survive emphasis on the middle word.
  assert.deepEqual(extractForbiddenPaths("You may do **not** edit `tests/_probe.py` — it judges the run"),
    ["tests/_probe.py"]);
  assert.deepEqual(extractForbiddenPaths("Do **not** touch `client/oracle.test.mjs`"),
    ["client/oracle.test.mjs"]);
  // v3.173.0 (field, project A): a bare path under a prohibition IS captured now — the field's «не менять
  // publish.ts, paths.ts …» and «ЗАПРЕЩЕНО tests/, …» named nothing in backticks and protected nothing. Only within
  // the prohibition's clause; an allowance still needs a backtick, and a bare path in plain prose is still nothing.
  assert.deepEqual(extractForbiddenPaths("do not edit tests/_probe.py"), ["tests/_probe.py"]);
  assert.deepEqual(extractForbiddenPaths("see tests/_probe.py for the shape"), []);
  // And the plain spelling still works exactly as before.
  assert.deepEqual(extractForbiddenPaths("do not edit `tests/_probe.py`"), ["tests/_probe.py"]);
});

test("classifyByKeywords: emphasis does not change the task kind", () => {
  assert.equal(classifyByKeywords("add **real** tests for the parser").kind, "tests");
  assert.equal(classifyByKeywords("add real tests for the parser").kind, "tests");
  // A different kind stays put with emphasis elsewhere.
  assert.equal(classifyByKeywords("**optimize** the hot path, profile it first").kind, "optimize");
});

test("resolveAutoMethodology: emphasis-invariance on classification", () => {
  const probes = [
    ["implement the **HNSW** algorithm from the paper", "implement the HNSW algorithm from the paper"],
    ["fix the **failing** test in `parser.py`", "fix the failing test in parser.py"],
    ["write the **design doc** for the module", "write the design doc for the module"],
  ];
  for (const [emphasised, plain] of probes) {
    assert.equal(resolveAutoMethodology(emphasised), resolveAutoMethodology(plain),
      `emphasis must not change the resolved methodology for: ${plain}`);
  }
});

test("taskDemandsLiveAcceptance: emphasised live-acceptance phrasing still arms the directive", () => {
  assert.equal(taskDemandsLiveAcceptance("green **unit** tests are not sufficient here"), true);
  assert.equal(taskDemandsLiveAcceptance("verify it **live** in the running app"),
    taskDemandsLiveAcceptance("verify it live in the running app"));
});

test("briefParts: a bulleted brief is not welded by normalisation; bold enumerators now count", () => {
  // Bullets preserved verbatim.
  assert.deepEqual(briefParts("do the following:\n* add the field\n* update the view"),
    ["add the field", "update the view"]);
  // Bold numbered markers unwrap and count as an enumeration.
  assert.deepEqual(briefParts("**1.** add the field\n**2.** update the view"),
    ["add the field", "update the view"]);
});

test("summaryUnderstatesEdits: a bolded zero-claim still contradicts; a bolded affirmative still protects", () => {
  const meta = { write: true, editsApplied: 2, diskChangedFiles: ["a.js"] };
  assert.equal(summaryUnderstatesEdits("No **edits** were applied in this session.", meta), true,
    "bolded zero-claim must fire like the plain spelling");
  assert.equal(summaryUnderstatesEdits("No edits were applied in this session.", meta), true);
  // The other direction: affirmative edit language in bold keeps the weak pre-existing tier quiet.
  const meta3 = { write: true, editsApplied: 3, diskChangedFiles: ["a.js"] };
  assert.equal(summaryUnderstatesEdits("I **added** the guard; the helper was already present.", meta3), false,
    "bolded affirmative language must still count as acknowledging work");
});

// ——— Immune-by-construction sites, pinned so the class boundary is documented ———

test("briefLimitsWriteTargets: immune — char-class filename extraction reads through emphasis", () => {
  assert.deepEqual(briefLimitsWriteTargets("меняй только **add.js**"), ["add.js"]);
  assert.deepEqual(briefLimitsWriteTargets("touch only `add.js`"), ["add.js"]);
});

test("testCountClaimMismatch: immune — the [^\\d\\n] gap patterns read through emphasis", () => {
  // "**933 of 934** tests pass" with a 934-test gate: 933 is not a legitimate subset sum → flagged.
  const r = testCountClaimMismatch("**933 of 934** tests pass", [934]);
  assert.ok(r && r.claims.includes(933), "the bolded claimed pass-count must still be checked");
  // A truthful bolded claim stays silent.
  assert.equal(testCountClaimMismatch("**934** tests passed", [934]), null);
});
