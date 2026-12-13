// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Multi-role end-to-end workflow against the real DeepSeek API.
 *
 * The test orchestrator plays two human roles around the DeepSeek developer agent:
 *
 *   - CUSTOMER  — writes the brief, defines acceptance criteria, files change requests,
 *                 and runs deterministic acceptance checks (the generated module is
 *                 require()'d in a child process and exercised).
 *   - TEAMLEAD  — runs `adversarial-review` as the code-review gate, reads the verdict
 *                 and findings, and decides ship / send-back. Blocking findings or failed
 *                 acceptance are relayed to the developer for a fix round via `--resume`.
 *   - DEVELOPER — the DeepSeek rescue agent (`task --write`), one resumable thread.
 *
 * Flow: brief -> build -> review -> (fix) -> change request (add ^ operator) -> review
 *       -> (fix) -> final acceptance. Guarantees >=2 developer rounds and >=2 reviews.
 *
 * Skipped unless RECKON_API_KEY is set. Hits the live API; takes a few minutes.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { listThreads } from "../scripts/lib/threads.mjs";
import { listJobs } from "../scripts/lib/state.mjs";
import { readStoredJob } from "../scripts/lib/job-control.mjs";
import { makeTempDir } from "./helpers.mjs";
import { e2eSkip, extractJson, gitInit, runCompanion } from "./e2e-helpers.mjs";

const TEST_TIMEOUT_MS = 15 * 60 * 1000;
const { skip, reason } = e2eSkip();

// --- narration helpers (make the transcript readable in the test output) ---
function customer(message) {
  console.log(`\n[CUSTOMER] ${message}`);
}
function teamlead(message) {
  console.log(`[TEAMLEAD] ${message}`);
}
function developer(message) {
  console.log(`[DEVELOPER] ${message}`);
}

function tail(value, n = 400) {
  const text = String(value ?? "");
  return text.length <= n ? text : `...${text.slice(-n)}`;
}

// --- developer driver ---
function devBuild(prompt, cwd, env) {
  developer("starting a fresh task thread...");
  const res = runCompanion(["task", "--write", "--model", "flash", prompt], { cwd, env });
  assert.equal(res.status, 0, `developer build failed: ${res.stderr}\n${res.stdout}`);
  return res;
}

function devResume(prompt, cwd, env) {
  developer("resuming the existing thread...");
  const res = runCompanion(["task", "--write", "--resume", "--model", "flash", prompt], { cwd, env });
  assert.equal(res.status, 0, `developer resume failed: ${res.stderr}\n${res.stdout}`);
  return res;
}

// --- CUSTOMER: deterministic acceptance via a require() probe in a child process ---
function probeCalculator(workspaceDir) {
  const script = [
    "const path = require('path');",
    `const target = path.join(${JSON.stringify(workspaceDir)}, 'calc.js');`,
    "let mod;",
    "try { mod = require(target); }",
    "catch (e) { process.stdout.write(JSON.stringify({ ok:false, reason:'require failed: '+(e && e.message || e) })); process.exit(0); }",
    "const fn = (mod && mod.calculate) || (typeof mod === 'function' ? mod : null) || (mod && mod.default && mod.default.calculate);",
    "const out = { ok:true, hasFn: typeof fn === 'function' };",
    "if (out.hasFn) {",
    "  const call = (a,op,b) => { try { return fn(a,op,b); } catch (e) { return 'THROW:'+(e && e.message || e); } };",
    "  out.add = call(6,'+',7);",
    "  out.sub = call(9,'-',4);",
    "  out.mul = call(3,'*',4);",
    "  out.div = call(10,'/',2);",
    "  out.divZero = call(5,'/',0);",
    "  out.pow = call(2,'^',10);",
    "}",
    "process.stdout.write(JSON.stringify(out));"
  ].join("\n");
  const res = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 30_000 });
  if (res.status !== 0) {
    return { ok: false, reason: (res.stderr || res.stdout || "probe exited non-zero").trim() };
  }
  try {
    return JSON.parse(res.stdout);
  } catch {
    return { ok: false, reason: `probe output was not JSON: ${res.stdout}` };
  }
}

