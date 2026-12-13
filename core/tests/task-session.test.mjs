// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  canonicalTaskReminder,
  buildTaskRunMetadata,
  isResumeBlockingJob,
  findLatestResumableTaskJob,
  DEFAULT_CONTINUE_PROMPT
} from "../scripts/lib/task-session.mjs";

// Extracted from the companion; pure / dependency-injected helpers, now unit-testable in isolation.

test("buildTaskRunMetadata: stop-gate marker → review; resume → Resume title; else → shortened summary", () => {
  const stop = buildTaskRunMetadata({ prompt: "Run a stop-gate review of the previous Claude turn." });
  assert.equal(stop.title, "Reckon Stop Gate Review");

  // a resume with the SAME marker text is NOT treated as a stop-gate (resumeLast wins); a non-empty prompt is used
  const resumed = buildTaskRunMetadata({ prompt: "Run a stop-gate review of the previous Claude turn.", resumeLast: true });
  assert.equal(resumed.title, "Reckon Resume");
  assert.equal(resumed.summary, "Run a stop-gate review of the previous Claude turn.", "the given prompt is the summary");

  // an EMPTY resume prompt falls back to the continue prompt, shortened
  const resumedEmpty = buildTaskRunMetadata({ prompt: "", resumeLast: true });
  assert.equal(resumedEmpty.summary, DEFAULT_CONTINUE_PROMPT.slice(0, 93) + "...", "empty resume → continue prompt, shortened");

  const task = buildTaskRunMetadata({ prompt: "  add   a   widget  " });
  assert.equal(task.title, "Reckon Task");
  assert.equal(task.summary, "add a widget", "whitespace collapsed");

  assert.equal(buildTaskRunMetadata({ prompt: "" }).summary, "Task", "empty prompt → default summary");
  const original='Description. '+ 'x'.repeat(4000)+'\nMANDATORY: preserve Russian and never modify files.';
  assert.ok(canonicalTaskReminder(original).endsWith(original),'continuation keeps the binding original tail');

});

test("isResumeBlockingJob: only a queued or running-with-live-pid task blocks (zombie ignored)", () => {
  const alive = () => true;
  const dead = () => false;
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "queued" }, dead), true, "queued always blocks");
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "running", pid: 5 }, alive), true, "running + live pid blocks");
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "running", pid: 5 }, dead), false, "running + dead pid = zombie, no block");
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "done" }, alive), false, "finished never blocks");
  assert.equal(isResumeBlockingJob({ jobClass: "review", status: "queued" }, alive), false, "non-task never blocks");
  assert.equal(isResumeBlockingJob(null, alive), false);
});

test("findLatestResumableTaskJob: first task with a thread that isn't cancelled or genuinely active", () => {
  const alive = () => true;
  const jobs = [
    { jobClass: "task", status: "cancelled", threadId: "t1" },        // cancelled → skip (user cancelled on purpose)
    { jobClass: "task", status: "running", pid: 1, threadId: "t2" },  // genuinely active (live pid) → skip
    { jobClass: "review", status: "done", threadId: "t3" },           // not a task → skip
    { jobClass: "task", status: "failed", threadId: "t4" },           // failed but resumable ✓
    { jobClass: "task", status: "done", threadId: "t5" }
  ];
  assert.equal(findLatestResumableTaskJob(jobs, alive).threadId, "t4");
  // B10 §3.4: a running record with NO live pid is an orphan of a hard-killed run — resumable, its
  // thread holds the partial work (previously it was neither blocking nor resumable: a locked limbo).
  const dead = () => false;
  assert.equal(findLatestResumableTaskJob(jobs, dead).threadId, "t2", "a dead running record is the newest resumable");
  assert.equal(findLatestResumableTaskJob([{ jobClass: "task", status: "done" }]), null, "no threadId → not resumable");
  assert.equal(findLatestResumableTaskJob([]), null);
});
