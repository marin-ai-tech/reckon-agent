// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectRemovedTests, detectDuplicateTests, netRemovedTests, crossFileDuplicateTests } from "../scripts/lib/test-removal-scan.mjs";

// FEEDBACK EG4: deleting a passing test leaves the suite green with fewer tests — the gate can't see the
// lost coverage. Flag a NET decrease in test declarations, naming the removed tests; ignore renames.

test("detectRemovedTests: flags a deleted JS test (the medical roundTrip case)", () => {
  const before = `
test('roundTrip preserves deathTick', () => { expect(1).toBe(1); });
test('growth ticks up', () => {});
`;
  const after = `
test('growth ticks up', () => {});
`;
  assert.deepEqual(detectRemovedTests(before, after), [{ name: "roundTrip preserves deathTick" }]);
});

test("detectRemovedTests: flags a deleted Python test", () => {
  const before = "def test_round_trip(self):\n    pass\ndef test_growth(self):\n    pass\n";
  const after = "def test_growth(self):\n    pass\n";
  assert.deepEqual(detectRemovedTests(before, after), [{ name: "test_round_trip" }]);
});

test("detectRemovedTests: a rename (one out, one in) is NOT flagged — net count unchanged", () => {
  const before = "test('old name', () => {});\n";
  const after = "test('new name', () => {});\n";
  assert.deepEqual(detectRemovedTests(before, after), []);
});

test("detectRemovedTests: adding tests is never flagged", () => {
  const before = "test('a', () => {});\n";
  const after = "test('a', () => {});\ntest('b', () => {});\n";
  assert.deepEqual(detectRemovedTests(before, after), []);
});

test("detectRemovedTests: `it(` blocks and indentation are recognized; strings/comments mid-line are not", () => {
  const before = "  it('does a thing', () => {});\n  it('does another', () => {});\n// test('not real', ...)\n";
  const after = "  it('does another', () => {});\n";
  assert.deepEqual(detectRemovedTests(before, after), [{ name: "does a thing" }]);
});

test("detectRemovedTests: identical content -> nothing removed", () => {
  const src = "test('a', () => {});\ndef test_b(self):\n    pass\n";
  assert.deepEqual(detectRemovedTests(src, src), []);
});

// FEEDBACK EQ6.2: a test block written twice in a file passes every other guard.
test("detectDuplicateTests: flags a test the run wrote twice (the Solar x2 case)", () => {
  const before = "test('grows', () => {});\n";
  const after = "test('grows', () => {});\ntest('decays', () => {});\ntest('decays', () => {});\n";
  assert.deepEqual(detectDuplicateTests(before, after), [{ name: "decays", count: 2 }]);
});

test("detectDuplicateTests: flags a doubled Python test", () => {
  const after = "def test_load(self):\n    pass\ndef test_load(self):\n    pass\n";
  assert.deepEqual(detectDuplicateTests("", after), [{ name: "test_load", count: 2 }]);
});

test("detectDuplicateTests: a pre-existing duplicate the run did not touch is NOT flagged", () => {
  const dup = "test('x', () => {});\ntest('x', () => {});\n";
  assert.deepEqual(detectDuplicateTests(dup, dup), [], "count did not increase -> not this run's doing");
});

test("detectDuplicateTests: unique tests are never flagged", () => {
  const after = "test('a', () => {});\ntest('b', () => {});\ndef test_c(self):\n    pass\n";
  assert.deepEqual(detectDuplicateTests("", after), []);
});

// FEEDBACK ER4: the same test name in DIFFERENT classes/describes is legitimate — only a SAME-SCOPE repeat is a dup.
test("detectDuplicateTests: same name in different Python classes is NOT a duplicate (ER4)", () => {
  const after = [
    "class TestBotany(unittest.TestCase):",
    "    def test_round_trip(self):",
    "        pass",
    "class TestSmelter(unittest.TestCase):",
    "    def test_round_trip(self):",
    "        pass"
  ].join("\n");
  assert.deepEqual(detectDuplicateTests("", after), [], "distinct classes -> distinct tests");
});

test("detectDuplicateTests: same name TWICE in ONE Python class IS a duplicate (ER4)", () => {
  const after = [
    "class TestSalvage(unittest.TestCase):",
    "    def test_round_trip(self):",
    "        pass",
    "    def test_round_trip(self):",
    "        pass"
  ].join("\n");
  assert.deepEqual(detectDuplicateTests("", after), [{ name: "test_round_trip", count: 2 }]);
});

test("detectDuplicateTests: same JS name in different describe blocks is NOT a duplicate (ER4)", () => {
  const after = [
    "describe('add', () => {",
    "  test('works', () => {});",
    "});",
    "describe('sub', () => {",
    "  test('works', () => {});",
    "});"
  ].join("\n");
  assert.deepEqual(detectDuplicateTests("", after), []);
});

// FEEDBACK EU2: a MOVE (test relocated to another file in the same run) must NOT be flagged as a deletion.
test("netRemovedTests: a test moved monolith -> new file is NOT flagged (the refactor case)", () => {
  const changes = [
    // the monolith lost the Smes test...
    { file: "ecs.test.mjs", before: "test('Smes: charges', () => {});\ntest('Foo: bar', () => {});\n", after: "test('Foo: bar', () => {});\n" },
    // ...because it was moved into a NEW file (before "")
    { file: "smes.test.mjs", before: "", after: "test('Smes: charges', () => {});\n" }
  ];
  assert.deepEqual(netRemovedTests(changes), [], "moved, not deleted");
});

