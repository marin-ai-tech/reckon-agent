// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (field testing in Cursor): a run on a SINGLE-language project logged that cross-backend parity
// testing was on — and, worse than the log line, was handed the integration/parity directive telling it to
// assert parity across two backends that do not exist.
//
// The predicate asked the PROSE:
//
//     /\b(python|\.py|both backends?|parity|mirror)\b/i.test(prompt)
//
// so a bare `python` anywhere in the brief made a project dual-backend. Measured on realistic briefs before the
// fix: FIVE OF SEVEN single-language prompts tripped it. `mirror` and `parity` are ordinary English, and naming
// your language is not a claim about your architecture.
//
// The fix reads the TREE, which is where the answer actually lives — the same discipline as
// `detectHarnessEntryPoints` and the test-collection scan. The brief can SCOPE that fact; it can never create
// it. The verbatim reported cases are pinned first.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { detectDualBackend, briefNamesBothBackends, resolveBackendScope } from "../scripts/lib/backend-scope.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// The exact prompts that tripped the old predicate. Each is single-language work.
const FALSE_POSITIVES = [
  "add a retry to the python client",
  "fix the import in utils.py",
  "mirror the sidebar layout on the right",
  "check bit parity in the checksum",
  "upgrade to Python 3.13"
];

function singleBackend(cwd) {
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "client.py"), "def retry(): pass\n", "utf8");
  fs.writeFileSync(path.join(cwd, "src", "utils.py"), "def helper(): pass\n", "utf8");
}

function dualBackendTree(cwd) {
  for (const [dir, file, body] of [
    ["server", "sim.mjs", "export function tick() {}\n"],
    ["server-py", "sim.py", "def tick(): pass\n"]
  ]) {
    fs.mkdirSync(path.join(cwd, dir), { recursive: true });
    fs.writeFileSync(path.join(cwd, dir, file), body, "utf8");
  }
}

test("the reported bug: a single-language project is never called dual-backend, whatever the brief says", async () => {
  await withTempWorkspace(async (cwd) => {
    singleBackend(cwd);
    for (const prompt of FALSE_POSITIVES) {
      const r = resolveBackendScope({ workspaceRoot: cwd, taskText: prompt });
      assert.equal(r.dual, false, `"${prompt}" must not make a one-backend project dual`);
      assert.equal(r.why, null, "and nothing is printed about a structure the project does not have");
    }
  });
});

test("prose cannot conjure a backend — and when the brief and the tree disagree, the tree wins and says so", async () => {
  await withTempWorkspace(async (cwd) => {
    singleBackend(cwd);
    // The operator explicitly wrote "both backends" on a repo that has one. The directive must NOT appear,
    // and the reason must, or they are left wondering why the run ignored what they asked for.
    const r = resolveBackendScope({ workspaceRoot: cwd, taskText: "add the same feature to both backends" });
    assert.equal(r.dual, false);
    assert.equal(r.source, "tree-overrides-brief");
    assert.match(r.why, /this workspace has only one/);

    // The semantic classifier gets the same treatment: it is a judgment about prose, and prose is not a tree.
    const s = resolveBackendScope({ workspaceRoot: cwd, taskText: "add a feature", semanticScope: "both" });
    assert.equal(s.dual, false);
    assert.equal(s.source, "tree-overrides-brief");
  });
});

test("a genuinely dual repo is still detected — the fix must not trade a false positive for a false negative", async () => {
  await withTempWorkspace(async (cwd) => {
    dualBackendTree(cwd);
    const r = resolveBackendScope({ workspaceRoot: cwd, taskText: "add a crew distress system" });
    assert.equal(r.dual, true, "detected from the tree, with no help from the brief at all");
    assert.equal(r.source, "tree");
    assert.match(r.why, /mirrored backend directories/);
    assert.match(r.why, /server-py/);

    // An explicit single-backend scope still turns it off: the operator's stated limit wins over the structure.
    const scoped = resolveBackendScope({ workspaceRoot: cwd, taskText: "python only: add the system", scopedTo: "python" });
    assert.equal(scoped.dual, false);
    assert.match(scoped.why, /scopes this task to python only/);
  });
});

test("detectDualBackend: the two tree signals, and what deliberately does NOT count", async () => {
  await withTempWorkspace(async (cwd) => {
    // (a) the conventional directory pair
    dualBackendTree(cwd);
    assert.equal(detectDualBackend(cwd).dual, true);
  });

  await withTempWorkspace(async (cwd) => {
    // (b) mirrored implementations in sibling trees — two pairs, because ONE is a coincidence
    fs.mkdirSync(path.join(cwd, "js"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "py"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "js", "engine.mjs"), "x", "utf8");
    fs.writeFileSync(path.join(cwd, "py", "engine.py"), "x", "utf8");
    assert.equal(detectDualBackend(cwd).dual, false, "one mirrored pair is not an architecture");
    fs.writeFileSync(path.join(cwd, "js", "loader.js"), "x", "utf8");
    fs.writeFileSync(path.join(cwd, "py", "loader.py"), "x", "utf8");
    assert.equal(detectDualBackend(cwd).dual, true, "two pairs across sibling trees is");
  });

  await withTempWorkspace(async (cwd) => {
    // Same-directory namesakes are a script and its wrapper far more often than they are two backends.
    fs.writeFileSync(path.join(cwd, "setup.py"), "x", "utf8");
    fs.writeFileSync(path.join(cwd, "setup.js"), "x", "utf8");
    fs.writeFileSync(path.join(cwd, "build.py"), "x", "utf8");
    fs.writeFileSync(path.join(cwd, "build.js"), "x", "utf8");
    assert.equal(detectDualBackend(cwd).dual, false, "side-by-side namesakes do not count");
  });

  // Fail-closed: an unreadable or absent tree must not produce a directive about a structure nobody saw.
  assert.equal(detectDualBackend("/definitely/not/a/path").dual, false);
  assert.equal(detectDualBackend(null).dual, false);
  assert.equal(detectDualBackend(undefined).dual, false);
});

test("briefNamesBothBackends matches an explicit statement, never a bare language name", () => {
  for (const yes of ["update both backends", "keep cross-backend parity", "a dual-backend change", "обоим бэкендам"]) {
    assert.equal(briefNamesBothBackends(yes), true, yes);
  }
  // The whole reported defect, at the predicate level.
  for (const no of ["add a retry to the python client", "fix utils.py", "mirror the layout", "check parity of the checksum", "upgrade to Python 3.13"]) {
    assert.equal(briefNamesBothBackends(no), false, no);
  }
});

test("the substrate this engine is benchmarked on is still read correctly", () => {
  // A guard on the fix itself: T02 is a real two-backend project (`server/` + `server-py/`), and the benchmark's
  // parity assertions depend on it being recognised. Skipped where the benchmark is not checked out.
  const substrate = "C:/Projects/reckon-benchmark/substrate/T02-crew-distress-call";
  if (!fs.existsSync(substrate)) return;
  const r = detectDualBackend(substrate);
  assert.equal(r.dual, true);
  assert.deepEqual(r.evidence, ["server", "server-py"]);
});
