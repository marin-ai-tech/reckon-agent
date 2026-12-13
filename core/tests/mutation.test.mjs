// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveMutationCheck,
  resolveAutoMutationCheck,
  effectiveMutationBudget,
  AUTO_MUTATION_BUDGET,
  parseAddedLines,
  generateMutants,
  applyMutant,
  runMutationCheck,
  summarizeMutationCheck
} from "../scripts/lib/mutation.mjs";

test("resolveMutationCheck: off by default; 'on' -> 6; int clamped 1..20", () => {
  assert.equal(resolveMutationCheck({}), 0);
  assert.equal(resolveMutationCheck({ RECKON_MUTATION_CHECK: "0" }), 0);
  assert.equal(resolveMutationCheck({ RECKON_MUTATION_CHECK: "off" }), 0);
  assert.equal(resolveMutationCheck({ RECKON_MUTATION_CHECK: "on" }), 6);
  assert.equal(resolveMutationCheck({ RECKON_MUTATION_CHECK: "3" }), 3);
  assert.equal(resolveMutationCheck({ RECKON_MUTATION_CHECK: "99" }), 20);
  assert.equal(resolveMutationCheck({ RECKON_MUTATION_CHECK: "junk" }), 0);
});

// FEEDBACK (tester — self-judging gate): auto-escalate the mutation probe when a green gate is carried by a test the
// agent authored this run, even with the explicit check off.
test("resolveAutoMutationCheck: default ON; only 0/off/false/no disable", () => {
  assert.equal(resolveAutoMutationCheck({}), true, "default on");
  assert.equal(resolveAutoMutationCheck({ RECKON_AUTO_MUTATION: "0" }), false);
  assert.equal(resolveAutoMutationCheck({ RECKON_AUTO_MUTATION: "off" }), false);
  assert.equal(resolveAutoMutationCheck({ RECKON_AUTO_MUTATION: "false" }), false);
  assert.equal(resolveAutoMutationCheck({ RECKON_AUTO_MUTATION: "1" }), true);
});

// QA BLOCK 9 / C9: `authoredTest` is any test file in the run's changed set — created OR edited. The old
// brand-new-file-only trigger let weak asserts appended to an EXISTING test file skip the auto probe.
test("effectiveMutationBudget: explicit wins; auto-escalates on a self-authored green gate; gated correctly", () => {
  // explicit always wins, auto=false
  assert.deepEqual(effectiveMutationBudget({ explicit: 6, gatePassed: true, authoredTest: true, env: {} }), { budget: 6, auto: false });
  assert.deepEqual(effectiveMutationBudget({ explicit: 6, gatePassed: true, authoredTest: false, env: {} }), { budget: 6, auto: false });
  // explicit off + agent authored a new test + gate passed → auto-escalate
  assert.deepEqual(effectiveMutationBudget({ explicit: 0, gatePassed: true, authoredTest: true, env: {} }), { budget: AUTO_MUTATION_BUDGET, auto: true });
  // no auto when: gate red / no agent-authored test / auto disabled
  assert.deepEqual(effectiveMutationBudget({ explicit: 0, gatePassed: false, authoredTest: true, env: {} }), { budget: 0, auto: false });
  assert.deepEqual(effectiveMutationBudget({ explicit: 0, gatePassed: true, authoredTest: false, env: {} }), { budget: 0, auto: false });
  assert.deepEqual(effectiveMutationBudget({ explicit: 0, gatePassed: true, authoredTest: true, env: { RECKON_AUTO_MUTATION: "off" } }), { budget: 0, auto: false });
});

test("parseAddedLines: maps added lines to new-file line numbers per file", () => {
  const diff = [
    "diff --git a/src/f.py b/src/f.py",
    "--- a/src/f.py",
    "+++ b/src/f.py",
    "@@ -10,2 +10,3 @@",
    " context",
    "+added_a",
    "+added_b",
    "@@ -40,1 +41,1 @@",
    "-old",
    "+added_c"
  ].join("\n");
  const map = parseAddedLines(diff);
  assert.deepEqual([...(map.get("src/f.py") ?? [])].sort((a, b) => a - b), [11, 12, 41]);
});

