// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (benchmark T02 prop-r1 — "two defects hide each other"): a run added
// `eventBus.emit('crewDistress', {...})` with TWO arguments where the substrate's convention is
// `emit(name, world, data)` — three existing `emit(` calls in the SAME file, twenty lines above, all
// take three. The data object arrived in the world's position and the first real call crashed the
// Node tick with `world.query is not a function` — but the crash was masked by a SECOND defect (the
// feature was gated on a radio that doesn't exist), so no suite ever reached it: a feature that never
// runs cannot crash, and a crash that never happens cannot reveal the feature never runs. The static
// tell is exact and cheap: a NEW call to an existing API whose argument count differs from EVERY
// existing call of the same API in the same file. Listed, never blocked — the same advisory tier as
// duplicate declarations and re-tuned constants: a false item costs one output line, a miss costs a
// crash no suite can reach.

const CALL_RE = /(?<![\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g;
// Names too generic to carry a convention (their arity legitimately varies everywhere).
const GENERIC_CALLEES = new Set([
  "if", "for", "while", "switch", "catch", "return", "function", "super", "constructor",
  "console.log", "console.error", "console.warn", "print", "len", "range", "str", "int", "float",
  "require", "import", "assert", "isinstance", "getattr", "setattr", "hasattr"
]);
const MIN_EXISTING_CALLS = 2; // a convention needs at least two agreeing witnesses

// Count top-level (depth-0) arguments of the call whose opening paren sits at `openIdx`.
// String/template/comment-aware enough for real code; returns null when the call never closes
// (multi-line beyond the slice) — an unclosed call is "undecidable", never a finding.
function countArgs(text, openIdx) {
  let depth = 0;
  let args = 0;
  let sawToken = false;
  let quote = null;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      sawToken = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      if (depth > 1) sawToken = true;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) return sawToken ? args + 1 : 0;
      continue;
    }
    if (depth === 1 && ch === ",") {
      args += 1;
      continue;
    }
    if (depth >= 1 && !/\s/.test(ch)) sawToken = true;
  }
  return null;
}

/** All calls `{ name, args }` found in `text` (args === null for calls that don't close inside it). */
export function callArities(text) {
  const out = [];
  const s = String(text ?? "");
  for (const m of s.matchAll(CALL_RE)) {
    const name = m[1];
    const tail = name.split(".").pop();
    // skip declarations ("function emit(", "def emit(") — they are signatures, not calls
    const before = s.slice(Math.max(0, m.index - 12), m.index);
    if (/(?:function|def|class)\s+$/.test(before)) continue;
    if (GENERIC_CALLEES.has(name) || GENERIC_CALLEES.has(tail)) continue;
    out.push({ name: tail, args: countArgs(s, m.index + m[0].length - 1) });
  }
  return out;
}

/**
 * New calls (on the diff's ADDED lines for this file) whose arity differs from EVERY existing call of
 * the same callee in the file's PRE-CHANGE content. Fires only when the existing calls AGREE on one
 * arity (≥2 witnesses) — a callee whose existing arity already varies carries no convention to break.
 * Returns [{ name, args, expected, witnesses }] capped at 4.
 */
export function newCallArityMismatches(beforeContent, addedLines) {
  const existing = new Map(); // name -> Map(arity -> count)
  for (const c of callArities(beforeContent)) {
    if (c.args === null) continue;
    if (!existing.has(c.name)) existing.set(c.name, new Map());
    const m = existing.get(c.name);
    m.set(c.args, (m.get(c.args) ?? 0) + 1);
  }
  const out = [];
  const seen = new Set();
  for (const line of Array.isArray(addedLines) ? addedLines : []) {
    for (const c of callArities(line)) {
      if (c.args === null || seen.has(`${c.name}:${c.args}`)) continue;
      const arities = existing.get(c.name);
      if (!arities || arities.size !== 1) continue; // no convention, or a varying one
      const [[expected, witnesses]] = [...arities];
      if (witnesses < MIN_EXISTING_CALLS || c.args === expected) continue;
      seen.add(`${c.name}:${c.args}`);
      out.push({ name: c.name, args: c.args, expected, witnesses });
      if (out.length >= 4) return out;
    }
  }
  return out;
}
