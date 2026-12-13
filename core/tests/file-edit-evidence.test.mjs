// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { captureEditEvidence, completeEditEvidence, EDIT_TEXT_LIMIT } from "../scripts/lib/file-edit-evidence.mjs";
import { withTempWorkspace } from "./helpers.mjs";

test("edit snapshots read actual old/new Unicode bytes, including creation and deletion", async () => withTempWorkspace(async root => {
  fs.writeFileSync(path.join(root, "a.txt"), "До изменения 🙂\n");
  fs.writeFileSync(path.join(root, "delete.txt"), "removed\n");
  const state = captureEditEvidence({ workspaceRoot: root, paths: ["a.txt", "new.txt", "delete.txt"], env: {} });
  fs.writeFileSync(path.join(root, "a.txt"), "После изменения 🐱\n"); fs.writeFileSync(path.join(root, "new.txt"), "created\n"); fs.unlinkSync(path.join(root, "delete.txt"));
  assert.deepEqual(completeEditEvidence(state, "a.txt"), { old_text: "До изменения 🙂\n", new_text: "После изменения 🐱\n" });
  assert.deepEqual(completeEditEvidence(state, "new.txt"), { old_text: null, new_text: "created\n" });
  assert.deepEqual(completeEditEvidence(state, "delete.txt"), { old_text: "removed\n", new_text: null });
}));

test("snapshots mask a secret straddling the displayed boundary and preserve UTF-8 bounds", async () => withTempWorkspace(async root => {
  assert.equal(EDIT_TEXT_LIMIT, 65536, "the event schema and ACP full-diff contract cap each side at 64 KiB");
  const secret = "sk-fixture-long-boundary-192721";
  const value = "a".repeat(EDIT_TEXT_LIMIT - 8) + secret + "🐱".repeat(100);
  fs.writeFileSync(path.join(root, "a.txt"), value);
  const state = captureEditEvidence({ workspaceRoot: root, paths: ["a.txt"], env: { RECKON_API_KEY: secret } });
  fs.writeFileSync(path.join(root, "a.txt"), "🐱".repeat(EDIT_TEXT_LIMIT));
  const result = completeEditEvidence(state, "a.txt");
  assert.equal(result.text_truncated, true); assert.equal(result.text_redacted, true);
  assert.doesNotMatch(result.old_text, /sk-fixture|boundary-192721/);
  for (const side of [result.old_text, result.new_text]) { assert.ok(Buffer.byteLength(side) <= EDIT_TEXT_LIMIT); assert.ok(!side.includes("�")); }
}));

test("binary, unreadable and outside-junction paths never become full text diffs", async () => withTempWorkspace(async root => {
  const workspace = path.join(root, "workspace"), outside = path.join(root, "outside"); fs.mkdirSync(workspace); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(workspace, "binary"), Buffer.from([1, 0, 2])); fs.writeFileSync(path.join(outside, "private.txt"), "outside-data");
  fs.symlinkSync(outside, path.join(workspace, "link"), process.platform === "win32" ? "junction" : "dir");
  const state = captureEditEvidence({ workspaceRoot: workspace, paths: ["binary", "link/private.txt", "../outside/private.txt", "missing.txt"], env: {} });
  assert.deepEqual(completeEditEvidence(state, "binary"), { text_omitted: "binary" });
  assert.deepEqual(completeEditEvidence(state, "link/private.txt"), { text_omitted: "outside-workspace" });
  assert.deepEqual(completeEditEvidence(state, "../outside/private.txt"), { text_omitted: "outside-workspace" });
  fs.mkdirSync(path.join(workspace, "missing.txt"));
  assert.deepEqual(completeEditEvidence(state, "missing.txt"), { text_omitted: "not-regular-file" });
}));

test("one tool's snapshot memory and path count are bounded with explicit omission", async () => withTempWorkspace(async root => {
  const paths = Array.from({ length: 40 }, (_, i) => i + ".txt");
  for (const rel of paths) fs.writeFileSync(path.join(root, rel), "x".repeat(EDIT_TEXT_LIMIT));
  const state = captureEditEvidence({ workspaceRoot: root, paths, env: {} });
  assert.equal(state.before.size, 32); assert.ok(state.remaining >= 0);
  assert.deepEqual(completeEditEvidence(state, paths[0]), { text_omitted: "snapshot-budget" });
  assert.deepEqual(completeEditEvidence(state, paths[39]), { text_omitted: "not-snapshotted" });
}));
