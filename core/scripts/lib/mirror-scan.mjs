// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA BLOCK 10 §12 — the tester's degradation battery found the FIFTH case of one class in
// SECONDS): the Python crew prototype carries a `Radio` component, the Node prototype does not, while
// `RadioSystem` exists on BOTH sides and queries 'Radio' — so the Python query includes the crew and
// the Node one only radio devices. The full-state oracle read 10/10 at that very moment: the asymmetry
// is LATENT — invisible to both suites and to the runtime differential until a feature touches it.
// Four previous cases of the class (atmospherics, SILICON, CLONING_POD, deadCrew) cost days and eight
// dispatches; the mechanical structural check found the fifth for free. This is that check, engine-side:
// on a write run, each changed non-test code file is paired with its on-disk cross-language mirror
// (same normalized basename stem — unlike the runtime parity oracle, the UNTOUCHED side is exactly the
// point), the top-level UPPER_SNAKE literal declarations are extracted from both, and same-named
// literals are diffed by their quoted-string sets. A one-side-only `*_PROTOTYPE` name is the
// SILICON/CLONING_POD shape; a field present on one side only is the Radio/deadCrew shape.

import fs from "node:fs";
import path from "node:path";
import { IGNORE_DIRS } from "./scan-filters.mjs";

const JS_RE = /\.[cm]?jsx?$/i;
const PY_RE = /\.py$/i;
const TEST_PATH_RE = /(?:^|[\/\\])(?:tests?|__tests__|spec|specs)[\/\\]|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|[\/\\])test_[^\/\\]+\.py$|_test\.py$/i;

function fileStem(p) {
  return path
    .basename(String(p))
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[-_]/g, "");
}

/** Bounded workspace walk → Map(stem → { js: [rel], py: [rel] }) of non-test code files. */
export function buildStemIndex(workspaceRoot, { maxFiles = 6000 } = {}) {
  const index = new Map();
  let scanned = 0;
  const walk = (absDir, rel) => {
    if (scanned > maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(e.name) || e.name.startsWith(".")) continue;
        walk(path.join(absDir, e.name), relPath);
      } else if (e.isFile()) {
        const isJs = JS_RE.test(e.name);
        const isPy = PY_RE.test(e.name);
        if ((!isJs && !isPy) || TEST_PATH_RE.test(relPath)) continue;
        scanned += 1;
        if (scanned > maxFiles) return;
        const stem = fileStem(e.name);
        let slot = index.get(stem);
        if (!slot) index.set(stem, (slot = { js: [], py: [] }));
        slot[isJs ? "js" : "py"].push(relPath);
      }
    }
  };
  walk(workspaceRoot, "");
  return index;
}

/** The on-disk cross-language mirror of a changed file, or null (ambiguous stems return null too). */
export function findMirrorOnDisk(changedRel, stemIndex) {
  const rel = String(changedRel ?? "");
  const isJs = JS_RE.test(rel);
  const isPy = PY_RE.test(rel);
  if ((!isJs && !isPy) || TEST_PATH_RE.test(rel)) return null;
  const slot = stemIndex.get(fileStem(rel));
  if (!slot) return null;
  const candidates = isJs ? slot.py : slot.js;
  return candidates.length === 1 ? candidates[0] : null;
}

