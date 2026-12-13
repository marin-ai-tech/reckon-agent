// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.176.0 (field, project A phase 3 — `docs/feedback-executors-phase3.md` §4.4): a run cut short by the time or usage limit
// left a bare `stopReason`, and the operator switched Reckon off until the limit recovered. A LIMIT stop — the wall-clock
// ceiling, the iteration budget, an exhausted balance (HTTP 402) or an exhausted usage limit (429) — now leaves the engine's
// own account: `partialReport` on the job, a `PARTIAL` block in `result` and the footer, and a record under `.reckon/` that
// `--resume` seeds its first turn from. `usage_limit` is its own stop reason, and a 402 is not retried (a balance does not heal
// between two requests).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  LIMIT_STOPS,
  buildPartialReport,
  clearPartialReport,
  deriveUnverified,
  isProviderStop,
  isUsageLimitError,
  partialReportPath,
  partialReportSeed,
  readPartialReport,
  renderPartialReport,
  writePartialReport
} from "../scripts/lib/partial-report.mjs";
import { deriveRemaining } from "../scripts/lib/handoff.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};

test("buildPartialReport: only a LIMIT stop has one — timeout, max_iterations, usage_limit; a finish and a plain error do not", () => {
  assert.deepEqual([...LIMIT_STOPS].sort(), ["max_iterations", "timeout", "usage_limit"]);
  for (const stopReason of ["finished", "error", "stuck_no_edits", undefined]) assert.equal(buildPartialReport({ stopReason }), null, String(stopReason));
  const r = buildPartialReport({
    stopReason: "timeout",
    editedFiles: ["a.js", "b.js", "a.js"],
    gate: { passed: false, command: "npm test", failedStep: "unit" },
    remaining: ["make the gate pass"],
    unverified: ["the exit gate was RED"],
    questions: [],
    resumeHint: "task --resume-last"
  });
  assert.equal(r.stopReason, "timeout");
  assert.deepEqual(r.editedFiles, ["a.js", "b.js"], "de-duplicated");
  assert.deepEqual(r.gate, { passed: false, command: "npm test", failedStep: "unit" });
});

test("renderPartialReport: a block that names the reason, the files, the gate, what is unverified and left, and the resume command", () => {
  const lines = renderPartialReport(
    buildPartialReport({
      stopReason: "timeout",
      editedFiles: ["a.js", "b.js"],
      gate: { passed: false, command: "npm test", failedStep: "unit" },
      remaining: ["make the gate pass"],
      unverified: ["the exit gate (`unit`) was RED at the stop"],
      resumeHint: 'node scripts/reckon-companion.mjs task --resume-last --write --cwd "/w"'
    })
  );
  assert.match(lines[0], /^PARTIAL — stopped by timeout \(the wall-clock ceiling/);
  assert.ok(lines.includes("  edited so far: a.js, b.js"));
  assert.ok(lines.includes("  gate: RED at unit (`npm test`)"));
  assert.ok(lines.includes("  unverified: the exit gate (`unit`) was RED at the stop"));
  assert.ok(lines.includes("  remaining: make the gate pass"));
  assert.match(lines.at(-1), /^ {2}resume: node scripts\/reckon-companion\.mjs task --resume-last/);
  assert.deepEqual(renderPartialReport(null), []);
  assert.deepEqual(renderPartialReport({ stopReason: "finished" }), []);
});

test("the footer prints the PARTIAL block for a limit stop and nothing for a finished run", () => {
  const partialReport = buildPartialReport({ stopReason: "max_iterations", editedFiles: ["a.js"], remaining: ["finish it"], resumeHint: "task --resume-last" });
  const withReport = String(buildTaskFooter({ write: true, partialReport }));
  assert.match(withReport, /PARTIAL — stopped by max_iterations/);
  assert.doesNotMatch(String(buildTaskFooter({ write: true })), /PARTIAL —/);
});

test("deriveRemaining / deriveUnverified: the record names what ran out, and what the engine could not verify", () => {
  assert.match(deriveRemaining({ stopReason: "usage_limit" }).join("\n"), /usage limit or an exhausted account balance/);
  assert.match(deriveRemaining({ stopReason: "max_iterations" }).join("\n"), /iteration budget/);
  assert.deepEqual(deriveUnverified({ gate: { passed: false, failedStep: "unit" }, editedCount: 2 }), ["the exit gate (`unit`) was RED at the stop"]);
  assert.deepEqual(deriveUnverified({ gate: null, editedCount: 2 }), ["no exit gate ran — the edits on disk are unverified"]);
  assert.deepEqual(deriveUnverified({ gate: { passed: true }, editedCount: 2 }), []);
});

test("usage_limit is a provider stop everywhere a provider error is: the verdict names it, and 402 / 429 are the limit", () => {
  assert.equal(isProviderStop("usage_limit"), true);
  assert.equal(isProviderStop("error"), true);
  assert.equal(isProviderStop("timeout"), false);
  assert.equal(isUsageLimitError({ status: 402 }), true);
  assert.equal(isUsageLimitError({ status: 429 }), true);
  assert.equal(isUsageLimitError({ status: 500 }), false);
  const v = buildRunVerdict({ stopReason: "usage_limit", notDelivered: true });
  assert.equal(v.done, false);
  assert.ok(v.reasons.some((r) => r.code === "provider-error"), JSON.stringify(v.reasons));
  assert.ok(!v.reasons.some((r) => r.code === "no-edits"), "zero edits under an exhausted balance are a consequence, not the agent's doing");
});

test("write / read / clear: the record lives under .reckon/ and reads back only while it is a limit stop", async () => {
  await withTempWorkspace(async (cwd) => {
    const report = buildPartialReport({ stopReason: "usage_limit", editedFiles: ["a.js"], remaining: ["run the gate"], unverified: ["no exit gate ran — the edits on disk are unverified"] });
    assert.ok(writePartialReport(cwd, report));
    assert.equal(partialReportPath(cwd), path.join(cwd, ".reckon", "partial-report.json"));
    assert.deepEqual(readPartialReport(cwd), report);
    const seed = partialReportSeed(readPartialReport(cwd));
    assert.match(seed, /stopped by usage_limit/);
    assert.match(seed, /- a\.js/);
    assert.match(seed, /- run the gate/);
    clearPartialReport(cwd);
    assert.equal(readPartialReport(cwd), null);
    assert.equal(partialReportSeed(null), null);
  });
});

test("runAgent: a 402 stops the run as `usage_limit` after ONE request — a balance does not heal between two", async () => {
  await withTempWorkspace(async (cwd) => {
    let calls = 0;
    const mock = installFetchMock(() => {
      calls += 1;
      return new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), { status: 402, headers: { "content-type": "application/json" } });
    });
    try {
      const result = await runAgent({
        workspaceRoot: cwd,
        initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "do it" }],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 6,
        env: { ...process.env, RECKON_API_KEY: "sk-test", RECKON_BASE_URL: "https://api.example.com" },
        apiKey: "sk-test",
        baseUrl: "https://api.example.com"
      });
      assert.equal(result.stopReason, "usage_limit");
      assert.equal(calls, 1, "no second call with thinking disabled");
    } finally {
      mock.restore();
    }
  });
});

