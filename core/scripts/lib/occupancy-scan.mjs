// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK BQ2: a NEW class no existing net catches — a feature's OWN spawner doesn't mirror the
// canonical occupancy-exclusion set. The new shrink spawner excluded only 7 of the 13 cell-types the
// canonical spawner avoids (it could spawn ON a checkpoint-key or a phase-hazard). node --check,
// reset-scan and dead-code-scan are all green on it. Catch it structurally: a spawner the run adds
// should avoid (reference) at least the game-state collections the OTHER spawners commonly avoid.
//
// FEEDBACK BR2/BR3: the first cut only detected NAMED `spawn*` functions, but the real BQ2 case — and
// every runtime pickup spawn — is an INLINE block inside tick() (a candidate-cell loop that ends by
// placing the entity), so the scanner false-negatived on its own motivating case. So detect spawners
// by their PLACEMENT site (`id = {r,c}` / `id.push({r,c})`) and use the smallest enclosing block as
// the spawner body — covering both inline blocks and named functions. Comments/strings are stripped
// first so words in them can't become phantom refs (BR3).
//
// The "canonical" set is auto-derived from cross-spawner CONSENSUS (a collection referenced by >=2
// other spawners), so nothing is hardcoded. Only GLOBAL game-state references count — not locals
// (let/const/var), calls (`id(`), built-ins, or the spawner's own output assignment.

import { stripCommentsAndStrings } from "./code-text.mjs";

// FEEDBACK BV3: the comment/string scrub now lives in a shared util used by EVERY scanner (re-exported
// here for the existing tests). Strip comments and string literals so their words can't become phantom
// occupancy refs and braces inside strings don't throw off block matching.
export { stripCommentsAndStrings };

const BUILTINS = new Set([
  "Math", "Object", "Array", "JSON", "console", "Number", "String", "Boolean", "Map", "Set", "Date",
  "NaN", "Infinity", "undefined", "null", "true", "false", "if", "else", "for", "while", "return",
  "const", "let", "var", "function", "continue", "break", "new", "this", "typeof", "instanceof",
  "of", "in", "do", "switch", "case", "default", "try", "catch", "throw", "void", "delete", "await",
  "async", "yield", "window", "document"
]);

