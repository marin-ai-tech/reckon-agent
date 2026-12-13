// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator): "strange that I don't see the todo (plans) in the logs, or milestones being reached."
//
// `update_plan` wrote ctx.plan, handed the checklist back to the MODEL, and emitted nothing. The operator's log
// carried `Tool call: update_plan` and, in the FILE only, that call's raw JSON arguments — anchors, old_strings
// and acceptance blobs included: the checklist in the least readable form it has. Everything else was `plan 3/7`
// in the heartbeat every ten steps, and the report — the artifact that outlives the run — had `planSize`, a
// number, and only above 8.
//
// The property under test is not "an emit happens". It is that a run states its plan once, states each milestone
// as it lands, says nothing when nothing changed, and leaves the unfinished steps NAMED in the report.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { _internals } from "../scripts/lib/agent.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

const updatePlan = _internals.TOOL_HANDLERS.get("update_plan");
const norm = (e) => (typeof e === "string" ? { message: e, logBody: null } : e);

function ctxWithLog() {
  const events = [];
  return { ctx: { onProgress: (e) => events.push(norm(e)) }, events };
}

const step = (description, status = "pending", extra = {}) => ({ description, status, ...extra });
// v3.188.0: a status update has a typed plan plus one human milestone; neither channel may replace the other.
const humanLines = events => events.filter(event => typeof event.message === "string" && event.message !== "");

