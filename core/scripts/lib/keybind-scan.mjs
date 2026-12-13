// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK BD1: the AW2 soft directive ("verify the key is free, and say you did") was defeated by a
// CONFABULATED verification — the agent bound a minimap toggle to 'M', reported "verified M is unused",
// but 'M' was already the mute key, so the new binding was dead code behind the earlier handler's
// `return`. Any claim the model makes — including "I verified X is free" — cannot be trusted. So check
// it PROGRAMMATICALLY (the tester's recommendation): scan the changed file for a newly-added key
// binding that collides with a key already handled before the run, and warn. Structural, not a nudge —
// the same move as BA3 disk-reconciliation for the edit accounting.
//
// FEEDBACK BG2: two refinements after live use. (1) FALSE POSITIVE — a key handled under DISTINCT
// state guards (`&& gameState === STATE_STATS` vs `=== STATE_DAILY`) is legitimate multi-state handling,
// not shadowing; don't flag it. (2) FALSE NEGATIVE — movement was a `switch (key) { case 'd': }`, which
// the `=== 'x'` patterns missed, so a real 'D' collision slipped through; recognize the `case` form too.

import { stripComments } from "./code-text.mjs";
import { forEachMatch } from "./regex-count.mjs";

// Match a keyboard-style comparison against a string literal: `.key === 'm'`, `event.key == "M"`,
// `.code === 'KeyM'`, also `!==`, with an optional `.toLowerCase()/.toUpperCase()` before the operator.
const KEY_LITERAL_RE =
  /\b(key|code)\s*(?:\.\s*to(?:Lower|Upper)Case\s*\(\s*\)\s*)?[=!]==?\s*(['"])([^'"]+)\2/gi;
// Numeric keyCode/which comparison: `.keyCode === 77`, `e.which == 65`.
const KEY_CODE_RE = /\b(?:keyCode|which)\s*[=!]==?\s*(\d{1,3})\b/gi;
// FEEDBACK BG2: a `switch (e.key)` arm — `case 'd':` / `case "ArrowUp":`. Restricted to keyboard-ish
// values (single char or a known named key) so ordinary string switches don't register as bindings.
const KEY_CASE_RE = /\bcase\s+(['"])([A-Za-z0-9]|Escape|Tab|Enter|Space|Backspace|Arrow(?:Up|Down|Left|Right)| )\1\s*:/g;
// A nearby state guard that makes a handler conditional on a screen/mode, e.g. `gameState === STATE_DAILY`.
const STATE_GUARD_RE = /\b(?:gameState|state|mode|screen|scene|view|phase|status)\s*[=!]==?\s*([A-Za-z_$][\w$.]*)/g;

const GUARD_WINDOW = 200;

function normalizeKey(prop, raw) {
  if (prop && prop.toLowerCase() === "code") {
    const m = /^Key([A-Za-z])$/.exec(raw) || /^Digit(\d)$/.exec(raw);
    if (m) return m[1].toUpperCase();
  }
  return raw.length === 1 ? raw.toUpperCase() : raw;
}

function codeToKey(code) {
  const n = Number(code);
  if (n >= 65 && n <= 90) return String.fromCharCode(n); // A-Z
  if (n >= 48 && n <= 57) return String.fromCharCode(n); // 0-9
  return null;
}

// The nearest state-guard token to a handler at `index` (within a small window), or null if the
// handler is unconditional. Used to tell legitimate multi-state handling from real shadowing.
function guardNear(text, index) {
  const start = Math.max(0, index - GUARD_WINDOW);
  const window = text.slice(start, index + GUARD_WINDOW);
  const rel = index - start;
  let best = null;
  let bestDist = Infinity;
  forEachMatch(window, STATE_GUARD_RE, (m) => {
    const dist = Math.abs(m.index - rel);
    if (dist < bestDist) {
      bestDist = dist;
      best = m[1];
    }
  });
  return best;
}

// Every keyboard binding in `text` as { key, guard } (guard = the state it's gated on, or null).
export function extractKeyOccurrences(text) {
  const occ = [];
  if (typeof text !== "string" || !text) return occ;
  const push = (key, index) => {
    if (!key) return;
    occ.push({ key, guard: guardNear(text, index) });
  };
  forEachMatch(text, KEY_LITERAL_RE, (m) => push(normalizeKey(m[1], m[3]), m.index));
  forEachMatch(text, KEY_CODE_RE, (m) => push(codeToKey(m[1]), m.index));
  forEachMatch(text, KEY_CASE_RE, (m) => push(normalizeKey(null, m[2]), m.index));
  return occ;
}

// Count how many times each (normalized) key is matched in a keyboard comparison in `text`.
export function countKeyBindings(text) {
  const counts = new Map();
  for (const { key } of extractKeyOccurrences(text)) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

// True when every handler for a key is gated on a DISTINCT, non-null state — i.e. they are mutually
// exclusive (an Escape handled separately per screen), so a new one does not shadow an existing one.
function allMutuallyExclusive(guards) {
  if (guards.some((g) => g == null)) return false;
  return new Set(guards).size === guards.length;
}

// A collision is a key the run handles MORE often than before AND that was ALREADY handled before the
// run — i.e. the agent added a binding for a key an existing handler already claims — UNLESS every
// handler for that key is gated on a distinct state (legitimate multi-state handling). Returns a
// sorted array of { key, before, after }. A brand-new file (before="") flags nothing.
export function detectAddedKeyCollisions(beforeRaw, afterRaw) {
  // FEEDBACK BV3: strip comments (keep strings — key chars are string literals) so a key mentioned
  // only in a comment isn't read as a real binding.
  const beforeOcc = extractKeyOccurrences(stripComments(beforeRaw));
  const afterOcc = extractKeyOccurrences(stripComments(afterRaw));
  const beforeByKey = new Map();
  for (const o of beforeOcc) beforeByKey.set(o.key, (beforeByKey.get(o.key) ?? 0) + 1);
  const afterByKey = new Map();
  for (const o of afterOcc) {
    if (!afterByKey.has(o.key)) afterByKey.set(o.key, []);
    afterByKey.get(o.key).push(o);
  }
  const collisions = [];
  for (const [key, occs] of afterByKey) {
    const afterCount = occs.length;
    const beforeCount = beforeByKey.get(key) ?? 0;
    if (beforeCount >= 1 && afterCount > beforeCount && !allMutuallyExclusive(occs.map((o) => o.guard))) {
      collisions.push({ key, before: beforeCount, after: afterCount });
    }
  }
  return collisions.sort((a, b) => a.key.localeCompare(b.key));
}
