// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { looksLikeBenchmarkFile, detectBenchmarkDownscale } from "../scripts/lib/bench-scan.mjs";

test("looksLikeBenchmarkFile: matches benchmark/perf files, not ordinary source", () => {
  assert.equal(looksLikeBenchmarkFile("benchmark.mjs"), true);
  assert.equal(looksLikeBenchmarkFile("src/search.bench.js"), true);
  assert.equal(looksLikeBenchmarkFile("perf-test.py"), true);
  assert.equal(looksLikeBenchmarkFile("bench_search.py"), true);
  assert.equal(looksLikeBenchmarkFile("index.mjs"), false);
  assert.equal(looksLikeBenchmarkFile("reference.mjs"), false);
  assert.equal(looksLikeBenchmarkFile("notes.md"), false);
});

test("detectBenchmarkDownscale: flags a benchmark run 10x below the documented scale (the V11 PA/PB case)", () => {
  const bench = "const CORPUS_SIZE = 5_000;\nconst QUERY_COUNT = 50;\n// benchmark the search over the corpus\n";
  const docs = "# ADR-001\nWe benchmark SymSpell vs Fuse on a **50,000**-document corpus with 1,000 queries.\n";
  const rows = detectBenchmarkDownscale(bench, docs);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].executed, 5000);
  assert.equal(rows[0].claimed, 50000);
  assert.equal(rows[0].ratio, 10);
});

test("detectBenchmarkDownscale: an in-file comment claim also counts as documented scale", () => {
  const bench = "const N = 5000; // should benchmark over 50,000 items to be representative\n";
  assert.equal(detectBenchmarkDownscale(bench, "").length, 1, "comment claim vs executed constant");
});

test("detectBenchmarkDownscale: a benchmark at the documented scale is NOT flagged", () => {
  const bench = "const CORPUS_SIZE = 50_000;\nconst QUERY_COUNT = 1000;\n";
  const docs = "We benchmark over a 50,000-document corpus with 1,000 queries.";
  assert.deepEqual(detectBenchmarkDownscale(bench, docs), []);
});

test("detectBenchmarkDownscale: no scale constant / no documented scale -> not flagged", () => {
  assert.deepEqual(detectBenchmarkDownscale("console.log('hi')", "over 50,000 items"), [], "no executed scale");
  assert.deepEqual(detectBenchmarkDownscale("const CORPUS_SIZE = 5000;", "a small quick check"), [], "no documented large scale");
});

test("detectBenchmarkDownscale: stray literals (a seed/port) are not treated as executed scale", () => {
  // 8080 is a port, 0xFFFF a mask — neither is a scale-named constant; only CORPUS_SIZE counts.
  const bench = "const PORT = 8080;\nconst MASK = 65535;\nconst CORPUS_SIZE = 4000;\n";
  const docs = "benchmark over 50,000 documents";
  const rows = detectBenchmarkDownscale(bench, docs);
  assert.equal(rows[0].executed, 4000, "executed scale is the corpus constant, not the port/mask");
});
