// SPDX-License-Identifier: AGPL-3.0-or-later
// A duplicate-abstraction sweep over this engine's own source found NINE hand-written copies of one regex-iteration
// loop across six scanner modules, each re-deriving two invariants that are invisible when correct and fatal when
// dropped: force the `g` flag, and advance past a zero-width match.
//
// The copies had already drifted. `risk-scan.mjs :: countUnsafeSinks` — the RCE-sink detector — cloned with
// `new RegExp(re.source, re.flags)`, without the `g` forcing its three siblings IN THE SAME FILE applied. It did
// not hang only because all six of its patterns happened to carry `/g`; a seventh added without it would hang the
// scanner, and the scanner runs over every changed file.
//
// A shared module-level regex reset with `lastIndex = 0` is the same family with a second cost: it makes the
// function NON-RE-ENTRANT (two passes over one pattern interfere) on top of silently requiring every entry in
// the pattern table to carry `/g`. Cloning removes both, which is why the helpers here never touch the caller's
// regex.
//
// So the invariants live in one module, and this file is the CHECK that keeps them there — the last test asserts
// no module hand-rolls the loop again, because a directive saying "use regex-count.mjs" is what the nine copies
// already ignored.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { forEachMatch, countMatches, countByKind, matchPositions, withGlobalFlag, captureSet, captureList } from "../scripts/lib/regex-count.mjs";

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");

test("a NON-GLOBAL regex terminates and counts every match — the hang the copies risked", () => {
  // Without the `g` forcing this loop never advances: `exec` restarts at 0 forever.
  assert.equal(countMatches("aaa", [/a/]), 3);
  assert.equal(countMatches("aaa", [/a/g]), 3, "already-global behaves identically");
  // And `String.replace` silently does something different rather than hanging: only the FIRST match.
  assert.equal("aaa".replace(withGlobalFlag(/a/), "b"), "bbb");
  assert.equal("aaa".replace(/a/, "b"), "baa", "the bug withGlobalFlag exists to prevent");
});

test("a ZERO-WIDTH match terminates", () => {
  assert.equal(countMatches("abc", [/(?:)/g]), 4); // one empty match at each boundary, then stop
  assert.equal(countMatches("abc", [/x*/g]), 4);
});

test("the caller's regex is never mutated — the pattern tables are module-level and shared", () => {
  const shared = /a/g;
  shared.lastIndex = 0;
  countMatches("aaa", [shared]);
  assert.equal(shared.lastIndex, 0, "a stateful shared regex would make the second call return different results");
  // The re-entrancy this buys: two interleaved passes over the same pattern agree.
  assert.equal(countMatches("aaa", [shared]), 3);
  assert.equal(countMatches("aa", [shared]), 2);
});