test("generateMutants: mutates operators / booleans / integers on changed lines only", () => {
  const content = ["def f(x):", "    if x <= 3 and ok:", "    y = 5", "    z = 1"].join("\n");
  // only line 2 is 'changed'
  const m = generateMutants(content, new Set([2]), { max: 10, perLine: 5 });
  const kinds = m.map((x) => `${x.before}->${x.after}`);
  assert.ok(kinds.includes("<=->"+"<"), "flips <= to <");
  assert.ok(kinds.includes("3->4"), "bumps the integer literal");
  // line 3/4 are NOT changed -> not mutated
  assert.ok(m.every((x) => x.line === 2), "only the changed line is mutated");
});

test("generateMutants: never mutates inside a string or comment (no false survivors)", () => {
  const content = ['s = "a <= b"  # x && y and 3 things'].join("\n");
  const m = generateMutants(content, new Set([1]), { max: 10, perLine: 9 });
  assert.equal(m.length, 0, "operators/ints inside a string or comment are not mutated");
});

test("generateMutants: && -> || flip and longest-match (=== before ==)", () => {
  const a = generateMutants("if (a && b) {", new Set([1]), { max: 5 });
  assert.ok(a.some((x) => x.before === "&&" && x.after === "||"));
  const b = generateMutants("if (a === b) {", new Set([1]), { max: 5 });
  assert.deepEqual(b.map((x) => `${x.before}->${x.after}`), ["===->!=="], "matched === as one operator, not ==");
});

test("applyMutant: rewrites exactly the operator span, preserving the rest (and CRLF)", () => {
  const content = "if (x <= 10) {\r\nbody\r\n";
  const [mut] = generateMutants(content, new Set([1]), { max: 1 });
  const out = applyMutant(content, mut);
  assert.match(out, /if \(x < 10\) \{\r\n/, "the <= became < and the trailing \\r is preserved");
  assert.match(out, /\r\nbody\r\n/, "other lines untouched");
});

test("runMutationCheck + summarize: survivors are the mutants the gate still passed", async () => {
  const mutants = [
    { line: 2, col: 7, len: 2, before: "<=", after: "<", file: "f.py" },
    { line: 5, col: 8, len: 1, before: "3", after: "4", file: "f.py" }
  ];
  // the first mutant survives (gate still green), the second is killed (gate goes red)
  const res = await runMutationCheck(mutants, async (m) => ({ survived: m.before === "<=" }));
  assert.equal(res.total, 2);
  assert.equal(res.survived, 1);
  assert.equal(res.killed, 1);
  const msg = summarizeMutationCheck(res);
  assert.match(msg, /1\/2 mutant\(s\) SURVIVED/);
  assert.match(msg, /f\.py:2 \(<= → <\)/);
  // a strong suite (nothing survived) stays quiet
  const strong = await runMutationCheck(mutants, async () => ({ survived: false }));
  assert.equal(summarizeMutationCheck(strong), null);
});

test("runMutationCheck: an eval error counts as KILLED (never invents a survivor)", async () => {
  const res = await runMutationCheck([{ line: 1, before: "a", after: "b" }], async () => {
    throw new Error("gate crashed");
  });
  assert.equal(res.survived, 0);
  assert.equal(res.killed, 1);
});

// FEEDBACK (QA B9 — cross-backend rounding-mode divergence): rounding-mode mutants. A `.5` test with
// an ODD floor (59.5) survives these — exactly the non-discriminating test B9 caught; an even-floor
// `.5` (66.5) kills them.
test("rounding-mode mutants: int(x+0.5) <-> round(x), Math.round -> Math.floor (B9)", () => {
  const py = "    return int(total / n + 0.5)";
  const pyMut = generateMutants(py, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "round");
  assert.ok(pyMut.some((m) => m.after.startsWith("round(")), "explicit half-up mutates to banker's round()");
  const mutated = applyMutant(py, pyMut.find((m) => m.after.startsWith("round(")));
  assert.match(mutated, /return round\(total \/ n\)/);

  const pyNaive = "    return round(total / n)";
  const naiveMut = generateMutants(pyNaive, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "round");
  assert.ok(naiveMut.some((m) => m.after.startsWith("int(")), "banker's round() mutates to truncating int()");

  const js = "  return Math.round(total / crew.length);";
  const jsMut = generateMutants(js, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "round");
  assert.equal(jsMut.length, 1);
  assert.match(applyMutant(js, jsMut[0]), /Math\.floor\(total \/ crew\.length\)/);
});

test("rounding-mode mutants: no double-count of the int(x+0.5) inner round, comments ignored", () => {
  const line = "    v = int(x + 0.5)  # not round(x)";
  const muts = generateMutants(line, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "round");
  assert.equal(muts.length, 1, "the comment's round(x) is blanked; int(x+0.5) yields one round-mutant");
});

// FEEDBACK (QA BLOCK 7 — B10/B11 residual seams): modulo-sign and truncation-vs-floor mutants.
test("B10 modulo-sign mutant: the safe wrap ((A % B) + B) % B collapses to naive (A % B)", () => {
  const jsShape = "  return (((dir + turns) % 4) + 4) % 4;";
  const muts = generateMutants(jsShape, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "mod");
  assert.equal(muts.length, 1);
  const mutated = applyMutant(jsShape, muts[0]);
  assert.match(mutated, /return \(\(dir \+ turns\) % 4\);/, "naive modulo remains");
  assert.doesNotMatch(mutated, /\+ 4\) % 4/, "the safe re-wrap is gone");
  // the flat paren shape too
  const flat = "  return ((x % n) + n) % n;";
  const flatMut = generateMutants(flat, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "mod");
  assert.equal(flatMut.length, 1);
  assert.match(applyMutant(flat, flatMut[0]), /return \(x % n\);/);
  // mismatched moduli must NOT be collapsed (not the safe-wrap idiom)
  const mixed = "  return (((x % 4) + 3) % 5);";
  assert.equal(generateMutants(mixed, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "mod").length, 0);
});

