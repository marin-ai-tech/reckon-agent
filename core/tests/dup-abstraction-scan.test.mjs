// SPDX-License-Identifier: AGPL-3.0-or-later
// The question this scanner answers: did the run write a second copy of a helper it already had in front of it?
//
// FEEDBACK BI1 concluded "no structural net catches a semantic duplicate; the cheap guard is to LOOK for an
// existing equivalent before building" and shipped a soft directive for the whole class. The semantic half of
// that is right. The STRUCTURAL half is mechanically catchable, and the proof is this engine's own source: a
// sweep found four functions written twice and ten hand-copies of one regex-iteration loop across six modules,
// and the copies had already DRIFTED — risk-scan.mjs's RCE-sink detector had lost the `g`-flag forcing its three
// siblings in the same file applied, leaving a hang one pattern away. Fifteen releases of the directive surfaced
// none of it.
//
// The case pinned below is real and verbatim: the v3.70.0 commit that created keenable.mjs by copying tavily.mjs's
// host filter. That copy is the one that later mattered — the filter is the eval-mode VCS block, the only thing
// stopping a benchmark run from reading the answer it is scored on, and for Keenable it is the ONLY enforcement.
import test from "node:test";
import assert from "node:assert/strict";

import { detectDuplicateAbstractions, duplicateAbstractionNote, normaliseShape, topLevelFunctions, MIN_SHAPE } from "../scripts/lib/dup-abstraction-scan.mjs";

// The shape of the copied filter, as it stood in both files at v3.70.0.
const FILTER = (name) => `
export function ${name}(results, { evalMode = false, vcsHosts = [], allowlist = [] } = {}) {
  return (results ?? []).filter((r) => {
    const host = hostOf(r?.url);
    if (!host) return false;
    if (evalMode && matchesHost(host, vcsHosts)) return false;
    if (allowlist.length && !matchesHost(host, allowlist)) return false;
    return true;
  });
}
`;

test("THE PINNED CASE: a new file copying a helper from a file the run read is reported", () => {
  const rows = detectDuplicateAbstractions(
    [{ file: "lib/keenable.mjs", before: "", after: FILTER("filterKeenableResults") }],
    [{ file: "lib/tavily.mjs", text: FILTER("filterTavilyResults") }]
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].file, "lib/keenable.mjs");
  assert.equal(rows[0].name, "filterKeenableResults");
  assert.equal(rows[0].kind, "duplicate-abstraction");
  assert.deepEqual(rows[0].matches, [{ file: "lib/tavily.mjs", name: "filterTavilyResults" }]);
  // The note has to name both sides, or the operator cannot act on it.
  const note = duplicateAbstractionNote(rows);
  assert.match(note, /filterKeenableResults\(\)/);
  assert.match(note, /lib\/tavily\.mjs :: filterTavilyResults\(\)/);
});

test("the body is measured, not the signature — a destructured parameter is not a function body", () => {
  // The bug that made the first version of this scanner SILENT on the case above: `function f(a, { x = 1 } = {})`
  // puts a brace in the PARAMETER LIST, and taking the first `{` after the declaration measures the signature.
  // Both filters then normalised to `{N=N,N=[],N=[]}` — 15 chars, below any threshold, identical to every other
  // function with the same options object. The scanner reported nothing and looked like it worked.
  const [fn] = topLevelFunctions(FILTER("f"));
  assert.equal(fn.name, "f");
  assert.match(fn.body, /\.filter\(/, "the extracted body must contain the actual body");
  assert.ok(normaliseShape(fn.body).length >= MIN_SHAPE, "and be substantial enough to compare");
});

test("renaming is not disguising — the same shape under different local names still pairs", () => {
  // Substantial enough to clear MIN_SHAPE — the threshold is the point, so the fixture has to respect it.
  const a = [
    "function alpha(rows, limit) {",
    "  const out = [];",
    "  for (const r of rows) {",
    "    if (!r) continue;",
    "    if (r.skip) continue;",
    "    if (out.length >= limit) break;",
    "    out.push({ id: r.id, value: r.value });",
    "  }",
    "  return out.sort((x, y) => x.id - y.id);",
    "}"
  ].join(String.fromCharCode(10));
  const b = [
    "function beta(items, cap) {",
    "  const acc = [];",
    "  for (const it of items) {",
    "    if (!it) continue;",
    "    if (it.hidden) continue;",
    "    if (acc.length >= cap) break;",
    "    acc.push({ key: it.key, data: it.data });",
    "  }",
    "  return acc.sort((p, q) => p.key - q.key);",
    "}"
  ].join(String.fromCharCode(10));
  assert.equal(normaliseShape(a.slice(a.indexOf("{"))), normaliseShape(b.slice(b.indexOf("{"))));
  assert.ok(normaliseShape(a.slice(a.indexOf("{"))).length >= MIN_SHAPE, "the fixture must clear the threshold");
  const rows = detectDuplicateAbstractions([{ file: "new.mjs", before: "", after: b }], [{ file: "old.mjs", text: a }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "beta");
});

test("only what the RUN added counts — pre-existing duplication is not this run's doing", () => {
  const both = `${FILTER("filterA")}\n${FILTER("filterB")}`;
  // The file already contained both copies before the run touched it; the run changed something else entirely.
  const rows = detectDuplicateAbstractions([{ file: "lib/x.mjs", before: both, after: `${both}\nexport const VERSION = "2";\n` }], []);
  assert.deepEqual(rows, [], "a duplicate that was already there is not reported");
});

test("two copies written in the SAME run pair with each other", () => {
  const rows = detectDuplicateAbstractions(
    [
      { file: "lib/a.mjs", before: "", after: FILTER("filterA") },
      { file: "lib/b.mjs", before: "", after: FILTER("filterB") }
    ],
    []
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.name).sort(), ["filterA", "filterB"]);
});

test("test files are excluded on BOTH sides — fixtures legitimately repeat", () => {
  assert.deepEqual(
    detectDuplicateAbstractions([{ file: "lib/a.test.mjs", before: "", after: FILTER("filterA") }], [{ file: "lib/tavily.mjs", text: FILTER("filterTavilyResults") }]),
    [],
    "a duplicate written into a test file is not reported"
  );
  assert.deepEqual(
    detectDuplicateAbstractions([{ file: "lib/a.mjs", before: "", after: FILTER("filterA") }], [{ file: "lib/b.test.mjs", text: FILTER("filterB") }]),
    [],
    "a test-file fixture is not a source the run should have imported"
  );
});

test("small shapes are not reported — a shared idiom is not a duplicated abstraction", () => {
  // Every `X_ENABLED` reader in this engine has this shape. At a low threshold they all pair with each other,
  // which is noise: they are the language's way of reading a flag, not one abstraction written seven times.
  const flag = (n) => `export function ${n}(env = process.env) {\n  return String(env?.X ?? "").trim() === "1";\n}\n`;
  assert.ok(normaliseShape(flag("a").slice(flag("a").indexOf("{"))).length < MIN_SHAPE);
  assert.deepEqual(detectDuplicateAbstractions([{ file: "a.mjs", before: "", after: flag("aEnabled") }], [{ file: "b.mjs", text: flag("bEnabled") }]), []);
});

test("no findings means no note — the scanner is silent when there is nothing to say", () => {
  assert.equal(duplicateAbstractionNote([]), "");
  assert.equal(duplicateAbstractionNote(), "");
  assert.deepEqual(detectDuplicateAbstractions(), []);
  assert.deepEqual(detectDuplicateAbstractions([], []), []);
});
