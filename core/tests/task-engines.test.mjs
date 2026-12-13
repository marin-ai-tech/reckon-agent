// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { mergeSliceResults } from "../scripts/lib/task-engines.mjs";

// mergeSliceResults folds the per-slice runAgent results (Boomerang) into one agentResult-shaped object for the
// downstream gate/reconcile/footer. Pure — extracted from the companion; now unit-tested.
test("mergeSliceResults: unions touched files, sums edit/profiler counts, joins summaries, keeps last messages", () => {
  const merged = mergeSliceResults([
    { touchedFiles: ["a.py"], editsApplied: 2, survivingEdits: 1, editAttempts: 3, profilerRuns: 1, profilerSummaries: ["p1"], usage: { total_tokens: 10 }, finalMessage: "did A", messages: [{ role: "user" }] },
    { touchedFiles: ["a.py", "b.py"], editsApplied: 1, survivingEdits: 1, editAttempts: 1, profilerRuns: 0, profilerSummaries: [], usage: { total_tokens: 5 }, finalMessage: "did B", messages: [{ role: "assistant" }] }
  ]);
  assert.deepEqual([...merged.touchedFiles].sort(), ["a.py", "b.py"], "touched files unioned + deduped");
  assert.deepEqual([...merged.editedFiles].sort(), ["a.py", "b.py"]);
  assert.equal(merged.editsApplied, 3);
  assert.equal(merged.survivingEdits, 2);
  assert.equal(merged.editAttempts, 4);
  assert.equal(merged.profilerRuns, 1, "a profiler in ANY slice counts");
  assert.deepEqual(merged.profilerSummaries, ["p1"]);
  assert.match(merged.finalMessage, /Sub-task 1: did A/);
  assert.match(merged.finalMessage, /Sub-task 2: did B/);
  assert.equal(merged.finished, true);
  assert.deepEqual(merged.messages, [{ role: "assistant" }], "messages come from the LAST slice");
});

test("mergeSliceResults: tolerates missing/absent fields on slices", () => {
  const merged = mergeSliceResults([{}, { editsApplied: 1 }]);
  assert.deepEqual(merged.touchedFiles, []);
  assert.equal(merged.editsApplied, 1);
  assert.equal(merged.survivingEdits, 0);
  assert.equal(merged.finished, true);
});
