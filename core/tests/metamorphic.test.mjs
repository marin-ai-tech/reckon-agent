// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveMetamorphic,
  METAMORPHIC_SPEC_DIRECTIVE,
  generateFuzzInputs,
  compareOutputs,
  metamorphicDivergence,
  summarizeMetamorphic,
  resolveMetamorphicFn,
  briefFunctionName,
  parseSignatureParams,
  findFunctionSignature,
  extractFencedCode,
  buildRunnerScript,
  parseRunnerOutput
} from "../scripts/lib/metamorphic.mjs";

test("resolveMetamorphic: off / spec / check / both", () => {
  assert.deepEqual(resolveMetamorphic({}), { spec: false, check: false });
  assert.deepEqual(resolveMetamorphic({ RECKON_METAMORPHIC: "off" }), { spec: false, check: false });
  assert.deepEqual(resolveMetamorphic({ RECKON_METAMORPHIC: "spec" }), { spec: true, check: false });
  assert.deepEqual(resolveMetamorphic({ RECKON_METAMORPHIC: "cma" }), { spec: true, check: false });
  assert.deepEqual(resolveMetamorphic({ RECKON_METAMORPHIC: "check" }), { spec: false, check: true });
  assert.deepEqual(resolveMetamorphic({ RECKON_METAMORPHIC: "mpt" }), { spec: false, check: true });
  assert.deepEqual(resolveMetamorphic({ RECKON_METAMORPHIC: "on" }), { spec: true, check: true });
  assert.deepEqual(resolveMetamorphic({ RECKON_METAMORPHIC: "both" }), { spec: true, check: true });
});

test("METAMORPHIC_SPEC_DIRECTIVE (CMA): derive relations, disambiguate, add metamorphic tests", () => {
  assert.match(METAMORPHIC_SPEC_DIRECTIVE, /METAMORPHIC RELATIONS/);
  assert.match(METAMORPHIC_SPEC_DIRECTIVE, /idempotence/);
  assert.match(METAMORPHIC_SPEC_DIRECTIVE, /DISAMBIGUATE the spec/);
  assert.match(METAMORPHIC_SPEC_DIRECTIVE, /ADD METAMORPHIC TESTS/);
});

test("generateFuzzInputs: deterministic, type-directed, capped, no-args -> one empty tuple", () => {
  assert.deepEqual(generateFuzzInputs([]), [[]], "no params -> a single empty call");
  const a = generateFuzzInputs([{ name: "n", type: "int" }], { max: 4 });
  const b = generateFuzzInputs([{ name: "n", type: "int" }], { max: 4 });
  assert.deepEqual(a, b, "deterministic");
  assert.ok(a.every((t) => t.length === 1 && Number.isInteger(t[0])), "int seeds");
  assert.ok(a.length <= 4, "capped");
  // string param -> string seeds; two params -> tuples of length 2
  const s = generateFuzzInputs([{ name: "text", type: "str" }], { max: 3 });
  assert.ok(s.every((t) => typeof t[0] === "string"));
  const two = generateFuzzInputs([{ name: "a", type: "int" }, { name: "b", type: "list" }], { max: 5 });
  assert.ok(two.every((t) => t.length === 2));
});

test("compareOutputs: agreement -> not diverged; a minority is flagged", () => {
  assert.deepEqual(
    compareOutputs([{ value: 5 }, { value: 5 }, { value: 5 }]),
    { diverged: false, majorityKey: "V:5", minority: [] }
  );
  // impl #2 disagrees (the majority returns 5)
  const d = compareOutputs([{ value: 5 }, { value: 5 }, { value: 6 }]);
  assert.equal(d.diverged, true);
  assert.deepEqual(d.minority, [2]);
  // a crash is just another outcome group
  const e = compareOutputs([{ value: 1 }, { error: "boom" }, { value: 1 }]);
  assert.deepEqual(e.minority, [1]);
});

test("metamorphicDivergence + summarize: aggregates diverging inputs, quiet on full agreement", () => {
  // 3 implementations so there's a clear MAJORITY (2) vs minority (1) on the diverging input
  const results = [
    { input: [0], outputs: [{ value: 0 }, { value: 0 }, { value: 0 }] },
    { input: [-1], outputs: [{ value: 0 }, { value: 0 }, { value: -1 }] }, // impl #2 in the minority
    { input: [2], outputs: [{ value: 2 }, { value: 2 }, { value: 2 }] }
  ];
  const div = metamorphicDivergence(results, 3);
  assert.equal(div.total, 3);
  assert.equal(div.diverging.length, 1);
  assert.deepEqual(div.minorityCount, [0, 0, 1], "impl #2 was the minority once");
  const msg = summarizeMetamorphic(div, { fn: "f" });
  assert.match(msg, /1\/3 fuzz input\(s\) made the independent implementations of f DISAGREE/);
  assert.match(msg, /input \(-1\)/);

  // all agree -> quiet
  const agree = metamorphicDivergence(
    [{ input: [1], outputs: [{ value: 1 }, { value: 1 }, { value: 1 }] }],
    3
  );
  assert.equal(summarizeMetamorphic(agree), null);
});

