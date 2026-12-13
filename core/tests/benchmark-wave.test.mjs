// SPDX-License-Identifier: AGPL-3.0-or-later
// Benchmark T05/T06 wave (v3.29.0): build-artifact noise out of the changed-file set, the
// pre-existing-duplicate hazard advisory, and the no-progress-continuation wording split.
import test from "node:test";
import assert from "node:assert/strict";

import { isBuildArtifact } from "../scripts/lib/scan-filters.mjs";
import { computeDiskChanges } from "../scripts/reckon-companion.mjs";
import { duplicateTopLevelDeclarations, preexistingDuplicates } from "../scripts/lib/decl-scan.mjs";
import { noProgressContinuationNote } from "../scripts/lib/render.mjs";

// ---- T04–T06: "the summary does not mention 159 of the 161 changed file(s)" — all pyc ------------

test("isBuildArtifact: the interpreter/tooling byproduct family, and only it", () => {
  // The literal field shape: pytest byproducts under __pycache__.
  assert.equal(isBuildArtifact("server-py/__pycache__/avg.cpython-311.pyc"), true);
  assert.equal(isBuildArtifact("__pycache__/mod.pyc"), true);
  assert.equal(isBuildArtifact("a/b/c.pyo"), true);
  assert.equal(isBuildArtifact(".pytest_cache/v/cache/lastfailed"), true);
  assert.equal(isBuildArtifact("pkg/.mypy_cache/3.11/mod.data.json"), true);
  assert.equal(isBuildArtifact(".ruff_cache/0.4.4/x"), true);
  assert.equal(isBuildArtifact(".coverage"), true);
  assert.equal(isBuildArtifact(".coverage.host.12345"), true);
  assert.equal(isBuildArtifact("htmlcov/index.html"), true);
  assert.equal(isBuildArtifact("node_modules/dep/index.js"), true);
  assert.equal(isBuildArtifact(".nyc_output/out.json"), true);
  assert.equal(isBuildArtifact("server-py\\__pycache__\\x.pyc"), true, "backslash paths normalize");
  // Real files must NEVER be swallowed by the artifact filter.
  assert.equal(isBuildArtifact("src/coverage_utils.py"), false);
  assert.equal(isBuildArtifact("server-py/ecs/systems.py"), false);
  assert.equal(isBuildArtifact("client/render-util.cjs"), false);
  assert.equal(isBuildArtifact("docs/pycache-notes.md"), false);
  assert.equal(isBuildArtifact("tools/mypy_runner.py"), false);
});

test("computeDiskChanges: pytest byproducts never enter the changed-file set (benchmark T06: 2 real edits, not 161)", () => {
  const before = new Set();
  const after = new Set([
    "server/sim.mjs",
    "server-py/sim.py",
    "server-py/__pycache__/avg.cpython-311.pyc",
    "server-py/__pycache__/sim.cpython-311.pyc",
    ".pytest_cache/v/cache/lastfailed"
  ]);
  assert.deepEqual(computeDiskChanges(before, after), ["server-py/sim.py", "server/sim.mjs"],
    "only the real edits survive — the omission note, file counts, and scan caps all read this set");
});

// ---- T05: the dead-first-declaration trap --------------------------------------------------------

const T05_SHAPE = [
  "# 5a — legacy pickup pass (kept for reference)",
  "class PickupSystem:",
  '    """Crew pick up items in their room."""',
  "    def update(self, world):",
  "        pass",
  "",
  "# 12b — live implementation",
  "class PickupSystem:",
  "    def update(self, world):",
  "        do_real_work()",
  ""
].join("\n");

test("preexistingDuplicates: the literal T05 shape — a duplicate the change did NOT introduce is reported as a hazard", () => {
  const dups = duplicateTopLevelDeclarations(T05_SHAPE, "py");
  assert.deepEqual(dups, [{ name: "PickupSystem", count: 2 }], "the scanner sees the current content's duplicate");
  // The run's added lines declared nothing — `introduced` is empty, the complement carries the hazard.
  assert.deepEqual(preexistingDuplicates(dups, []), [{ name: "PickupSystem", count: 2 }]);
  // A duplicate the change itself introduced stays in the OTHER advisory — never double-reported.
  assert.deepEqual(preexistingDuplicates(dups, [{ name: "PickupSystem", count: 2 }]), []);
  assert.deepEqual(preexistingDuplicates([], []), []);
});

// ---- T05: "pessimistic is the classification, not the work" --------------------------------------

test("noProgressContinuationNote: a FINISHED zero-edit continuation points at the objective surfaces, not at --resume", () => {
  const concluded = noProgressContinuationNote({ finished: true });
  assert.match(concluded, /FINISHED with no further edits/);
  assert.match(concluded, /likely completed the work/);
  assert.match(concluded, /Judge by the gate result and the footer/);
  assert.ok(!concluded.includes("--resume"), "no leftover-work suggestion when measurement says nothing remains");

  const stalled = noProgressContinuationNote({ finished: false });
  assert.match(stalled, /continue with `--resume` or split the task/,
    "a continuation that ran out again keeps the genuine non-convergence wording");
  assert.match(noProgressContinuationNote({}), /--resume/, "missing flag reads as not-finished (conservative)");
});
