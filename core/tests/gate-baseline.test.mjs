// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.175.0 (field, project A — R4, the 2026-09-23 field feedback): RECKON_GATE_STEP_TIMEOUT_MS
// defaulted to 120 s while the field's build / npm test / e2e took 10–15 minutes, so every step timed out before it
// could say anything. A step's timeout now comes from its measured baseline: the gate ledger records what each step
// took, the next run gives it three times that (never under the floor), `--gate-baseline` fills the ledger before
// the model's first turn, and an explicit RECKON_GATE_STEP_TIMEOUT_MS still applies to every step as it always did.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { readGateLedger, recordGateSteps, stepTimeoutFor, stepTimeoutFromLedger, GATE_LEDGER_FILE } from "../scripts/lib/gate-ledger.mjs";
import { resolveStateDir } from "../scripts/lib/state.mjs";
import { withTempPluginData, withTempWorkspace, withModelServer, runCompanion, childEnv, setEnv, scaled } from "./helpers.mjs";

// ── the ledger and the timeout it gives ─────────────────────────────────────────────────────────────────────────

test("gate ledger: round-trips in the workspace's state dir — each step's last duration and colour, its last green, its samples", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      assert.deepEqual(readGateLedger(cwd), { steps: {} }, "no file yet → an empty ledger, never a throw");
      const first = recordGateSteps(cwd, [
        { command: "node build.mjs", durationMs: 3000, passed: true },
        { command: "node unit.mjs", durationMs: 1000, passed: false },
        { command: "", durationMs: 5, passed: true }, // no command, no row
        { command: "node lint.mjs", durationMs: Number.NaN, passed: true } // no duration, no row
      ]);
      assert.deepEqual(Object.keys(first.steps).sort(), ["node build.mjs", "node unit.mjs"]);
      assert.equal(first.steps["node build.mjs"].lastMs, 3000);
      assert.equal(first.steps["node build.mjs"].lastPassed, true);
      assert.equal(first.steps["node build.mjs"].lastGreenMs, 3000);
      assert.equal(first.steps["node build.mjs"].samples, 1);
      assert.equal(first.steps["node unit.mjs"].lastPassed, false);
      assert.equal(first.steps["node unit.mjs"].lastGreenMs, null, "never green yet");
      const second = recordGateSteps(cwd, [{ command: "node unit.mjs", durationMs: 1200.4, passed: true }]);
      assert.equal(second.steps["node unit.mjs"].lastMs, 1200);
      assert.equal(second.steps["node unit.mjs"].lastGreenMs, 1200);
      assert.equal(second.steps["node unit.mjs"].samples, 2);
      assert.equal(second.steps["node build.mjs"].lastMs, 3000, "the other step is untouched");
      assert.deepEqual(readGateLedger(cwd), second, "what was written is what is read back");
      assert.ok(fs.existsSync(path.join(resolveStateDir(cwd), GATE_LEDGER_FILE)), "beside the usage ledger");
      const third = recordGateSteps(cwd, [{ command: "node unit.mjs", durationMs: 900, passed: false }]);
      assert.equal(third.steps["node unit.mjs"].lastMs, 900);
      assert.equal(third.steps["node unit.mjs"].lastGreenMs, 1200, "a red run keeps the last green duration");
    });
  });
});

