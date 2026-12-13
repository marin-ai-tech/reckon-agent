// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { countKeyBindings, detectAddedKeyCollisions } from "../scripts/lib/keybind-scan.mjs";

// FEEDBACK BD1: the AW2 "verify the key is free" directive was defeated by a confabulated check — the
// agent bound a toggle to 'M' (already mute) and reported it verified-free. Detect such collisions
// programmatically from the code instead of trusting the model's claim.

test("countKeyBindings: counts keyboard comparisons, normalizing case / code / keyCode", () => {
  const counts = countKeyBindings(
    `if (e.key === "m") mute(); else if (e.key === 'M') other(); if (x.code === "KeyM") z(); if (e.keyCode === 77) w();`
  );
  assert.equal(counts.get("M"), 4, "'m', 'M', 'KeyM', and keyCode 77 all normalize to M");
  assert.equal(countKeyBindings("").size, 0);
  assert.equal(countKeyBindings(null).size, 0);
});

test("detectAddedKeyCollisions: flags a newly-added binding for an already-handled key (BD1)", () => {
  const before = `if (e.key === "m") { toggleMute(); return; }\nif (e.key === "f") toggleFX();`;
  const after = before + `\nif (e.key === "M") { toggleMiniMap(); }`;
  const collisions = detectAddedKeyCollisions(before, after);
  assert.equal(collisions.length, 1);
  assert.deepEqual(collisions[0], { key: "M", before: 1, after: 2 });
});

test("detectAddedKeyCollisions: a genuinely-free new key is not flagged", () => {
  const before = `if (e.key === "m") toggleMute();`;
  const after = before + `\nif (e.key === "N") toggleMiniMap();`;
  assert.deepEqual(detectAddedKeyCollisions(before, after), []);
});

test("detectAddedKeyCollisions: a key only present after the run (new file / not pre-existing) is not flagged", () => {
  // before="" simulates a brand-new file — nothing pre-existing to collide with.
  assert.deepEqual(detectAddedKeyCollisions("", `if (e.key === "M") x();`), []);
  // unchanged file -> no collision
  const t = `if (e.key === "m") mute();`;
  assert.deepEqual(detectAddedKeyCollisions(t, t), []);
});

test("detectAddedKeyCollisions: catches a collision with a switch/case binding (FEEDBACK BG2 false-negative)", () => {
  // Movement is a `switch (e.key) { case 'd': }`; the agent binds a toggle to === 'd'/'D'. The old
  // scanner only saw `=== 'x'` and missed the conflict, breaking right-movement (C13 recurrence).
  const before = `switch (e.key) { case "w": up(); break; case "d": case "D": right(); break; }`;
  const after = before + `\nif (e.key === "d" || e.key === "D") { toggleDaily(); return; }`;
  const collisions = detectAddedKeyCollisions(before, after);
  assert.equal(collisions.length, 1);
  assert.equal(collisions[0].key, "D");
});

test("detectAddedKeyCollisions: state-guarded handlers for the same key are not flagged (FEEDBACK BG2 false-positive)", () => {
  // Escape is handled per-screen under distinct gameState guards — a new STATE_DAILY Escape is
  // legitimate multi-state handling, not shadowing.
  const before =
    `if (e.key === "Escape" && gameState === STATE_STATS) closeStats();\n` +
    `if (e.key === "Escape" && gameState === STATE_SETTINGS) closeSettings();`;
  const after = before + `\nif (e.key === "Escape" && gameState === STATE_DAILY) closeDaily();`;
  assert.deepEqual(detectAddedKeyCollisions(before, after), []);
  // But an UNGUARDED duplicate of a guarded key is still flagged.
  const afterUnguarded = before + `\nif (e.key === "Escape") doSomething();`;
  assert.equal(detectAddedKeyCollisions(before, afterUnguarded).length, 1);
});