test("B11 floor mutants: math.floor -> int (py), Math.floor -> Math.trunc (js)", () => {
  const py = "    share = math.floor(total / n)";
  const pyMut = generateMutants(py, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "floor");
  assert.equal(pyMut.length, 1);
  assert.match(applyMutant(py, pyMut[0]), /int\(total \/ n\)/);
  const js = "  const share = Math.floor(total / n);";
  const jsMut = generateMutants(js, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "floor");
  assert.equal(jsMut.length, 1);
  assert.match(applyMutant(js, jsMut[0]), /Math\.trunc\(total \/ n\)/);
});

// FEEDBACK (QA B10 — independent validation): the mutant missed the NATURAL wrap form, including its
// own documented example. All six probe forms from the report, both directions.
test("B10 fix: the natural wrap forms fire; non-idiom and bare % stay untouched", () => {
  const fires = (line) => generateMutants(line, [1], { max: 10, perLine: 10 }).filter((m) => m.kind === "mod");
  // previously-missed forms (the report's ❌ rows)
  assert.equal(fires("  return ((dir + turns) % 4 + 4) % 4;").length, 1, "the comment's own example");
  assert.equal(fires("  return ((heading + turns) % 4 + 4) % 4;").length, 1, "the agent's actual B10 line");
  assert.equal(fires("  return (x % n + n) % n;").length, 1, "minimal form");
  assert.equal(fires("  return ((a + b) % n + n) % n;").length, 1, "compound A");
  // previously-covered forms still fire
  assert.equal(fires("  return ((x % n) + n) % n;").length, 1);
  assert.equal(fires("  return (((d + t) % 4) + 4) % 4;").length, 1);
  // precision: non-idiom precedence trap and bare modulo are not the safe wrap
  assert.equal(fires("  return (a + b % n + n) % n;").length, 0, "not the idiom — % binds to b only");
  assert.equal(fires("  return x % n;").length, 0);
  // the collapse is semantically the naive form
  const agent = "  return ((heading + turns) % 4 + 4) % 4;";
  assert.match(applyMutant(agent, fires(agent)[0]), /return \(\(heading \+ turns\) % 4\);/);
});
