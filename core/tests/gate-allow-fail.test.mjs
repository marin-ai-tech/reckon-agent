// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.174.0 (field, project A run 2 — R8, the other half; the 2026-09-23 field feedback): the
// operator's steer at 11:05:33 said the e2e red belonged to another change — "if only zz-runtime-install is red
// (103 passed, 1 failed), treat e2e as satisfied in substance" — and the engine folded the words into the model's
// context and kept judging the gate by its exit code: two more full cycles, ≈46 minutes, NOT DONE at `e2e`.
//
// An expected red is the operator's to allow, and it is printed, never silent. `--gate-allow-fail <pattern>`,
// `RECKON_GATE_ALLOW_FAIL`, MCP `gate_allow_fail` and a claimed steer line `ALLOW-FAIL: <pattern>` each name a
// failing test; a red step passes only when EVERY test it failed matches one, the chain trail and the verdict say
// so, and the raw counts stay. Pinned at the gate (runGateChain), on the surfaces (verdict, footer) and end to end
// (the companion against a local model server, with the field's own Playwright tail as the gate's output).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { runGateChain, summarizeGateChain } from "../scripts/lib/gate.mjs";
import { buildRunVerdict, verdictLine } from "../scripts/lib/verdict.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { appendSteering } from "../scripts/lib/inbox.mjs";
import { resolveJobsDir } from "../scripts/lib/state.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv, setEnv, RECKON_PLUGIN_ROOT } from "./helpers.mjs";

// The field's tail, verbatim (the corpus row `playwright`, first `same` entry).
const RUNNER_TAILS = path.join(RECKON_PLUGIN_ROOT, "tests", "fixtures", "runner-tails.jsonl");
const playwrightTail = () =>
  fs.readFileSync(RUNNER_TAILS, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l)).find((r) => r.runner === "playwright").same[0];
const FIELD_SPEC = "tests/e2e/zz-runtime-install.spec.ts";

// ── the gate ────────────────────────────────────────────────────────────────────────────────────────────────────

test("runGateChain: every failing test allowed → the step passes with the allowed tests on its record, the chain goes on", async () => {
  const seen = [];
  const run = (command) => (command === "E" ? { status: 1, stdout: playwrightTail(), stderr: "" } : { status: 0, stdout: "5 passed", stderr: "" });
  const steps = [{ name: "unit", command: "U" }, { name: "e2e", command: "E" }, { name: "after", command: "A" }];
  const result = await runGateChain(steps, { allowFail: ["zz-runtime-install"] }, run, (s) => seen.push(s));
  assert.equal(result.passed, true);
  assert.equal(result.steps.length, 3, "the chain continued past the allowed step");
  const e2e = result.steps[1];
  assert.equal(e2e.passed, true);
  assert.equal(e2e.exitCode, 1, "the raw exit code stays — the allowance is a decision on top of it");
  assert.deepEqual(e2e.allowedReds, [FIELD_SPEC]);
  assert.equal(e2e.allowedTests.length, 1);
  assert.match(e2e.allowedTests[0], /^tests\/e2e\/zz-runtime-install\.spec\.ts:11:3 › /);
  assert.equal(result.steps[0].allowedReds, undefined, "a step that passed on its own carries no allowance");
  assert.match(seen[1].stdout, /^\[1 red\(s\) allowed by the operator: tests\/e2e\/zz-runtime-install\.spec\.ts\]\n/, "the note prefixes the recorded output");
  assert.deepEqual(result.allowFailReport, { patterns: ["zz-runtime-install"], unused: [] });
  const summary = summarizeGateChain(result, 0);
  assert.deepEqual(summary.allowedReds, [FIELD_SPEC]);
  assert.equal(summary.allowedTests.length, 1);
  assert.deepEqual(summary.chain[1].allowedReds, [FIELD_SPEC]);
  assert.equal(summary.passed, true);
});

