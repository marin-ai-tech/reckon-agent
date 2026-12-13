// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { taskMentionsTests, scopeCreepHint, missingTestsHint } from "../scripts/lib/test-hint.mjs";

// FEEDBACK (markdown emphasis): markdown emphasis markers (**bold**, *italic*, `code`)
// silently break the taskMentionsTests match. Normalisation strips them before matching.

test("taskMentionsTests: markdown emphasis does not hide a test request", () => {
  // The five probes from the task spec — all must return true.
  assert.equal(taskMentionsTests("Create a **new** test file in client/"), true,
    "**bold** emphasis must not hide the ask");
  assert.equal(taskMentionsTests("Create a *new* test file in client/"), true,
    "*italic* emphasis must not hide the ask");
  assert.equal(taskMentionsTests("Add **real** tests for the two functions"), true,
    "**real** must not hide the ask");
  assert.equal(taskMentionsTests("Cover it with tests in a **new** file"), true,
    "**new** in a different branch must still pass");
  assert.equal(taskMentionsTests("Cover it with tests in a *new* file"), true,
    "*new* in a different branch must still pass");

  // Backtick code span emphasis.
  assert.equal(taskMentionsTests("Create a `new` test file in client/"), true,
    "`code` span must not hide the ask");
});

test("taskMentionsTests: normalisation does not mangle identifiers or change meaning", () => {
  // An underscore in an identifier must survive — snake_case should NOT become snakecase.
  // (We don't strip underscores, only * and `.)
  const snake = "Cover the snake_case_helper with tests";
  assert.equal(taskMentionsTests(snake), true,
    "underscore in identifier must not be stripped");

  // The string "add coverage" must still return false — it always has.
  assert.equal(taskMentionsTests("add coverage"), false,
    "'add coverage' without 'test' must stay false");

  // An asterisk inside a code span must not change meaning.
  // "a `*` prototype" — stripping the backtick-delimited * would leave "a * prototype"
  // which has an unmatched emphasis marker; the regex normalisation should handle this.
  assert.equal(taskMentionsTests("add a `*` prototype"), false,
    "asterisk inside a code span is not an emphasis marker");

  // Mixed: bold + code + normal text asking for tests.
  assert.equal(taskMentionsTests("Write **unit** tests for the `render` function"), true,
    "mixed bold + code must still detect the test ask");
});

test("scopeCreepHint: an emphasised test request is not flagged as scope creep", () => {
  // Consequence 1: a brief written with emphasis must produce a
  // truthy taskMentionsTests, so scopeCreepHint returns null rather than flagging it.
  const brief = "Create a **new** test file in `client/`";
  assert.equal(scopeCreepHint(brief, ["client/render.test.js"]), null,
    "emphasised test request + created test file -> not scope creep");

  // Without the normalisation fix, taskMentionsTests would return false for this brief,
  // and scopeCreepHint would flag the test file as unrequested scope creep.
  // Verify the normalisation actually made taskMentionsTests return true:
  assert.equal(taskMentionsTests(brief), true,
    "the normalised brief must be detected as a test request");
});

test("missingTestsHint: an emphasised test request with no tests written DOES fire", () => {
  // Consequence 2: the missing-tests hold keys off taskMentionsTests.
  // Without normalisation, an emphasised test ask reads as no ask, so a run that
  // writes no tests exits 0 — the "incomplete feature reported as a pass" case.
  const brief = "Create a **new** test file in `client/`";

  // No test files changed — must flag the gap.
  assert.deepEqual(missingTestsHint(brief, ["client/render.js"]), { changed: 1 },
    "emphasised test ask + no test file changed -> must flag the gap");

  // A test file among changes satisfies the ask.
  assert.equal(missingTestsHint(brief, ["client/render.test.js"]), null,
    "emphasised test ask + test file changed -> satisfied");

  // Even zero changes must flag (the early-stall case).
  assert.deepEqual(missingTestsHint(brief, []), { changed: 0 },
    "emphasised test ask + zero changes (stall) -> must still flag");
});
