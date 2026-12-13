// SPDX-License-Identifier: AGPL-3.0-or-later
// A run that writes a second copy of a helper it already had in front of it.
//
// FEEDBACK BI1 recorded the semantic version of this class — the agent ran 51 iterations without noticing the
// game ALREADY had a slow-motion mechanism, then built a parallel duplicate — and concluded "no structural net
// catches a semantic duplicate; the cheap guard is to LOOK for an existing equivalent before building." That is
// true of SEMANTIC duplicates, and the soft directive is right for them. It over-reaches for STRUCTURAL ones.
//
// The evidence is this engine's own source. A structural sweep over core/scripts found four functions written
// twice and ten hand-copies of one regex-iteration loop across six modules — and the copies had DRIFTED: the
// RCE-sink detector in risk-scan.mjs had lost the `g`-flag forcing its three siblings in the same file applied,
// leaving a hang one pattern away. Fifteen releases of a soft directive did not surface any of it; a mechanical
// shape comparison surfaced all of it in seconds. So the structural half of the class gets a check.
//
// SCOPE — what makes this high-precision rather than a linter:
//   - Only functions the run NET-ADDED are candidates (the house rule: pre-existing duplication is not this
//     run's doing, and reporting it is noise the operator did not ask for).
//   - The corpus it compares against is exactly what the run had in front of it: the files it CHANGED and the
//     files it READ. That is where copy-paste actually comes from — the agent reads tavily.mjs, then writes
//     keenable.mjs with the same `matchesHost` in it — and it costs no workspace walk.
//   - A shape must be substantial (>= MIN_SHAPE normalised chars) to count. Below that, two functions sharing a
//     shape is a coincidence of the language, not a duplicated abstraction.
//   - Test files are excluded on both sides: fixtures legitimately repeat, and saying so is a false positive.

import { looksLikeTestFile } from "./test-hint.mjs";

// Below this, an identical shape is a coincidence of the language, not a duplicated abstraction. Chosen by
// measurement rather than taste — recall against the known real case (the v3.70.0 commit that created
// keenable.mjs by copying tavily.mjs's host filter) versus noise across this engine's own de-duplicated tree:
//
//   threshold |  catches the real case?  |  cross-file identical shapes in a clean tree
//   ----------+--------------------------+---------------------------------------------
//        30   |  yes                     |  9   (every `X_ENABLED` env-flag reader pairs with every other)
//        50   |  yes                     |  4
//        60   |  yes                     |  1
//    ** 70 ** |  yes                     |  0
//        90   |  NO — misses it          |  0
//
// 70 is the widest setting with no false positive and full recall. 90 (the first guess) was silent on the very
// case this scanner exists for, which is why the number is measured and the measurement is written down.
export const MIN_SHAPE = 70;

/**
 * Fold out everything a rename would change, so two copies with different local names collapse to one shape:
 * comments go, every string/template literal becomes `S`, every identifier becomes `N`, whitespace goes. What
 * survives is the control flow and the operators — the abstraction, not its vocabulary.
 */
export function normaliseShape(body) {
  return String(body ?? "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/[^\n]*/gm, "")
    .replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, "S")
    .replace(/[A-Za-z_$][\w$]*/g, "N")
    .replace(/\s+/g, "");
}

