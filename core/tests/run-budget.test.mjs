// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.175.0 (field, project A run 1 — R2, the 2026-09-23 field feedback): the footer said `large
// task — 17 planned targets`, the plan had granted 266 steps, and the 60-minute default clock stopped the run at its
// first gate cycle — half the run's cost spent on work the clock threw away. The step budget was sized from what the
// run knew; the clock never was. Now it is, once, at start, from the granted steps and this workspace's measured
// pace, said in the first log lines, and never extended while the run runs (FEEDBACK SL).
//
// R6 rides beside it: one budget line at the start, one `iterations: <spent> of <budget>` pair in the footer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  resolveRunClock,
  resolveRunClockCapMs,
  formatClock,
  describeRunClock,
  resolveRunBudgetSteps,
  planningBudgetFor,
  runAgent,
  DEFAULT_RUN_CLOCK_MS
} from "../scripts/lib/agent.mjs";
import { recordUsageLedger } from "../scripts/lib/cost.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace, withTempPluginData, withModelServer, runCompanion, childEnv, setEnv } from "./helpers.mjs";

// The field's pace: 40 stepped iterations over 1 400 000 ms — 35 s a step.
const PACE_LEDGER = { stepped_iterations: 40, stepped_ms: 1_400_000 };

// ── the clock, decided once ──────────────────────────────────────────────────────────────────────────────────────

test("resolveRunClock: sized from the budget at the workspace's pace with 50 % headroom, above the default, under the cap", () => {
  const c = resolveRunClock({ env: {}, budgetSteps: 220, ledger: PACE_LEDGER });
  assert.equal(c.ms, 11_550_000, "220 × 35 s × 1.5");
  assert.equal(c.source, "sized");
  assert.equal(c.perStepMs, 35_000);
  assert.equal(c.capMs, 4 * 3_600_000);
  assert.equal(c.budgetSteps, 220);
  // A small budget sizes to LESS than the default — the default is the floor.
  assert.deepEqual(resolveRunClock({ env: {}, budgetSteps: 12, ledger: PACE_LEDGER }), { ms: DEFAULT_RUN_CLOCK_MS, source: "sized", perStepMs: 35_000, capMs: 4 * 3_600_000, budgetSteps: 12 });
});

test("resolveRunClock: no pace → the default; an explicit RECKON_RUN_TIMEOUT_MS → as typed, 0 → disabled", () => {
  assert.deepEqual(resolveRunClock({ env: {}, budgetSteps: 220, ledger: null }), { ms: DEFAULT_RUN_CLOCK_MS, source: "default", perStepMs: null, capMs: 4 * 3_600_000, budgetSteps: 220 });
  assert.equal(resolveRunClock({ env: {}, budgetSteps: 220, ledger: { stepped_iterations: 0, stepped_ms: 0 } }).source, "default");
  assert.equal(resolveRunClock({ env: {}, budgetSteps: 0, ledger: PACE_LEDGER }).source, "default", "no budget, nothing to size from");
  const typed = resolveRunClock({ env: { RECKON_RUN_TIMEOUT_MS: "1500000" }, budgetSteps: 220, ledger: PACE_LEDGER });
  assert.deepEqual(typed, { ms: 1_500_000, source: "env", perStepMs: null, capMs: null, budgetSteps: 0 });
  assert.equal(resolveRunClock({ env: { RECKON_RUN_TIMEOUT_MS: "0" }, budgetSteps: 220, ledger: PACE_LEDGER }).ms, 0, "explicit 0 stays disabled");
});

