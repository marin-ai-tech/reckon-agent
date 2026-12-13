// SPDX-License-Identifier: AGPL-3.0-or-later
// The one place this engine iterates a regex over text.
//
// Nine hand-written copies of this loop existed across six scanner modules, each re-deriving the same two
// invariants: force the `g` flag (an `exec` loop over a non-global regex never terminates), and bump `lastIndex`
// past a zero-width match (a zero-width match never advances it). Both are invisible when correct and fatal when
// omitted, which is the worst possible thing to leave to a copy-paste.
//
// The copies had already drifted. `risk-scan.mjs :: countUnsafeSinks` — the RCE-sink detector — cloned with
// `new RegExp(re.source, re.flags)`, dropping the `g` forcing that its three siblings IN THE SAME FILE applied.
// It does not hang today only because all six of its patterns happen to carry `/g` already; a seventh added
// without it (the flag is invisible at a glance among six that have it) hangs the scanner, and the scanner runs
// over every changed file, so it hangs the run. Unifying is what turns that from a latent hang into an
// impossibility: no call site holds the invariant any more, so no call site can drop it.
//
// Cloning is also what makes these safe to share: the caller's regex is never mutated, so module-level pattern
// tables stay stateless and these functions stay re-entrant.

/**
 * A `g`-flagged clone. Never mutates the caller's regex — the pattern tables here are module-level and shared.
 *
 * Exported because forcing `g` is load-bearing outside an `exec` loop too: `String.replace` with a non-global
 * regex replaces only the FIRST match, so `maskSecrets` redacting a file with two credentials in it would leak
 * the second one into the report. Same invariant, same one implementation.
 */
export function withGlobalFlag(re) {
  // Freeze the SOURCE pattern, never the clone. `lastIndex` is a writable own property of a RegExp, so freezing
  // makes it non-writable, and the write then DOES NOT TAKE EFFECT — which is the guarantee. How loudly it fails
  // depends on the caller: from a strict-mode module it throws a TypeError, and every module in this engine is
  // ESM, so it throws here. From a sloppy-mode caller (a bare `node -e` script, say) the assignment is silently
  // ignored instead — no throw, but `lastIndex` is still unchanged. Verify it by reading the value back, not by
  // expecting an exception. That enforces the
  // PROPERTY ("a shared pattern object is not mutated") instead of enumerating the spellings of it: `X.lastIndex
  // = 0`, `X["lastIndex"] = 0` and a computed key all throw alike, where the source-text check in the suite can
  // only match what someone thought to write down. The QA harness made exactly this point about that check —
  // that it had already been blind once to a variant of the same idea, and the next unanticipated spelling would
  // need a fourth tell, noticed by a person rather than by the check.
  //
  // Safe because the clone below is what gets iterated: `exec` on a global regex writes `lastIndex`, so a frozen
  // pattern can ONLY be used through something that copies it first — which is what every helper here does. A
  // frozen NON-global pattern keeps working with `.test()` / `.match()` / `.replace()` unchanged, because those
  // do not write `lastIndex` unless the regex is global.
  Object.freeze(re);
  return new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
}

/**
 * Call `onMatch(match, regex)` for every match of `re` in `text`. The regex is cloned, so `re` keeps its own
 * `lastIndex`; the clone is passed to the callback for anything that needs the current position.
 */
export function forEachMatch(text, re, onMatch) {
  const s = String(text ?? "");
  const g = withGlobalFlag(re);
  let m;
  while ((m = g.exec(s)) !== null) {
    onMatch(m, g);
    if (m.index === g.lastIndex) g.lastIndex += 1; // a zero-width match would otherwise never advance
  }
}

/**
 * The names a pattern captures, as a Set — the single most-repeated shape in this engine's scanners.
 *
 * Eight sites wrote it out by hand (`X.lastIndex = 0; while ((m = X.exec(t))) names.add(m[1]);`) across five
 * modules, and the duplicate-abstraction scanner paired two of them outright: `dead-code-scan :: declaredVars`
 * and `reset-scan :: extractResetVars` are the same function under two names. Each hand-written copy also reset
 * a SHARED module-level regex, which makes the function non-re-entrant and silently requires every pattern in
 * the table to carry `/g` — an unwritten invariant a new pattern can drop.
 */
export function captureSet(text, re, pick = (m) => m[1]) {
  const names = new Set();
  forEachMatch(text, re, (m) => {
    const v = pick(m);
    if (v != null && v !== "") names.add(v);
  });
  return names;
}

/** The same, in order and keeping repeats — for the callers that COUNT occurrences rather than distinct names. */
export function captureList(text, re, pick = (m) => m[1]) {
  const out = [];
  forEachMatch(text, re, (m) => {
    const v = pick(m);
    if (v != null && v !== "") out.push(v);
  });
  return out;
}

/** Total matches of every regex in `regexes` across `text`. */
export function countMatches(text, regexes) {
  let n = 0;
  for (const re of regexes ?? []) forEachMatch(text, re, () => (n += 1));
  return n;
}

/** Matches grouped by rule kind: `[{ kind, re }]` -> `Map<kind, count>`, kinds with zero matches omitted. */
export function countByKind(text, rules) {
  const counts = new Map();
  for (const { kind, re } of rules ?? []) {
    let n = 0;
    forEachMatch(text, re, () => (n += 1));
    if (n > 0) counts.set(kind, (counts.get(kind) ?? 0) + n);
  }
  return counts;
}

/** The distinct start offsets at which any of `regexes` matches — de-duplicated across overlapping patterns. */
export function matchPositions(text, regexes) {
  const positions = new Set();
  for (const re of regexes ?? []) forEachMatch(text, re, (m) => positions.add(m.index));
  return positions;
}
