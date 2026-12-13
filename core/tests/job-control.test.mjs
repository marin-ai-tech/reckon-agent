// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildSingleJobSnapshot,
  buildStatusSnapshot,
  enrichJob,
  getRuntimeStatus,
  resolveResultJob,
  sortJobsNewestFirst
} from "../scripts/lib/job-control.mjs";
import { upsertJob } from "../scripts/lib/state.mjs";
import { setEnv, withTempPluginData, withTempWorkspace } from "./helpers.mjs";

// Hermeticity: the suite may run INSIDE a Claude Code session with the Reckon plugin installed, whose
// SessionStart hook exports RECKON_COMPANION_SESSION_ID — and the no-reference result path filters jobs
// by that session id, hiding these fixtures' session-less jobs. Tests control the var explicitly.
delete process.env.RECKON_COMPANION_SESSION_ID;

test("sortJobsNewestFirst: orders by updatedAt desc", () => {
  const jobs = [
    { id: "a", updatedAt: "2024-01-01T00:00:00.000Z" },
    { id: "b", updatedAt: "2025-01-01T00:00:00.000Z" },
    { id: "c", updatedAt: null }
  ];
  const sorted = sortJobsNewestFirst(jobs);
  assert.equal(sorted[0].id, "b");
  assert.equal(sorted[1].id, "a");
});

test("getRuntimeStatus: respects API key presence", () => {
  const restore = setEnv("RECKON_API_KEY", "sk-test");
  try {
    const status = getRuntimeStatus(process.env);
    assert.equal(status.mode, "direct");
    assert.equal(status.label, "direct API");
  } finally {
    restore();
  }
  const off = setEnv("RECKON_API_KEY", undefined);
  try {
    const status = getRuntimeStatus(process.env);
    assert.equal(status.mode, "unconfigured");
  } finally {
    off();
  }
});

test("enrichJob: completed task has duration and 'done' phase", () => {
  const enriched = enrichJob({
    id: "task-1",
    status: "completed",
    jobClass: "task",
    startedAt: "2025-01-01T00:00:00.000Z",
    completedAt: "2025-01-01T00:00:30.000Z"
  });
  assert.equal(enriched.phase, "done");
  assert.equal(enriched.duration, "30s");
  assert.equal(enriched.kindLabel, "rescue");
});

test("enrichJob: queued job inherits queued phase", () => {
  const enriched = enrichJob({ id: "x", status: "queued" });
  assert.equal(enriched.phase, "queued");
});

test("buildStatusSnapshot: returns sections from state", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      upsertJob(cwd, {
        id: "task-1",
        status: "completed",
        kind: "task",
        jobClass: "task",
        title: "Task",
        summary: "ok"
      });
      upsertJob(cwd, {
        id: "review-1",
        status: "running",
        kind: "review",
        jobClass: "review",
        title: "Review",
        summary: "diff"
      });
      const snapshot = buildStatusSnapshot(cwd);
      assert.equal(snapshot.running.length, 1);
      assert.equal(snapshot.running[0].id, "review-1");
      assert.equal(snapshot.latestFinished?.id, "task-1");
    });
  });
});

test("buildSingleJobSnapshot: matches by id and prefix", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      upsertJob(cwd, { id: "task-abc", status: "completed", jobClass: "task" });
      upsertJob(cwd, { id: "task-xyz", status: "completed", jobClass: "task" });
      const exact = buildSingleJobSnapshot(cwd, "task-abc");
      assert.equal(exact.job.id, "task-abc");

      const prefix = buildSingleJobSnapshot(cwd, "task-a");
      assert.equal(prefix.job.id, "task-abc");

      assert.throws(() => buildSingleJobSnapshot(cwd, "task-"), /ambiguous/);
      assert.throws(() => buildSingleJobSnapshot(cwd, "task-nothing"), /No job/);
    });
  });
});

test("resolveResultJob: refuses to return running jobs", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      upsertJob(cwd, { id: "task-1", status: "running", jobClass: "task" });
      assert.throws(() => resolveResultJob(cwd, "task-1"), /still running/);
    });
  });
});

test("resolveResultJob: returns most recent finished when no reference", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      upsertJob(cwd, { id: "task-1", status: "completed", jobClass: "task" });
      upsertJob(cwd, { id: "task-2", status: "completed", jobClass: "task" });
      const { job } = resolveResultJob(cwd, "");
      assert.equal(job.id, "task-2");
    });
  });
});