test("resolveRunClock: the cap holds, and RECKON_RUN_TIMEOUT_MAX_MS=0 removes it", () => {
  const capped = resolveRunClock({ env: {}, budgetSteps: 1000, ledger: PACE_LEDGER });
  assert.equal(capped.ms, 4 * 3_600_000, "1000 × 35 s × 1.5 = 14.6 h → the 4 h cap");
  assert.equal(capped.source, "capped");
  const lower = resolveRunClock({ env: { RECKON_RUN_TIMEOUT_MAX_MS: "7200000" }, budgetSteps: 220, ledger: PACE_LEDGER });
  assert.equal(lower.ms, 7_200_000);
  assert.equal(lower.source, "capped");
  const uncapped = resolveRunClock({ env: { RECKON_RUN_TIMEOUT_MAX_MS: "0" }, budgetSteps: 1000, ledger: PACE_LEDGER });
  assert.equal(uncapped.ms, 52_500_000);
  assert.equal(uncapped.source, "sized");
  assert.equal(uncapped.capMs, 0);
  assert.equal(resolveRunClockCapMs({}), 4 * 3_600_000);
  assert.equal(resolveRunClockCapMs({ RECKON_RUN_TIMEOUT_MAX_MS: "junk" }), 4 * 3_600_000);
  assert.equal(resolveRunClockCapMs({ RECKON_RUN_TIMEOUT_MAX_MS: "1000" }), 60_000, "floored at a minute, like the clock itself");
});

test("formatClock and describeRunClock: the four wordings of the first line", () => {
  assert.equal(formatClock(11_550_000), "3h 12m 30s");
  assert.equal(formatClock(3_600_000), "60m");
  assert.equal(formatClock(1_500_000), "25m");
  assert.equal(formatClock(4 * 3_600_000), "4h");
  assert.equal(formatClock(35_000), "35s");
  assert.equal(formatClock(90_000), "1m 30s");
  assert.equal(
    describeRunClock(resolveRunClock({ env: {}, budgetSteps: 220, ledger: PACE_LEDGER })),
    "Run clock: 3h 12m 30s — sized for a budget of 220 steps at this workspace's pace (≈35s/step ×1.5; RECKON_RUN_TIMEOUT_MS unset, cap 4h)"
  );
  assert.equal(describeRunClock(resolveRunClock({ env: {}, budgetSteps: 220, ledger: null })), "Run clock: 60m (default; no pace measured in this workspace yet)");
  assert.equal(describeRunClock(resolveRunClock({ env: { RECKON_RUN_TIMEOUT_MS: "1500000" }, budgetSteps: 220, ledger: PACE_LEDGER })), "Run clock: 25m (RECKON_RUN_TIMEOUT_MS)");
  assert.equal(describeRunClock(resolveRunClock({ env: { RECKON_RUN_TIMEOUT_MS: "0" } })), "Run clock: none (RECKON_RUN_TIMEOUT_MS=0)");
  assert.equal(
    describeRunClock(resolveRunClock({ env: {}, budgetSteps: 1000, ledger: PACE_LEDGER })),
    "Run clock: 4h — sized for a budget of 1000 steps at this workspace's pace (≈35s/step ×1.5; RECKON_RUN_TIMEOUT_MS unset, capped at 4h — raise RECKON_RUN_TIMEOUT_MAX_MS or narrow the task)"
  );
  assert.equal(describeRunClock(null), null);
});

test("resolveRunBudgetSteps: the number the run announces — the edit limit plus the planning budget of a by-meaning write", () => {
  const byMeaning = resolveRunBudgetSteps({ maxIterations: 214, env: {}, briefText: "make add() return the sum", write: true });
  assert.deepEqual(byMeaning, { limit: 214, planning: planningBudgetFor(214, 0), total: 220 });
  const planOff = resolveRunBudgetSteps({ maxIterations: 214, env: { RECKON_PLAN: "0" }, briefText: "make add() return the sum", write: true });
  assert.deepEqual(planOff, { limit: 214, planning: 0, total: 214 }, "RECKON_PLAN=0 plans nothing, as runAgent does");
  const readOnly = resolveRunBudgetSteps({ maxIterations: null, env: {}, briefText: "explain the loader", write: false });
  assert.equal(readOnly.planning, 0);
  assert.equal(readOnly.total, readOnly.limit);
  const anchored = resolveRunBudgetSteps({ maxIterations: null, env: {}, briefText: 'in calc.js: old_string "return a - b", new_string "return a + b"', write: true });
  assert.equal(anchored.planning, 0, "an anchored write skips planning");
  const small = resolveRunBudgetSteps({ maxIterations: 5, env: {}, briefText: "make add() return the sum", write: true });
  assert.equal(small.planning, 0, "under six steps there is no room to plan, as runAgent decides");
});

