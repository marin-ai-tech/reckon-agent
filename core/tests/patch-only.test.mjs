// SPDX-License-Identifier: AGPL-3.0-or-later
// Patch-never-regenerate (--patch-only / RECKON_PATCH_ONLY), hyperresearch-inspired: on a patch-only
// run an EXISTING file may only be changed surgically; write_file is reserved for creating new files.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { _internals } from "../scripts/lib/agent.mjs";
import { PATCH_ONLY_DIRECTIVE } from "../scripts/lib/methodology.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { executeWriteFile, executeEditFile } = _internals;

function ctx(workspaceRoot, extra = {}) {
  return { workspaceRoot, write: true, touchedFiles: new Set(), ...extra };
}

test("patch-only: write_file refuses to overwrite an existing file and points at the surgical tools", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "mod.js"), "export const x = 1;\n", "utf8");
    const res = executeWriteFile({ path: "mod.js", content: "export const x = 2;\n" }, ctx(cwd, { patchOnly: true }));
    assert.match(res.error, /Patch-only run/);
    assert.match(res.error, /edit_file/);
    assert.equal(fs.readFileSync(path.join(cwd, "mod.js"), "utf8"), "export const x = 1;\n", "file untouched");
  });
});

test("patch-only: write_file still CREATES a new file (a follow-up may add a test/helper)", () => {
  return withTempWorkspace((cwd) => {
    const res = executeWriteFile({ path: "new-helper.js", content: "export const y = 1;\n" }, ctx(cwd, { patchOnly: true }));
    assert.equal(res.error, undefined);
    assert.equal(fs.readFileSync(path.join(cwd, "new-helper.js"), "utf8"), "export const y = 1;\n");
  });
});

test("patch-only: edit_file on an existing file is unaffected", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "mod.js"), "let x = 0;\n", "utf8");
    const res = executeEditFile({ path: "mod.js", old_string: "let x = 0;", new_string: "let x = 1;" }, ctx(cwd, { patchOnly: true }));
    assert.equal(res.error, undefined);
    assert.equal(fs.readFileSync(path.join(cwd, "mod.js"), "utf8"), "let x = 1;\n");
  });
});

test("patch-only: read-only refusal still wins over the patch-only refusal", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "mod.js"), "x\n", "utf8");
    const res = executeWriteFile({ path: "mod.js", content: "y\n" }, ctx(cwd, { write: false, patchOnly: true }));
    assert.match(res.error, /read-only/i);
  });
});

test("patch-only directive: names the allowed tools and the write_file restriction", () => {
  assert.match(PATCH_ONLY_DIRECTIVE, /PATCH-ONLY RUN/);
  assert.match(PATCH_ONLY_DIRECTIVE, /edit_file \/ edit_range/);
  assert.match(PATCH_ONLY_DIRECTIVE, /CREATING new files/);
});