// ---- MPT execution harness helpers ----

test("resolveMetamorphicFn / briefFunctionName: only a valid identifier target", () => {
  assert.equal(resolveMetamorphicFn({ RECKON_METAMORPHIC_FN: "compute_score" }), "compute_score");
  assert.equal(resolveMetamorphicFn({ RECKON_METAMORPHIC_FN: "not a name" }), null);
  assert.equal(resolveMetamorphicFn({}), null);
  assert.equal(briefFunctionName("implement `parse_ini` to read a config"), "parse_ini");
  assert.equal(briefFunctionName("the function `sortItems` must be stable"), "sortItems");
  assert.equal(briefFunctionName("build a REST endpoint for users"), null);
});

test("parseSignatureParams: names/types, skips *args/**kw/self/destructuring/defaults", () => {
  assert.deepEqual(parseSignatureParams("a, b: int, c=3"), [{ name: "a", type: "" }, { name: "b", type: "int" }, { name: "c", type: "" }]);
  assert.deepEqual(parseSignatureParams("self, x, *args, **kw"), [{ name: "x", type: "" }]);
  assert.deepEqual(parseSignatureParams("a, { b, c }, ...rest"), [{ name: "a", type: "" }], "destructuring + rest skipped");
  assert.deepEqual(parseSignatureParams("nums: list[int] = []"), [{ name: "nums", type: "list[int]" }], "comma inside [] not split");
});

test("findFunctionSignature: locates Python def, JS function, and const arrow", () => {
  assert.deepEqual(findFunctionSignature("x = 1\ndef foo(a, b):\n    return a+b\n", "foo"), { lang: "py", paramsText: "a, b", params: [{ name: "a", type: "" }, { name: "b", type: "" }] });
  assert.equal(findFunctionSignature("function bar(n) { return n; }", "bar").lang, "js");
  assert.equal(findFunctionSignature("const baz = (x, y) => x*y;", "baz").lang, "js");
  assert.equal(findFunctionSignature("no such thing here", "missing"), null);
});

test("extractFencedCode: pulls the first code block, else the text", () => {
  assert.equal(extractFencedCode("blah\n```python\ndef f(): return 1\n```\nmore"), "def f(): return 1");
  assert.equal(extractFencedCode("def f(): return 2"), "def f(): return 2");
});

test("parseRunnerOutput: parses the JSON matrix aligned to inputs", () => {
  const rows = parseRunnerOutput('noise\n[[{"value":1},{"value":1}],[{"value":0},{"error":"X"}]]\n', [[1], [0]]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { input: [1], outputs: [{ value: 1 }, { value: 1 }] });
  assert.deepEqual(rows[1].outputs, [{ value: 0 }, { error: "X" }]);
  assert.deepEqual(parseRunnerOutput("not json", [[1]]), []);
});

test("buildRunnerScript (js): a real node round-trip flags the divergent implementation", () => {
  const impls = [
    "function clamp(n){ return n < 0 ? 0 : n; }", // correct
    "function clamp(n){ return n <= 0 ? 0 : n; }", // agrees except boundary... same here
    "function clamp(n){ return Math.abs(n); }" // DIVERGES on negatives
  ];
  const inputs = [[0], [-1], [5], [-3]];
  const { cmd, ext, script } = buildRunnerScript("js", "clamp", impls, inputs);
  assert.equal(cmd, "node");
  const tmp = path.join(os.tmpdir(), `mm-test-${process.pid}.${ext}`);
  fs.writeFileSync(tmp, script);
  try {
    const stdout = execFileSync("node", [tmp], { encoding: "utf8" });
    const results = parseRunnerOutput(stdout, inputs);
    const div = metamorphicDivergence(results, impls.length);
    // impl #2 (Math.abs) diverges on the negative inputs (-1, -3): it returns 1/3 vs the majority 0
    assert.ok(div.diverging.length >= 2, "the negative inputs expose the divergence");
    assert.equal(div.minorityCount[2], div.diverging.length, "impl #2 is the minority on every diverging input");
    assert.match(summarizeMetamorphic(div, { fn: "clamp" }), /implementations of clamp DISAGREE/);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
});