// ── the seam: the first lines, and a clock that does not move ────────────────────────────────────────────────────

const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }];

async function driveFirstLines(cwd, { brief, options = {}, answer }) {
  const progress = [];
  let n = 0;
  const mock = installFetchMock(() => {
    n += 1;
    return buildSseResponse(answer(n));
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "run-budget",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: brief }
      ],
      model: "deepseek-v4-pro",
      write: true,
      ...options,
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, progress };
  } finally {
    mock.restore();
  }
}

const editThenFinish = (n) =>
  n === 1
    ? toolEvents([{ name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) }])
    : toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "done" }) }]);

test("runAgent: the first lines say the budget and the clock once, with their sources — and not on a resume", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
    const runClock = resolveRunClock({ env: {}, budgetSteps: 17, ledger: PACE_LEDGER });
    const deadline = Date.now() + 10 * 60_000;
    const { result, progress } = await driveFirstLines(cwd, {
      brief: 'in calc.js replace `return a - b` with `return a + b`',
      options: { maxIterations: 12, runClock, runDeadline: deadline },
      answer: editThenFinish
    });
    assert.ok(progress.includes("Budget: 12 edit steps (--max-iterations 12)"), progress.slice(0, 8).join("\n"));
    assert.ok(progress.includes(describeRunClock(runClock)), "the clock line, verbatim from the descriptor");
    assert.equal(result.runDeadline, deadline, "the deadline the run ran under is the one it was given");
    assert.ok(progress.findIndex((m) => m.startsWith("Budget:")) < progress.findIndex((m) => m.startsWith("Iteration 1/")), "said before the first iteration");
  });
  await withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
    const { progress } = await driveFirstLines(cwd, {
      brief: 'in calc.js replace `return a - b` with `return a + b`',
      options: { maxIterations: 12, resume: true, runClock: resolveRunClock({ env: {}, budgetSteps: 17, ledger: PACE_LEDGER }) },
      answer: editThenFinish
    });
    assert.ok(!progress.some((m) => m.startsWith("Budget:") || m.startsWith("Run clock:")), "a continuation inherits both and re-announces neither");
  });
});

test("runAgent: a by-meaning write says the planning budget in the same line", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
    const planning = planningBudgetFor(12, 0);
    const { result, progress } = await driveFirstLines(cwd, {
      brief: "make add() return the sum",
      options: { maxIterations: 12, plan: true },
      answer: (n) =>
        n === 1
          ? toolEvents([{ name: "update_plan", arguments: JSON.stringify({ steps: [{ description: "calc.js:add — use +", status: "pending", file: "calc.js" }] }) }])
          : n === 2
            ? textEvents("plan ok")
            : editThenFinish(n - 2)
    });
    assert.ok(progress.includes(`Budget: 12 edit steps + ${planning} planning = ${12 + planning} (--max-iterations 12)`), progress.slice(0, 8).join("\n"));
    // R6: the steps the run spent planning ride on the result — the footer's `planning: N steps` line reads them.
    // One here: the update_plan turn (the critique reply closes it); the edit phase began at iteration 2.
    assert.equal(result.planningSteps, 1);
  });
});

