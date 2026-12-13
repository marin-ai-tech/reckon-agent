// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { subjectStem, selectRegressionTests, summarizeRegressionSelection, discoverNearbyTestFiles, everyChangedSourceHasExistingTest } from "../scripts/lib/regression-select.mjs";

test("subjectStem: source and its test idioms reduce to the same subject", () => {
  assert.equal(subjectStem("src/parser.py"), "parser");
  assert.equal(subjectStem("tests/test_parser.py"), "parser");
  assert.equal(subjectStem("tests/parser_test.py"), "parser");
  assert.equal(subjectStem("src/parser.test.mjs"), "parser");
  assert.equal(subjectStem("src/parser.spec.ts"), "parser");
  assert.equal(subjectStem("src/Parser.py"), "parser", "case-insensitive");
});

test("selectRegressionTests: direct name correspondence outranks a same-dir-only test", () => {
  const changed = ["src/parser.py"];
  const tests = [
    "src/test_parser.py", // direct correspondence (+5) AND same dir (+2) = 7
    "src/test_lexer.py", // same dir only (+2)
    "other/test_writer.py" // unrelated (0) -> excluded
  ];
  const { selected, all } = selectRegressionTests(changed, tests);
  assert.equal(all, 3);
  assert.deepEqual(selected.map((s) => s.path), ["src/test_parser.py", "src/test_lexer.py"]);
  assert.equal(selected[0].score, 7);
});

test("selectRegressionTests: nothing corresponds -> empty (caller keeps full suite)", () => {
  const { selected } = selectRegressionTests(["src/a.py"], ["far/away/test_z.py"]);
  assert.equal(selected.length, 0, "no proximity -> no narrowing signal");
});

test("selectRegressionTests: a changed TEST file does not drive selection; non-test does", () => {
  const changed = ["tests/test_parser.py"]; // changed test is its own signal, ignored here
  assert.equal(selectRegressionTests(changed, ["tests/test_parser.py"]).selected.length, 0);
});

test("selectRegressionTests: non-test entries in the test list are filtered out", () => {
  const { selected, all } = selectRegressionTests(["src/parser.py"], ["src/parser.py", "src/test_parser.py"]);
  assert.equal(all, 1, "only real test files are counted");
  assert.deepEqual(selected.map((s) => s.path), ["src/test_parser.py"]);
});

test("selectRegressionTests: honors the limit and stable ordering", () => {
  const changed = ["src/core.py"];
  const tests = ["a/test_core.py", "b/test_core.py", "c/test_core.py"]; // all +5, tie -> path asc
  const { selected } = selectRegressionTests(changed, tests, { limit: 2 });
  assert.deepEqual(selected.map((s) => s.path), ["a/test_core.py", "b/test_core.py"]);
});

test("selectRegressionTests: weak segment match only for a non-trivial stem", () => {
  // stem "auth" appears as a path segment of a suite not named auth_test -> +1
  const long = selectRegressionTests(["src/auth.py"], ["tests/auth/test_flows.py"]);
  assert.equal(long.selected.length, 1);
  assert.equal(long.selected[0].score, 1);
  // a 2-char stem is too short to trigger the segment heuristic (avoids spurious matches)
  const short = selectRegressionTests(["src/io.py"], ["tests/io/test_flows.py"]);
  assert.equal(short.selected.length, 0);
});

test("discoverNearbyTestFiles: looks in the changed dir + conventional test dirs beside it, no deep walk", () => {
  const tree = {
    "": ["README.md"],
    "src": ["parser.py", "test_parser.py"], // a co-located test
    "src/tests": ["test_integration.py"], // a sibling tests/ dir
    "tests": ["test_root.py"] // repo-root tests/
  };
  const listDir = (dir) => tree[dir] ?? [];
  const found = discoverNearbyTestFiles(["src/parser.py"], listDir).sort();
  assert.deepEqual(found, ["src/test_parser.py", "src/tests/test_integration.py", "tests/test_root.py"]);
});

test("discoverNearbyTestFiles: tolerates an unreadable dir and returns only test files", () => {
  const listDir = (dir) => {
    if (dir === "src") throw new Error("EACCES");
    if (dir === "") return ["app.js", "app.test.js"];
    return [];
  };
  assert.deepEqual(discoverNearbyTestFiles(["src/app.js"], listDir), ["app.test.js"]);
});

test("everyChangedSourceHasExistingTest (FEEDBACK SG): true only when EVERY changed source has a corresponding test", () => {
  // continuation run: source changed, its covering test already exists on disk from a prior run -> covered
  assert.equal(
    everyChangedSourceHasExistingTest(["src/parser.py"], ["tests/test_parser.py"]),
    true,
    "existing direct-correspondence test = covered"
  );
  // one changed source has NO corresponding test -> not fully covered (guard stays on)
  assert.equal(
    everyChangedSourceHasExistingTest(["src/parser.py", "src/lexer.py"], ["tests/test_parser.py"]),
    false,
    "lexer.py has no test -> not relaxed"
  );
  // multi-backend: both source files have their own test -> covered
  assert.equal(
    everyChangedSourceHasExistingTest(["a/foo.py", "b/foo.mjs"], ["a/test_foo.py", "b/foo.test.mjs"]),
    true
  );
});

test("everyChangedSourceHasExistingTest (FEEDBACK SG): no changed source, or a changed test, does not relax", () => {
  assert.equal(everyChangedSourceHasExistingTest([], ["tests/test_x.py"]), false, "nothing changed -> not relaxed");
  // only a test file changed (no source) -> false (there's no source coverage claim to make)
  assert.equal(everyChangedSourceHasExistingTest(["tests/test_x.py"], ["tests/test_x.py"]), false);
  // a non-code asset changed (not a tdd-covered source) -> ignored, no source to require -> false
  assert.equal(everyChangedSourceHasExistingTest(["docs/readme.md"], ["tests/test_x.py"]), false);
});

test("summarizeRegressionSelection: names the nearest tests, or null when unfocused", () => {
  const msg = summarizeRegressionSelection(["src/parser.py"], ["src/test_parser.py", "x/test_other.py"]);
  assert.match(msg, /regression tests nearest this change \(1 of 2\): src\/test_parser\.py/);
  assert.equal(summarizeRegressionSelection(["src/parser.py"], []), null, "no tests known -> quiet");
  assert.equal(summarizeRegressionSelection(["src/parser.py"], ["x/test_other.py"]), null, "nothing corresponds -> quiet");
});
