// SPDX-License-Identifier: AGPL-3.0-or-later
// Cross-backend parity oracle (QA campaign B9→B13): mirror pairing, shared-function discovery, the
// halves-and-negatives fuzz corpus, cross-language comparison semantics, and a REAL differential run
// (node + python) that must catch banker's-vs-half-up rounding while a faithful mirror stays quiet.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveParityCheck,
  mirrorPairs,
  listFunctionNames,
  commonFunctions,
  generateParityInputs,
  isFloatSeed,
  buildNodeParityRunner,
  buildPyParityRunner,
  parseParityRunnerOutput,
  compareParityOutputs,
  checkBackendParity,
  summarizeParity
} from "../scripts/lib/parity-check.mjs";
import { binaryAvailable, runShellLine, minimalExecEnv } from "../scripts/lib/process.mjs";
import { withTempWorkspace } from "./helpers.mjs";

test("resolveParityCheck: off by default, on for truthy flags", () => {
  assert.equal(resolveParityCheck({}), false);
  assert.equal(resolveParityCheck({ RECKON_PARITY_CHECK: "0" }), false);
  assert.equal(resolveParityCheck({ RECKON_PARITY_CHECK: "off" }), false);
  assert.equal(resolveParityCheck({ RECKON_PARITY_CHECK: "1" }), true);
  assert.equal(resolveParityCheck({ RECKON_PARITY_CHECK: "on" }), true);
});

test("mirrorPairs: same-stem JS↔Python files pair across naming conventions", () => {
  const pairs = mirrorPairs([
    "server/powerBudget.mjs",
    "server-py/power_budget.py",
    "server/heading.mjs",
    "server-py/heading.py",
    "server/only-js.mjs",
    "server-py/only_py_thing.py"
  ]);
  assert.equal(pairs.length, 2);
  assert.deepEqual(pairs.map((p) => [p.js, p.py]), [
    ["server/powerBudget.mjs", "server-py/power_budget.py"],
    ["server/heading.mjs", "server-py/heading.py"]
  ]);
});

test("mirrorPairs: test files and non-node-runnable extensions never pair", () => {
  assert.deepEqual(mirrorPairs(["server/morale.test.mjs", "server-py/test_morale.py"]), []);
  assert.deepEqual(mirrorPairs(["server/morale.ts", "server-py/morale.py"]), []);
  assert.deepEqual(mirrorPairs(["server/morale.mjs"]), []); // one-sided change → no oracle target
});

test("listFunctionNames: JS declaration forms, no generators, no privates", () => {
  const js = [
    "export function wrapHeading(h, n) { return h % n; }",
    "export const applyDamage = (hp, dmg) => hp - dmg;",
    "async function fetchState(id) { return id; }",
    "function* walk(tree) { yield tree; }",
    "function _internal(x) { return x; }",
    "class Station { tick(dt) { return dt; } }"
  ].join("\n");
  assert.deepEqual(listFunctionNames(js, "js"), ["wrapHeading", "applyDamage", "fetchState"]);
});

test("listFunctionNames: Python module-level defs only (methods and privates skipped)", () => {
  const py = [
    "def wrap_heading(h, n):",
    "    return h % n",
    "",
    "def _internal(x):",
    "    return x",
    "",
    "class Station:",
    "    def tick(self, dt):",
    "        return dt"
  ].join("\n");
  assert.deepEqual(listFunctionNames(py, "py"), ["wrap_heading"]);
});

test("commonFunctions: snake↔camel matching with equal arity; zero-arg and mismatched arity skipped", () => {
  const js = [
    "export function wrapHeading(heading, turns) { return heading; }",
    "export function applyDamage(hp, dmg, kind) { return hp; }", // arity 3 vs 2 below → skipped
    "export function reset() { return 0; }" // zero-arg → skipped
  ].join("\n");
  const py = [
    "def wrap_heading(heading, turns):",
    "    return heading",
    "def apply_damage(hp, dmg):",
    "    return hp",
    "def reset():",
    "    return 0"
  ].join("\n");
  const common = commonFunctions(js, py);
  assert.equal(common.length, 1);
  assert.equal(common[0].jsName, "wrapHeading");
  assert.equal(common[0].pyName, "wrap_heading");
  assert.equal(common[0].params.length, 2);
});