// The plan-derived raise (EJ5/EK3) grants more steps than the clock fits: the clash is said twice — at the planning
// announcement and again after the raise — and the deadline never moves.
test("runAgent: the plan raises the budget past the clock — the clash is warned again, the deadline is unchanged", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
      for (let i = 1; i <= 12; i += 1) fs.writeFileSync(path.join(cwd, `mod${i}.js`), `export const m${i} = ${i};\n`, "utf8");
      recordUsageLedger(cwd, { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }, 0.5, { iterations: 40, elapsedMs: 1_400_000 });
      const deadline = Date.now() + 60_000; // one minute of clock for a run whose budget, at 35 s a step, needs more
      const twelve = Array.from({ length: 12 }, (_, i) => ({ description: `touch mod${i + 1}.js`, status: "pending", file: `mod${i + 1}.js` }));
      const { result, progress } = await driveFirstLines(cwd, {
        brief: "make add() return the sum across every module",
        options: { maxIterations: 12, plan: true, runDeadline: deadline, runClock: resolveRunClock({ env: { RECKON_RUN_TIMEOUT_MS: "60000" } }) },
        answer: (n) =>
          n === 1
            ? toolEvents([{ name: "update_plan", arguments: JSON.stringify({ steps: twelve }) }])
            : n === 2
              ? textEvents("plan ok")
              : editThenFinish(n - 2)
      });
      const raised = progress.find((m) => m.includes("raising the edit budget to"));
      assert.ok(raised, `the plan-derived raise fired: ${progress.join("\n")}`);
      const clashes = progress.filter((m) => m.startsWith("⚠️ This budget cannot fit the clock"));
      assert.equal(clashes.length, 2, `warned at the announcement and again after the raise: ${clashes.join("\n")}`);
      assert.ok(progress.indexOf(clashes[1]) > progress.indexOf(raised), "the second warning follows the raise");
      assert.equal(result.runDeadline, deadline, "the clock was not extended");
    });
  });
});

// ── end to end: the companion decides the clock from the ledger and the budget it announces ──────────────────────

const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const RUN_ENV = { RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off" };

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
// A model that plans one step, passes the critique, edits, and finishes.
function planEditFinish() {
  let n = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    n += 1;
    if (n === 1) return toolEvents([{ name: "update_plan", arguments: JSON.stringify({ steps: [{ description: "calc.js:add — use +", status: "pending", file: "calc.js" }] }) }]);
    if (n === 2) return textEvents("plan ok");
    if (n === 3) return toolEvents([{ name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "done" }) }]);
  };
}

test(
  "e2e: the first log lines carry the clock and its reason — sized at the field's pace, the default with no pace, as typed with the env",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedRepo(cwd);
      const pluginData = path.join(cwd, ".plugin-data");
      const restore = setEnv("CLAUDE_PLUGIN_DATA", pluginData);
      try {
        recordUsageLedger(cwd, { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }, 0.5, { iterations: 40, elapsedMs: 1_400_000 });
      } finally {
        restore();
      }
      await withModelServer(planEditFinish(), async (base) => {
        const env = childEnv(cwd, base, RUN_ENV);
        const r = await runCompanion(["task", "--write", "--max-iterations", "214", "--cwd", cwd, "make add() return the sum"], { cwd, env, timeout: 600_000 });
        assert.equal(r.timedOut, false, "the run took longer than 600 s");
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(out.includes("Budget: 214 edit steps + 6 planning = 220 (--max-iterations 214)"), out);
        assert.ok(out.includes("Run clock: 3h 12m 30s — sized for a budget of 220 steps at this workspace's pace (≈35s/step ×1.5; RECKON_RUN_TIMEOUT_MS unset, cap 4h)"), out);
      });
    });
    await withTempWorkspace(async (cwd) => {
      seedRepo(cwd);
      await withModelServer(planEditFinish(), async (base) => {
        const env = childEnv(cwd, base, RUN_ENV);
        const r = await runCompanion(["task", "--write", "--max-iterations", "12", "--cwd", cwd, "make add() return the sum"], { cwd, env, timeout: 600_000 });
        assert.equal(r.timedOut, false);
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(out.includes("Run clock: 60m (default; no pace measured in this workspace yet)"), out);
      });
    });
    await withTempWorkspace(async (cwd) => {
      seedRepo(cwd);
      await withModelServer(planEditFinish(), async (base) => {
        const env = childEnv(cwd, base, { ...RUN_ENV, RECKON_RUN_TIMEOUT_MS: "1500000" });
        const r = await runCompanion(["task", "--write", "--max-iterations", "12", "--cwd", cwd, "make add() return the sum"], { cwd, env, timeout: 600_000 });
        assert.equal(r.timedOut, false);
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(out.includes("Run clock: 25m (RECKON_RUN_TIMEOUT_MS)"), out);
      });
    });
  }
);