test("runGateChain: a red that matches no pattern keeps the step red, and the model is told which reds were allowed and which were not", async () => {
  const out = "  2 failed\n    tests\\e2e\\zz-runtime-install.spec.ts:11:3 › install › the command\n    tests\\e2e\\other.spec.ts:4:1 › other › case\n  102 passed (5.0m)\n";
  const run = () => ({ status: 1, stdout: out, stderr: "" });
  const result = await runGateChain([{ name: "e2e", command: "E" }], { allowFail: ["zz-runtime-install", "typo-pattern"] }, run);
  assert.equal(result.passed, false);
  assert.equal(result.steps[0].passed, false);
  assert.equal(result.steps[0].allowedReds, undefined);
  assert.match(
    result.failed.output,
    /^\[1 red\(s\) allowed by the operator \(tests\/e2e\/zz-runtime-install\.spec\.ts:11:3 › install › the command\); 1 not allowed: tests\/e2e\/other\.spec\.ts:4:1 › other › case\]\n/
  );
  assert.deepEqual(result.allowFailReport, { patterns: ["zz-runtime-install", "typo-pattern"], unused: ["typo-pattern"] }, "a pattern that named nothing is reported");
  assert.equal(summarizeGateChain(result, 0).allowedReds, undefined);
});

test("runGateChain: a red with no parsable failing test stays red — an allowance the engine cannot tie to a test is not one", async () => {
  const run = () => ({ status: 1, stdout: "Error: build failed\n", stderr: "" });
  const result = await runGateChain([{ name: "build", command: "B" }], { allowFail: ["*"] }, run);
  assert.equal(result.passed, false);
  assert.equal(result.failed.output, "Error: build failed\n\n");
  assert.deepEqual(result.allowFailReport, { patterns: ["*"], unused: [] }, "unused is judged only against parsed reds");
  // A timeout or a hollow green is never allowed through by a pattern.
  const timedOut = await runGateChain([{ name: "t", command: "T" }], { allowFail: ["*"] }, () => ({ status: 1, timedOut: true, stdout: "not ok 1 - x\n", stderr: "" }));
  assert.equal(timedOut.passed, false);
  assert.equal(timedOut.failed.timedOut, true);
  // No patterns: the shape is what it was.
  const plain = await runGateChain([{ name: "u", command: "U" }], {}, () => ({ status: 0, stdout: "1 passed", stderr: "" }));
  assert.equal("allowFailReport" in plain, false);
  assert.equal("allowedReds" in summarizeGateChain(plain, 0), false);
});

// ── the surfaces ────────────────────────────────────────────────────────────────────────────────────────────────

test("verdictLine: a green that stands on an allowance says so on the one line everyone reads", () => {
  const gate = {
    passed: true,
    command: "build · lint · acceptance · platform · unit · e2e",
    chain: [{ name: "e2e", command: "npm run e2e", passed: true, exitCode: 1, allowedReds: [FIELD_SPEC], allowedTests: ["x"] }],
    allowedReds: [FIELD_SPEC],
    allowedTests: ["x"]
  };
  const v = buildRunVerdict({ gate });
  assert.equal(v.done, true);
  assert.equal(
    verdictLine(v, { gate }),
    "Verdict: ✅ DONE — Exit gate: ✅ GREEN (`build · lint · acceptance · platform · unit · e2e`) — 1 red allowed by the operator: tests/e2e/zz-runtime-install.spec.ts."
  );
  // Without an allowance the line is what it was.
  const plain = { passed: true, command: "npm test", chain: [{ name: "npm", command: "npm test", passed: true, exitCode: 0 }] };
  assert.equal(verdictLine(buildRunVerdict({ gate: plain }), { gate: plain }), "Verdict: ✅ DONE — Exit gate: ✅ GREEN (`npm test`).");
});

