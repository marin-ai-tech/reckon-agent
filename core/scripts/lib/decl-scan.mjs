// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA BLOCK 9 capstone, priority 1.5 — the C2 `tick` regression): an edit removed
// `var tick = state.tick || 0;` while SEVEN bare `tick` references stayed behind — `drawStation` threw
// ReferenceError on EVERY frame, everything after the throw stopped rendering, and NOBODY caught it:
// `node --check` passes (it's not a syntax error), the 1759-test gate is render-blind, and even the
// tester's own oracle passed because their harness swallowed the exception. Category: "an edit removes
// the LAST declaration of an identifier that is still referenced" — statically detectable from the
// diff + the post-edit file with high precision. (Removed FUNCTIONS with remaining calls are already
// covered by the undeclared-call scanner; this closes the sibling class for variables.)

const DECL_LINE_RE = /(?:^|[\s;({])(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*(?:=|;|,|\bof\b|\bin\b)/g;

// Browser/Node globals a client file legitimately references without declaring.
const COMMON_GLOBALS = new Set([
  "window", "document", "console", "Math", "JSON", "Date", "Number", "String", "Boolean", "Array",
  "Object", "Promise", "Map", "Set", "RegExp", "Error", "TypeError", "RangeError", "NaN", "Infinity",
  "undefined", "require", "module", "exports", "process", "globalThis", "performance", "fetch",
  "setTimeout", "setInterval", "clearTimeout", "clearInterval", "requestAnimationFrame",
  "cancelAnimationFrame", "localStorage", "navigator", "location", "alert", "URL", "Image", "Audio"
]);

/** Names whose var/let/const declaration lines were REMOVED by the diff, per post-edit file path. */
export function removedDeclarations(diffText) {
  const out = new Map();
  let file = null;
  for (const raw of String(diffText ?? "").split(/\r?\n/)) {
    const plus = raw.match(/^\+\+\+ (?:b\/)?(.+)$/);
    if (plus) {
      file = plus[1] === "/dev/null" ? null : plus[1].trim();
      continue;
    }
    if (!file || !raw.startsWith("-") || raw.startsWith("---")) continue;
    for (const m of raw.slice(1).matchAll(DECL_LINE_RE)) {
      if (!out.has(file)) out.set(file, new Set());
      out.get(file).add(m[1]);
    }
  }
  return out;
}

/** Does the post-edit content still DECLARE the name by any route (decl, function/class, param,
 *  destructuring, import, catch)? Conservative — an ambiguous match counts as declared (we would
 *  rather MISS than false-alarm on a runtime-crash-grade advisory). */
export function contentDeclares(content, name) {
  const c = String(content ?? "");
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    new RegExp(`\\b(?:var|let|const|function|class)\\s+${esc}\\b`).test(c) ||
    new RegExp(`\\bfunction\\b[^(]*\\([^)]*\\b${esc}\\b[^)]*\\)`).test(c) ||
    new RegExp(`\\(([^()]*\\b${esc}\\b[^()]*)\\)\\s*=>`).test(c) ||
    new RegExp(`\\bcatch\\s*\\(\\s*${esc}\\b`).test(c) ||
    new RegExp(`\\bimport\\b[^;]*\\b${esc}\\b`).test(c) ||
    new RegExp(`[{,]\\s*${esc}\\s*[},:=]`).test(c) // destructuring / shorthand — deliberately broad
  );
}

const stripComments = (c) => String(c ?? "").replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");

/**
 * The C2 class: declarations removed by the diff whose names are STILL referenced in the post-edit
 * file with no remaining declaration. `readFile(rel)` is injected. Returns [{ file, name, refs }].
 */
export function removedDeclStillReferenced(diffText, readFile) {
  const out = [];
  for (const [file, names] of removedDeclarations(diffText)) {
    if (!/\.[cm]?jsx?$/i.test(file)) continue;
    let content;
    try {
      content = readFile(file);
    } catch {
      continue;
    }
    if (typeof content !== "string" || !content) continue; // file deleted — nothing left to crash
    const code = stripComments(content);
    for (const name of names) {
      if (COMMON_GLOBALS.has(name)) continue;
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const refs = (code.match(new RegExp(`\\b${esc}\\b`, "g")) ?? []).length;
      if (refs < 1) continue; // every reference went with the declaration — a clean removal
      if (contentDeclares(code, name)) continue;
      out.push({ file, name, refs });
      if (out.length >= 5) return out;
    }
  }
  return out;
}

// FEEDBACK (QA HEAD-repair report — the dead-branch class, THREE times in one block): a branch
// guarded by a field that does not exist (C5 `rdata.fire`/`rdata.integ` vs the wire's
// `fireLevel`/`integrity`; C7 `ent.maxHp` — zero mentions anywhere) is always false, ships green,
// and even its own fixtures repeat the false assumption — mutation-check mutates INSIDE the same
// assumption bubble, so no test-strength layer can see it. And the shim variant (a value-carrying
// fallback preserving the wrong name) slips the anti-papering detector by design. The tester's
// unified rule covers both: signal by NAME PROVENANCE — a guard/fallback field introduced by this
// change that occurs NOWHERE in the repo outside the change is a phantom-contract candidate.
// This extracts the candidates; the caller does the repo-wide provenance lookup.
const COMMON_FIELDS = new Set([
  "length", "size", "count", "index", "id", "name", "type", "value", "text", "label", "file",
  "line", "width", "height", "status", "message", "data", "error", "code", "key", "kind", "body"
]);
// A field the diff itself ASSIGNS in a SOURCE file is the run's own new contract, not a phantom of an
// external one — a self-contained feature reads its own fields. Assignments in TEST files do NOT count:
// a fixture repeating the false assumption (`{ maxHp: 10 }`) is exactly how C7 self-validated.
const TEST_PATH_RE = /(?:^|[\/\\])(?:tests?|__tests__|spec|specs)[\/\\]|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
export function guardFallbackFieldNames(diffText) {
  const out = [];
  const seen = new Set();
  const assignedInSource = new Set();
  let file = null;
  for (const raw of String(diffText ?? "").split(/\r?\n/)) {
    const plus = raw.match(/^\+\+\+ (?:b\/)?(.+)$/);
    if (plus) {
      file = plus[1] === "/dev/null" ? null : plus[1].trim();
      continue;
    }
    if (!file || !raw.startsWith("+") || raw.startsWith("+++")) continue;
    if (!/\.[cm]?jsx?$/i.test(file)) continue;
    const line = raw.slice(1);
    if (!TEST_PATH_RE.test(file)) {
      for (const m of line.matchAll(/\.([A-Za-z_]\w{2,})\s*=(?!=)/g)) assignedInSource.add(m[1]);
      for (const m of line.matchAll(/[{,]\s*([A-Za-z_]\w{2,})\s*:/g)) assignedInSource.add(m[1]);
    }
    const grab = (re) => {
      for (const m of line.matchAll(re)) {
        const name = m[1];
        if (COMMON_FIELDS.has(name) || seen.has(name)) continue;
        seen.add(name);
        out.push({ file, name, sample: line.trim().slice(0, 120) });
      }
    };
    // a property compared against a literal/null — the guard shape (`.fire > 0`, `.maxHp != null`)
    grab(/\.([A-Za-z_]\w{2,})\s*(?:[<>]=?|!==?|===?)\s*(?:-?\d|null\b|undefined\b)/g);
    // a property used as the fallback of ?? / || — the shim shape (`?? rdata.integ`)
    grab(/(?:\?\?|\|\|)\s*[\w$]+\.([A-Za-z_]\w{2,})\b/g);
  }
  return out.filter((c) => !assignedInSource.has(c.name)).slice(0, 8);
}

// FEEDBACK (QA BLOCK 10 §12 — the tester's battery counted "symbols declared twice: 2" as a live
// defect: `PEST_PROTOTYPE` and `MUTAGEN_PROTOTYPE` each declared twice in prototypes.py, where the
// LATER declaration silently wins and the earlier becomes dead weight). The silently-winning forms:
// Python `def`/`class`/UPPER_SNAKE re-assignment; JS `var`/`function` redeclaration (`const`/`class`
// dups are SyntaxErrors node --check already catches). Returns [{ name, count }] for top-level names
// declared 2+ times; the caller gates on "the diff ADDED one of them" so pre-existing dups don't nag
// every run that touches the file.
const DUP_JS_RE = /^(?:export\s+)?(?:var|function)\s+([A-Za-z_$][\w$]*)/;
const DUP_PY_RE = /^(?:(?:def|class)\s+([A-Za-z_]\w*)|([A-Z][A-Z0-9_]{2,})\s*=)/;
export function duplicateTopLevelDeclarations(content, lang) {
  const counts = new Map();
  for (const line of String(content ?? "").split(/\r?\n/)) {
    const m = lang === "py" ? line.match(DUP_PY_RE) : line.match(DUP_JS_RE);
    if (!m) continue;
    const name = m[1] ?? m[2];
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, count]) => count >= 2)
    .map(([name, count]) => ({ name, count }))
    .slice(0, 5);
}

// FEEDBACK (benchmark T05 — the dead-first-declaration trap): the introduced-duplicate advisory is
// gated on the diff's ADDED lines, so a PRE-EXISTING duplicate never fires it — by design, not by
// error. But duplicateTopLevelDeclarations already sees every duplicate of the CURRENT content, and
// the call site was throwing that knowledge away while the run EDITED a file where `class
// PickupSystem` was declared twice (the dead copy first in the file, docstring intact — greps,
// codegraph and a reading eye all reach it before the live one; an edit landing there changes
// nothing under two green suites, worth 3/6 of the task). This is the complement: the duplicates
// that were ALREADY there — a hazard to warn about ("two declarations, the LAST wins"), never a
// regression to pin on the change.
export function preexistingDuplicates(dups, introduced) {
  const intro = new Set((introduced ?? []).map((d) => d?.name).filter(Boolean));
  return (dups ?? []).filter((d) => d && !intro.has(d.name));
}

// FEEDBACK (QA BLOCK 11 — the block's main honest-gate finding: SILENT RE-TUNING): implementing CP3,
// the run moved fatigue accrual from RESULT to ATTEMPT and lowered a threshold — symmetric across
// backends (parity silent), invisible to every existing test, formally violating no sealed criterion.
// No detector reaches it by construction: nothing was papered, removed, or weakened — the CONSTANTS of
// existing behavior were re-tuned in passing. The mechanical subset IS catchable from the diff: a
// removed/added line pair identical after masking numeric literals, with different numbers, is a
// retuned constant. Listed, never blocked — the reader spends a second per item where today the change
// hides among twenty edits.
// FEEDBACK (QA v3.23 — "would it have caught what was found by hand?" answered NO): the exact-mask
// rule missed the REAL CP3 drift, because a silently re-tuned constant almost always rides along with
// a legitimate edit — `+ 2;` became `Math.min(100, … + 1);`, so the masked lines no longer matched.
// That co-travel is not a coincidence, it is the CLASS: a lone constant change is visible to any diff
// reader; the dangerous one hides inside a bigger line change. The looser tier pairs a removed line
// with an added line whose IDENTIFIER SET contains the removed line's identifiers while the numeric
// literal multiset differs (idents `c, fatigue` survive, `Math, min` join, numbers 0,2 → 100,0,1).
// Exact-mask pairs stay the confident tier; loose pairs are marked (`loose: true`) so the caller can
// phrase them as "rode along with a larger edit". Listing-only, never blocking — the price of a false
// item is one line of output.
export function retunedConstants(diffText) {
  const candidates = [];
  let file = null;
  let recentRemoved = []; // per file, most-recent last: { line, mask, idents, nums }
  const mask = (l) => l.replace(/\d+(?:\.\d+)?/g, "#").trim();
  const identsOf = (l) => new Set(l.replace(/'[^']*'|"[^"]*"/g, " ").match(/[A-Za-z_$][\w$]*/g) ?? []);
  const numListOf = (l) => l.match(/\d+(?:\.\d+)?/g) ?? [];
  const numsKey = (list) => [...list].sort().join(",");
  // FEEDBACK (QA v3.23.1 — six items flat at the cap, two real): the discriminator is whether a
  // PRE-EXISTING number changed. A removed-line number missing from the added line (`2` → `1`,
  // `10` → `5`) is a RETUNE — the finding. All removed numbers surviving with new ones joining
  // (`min(100, …)`) is a WRAPPER — the clamp the task asked for (or diff-alignment noise). Retunes
  // rank first, wrappers are marked and ranked after, and the cap cuts wrappers, never findings —
  // the tester's near-miss: the Node mirror of a REAL retune was crowded out by wrappers, and only
  // parse order saved the Python one ("formally non-empty but useless is the worst kind of silence").
  const missingPreexisting = (removedList, addedList) => {
    const pool = [...addedList];
    for (const n of removedList) {
      const at = pool.indexOf(n);
      if (at === -1) return true; // a number that WAS there is gone (or its multiplicity dropped)
      pool.splice(at, 1);
    }
    return false;
  };
  const NUM_RE = /\d/;
  // FEEDBACK (benchmarks §7 #2 — E3, verified false three ways by the tester): extraction refactors MOVE
  // literal-bearing lines wholesale, and the pairing above then reports `respond("530")` -> `respond("550")`
  // — "you altered EXISTING behavior" — on the one task shape whose whole constraint is that behaviour must
  // not change (the items even came in self-contradictory pairs, 530->550 AND 550->530, which is itself a
  // move signature). The tester's discriminator, adopted: compare the FILE-level numeric-literal multiset —
  // moves cancel, retunes do not. A candidate pair whose numbers all balance file-wide is a move, not a find.
  const fileNums = new Map(); // file -> { removed: Map(num -> n), added: Map(num -> n) }
  {
    let pre = null;
    for (const raw of String(diffText ?? "").split(/\r?\n/)) {
      const plus = raw.match(/^\+\+\+ (?:b\/)?(.+)$/);
      if (plus) {
        pre = plus[1] === "/dev/null" ? null : plus[1].trim();
        if (pre && !fileNums.has(pre)) fileNums.set(pre, { removed: new Map(), added: new Map() });
        continue;
      }
      if (!pre) continue;
      const isMinus = raw.startsWith("-") && !raw.startsWith("---");
      const isPlus = raw.startsWith("+") && !raw.startsWith("+++");
      if (!isMinus && !isPlus) continue;
      const side = isMinus ? fileNums.get(pre).removed : fileNums.get(pre).added;
      for (const n of numListOf(raw.slice(1))) side.set(n, (side.get(n) ?? 0) + 1);
    }
  }
  const balancedMove = (f, nums) => {
    const fn = fileNums.get(f);
    if (!fn) return false;
    return nums.length > 0 && nums.every((n) => (fn.removed.get(n) ?? 0) === (fn.added.get(n) ?? 0));
  };
  for (const raw of String(diffText ?? "").split(/\r?\n/)) {
    const plus = raw.match(/^\+\+\+ (?:b\/)?(.+)$/);
    if (plus) {
      file = plus[1] === "/dev/null" ? null : plus[1].trim();
      recentRemoved = [];
      continue;
    }
    if (!file || !/\.(?:[cm]?jsx?|py)$/i.test(file) || TEST_PATH_RE.test(file)) continue;
    const isMinus = raw.startsWith("-") && !raw.startsWith("---");
    const isPlus = raw.startsWith("+") && !raw.startsWith("+++");
    if (!isMinus && !isPlus) continue;
    const line = raw.slice(1);
    if (!NUM_RE.test(line)) continue;
    const m = mask(line);
    if (isMinus) {
      if (m.length < 8 || !m.includes("#")) continue;
      recentRemoved.push({ line: line.trim(), mask: m, idents: identsOf(line), nums: numListOf(line) });
      if (recentRemoved.length > 12) recentRemoved.shift();
      continue;
    }
    const trimmed = line.trim();
    const addedNums = numListOf(line);
    // confident tier: identical masked shape, different numbers
    let idx = recentRemoved.findIndex((r) => r.mask === m && r.line !== trimmed);
    let loose = false;
    if (idx === -1) {
      // loose tier: the removed line's identifiers all survive into the added line, numbers differ
      const addedIdents = identsOf(line);
      idx = recentRemoved.findIndex(
        (r) =>
          r.idents.size >= 2 &&
          numsKey(r.nums) !== numsKey(addedNums) &&
          r.line !== trimmed &&
          [...r.idents].every((id) => addedIdents.has(id))
      );
      loose = idx !== -1;
    }
    if (idx !== -1) {
      const match = recentRemoved[idx];
      recentRemoved.splice(idx, 1);
      // The move test (E3): every number on BOTH sides of the pair balances at file level -> the literals
      // travelled, nothing was re-tuned. Suppressed entirely — pointing an operator at correct code is worse
      // than one line of noise.
      if (balancedMove(file, match.nums) && balancedMove(file, addedNums)) continue;
      const wrapper = !missingPreexisting(match.nums, addedNums);
      candidates.push({
        file,
        before: match.line.slice(0, 100),
        after: trimmed.slice(0, 100),
        ...(loose ? { loose: true } : {}),
        ...(wrapper ? { wrapper: true } : {})
      });
    }
  }
  // retunes first (a pre-existing number changed), wrappers after; the cap trims wrappers, not finds.
  const retunes = candidates.filter((c) => !c.wrapper);
  const wrappers = candidates.filter((c) => c.wrapper);
  return [...retunes, ...wrappers].slice(0, 6);
}

// FEEDBACK (QA BLOCK 10 — the FOURTH "view-model written, artist not connected" case: C5, C7, C10, now
// B10's `speechBubbles`/`speechChannelColor`): a run adds an exported function that is CORRECT under
// direct call yet referenced by NOTHING — zero calls from the paint path, zero tests — so the user sees
// nothing and a green gate proves nothing (a pure helper's additions cost nothing in test terms). The
// dead-code scanner catches unused VARIABLES; an exported function with zero references escaped it four
// times. Extract exported functions ADDED by this diff; the caller resolves references repo-wide — an
// added export referenced nowhere outside its own file ships dead on arrival.
export function addedExportedFunctions(diffText, { limit = 6 } = {}) {
  const out = [];
  const seen = new Set();
  let file = null;
  for (const raw of String(diffText ?? "").split(/\r?\n/)) {
    const plus = raw.match(/^\+\+\+ (?:b\/)?(.+)$/);
    if (plus) {
      file = plus[1] === "/dev/null" ? null : plus[1].trim();
      continue;
    }
    if (!file || !raw.startsWith("+") || raw.startsWith("+++")) continue;
    if (!/\.[cm]?jsx?$/i.test(file) || TEST_PATH_RE.test(file)) continue;
    const line = raw.slice(1);
    // CommonJS list form (`module.exports = { a, b }` on an added/rewritten line): every listed name is
    // an export candidate — pre-existing ones re-listed here are harmless, the caller's reference grep
    // silences anything actually used.
    const listM = line.match(/module\.exports\s*=\s*\{([^}]*)/);
    if (listM) {
      for (const raw of listM[1].split(",")) {
        const nm = raw.trim().match(/^([A-Za-z_$][\w$]*)/)?.[1];
        if (nm && nm.length >= 3 && !seen.has(nm)) {
          seen.add(nm);
          out.push({ file, name: nm });
        }
      }
      if (out.length >= limit) break;
      continue;
    }
    const m =
      line.match(/^\s*export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/) ||
      line.match(/^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|[A-Za-z_$][\w$]*\s*=>)/) ||
      // CommonJS mirror: `function name(...)` later exported via module.exports — only the explicit form
      line.match(/^\s*(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function/);
    if (!m) continue;
    const name = m[1];
    if (seen.has(name) || name.length < 3) continue;
    seen.add(name);
    out.push({ file, name });
    if (out.length >= limit) break;
  }
  return out;
}