test("the first plan is stated once, as a readable checklist", () => {
  const { ctx, events } = ctxWithLog();
  updatePlan({ steps: [step("wire the parser"), step("add the flag"), step("cover edge cases")] }, ctx);
  const block = events.find((e) => e.logBody);
  assert.ok(block, "the list reaches the log");
  assert.match(block.message, /Task plan: 3 steps, 0 done\./);
  assert.match(block.logTitle, /the model's own checklist/, "labelled as a claim, not a measurement");
  assert.match(block.logBody, /\[ \] wire the parser/);
  assert.match(block.logBody, /\[ \] add the flag/);
  assert.match(block.logBody, /\[ \] cover edge cases/);
});

test("re-sending the same plan says nothing — a log that repeats itself stops being read", () => {
  const { ctx, events } = ctxWithLog();
  const steps = [step("wire the parser"), step("add the flag")];
  updatePlan({ steps }, ctx);
  const after = events.length;
  updatePlan({ steps }, ctx);
  assert.equal(events.length, after, "an update that changes neither the set nor a status is silent");
});

test("a step reaching completed is one line, and it names what comes next", () => {
  const { ctx, events } = ctxWithLog();
  updatePlan({ steps: [step("wire the parser"), step("add the flag"), step("cover edge cases")] }, ctx);
  events.length = 0;
  updatePlan(
    { steps: [step("wire the parser", "completed"), step("add the flag", "in_progress"), step("cover edge cases")] },
    ctx
  );
  const lines = humanLines(events);
  const typed = events.filter(event => event.event?.type === "plan.updated");
  assert.equal(typed.length, 1, "exactly one typed status update");
  assert.deepEqual(typed[0].event.steps.map(step => step.status), ["completed", "in_progress", "pending"]);
  assert.equal(lines.length, 1, "a status change is a milestone, not a re-listing");
  assert.equal(lines[0].logBody, null, "one line, so it reaches stderr where somebody is watching");
  assert.match(lines[0].message, /✓ Plan 1\/3 — "wire the parser" done\./);
  assert.match(lines[0].message, /Next: "add the flag"\./);
});

test("the last step says so, rather than naming a next that does not exist", () => {
  const { ctx, events } = ctxWithLog();
  updatePlan({ steps: [step("only step")] }, ctx);
  events.length = 0;
  updatePlan({ steps: [step("only step", "completed")] }, ctx);
  const lines = humanLines(events);
  const typed = events.filter(event => event.event?.type === "plan.updated");
  assert.equal(typed.length, 1, "exactly one typed status update");
  assert.deepEqual(typed[0].event.steps.map(step => step.status), ["completed"]);
  assert.match(lines[0].message, /✓ Plan 1\/1 — "only step" done\. All steps marked complete\./);
});

test("several steps completing at once is one line, not one per step", () => {
  const { ctx, events } = ctxWithLog();
  updatePlan({ steps: [step("a"), step("b"), step("c")] }, ctx);
  events.length = 0;
  updatePlan({ steps: [step("a", "completed"), step("b", "completed"), step("c")] }, ctx);
  const lines = humanLines(events);
  const typed = events.filter(event => event.event?.type === "plan.updated");
  assert.equal(typed.length, 1, "exactly one typed status update");
  assert.deepEqual(typed[0].event.steps.map(step => step.status), ["completed", "completed", "pending"]);
  assert.equal(lines.length, 1);
  assert.match(lines[0].message, /✓ Plan 2\/3 — 2 steps done: "a", "b"\./);
  assert.match(lines[0].message, /Next: "c"\./);
});

test("a changed step SET is re-stated; a changed status is not", () => {
  const { ctx, events } = ctxWithLog();
  updatePlan({ steps: [step("a"), step("b")] }, ctx);
  events.length = 0;
  updatePlan({ steps: [step("a"), step("b"), step("c")] }, ctx); // a step appeared
  assert.ok(events.some((e) => e.logBody), "the reader needs the new list, not a diff they have to reconstruct");
  events.length = 0;
  updatePlan({ steps: [step("a"), step("b renamed"), step("c")] }, ctx); // a step was reworded
  assert.ok(events.some((e) => e.logBody));
});

// ── the report ─────────────────────────────────────────────────────────────────────────────────────────────
const footer = (meta) => buildTaskFooter(meta).join("\n");

test("the report carries the checklist's end state, with the unfinished steps named", () => {
  const out = footer({
    plan: [
      step("wire the parser", "completed", { file: "src/parse.go" }),
      step("add the flag", "in_progress"),
      step("cover edge cases")
    ]
  });
  assert.match(out, /Plan — 1\/3 completed, by the model's own checklist:/);
  assert.match(out, /\[x\] wire the parser \(src\/parse\.go\)/);
  assert.match(out, /\[~\] add the flag/);
  assert.match(out, /\[ \] cover edge cases/, "the ones a reader has to act on are the point");
});

test("a long plan prints what is OPEN — the completed rows are the ones a reader skips", () => {
  const plan = Array.from({ length: 12 }, (_, i) => step(`step ${i}`, i < 9 ? "completed" : "pending"));
  const out = footer({ plan });
  assert.match(out, /Plan — 9\/12 completed/);
  assert.match(out, /\[ \] step 9/);
  assert.doesNotMatch(out, /step 0/, "a finished step is not what the report is for");
});

test("no plan, no section — the run that never made one is not accused of losing it", () => {
  assert.doesNotMatch(footer({}), /Plan —/);
  assert.doesNotMatch(footer({ plan: [] }), /Plan —/);
  assert.doesNotMatch(footer({ plan: [{ status: "pending" }] }), /Plan —/, "a step with no description is not a step");
});

test("the report's meta is actually handed the plan — a footer cannot render what it is never given", () => {
  // A structural pin, and only that. It catches the field being dropped from the companion's renderTaskResult
  // meta — the regression that would leave every real footer without a plan section while the tests above,
  // which hand `meta` in directly, stayed green. That is the vacuous shape this plugin scans other people's
  // tests for, and the check is cheap enough that there is no excuse for leaving the hole open.
  const src = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.match(src, /plan: agentResult\.plan \?\? \[\]/, "the footer's plan comes from the run's own checklist");
});

// ── wiring: the emits must survive the trip through a real run ─────────────────────────────────────────────
test("runAgent: the plan and its milestone reach the operator's progress stream", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const USAGE = { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  const toolSse = (id, name, args) =>
    buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] },
      USAGE
    ]);
  let n = 0;
  const mock = installFetchMock(async () => {
    n += 1;
    if (n === 1) return toolSse("p1", "update_plan", { steps: [step("wire the parser"), step("add the flag")] });
    if (n === 2) {
      return toolSse("p2", "update_plan", { steps: [step("wire the parser", "completed"), step("add the flag")] });
    }
    return toolSse("f", "finish", { summary: "done" });
  });
  try {
    const events = [];
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "x.js"), "const a = 1;\n", "utf8");
      await runAgent({
        workspaceRoot: cwd,
        initialMessages: [{ role: "system", content: "edit" }, { role: "user", content: "plan it" }],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 6,
        onProgress: (e) => events.push(norm(e))
      });
    });
    const listed = events.find((e) => e.logTitle && /own checklist/.test(e.logTitle));
    assert.ok(listed, "the plan block is emitted by a real run, not merely by the handler");
    assert.match(listed.logBody, /\[ \] wire the parser/);
    assert.ok(
      events.some((e) => /✓ Plan 1\/2 — "wire the parser" done\./.test(e.message ?? "")),
      "…and so is the milestone"
    );
  } finally {
    mock.restore();
    restoreBase();
    restoreKey();
  }
});