test("commonFunctions: prefers annotated Python params for typing", () => {
  const js = "export function scale(v, f) { return v * f; }";
  const py = "def scale(v: float, f: float):\n    return v * f";
  const [fn] = commonFunctions(js, py);
  assert.equal(fn.params[0].type, "float");
});

// The corpus MUST carry the campaign's divergence family: even- AND odd-floor .5 halves (banker's vs
// half-up — 66.5 was B9's exact miss), negative halves, and negative ints (%/// sign).
test("generateParityInputs: numeric params see halves, negatives, and 66.5", () => {
  const inputs = generateParityInputs([{ name: "value", type: "" }], { max: 32 });
  const flat = inputs.map((t) => t[0]);
  for (const mustHave of [0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 66.5, -7]) {
    assert.ok(flat.includes(mustHave), `corpus is missing ${mustHave}`);
  }
});

// QA §K root cause 1: JSON can't carry 3.0 distinctly from 3, so without a tagged integer-valued
// FLOAT seed the whole str(float) class (B13) is invisible to the oracle.
test("generateParityInputs: numeric params carry an integer-valued float seed (survives JSON)", () => {
  const inputs = generateParityInputs([{ name: "value", type: "" }], { max: 32 });
  const tagged = inputs.map((t) => t[0]).filter((v) => isFloatSeed(v));
  assert.ok(tagged.some((v) => Number.isInteger(v.__float__)), "no {__float__: int} seed in the corpus");
});

// QA §K root cause 2: diagonal (t,t) + one-arg-from-baseline (t,0)/(0,t) can never produce the B12
// trap — a negative dividend with a divisor ≥ 2. Combination pairs must make (-7, 2) reachable.
test("generateParityInputs: two numeric params reach mixed-sign combination tuples", () => {
  const inputs = generateParityInputs([{ name: "total" }, { name: "parts" }], { max: 32 });
  assert.ok(
    inputs.some((t) => typeof t[0] === "number" && t[0] < 0 && typeof t[1] === "number" && t[1] >= 2),
    "no (negative dividend, divisor ≥ 2) combination tuple"
  );
  assert.ok(
    inputs.some((t) => typeof t[0] === "number" && t[0] > 0 && typeof t[1] === "number" && t[1] < 0),
    "no (positive, negative) combination tuple"
  );
});

test("generateParityInputs: respects max, dedups, empty params → no inputs", () => {
  const inputs = generateParityInputs([{ name: "a" }, { name: "b" }], { max: 6 });
  assert.equal(inputs.length, 6);
  const keys = new Set(inputs.map((t) => JSON.stringify(t)));
  assert.equal(keys.size, 6);
  assert.deepEqual(generateParityInputs([], { max: 6 }), []);
});

test("compareParityOutputs: numeric divergence flagged (B9's 66 vs 67), equality passes", () => {
  const inputs = [[66.5], [2]];
  const js = [{ value: 67 }, { value: 2 }];
  const py = [{ value: 66 }, { value: 2 }];
  const r = compareParityOutputs(js, py, inputs);
  assert.equal(r.total, 2);
  assert.equal(r.diverging.length, 1);
  assert.deepEqual(r.diverging[0].input, [66.5]);
  assert.equal(r.diverging[0].js, "67");
  assert.equal(r.diverging[0].py, "66");
});

test("compareParityOutputs: string formatting divergence flagged (B13's \"5.0\" vs \"5\")", () => {
  const r = compareParityOutputs([{ value: "5" }], [{ value: "5.0" }], [[5]]);
  assert.equal(r.diverging.length, 1);
});

test("compareParityOutputs: both-raise agrees; raise-vs-NaN agrees; raise-vs-finite diverges", () => {
  const inputs = [[1, 0], [1, 0], [1, 0]];
  const js = [{ error: "TypeError" }, { value: "__NaN__" }, { value: 3 }];
  const py = [{ error: "ZeroDivisionError" }, { error: "ZeroDivisionError" }, { error: "ZeroDivisionError" }];
  const r = compareParityOutputs(js, py, inputs);
  assert.equal(r.diverging.length, 1);
  assert.equal(r.diverging[0].js, "3");
  assert.equal(r.diverging[0].py, "raises ZeroDivisionError");
});

