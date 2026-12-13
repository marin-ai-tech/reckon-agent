// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK CO2: a NEW statically-invisible class — a top-level `const FROZEN = …MUTABLE_GLOBAL…` is
// computed ONCE at load. If the global it reads (e.g. `ROWS`/`COLS`) is still a placeholder then and is
// reassigned later (on level load), the const froze the stale value, so the feature it sizes is dead
// forever (`const COUNT = Math.floor(ROWS*COLS*0.004)` → 0 when ROWS=15 → never spawns). It passes
// node --check, all the structural scanners (the const IS "used"), and the runtime smoke (no throw, just
// a wrong value). Catch the narrow, detectable pattern: a newly-added top-level const whose initializer
// reads a MUTABLE top-level binding (let/var) that is REASSIGNED elsewhere.

import { stripCommentsAndStrings } from "./code-text.mjs";

const JS_RESERVED = new Set([
  "Math", "JSON", "Object", "Array", "Number", "String", "Boolean", "Date", "Map", "Set", "true",
  "false", "null", "undefined", "NaN", "Infinity", "new", "typeof", "function", "return", "if", "else",
  "const", "let", "var", "of", "in"
]);

// Top-level `const NAME = <rhs>` declarations (brace depth 0). Returns [{ name, rhs }]. RHS is the text
// from `=` up to the statement end (`;` or newline) — enough for the common single-line computed const.
function topLevelConsts(text) {
  const out = [];
  const re = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*([^\n;]*)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (braceDepthAt(text, m.index) === 0) out.push({ name: m[1], rhs: m[2] });
  }
  return out;
}

function braceDepthAt(text, index) {
  let depth = 0;
  for (let i = 0; i < index; i += 1) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
  }
  return depth;
}

// Top-level `let`/`var` names (mutable bindings).
function mutableGlobals(text) {
  const names = new Set();
  const re = /\b(?:let|var)\s+([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)|[{}]/g;
  let depth = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0] === "{") depth += 1;
    else if (m[0] === "}") depth = Math.max(0, depth - 1);
    else if (m[1] && depth === 0) {
      for (const part of m[1].split(",")) names.add(part.trim());
    }
  }
  return names;
}

// Identifiers that are reassigned somewhere (a plain `NAME =`, not `==`/`=>`, not a declaration).
function reassignedNames(text) {
  const names = new Set();
  const re = /(?<!\.)(?<!\b(?:let|const|var)\s)\b([A-Za-z_$][\w$]*)\s*=(?![=>])/g;
  let m;
  while ((m = re.exec(text)) !== null) names.add(m[1]);
  return names;
}

function identifiersIn(rhs) {
  const ids = [];
  const re = /(?<![.\w$])([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(rhs)) !== null) {
    const id = m[1];
    if (rhs[m.index + id.length] === "(") continue; // a call, not a value read
    ids.push(id);
  }
  return ids;
}

// A newly-added top-level const whose initializer reads a mutable, later-reassigned global — it froze a
// stale value. Returns { name, global } rows. Conservative: only consts the run added, only globals that
// are BOTH declared mutable at top level AND reassigned somewhere.
export function detectFrozenConsts(beforeRaw, afterRaw) {
  const after = stripCommentsAndStrings(afterRaw);
  const before = stripCommentsAndStrings(beforeRaw);
  const beforeConsts = new Set(topLevelConsts(before).map((c) => c.name));
  const mutable = mutableGlobals(after);
  const reassigned = reassignedNames(after);
  const out = [];
  for (const { name, rhs } of topLevelConsts(after)) {
    if (beforeConsts.has(name)) continue; // pre-existing, not this run
    for (const id of identifiersIn(rhs)) {
      if (id === name || JS_RESERVED.has(id)) continue;
      if (mutable.has(id) && reassigned.has(id)) {
        out.push({ name, global: id });
        break;
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
