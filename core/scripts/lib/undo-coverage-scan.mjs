// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK CO1: the recurring undo-coverage gap — new gameplay state is reset in an init function (so it
// IS per-game/level state) but left out of the snapshot/undo functions, so it is silently lost on undo
// (flipZones/flipCooldown, pulseMines, the earlier 13-field fix). The v0.71 soft directive ("add new
// state to snapshot/undo too") FAILED its live behavioral test, so add the structural net the directive
// couldn't replace: a NEW state var reset in an init path but referenced in NEITHER the snapshot NOR the
// undo function is flagged. Conservative — only fires when the project actually has snapshot/undo.

import { stripCommentsAndStrings } from "./code-text.mjs";
import { findFunctionBody, extractResetVars } from "./reset-scan.mjs";
import { declaredVars } from "./dead-code-scan.mjs";

const INIT_NAMES = [
  "resetGame", "newGame", "restartGame", "resetBoard", "initGame", "resetState",
  "startLevel", "nextLevel", "initLevel", "loadLevel", "beginLevel", "startRound", "nextRound"
];
const SNAPSHOT_NAMES = ["snapshotState", "saveState", "captureState", "snapshot"];
const UNDO_NAMES = ["undoMove", "undoState", "restoreState", "restoreSnapshot", "undo", "loadState"];

function firstBody(text, names) {
  for (const name of names) {
    const body = findFunctionBody(text, name);
    if (body != null) return body;
  }
  return null;
}

function referencesVar(body, name) {
  return new RegExp(`\\b${name}\\b`).test(body);
}

// New state vars reset in an init path but covered by neither snapshot nor undo. Returns { var } rows.
// Best-effort: requires a snapshot AND an undo function to exist (the project has an undo system) and an
// init function with the reset; only flags vars the run newly declared.
export function detectUndoCoverageGaps(beforeRaw, afterRaw) {
  const after = stripCommentsAndStrings(afterRaw);
  const before = stripCommentsAndStrings(beforeRaw);
  const snapshot = firstBody(after, SNAPSHOT_NAMES);
  const undo = firstBody(after, UNDO_NAMES);
  if (snapshot == null || undo == null) return [];

  // State reset in any init function this run (gameplay state that should survive undo).
  const resetState = new Set();
  for (const name of INIT_NAMES) {
    const body = findFunctionBody(after, name);
    if (body != null) for (const v of extractResetVars(body)) resetState.add(v);
  }
  if (resetState.size === 0) return [];

  const beforeDeclared = declaredVars(before);
  const newDeclared = declaredVars(after);

  const out = [];
  for (const v of resetState) {
    if (!newDeclared.has(v) || beforeDeclared.has(v)) continue; // only state the run newly declared
    if (!referencesVar(snapshot, v) && !referencesVar(undo, v)) {
      out.push({ var: v });
    }
  }
  return out.sort((a, b) => a.var.localeCompare(b.var));
}
