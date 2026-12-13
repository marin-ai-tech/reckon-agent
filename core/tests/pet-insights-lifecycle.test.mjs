// SPDX-License-Identifier: AGPL-3.0-or-later
// Independent PET-1 review found two adapter boundaries the initial harness missed: a jobs-directory junction
// changed the trusted root, and hidden tips/settings changes could consume an unseen finding or deliver stale UI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { collectJobs, collectJobEvents, createReader } from "../scripts/lib/insights.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
function cleanup(dir) {
  const relative = path.relative(os.tmpdir(), dir);
  assert.ok(!path.isAbsolute(relative) && !relative.startsWith("..") && path.basename(dir).startsWith("reckon-insights-review-"));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

test("pet insights: job records and event streams cannot follow the jobs directory outside project state", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-insights-review-"));
  const state = path.join(dir, "state"), other = path.join(dir, "other-project-jobs");
  fs.mkdirSync(state); fs.mkdirSync(other);
  fs.writeFileSync(path.join(state, "state.json"), JSON.stringify({ jobs: [{ id: "j", status: "completed", completedAt: "2026-10-21T10:00:00Z" }] }));
  fs.writeFileSync(path.join(other, "j.json"), JSON.stringify({ result: { stopReason: "OTHER_PROJECT_MARKER" } }));
  fs.writeFileSync(path.join(other, "j.events.ndjson"), JSON.stringify({ v: 1, seq: 1, at: "2026-10-21T10:00:00Z", job: "j", type: "run.finished", status: "completed", exit_status: 0, stop_reason: "OTHER_PROJECT_MARKER", verdict: { done: false, reasons: [] }, coverage: { events: 1, log_events: 0 }, summary: "", report: "" }) + "\n");
  const alias = path.join(state, "jobs");
  try {
    fs.symlinkSync(other, alias, process.platform === "win32" ? "junction" : "dir");
    const jobs = collectJobs(state, createReader());
    const events = collectJobEvents(state, createReader(), ["j"], [{ id: "j", status: "completed", completedAt: "2026-10-21T10:00:00Z" }]);
    assert.equal(jobs.jobs.length, 0, "outside project job record must not be read");
    assert.equal(events.jobs.length, 0, "outside project event stream must not be read");
    assert.notEqual(events.source.status, "available");
  } finally {
    if (fs.existsSync(alias)) fs.rmSync(alias, { force: true });
    cleanup(dir);
  }
});
