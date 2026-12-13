// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (chat-polish, IDE-6): the workspace drive's free space in `setup --json`. Field: on 2026-10-20 the machine
// reached 0 bytes free and runs died with ENOSPC, which read like engine crashes. Pinned with a stubbed statfs: the
// strict boundaries, unknown (never zero) on a throw, the binary units, the measured path, and the one-way ready rule.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { diskStatus, formatBytes, workspaceDisk, readyWithDisk, FAIL_BYTES, WARN_BYTES } from "../scripts/lib/disk-status.mjs";
import { withTempWorkspace, runCompanion, childEnv } from "./helpers.mjs";

const stub = (free, bsize = 1) => async () => ({ bavail: free / bsize, bsize, blocks: 0, bfree: 0 });

test("diskStatus: 209715199 / 209715200 / 2147483647 / 2147483648 free bytes are fail / warn / warn / ok", async () => {
  assert.equal(FAIL_BYTES, 209715200);
  assert.equal(WARN_BYTES, 2147483648);
  const cases = [[209715199, "fail", false], [209715200, "warn", true], [2147483647, "warn", true], [2147483648, "ok", true], [0, "fail", false]];
  for (const [free, level, ok] of cases) {
    assert.deepEqual(await diskStatus("X:/ws", { statfs: stub(free) }), { freeBytes: free, ok, level }, `${free} bytes`);
  }
  assert.deepEqual(await diskStatus("X:/ws", { statfs: stub(2147483648, 4096) }), { freeBytes: 2147483648, ok: true, level: "ok" }, "freeBytes is bavail * bsize");
});

test("diskStatus: a throwing statfs is unknown with freeBytes null - never a zero that reads as a full disk", async () => {
  const eperm = async () => {
    throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
  };
  const d = await diskStatus("X:/ws", { statfs: eperm });
  assert.equal(d.level, "unknown");
  assert.equal(d.freeBytes, null);
  assert.equal(d.ok, null);
  assert.equal(d.error, "EPERM");
  assert.equal(readyWithDisk(true, d), true, "unknown leaves ready as the other checks set it");
});

test("formatBytes: binary units, one decimal, MiB below 1 GiB", () => {
  assert.equal(formatBytes(209715199), "200.0 MiB");
  assert.equal(formatBytes(209715200), "200.0 MiB");
  assert.equal(formatBytes(104857600), "100.0 MiB");
  assert.equal(formatBytes(2147483647), "2.0 GiB");
  assert.equal(formatBytes(2147483648), "2.0 GiB");
  assert.equal(formatBytes(1073741823), "1024.0 MiB");
  assert.equal(formatBytes(1073741824), "1.0 GiB");
  assert.equal(formatBytes(null), "");
  assert.equal(formatBytes(-1), "");
});

test("readyWithDisk: the disk can only take ready away; a failed key stays not ready whatever the disk says", () => {
  for (const level of ["ok", "warn", "unknown"]) {
    assert.equal(readyWithDisk(false, { level }), false, `key failed, disk ${level}`);
    assert.equal(readyWithDisk(true, { level }), true, `healthy, disk ${level}`);
  }
  assert.equal(readyWithDisk(true, { level: "fail" }), false);
  assert.equal(readyWithDisk(false, { level: "fail" }), false);
});

const gitOk = () => spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;
const same = (a, b) => path.resolve(fs.realpathSync(a)).toLowerCase() === path.resolve(fs.realpathSync(b)).toLowerCase();

test("workspaceDisk: the measured path is the workspace root (the git top level), not process.cwd() or the sub folder", { skip: !gitOk() }, async () => {
  await withTempWorkspace(async (ws) => {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: ws }).status, 0);
    const sub = path.join(ws, "src", "deep");
    fs.mkdirSync(sub, { recursive: true });
    const seen = [];
    const d = await workspaceDisk(sub, { statfs: async (p) => (seen.push(p), { bavail: 3 * 1024 ** 3, bsize: 1 }) });
    assert.equal(d.level, "ok");
    assert.equal(seen.length, 1);
    assert.ok(same(seen[0], ws), `measured ${seen[0]}, want ${ws}`);
    assert.ok(!same(seen[0], process.cwd()));
  });
});

test("e2e: `setup --json` carries disk { freeBytes, ok, level } from the real statfs; a missing key keeps ready false", { skip: !gitOk() }, async () => {
  await withTempWorkspace(async (ws) => {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: ws }).status, 0);
    const env = childEnv(ws, "http://127.0.0.1:9", { RECKON_API_KEY: "" });
    const r = await runCompanion(["setup", "--json", "--cwd", ws], { cwd: ws, env, timeout: 120_000 });
    assert.equal(r.status, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    assert.ok(report.disk && ["ok", "warn", "fail", "unknown"].includes(report.disk.level), r.stdout);
    if (report.disk.level === "unknown") assert.equal(report.disk.freeBytes, null);
    else {
      assert.equal(typeof report.disk.freeBytes, "number");
      assert.ok(report.disk.freeBytes > 0);
      assert.equal(report.disk.ok, report.disk.level !== "fail");
    }
    assert.equal(report.auth.set, false);
    assert.equal(report.ready, false, "the disk never makes a keyless setup ready");
  });
});