// ── end to end: the companion against a local model server ───────────────────────────────────────────────────────

const ENV = {
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off"
};
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

test("e2e: a run that hits an exhausted balance ends `usage_limit`, prints the PARTIAL block, stores the report — and `result` prints it again", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    // The model writes a file, then every later call is refused with 402 — the balance ran out mid-run.
    let agentCalls = 0;
    const answer = (body) => {
      const parsed = JSON.parse(body);
      if (!isAgentRequest(parsed)) return textEvents("ok");
      agentCalls += 1;
      if (agentCalls === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "feature.js", content: "export const x = 1;\n" }) }]);
      return { status: 402, body: { error: { message: "Insufficient Balance" } } };
    };
    await withModelServer(answer, async (base) => {
      const env = childEnv(cwd, base, ENV);
      const r = await runCompanion(["task", "--write", "--max-iterations", "8", "--cwd", cwd, "add feature.js"], { cwd, env, timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      assert.match(out, /PARTIAL — stopped by usage_limit/, `out=\n${out}`);
      assert.match(out, / {2}edited so far: feature\.js/);
      assert.match(out, / {2}resume: node scripts\/reckon-companion\.mjs task --resume-last --write --cwd /);
      assert.notEqual(r.status, 0);
      const stored = readPartialReport(cwd);
      assert.ok(stored, "the record under .reckon/");
      assert.equal(stored.stopReason, "usage_limit");
      assert.deepEqual(stored.editedFiles, ["feature.js"]);
      const again = await runCompanion(["result", "--cwd", cwd], { cwd, env, timeout: 120_000 });
      assert.match(`${again.stdout}\n${again.stderr}`, /PARTIAL — stopped by usage_limit/, "`result` prints the same block");
    });
  });
});

test("e2e: `--resume-last` after a limit stop seeds the first turn from the record — and a clean finish removes the record", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    fs.mkdirSync(path.join(cwd, ".reckon"), { recursive: true });
    let phase = "first";
    const bodies = [];
    let agentCalls = 0;
    const answer = (body) => {
      const parsed = JSON.parse(body);
      if (!isAgentRequest(parsed)) return textEvents("ok");
      agentCalls += 1;
      if (phase === "first") {
        return agentCalls === 1 ? toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "feature.js", content: "export const x = 1;\n" }) }]) : { status: 402, body: { error: { message: "Insufficient Balance" } } };
      }
      bodies.push(body);
      return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Continued and finished." }) }]);
    };
    await withModelServer(answer, async (base) => {
      const env = childEnv(cwd, base, ENV);
      await runCompanion(["task", "--write", "--max-iterations", "8", "--cwd", cwd, "add feature.js"], { cwd, env, timeout: 300_000 });
      assert.ok(readPartialReport(cwd), "the first run left its record");
      phase = "second";
      const r = await runCompanion(["task", "--write", "--resume-last", "--max-iterations", "8", "--cwd", cwd, "continue"], { cwd, env, timeout: 300_000 });
      const out = `${r.stdout}\n${r.stderr}`;
      assert.match(out, /Resuming from the partial report of the previous run/, `out=\n${out}`);
      const first = bodies[0] ?? "";
      assert.match(first, /stopped by usage_limit/, "the first request carries the seed");
      assert.match(first, /feature\.js/);
      assert.equal(readPartialReport(cwd), null, "a clean finish removes the stale record");
    });
  });
});
