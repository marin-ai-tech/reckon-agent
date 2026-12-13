// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolveScannerProfile, gameScannersEnabled, GAME_ORIENTED_SCANNERS } from "../scripts/lib/scanner-profile.mjs";

// FEEDBACK (strategy — front/back обкатка): RECKON_SCANNERS=core runs only the generalizable scanners; the
// game-oriented set (keybind/reset/occupancy/undo-coverage/render-mutation) is noise on web/backend code.

test("resolveScannerProfile: 'core' opts into the generalizable-only set; everything else is 'all'", () => {
  assert.equal(resolveScannerProfile({ RECKON_SCANNERS: "core" }), "core");
  assert.equal(resolveScannerProfile({ RECKON_SCANNERS: "CORE" }), "core", "case-insensitive");
  assert.equal(resolveScannerProfile({ RECKON_SCANNERS: " core " }), "core", "trimmed");
  assert.equal(resolveScannerProfile({}), "all", "default is all (current behavior)");
  assert.equal(resolveScannerProfile({ RECKON_SCANNERS: "all" }), "all");
  assert.equal(resolveScannerProfile({ RECKON_SCANNERS: "wat" }), "all", "unknown value never silently drops the general scanners");
});

test("gameScannersEnabled: off only under the core profile", () => {
  assert.equal(gameScannersEnabled({}), true, "default keeps the game scanners on");
  assert.equal(gameScannersEnabled({ RECKON_SCANNERS: "all" }), true);
  assert.equal(gameScannersEnabled({ RECKON_SCANNERS: "core" }), false, "core skips the game scanners");
});

test("GAME_ORIENTED_SCANNERS: the audited five, frozen", () => {
  assert.deepEqual(GAME_ORIENTED_SCANNERS, ["keybind", "reset", "occupancy", "undo-coverage", "render-mutation"]);
  assert.throws(() => { GAME_ORIENTED_SCANNERS.push("x"); }, "list is frozen");
});
