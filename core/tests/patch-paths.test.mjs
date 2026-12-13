// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { parsePatchPaths } from "../scripts/lib/patch-paths.mjs";

test("patch inventory retains unified create/delete paths and strips timestamps without losing spaces", () => {
  assert.deepEqual(parsePatchPaths("--- a/old name.txt\t2026-10-22\n+++ /dev/null\n--- /dev/null\n+++ b/new name.txt\t2026-10-22\n"), ["old name.txt", "new name.txt"]);
});

test("extended rename/copy headers retain both sides and do not strip a literal a/ directory", () => {
  assert.deepEqual(parsePatchPaths("rename from a/original name.txt\nrename to b/new name.txt\ncopy from source.txt\ncopy to copy.txt\n"), ["a/original name.txt", "b/new name.txt", "source.txt", "copy.txt"]);
});

test("mode-only and binary Git headers retain spaced, quoted, escaped and UTF-8 byte paths", () => {
  assert.deepEqual(parsePatchPaths('diff --git a/my file.txt b/my file.txt\nold mode 100644\nnew mode 100755\n'), ["my file.txt"]);
  assert.deepEqual(parsePatchPaths('diff --git "a/\\320\\264.txt" "b/\\320\\264.txt"\nGIT binary patch\n'), ["д.txt"]);
  assert.deepEqual(parsePatchPaths('--- "a/tab\\tname.txt"\n+++ "b/quote\\\"name.txt"\n'), ["tab\tname.txt", 'quote"name.txt']);
});

test("malformed, NUL and invalid UTF-8 path headers are never invented as a real path", () => {
  for (const header of ['"unterminated', '"nul\\000path"', '"invalid\\777"', '"byte\\377"', '"path"garbage']) assert.deepEqual(parsePatchPaths("+++ " + header + "\n"), []);
});