test("netRemovedTests: a genuinely deleted test IS flagged", () => {
  const changes = [
    { file: "ecs.test.mjs", before: "test('gone', () => {});\ntest('kept', () => {});\n", after: "test('kept', () => {});\n" }
  ];
  assert.deepEqual(netRemovedTests(changes), [{ name: "gone", file: "ecs.test.mjs" }]);
});

test("netRemovedTests: a whole-file delete whose tests reappear elsewhere is a move, not a loss", () => {
  const changes = [
    { file: "old_smes.py", before: "def test_a(self):\n    pass\ndef test_b(self):\n    pass\n", after: "" },
    { file: "test_smes.py", before: "", after: "def test_a(self):\n    pass\ndef test_b(self):\n    pass\n" }
  ];
  assert.deepEqual(netRemovedTests(changes), []);
});

// FEEDBACK (QA BLOCK 10 §3.1 — two false alarms, then a real wolf): a rewrite that RENAMES tests at an
// unchanged count read as "4 deleted" / "10 deleted" — under RECKON_ALLOW_ORACLE_UPDATE=1, the flag that
// permits exactly such renames. The COUNT is the arbiter; names only label what went missing.
test("netRemovedTests: a REWRITE renaming tests at equal count is NOT a deletion (the atmos oxygen rename)", () => {
  const changes = [
    {
      file: "server/sim.test.mjs",
      before:
        "test('powered room gains oxygen (+10), capped at 100', () => {});\n" +
        "test('unpowered room loses oxygen (-15), floored at 0', () => {});\n",
      after:
        "test('full-fidelity: room oxygen stays at initial level without a tile map', () => {});\n" +
        "test('full-fidelity: unpowered room keeps oxygen without a tile map', () => {});\n"
    }
  ];
  assert.deepEqual(netRemovedTests(changes), [], "26→26-style rename must not read as deletion");
});

test("netRemovedTests: the bounty deletion (6→2) still names every missing test (the real wolf)", () => {
  const six = [
    "test_advances_first_contract", "test_completes_and_pays", "test_moves_to_next",
    "test_frozen_unpowered", "test_all_done_noop", "test_round_trip"
  ];
  const changes = [
    {
      file: "server-py/test_bounty.py",
      before: six.map((n) => `def ${n}(self):\n    pass`).join("\n") + "\n",
      after: "def test_serialize_bounties(self):\n    pass\ndef test_bounty_keys(self):\n    pass\n"
    }
  ];
  assert.deepEqual(netRemovedTests(changes).map((r) => r.name).sort(), [...six].sort());
});

// FEEDBACK (QA HEAD-repair report): the literal RZ case — the brief said "существующие тесты обязаны
// остаться зелёными", yet the run DELETED the tileSize↔fontHeight proportionality property test. The
// scanner's logic nets exactly this shape; pinned verbatim so the class can never silently regress.
test("netRemovedTests: the literal RZ deleted proportionality property test IS flagged", () => {
  const kept = "test('computeTileSize: clamps to minimum', () => {});\n";
  const changes = [
    {
      file: "client/render-util.test.mjs",
      before: kept + "test('computeTileSize: fontHeight scales proportionally with tileSize', () => {});\n",
      after: kept
    }
  ];
  assert.deepEqual(netRemovedTests(changes), [
    { name: "computeTileSize: fontHeight scales proportionally with tileSize", file: "client/render-util.test.mjs" }
  ]);
});

test("netRemovedTests: empty / no changes -> nothing", () => {
  assert.deepEqual(netRemovedTests([]), []);
  assert.deepEqual(netRemovedTests([{ file: "a.js", before: "test('x',()=>{});", after: "test('x',()=>{});" }]), []);
});

// FEEDBACK EW3: a test COPIED into a new file but left in the original (a half-split) — same JS test in 2 files.
test("crossFileDuplicateTests: flags a JS test copied to a new file but left in the original (GravGen case)", () => {
  const changes = [
    // the monolith STILL has the test (not removed)...
    { file: "ecs.test.mjs", before: "test('GravGen: charges', () => {});\n", after: "test('GravGen: charges', () => {});\n" },
    // ...and the run ALSO added it to a new file
    { file: "gravgen.test.mjs", before: "", after: "test('GravGen: charges', () => {});\n" }
  ];
  assert.deepEqual(crossFileDuplicateTests(changes), [{ name: "GravGen: charges", files: ["ecs.test.mjs", "gravgen.test.mjs"] }]);
});

test("crossFileDuplicateTests: a clean MOVE (removed from source) is NOT flagged", () => {
  const changes = [
    { file: "ecs.test.mjs", before: "test('GravGen: charges', () => {});\n", after: "" },
    { file: "gravgen.test.mjs", before: "", after: "test('GravGen: charges', () => {});\n" }
  ];
  assert.deepEqual(crossFileDuplicateTests(changes), []);
});

test("crossFileDuplicateTests: Python def test_ across files is NOT flagged (generic names recur legitimately)", () => {
  const changes = [
    { file: "test_botany.py", before: "", after: "def test_round_trip(self):\n    pass\n" },
    { file: "test_smelter.py", before: "def test_round_trip(self):\n    pass\n", after: "def test_round_trip(self):\n    pass\n" }
  ];
  assert.deepEqual(crossFileDuplicateTests(changes), [], "Python method names are not used for cross-file dup");
});

test("crossFileDuplicateTests: a name already in two files but untouched this run is NOT flagged", () => {
  const changes = [
    { file: "a.test.js", before: "test('x', () => {});\n", after: "test('x', () => {});\n" },
    { file: "b.test.js", before: "test('x', () => {});\n", after: "test('x', () => {});\n" }
  ];
  assert.deepEqual(crossFileDuplicateTests(changes), [], "not added this run");
});