function evaluateAcceptance(workspaceDir, { requirePow }) {
  const failures = [];

  for (const file of ["calc.js", "SPEC.md", "test.js"]) {
    if (!fs.existsSync(path.join(workspaceDir, file))) {
      failures.push(`${file} is missing`);
    }
  }

  if (fs.existsSync(path.join(workspaceDir, "calc.js"))) {
    const chk = spawnSync(process.execPath, ["--check", path.join(workspaceDir, "calc.js")], {
      encoding: "utf8"
    });
    if (chk.status !== 0) {
      failures.push(`calc.js has a syntax error: ${tail(chk.stderr)}`);
    } else {
      const probe = probeCalculator(workspaceDir);
      if (!probe.ok) {
        failures.push(`calc.js is not requireable as a CommonJS module exporting calculate(): ${probe.reason}`);
      } else if (!probe.hasFn) {
        failures.push("calc.js must export a calculate(a, op, b) function via module.exports");
      } else {
        if (probe.add !== 13) failures.push(`calculate(6,'+',7) must be 13, got ${JSON.stringify(probe.add)}`);
        if (probe.sub !== 5) failures.push(`calculate(9,'-',4) must be 5, got ${JSON.stringify(probe.sub)}`);
        if (probe.mul !== 12) failures.push(`calculate(3,'*',4) must be 12, got ${JSON.stringify(probe.mul)}`);
        if (probe.div !== 5) failures.push(`calculate(10,'/',2) must be 5, got ${JSON.stringify(probe.div)}`);
        if (!String(probe.divZero).toUpperCase().includes("ERROR")) {
          failures.push(`calculate(5,'/',0) must return an ERROR string, got ${JSON.stringify(probe.divZero)}`);
        }
        if (requirePow && probe.pow !== 1024) {
          failures.push(`calculate(2,'^',10) must be 1024, got ${JSON.stringify(probe.pow)}`);
        }
      }
    }
  }

  if (fs.existsSync(path.join(workspaceDir, "test.js"))) {
    const t = spawnSync(process.execPath, ["--test", "test.js"], {
      cwd: workspaceDir,
      encoding: "utf8",
      timeout: 60_000
    });
    if (t.status !== 0) {
      failures.push(`the developer's own test.js does not pass: ${tail(t.stdout + t.stderr, 300)}`);
    }
  }

  return { passed: failures.length === 0, failures };
}

// --- TEAMLEAD: adversarial review as the code-review gate ---
function severityRank(severity) {
  return { critical: 0, high: 1, medium: 2, low: 3 }[severity] ?? 4;
}

function topFindings(critique, limit = 3) {
  return [...(critique.findings ?? [])]
    .sort((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .slice(0, limit);
}

function blockingFindings(critique) {
  return (critique.findings ?? []).filter((f) => f.severity === "critical" || f.severity === "high");
}

function runCritique(workspaceDir, env, focus) {
  teamlead(`requesting an adversarial review (focus: ${focus}).`);
  const res = runCompanion(
    ["adversarial-review", "--scope", "working-tree", "--model", "flash", "--json", focus],
    { cwd: workspaceDir, env }
  );
  if (res.status !== 0) {
    return { ok: false, verdict: null, summary: "", findings: [], raw: res.stderr || res.stdout };
  }
  let payload;
  try {
    payload = JSON.parse(res.stdout);
  } catch {
    return { ok: false, verdict: null, summary: "", findings: [], raw: res.stdout };
  }
  const parsed = payload.result ?? extractJson(payload.reckon?.stdout ?? "");
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, verdict: null, summary: "", findings: [], raw: payload.reckon?.stdout };
  }
  return {
    ok: true,
    verdict: parsed.verdict,
    summary: parsed.summary,
    findings: Array.isArray(parsed.findings) ? parsed.findings : [],
    nextSteps: Array.isArray(parsed.next_steps) ? parsed.next_steps : []
  };
}

function buildFixPrompt({ acceptanceFailures, critique, extra }) {
  const lines = ["The teamlead reviewed your work. Address the items below, then call finish."];
  if (acceptanceFailures.length > 0) {
    lines.push("", "Acceptance criteria currently FAILING (these must pass):");
    for (const failure of acceptanceFailures) {
      lines.push(`- ${failure}`);
    }
  }
  const tops = topFindings(critique, 3);
  if (tops.length > 0) {
    lines.push("", "Reviewer findings to resolve:");
    for (const finding of tops) {
      lines.push(`- [${finding.severity}] ${finding.title}: ${finding.recommendation || finding.body}`);
    }
  }
  if (extra) {
    lines.push("", extra);
  }
  lines.push(
    "",
    "Keep calc.js a CommonJS module exporting calculate(a, op, b) via module.exports, keep the CLI loop guarded by require.main === module, update test.js so it still passes, then call finish."
  );
  return lines.join("\n");
}

// teamlead decision policy: ship only when acceptance passes AND there are no blocking findings.
function teamleadDecision(critique, acceptance) {
  const blocking = blockingFindings(critique);
  const ship = acceptance.passed && blocking.length === 0;
  teamlead(
    `verdict=${critique.verdict ?? "n/a"}, blocking=${blocking.length}, acceptance=${acceptance.passed ? "PASS" : "FAIL"} -> ${ship ? "SHIP" : "SEND BACK"}`
  );
  if (!acceptance.passed) {
    for (const failure of acceptance.failures) {
      teamlead(`  acceptance gap: ${failure}`);
    }
  }
  return { ship, blocking };
}

