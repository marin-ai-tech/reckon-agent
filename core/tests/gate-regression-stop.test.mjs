// SPDX-License-Identifier: AGPL-3.0-or-later
// WHY (OpenResearch / field): the exit-gate fix loop had no stop when consecutive runs raised the
// failing-test count — remaining loops were spent on a degrading trajectory. These tests pin
// regressionStreak / resolveGateRegressionStop and the companion's end-to-end stop.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { regressionStreak, resolveGateRegressionStop } from "../scripts/lib/gate.mjs";
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

function counts(...failedList) {
  return failedList.map((failed) =>
    failed === null
      ? { failed: 0, passed: 0, matched: false }
      : { failed, passed: 5, matched: true }
  );
}

test("regressionStreak: consecutive strict increases at the end; equal/unmatched/pass break it", () => {
  assert.equal(regressionStreak(counts(12, 19, 23)), 2);
  assert.equal(regressionStreak(counts(12, 19, 19)), 0, "equal is not worse");
  assert.equal(regressionStreak(counts(12, 9, 15)), 1);
  assert.equal(regressionStreak([
    { failed: 12, passed: 5, matched: true },
    { failed: 0, passed: 0, matched: false },
    { failed: 23, passed: 5, matched: true }
  ]), 0, "unmatched middle breaks");
  assert.equal(regressionStreak(counts(null, null, null)), 0, "all unmatched");
  assert.equal(regressionStreak(counts(12, 19, 0)), 0, "ending in a pass (failed:0) is not a regression");
  assert.equal(regressionStreak(counts(12)), 0);
  assert.equal(regressionStreak([]), 0);
  assert.equal(regressionStreak(null), 0);
});

test("resolveGateRegressionStop: default 2, 0 disables, positive floored at 1, garbage → default", () => {
  assert.equal(resolveGateRegressionStop({}), 2);
  assert.equal(resolveGateRegressionStop({ RECKON_GATE_REGRESSION_STOP: "" }), 2);
  assert.equal(resolveGateRegressionStop({ RECKON_GATE_REGRESSION_STOP: "0" }), 0);
  assert.equal(resolveGateRegressionStop({ RECKON_GATE_REGRESSION_STOP: "3" }), 3);
  assert.equal(resolveGateRegressionStop({ RECKON_GATE_REGRESSION_STOP: "1" }), 1);
  assert.equal(resolveGateRegressionStop({ RECKON_GATE_REGRESSION_STOP: "junk" }), 2);
  assert.equal(resolveGateRegressionStop({ RECKON_GATE_REGRESSION_STOP: "-2" }), 2);
});

test("render trail note: failing counts and stopped-after-regressions sentence", () => {
  const text = buildTaskFooter({
    gate: {
      passed: false,
      command: "node gate.mjs",
      exitCode: 1,
      loops: 2,
      runTrail: [1, 1, 1],
      countTrail: counts(12, 19, 23),
      stoppedOn: "regression",
      regressionStreak: 2,
      chain: [{ name: "node gate.mjs", command: "node gate.mjs", passed: false, exitCode: 1 }]
    }
  }).join("\n");
  assert.match(text, /Gate ran 3× across fix loops: exit 1 → 1 → 1 · failing 12 → 19 → 23/);
  assert.match(text, /stopped after two consecutive regressions: the loops were making it worse, not fixing it/);
  // The count is the streak that fired — RECKON_GATE_REGRESSION_STOP=3 stops on three, and the footer says three.
  const three = buildTaskFooter({
    gate: { passed: false, loops: 3, runTrail: [1, 1, 1, 1], countTrail: counts(12, 19, 23, 30), stoppedOn: "regression", regressionStreak: 3, chain: [{ name: "node gate.mjs", command: "node gate.mjs", passed: false, exitCode: 1 }] }
  }).join("\n");
  assert.match(three, /stopped after 3 consecutive regressions/);
});

