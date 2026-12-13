// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createCheckpointStore,
  captureBaseline,
  hasBaseline,
  listCheckpointed,
  baselineContent,
  revertToBaseline,
  revertAllToBaseline,
  snapshotCurrent,
  restoreContentMap,
  changedCheckpointFiles
} from "../scripts/lib/checkpoint.mjs";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ckpt-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("captureBaseline: records once and is idempotent (keeps the run-start snapshot)", () => {
  const store = createCheckpointStore();
  captureBaseline(store, "a.js", "v0");
  captureBaseline(store, "a.js", "v1"); // a later edit must NOT overwrite the run-start baseline
  assert.equal(hasBaseline(store, "a.js"), true);
  assert.equal(baselineContent(store, "a.js"), "v0");
  assert.equal(hasBaseline(store, "b.js"), false);
  assert.equal(baselineContent(store, "b.js"), undefined);
});

test("captureBaseline: a non-string prior (new file) is stored as null", () => {
  const store = createCheckpointStore();
  captureBaseline(store, "new.js", null);
  assert.equal(hasBaseline(store, "new.js"), true);
  assert.equal(baselineContent(store, "new.js"), null);
});

test("listCheckpointed: returns the edited paths sorted", () => {
  const store = createCheckpointStore();
  captureBaseline(store, "z.js", "z");
  captureBaseline(store, "a.js", "a");
  assert.deepEqual(listCheckpointed(store), ["a.js", "z.js"]);
});

test("revertToBaseline: restores the run-start content of a modified file", () => {
  withTempDir((dir) => {
    const abs = path.join(dir, "f.js");
    fs.writeFileSync(abs, "original\n", "utf8");
    const store = createCheckpointStore();
    captureBaseline(store, "f.js", "original\n");
    fs.writeFileSync(abs, "mutated\n", "utf8"); // the agent's edit
    const res = revertToBaseline(store, "f.js", abs);
    assert.equal(res.error, undefined);
    assert.match(res.action, /run-start/);
    assert.equal(fs.readFileSync(abs, "utf8"), "original\n");
  });
});

test("revertToBaseline: removes a file the agent created this run (null baseline)", () => {
  withTempDir((dir) => {
    const abs = path.join(dir, "made.js");
    const store = createCheckpointStore();
    captureBaseline(store, "made.js", null); // didn't exist at run start
    fs.writeFileSync(abs, "created\n", "utf8"); // the agent created it
    const res = revertToBaseline(store, "made.js", abs);
    assert.equal(res.error, undefined);
    assert.match(res.action, /removed/);
    assert.equal(fs.existsSync(abs), false);
  });
});

test("revertToBaseline: errors when there is no checkpoint for the path", () => {
  withTempDir((dir) => {
    const store = createCheckpointStore();
    const res = revertToBaseline(store, "ghost.js", path.join(dir, "ghost.js"));
    assert.match(res.error, /No checkpoint/);
  });
});

test("auto-revert helpers: snapshotCurrent -> revertAllToBaseline -> restoreContentMap round-trips", () => {
  withTempDir((dir) => {
    // mod.js existed at run start and was edited; new.js was created this run.
    fs.writeFileSync(path.join(dir, "mod.js"), "EDITED\n", "utf8");
    fs.writeFileSync(path.join(dir, "new.js"), "CREATED\n", "utf8");
    const store = createCheckpointStore();
    captureBaseline(store, "mod.js", "ORIGINAL\n");
    captureBaseline(store, "new.js", null);
    assert.deepEqual(changedCheckpointFiles(store,dir),['mod.js','new.js'],'actual pre-edit content proves changed files independently of Git');
    assert.deepEqual(changedCheckpointFiles(store,dir,{ignore:name=>name==='new.js'}),['mod.js'],'engine byproducts can be excluded');

    // 1. capture the current (edited) content so a trial revert can be undone
    const edited = snapshotCurrent(store, dir);
    assert.equal(edited.get("mod.js"), "EDITED\n");
    assert.equal(edited.get("new.js"), "CREATED\n");

    // 2. revert everything to the run-start baseline
    revertAllToBaseline(store, dir);
    assert.equal(fs.readFileSync(path.join(dir, "mod.js"), "utf8"), "ORIGINAL\n", "edited file back to original");
    assert.equal(fs.existsSync(path.join(dir, "new.js")), false, "created file removed");
    assert.deepEqual(changedCheckpointFiles(store,dir),[],'genuinely reverted and removed creations are still no change');

    // 3. restore the captured edits (undo the trial revert)
    restoreContentMap(edited, dir);
    assert.equal(fs.readFileSync(path.join(dir, "mod.js"), "utf8"), "EDITED\n", "edited content restored");
    assert.equal(fs.readFileSync(path.join(dir, "new.js"), "utf8"), "CREATED\n", "created file re-created");
    assert.deepEqual(changedCheckpointFiles(store,dir),['mod.js','new.js']);
    fs.writeFileSync(path.join(dir,'mod.js'),'x'.repeat(2*1024*1024+1));
    assert.deepEqual(changedCheckpointFiles(store,dir),['new.js'],'unbounded reads do not supply claimed content evidence');
    fs.writeFileSync(path.join(dir,'mod.js'),Buffer.from([255,254]));
    assert.deepEqual(changedCheckpointFiles(store,dir),['new.js'],'invalid text is unknown, not positive change evidence');
    fs.unlinkSync(path.join(dir,'mod.js'));
    assert.deepEqual(changedCheckpointFiles(store,dir),['mod.js','new.js'],'a genuine deletion remains a source change');
    captureBaseline(store,'../outside.js','outside');
    assert.ok(!changedCheckpointFiles(store,dir).includes('../outside.js'),'escaped checkpoint paths provide no evidence');
  });
});