// The GLOBAL game-state collections a spawner body references (its occupancy exclusions): top-level
// identifiers that are not locally declared, not a call, not a built-in, length >= 3, and not an
// assignment target (the spawner's own output is what it PLACES, not a cell it excludes).
export function occupancyRefs(body) {
  const refs = new Set();
  if (typeof body !== "string" || !body) return refs;
  const locals = new Set();
  const dre = /\b(?:let|const|var)\s+([A-Za-z_$][\w$]*)/g;
  let dm;
  while ((dm = dre.exec(body)) !== null) locals.add(dm[1]);
  const re = /(?<![.\w$])([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const id = m[1];
    const rest = body.slice(m.index + id.length);
    if (rest[0] === "(") continue; // a call (helper), not a collection
    if (id.length < 3 || BUILTINS.has(id) || locals.has(id)) continue;
    if (/^\s*=(?!=)/.test(rest)) continue; // assignment target (the spawn output), not an exclusion
    if (/^\s*:/.test(rest)) continue; // FEEDBACK BT3: an object-literal key (`{…, phase: …}`), not a collection
    refs.add(id);
  }
  return refs;
}

// Match the balanced `{ … }` starting at `open` (index of `{`); returns its inner text or null.
function matchBraces(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return null;
}

// The smallest enclosing `{ … }` block that contains position `idx`. Returns { open, body } or null.
function enclosingBlock(text, idx) {
  let depth = 0;
  let open = -1;
  for (let i = idx; i >= 0; i -= 1) {
    const ch = text[i];
    if (ch === "}") depth += 1;
    else if (ch === "{") {
      if (depth === 0) {
        open = i;
        break;
      }
      depth -= 1;
    }
  }
  if (open < 0) return null;
  const body = matchBraces(text, open);
  return body == null ? null : { open, body };
}

// FEEDBACK BT2: a real spawner's placement sits inside a candidate-cell SEARCH — its enclosing block is
// opened by a `for`/`while`/`if` header (the loop or its guard). The two non-spawner culprits
// (`runPath.push({row,col})`, `lastKeyPos = {row,col}`) are direct statements of a big function (tick),
// so their enclosing block is the FUNCTION body — opened by a function header, not for/while/if. Reject
// those so a row/col write that isn't a board spawn isn't taken for one.
function isGuardBlock(text, open) {
  return /\b(?:for|while|if)\s*\([^{}]*\)\s*$/.test(text.slice(0, open));
}

// FEEDBACK BT2: a real spawner's guard block is small (it checks ~13 collections, not ~38). A block
// that references far more is almost certainly a whole function body that slipped the header check.
const MAX_SPAWNER_REFS = 20;

// True if the object literal at `braceIdx` looks like a BOARD cell — it carries row/col keys (handles
// `{r, c}` shorthand and `{row: …, col: …}`). FEEDBACK BS2: board cells use row/col ONLY; `x`/`y` are
// pixel coordinates of particles/popups, so matching them mis-identified 37 effect emitters as
// spawners. Require row/col and never x/y.
function placesACell(text, braceIdx) {
  const lit = matchBraces(text, braceIdx);
  if (lit == null) return false;
  return /\b(?:r|row)\b/.test(lit) && /\b(?:c|col)\b/.test(lit);
}

// FEEDBACK BS2: a real spawner validates a candidate cell against the board before placing it, so its
// (innermost) block carries a grid/occupancy CHECK. Require that signature so a placement that isn't a
// spawner — a reassignment like `head = {row,col}` or an effect that slipped the row/col filter — is
// not taken for one. (The block is the loop BODY, so the `for`/`while` header isn't in it — match on
// the guard inside, not the loop keyword.)
function looksLikeCellSearch(block) {
  if (typeof block !== "string") return false;
  return (
    /\[\s*[\w$]+\s*\]\s*\[/.test(block) || // grid[r][c]
    /\b(?:grid|board|cells|walls|occupied)\b/.test(block) ||
    /[!=]==?\s*EMPTY\b/.test(block) ||
    /\.some\s*\(/.test(block)
  );
}

// The spawner exclusion-block for a placement at `idx`, or null if the placement isn't a real spawner:
// its enclosing block must be a for/while/if guard block (not a whole function body), carry a
// grid/occupancy check, and be small (a candidate-cell guard checks ~13 collections, not ~38).
function qualifyingBlock(text, idx) {
  const enc = enclosingBlock(text, idx);
  if (!enc || !isGuardBlock(text, enc.open) || !looksLikeCellSearch(enc.body)) return null;
  const refs = occupancyRefs(enc.body);
  if (refs.size > MAX_SPAWNER_REFS) return null;
  return refs;
}

// Collect spawners as { key, refs }. A spawner is a site that PLACES an entity at a cell —
// `id = {row,col}` or `id.push({row,col})` — qualified by qualifyingBlock. The key is the placed
// identifier (its output), which is also excluded from refs.
function collectSpawners(text) {
  const byKey = new Map();
  const add = (key, refs) => {
    if (byKey.has(key)) {
      for (const r of refs) byKey.get(key).add(r);
    } else {
      byKey.set(key, new Set(refs));
    }
  };
  // Placement via assignment: `shrinkPickup = { row, col }`.
  const assignRe = /\b([A-Za-z_$][\w$]*)\s*=\s*\{/g;
  let m;
  while ((m = assignRe.exec(text)) !== null) {
    const braceIdx = m.index + m[0].length - 1;
    if (!placesACell(text, braceIdx)) continue;
    const refs = qualifyingBlock(text, m.index);
    if (refs) add(m[1], refs);
  }
  // Placement via push: `phaseHazards.push({ row, col })`.
  const pushRe = /\b([A-Za-z_$][\w$]*)\s*\.\s*push\s*\(\s*\{/g;
  while ((m = pushRe.exec(text)) !== null) {
    const braceIdx = text.indexOf("{", m.index + m[0].length - 1);
    if (braceIdx < 0 || !placesACell(text, braceIdx)) continue;
    const refs = qualifyingBlock(text, m.index);
    if (refs) add(m[1], refs);
  }
  return byKey;
}

// Identifiers the run NEWLY introduced (declared this run). Used to flag only the run's own spawners.
function newlyDeclared(beforeText, afterText) {
  const decl = (t) => {
    const s = new Set();
    const re = /\b(?:let|const|var|function)\s+([A-Za-z_$][\w$]*)/g;
    let m;
    while ((m = re.exec(t)) !== null) s.add(m[1]);
    return s;
  };
  const before = decl(beforeText);
  const out = new Set();
  for (const name of decl(afterText)) if (!before.has(name)) out.add(name);
  return out;
}

// A spawner the run NEWLY adds whose occupancy-exclusion set misses collections that >=2 other
// spawners reference. Returns { spawner, missing: [...] }. Best-effort, advisory; needs >=2 spawners
// total and at least one newly-added one.
export function detectSpawnerExclusionGaps(beforeText, afterText) {
  const after = stripCommentsAndStrings(afterText);
  const before = stripCommentsAndStrings(beforeText);
  const spawners = collectSpawners(after);
  if (spawners.size < 2) return [];
  const isNew = newlyDeclared(before, after);
  const newKeys = [...spawners.keys()].filter((k) => isNew.has(k));
  if (newKeys.length === 0) return [];

  const out = [];
  for (const nu of newKeys) {
    const nuRefs = spawners.get(nu);
    const counts = new Map();
    for (const [other, refs] of spawners) {
      if (other === nu) continue;
      for (const id of refs) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const missing = [];
    for (const [id, cnt] of counts) {
      if (cnt >= 2 && id !== nu && !nuRefs.has(id)) missing.push(id);
    }
    if (missing.length > 0) out.push({ spawner: nu, missing: missing.sort() });
  }
  return out;
}
