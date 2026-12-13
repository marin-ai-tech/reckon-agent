// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (strategy — front/back обкатка): the structural scanner suite was tuned on a GAME polygon
// (canvas / game-loop). An applicability audit classified each scanner: the majority are LANGUAGE-GENERAL —
// they work on any JS/TS/Python code (dead-code, undeclared-call, frozen-const, self-cancel, test-removal,
// god-file, unresolved-import, missing-tests/parity, profile-first). FIVE are GAME-ORIENTED: they key on
// game-loop / grid / render idioms and can ONLY true-positive on those, so on web/backend code they are pure
// false-positive NOISE (advisory footer warnings, not a NOT-DONE — but noise that erodes trust):
//   • keybind        — keyboard-binding collisions (web/backends have no key handling in a loop)
//   • reset          — asymmetric state reset across resetGame()/startLevel() init tiers
//   • occupancy      — a spawner placing {row,col} cells without a grid/occupied exclusion check
//   • undo-coverage  — state reset in init but not mirrored in snapshotState()/undoMove()
//   • render-mutation— module-state accumulation (+=/++/push) inside render()/draw() functions
//
// `RECKON_SCANNERS=core` runs ONLY the generalizable scanners (skips the five above); the default (`all`,
// or unset) preserves current behavior. This is the instrument for the live FP-rate measurement on real
// web/backend repos — a project-type AUTO-gate (suppress the game set unless the repo shows game-loop signal)
// is deferred until that data confirms the detector. See strategy/SCANNER-APPLICABILITY-AUDIT.md.

export const GAME_ORIENTED_SCANNERS = Object.freeze([
  "keybind",
  "reset",
  "occupancy",
  "undo-coverage",
  "render-mutation"
]);

// Resolve the scanner profile: "core" (generalizable only) or "all" (everything, the default). An unknown or
// empty value is treated as "all" so a typo can never silently drop the general scanners.
export function resolveScannerProfile(env = process.env) {
  const raw = String(env?.RECKON_SCANNERS ?? "").trim().toLowerCase();
  return raw === "core" ? "core" : "all";
}

// True when the GAME-ORIENTED scanners should run this session (i.e. NOT the `core` profile).
export function gameScannersEnabled(env = process.env) {
  return resolveScannerProfile(env) !== "core";
}
