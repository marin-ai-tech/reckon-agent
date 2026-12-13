// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { parseTestCounts, fitnessScore } from "../scripts/lib/fitness.mjs";

test("parseTestCounts: recognises the common runner formats", () => {
  assert.deepEqual(parseTestCounts("===== 3 failed, 12 passed in 1.2s ====="), { matched: true, passed: 12, failed: 3, total: 15 });
  assert.deepEqual(parseTestCounts("Tests: 3 failed, 12 passed, 15 total"), { matched: true, passed: 12, failed: 3, total: 15 });
  assert.deepEqual(parseTestCounts("  12 passing\n  3 failing\n"), { matched: true, passed: 12, failed: 3, total: 15 });
  assert.deepEqual(parseTestCounts("ℹ pass 12\nℹ fail 3\n"), { matched: true, passed: 12, failed: 3, total: 15 });
  assert.deepEqual(parseTestCounts("# pass 12\n# fail 0\n"), { matched: true, passed: 12, failed: 0, total: 12 });
  // unittest OK / FAILED
  assert.deepEqual(parseTestCounts("Ran 15 tests in 0.1s\n\nOK"), { matched: true, passed: 15, failed: 0, total: 15 });
  assert.deepEqual(parseTestCounts("Ran 15 tests in 0.1s\n\nFAILED (failures=2, errors=1)"), { matched: true, passed: 12, failed: 3, total: 15 });
});

test("parseTestCounts: unrecognised output -> matched:false", () => {
  assert.equal(parseTestCounts("some opaque build log").matched, false);
  assert.equal(parseTestCounts("").matched, false);
});

test("fitnessScore: passer is Infinity; partial credit orders by passing count", () => {
  assert.equal(fitnessScore({ gatePassed: true }), Infinity);
  assert.equal(fitnessScore({ matched: false }), -1);
  assert.equal(fitnessScore({ passed: 0, failed: 0 }), -1);
  assert.ok(fitnessScore({ passed: 5, failed: 1 }) > fitnessScore({ passed: 3, failed: 0 }), "5-pass beats 3-pass");
  assert.ok(fitnessScore({ passed: 5, failed: 0 }) > fitnessScore({ passed: 5, failed: 3 }), "fewer failures breaks the tie");
});