test("buildTaskFooter: the chain trail cell shows the allowed tests where its exit code would be, and a red chain's trail too", () => {
  const green = buildTaskFooter({
    gate: {
      passed: true,
      loops: 0,
      command: "unit · e2e",
      chain: [
        { name: "unit", command: "npm test", passed: true, exitCode: 0, testsRan: 41 },
        { name: "e2e", command: "npm run e2e", passed: true, exitCode: 1, testsRan: 104, allowedReds: [FIELD_SPEC], allowedTests: ["x"] }
      ]
    }
  }).join("\n");
  assert.match(green, /✅ unit \(exit 0 · ran 41\) · ✅ e2e \(1 red allowed by the operator: tests\/e2e\/zz-runtime-install\.spec\.ts\)/);
  assert.doesNotMatch(green, /Gate inconsistency/, "an allowed red's exit 1 is not a ghost");
  const single = buildTaskFooter({
    gate: { passed: true, loops: 0, command: "npm run e2e", chain: [{ name: "e2e", command: "npm run e2e", passed: true, exitCode: 1, allowedReds: [FIELD_SPEC], allowedTests: ["x"] }] }
  }).join("\n");
  assert.match(single, /✅ Exit gate `npm run e2e` passed \(1 red allowed by the operator: tests\/e2e\/zz-runtime-install\.spec\.ts\)\./);
  const red = buildTaskFooter({
    gate: {
      passed: false,
      loops: 1,
      failedStep: "after",
      exitCode: 1,
      command: "e2e · after",
      chain: [
        { name: "e2e", command: "npm run e2e", passed: true, exitCode: 1, allowedReds: [FIELD_SPEC], allowedTests: ["x"] },
        { name: "after", command: "npm run after", passed: false, exitCode: 1 }
      ]
    }
  }).join("\n");
  assert.match(red, /✅ e2e \(1 red allowed by the operator: tests\/e2e\/zz-runtime-install\.spec\.ts\) · ⚠️ after/);
});

// ── end to end ──────────────────────────────────────────────────────────────────────────────────────────────────

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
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
  RECKON_MAX_GATE_LOOPS: "5"
};

// The field's e2e gate: always red, printing the Playwright tail as the field saw it (the clock moving per run).
function seedFieldGate(cwd, { extraRed = false } = {}) {
  const tail = playwrightTail();
  const script = [
    'import fs from "node:fs";',
    'const n = Number(fs.existsSync(".gate-runs") ? fs.readFileSync(".gate-runs", "utf8") : "0");',
    'fs.writeFileSync(".gate-runs", String(n + 1));',
    `const tail = ${JSON.stringify(tail)}.replace("(5.0m)", "(" + (4.8 + (n % 5) * 0.1).toFixed(1) + "m)");`,
    extraRed
      ? 'process.stdout.write(tail.replace("  1 failed\\n", "  2 failed\\n    tests\\\\e2e\\\\other.spec.ts:4:1 › other › case\\n"));'
      : "process.stdout.write(tail);",
    "process.exit(1);",
    ""
  ].join("\n");
  fs.writeFileSync(path.join(cwd, "gate-pw.mjs"), script, "utf8");
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
const inGateLoop = (body) => body.includes("is the exit gate for this task, and it is currently FAILING");

/** A model that writes one scratch file per segment, then finishes. */
function writeThenFinish() {
  let agentCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    agentCalls += 1;
    if (agentCalls % 2 === 1) {
      // A real file, not a scratch name: the run's edits must survive, or the NO-OP verdict (rightly) refuses DONE.
      return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: `feature-${agentCalls}.js`, content: `export const attempt = ${agentCalls};\n` }) }]);
    }
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Wired the install command." }) }]);
  };
}

test(
  "e2e: the field's e2e red, allowed by --gate-allow-fail — one gate run, DONE, the cell and the verdict say what was allowed",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedFieldGate(cwd);
      await withModelServer(writeThenFinish(), async (base) => {
        const env = childEnv(cwd, base, GATE_TASK_ENV);
        const r = await runCompanion(
          ["task", "--write", "--until-all", "e2e=node gate-pw.mjs", "--gate-allow-fail", "zz-runtime-install", "--max-iterations", "8", "--cwd", cwd, "wire the install command for the selected runtime"],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        assert.equal(runs, 1, `expected ONE gate run (the red was allowed on the first), got ${runs}; out=\n${out}`);
        assert.match(out, /✅ Exit gate `node gate-pw\.mjs` passed \(1 red allowed by the operator: tests\/e2e\/zz-runtime-install\.spec\.ts\)\./, "the footer cell");
        assert.match(out, /Verdict: ✅ DONE — Exit gate: ✅ GREEN \(`node gate-pw\.mjs`\) — 1 red allowed by the operator: tests\/e2e\/zz-runtime-install\.spec\.ts\./, "the verdict line");
        assert.doesNotMatch(out, /allow-fail pattern matched no failing test/);
        assert.equal(r.status, 0, `DONE exits 0; out=\n${out}`);
      });
    });
  }
);

