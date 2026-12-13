// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA v3.6): the tests-required finish-hold was bypassed when a budget-exhausting run's
// finish() landed in an edit-less auto-continuation (per-phase editsApplied reset to 0). The hold's
// predicate is now chain-aware; the indexed-repo read notes lead with codegraph.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { testsFirstHoldNeeded, _internals } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { executeReadFile } = _internals;

const SRC_ONLY = ["server/ecs/systems.mjs", "server-py/ecs/systems.py"];

test("the B1-strict bypass scenario now holds: phase edits carried into the edit-less continuation", () => {
  // Phase 2 (continuation): 0 edits THIS phase, but the chain applied source edits with no test.
  assert.equal(
    testsFirstHoldNeeded({
      write: true,
      wantsTests: true,
      nudged: false,
      editsApplied: 0,
      chainEditsApplied: 7,
      touchedFiles: [],
      chainTouchedFiles: SRC_ONLY
    }),
    true,
    "finish must be held — the WHOLE task changed source without a test"
  );
});

test("single-phase behavior unchanged: same-phase edits still hold; a written test releases", () => {
  assert.equal(
    testsFirstHoldNeeded({ write: true, wantsTests: true, editsApplied: 2, touchedFiles: SRC_ONLY }),
    true
  );
  // Per-backend rule (ER2(b)): the union check is satisfied per changed backend — here the single
  // backend's source got its test in the continuation, so the hold releases.
  assert.equal(
    testsFirstHoldNeeded({
      write: true,
      wantsTests: true,
      editsApplied: 0,
      chainEditsApplied: 7,
      touchedFiles: ["server/ecs/systems.spatial.test.mjs"],
      chainTouchedFiles: ["server/ecs/systems.mjs"]
    }),
    false,
    "a test written in the continuation satisfies the union check"
  );
  // …while a NODE test alone does NOT release a chain that also changed the PYTHON backend.
  assert.equal(
    testsFirstHoldNeeded({
      write: true,
      wantsTests: true,
      editsApplied: 0,
      chainEditsApplied: 7,
      touchedFiles: ["server/ecs/systems.spatial.test.mjs"],
      chainTouchedFiles: SRC_ONLY
    }),
    true,
    "per-backend: the Python source is still untested"
  );
});

test("guards: no edits anywhere / nudged / read-only / no tests wanted -> no hold", () => {
  assert.equal(testsFirstHoldNeeded({ write: true, wantsTests: true, editsApplied: 0, chainEditsApplied: 0, chainTouchedFiles: SRC_ONLY }), false);
  assert.equal(testsFirstHoldNeeded({ write: true, wantsTests: true, nudged: true, editsApplied: 0, chainEditsApplied: 7, chainTouchedFiles: SRC_ONLY }), false);
  assert.equal(testsFirstHoldNeeded({ write: false, wantsTests: true, chainEditsApplied: 7, chainTouchedFiles: SRC_ONLY }), false);
  assert.equal(testsFirstHoldNeeded({ write: true, wantsTests: false, chainEditsApplied: 7, chainTouchedFiles: SRC_ONLY }), false);
});

test("indexed repo: the outline note LEADS with code_recall/code_search (QA v3.6 steering)", () => {
  return withTempWorkspace((cwd) => {
    const big = "function one() {\n  return 1;\n}\n".repeat(600); // > READ_OUTLINE_TRIGGER_BYTES
    fs.writeFileSync(path.join(cwd, "monolith.mjs"), big, "utf8");
    // "Indexed" now means indexed AND wired: the note may only name tools this run actually holds. (v3.129.0 —
    // a field run was told "FIRST use code_recall" on a run where code_recall was not in its tool list, went
    // looking for it, and fell back to search_text.)
    const wired = { workspaceRoot: cwd, write: true, hasCodeIndex: true, touchedFiles: new Set(),
      codegraphUsable: true, codegraphOffered: { search: true, recall: true } };
    const indexed = executeReadFile({ path: "monolith.mjs" }, wired);
    assert.equal(indexed.outline_only, true);
    assert.match(indexed.note, /This repo IS indexed — FIRST use code_recall/);
    const plain = executeReadFile({ path: "monolith.mjs" }, { workspaceRoot: cwd, write: true, hasCodeIndex: false, touchedFiles: new Set() });
    assert.equal(plain.outline_only, true);
    assert.doesNotMatch(plain.note, /IS indexed/);
    assert.match(plain.note, /start_line\/end_line/);
  });
});

// The distinction that case above now depends on: an index on disk is not a tool in the model's list.
test("indexed but NOT wired: the note never names a tool the run does not have", () => {
  return withTempWorkspace((cwd) => {
    const big = "function one() {\n  return 1;\n}\n".repeat(600);
    fs.writeFileSync(path.join(cwd, "monolith.mjs"), big, "utf8");
    const base = { workspaceRoot: cwd, write: true, hasCodeIndex: true, touchedFiles: new Set() };

    // No CLI on PATH, no MCP — the field shape. Naming the tools here is what cost a turn and taught nothing.
    const unwired = executeReadFile({ path: "monolith.mjs" }, { ...base, codegraphUsable: false, codegraphOffered: { search: true, recall: false } });
    assert.equal(unwired.outline_only, true);
    assert.doesNotMatch(unwired.note, /code_recall|code_search/, "do not send the model after tools it was not given");
    assert.match(unwired.note, /start_line\/end_line/, "…tell it what it CAN do instead");

    // MCP absent but the CLI works: code_search only, and code_recall must not be named.
    const searchOnly = executeReadFile({ path: "monolith.mjs" }, { ...base, codegraphUsable: true, codegraphOffered: { search: true, recall: false } });
    assert.match(searchOnly.note, /FIRST use code_search <symbol>/);
    assert.doesNotMatch(searchOnly.note, /code_recall/);
  });
});

// FEEDBACK (QA v3.6 retest): the SECOND seam behind the tangled B1@60 miss — wantsTests was derived
// from the LAST user message, and a continuation's last user message is the "continue and finish"
// prompt, which never mentions tests. runAgent now derives it canonical-task-first.
test("second seam: the continuation prompt never reads as a tests request; canonical text does", async () => {
  const { PARTIAL_RETRY_CONTINUE_PROMPT } = await import("../scripts/lib/agent.mjs");
  const { taskMentionsTests } = await import("../scripts/lib/test-hint.mjs");
  assert.equal(taskMentionsTests(PARTIAL_RETRY_CONTINUE_PROMPT), false, "the seam: last-user derivation goes blind in a continuation");
  assert.equal(taskMentionsTests("harden parse(); add a unit test for the TypeError path"), true);
  assert.equal(taskMentionsTests("реализуй spatial-урон и добавь тесты в оба бэкенда"), true, "RU canonical works too");
});