test("stepTimeoutFor: the floor with no entry, three times the last duration, the floor under it, and an explicit env for every step", () => {
  const ledger = { steps: { "npm run e2e": { lastMs: 580_000, lastPassed: true }, "npm run lint": { lastMs: 10_000, lastPassed: true } } };
  assert.equal(stepTimeoutFor("npm test", ledger, {}), 120_000, "unknown step → the floor");
  assert.equal(stepTimeoutFor("npm run e2e", ledger, {}), 1_740_000, "×3 of 580 000");
  assert.equal(stepTimeoutFor("npm run lint", ledger, {}), 120_000, "×3 of 10 s is under the floor");
  assert.equal(stepTimeoutFor("npm run e2e", ledger, { RECKON_GATE_STEP_TIMEOUT_MS: "1500000" }), 1_500_000, "an explicit env wins over the ledger");
  assert.equal(stepTimeoutFor("npm test", ledger, { RECKON_GATE_STEP_TIMEOUT_MS: "1500000" }), 1_500_000, "and applies to every step");
  assert.equal(stepTimeoutFor("npm run e2e", ledger, { RECKON_GATE_STEP_TIMEOUT_MS: "0" }), 0, "explicit 0 is disabled, as today");
  assert.equal(stepTimeoutFor("npm run e2e", null, {}), 120_000, "no ledger at all → the floor");
  assert.equal(stepTimeoutFromLedger("npm run e2e", ledger, {}), true);
  assert.equal(stepTimeoutFromLedger("npm run lint", ledger, {}), false, "floored, so not from the ledger");
  assert.equal(stepTimeoutFromLedger("npm run e2e", ledger, { RECKON_GATE_STEP_TIMEOUT_MS: "1500000" }), false);
});

// ── end to end: the companion measures, records and reads back ──────────────────────────────────────────────────

const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const RUN_ENV = {
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off",
  RECKON_MAX_GATE_LOOPS: "1"
};
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
const CHAIN = ["--until-all", "build=node slow-build.mjs", "--until-all", "unit=node unit.mjs"];

function seedRepo(cwd, { unitPasses }) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  fs.writeFileSync(path.join(cwd, "slow-build.mjs"), 'setTimeout(() => { console.log("built"); process.exit(0); }, 3000);\n', "utf8");
  fs.writeFileSync(
    path.join(cwd, "unit.mjs"),
    unitPasses
      ? 'console.log("ℹ tests 1"); console.log("ℹ pass 1"); console.log("ℹ fail 0"); process.exit(0);\n'
      : 'console.log("ℹ tests 1"); console.log("ℹ pass 0"); console.log("ℹ fail 1"); console.log("not ok 1 - add returns the sum"); process.exit(1);\n',
    "utf8"
  );
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

// A model that writes one real file, then finishes on every later call.
function writesThenFinishes() {
  let agentCalls = 0;
  return (body) => {
    if (!isAgentRequest(JSON.parse(body))) return textEvents("ok");
    agentCalls += 1;
    if (agentCalls === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "feature.js", content: "export const feature = 1;\n" }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Added the feature module." }) }]);
  };
}

const lineOf = (out, re) => out.split(/\r?\n/).map((l) => l.replace(/^\[[^\]]*\] /, "").trim()).find((l) => re.test(l)) ?? null;

