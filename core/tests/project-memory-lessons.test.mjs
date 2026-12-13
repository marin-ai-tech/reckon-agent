// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  deriveLessonsFromRun,
  recordLessons,
  selectRelevantLessons,
  renderLessonsPreamble,
  loadProjectMemory,
  recordRunMemory,
} from "../scripts/lib/project-memory.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// COGNITIVE-ARCH Part 2: associative memory — capture recurring pitfalls (lessons) from the honest-gate
// findings and surface the task-relevant / recurrence-weighted ones on a future run.

test("deriveLessonsFromRun: maps each finding to a tagged, actionable lesson; nothing when clean", () => {
  assert.deepEqual(deriveLessonsFromRun({}), []);
  const lessons = deriveLessonsFromRun({
    missingTests: { changed: 2 },
    testParity: { backend: "python" },
    unresolvedImports: [{ name: "Mutagen", file: "ecs/sim.mjs" }],
    crossFileDupes: [{ name: "round-trip" }],
    gate: { loops: 3 },
  });
  assert.equal(lessons.length, 5);
  const imports = lessons.find((l) => /Imports:/.test(l.text));
  assert.match(imports.text, /Mutagen/);
  assert.ok(imports.tags.includes("mutagen") && imports.tags.includes("import"));
  const parity = lessons.find((l) => /parity/i.test(l.text));
  assert.ok(parity.tags.includes("python") && parity.tags.includes("node"));
});

test("recordLessons: dedupes by text, bumps recurrence, preserves entries/episodes", () => {
  return withTempWorkspace((cwd) => {
    // seed entries/episodes via recordRunMemory so we can prove lessons don't clobber them
    recordRunMemory(cwd, { touchedFiles: ["game.js"], task: "add a thing" });
    const before = loadProjectMemory(cwd);
    assert.ok(before.entries.length > 0, "entries seeded");

    const parity = deriveLessonsFromRun({ testParity: { backend: "py" } });
    recordLessons(cwd, parity);
    recordLessons(cwd, parity); // same lesson again -> recurrence
    const mem = loadProjectMemory(cwd);
    assert.equal(mem.lessons.length, 1, "deduped by text");
    assert.equal(mem.lessons[0].hits, 2, "recurrence counted");
    assert.ok(mem.entries.length > 0, "entries preserved across lesson writes");

    // a later entries/episodes write must preserve the lessons
    recordRunMemory(cwd, { touchedFiles: ["other.js"], task: "another" });
    assert.equal(loadProjectMemory(cwd).lessons.length, 1, "lessons survive an entries write");
  });
});

test("selectRelevantLessons: task overlap surfaces a lesson; recurrence>=2 surfaces broadly", () => {
  const memory = {
    lessons: [
      { text: "Dual-backend parity: mirror tests in Python and Node.", tags: ["parity", "python", "node", "test"], hits: 1 },
      { text: "Imports: import the Mutagen symbol where used.", tags: ["import", "mutagen", "symbol"], hits: 1 },
      { text: "Verification: confirm round-trip reads what serialize writes.", tags: ["gate", "roundtrip", "serialize"], hits: 3 },
    ],
  };
  // a task about imports surfaces the import lesson (token overlap)
  const forImports = selectRelevantLessons(memory, "add the Mutagen prototype and import it", 4);
  assert.ok(forImports.some((l) => /Imports:/.test(l.text)), "import lesson surfaces on overlap");
  // an unrelated task still surfaces the high-recurrence invariant (hits>=2), not the one-off no-overlap ones
  const unrelated = selectRelevantLessons(memory, "tweak the menu color", 4);
  assert.ok(unrelated.some((l) => /Verification:/.test(l.text)), "recurring invariant surfaces broadly");
  assert.ok(!unrelated.some((l) => /parity/i.test(l.text)), "a one-off no-overlap lesson stays hidden");
  assert.deepEqual(selectRelevantLessons({ lessons: [] }, "x"), []);
});

test("renderLessonsPreamble: header + recurrence marker; empty when none", () => {
  assert.equal(renderLessonsPreamble([]), "");
  const text = renderLessonsPreamble([
    { text: "Tests-first: write a test for the new path.", tags: ["test"], hits: 1 },
    { text: "Dual-backend parity: mirror tests.", tags: ["parity"], hits: 4 },
  ]);
  assert.match(text, /LESSONS FROM PAST RUNS/);
  assert.match(text, /Tests-first/);
  assert.match(text, /\[seen 4×\]/, "shows recurrence when >1");
  assert.doesNotMatch(text, /Tests-first.*\[seen/, "no marker for a single occurrence");
});
