// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (Cursor-port operator — P0 UX task): the agent shipped `def _register_work_hotkeys(...): _register_work_hotkeys(cfg, state)`
// — a function that calls ITSELF unconditionally, i.e. infinite recursion that crashes at runtime (on resume-from-pause).
// The run had no gate/tests, and `node --check` / `pyflakes` don't flag it (it's syntactically valid), so nothing caught
// it. This is exactly the high-precision, execution-free structural class the plugin should catch: a function whose body
// UNCONDITIONALLY calls itself — a self-call at the body's BASE indentation, reached before any guard (an `if`/`return`
// base case). Narrow on purpose: a self-call nested in a conditional/loop, or after a base-level branch/return, is NOT
// flagged (that's legitimate recursion). Python (`def`) + conventionally-indented JS (`function`); advisory, FP-biased.

import { stripCommentsAndStrings } from "./code-text.mjs";

// A named function definition — Python `def`, JS `function`. (Arrow / method-shorthand forms are intentionally out of
// scope: harder to span, and the crash class is overwhelmingly a named function calling itself.)
const DEF_RE = /^([ \t]*)(?:export\s+)?(?:async\s+)?(?:def|function)\s+\*?\s*([A-Za-z_$][\w$]*)\s*\(/;

// A base-level line that BRANCHES or transfers control BEFORE the self-call — a possible base case, so we bail (don't
// flag) to keep legitimate recursion clean.
const GUARD_RE = /^\s*(?:return|raise|throw|yield|if|elif|else|for|while|with|try|except|finally|switch|case|match|break|continue|goto|and|or)\b/;

function indentWidth(line) {
  const m = String(line).match(/^[ \t]*/);
  return m ? m[0].replace(/\t/g, "    ").length : 0;
}

// Every function whose body UNCONDITIONALLY calls itself → infinite recursion. Returns [{ name, line }] (1-based).
export function detectSelfRecursion(text) {
  const lines = stripCommentsAndStrings(String(text ?? "")).split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const def = lines[i].match(DEF_RE);
    if (!def) continue;
    const name = def[2];
    const defIndent = indentWidth(def[1]);
    // A self-call: a bare `name(`, an assignment `x = name(`, or a method `self.name(` / `this.name(`, optionally awaited.
    const selfRe = new RegExp(`^\\s*(?:(?:const|let|var)\\s+)?(?:[\\w$.]+\\s*=\\s*)?(?:await\\s+)?(?:self\\.|this\\.)?${name}\\s*\\(`);
    let baseIndent = -1;
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (line.trim() === "") continue;              // blank
      const ind = indentWidth(line);
      if (ind <= defIndent) break;                   // dedent to the def level → end of body
      if (baseIndent === -1) baseIndent = ind;        // first body line sets the base (unconditional) level
      if (ind !== baseIndent) continue;               // deeper → nested in a block, not unconditional
      if (selfRe.test(line)) { out.push({ name, line: j + 1 }); break; } // unconditional self-call → infinite recursion
      if (GUARD_RE.test(line)) break;                 // a base-level branch/return first → a base case may exist; bail
    }
  }
  return out;
}

// Self-recursions NET-ADDED this run (by function name): a function that recurses now but didn't in `before`. A new
// file (`before` null/"") counts all of its self-recursions as added.
export function detectAddedSelfRecursion(before, after) {
  const had = new Set(detectSelfRecursion(before ?? "").map((r) => r.name));
  return detectSelfRecursion(after ?? "").filter((r) => !had.has(r.name));
}