const DECL_RE =
  /(?:^|\n)[ \t]*(?:export\s+)?(?:(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\w*\s*\(|\([^)]*\)\s*=>\s*\{|[A-Za-z_$][\w$]*\s*=>\s*\{))/g;


/** Index of the `{` that opens a function body: skip a balanced parameter list first, then take the next `{`. */
function bodyBrace(src, from) {
  let i = from;
  // `from` sits on the `(` of the parameter list for a `function` decl, or on the body/arrow brace otherwise.
  while (i < src.length && src[i] !== "(" && src[i] !== "{") i += 1;
  if (i >= src.length) return -1;
  if (src[i] === "{") return i;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const open = src.indexOf("{", i);
  return open;
}

/**
 * The top-level functions in a source text, as `{ name, body }`, by brace matching from the opening `{`.
 * Deliberately simple: this engine's targets are plain JS/TS functions, and a construct this misses is a
 * function this scanner stays quiet about — the failure mode is silence, not a false accusation.
 */
export function topLevelFunctions(text) {
  const src = String(text ?? "");
  const out = [];
  for (const m of src.matchAll(DECL_RE)) {
    const name = m[1] ?? m[2];
    // The body's `{`, NOT the first `{` after the declaration — a destructured parameter with defaults
    // (`function f(a, { x = 1 } = {})`) puts a brace in the PARAMETER LIST, and taking that one measures the
    // signature instead of the body. That bug made this scanner silent on the very case it was built for.
    const open = bodyBrace(src, m.index + m[0].length - 1);
    if (open < 0) continue;
    let depth = 0;
    let i = open;
    for (; i < src.length; i += 1) {
      const ch = src[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) continue; // unbalanced — say nothing
    out.push({ name, body: src.slice(open, i + 1) });
  }
  return out;
}

/** The functions present in `after` that were not in `before`. A brand-new file contributes all of its own. */
function netAddedFunctions(before, after) {
  const had = new Set(topLevelFunctions(before).map((f) => f.name));
  return topLevelFunctions(after).filter((f) => !had.has(f.name));
}

/**
 * Duplicated abstractions this run introduced.
 *
 * @param changed  `[{ file, before, after }]` — before is "" or null for a file the run created.
 * @param corpus   `[{ file, text }]` — everything else the run had in front of it (the files it read).
 * @returns `[{ file, name, kind: "duplicate-abstraction", matches: [{ file, name }] }]`, sorted, deduplicated.
 */
export function detectDuplicateAbstractions(changed = [], corpus = [], { minShape = MIN_SHAPE } = {}) {
  // Index every shape the run could have copied FROM: the corpus, plus each changed file as it stood BEFORE.
  const known = new Map(); // shape -> [{ file, name }]
  const remember = (file, text) => {
    if (!text || looksLikeTestFile(file)) return;
    for (const fn of topLevelFunctions(text)) {
      const shape = normaliseShape(fn.body);
      if (shape.length < minShape) continue;
      if (!known.has(shape)) known.set(shape, []);
      known.get(shape).push({ file, name: fn.name });
    }
  };
  for (const { file, text } of corpus) remember(file, text);
  for (const { file, before } of changed) remember(file, before);

  const out = [];
  const seen = new Set();
  // A second pass over the additions themselves, so two copies written in the SAME run also pair up.
  const additions = [];
  for (const { file, before, after } of changed) {
    if (looksLikeTestFile(file)) continue;
    for (const fn of netAddedFunctions(before ?? "", after ?? "")) {
      const shape = normaliseShape(fn.body);
      if (shape.length < minShape) continue;
      additions.push({ file, name: fn.name, shape });
    }
  }
  for (const add of additions) {
    const elsewhere = [
      ...(known.get(add.shape) ?? []),
      ...additions.filter((o) => o.shape === add.shape && !(o.file === add.file && o.name === add.name)).map((o) => ({ file: o.file, name: o.name }))
    ];
    // De-duplicate the match list; a shape found twice in one file is still one place to look.
    const matches = [];
    const mSeen = new Set();
    for (const e of elsewhere) {
      const key = `${e.file}::${e.name}`;
      if (mSeen.has(key)) continue;
      mSeen.add(key);
      matches.push(e);
    }
    if (matches.length === 0) continue;
    const key = `${add.file}::${add.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: add.file, name: add.name, kind: "duplicate-abstraction", matches });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
}

/** One advisory footer line per finding, or "" when the run introduced no duplicate. */
export function duplicateAbstractionNote(rows = []) {
  if (!rows.length) return "";
  const lines = rows
    .slice(0, 6)
    .map((r) => `  ${r.file} :: ${r.name}() — same shape as ${r.matches.map((m) => `${m.file} :: ${m.name}()`).join(", ")}`);
  const more = rows.length > 6 ? `\n  …and ${rows.length - 6} more` : "";
  return (
    `Duplicate abstraction — this run wrote ${rows.length === 1 ? "a function" : `${rows.length} functions`} ` +
    `structurally identical to one it already had in front of it:\n${lines.join("\n")}${more}\n` +
    "  Import the existing one instead of keeping a second copy: two copies that must agree, with nothing making " +
    "them agree, drift."
  );
}