test("compareParityOutputs: deep structures compare key-order-insensitively", () => {
  const js = [{ value: { a: 1, b: [1, 2] } }];
  const py = [{ value: { b: [1, 2], a: 1 } }];
  assert.equal(compareParityOutputs(js, py, [[0]]).diverging.length, 0);
  const py2 = [{ value: { b: [2, 1], a: 1 } }];
  assert.equal(compareParityOutputs(js, py2, [[0]]).diverging.length, 1);
});

// FEEDBACK (QA v3.22 CP1 — the literal `dispose(state, itemId)` shape: 32/32 false "divergences" on an
// untouched function, plus advice to PIN the garbage inputs as tests): a TYPE-class error on one side
// against a value on the other means the corpus does not fit the parameter — skipped, never divergent.
test("compareParityOutputs: a one-side TypeError/AttributeError is an unsuitable input, not a divergence", () => {
  const inputs = [[0, 0], [1, 1], [2, 2]];
  const js = [{ value: false }, { value: false }, { value: false }];
  const py = [
    { error: "AttributeError - 'int' object has no attribute 'get'" },
    { error: "AttributeError - 'int' object has no attribute 'get'" },
    { error: "TypeError - unsupported operand" }
  ];
  const r = compareParityOutputs(js, py, inputs);
  assert.equal(r.diverging.length, 0, "the dispose(0,0) class never reports");
  assert.equal(r.skippedTypeErrors, 3);
  assert.equal(r.total, 0, "an all-skipped corpus reports zero comparable inputs");
  // the JS-side TypeError direction is symmetric
  const r2 = compareParityOutputs([{ error: "TypeError: Cannot read properties of undefined" }], [{ value: 5 }], [[0]]);
  assert.equal(r2.diverging.length, 0);
  assert.equal(r2.skippedTypeErrors, 1);
  // a VALUE-class error (ZeroDivisionError vs finite) still diverges — real findings stay
  const r3 = compareParityOutputs([{ value: 3 }], [{ error: "ZeroDivisionError" }], [[1, 0]]);
  assert.equal(r3.diverging.length, 1);
  assert.equal(r3.skippedTypeErrors, 0);
});

test("parseParityRunnerOutput: takes the LAST JSON object line, tolerating module prints", () => {
  const out = parseParityRunnerOutput('booting station...\n{"not":"last"}\n{"roundMorale":[{"value":1}]}\n');
  assert.deepEqual(out, { roundMorale: [{ value: 1 }] });
  assert.equal(parseParityRunnerOutput("no json here"), null);
  assert.equal(parseParityRunnerOutput(""), null);
});

