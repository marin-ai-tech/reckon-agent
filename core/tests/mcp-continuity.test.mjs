// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0: the legacy MCP entry must restore the same human authority as CLI resume.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { withTempWorkspace, withModelServer, childEnv } from "./helpers.mjs";
import { createThread, writeThread, readThread } from "../scripts/lib/threads.mjs";
import { normalizeContract } from "../scripts/lib/task-result-contract.mjs";

const canonical = "Port the Java library to Go; preserve the HTTP contract. Explain the result in Russian.";
const turn = "Continue; preserve src/locked.java and the agreed criteria. Fix typo in README.";
const spent = amount => ({ version: 1, currency: "USD", capUsd: 0.05, chainSpentUsd: amount, chainCalls: 1, chainUnknownCalls: 0, historyUnknown: false, stopped: null, updatedAt: new Date().toISOString() });
const conflicting = { v: 1, result_type: "mixed", output_language: "en", source: { task: canonical, answers: [{ id: "language", question: "Output language?", answer: "Русский" }] },
  criteria: [{ id: "description", text: "Explain the result", deliverable: "response", verification: "response", expected: "Explain the result" }, { id: "change", text: "Implement the requested change", deliverable: "change", verification: "command", command: "node -e 0" }] };
assert.equal(normalizeContract(conflicting).error, undefined);
const companion = fileURLToPath(new URL("../scripts/reckon-companion.mjs", import.meta.url));

function drive(args, env) {
  const frames = [{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "reckon_task", arguments: args, _meta: { progressToken: "continuity" } } }];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [companion, "mcp"], { env, windowsHide: true });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
    child.stdout.on("data", c => {
      stdout += c;
      // EOF shuts the real server down; keep input open until the task's actual response arrives.
      if (stdout.split("\n").slice(0, -1).some(line => { try { return JSON.parse(line).id === 2; } catch { return false; } })) child.stdin.end();
    }); child.stderr.on("data", c => { stderr += c; });
    child.stdin.write(frames.map(f => JSON.stringify(f)).join("\n") + "\n");
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 30_000);
    child.once("error", reject);
    child.once("close", status => { clearTimeout(timer); resolve({ status, stdout, stderr, timedOut, frames: stdout.trim().split("\n").filter(Boolean).map(JSON.parse) }); });
  });
}

async function scenario({ legacy = false, history = spent(0), cap = "0", contract = null, meaning = true, fromDefault = false, dryRun = false }, check) {
  await withTempWorkspace(async ws => {
    const saved = process.env.CLAUDE_PLUGIN_DATA; process.env.CLAUDE_PLUGIN_DATA = ws + "/.plugin-data";
    try {
      const thread = createThread(ws, { name: "Reckon Task", model: "deepseek-v4-pro" });
      thread.messages = [{ role: "system", content: "Fixture" }, { role: "user", content: legacy ? canonical : "Compacted discussion; use the pinned original task." }];
      if (!legacy) thread.canonicalTask = canonical;
      if (history) thread.costBudget = history;
      if (contract) thread.resultContract = contract;
      writeThread(ws, thread);
      await withModelServer((body, n) => meaning && n === 1
        ? [{ choices: [{ delta: { content: '{"tier":"quick","method":null,"rigor":"low","size":"small"}' }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }]
        : { status: 402, body: { error: { message: "fixture stops after routing" } } }, async (base, seen) => {
        const env = childEnv(ws, base, { RECKON_SEMANTIC_CLASSIFY: meaning ? "1" : "0", RECKON_MAX_USD: cap,
          RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "1", RECKON_SAMPLES: "1", RECKON_PLAN: "0", RECKON_JUDGES: "off",
          RECKON_READINESS: "off", RECKON_BRIEF_JUDGE: "off", RECKON_PLAN_PANEL: "1", RECKON_REVIEW_PANEL: "1", ...(fromDefault ? { RECKON_TIER_DEFAULT: "auto" } : {}) });
        const r = await drive({ cwd: ws, prompt: meaning ? turn : "Fix typo in README", resume: true, max_iterations: 1, dry_run: dryRun, ...(fromDefault ? {} : { tier: "auto" }) }, env);
        assert.equal(r.timedOut, false, r.stderr); assert.equal(r.status, 0, r.stderr);
        await check({ r, seen, thread: readThread(ws, thread.id) });
      }, { connectionClose: true });
    } finally { if (saved === undefined) delete process.env.CLAUDE_PLUGIN_DATA; else process.env.CLAUDE_PLUGIN_DATA = saved; }
  });
}

for (const legacy of [false, true]) for (const fromDefault of [false, true]) test(`MCP resume routes original and current human instruction (${legacy ? "legacy" : "pinned"}, ${fromDefault ? "default" : "explicit"} auto)`, async () => {
  await scenario({ legacy, fromDefault }, ({ r, seen }) => {
    assert.ok(seen.length >= 2, "positive control reaches routing and then the bounded agent refusal");
    const messages = JSON.stringify(JSON.parse(seen[0].body).messages);
    assert.ok(messages.includes(canonical), "the actual routing request retains the original task");
    assert.ok(messages.includes(turn), "the actual routing request retains the latest human instruction");
    assert.match(r.stdout, /tier \w+ \(auto, resolved after preparation - chosen by meaning/, "the MCP request actually applies automatic tier resolution");
  });
});
for (const [label, history] of [["reached", spent(0.05)], ["unknown", null]]) test(`MCP resume restores ${label} chain spend before routing`, async () => {
  await scenario({ history, cap: "0.05" }, ({ r, seen }) => {
    assert.equal(seen.length, 0, "a stopped chain sends no provider request");
    assert.match(r.stdout, label === "reached" ? /cost-limit/ : /cost-unknown/);
    assert.equal(r.frames.find(f => f.id === 2)?.result?.structuredContent?.done, false);
  });
});
test("MCP resume with known affordable spend still dispatches routing", async () => {
  await scenario({ cap: "0.05", history: spent(0) }, ({ r, seen }) => {
    assert.ok(seen.length >= 2, "complete local-provider prices permit an affordable chain");
    assert.doesNotMatch(r.stdout, /cost-limit|cost-unknown/);
  });
});
test("MCP resume validates language and persists this turn before routing", async () => {
  await scenario({ contract: conflicting }, ({ r, seen, thread }) => {
    assert.equal(seen.length, 0); assert.match(r.stdout, /task-contract-conflict/);
    assert.ok(thread.resultContract.source.answers.some(a => a.answer === "Русский"));
    assert.ok(thread.resultContract.source.answers.some(a => a.answer === turn));
  });
});
test("MCP resume with meaning disabled uses the original task for keyword routing", async () => {
  await scenario({ meaning: false }, ({ r, seen }) => {
    assert.equal(seen.length, 1, "only the agent request is sent; no meaning classifier");
    assert.match(r.stdout, /tier deep .*KEYWORDS.*classifier is off/);
    assert.ok(JSON.parse(seen[0].body).tools?.some(t => t.function?.name === "finish"), "the one request is an actual agent turn");
  });
});
test("MCP dry-run remains model-free on a resumed task", async () => {
  await scenario({ dryRun: true }, ({ r, seen }) => {
    assert.equal(seen.filter(s => /chat\/completions/.test(s.url)).length, 0, "preflight may probe models/balance, never a completion");
    assert.equal(r.frames.find(f => f.id === 2)?.result?.structuredContent?.dry_run, true);
  });
});
