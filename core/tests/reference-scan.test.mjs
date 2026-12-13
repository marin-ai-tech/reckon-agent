// SPDX-License-Identifier: AGPL-3.0-or-later
// reckon-office field campaign §4.2 / §4.4 / §4.5 / §5.25 (v3.33.0): FOUR false "WIRED INTO NOTHING" reports in one
// project (`SearchIndex`, `OrphanEntry`, `App`, `ResearchWorker`) because the reference lookup was `git grep` —
// tracked files only — and an untracked working tree answers exactly like a symbol nobody references. An
// UNDECIDABLE lookup must never render as a positive finding.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { workspaceGrepFiles, referencingFiles } from "../scripts/lib/reference-scan.mjs";
import { detectOrphanedModules, isOrphaned } from "../scripts/lib/orphan-scan.mjs";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-refscan-"));
  fs.mkdirSync(path.join(root, "vm_capture"), { recursive: true });
  // The literal field shape: a class WIRED from a sibling module, in a tree git cannot see.
  fs.writeFileSync(path.join(root, "vm_capture", "kb_search.py"), "class SearchIndex:\n    def build(self):\n        pass\n");
  fs.writeFileSync(path.join(root, "vm_capture", "ui_thread.py"), "from kb_search import SearchIndex\n\ndef _show():\n    idx = SearchIndex('/kb')\n");
  fs.writeFileSync(path.join(root, "vm_capture", "lonely.py"), "class LonelyManager:\n    pass\n");
  return root;
}

test("workspaceGrepFiles: the working tree is searched as it IS — tracked or not", () => {
  const root = fixture();
  try {
    assert.deepEqual(workspaceGrepFiles(root, "SearchIndex").sort(), ["vm_capture/kb_search.py", "vm_capture/ui_thread.py"]);
    assert.deepEqual(workspaceGrepFiles(root, "LonelyManager"), ["vm_capture/lonely.py"], "only its own file — genuinely unwired");
    assert.deepEqual(workspaceGrepFiles(root, "NoSuchSymbol"), []);
    assert.equal(workspaceGrepFiles(path.join(root, "does-not-exist"), "SearchIndex"), null, "an unreadable root is UNDECIDABLE, not empty");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("referencingFiles: an EMPTY git answer is confirmed against the filesystem before anyone is called orphaned", () => {
  const root = fixture();
  try {
    // git ran in an untracked tree and found nothing — the exact four-false-positive shape.
    assert.deepEqual(
      referencingFiles(root, "SearchIndex", { gitLookup: () => [] }).sort(),
      ["vm_capture/kb_search.py", "vm_capture/ui_thread.py"]
    );
    // git could not run at all (no repo / no binary).
    assert.deepEqual(
      referencingFiles(root, "SearchIndex", { gitLookup: () => null }).sort(),
      ["vm_capture/kb_search.py", "vm_capture/ui_thread.py"]
    );
    // A non-empty git answer is trustworthy and is used as-is (no second walk).
    assert.deepEqual(referencingFiles(root, "SearchIndex", { gitLookup: () => ["src/wired.py"] }), ["src/wired.py"]);
    // Neither could look → null → the caller must stay silent.
    assert.equal(referencingFiles(root, "SearchIndex", { gitLookup: () => null, fsLookup: () => null }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("orphan scan: the field's false positive cannot happen, and a real orphan still reports", () => {
  const root = fixture();
  try {
    const lookup = (symbol) => referencingFiles(root, symbol, { gitLookup: () => [] });
    const isTestFile = (f) => /test/i.test(f);
    assert.deepEqual(
      detectOrphanedModules(
        [{ file: "vm_capture/kb_search.py", content: "class SearchIndex:\n    pass\n", referencingFiles: lookup("SearchIndex") }],
        { isTestFile }
      ),
      [],
      "SearchIndex is imported by ui_thread.py — it was never orphaned"
    );
    assert.deepEqual(
      detectOrphanedModules(
        [{ file: "vm_capture/lonely.py", content: "class LonelyManager:\n    pass\n", referencingFiles: lookup("LonelyManager") }],
        { isTestFile }
      ),
      [{ file: "vm_capture/lonely.py", symbol: "LonelyManager" }],
      "a genuinely unwired module is still named"
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("isOrphaned: an undecidable lookup is not evidence of anything", () => {
  assert.equal(isOrphaned(null, "a.py"), false, "null = could not search = no finding");
  assert.equal(isOrphaned(undefined, "a.py"), false);
  assert.equal(isOrphaned([], "a.py"), true, "an empty ARRAY is a real answer: nothing references it");
  assert.equal(isOrphaned(["a.py"], "a.py"), true, "its own file does not count as wiring");
});