// FEEDBACK CV3: the acceptance checks (correctness probes, the dev's own test.js) reflect the LIVE model's
// code quality, which varies run to run — a weak flash developer can even REGRESS a fix round. That is not
// a plugin regression (CV reproduced the identical failure on the v0.76 baseline), so it must not turn the
// deterministic gate red. The workflow gets a few rounds to converge (`MAX_FIX_ROUNDS`); if it still
// doesn't, acceptance is reported as a diagnostic rather than asserted. The plugin-orchestration assertions
// (one thread, >=2 dev rounds, >=2 reviews, all jobs completed, structured critique JSON) stay HARD — they
// test what the plugin controls, independent of the model's coding skill.
const MAX_FIX_ROUNDS = 2;

function reportAcceptance(t, acceptance, label) {
  if (acceptance.passed) {
    t.diagnostic(`${label} acceptance passed.`);
    return;
  }
  t.diagnostic(
    `${label} acceptance did not converge after ${MAX_FIX_ROUNDS} developer fix round(s) — treating as ` +
      "live-model variance, NOT a plugin regression (the deterministic orchestration assertions still gate). " +
      `Remaining failures:\n- ${acceptance.failures.join("\n- ")}`
  );
}

test(
  "E2E workflow: customer + teamlead drive DeepSeek through build, review, and a change request",
  { skip, timeout: TEST_TIMEOUT_MS },
  async (t) => {
    if (skip) {
      console.log(`[e2e-workflow] skipped: ${reason}`);
      return;
    }

    const pluginDataDir = makeTempDir("reckon-wf-state-");
    const workspaceDir = makeTempDir("reckon-wf-ws-");
    // FEEDBACK EM1: multi-step workflow (build, then change-request) — a step that changes source without a
    // test is expected here, so opt out of the "no test added -> NOT DONE" gate (it tests pipeline mechanics).
    const env = { ...process.env, CLAUDE_PLUGIN_DATA: pluginDataDir, RECKON_ALLOW_MISSING_TESTS: "1" };

    // listThreads / listJobs run in this process; point them at the isolated state dir.
    const previousPluginData = process.env.CLAUDE_PLUGIN_DATA;
    process.env.CLAUDE_PLUGIN_DATA = pluginDataDir;

    let devRounds = 0;
    let reviewRounds = 0;

    try {
      gitInit(workspaceDir);

      // ===== ACT 0 — CUSTOMER brief =====
      customer(
        "We need a small CLI calculator module. Acceptance: calc.js (CommonJS) exports " +
          "calculate(a, op, b) for + - * /, division by zero returns a string starting with 'ERROR', " +
          "a CLI loop guarded by require.main === module, plus SPEC.md and a passing test.js."
      );
      const brief = [
        "You are a developer building a small CLI calculator. Use write_file to create three files in the workspace root:",
        "  1. SPEC.md — a short spec for the calculator.",
        "  2. calc.js — a CommonJS module. It MUST export a pure function calculate(a, op, b) via `module.exports = { calculate }`.",
        "     Support operators '+', '-', '*', '/'. For division by zero, return the string 'ERROR: division by zero' (do not throw).",
        "     Put any interactive readline CLI loop inside a function and only run it when require.main === module, so the module is side-effect free when required.",
        "  3. test.js — uses node:test and node:assert/strict, require('./calc.js'), and asserts addition, subtraction, multiplication, division, and the division-by-zero ERROR case.",
        "Keep files short and self-contained. Then call finish.",
        "Do not run any shell commands; just write the files and finish."
      ].join("\n");
      devBuild(brief, workspaceDir, env);
      devRounds += 1;

      assert.ok(fs.existsSync(path.join(workspaceDir, "calc.js")), "calc.js must exist after the build");

      // ===== ACT 1 — TEAMLEAD review + CUSTOMER acceptance (phase 1: four operators) =====
      let critique = runCritique(
        workspaceDir,
        env,
        "challenge input validation, the division-by-zero contract, and whether calculate() is cleanly unit-testable"
      );
      reviewRounds += 1;
      assert.ok(critique.ok, `adversarial review should return structured JSON. raw: ${tail(critique.raw)}`);
      assert.ok(["approve", "needs-attention"].includes(critique.verdict), `unexpected verdict: ${critique.verdict}`);

      let acceptance = evaluateAcceptance(workspaceDir, { requirePow: false });
      teamleadDecision(critique, acceptance); // logs the SHIP / SEND-BACK decision

      // Bounded remediation: give the developer up to MAX_FIX_ROUNDS rounds to converge acceptance. A live
      // flash dev varies run to run (and can even regress a round — CV3), so we retry instead of failing on
      // the first wobble; acceptance itself is reported, not asserted (see reportAcceptance).
      for (let round = 1; round <= MAX_FIX_ROUNDS && !acceptance.passed; round += 1) {
        customer(`relaying the teamlead's change requests to the developer (fix round ${round}/${MAX_FIX_ROUNDS}).`);
        const fixPrompt = buildFixPrompt({ acceptanceFailures: acceptance.failures, critique });
        devResume(fixPrompt, workspaceDir, env);
        devRounds += 1;
        acceptance = evaluateAcceptance(workspaceDir, { requirePow: false });
      }
      reportAcceptance(t, acceptance, "phase-1 (four-operator calculator)");
      customer("phase 1 review complete; proceeding to the change request.");

      // ===== ACT 2 — CUSTOMER change request (guarantees a resume round) =====
      customer("change request: add a power operator '^' (e.g. 2 ^ 10 = 1024) and cover it in test.js and SPEC.md.");
      const changeRequest = [
        "Change request from the customer: add support for a power operator '^' to calculate(a, op, b),",
        "so that calculate(2, '^', 10) returns 1024. Update SPEC.md to document it and add a test case for it in test.js.",
        "Do not break any existing behavior. Then call finish."
      ].join("\n");
      devResume(changeRequest, workspaceDir, env);
      devRounds += 1;

      // ===== ACT 3 — TEAMLEAD final review + acceptance (phase 2: includes ^) =====
      critique = runCritique(
        workspaceDir,
        env,
        "verify the new power operator is correct and tested, and that earlier behavior is intact"
      );
      reviewRounds += 1;
      assert.ok(critique.ok, `final adversarial review should return structured JSON. raw: ${tail(critique.raw)}`);

      acceptance = evaluateAcceptance(workspaceDir, { requirePow: true });
      teamleadDecision(critique, acceptance);

      // Same bounded remediation for the power-operator phase; acceptance is reported, not asserted (CV3).
      for (let round = 1; round <= MAX_FIX_ROUNDS && !acceptance.passed; round += 1) {
        customer(`relaying final change requests to the developer (fix round ${round}/${MAX_FIX_ROUNDS}).`);
        const fixPrompt = buildFixPrompt({
          acceptanceFailures: acceptance.failures,
          critique,
          extra: "The power operator '^' must remain supported: calculate(2, '^', 10) === 1024."
        });
        devResume(fixPrompt, workspaceDir, env);
        devRounds += 1;
        acceptance = evaluateAcceptance(workspaceDir, { requirePow: true });
      }
      reportAcceptance(t, acceptance, "phase-2 (with power operator)");

      // ===== Workflow accounting =====
      const threads = listThreads(workspaceDir);
      assert.equal(threads.length, 1, "the whole engagement should use exactly one resumable thread");
      const thread = threads[0];

      const jobs = listJobs(workspaceDir);
      const taskJobs = jobs.filter((j) => j.jobClass === "task");
      const reviewJobs = jobs.filter((j) => j.jobClass === "review");
      assert.ok(taskJobs.length >= 2, `expected >=2 developer rounds, got ${taskJobs.length}`);
      assert.ok(reviewJobs.length >= 2, `expected >=2 teamlead reviews, got ${reviewJobs.length}`);
      for (const job of jobs) {
        assert.equal(job.status, "completed", `${job.id} should be completed`);
      }
      // Every developer round shares the single thread.
      for (const job of taskJobs) {
        assert.equal(job.threadId, thread.id, `task ${job.id} should use the shared thread`);
      }
      // At least one task job recorded token usage (V4 usage accounting).
      const usageJob = taskJobs
        .map((j) => readStoredJob(workspaceDir, j.id))
        .find((stored) => stored?.result?.usage?.total_tokens > 0);
      assert.ok(usageJob, "at least one developer job should record token usage");

      console.log("\n[e2e-workflow] summary:");
      console.log(`  developer rounds : ${devRounds} (jobs: ${taskJobs.length})`);
      console.log(`  teamlead reviews : ${reviewRounds} (jobs: ${reviewJobs.length})`);
      console.log(`  thread           : ${thread.id} (${thread.messages.length} messages)`);
      console.log(`  final verdict    : ${critique.verdict}, acceptance=${acceptance.passed ? "PASS" : "FAIL (reported, not gated)"}`);
      console.log(`  artifacts        : SPEC.md, calc.js, test.js`);
    } finally {
      if (previousPluginData === undefined) {
        delete process.env.CLAUDE_PLUGIN_DATA;
      } else {
        process.env.CLAUDE_PLUGIN_DATA = previousPluginData;
      }
      fs.rmSync(pluginDataDir, { recursive: true, force: true });
      fs.rmSync(workspaceDir, { recursive: true, force: true });
    }
  }
);
