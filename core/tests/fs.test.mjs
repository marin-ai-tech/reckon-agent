// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { atomicWriteFileSync, sweepStaleTempDirs } from "../scripts/lib/fs.mjs";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "reckon-fs-test-"));
}

// FEEDBACK (audit P2 — write atomicity): user-file writes go through atomicWriteFileSync (same-dir temp + rename) so
// a kill mid-write can't leave a truncated/corrupted file. These pin the observable contract.
test("atomicWriteFileSync: creates a new file with the given content", () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, "new.txt");
    atomicWriteFileSync(f, "hello");
    assert.equal(fs.readFileSync(f, "utf8"), "hello");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("atomicWriteFileSync: overwrites an existing file (replace semantics)", () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, "x.txt");
    fs.writeFileSync(f, "old-and-longer-content");
    atomicWriteFileSync(f, "new");
    assert.equal(fs.readFileSync(f, "utf8"), "new");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("atomicWriteFileSync: leaves no leftover temp file in the directory", () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, "y.txt");
    atomicWriteFileSync(f, "a");
    atomicWriteFileSync(f, "b");
    const entries = fs.readdirSync(dir);
    assert.deepEqual(entries, ["y.txt"], "only the target file remains — no .reckon-tmp-* residue");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("atomicWriteFileSync: preserves an existing file's mode across the replace (POSIX)", { skip: process.platform === "win32" }, () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, "script.sh");
    fs.writeFileSync(f, "#!/bin/sh\n");
    fs.chmodSync(f, 0o755);
    atomicWriteFileSync(f, "#!/bin/sh\necho hi\n");
    assert.equal(fs.statSync(f).mode & 0o777, 0o755, "executable bit preserved");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("atomicWriteFileSync: honours a non-utf8 encoding argument", () => {
  const dir = tmpDir();
  try {
    const f = path.join(dir, "b64.bin");
    atomicWriteFileSync(f, Buffer.from("hi").toString("base64"), "ascii");
    assert.equal(fs.readFileSync(f, "ascii"), "aGk=");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// FEEDBACK (audit P2 — temp leak): a SIGKILL bypasses the metamorphic finally-cleanup; a pre-create sweep removes
// prefixed scratch dirs older than the age threshold (an external force-kill's orphans), never touching fresh ones.
test("sweepStaleTempDirs: removes prefixed dirs older than maxAge, keeps fresh and non-matching", () => {
  const root = tmpDir();
  try {
    const stale = path.join(root, "reckon-mm-STALE");
    const fresh = path.join(root, "reckon-mm-FRESH");
    const other = path.join(root, "someone-elses-dir");
    for (const d of [stale, fresh, other]) fs.mkdirSync(d);
    const now = 10_000_000;
    fs.utimesSync(stale, new Date(0), new Date(now - 5_000_000)); // old
    fs.utimesSync(fresh, new Date(0), new Date(now - 1_000));     // just now
    fs.utimesSync(other, new Date(0), new Date(0));               // old but not our prefix
    const removed = sweepStaleTempDirs(root, ["reckon-mm-"], 60_000, now);
    assert.equal(removed, 1, "only the stale prefixed dir is removed");
    assert.equal(fs.existsSync(stale), false, "stale removed");
    assert.equal(fs.existsSync(fresh), true, "fresh kept (a concurrent run is never touched)");
    assert.equal(fs.existsSync(other), true, "non-prefixed dir untouched");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sweepStaleTempDirs: missing temp root returns 0, never throws", () => {
  assert.equal(sweepStaleTempDirs(path.join(os.tmpdir(), "does-not-exist-xyz"), ["reckon-mm-"], 1000, 9999), 0);
});
