// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolvePlanPanel, PLAN_ANGLES, runPlanPanel, renderChosenApproach } from "../scripts/lib/plan-panel.mjs";

test("resolvePlanPanel: off by default; 'on' -> 3; an int is clamped 2..5", () => {
  assert.equal(resolvePlanPanel({}), 0);
  assert.equal(resolvePlanPanel({ RECKON_PLAN_PANEL: "0" }), 0);
  assert.equal(resolvePlanPanel({ RECKON_PLAN_PANEL: "off" }), 0);
  assert.equal(resolvePlanPanel({ RECKON_PLAN_PANEL: "on" }), 3);
  assert.equal(resolvePlanPanel({ RECKON_PLAN_PANEL: "1" }), 2, "floored at 2 — need a choice");
  assert.equal(resolvePlanPanel({ RECKON_PLAN_PANEL: "4" }), 4);
  assert.equal(resolvePlanPanel({ RECKON_PLAN_PANEL: "99" }), 5, "capped at 5");
  assert.equal(resolvePlanPanel({ RECKON_PLAN_PANEL: "junk" }), 0);
});

test("runPlanPanel: drafts N approaches from distinct angles and picks the highest-scored", async () => {
  const seenAngles = [];
  const { winner, scored } = await runPlanPanel({
    count: 3,
    generatePlan: (i, angle) => {
      seenAngles.push(angle.key);
      return { text: `plan ${i} via ${angle.key}` };
    },
    // score plan 1 highest
    scorePlans: (plans) => plans.map((p) => (p.index === 1 ? 9 : 3))
  });
  assert.deepEqual(seenAngles, [PLAN_ANGLES[0].key, PLAN_ANGLES[1].key, PLAN_ANGLES[2].key], "distinct angles per candidate");
  assert.equal(scored.length, 3);
  assert.equal(winner.index, 1, "the highest-scored approach wins");
  assert.equal(winner.score, 9);
});

test("runPlanPanel: ties break to the lowest index; a scorer error scores all 0 (still deterministic)", async () => {
  const tie = await runPlanPanel({
    count: 3,
    generatePlan: (i) => `p${i}`,
    scorePlans: (plans) => plans.map(() => 5) // all equal
  });
  assert.equal(tie.winner.index, 0, "equal scores -> lowest index");

  const errored = await runPlanPanel({
    count: 2,
    generatePlan: (i) => `p${i}`,
    scorePlans: () => { throw new Error("panel down"); }
  });
  assert.equal(errored.winner.index, 0, "a scorer fault -> all 0 -> lowest index (no crash)");
});

test("runPlanPanel: an empty/crashing generator is skipped; <2 usable plans -> no panel decision", async () => {
  // only one non-empty plan survives -> return it directly, scorePlans never called
  let scoreCalls = 0;
  const one = await runPlanPanel({
    count: 3,
    generatePlan: (i) => (i === 1 ? "the only real plan" : ""), // two empties + one real
    scorePlans: () => { scoreCalls += 1; return []; }
  });
  assert.equal(one.winner.text, "the only real plan");
  assert.equal(scoreCalls, 0, "no scoring when there is no choice");

  // all empty -> null winner
  const none = await runPlanPanel({ count: 2, generatePlan: () => "", scorePlans: () => [] });
  assert.equal(none.winner, null);
});

test("renderChosenApproach: guidance-not-a-cage; empty plan -> empty string", () => {
  assert.equal(renderChosenApproach(null), "");
  assert.equal(renderChosenApproach({ text: "" }), "");
  const d = renderChosenApproach({ text: "extract RoomIndex, wire systems to it" });
  assert.match(d, /CHOSEN APPROACH/);
  assert.match(d, /extract RoomIndex/);
  assert.match(d, /if .* infeasible or wrong[\s\S]*switch/i);
});
