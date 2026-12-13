// SPDX-License-Identifier: AGPL-3.0-or-later
// Benchmark report wave (v3.32.0): the Python-blind "Test imports" line and the scope-creep warning
// that contradicted the system's own semantic classification.
import test from "node:test";
import assert from "node:assert/strict";

import { importedSpecifiers, projectImportSpecifiers, scopeCreepHint, missingTestsHint, taskMentionsTests } from "../scripts/lib/test-hint.mjs";

// ---- report §2.1: "Test imports for Python is always empty" --------------------------------------

// The literal field file head (results/T05.../reckon-3.31.0.log).
const T05_PY_TEST = [
  "from ecs.world import World",
  "from ecs.systems import PickupSystem",
  "from ecs.spatial_index import RoomItemIndex",
  "from ecs.prototypes import CREW_PROTOTYPE, ITEM_PROTOTYPE",
  "from ecs.components import Damage",
  "import pytest",
  "",
  "def test_pickup_dead_crew_does_not_pick_up_item():",
  "    pass"
].join("\n");

test("projectImportSpecifiers: the literal T05 Python test resolves FIVE project imports, not '(nothing from the project)'", () => {
  const workspace = new Set([
    "server-py/ecs/world.py",
    "server-py/ecs/systems.py",
    "server-py/ecs/spatial_index.py",
    "server-py/ecs/prototypes.py",
    "server-py/ecs/components.py"
  ]);
  const specs = importedSpecifiers(T05_PY_TEST);
  const project = projectImportSpecifiers(specs, {
    testPath: "server-py/test_pickup_dead_crew.py",
    fileExists: (p) => workspace.has(p)
  });
  assert.deepEqual(
    [...project].sort(),
    ["ecs.components", "ecs.prototypes", "ecs.spatial_index", "ecs.systems", "ecs.world"],
    "all five project imports are recognized"
  );
  assert.ok(!project.includes("pytest"), "a third-party module fails the resolution probe and stays out");
});

test("projectImportSpecifiers: JS relatives pass through; bare npm packages and unresolvable modules stay out", () => {
  const project = projectImportSpecifiers(["./ecs/world.mjs", "../lib/util.mjs", "lodash", "os.path"], {
    testPath: "server/x.test.mjs",
    fileExists: () => false
  });
  assert.deepEqual(project, ["./ecs/world.mjs", "../lib/util.mjs"]);
});

test("projectImportSpecifiers: a package __init__.py resolves too, from an ancestor directory", () => {
  const workspace = new Set(["server-py/ecs/__init__.py"]);
  const project = projectImportSpecifiers(["ecs"], {
    testPath: "server-py/tests/test_deep.py",
    fileExists: (p) => workspace.has(p)
  });
  assert.deepEqual(project, ["ecs"], "resolution walks up from the test's directory");
});

// ---- report §2.2: scope creep vs the system's own wantsTests=true --------------------------------

// The literal T05 brief point 4 — a test requirement stated as a PROPERTY; the regex misses it.
const T05_BRIEF_POINT_4 =
  "The new behaviour is pinned: if the dead-crew guard is taken back out of the Python implementation, " +
  "the Python suite must go red. A test that passes both with and against the guard has not pinned anything.";

test("scopeCreepHint: semantic wantsTests=true suppresses the tests-creep flag the regex would raise (the T05 case)", () => {
  assert.equal(taskMentionsTests(T05_BRIEF_POINT_4), false, "the regex floor genuinely misses this brief");
  const created = ["server/pickup_dead_crew.test.mjs", "server-py/test_pickup_dead_crew.py"];
  // Without semantics: the old false positive (pinned so the BEFORE state is documented).
  const withoutSemantics = scopeCreepHint(T05_BRIEF_POINT_4, created, {});
  assert.ok(withoutSemantics && withoutSemantics.tests.length === 2, "regex alone would flag both test files");
  // With the classifier's answer — the same one printed two lines above the old warning — silence.
  assert.equal(scopeCreepHint(T05_BRIEF_POINT_4, created, { wantsTests: true }), null);
  // The regex stays the FLOOR: a semantic false never suppresses a regex true.
  assert.equal(scopeCreepHint("add tests for the parser", created, { wantsTests: false }), null,
    "regex-true briefs keep their exemption regardless of a semantic false");
});

test("missingTestsHint: semantic wantsTests=true arms the hold on a regex-miss brief; bugfix mode stays exempt", () => {
  assert.deepEqual(missingTestsHint(T05_BRIEF_POINT_4, ["server-py/ecs/systems.py"], { wantsTests: true }), { changed: 1 },
    "a run that wrote no test against a tests-demanding brief is flagged");
  assert.equal(missingTestsHint(T05_BRIEF_POINT_4, ["server-py/test_x.py"], { wantsTests: true }), null,
    "a changed test file satisfies the ask");
  assert.equal(missingTestsHint(T05_BRIEF_POINT_4, ["server-py/ecs/systems.py"], { wantsTests: true, method: "bugfix" }), null,
    "fix-against-existing-test stays the correct shape even under semantic wantsTests");
});