// Top-level UPPER_SNAKE literal declarations and their TOP-LEVEL KEYS.
// FEEDBACK (QA v3.22 — "half misses its own case"): v3.22.0 compared quoted STRINGS and excluded
// keys — but in the real codebase the component names ARE the Python dict keys
// (`'Radio': lambda ov=None: comp.Radio(...)`) and the JS side writes them as UNQUOTED property keys
// (`Radio: (ov) => ...`), which produce no string literals at all. So the two sides collected
// DIFFERENT categories (JS default values vs Python field names inside lambdas), every prototype
// touch produced noise, and the actual `Radio` was thrown away by the very exclusion rule. The
// tester's own battery compares COMPONENT SETS — i.e. the keys — and found Radio in seconds. Rebuilt
// accordingly: depth-1 keys only (quoted or bare identifier at the start of a line whose bracket
// depth is 1), so values, nested literals, and lambda bodies never enter the comparison.
const DECL_JS_RE = /^(?:export\s+)?(?:const|let|var)\s+([A-Z][A-Z0-9_]{2,})\s*=\s*\{/;
const DECL_PY_RE = /^([A-Z][A-Z0-9_]{2,})\s*=\s*\{/;
const KEY_LINE_RE = /^\s*(?:'([^'\\]+)'|"([^"\\]+)"|([A-Za-z_$][\w$]*))\s*:/;
export function extractUpperLiteralSets(content, lang) {
  const src = String(content ?? "");
  const declRe = lang === "py" ? DECL_PY_RE : DECL_JS_RE;
  const out = new Map();
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(declRe);
    if (!m) continue;
    const name = m[1];
    const keys = new Set();
    // walk from the opening brace, tracking bracket depth ({[( all count — commas and colons inside
    // calls/lambdas sit at depth ≥ 2) with string-skip so quotes in values can't desync the balance.
    let depth = 0;
    let inStr = null;
    let done = false;
    for (let li = i; li < lines.length && !done; li += 1) {
      const line = lines[li];
      const startCol = li === i ? lines[i].indexOf("{") : 0;
      // a key lives at the start of a line whose depth (entering the line) is exactly 1
      if (li > i && depth === 1 && !inStr) {
        const km = line.match(KEY_LINE_RE);
        if (km) keys.add(km[1] ?? km[2] ?? km[3]);
      }
      for (let c = startCol; c < line.length; c += 1) {
        const ch = line[c];
        if (inStr) {
          if (ch === "\\") c += 1;
          else if (ch === inStr) inStr = null;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === "`") inStr = ch;
        else if (ch === "#" && lang === "py") break; // Python comment — rest of line is not code
        else if (ch === "/" && line[c + 1] === "/" && lang !== "py") break; // JS line comment
        else if (ch === "{" || ch === "[" || ch === "(") depth += 1;
        else if (ch === "}" || ch === "]" || ch === ")") {
          depth -= 1;
          if (depth === 0) {
            done = true;
            break;
          }
        }
      }
      if (inStr && inStr !== "`") inStr = null; // ' and " don't span lines; ` does
    }
    // single-line literal: keys sit inline — `X = {'A': 1, 'B': 2}` (first key after `{`, rest after
    // depth-1 commas). Cheap secondary pass, precise enough for the one-line form.
    if (keys.size === 0) {
      const inline = lines[i].slice(lines[i].indexOf("{"));
      for (const km of inline.matchAll(/[{,]\s*(?:'([^'\\]+)'|"([^"\\]+)"|([A-Za-z_$][\w$]*))\s*:/g)) {
        keys.add(km[1] ?? km[2] ?? km[3]);
      }
    }
    // FEEDBACK (QA v3.23 — the extractor compared DEAD code with live): first-declaration-wins here
    // while the RUNTIME's winner is the LAST declaration (Python re-assignment, JS var/function) —
    // PEST_PROTOTYPE is declared twice in the real prototypes.py, and the scanner read the dead @128
    // copy, reporting an asymmetry the runtime doesn't have. The irony was the tester's headline: our
    // OWN duplicate-declaration scanner (v3.22) names this exact hazard — "the later declaration
    // silently wins" — and this scanner tripped on it. Unconditional set = last wins, like the runtime.
    out.set(name, keys);
  }
  return out;
}

/**
 * Compare a mirrored pair's extracted literal sets. Returns
 * { fieldDiffs: [{ name, onlyJs: [], onlyPy: [] }], onlyJsNames: [], onlyPyNames: [] } — one-side-only
 * names restricted to the `*_PROTOTYPE`/`*_PROTO` shape (the SILICON/CLONING_POD class), field diffs
 * for every same-named literal (the Radio/deadCrew class).
 */
export function compareMirrorLiterals(jsMap, pyMap) {
  const fieldDiffs = [];
  const PROTO_RE = /_PROTOTYPES?$|_PROTO$/;
  for (const [name, jsSet] of jsMap) {
    const pySet = pyMap.get(name);
    if (!pySet) continue;
    const onlyJs = [...jsSet].filter((s) => !pySet.has(s)).slice(0, 6);
    const onlyPy = [...pySet].filter((s) => !jsSet.has(s)).slice(0, 6);
    if (onlyJs.length > 0 || onlyPy.length > 0) fieldDiffs.push({ name, onlyJs, onlyPy });
  }
  const onlyJsNames = [...jsMap.keys()].filter((n) => PROTO_RE.test(n) && !pyMap.has(n)).slice(0, 4);
  const onlyPyNames = [...pyMap.keys()].filter((n) => PROTO_RE.test(n) && !jsMap.has(n)).slice(0, 4);
  return { fieldDiffs: fieldDiffs.slice(0, 4), onlyJsNames, onlyPyNames };
}

/**
 * Scan a write run's changed files for LATENT mirror asymmetry. Reads both sides from disk (the
 * untouched mirror is the point). Returns [{ file, mirror, fieldDiffs, onlyJsNames, onlyPyNames }].
 */
export function scanMirrorAsymmetry(workspaceRoot, changedFiles, { maxPairs = 4 } = {}) {
  const changed = (changedFiles ?? []).filter(
    (f) => typeof f === "string" && (JS_RE.test(f) || PY_RE.test(f)) && !TEST_PATH_RE.test(f)
  );
  if (changed.length === 0) return [];
  const stemIndex = buildStemIndex(workspaceRoot);
  const out = [];
  const seenPairs = new Set();
  for (const rel of changed) {
    if (out.length >= maxPairs) break;
    const mirror = findMirrorOnDisk(rel, stemIndex);
    if (!mirror) continue;
    const pairKey = [rel, mirror].sort().join("|");
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    let a;
    let b;
    try {
      a = fs.readFileSync(path.join(workspaceRoot, rel), "utf8");
      b = fs.readFileSync(path.join(workspaceRoot, mirror), "utf8");
    } catch {
      continue;
    }
    const relIsJs = JS_RE.test(rel);
    const jsMap = extractUpperLiteralSets(relIsJs ? a : b, "js");
    const pyMap = extractUpperLiteralSets(relIsJs ? b : a, "py");
    if (jsMap.size === 0 || pyMap.size === 0) continue;
    const cmp = compareMirrorLiterals(jsMap, pyMap);
    if (cmp.fieldDiffs.length > 0 || cmp.onlyJsNames.length > 0 || cmp.onlyPyNames.length > 0) {
      out.push({ file: rel, mirror, ...cmp });
    }
  }
  return out;
}
