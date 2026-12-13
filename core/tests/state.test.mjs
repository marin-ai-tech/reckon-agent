// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  ensureStateDir,
  generateJobId,
  getConfig,
  listJobs,
  loadState,
  readJobFile,
  resolveJobFile,
  resolveStateDir,
  resolveStateFile,
  setConfig,
  upsertJob,
  writeJobFile
} from "../scripts/lib/state.mjs";
import { withTempPluginData, withTempWorkspace } from "./helpers.mjs";

test("resolveStateDir: deterministic per workspace", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const a = resolveStateDir(cwd);
      const b = resolveStateDir(cwd);
      assert.equal(a, b);
    });
  });
});

test("resolveStateDir: different workspaces -> different dirs", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwdA) => {
      withTempWorkspace((cwdB) => {
        assert.notEqual(resolveStateDir(cwdA), resolveStateDir(cwdB));
      });
    });
  });
});

test("ensureStateDir creates directory", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      ensureStateDir(cwd);
      assert.ok(fs.existsSync(resolveStateDir(cwd)));
    });
  });
});

test("loadState: defaults when missing", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const state = loadState(cwd);
      assert.equal(state.version, 1);
      assert.equal(state.config.stopReviewGate, false);
      assert.deepEqual(state.jobs, []);
    });
  });
});

test("generateJobId: unique-ish, respects prefix", () => {
  const a = generateJobId("review");
  const b = generateJobId("review");
  assert.match(a, /^review-/);
  assert.notEqual(a, b);
});

test("upsertJob: insert then update preserves createdAt", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      upsertJob(cwd, { id: "job-1", status: "queued", title: "Init" });
      const beforeUpdate = listJobs(cwd).find((job) => job.id === "job-1");
      upsertJob(cwd, { id: "job-1", status: "completed" });
      const afterUpdate = listJobs(cwd).find((job) => job.id === "job-1");
      assert.equal(afterUpdate.createdAt, beforeUpdate.createdAt);
      assert.equal(afterUpdate.status, "completed");
      assert.equal(afterUpdate.title, "Init", "untouched fields preserved");
      assert.ok(afterUpdate.updatedAt >= beforeUpdate.updatedAt);
    });
  });
});

test("setConfig/getConfig: round-trip", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      assert.equal(getConfig(cwd).stopReviewGate, false);
      setConfig(cwd, "stopReviewGate", true);
      assert.equal(getConfig(cwd).stopReviewGate, true);
    });
  });
});

test("writeJobFile + readJobFile round-trip", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const payload = { id: "job-2", status: "completed", rendered: "ok" };
      const file = writeJobFile(cwd, payload.id, payload);
      const loaded = readJobFile(file);
      assert.deepEqual(loaded, payload);
      assert.equal(file, resolveJobFile(cwd, "job-2"));
    });
  });
});

test("loadState: state file path under stateRoot", async () => {
  await withTempPluginData(async (pluginData) => {
    await withTempWorkspace((cwd) => {
      const stateFile = resolveStateFile(cwd);
      assert.ok(stateFile.startsWith(pluginData), "state lives under CLAUDE_PLUGIN_DATA");
      assert.ok(stateFile.endsWith("state.json"));
    });
  });
});