test(
  "e2e: the field's chain, measured — the baseline line and the ledger; the next run reads the ledger; an explicit timeout wins",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedRepo(cwd, { unitPasses: true });
      const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(cwd, ".plugin-data"));
      try {
        await withModelServer(writesThenFinishes(), async (base) => {
          const env = childEnv(cwd, base, RUN_ENV);
          const first = await runCompanion(["task", "--write", "--gate-baseline", ...CHAIN, "--max-iterations", "6", "--cwd", cwd, "add the feature module"], { cwd, env, timeout: scaled(600_000) }); // v3.187.0 (chat-polish, TEST-1)
          assert.equal(first.timedOut, false);
          const out1 = `${first.stdout}\n${first.stderr}`;
          const baseline = lineOf(out1, /^Gate baseline: /);
          assert.ok(baseline, out1);
          // The build step sleeps three seconds (node's own start-up rides on it), the unit step is instant.
          assert.match(baseline, /^Gate baseline: build [34]s ✅ · unit [0-2]s ✅ → step timeouts 2m · 2m \(×3, floor 2m\)$/);
          assert.equal(lineOf(out1, /^Gate step timeouts from the ledger/), null, "both floored — nothing came from the ledger");
          assert.match(out1, /Verdict: ✅ DONE/);
          const ledgerFile = path.join(resolveStateDir(cwd), GATE_LEDGER_FILE);
          const ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
          assert.ok(ledger.steps["node slow-build.mjs"].lastMs >= 2500 && ledger.steps["node slow-build.mjs"].lastMs < 20_000, JSON.stringify(ledger));
          assert.equal(ledger.steps["node slow-build.mjs"].lastPassed, true);
          assert.ok(ledger.steps["node unit.mjs"].samples >= 2, "the baseline and the run's own gate both recorded it");

          // The next run, without the flag: the ledger says the unit step takes 9m 40s, so it gets 29m.
          ledger.steps["node unit.mjs"].lastMs = 580_000;
          fs.writeFileSync(ledgerFile, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
          const second = await runCompanion(["task", "--write", ...CHAIN, "--max-iterations", "6", "--cwd", cwd, "add the feature module again"], { cwd, env, timeout: scaled(600_000) });
          assert.equal(second.timedOut, false);
          const out2 = `${second.stdout}\n${second.stderr}`;
          assert.equal(lineOf(out2, /^Gate step timeouts from the ledger: /), "Gate step timeouts from the ledger: unit 29m (×3 of 9m 40s)", out2);
          assert.equal(lineOf(out2, /^Gate baseline: /), null, "no baseline was asked for");

          // An explicit RECKON_GATE_STEP_TIMEOUT_MS: every step gets it, and no step-timeouts line is printed.
          const third = await runCompanion(["task", "--write", "--gate-baseline", ...CHAIN, "--max-iterations", "6", "--cwd", cwd, "add the feature module once more"], {
            cwd,
            env: { ...env, RECKON_GATE_STEP_TIMEOUT_MS: "1500000" },
            timeout: scaled(600_000)
          });
          assert.equal(third.timedOut, false);
          const out3 = `${third.stdout}\n${third.stderr}`;
          assert.match(lineOf(out3, /^Gate baseline: /) ?? "", /^Gate baseline: build [34]s ✅ · unit [0-2]s ✅$/, "the baseline still measures, the env still decides");
          assert.ok(!/step timeouts/.test(out3), "no step-timeouts line under an explicit env");
        });
      } finally {
        restore();
      }
    });
  }
);

// The red step FIRST: a baseline run as one chain would stop there and never measure the build step after it.
const RED_FIRST_CHAIN = ["--until-all", "unit=node unit.mjs", "--until-all", "build=node slow-build.mjs"];

test("e2e: red at the baseline — the line says so, and the footer names the step red before this run", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd, { unitPasses: false });
    const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(cwd, ".plugin-data"));
    try {
      await withModelServer(writesThenFinishes(), async (base) => {
        const env = childEnv(cwd, base, RUN_ENV);
        const r = await runCompanion(["task", "--write", "--gate-baseline", ...RED_FIRST_CHAIN, "--max-iterations", "6", "--cwd", cwd, "add the feature module"], { cwd, env, timeout: 600_000 });
        assert.equal(r.timedOut, false);
        const out = `${r.stdout}\n${r.stderr}`;
        const baseline = lineOf(out, /^Gate baseline: /);
        assert.match(baseline ?? "", /^Gate baseline: unit [0-2]s ⚠️ RED before this run · build [34]s ✅ → step timeouts 2m · 2m \(×3, floor 2m\)$/, out);
        assert.match(out, /Verdict: ❌ NOT DONE/);
        // The chain stopped at its first step, so the footer takes the single-step form: the sentence, not a trail cell.
        assert.match(out, /Exit gate `node unit\.mjs` still failing \(exit 1\) after 1 loop\(s\)\. It was red before this run \(the baseline saw it fail\)\./, "the footer names it red before this run");
        const ledger = readGateLedger(cwd);
        assert.equal(ledger.steps["node unit.mjs"].lastPassed, false);
        assert.ok(ledger.steps["node slow-build.mjs"], "the step after the red one was still measured — each step runs alone");
      });
    } finally {
      restore();
    }
  });
});
