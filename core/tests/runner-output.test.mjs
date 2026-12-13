// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.174.0 (field, project A run 2 — R8, the other half): the operator said the e2e red was another change's
// and the gate could not hear it. An allowance names a TEST: a red step passes only when every test it failed
// matches something the operator named, so the failing tests have to be read out of the runner's output — pinned
// per runner by the corpus's `failing` field, the same rows that pin the failure signature.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { failingTests, matchAllowFail, allowFailPatternMatches, resolveAllowFailPatterns } from "../scripts/lib/runner-output.mjs";

const RUNNER_TAILS = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "runner-tails.jsonl");
const rows = () => fs.readFileSync(RUNNER_TAILS, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));

test("failingTests: every runner's failing tests, from the corpus's captured output (core/tests/fixtures/runner-tails.jsonl)", () => {
  const corpus = rows();
  assert.ok(corpus.length >= 10, `expected at least 10 runners in the corpus, found ${corpus.length}`);
  for (const row of corpus) {
    assert.ok(Array.isArray(row.failing) && row.failing.length > 0, `${row.runner}: the row carries its failing list`);
    for (const tail of row.same) {
      assert.deepEqual(failingTests(tail), row.failing, `${row.runner}: the failing tests read out of the tail (${row.source})`);
    }
    // The `different` tail fails a different test or count — never the same list as `same` AND nothing.
    assert.ok(failingTests(row.different).length > 0, `${row.runner}: the different tail's failing tests are read too`);
  }
});

test("failingTests: one identity per test — a runner that lists a failure twice names it once; nothing is invented", () => {
  // node:test's spec reporter prints the tree line AND the "failing tests" section.
  const spec = "✔ a (1ms)\n✖ b (2ms)\nℹ tests 2\nℹ fail 1\n\n✖ failing tests:\n\ntest at x.test.mjs:8:1\n✖ b (2ms)\n  AssertionError\n";
  assert.deepEqual(failingTests(spec), ["b"]);
  // TAP: a subtest's `not ok` is indented and belongs to its parent; a SKIP directive is not a failure.
  const tap = "TAP version 13\n# Subtest: parent\n    not ok 1 - child\nnot ok 1 - parent\nnot ok 2 - later # SKIP\n1..2\n";
  assert.deepEqual(failingTests(tap), ["parent"]);
  // Playwright: the numbered block header and the summary line are the same test, whatever the project tag.
  const pw = "  1) [chromium] › tests\\e2e\\a.spec.ts:11:3 › suite › title ─────\n\n    Error: x\n\n  1 failed\n    [chromium] › tests\\e2e\\a.spec.ts:11:3 › suite › title \n  103 passed (5.0m)\n";
  assert.deepEqual(failingTests(pw), ["tests/e2e/a.spec.ts:11:3 › suite › title"]);
  // Jest: only the failure-block header; a suite that failed to load is not a test.
  const jest = "  ● Test suite failed to run\n\n    Cannot find module\n\n  ● publish › rejects\n\n    expect(x)\n\nTests:       1 failed, 1 total\n";
  assert.deepEqual(failingTests(jest), ["publish › rejects"]);
  // cargo: the block header, the `... FAILED` line and the trailing list are one test.
  const cargo = "test publish::tests::a ... FAILED\n\nfailures:\n\n---- publish::tests::a stdout ----\nthread panicked\n\n\nfailures:\n    publish::tests::a\n\ntest result: FAILED. 1 passed; 1 failed\n";
  assert.deepEqual(failingTests(cargo), ["publish::tests::a"]);
  // Output with no recognised failure yields nothing — a red the parser cannot read stays a red the operator cannot allow.
  assert.deepEqual(failingTests("Error: build failed\nexit 1\n"), []);
  assert.deepEqual(failingTests(""), []);
  assert.deepEqual(failingTests(null), []);
});

test("matchAllowFail: a substring or a `*` glob, case-insensitive, anywhere in the identity; unused patterns are named", () => {
  const reds = ["tests/e2e/zz-runtime-install.spec.ts:11:3 › install › the command", "tests/e2e/other.spec.ts:4:1 › other › case"];
  const r = matchAllowFail(reds, ["zz-runtime-install"]);
  assert.deepEqual(r.allowed, [reds[0]]);
  assert.deepEqual(r.notAllowed, [reds[1]]);
  assert.deepEqual(r.unused, []);
  assert.deepEqual(matchAllowFail(reds, ["ZZ-RUNTIME-INSTALL", "zz-*.spec.ts"]).allowed, [reds[0]], "case does not matter; a glob is anchored nowhere");
  assert.deepEqual(matchAllowFail(reds, ["tests/e2e/*"]).notAllowed, [], "a glob over the directory allows both");
  assert.deepEqual(matchAllowFail(reds, ["zz-runtime-install", "nope"]).unused, ["nope"], "a pattern that named nothing is reported");
  assert.deepEqual(matchAllowFail([], ["nope"]), { allowed: [], notAllowed: [], unused: ["nope"] });
  assert.deepEqual(matchAllowFail(reds, []), { allowed: [], notAllowed: reds, unused: [] });
  assert.equal(allowFailPatternMatches("zz-runtime", "tests\\e2e\\zz-runtime-install.spec.ts:11:3"), true, "backslashes are normalised on both sides");
  assert.equal(allowFailPatternMatches("", "x"), false);
});

test("resolveAllowFailPatterns: the repeatable flag, the comma-separated env and a steer's patterns, as one list", () => {
  assert.deepEqual(resolveAllowFailPatterns({ env: { RECKON_GATE_ALLOW_FAIL: "a, b ,,c" }, flags: ["b", "d"], extra: ["e"] }), ["b", "d", "a", "c", "e"]);
  assert.deepEqual(resolveAllowFailPatterns({ env: {}, flags: "solo" }), ["solo"]);
  assert.deepEqual(resolveAllowFailPatterns({ env: {} }), []);
});
