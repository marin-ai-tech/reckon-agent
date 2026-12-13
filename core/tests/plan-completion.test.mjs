// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM "agentic uncertainty" (arXiv:2602.06948) — through its asymmetry, not its instrument.
//
// The paper measures self-assessment on 100 SWE-bench Pro tasks across three frontier models, in four modes.
// Every model is badly calibrated: on tasks they FAILED they still forecast success 62% of the time. The usable
// number is the other one — on tasks they PASSED they expressed doubt only 11% of the time. Confidence is
// constant and therefore uninformative; doubt is rare and therefore precise. Its best mode (adversarial
// post-execution) still leaves 45% of assessments overconfident, which is why none of its instruments gates
// anything here.
//
// What this engine was missing is the DOUBT half. The run's plan is the model's own pre-patch statement of
// intent — the paper's better-calibrated view, because seeing the patch anchors an assessor on its surface
// plausibility. `planAllComplete` was consulted three times mid-run to nudge the model ONWARD and never once at
// finish() to test the claim, and the checklist never left runAgent at all.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  pendingPlanSteps,
  planCompletionState,
  planPendingHoldMessage,
  planUnfinishedReason,
  allowUnfinishedPlan
} from "../scripts/lib/plan-completion.mjs";
import { buildRunVerdict, verdictLine } from "../scripts/lib/verdict.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const PLAN = [
  { description: "add the CrewDistressSystem class in src/crew.js", status: "completed" },
  { description: "register it in the pipeline in src/sim.js", status: "pending" },
  { description: "mirror the change in the python backend", status: "in_progress" }
];

test("the checklist is read for doubt only — a completed plan is never evidence of anything", () => {
  assert.deepEqual(pendingPlanSteps(PLAN), [
    "register it in the pipeline in src/sim.js",
    "mirror the change in the python backend"
  ]);
  const state = planCompletionState(PLAN);
  assert.deepEqual({ steps: state.steps, completed: state.completed, incomplete: state.incomplete }, {
    steps: 3,
    completed: 1,
    incomplete: true
  });

  // A fully-ticked plan produces NO signal — not "verified", not "confirmed", nothing. That asymmetry is the
  // safety property: the paper's whole finding is that a model saying it succeeded means almost nothing, so a
  // checklist the model ticked itself must never be able to prove a run.
  const done = planCompletionState(PLAN.map((s) => ({ ...s, status: "completed" })));
  assert.equal(done.incomplete, false);
  assert.equal(planPendingHoldMessage(done), null);
  assert.equal(planUnfinishedReason(done), null);

  // A one-step plan is a formality and an absent plan is a run that never planned. Both are silence, not doubt —
  // holding a run on either would spend a turn to learn nothing.
  assert.equal(planCompletionState([{ description: "fix it", status: "pending" }]).incomplete, false);
  assert.equal(planCompletionState([]).incomplete, false);
  assert.equal(planCompletionState(undefined).incomplete, false);
  assert.deepEqual(pendingPlanSteps(null), []);
});

test("the hold names the steps and offers both honest exits, so an untidy plan is not an accusation", () => {
  const hold = planPendingHoldMessage(planCompletionState(PLAN));
  assert.match(hold, /finish refused \(one-time check\)/);
  assert.match(hold, /register it in the pipeline in src\/sim\.js/, "it names what it is talking about");
  assert.match(hold, /2 marked completed|1 is marked completed/);
  // Both answers END the run: do the work, or say the step is moot and mark it. A model that merely forgot to
  // tick a box pays one turn, never a failed verdict.
  assert.match(hold, /Do the remaining work/);
  assert.match(hold, /mark it completed/);
  assert.match(hold, /it will be accepted either way/);
});

test("the verdict reason fires only after the run DECLINED to reconcile, and names its lift", () => {
  const reason = planUnfinishedReason(planCompletionState(PLAN));
  assert.match(reason, /2 of 3 planned targets/);
  assert.match(reason, /asked to reconcile this and finished anyway/, "the reason states the run had its chance");

  const verdict = buildRunVerdict({ write: true, gate: null, planUnreconciled: reason });
  assert.equal(verdict.done, false);
  assert.equal(verdict.reasons[0].code, "plan-unfinished");
  assert.equal(verdict.reasons[0].flag, "RECKON_ALLOW_UNFINISHED_PLAN=1");
  assert.match(verdictLine(verdict), /NOT DONE/);
  assert.match(verdictLine(verdict), /lift with RECKON_ALLOW_UNFINISHED_PLAN=1/);

  // Passing no signal is the ordinary case and must stay silent — the verdict is a veto list, so anything that
  // speaks without cause turns every clean run red.
  assert.equal(buildRunVerdict({ write: true, gate: null }).done, true);
  assert.equal(buildRunVerdict({ write: true, gate: null, planUnreconciled: null }).done, true);

  assert.equal(allowUnfinishedPlan({ RECKON_ALLOW_UNFINISHED_PLAN: "1" }), true);
  assert.equal(allowUnfinishedPlan({ RECKON_ALLOW_UNFINISHED_PLAN: "0" }), false);
  assert.equal(allowUnfinishedPlan({}), false);
});

// ── the wiring, over the real runAgent ────────────────────────────────────────────────────────────

const STEPS_ARG = {
  steps: [
    { description: "add the CrewDistressSystem class in src/crew.js", status: "completed" },
    { description: "register it in the pipeline in src/sim.js", status: "pending" },
    { description: "mirror the change in the python backend", status: "pending" }
  ]
};