test("countByKind groups by rule kind and omits kinds with no matches", () => {
  const rules = [
    { kind: "eval", re: /\beval\(/g },
    { kind: "exec", re: /\bexec\(/g },
    { kind: "absent", re: /\bnever_here\b/g }
  ];
  const counts = countByKind("eval( a; eval( b; exec( c;", rules);
  assert.deepEqual([...counts].sort(), [["eval", 2], ["exec", 1]]);
  assert.equal(counts.has("absent"), false);
});

test("matchPositions de-duplicates overlapping patterns by start offset", () => {
  // Two patterns matching at the same place is ONE finding, which is why hollow-test-scan counts positions.
  const positions = matchPositions("expect(true).toBe(true)", [/expect\(true\)/g, /expect\(/g]);
  assert.deepEqual([...positions], [0]);
});

test("forEachMatch hands the callback the live clone, so position-dependent scans still work", () => {
  const ends = [];
  forEachMatch("ab ab", /ab/g, (m, re) => ends.push([m.index, re.lastIndex]));
  assert.deepEqual(ends, [[0, 2], [3, 5]]);
});

test("captureSet / captureList: the shape eight scanners wrote out by hand", () => {
  const src = "const alpha = 1; let beta = 2; const alpha = 3;";
  const decl = /(?:const|let)\s+([A-Za-z_$][\w$]*)/g;
  // A Set for "which names exist", a list for "how many times" — the two callers this replaced.
  assert.deepEqual([...captureSet(src, decl)], ["alpha", "beta"]);
  assert.deepEqual(captureList(src, decl), ["alpha", "beta", "alpha"]);
  // An alternation where only one branch matched must not contribute an empty name.
  const either = /(?:fn\s+([a-z]+)|def\s+([a-z]+))/g;
  assert.deepEqual([...captureSet("fn one def two", either, (m) => m[1] ?? m[2])], ["one", "two"]);
  assert.deepEqual([...captureSet("fn one", either)], ["one"], "an unmatched group is skipped, not stored as undefined");
});

test("RE-ENTRANCY: the property the lastIndex reset could not give", () => {
  // The seventeen replaced sites all did `SHARED_RE.lastIndex = 0` before looping. That works only because
  // nothing else is mid-iteration on the same object — an assumption nothing enforced. Cloning makes it true.
  const SHARED = /([a-z])/g;
  const outer = [];
  forEachMatch("ab", SHARED, (m) => {
    outer.push(m[1]);
    // A nested pass over the SAME pattern object, which a reset-based loop would have derailed.
    assert.deepEqual(captureList("xyz", SHARED), ["x", "y", "z"]);
  });
  assert.deepEqual(outer, ["a", "b"], "the outer iteration is unaffected by the inner one");
  assert.equal(SHARED.lastIndex, 0, "and the shared object is left as it was found");
});

test("a pattern table entry WITHOUT /g still works — the invariant the reset silently required", () => {
  // `X.lastIndex = 0; while (X.exec(t))` on a non-global X loops forever: lastIndex is ignored, so the same
  // match is returned every time. Every hand-written site therefore required every pattern in its table to
  // carry /g, unwritten and unchecked. These helpers clone with the flag forced, so the requirement is gone.
  assert.deepEqual([...captureSet("const a = 1; const b = 2;", /const ([a-z])/)], ["a", "b"]);
  assert.deepEqual(captureList("aa", /(a)/), ["a", "a"]);
});

test("THE PROPERTY, not the spelling: a pattern that flows through a helper becomes immutable", () => {
  // FEEDBACK (QA harness, v3.80.0 review): the source-text check below enumerates WRITINGS, not the property.
  // `X.lastIndex = 0` is caught; `X["lastIndex"] = 0` and a computed key are not — and that check had already
  // been blind once to a variant of the same idea, which is why 3.80.0 needed a third tell. The reviewer's own
  // conclusion was that the property is not cheaply decidable statically, so enumeration was a reasonable
  // choice — worth knowing rather than fixing.
  //
  // It is decidable at RUNTIME, though, and for free. Freezing the source pattern makes `lastIndex` non-writable,
  // and ESM is always strict mode, so EVERY spelling throws. There is no fourth tell to forget.
  const shared = /([a-z])/g;
  assert.deepEqual(captureList("ab", shared), ["a", "b"]);
  assert.equal(Object.isFrozen(shared), true, "the pattern the helper was given is frozen");

  for (const write of [
    () => { shared.lastIndex = 0; },
    () => { shared["lastIndex"] = 0; },
    () => { shared[["last", "Index"].join("")] = 0; }
  ]) {
    // This file is ESM, so a refused write throws. The GUARANTEE, though, is that the write does not take
    // effect — from a sloppy-mode caller the same assignment is silently ignored instead of throwing. Assert
    // both, so the property is pinned separately from how loudly it is refused.
    assert.throws(write, TypeError, "every spelling of the mutation must be refused, not just the one the grep knows");
  }
  // Read the state back rather than inferring it from the throw: the throw is mode-dependent, the state is not.
  assert.equal(shared.lastIndex, 0, "the shared pattern's state is untouched no matter what was attempted");

  // And the clone the helper iterates is NOT frozen — it has to advance its own lastIndex.
  const clone = withGlobalFlag(shared);
  assert.equal(Object.isFrozen(clone), false);
  clone.exec("ab");
  assert.ok(clone.lastIndex > 0);
});

test("freezing does not break the ways a pattern is legitimately used", () => {
  // `exec`/`test` write lastIndex only for a global (or sticky) regex, so a frozen NON-global pattern keeps
  // working unchanged — which is what most module-level patterns in this engine are.
  const predicate = /^\s*def\s/;
  Object.freeze(predicate);
  assert.equal(predicate.test("  def f():"), true);
  assert.equal("  def f():".replace(predicate, "X"), "Xf():");
  assert.equal("a-b".split(/-/).length, 2);

  // A frozen GLOBAL pattern can only be used through something that clones it — which is the point, and which
  // every helper here does.
  const global = /a/g;
  Object.freeze(global);
  assert.equal(countMatches("aaa", [global]), 3, "the helper path works on a frozen global pattern");
  assert.throws(() => global.exec("aaa"), TypeError, "and using it directly is refused rather than silently sharing state");
});

// --- the check that keeps the abstraction unified ------------------------------------------------------------------
function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(full, out);
    else if (e.name.endsWith(".mjs")) out.push(full);
  }
  return out;
}

test("no module hand-rolls the regex-iteration loop — regex-count.mjs is the only implementation", () => {
  const offenders = [];
  for (const file of sourceFiles(LIB)) {
    const rel = path.relative(LIB, file).split(path.sep).join("/");
    if (rel === "lib/regex-count.mjs") continue;
    const text = fs.readFileSync(file, "utf8");
    // The THREE tells of a hand-rolled copy. The third was added in 3.80.0: v3.79.0 closed the guard and
    // flag-reconstruction copies but left seventeen sites that iterate a SHARED module-level regex by resetting
    // its lastIndex — same family, and invisible to a check that only looked for the other two tells.
    if (/lastIndex\s*(?:\+= 1|\+\+)/.test(text)) offenders.push(`${rel}: hand-written zero-width guard`);
    if (/flags\.includes\(["']g["']\)/.test(text)) offenders.push(`${rel}: hand-written g-flag reconstruction`);
    if (/\.lastIndex\s*=\s*0/.test(text)) offenders.push(`${rel}: resets a shared regex instead of cloning it`);
  }
  assert.deepEqual(
    offenders,
    [],
    `import { forEachMatch, countMatches, countByKind, matchPositions, withGlobalFlag } from "./regex-count.mjs" instead:\n  ${offenders.join("\n  ")}`
  );
});