test(
  "e2e: a red that is not allowed stays red — the step names the allowed and the not-allowed, the run is NOT DONE",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedFieldGate(cwd, { extraRed: true });
      await withModelServer(writeThenFinish(), async (base, seen) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "1", RECKON_GATE_ALLOW_FAIL: "zz-runtime-install" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-pw.mjs", "--max-iterations", "8", "--cwd", cwd, "wire the install command for the selected runtime"],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        assert.match(out, /Verdict: ❌ NOT DONE — the exit gate is RED/, `out=\n${out}`);
        assert.notEqual(r.status, 0);
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        assert.equal(runs, 2, `the red was not allowed, so the loop ran (initial + 1 loop); got ${runs}`);
        // The note the model read, at the head of the gate output in the continue prompt (the request body).
        const prompted = seen.map((s) => s.body).find((b) => b.includes("red(s) allowed by the operator"));
        assert.ok(prompted, "the continue prompt carries the allowance note");
        assert.ok(
          prompted.includes("1 red(s) allowed by the operator (tests/e2e/zz-runtime-install.spec.ts:11:3 › ") &&
            prompted.includes("1 not allowed: tests/e2e/other.spec.ts:4:1 › other › case]"),
          `the note names both: ${prompted.slice(prompted.indexOf("red(s) allowed") - 40, prompted.indexOf("red(s) allowed") + 400)}`
        );
      });
    });
  }
);

test(
  "e2e: the field's e2e red, allowed by a steer — `ALLOW-FAIL:` claimed in the first fix loop applies from the next gate run: two runs, not three",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedFieldGate(cwd);
      const pluginData = path.join(cwd, ".plugin-data");
      // The steer is queued the moment the model is first asked to fix the gate (the first fix loop), through the
      // same inbox the `steer` command appends to — the job id is read off the jobs directory.
      let steered = false;
      const answer = writeThenFinish();
      const steeringAnswer = (body) => {
        if (!steered && inGateLoop(body)) {
          steered = true;
          const restore = setEnv("CLAUDE_PLUGIN_DATA", pluginData);
          try {
            const jobsDir = resolveJobsDir(cwd);
            const jobId = fs.readdirSync(jobsDir).map((f) => f.match(/^(task-[a-z0-9]+-[a-z0-9]+)\./)?.[1]).find(Boolean);
            assert.ok(jobId, `a task job in ${jobsDir}`);
            appendSteering(cwd, jobId, "The e2e red is SF-025's, not this run's.\nALLOW-FAIL: zz-runtime-install");
          } finally {
            restore();
          }
        }
        return answer(body);
      };
      await withModelServer(steeringAnswer, async (base) => {
        const env = childEnv(cwd, base, GATE_TASK_ENV);
        const r = await runCompanion(
          ["task", "--write", "--until-all", "e2e=node gate-pw.mjs", "--max-iterations", "10", "--cwd", cwd, "wire the install command for the selected runtime"],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(steered, true, "the steer was queued during the first fix loop");
        assert.match(out, /Operator allowed a red through steer: zz-runtime-install \(applies from the next gate run\)\./, `out=\n${out}`);
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        assert.equal(runs, 2, `expected TWO gate runs (red, then allowed), got ${runs}; out=\n${out}`);
        assert.match(out, /1 red allowed by the operator: tests\/e2e\/zz-runtime-install\.spec\.ts/);
        assert.match(out, /Verdict: ✅ DONE/);
        assert.equal(r.status, 0);
      });
    });
  }
);