function seedWorkspace(cwd) {
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src/crew.js"), "// systems\n", "utf8");
  fs.writeFileSync(path.join(cwd, "src/sim.js"), "export function tick(w) {}\n", "utf8");
}

const EDIT = {
  name: "edit_file",
  args: { path: "src/crew.js", old_string: "// systems", new_string: "// systems\nexport class CrewDistressSystem { update(w) {} }" }
};

// `reconcile` decides what the model does AFTER the hold: null = call finish again unchanged (declines), or a
// steps argument = update_plan and then finish (reconciles).
async function driveRun(cwd, steps, { reconcile = null, chainPlan = null } = {}) {
  const progress = [];
  let held = false;
  const mock = installFetchMock((url, init, index) => {
    let fn;
    if (index < steps.length) {
      fn = { name: steps[index].name, arguments: JSON.stringify(steps[index].args) };
    } else if (held && reconcile) {
      held = false;
      fn = { name: "update_plan", arguments: JSON.stringify(reconcile) };
    } else {
      fn = { name: "finish", arguments: JSON.stringify({ summary: "Added the crew distress system." }) };
    }
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "plan-completion",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "add a crew distress system and register it in the pipeline" }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 12,
      ...(chainPlan ? { resume: true, chainPlan, chainEditsApplied: 1 } : {}),
      onProgress: (p) => {
        const m = typeof p === "string" ? p : (p?.message ?? "");
        progress.push(m);
        if (/your own plan still lists/.test(m)) held = true;
      }
    });
    return { result, progress };
  } finally {
    mock.restore();
  }
}

test("runAgent: finish is held once when the run's own checklist still lists targets as not done", async () => {
  await withTempWorkspace(async (cwd) => {
    seedWorkspace(cwd);
    const { result, progress } = await driveRun(cwd, [{ name: "update_plan", args: STEPS_ARG }, EDIT]);

    assert.ok(
      progress.some((m) => /finish\(\) held — your own plan still lists 2 of 3 targets as not done/.test(m)),
      "the engine had the contradiction on hand and now states it"
    );
    // One-shot: a run can never stall here, whichever way the model answers.
    assert.equal(result.finished, true);
    // The checklist leaves runAgent now — before this it did not, so no surface could show it.
    assert.equal(result.planCompletion.steps, 3);
    assert.equal(result.planCompletion.completed, 1);
    assert.deepEqual(result.planCompletion.pending, [
      "register it in the pipeline in src/sim.js",
      "mirror the change in the python backend"
    ]);
    // It declined to reconcile, so the verdict is entitled to say so.
    assert.equal(result.planReconciled, false);

    // planSize used to be assigned only inside the planning-phase branch, so a plain run that planned reported 0
    // — and `delivered` reads it to tell "planned work, applied nothing" from a genuine no-op.
    assert.equal(result.planSize, 3);
  });
});

test("runAgent: a run that reconciles is NOT held against — the hold is a question, not a verdict", async () => {
  await withTempWorkspace(async (cwd) => {
    seedWorkspace(cwd);
    const allDone = { steps: STEPS_ARG.steps.map((s) => ({ ...s, status: "completed" })) };
    const { result } = await driveRun(cwd, [{ name: "update_plan", args: STEPS_ARG }, EDIT], { reconcile: allDone });

    assert.equal(result.finished, true);
    assert.equal(result.planCompletion.incomplete, false, "the model answered the question");
    assert.equal(result.planReconciled, true, "so nothing reaches the verdict");
  });
});

test("runAgent: a run whose plan was fully ticked from the start is never held", async () => {
  await withTempWorkspace(async (cwd) => {
    seedWorkspace(cwd);
    const allDone = { steps: STEPS_ARG.steps.map((s) => ({ ...s, status: "completed" })) };
    const { result, progress } = await driveRun(cwd, [{ name: "update_plan", args: allDone }, EDIT]);

    assert.equal(progress.some((m) => /your own plan still lists/.test(m)), false);
    assert.equal(result.finished, true);
    assert.equal(result.planReconciled, true);
  });
});

test("runAgent: the checklist crosses the continuation boundary, where the finish that ends the run happens", async () => {
  await withTempWorkspace(async (cwd) => {
    seedWorkspace(cwd);
    // The segment that calls finish planned nothing itself — the plan was stated before the budget rolled over.
    // Without the carry this is the v3.64.0 blindness one field further: ctx.plan is per-segment too.
    const { result, progress } = await driveRun(cwd, [EDIT], { chainPlan: STEPS_ARG.steps });

    assert.ok(
      progress.some((m) => /your own plan still lists 2 of 3 targets as not done/.test(m)),
      "a long run is exactly the run whose plan is most likely to be unfinished"
    );
    assert.equal(result.planReconciled, false);
    assert.equal(result.finished, true);
  });
});

test("runAgent: a continuation that RE-PLANS keeps its own plan, not the seed", async () => {
  await withTempWorkspace(async (cwd) => {
    seedWorkspace(cwd);
    // update_plan replaces ctx.plan wholesale, so the seed must not survive a model that states a new plan —
    // otherwise a continuation would be judged against a checklist it has explicitly superseded.
    const fresh = {
      steps: [
        { description: "only this remains", status: "completed" },
        { description: "and this", status: "completed" }
      ]
    };
    const { result } = await driveRun(cwd, [{ name: "update_plan", args: fresh }, EDIT], { chainPlan: STEPS_ARG.steps });

    assert.equal(result.planCompletion.steps, 2, "the seed is gone the moment the model re-plans");
    assert.equal(result.planReconciled, true);
  });
});
