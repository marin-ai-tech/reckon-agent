// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectRenderStateMutations } from "../scripts/lib/render-mutation-scan.mjs";

// FEEDBACK DA2: the agent put `score += bonus` in render() (runs every frame) → score inflation. No
// single-pass gate (unit / wiring / headless load) catches behavior over time; this static scan does.

test("detectRenderStateMutations: flags a new top-level game-state var accumulated in render (DA2)", () => {
  const before = "let score = 0;\nfunction render(){ ctx.fillText(score, 10, 10); }";
  const after = "let score = 0;\nlet levelTimeBonus = 0;\nfunction render(){ ctx.fillText(score, 10, 10); score += levelTimeBonus; }";
  assert.deepEqual(detectRenderStateMutations(before, after), [{ var: "score", fn: "render" }]);
});

test("detectRenderStateMutations: a mutation in a one-shot transition (not render) is not flagged", () => {
  const before = "let score = 0;\nfunction render(){ ctx.fillText(score, 10, 10); }";
  const after = "let score = 0;\nfunction onWin(){ score += levelTimeBonus; }\nfunction render(){ ctx.fillText(score, 10, 10); }";
  assert.deepEqual(detectRenderStateMutations(before, after), []);
});

test("detectRenderStateMutations: a render-LOCAL accumulator (loop counter) is not flagged", () => {
  const after = "let grid = [];\nfunction render(){ for (let i = 0; i < 10; i++){ ctx.fillRect(i, 0, 1, 1); } }";
  assert.deepEqual(detectRenderStateMutations("", after), []);
});

test("detectRenderStateMutations: a plain render-only cache assignment (not accumulation) is not flagged", () => {
  const after = "let lastFrame = 0;\nfunction render(){ lastFrame = Date.now(); }";
  assert.deepEqual(detectRenderStateMutations("", after), []);
});

test("detectRenderStateMutations: a pre-existing render mutation (not added this run) is not flagged", () => {
  const t = "let combo = 0;\nfunction render(){ combo += 1; }";
  assert.deepEqual(detectRenderStateMutations(t, t), []);
});

test("detectRenderStateMutations: catches .push growth and draw()/the other render names", () => {
  const before = "let trail = [];\nfunction draw(){ trail.forEach((p) => ctx.fillRect(p.x, p.y, 1, 1)); }";
  const after = "let trail = [];\nfunction draw(){ trail.push({ x: 1, y: 2 }); trail.forEach((p) => ctx.fillRect(p.x, p.y, 1, 1)); }";
  assert.deepEqual(detectRenderStateMutations(before, after), [{ var: "trail", fn: "draw" }]);
});
