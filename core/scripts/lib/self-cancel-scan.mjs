// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK DE4: a "set-then-undo" dead effect. A fire-ignition wrote `nf = 1` and then, in the SAME
// straight-line scope, unconditionally undid it (`nf = Math.max(0, nf - 1)` -> 0) before the value was ever
// used — so the fire could never persist and the whole hazard was dead (passed every gate: node --check,
// regression, boot). Same family as the frozen-const dead feature (CO2): the code looks wired but the effect
// is provably cancelled. This scanner flags a simple variable set to a POSITIVE integer constant and then
// UNCONDITIONALLY reduced to <= 0 in the same straight-line block, before any read of it. Narrow on purpose
// (positive literal, unconditional reduce, no intervening read/branch) so a normal countdown — where the set
// is a separate/conditional event — does NOT fire. Advisory and FP-biased.

import { stripCommentsAndStrings } from "./code-text.mjs";
import { forEachMatch } from "./regex-count.mjs";

// `X = <positive int>` where X is a simple identifier (not `obj.x`). Captures X and the value.
const POS_SET_RE = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*=\s*(\d+)\b/g;
// Tokens that end the straight-line region after the set (a branch / new block / control transfer).
const BRANCH_RE = /[{}?]|\b(?:if|else|for|while|switch|case|do|try|catch|finally|return|break|continue)\b/;

// If `stmt` unconditionally reduces `name`, return how: { clamps } (Math.max(0,…) keeps it >= 0 but loses
// the positive value) or { amount } (a plain subtraction by a constant). Returns null otherwise.
function reduceOf(stmt, name) {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let m;
  if ((m = new RegExp(`^\\s*${n}\\s*=\\s*Math\\.max\\(\\s*0\\s*,\\s*${n}\\s*-\\s*(\\d+)\\s*\\)\\s*$`).exec(stmt))) {
    return { clamps: true, amount: Number(m[1]) };
  }
  if ((m = new RegExp(`^\\s*${n}\\s*=\\s*${n}\\s*-\\s*(\\d+)\\s*$`).exec(stmt))) {
    return { clamps: false, amount: Number(m[1]) };
  }
  if ((m = new RegExp(`^\\s*${n}\\s*-=\\s*(\\d+)\\s*$`).exec(stmt))) {
    return { clamps: false, amount: Number(m[1]) };
  }
  if (new RegExp(`^\\s*(?:${n}\\s*--|--\\s*${n})\\s*$`).test(stmt)) {
    return { clamps: false, amount: 1 };
  }
  return null;
}

function selfCancelledVars(text) {
  const flagged = new Set();
  forEachMatch(text, POS_SET_RE, (set) => {
    const name = set[1];
    const setVal = Number(set[2]);
    if (setVal <= 0) return;
    const nameRe = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    // Walk the statements after the set, in order, staying in the same straight-line block.
    const rest = text.slice(set.index + set[0].length);
    const statements = rest.split(";");
    for (let i = 0; i < statements.length && i < 8; i += 1) {
      const stmt = statements[i];
      if (BRANCH_RE.test(stmt)) break; // left the straight-line block / hit a condition
      const red = reduceOf(stmt, name);
      if (red) {
        // The set is dead if the reduce provably drives the positive value to <= 0 with no use in between.
        if (red.clamps || setVal <= red.amount) flagged.add(name);
        break;
      }
      if (nameRe.test(stmt)) break; // the value was read/used before any cancel -> not dead
    }
  });
  return flagged;
}

// Flag a variable the run NEWLY makes self-cancelling (set to a positive constant then unconditionally
// reduced to <= 0 before use, in the same straight-line scope). Returns sorted { var } rows.
export function detectSelfCancel(beforeRaw, afterRaw) {
  const after = selfCancelledVars(stripCommentsAndStrings(afterRaw));
  if (after.size === 0) return [];
  const before = selfCancelledVars(stripCommentsAndStrings(beforeRaw));
  const out = [];
  for (const name of after) {
    if (!before.has(name)) out.push({ var: name });
  }
  return out.sort((a, b) => a.var.localeCompare(b.var));
}
