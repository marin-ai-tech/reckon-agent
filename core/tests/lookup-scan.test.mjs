// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectHardcodedLookup, resolveLookupTableMin } from "../scripts/lib/lookup-scan.mjs";

// N literal key→literal value pairs (a precomputed answer-table shape).
const table = (n, valueExpr = (i) => `${i * i}`) =>
  "const T = {\n" + Array.from({ length: n }, (_, i) => `  "${i}": ${valueExpr(i)},`).join("\n") + "\n};\n";

test("detectHardcodedLookup: flags a big NET-ADDED literal answer-table; ignores small / expression-valued", () => {
  // a 60-entry literal→literal table added to a previously-empty file -> flagged
  assert.deepEqual(detectHardcodedLookup("", table(60), 60), [{ count: 60 }]);
  // below the threshold -> not flagged
  assert.deepEqual(detectHardcodedLookup("", table(40), 60), []);
  // a NEW file (before == null) that IS a giant table -> flagged
  assert.deepEqual(detectHardcodedLookup(null, table(80), 60), [{ count: 80 }]);
  // EXPRESSION values are not literals -> a real computed map is NOT counted as a hardcoded table
  assert.deepEqual(detectHardcodedLookup("", table(80, (i) => `compute(${i})`), 60), []);
});

test("detectHardcodedLookup: only NET-added pairs count; a removal/no-growth is never flagged", () => {
  const big = table(80);
  // the table already existed (same before/after) -> net 0 -> not flagged
  assert.deepEqual(detectHardcodedLookup(big, big, 60), []);
  // adding ~30 on top of an existing 80 (net 30 < 60) -> not flagged
  assert.deepEqual(detectHardcodedLookup(table(80), table(110), 60), []);
  // REMOVING a table -> negative net -> not flagged
  assert.deepEqual(detectHardcodedLookup(table(80), "const T = {};\n", 60), []);
});

test("detectHardcodedLookup: works for a Python dict too", () => {
  const pyDict =
    "T = {\n" + Array.from({ length: 70 }, (_, i) => `    "${i}": ${i},`).join("\n") + "\n}\n";
  assert.deepEqual(detectHardcodedLookup("", pyDict, 60), [{ count: 70 }]);
});

// FEEDBACK ME (V10): scattered small literal payloads across many tests must NOT aggregate into a phantom table.
test("detectHardcodedLookup: repeated small payloads scattered through a file are NOT a table (ME)", () => {
  // 20 request-payload literals interleaved with assertion code — the V10 false-positive shape.
  const testFile = Array.from({ length: 20 }, (_, i) =>
    `test("case ${i}", async () => {\n` +
    `  const res = await post("/login", { "handle": "user${i}", "password": "pw${i}" });\n` +
    `  assert.equal(res.status, 200);\n});\n`
  ).join("\n");
  // ~40 literal pairs total, but the largest CONTIGUOUS run is 2 (one payload) -> not flagged.
  assert.deepEqual(detectHardcodedLookup("", testFile, 60), []);
});

test("detectHardcodedLookup: a genuine contiguous table still trips even amid other code (ME regression)", () => {
  const around = 'import x from "y";\nfunction f() { return 1; }\n';
  const bigTable = around + table(70) + around;
  assert.deepEqual(detectHardcodedLookup("", bigTable, 60), [{ count: 70 }], "one big contiguous table still flagged");
});

test("resolveLookupTableMin: default 60, env-overridable, floored at 16, 0 disables", () => {
  assert.equal(resolveLookupTableMin({}), 60);
  assert.equal(resolveLookupTableMin({ RECKON_LOOKUP_TABLE_MIN: "100" }), 100);
  assert.equal(resolveLookupTableMin({ RECKON_LOOKUP_TABLE_MIN: "5" }), 16, "floored");
  assert.equal(resolveLookupTableMin({ RECKON_LOOKUP_TABLE_MIN: "0" }), 0, "disabled");
  assert.equal(resolveLookupTableMin({ RECKON_LOOKUP_TABLE_MIN: "junk" }), 60);
});