test("verdict gate-red: regression suffix when stoppedOn===regression; no new signal code", () => {
  const v = buildRunVerdict({
    gate: {
      passed: false,
      command: "node gate.mjs",
      exitCode: 1,
      countTrail: counts(12, 19, 23),
      stoppedOn: "regression"
    }
  });
  const red = v.reasons.find((r) => r.code === "gate-red");
  assert.ok(red);
  assert.match(red.text, /the fix loops made it worse \(failing 12 → 19 → 23\), so they were stopped/);
  assert.equal(v.reasons.filter((r) => r.code === "gate-red").length, 1);
});

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];

function git(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};

const GATE_TASK_ENV = {
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off",
};

function seedGateWorkspace(cwd, failSequence) {
  const seqLit = JSON.stringify(failSequence);
  const script = [
    'import fs from "node:fs";',
    'const n = Number(fs.existsSync(".gate-runs") ? fs.readFileSync(".gate-runs", "utf8") : "0");',
    'fs.writeFileSync(".gate-runs", String(n + 1));',
    `const fails = ${seqLit};`,
    "const failed = fails[Math.min(n, fails.length - 1)];",
    "console.log(`${failed} failed, 5 passed`);",
    "process.exit(1);",
    ""
  ].join("\n");
  fs.writeFileSync(path.join(cwd, "gate-counter.mjs"), script, "utf8");
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

function writeThenFinishAnswer() {
  let agentToolCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!(Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish"))) {
      return textEvents("ok");
    }
    agentToolCalls += 1;
    if (agentToolCalls % 2 === 1) {
      // New file each time so write_file creates (not append-to-preexisting, which is refused).
      return toolEvents([
        {
          name: "write_file",
          arguments: JSON.stringify({ path: `note-${agentToolCalls}.md`, content: `attempt ${agentToolCalls}\n` })
        }
      ]);
    }
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "trying to fix the gate" }) }]);
  };
}

test(
  "e2e: consecutive regressions 12→19→23 stop the gate loop after 3 runs",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedGateWorkspace(cwd, [12, 19, 23, 30]);
      await withModelServer(writeThenFinishAnswer(), async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "5" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-counter.mjs", "--max-iterations", "8", "--cwd", cwd, "Make the gate pass."],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(runs, 3, `expected 3 gate runs (initial + 2 loops), got ${runs}; out=\n${out}`);
        // Progress lines go to stderr as [deepseek] …; footer/verdict land on stdout.
        assert.match(out, /stopping after 2 consecutive regressions/);
        assert.match(out, /failing 12 → 19 → 23/);
        assert.match(out, /stopped after two consecutive regressions/);
        assert.match(out, /the fix loops made it worse/);
        assert.notEqual(r.status, 0);
      });
    });
  }
);

test(
  "e2e: RECKON_GATE_REGRESSION_STOP=0 disables the stop (gate runs past 3)",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedGateWorkspace(cwd, [12, 19, 23, 30, 40, 50, 60]);
      await withModelServer(writeThenFinishAnswer(), async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "5", RECKON_GATE_REGRESSION_STOP: "0" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-counter.mjs", "--max-iterations", "8", "--cwd", cwd, "Make the gate pass."],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(runs > 3, `expected >3 gate runs when disabled, got ${runs}; out=\n${out}`);
        assert.doesNotMatch(out, /stopping after \d+ consecutive regressions/);
      });
    });
  }
);

test(
  "e2e: 12→9→23 (streak 1) does not stop on regression",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedGateWorkspace(cwd, [12, 9, 23, 15, 20, 10, 18]);
      await withModelServer(writeThenFinishAnswer(), async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "5" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-counter.mjs", "--max-iterations", "8", "--cwd", cwd, "Make the gate pass."],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(runs > 3, `expected >3 gate runs when streak < 2, got ${runs}; out=\n${out}`);
        assert.doesNotMatch(out, /stopping after \d+ consecutive regressions/);
      });
    });
  }
);