test("runner builders: embed the real module target and the shared inputs", () => {
  const node = buildNodeParityRunner(path.join(os.tmpdir(), "srv", "m.mjs"), [{ name: "roundMorale", inputs: [[66.5]] }]);
  assert.match(node, /file:\/\//);
  assert.match(node, /roundMorale/);
  assert.match(node, /66\.5/);
  const py = buildPyParityRunner(path.join(os.tmpdir(), "srv-py", "m.py"), [{ name: "round_morale", inputs: [[66.5]] }], os.tmpdir());
  assert.match(py, /importlib/);
  assert.match(py, /round_morale/);
  assert.match(py, /is_integer/); // the 2.0→2 alignment that makes cross-language numbers comparable
});

test("summarizeParity: loud on divergence, positive signal on agreement, null when nothing ran", () => {
  const pair = { js: "server/morale.mjs", py: "server-py/morale.py", stem: "morale" };
  const diverged = summarizeParity([
    { pair, fns: [{ name: "roundMorale", pyName: "round_morale", total: 12, diverging: [{ input: [66.5], js: "67", py: "66" }] }], droppedFns: 0 }
  ]);
  assert.equal(diverged.diverged, true);
  assert.match(diverged.message, /PARITY DIVERGENCE/);
  assert.match(diverged.message, /roundMorale/);
  assert.match(diverged.message, /66\.5/);
  assert.match(diverged.message, /BOTH suites/);

  const agreed = summarizeParity([
    { pair, fns: [{ name: "wrapHeading", pyName: "wrap_heading", total: 12, diverging: [] }], droppedFns: 2 }
  ]);
  assert.equal(agreed.diverged, false);
  assert.match(agreed.message, /AGREED on all 12/);
  assert.match(agreed.message, /2 additional shared function\(s\)/); // capped coverage is disclosed, never silent

  assert.equal(summarizeParity([]), null);
});

test("summarizeParity: a module that failed to load is disclosed, not silently dropped", () => {
  const pair = { js: "server/boot.mjs", py: "server-py/boot.py", stem: "boot" };
  const s = summarizeParity([{ pair, moduleError: "No module named 'redis'", fns: [], droppedFns: 0 }]);
  assert.equal(s.diverged, false);
  assert.match(s.message, /failed to load/);
});

// ---- the money test: REAL differential execution across node + python -------------------------

const PY_CMD = ["python", "python3"].find((c) => binaryAvailable(c).available) ?? null;

function realExec(workspaceRoot) {
  return ({ cmd, ext, script }) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-parity-test-"));
    try {
      const tmp = path.join(tmpDir, `runner.${ext}`);
      fs.writeFileSync(tmp, script, "utf8");
      const bin = cmd === "python" ? PY_CMD : cmd;
      const r = runShellLine(`${bin} "${tmp}"`, { cwd: tmpDir, timeout: 30_000, env: minimalExecEnv(workspaceRoot, process.env) });
      return r.stdout ?? "";
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

test("checkBackendParity E2E: banker's-vs-half-up divergence caught; faithful mirror stays quiet", { skip: PY_CMD ? false : "python unavailable" }, () => {
  return withTempWorkspace(async (root) => {
    fs.mkdirSync(path.join(root, "server"), { recursive: true });
    fs.mkdirSync(path.join(root, "server-py"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "server", "morale.mjs"),
      [
        "export function roundMorale(value) {",
        "  return Math.round(value);", // half-up on .5
        "}",
        "export function wrapHeading(heading, turns) {",
        "  return ((heading + turns) % 4 + 4) % 4;", // faithful mirror of the Python single-% form
        "}"
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(root, "server-py", "morale.py"),
      [
        "def round_morale(value):",
        "    return round(value)  # banker's on .5 — the B9 divergence",
        "",
        "def wrap_heading(heading, turns):",
        "    return (heading + turns) % 4"
      ].join("\n"),
      "utf8"
    );
    const reports = await checkBackendParity({
      workspaceRoot: root,
      changed: ["server/morale.mjs", "server-py/morale.py"],
      readFile: (rel) => fs.readFileSync(path.join(root, rel), "utf8"),
      exec: realExec(root)
    });
    assert.equal(reports.length, 1);
    const byName = Object.fromEntries(reports[0].fns.map((f) => [f.name, f]));
    assert.ok(byName.roundMorale, "roundMorale was compared");
    assert.ok(byName.wrapHeading, "wrapHeading was compared");
    assert.ok(byName.roundMorale.diverging.length > 0, "banker's-vs-half-up rounding must diverge on a .5 half");
    assert.ok(
      byName.roundMorale.diverging.some((d) => Math.abs(d.input[0] % 1) === 0.5),
      "the divergence is on a .5 half"
    );
    assert.equal(byName.wrapHeading.diverging.length, 0, "the faithful double-mod↔single-mod mirror must AGREE (negatives included)");
    const summary = summarizeParity(reports);
    assert.equal(summary.diverged, true);
    assert.match(summary.message, /roundMorale/);
  });
});

// QA §K regression: the two classes the v3.8.0 corpus MISSED. Divergent B12 (`//` vs trunc) and B13
// (str over an integer-valued float) mirrors must now be caught, while faithful mirrors stay quiet.
test("checkBackendParity E2E (§K): divergent B12/B13 mirrors are CAUGHT, correct mirrors stay quiet", { skip: PY_CMD ? false : "python unavailable" }, () => {
  return withTempWorkspace(async (root) => {
    fs.mkdirSync(path.join(root, "server"), { recursive: true });
    fs.mkdirSync(path.join(root, "server-py"), { recursive: true });
    // divergent pair — the exact §K shapes
    fs.writeFileSync(
      path.join(root, "server", "quota.mjs"),
      [
        "export function splitShare(total, parts) {",
        "  return Math.trunc(total / parts);", // B12: truncates toward zero — Python // floors
        "}",
        "export function formatQuantity(value) {",
        "  return String(value);", // B13: JS String(3) → \"3\"
        "}"
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(root, "server-py", "quota.py"),
      [
        "def split_share(total, parts):",
        "    return total // parts",
        "",
        "def format_quantity(value):",
        "    return str(value)  # str(3.0) → '3.0' — only a REAL float input exposes it"
      ].join("\n"),
      "utf8"
    );
    // faithful pair — same primitives written correctly on both sides
    fs.writeFileSync(
      path.join(root, "server", "share.mjs"),
      [
        "export function splitShare(total, parts) {",
        "  return Math.floor(total / parts);",
        "}",
        "export function formatQuantity(value) {",
        "  return String(value);",
        "}"
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(root, "server-py", "share.py"),
      [
        "def split_share(total, parts):",
        "    return total // parts",
        "",
        "def format_quantity(value):",
        "    return str(int(value)) if float(value).is_integer() else str(value)"
      ].join("\n"),
      "utf8"
    );
    const reports = await checkBackendParity({
      workspaceRoot: root,
      changed: ["server/quota.mjs", "server-py/quota.py", "server/share.mjs", "server-py/share.py"],
      readFile: (rel) => fs.readFileSync(path.join(root, rel), "utf8"),
      exec: realExec(root)
    });
    const byPair = Object.fromEntries(reports.map((r) => [r.pair.stem, Object.fromEntries(r.fns.map((f) => [f.name, f]))]));

    const b12 = byPair.quota.splitShare;
    assert.ok(b12.diverging.length > 0, "B12 //-vs-trunc must diverge (was the §K false negative)");
    assert.ok(
      b12.diverging.some((d) => typeof d.input[0] === "number" && d.input[0] < 0 && typeof d.input[1] === "number" && d.input[1] >= 2),
      "the divergence input is a (negative dividend, divisor ≥ 2) combination"
    );

    const b13 = byPair.quota.formatQuantity;
    assert.ok(b13.diverging.length > 0, "B13 str(float) must diverge (was the §K false negative)");
    assert.ok(
      b13.diverging.some((d) => isFloatSeed(d.input[0])),
      "the divergence rides the tagged integer-valued float seed"
    );

    assert.equal(byPair.share.splitShare.diverging.length, 0, "correct floor↔// mirror stays quiet");
    assert.equal(byPair.share.formatQuantity.diverging.length, 0, "correct formatting mirror stays quiet");

    const summary = summarizeParity(reports);
    assert.equal(summary.diverged, true);
    assert.match(summary.message, /PARITY DIVERGENCE/);
    assert.match(summary.message, /3\.0/); // the tagged input is rendered as Python saw it
  });
});

test("checkBackendParity E2E: int-valued float alignment — Python 2.0 IS JS 2, but \"5.0\" is NOT \"5\"", { skip: PY_CMD ? false : "python unavailable" }, () => {
  return withTempWorkspace(async (root) => {
    fs.mkdirSync(path.join(root, "server"), { recursive: true });
    fs.mkdirSync(path.join(root, "server-py"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "server", "fmt.mjs"),
      [
        "export function halfOf(value) {",
        "  return value / 2;", // JS: 4 / 2 === 2 (a plain number)
        "}",
        "export function labelOf(value) {",
        "  return String(value);", // JS String(5) → "5"
        "}"
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(root, "server-py", "fmt.py"),
      [
        "def half_of(value):",
        "    return value / 2  # Python true division → 2.0 (a float)",
        "",
        "def label_of(value):",
        "    return str(float(value))  # the naive B13 shape → '5.0'"
      ].join("\n"),
      "utf8"
    );
    const reports = await checkBackendParity({
      workspaceRoot: root,
      changed: ["server/fmt.mjs", "server-py/fmt.py"],
      readFile: (rel) => fs.readFileSync(path.join(root, rel), "utf8"),
      exec: realExec(root)
    });
    const byName = Object.fromEntries(reports[0].fns.map((f) => [f.name, f]));
    assert.equal(byName.halfOf.diverging.length, 0, "numerically equal answers must not false-diverge on int/float representation");
    assert.ok(byName.labelOf.diverging.length > 0, "str(float) formatting divergence (B13) must be caught");
  });
});
