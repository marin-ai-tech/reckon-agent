// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK DA2: a stateful per-frame bug that NO single-pass gate catches — the agent put `score += bonus`
// inside render() (called ~60×/sec), so the score inflated while the win screen was up. A unit test (the
// pure bonus fn is right), a wiring check (the call exists — just in the wrong place), and a headless
// load-smoke (one pass, no frames) all stayed green; behavior OVER TIME is outside what a gate executes.
// The cheap static catch (the tester's suggestion): render() must not MUTATE game state. This scanner
// flags a top-level game-state var that the run NEWLY *accumulates* (+=/-=/++/.push — the inflation
// signature) inside a render/draw function. Narrow on purpose (accumulation only, module-scope only, new
// only) to stay high-signal; a plain render-only cache assignment (`lastFrame = now`) does NOT fire.
// Advisory and FP-biased (a render-bookkeeping counter like `frameCount++` may be flagged — dismissable).

import { stripCommentsAndStrings } from "./code-text.mjs";
import { findFunctionBody } from "./reset-scan.mjs";
import { declaredVars } from "./dead-code-scan.mjs";

// Functions that run every frame (the render half of a game loop) — mutating game state here is the bug.
const RENDER_NAMES = [
  "render", "draw", "paint", "renderFrame", "drawFrame", "renderGame", "drawGame",
  "renderHUD", "drawHUD", "renderScene", "drawScene"
];

function braceDepthAt(text, index) {
  let depth = 0;
  for (let i = 0; i < index; i += 1) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
  }
  return depth;
}

// Module-scope (brace-depth 0) let/var declarations — the game-state bindings.
function moduleScopeVars(text) {
  const out = new Set();
  const re = /\b(?:let|var)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (braceDepthAt(text, m.index) === 0) out.add(m[1]);
  }
  return out;
}

// Names ACCUMULATED in a body: `X += … / -= / *= / /= / %= / **=`, `X++ / ++X / X-- / --X`, `X.push( /
// X.unshift(`. These change a numeric/array value over repeated calls — the per-frame inflation signature.
function accumulatedVars(body) {
  const names = new Set();
  for (const m of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*(?:\+=|-=|\*=|\/=|%=|\*\*=)/g)) names.add(m[1]);
  for (const m of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*(?:\+\+|--)/g)) names.add(m[1]);
  for (const m of body.matchAll(/(?:\+\+|--)\s*([A-Za-z_$][\w$]*)\b/g)) names.add(m[1]);
  for (const m of body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*(?:push|unshift)\s*\(/g)) names.add(m[1]);
  return names;
}

// Flag a top-level game-state var the run NEWLY accumulates inside a render/draw function. Returns sorted
// { var, fn } rows. Best-effort/advisory: only fires for module-scope vars accumulated this run inside a
// render-named function and NOT declared locally there.
export function detectRenderStateMutations(beforeRaw, afterRaw) {
  const after = stripCommentsAndStrings(afterRaw);
  const before = stripCommentsAndStrings(beforeRaw);
  const globals = moduleScopeVars(after);
  if (globals.size === 0) return [];

  const seen = new Set();
  const rows = [];
  for (const fn of RENDER_NAMES) {
    const afterBody = findFunctionBody(after, fn);
    if (afterBody == null) continue;
    const locals = declaredVars(afterBody); // a var declared inside render is render-local, not game state
    const beforeBody = findFunctionBody(before, fn);
    const beforeAcc = beforeBody == null ? new Set() : accumulatedVars(beforeBody);
    for (const name of accumulatedVars(afterBody)) {
      if (!globals.has(name) || locals.has(name) || beforeAcc.has(name)) continue;
      const key = `${fn}:${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ var: name, fn });
    }
  }
  return rows.sort((a, b) => a.var.localeCompare(b.var));
}
