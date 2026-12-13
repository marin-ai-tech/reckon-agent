// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { runBestOfNTask } from "../scripts/lib/task-engines.mjs";
import { sanitizeSubprocessEnv } from "../scripts/lib/process.mjs";
import { resolveJudgeContext, judgeChatCompletion } from "../scripts/lib/judge-context.mjs";
import { streamChatCompletion } from "../scripts/lib/llm.mjs";
import { budgetFromEnv, runWithBudget } from "../scripts/lib/run-cost-budget.mjs";
import { withRunDeadline } from "../scripts/lib/run-deadline.mjs";
import { withTempWorkspace, runCompanion, childEnv } from "./helpers.mjs";
const text = content => [{ choices: [{ delta: { content }, finish_reason: "stop" }] }];
const tool = (name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "fixture-call", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }];
async function provider(answer, fn) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw); seen.push({ body, authorization: req.headers.authorization });
    res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
    for (const event of answer(body, seen.length)) res.write(`data: ${JSON.stringify(event)}\n\n`);
    res.end("data: [DONE]\n\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { return await fn(`http://127.0.0.1:${server.address().port}`, seen); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
function repo(cwd, { indexed = false } = {}) {
  fs.mkdirSync(cwd);
  for (const args of [["init", "-q"], ["config", "user.name", "Fixture"], ["config", "user.email", "fixture@example.invalid"]]) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr);
  }
  fs.writeFileSync(path.join(cwd, "value.txt"), "base\n");
  if (indexed) {
    // Presence drives the three legacy holds. Do not depend on the developer's
    // globally configured CodeGraph MCP; the mocked model never queries it.
    fs.mkdirSync(path.join(cwd, ".codegraph"));
    fs.writeFileSync(path.join(cwd, ".codegraph", "fixture.json"), "{}\n");
    assert.equal(spawnSync("git", ["add", "-f", ".codegraph/fixture.json"], { cwd }).status, 0);
  }
  for (const args of [["add", "."], ["commit", "-qm", "base"]]) assert.equal(spawnSync("git", args, { cwd }).status, 0);
}
const flags = { RECKON_SAMPLES: "2", RECKON_JUDGES: "2", RECKON_PLAN: "0", RECKON_MEMORY: "0", RECKON_MAX_USD: "0", RECKON_PROVENANCE: "0" };

test("actual best-of-N dispatch separates executor and selector providers and records safe provenance", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"); repo(cwd, { indexed: true }); let edits = 0; const progress = [];
    await provider(body => {
      const edited = body.messages.some(m => m.role === "assistant" && m.tool_calls?.some(c => c.function?.name === "edit_file"));
      return edited ? tool("finish", { summary: "Changed the value" }) : tool("edit_file", { path: "value.txt", old_string: "base", new_string: ++edits === 1 ? "one" : "two" });
    }, async (main, mainSeen) => provider(() => text('{"scores":[9,1]}'), async (judge, judgeSeen) => {
      const env = { ...flags, RECKON_API_KEY: "executor-fixture", RECKON_BASE_URL: main, RECKON_JUDGE_MODEL: "selector-fixture", RECKON_JUDGE_BASE_URL: judge, RECKON_JUDGE_API_KEY: "judge-fixture" };
      const result = await runBestOfNTask({ workspaceRoot: cwd, gateChain: [], onProgress: p => progress.push(p.message), runOptions: { workspaceRoot: cwd, write: true, maxIterations: 2, onProgress: p => progress.push(p.message), initialMessages: [{ role: "user", content: "Change the value in value.txt" }], model: "deepseek-v4-pro", apiKey: env.RECKON_API_KEY, baseUrl: main, env } });
      // This legacy card retains the three existing one-time finish holds; routing must not remove them.
      assert.equal(mainSeen.length, 10, progress.join("\n")); assert.equal(judgeSeen.length, 3);
      for (const r of mainSeen) { assert.equal(r.authorization, "Bearer executor-fixture"); assert.equal(r.body.model, "deepseek-v4-pro"); }
      for (const r of judgeSeen) {
        assert.equal(r.authorization, "Bearer judge-fixture"); assert.equal(r.body.model, "selector-fixture");
        for (const k of ["thinking", "prefix", "logprobs", "response_format"]) assert.equal(k in r.body, false);
      }
      assert.equal(result.sampling.judge.model, "selector-fixture"); assert.equal(result.sampling.judge.provider, judge);
      assert.equal(fs.readFileSync(path.join(cwd, "value.txt"), "utf8").replaceAll("\r\n", "\n"), "one\n");
      assert.doesNotMatch(JSON.stringify(result.sampling), /executor-fixture|judge-fixture/);
    }));
  });
});

test("actual CLI review routes primary critics and explicit REVIEW seat independently", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"); repo(cwd); fs.writeFileSync(path.join(cwd, "value.txt"), "changed\n");
    const empty = JSON.stringify({ verdict: "approve", summary: "Checked", findings: [], next_steps: [] });
    await provider(() => text(empty), async (main, mainSeen) => provider(() => text(empty), async (judge, judgeSeen) => provider(() => text(empty), async (review, reviewSeen) => {
      const env = childEnv(ws, main, { RECKON_API_KEY: "executor-fixture", RECKON_REVIEW_PANEL: "2", RECKON_JUDGE_MODEL: "primary-critic", RECKON_JUDGE_BASE_URL: judge, RECKON_JUDGE_API_KEY: "judge-fixture", RECKON_REVIEW_MODEL: "other-critic", RECKON_REVIEW_BASE_URL: review, RECKON_REVIEW_API_KEY: "review-fixture" });
      const r = await runCompanion(["adversarial-review", "--json", "--cwd", cwd], { cwd, env, timeout: 30000 });
      assert.equal(r.status, 0, r.stderr); assert.equal(mainSeen.length, 0); assert.equal(judgeSeen.length, 2); assert.equal(reviewSeen.length, 1);
      for (const req of judgeSeen) { assert.equal(req.authorization, "Bearer judge-fixture"); assert.equal(req.body.model, "primary-critic"); assert.equal("thinking" in req.body, false); }
      assert.equal(reviewSeen[0].authorization, "Bearer review-fixture"); assert.equal(reviewSeen[0].body.model, "other-critic");
      const payload = JSON.parse(r.stdout); assert.deepEqual(payload.judges.map(j => j.model), ["primary-critic", "primary-critic", "other-critic"]);
      assert.doesNotMatch(r.stdout + r.stderr, /executor-fixture|judge-fixture|review-fixture/);
    })));
  });
});

test("invalid foreign judge auth refuses actual auto-tier CLI before any provider call", async () => {
  await withTempWorkspace(async ws => provider(() => text("unexpected"), async (main, seen) => {
    const r = await runCompanion(["task", "--tier", "auto", "--cwd", ws, "Explain the project"], { cwd: ws, env: childEnv(ws, main, { RECKON_SEMANTIC_CLASSIFY: "1", RECKON_JUDGE_BASE_URL: "http://127.0.0.1:1", RECKON_JUDGE_API_KEY: "" }), timeout: 10000 });
    assert.notEqual(r.status, 0); assert.match(r.stderr, /judge-config-invalid.*RECKON_JUDGE_API_KEY/); assert.equal(seen.length, 0);
  }));
});

test("subprocess keep lists cannot expose judge or reviewer credentials, including Windows casing", () => {
  const env = sanitizeSubprocessEnv({ RECKON_JUDGE_API_KEY: "judge-fixture", reckon_review_api_key: "review-fixture", RECKON_DEBATE_JUDGE_API_KEY: "debate-fixture", BUILD_TOKEN: "allowed", PATH: "fixture" }, new Set(["RECKON_JUDGE_API_KEY", "reckon_review_api_key", "RECKON_DEBATE_JUDGE_API_KEY", "BUILD_TOKEN"]));
  assert.deepEqual(env, { BUILD_TOKEN: "allowed", PATH: "fixture" });
});

test("configured judges share executor accounting and cannot escape a stopped cost or time scope", async () => {
  await provider(() => text("executor"), async (main, mainSeen) => provider(() => text("judge"), async (judge, judgeSeen) => {
    const env = { RECKON_API_KEY: "executor-fixture", RECKON_BASE_URL: main, RECKON_JUDGE_MODEL: "judge-model", RECKON_JUDGE_BASE_URL: judge, RECKON_JUDGE_API_KEY: "judge-fixture" };
    const context = resolveJudgeContext({ env, model: "executor-model" });
    const budget = budgetFromEnv(env);
    await runWithBudget(budget, async () => {
      await streamChatCompletion({ model: "executor-model", baseUrl: main, apiKey: env.RECKON_API_KEY, messages: [{ role: "user", content: "executor" }] });
      await judgeChatCompletion(context, { messages: [{ role: "user", content: "judge" }] });
    });
    const snapshot = budget.snapshot();
    assert.equal(snapshot.calls, 2); assert.equal(snapshot.unknownCalls, 2);
    assert.deepEqual(snapshot.models.map(m => m.model).sort(), ["executor-model", "judge-model"]);
    assert.equal(mainSeen.length, 1); assert.equal(judgeSeen.length, 1);
    const capped = budgetFromEnv({ ...env, RECKON_MAX_USD: "1" });
    await assert.rejects(runWithBudget(capped, () => judgeChatCompletion(context, { messages: [{ role: "user", content: "unpriced judge" }] })), /cost-unknown/);
    assert.equal(capped.snapshot().stopped.reason, "cost-unknown");
    await assert.rejects(withRunDeadline(Date.now() - 1, () => judgeChatCompletion(context, { messages: [{ role: "user", content: "late judge" }] })), /deadline|time limit/i);
    assert.equal(judgeSeen.length, 1, "neither refused judge dispatch reached the endpoint");
  }));
});

test("read-only judge-role CLI keeps the real tool loop and every request on its configured provider", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"); repo(cwd);
    await provider(() => text("unexpected executor request"), async (main, mainSeen) => provider(body => {
      if (!body.tools) return text("null"); // classification abstains; its request must still use the judge route
      const read = body.messages.some(m => m.role === "tool" && /base/.test(m.content || ""));
      return read ? tool("finish", { summary: "ALLOW: inspected value.txt" }) : tool("read_file", { path: "value.txt" });
    }, async (judge, judgeSeen) => {
      const env = childEnv(ws, main, { RECKON_API_KEY: "executor-fixture", RECKON_JUDGE_MODEL: "stop-judge", RECKON_JUDGE_BASE_URL: judge, RECKON_JUDGE_API_KEY: "judge-fixture", RECKON_JUDGES: "off", RECKON_AUTO_RETRY: "0", RECKON_SEMANTIC_CLASSIFY: "1" });
      const result = await runCompanion(["task", "--judge-role", "--tier", "auto", "--json", "--max-iterations", "3", "--cwd", cwd, "Read value.txt and answer ALLOW: inspected value.txt."], { cwd, env, timeout: 60000 });
      assert.equal(result.status, 0, result.stderr); assert.equal(mainSeen.length, 0);
      assert.ok(judgeSeen.length >= 2, "the judge actually read a file then finished");
      assert.ok(judgeSeen.some(req => !req.body.tools), "entry classification was measured too");
      for (const req of judgeSeen) {
        assert.equal(req.body.model, "stop-judge"); assert.equal(req.authorization, "Bearer judge-fixture");
        assert.equal("thinking" in req.body, false);
        assert.ok(req.body.messages.every(m => !("reasoning_content" in m) && !("prefix" in m)));
      }
      assert.match(JSON.parse(result.stdout).rawOutput, /^ALLOW:/);
      assert.doesNotMatch(result.stdout + result.stderr, /executor-fixture|judge-fixture/);
      assert.equal(fs.readFileSync(path.join(cwd, "value.txt"), "utf8"), "base\n");
    }));
  });
});

test("judge-role refuses write and worktree combinations before auto classification dispatch", async () => {
  await withTempWorkspace(async ws => provider(() => text("unexpected"), async (main, seen) => {
    for (const flags of [["--write"], ["--worktree"], []]) {
      const env = childEnv(ws, main, { RECKON_SEMANTIC_CLASSIFY: "1", ...(flags.length ? {} : { RECKON_WORKTREE: "1" }) });
      const result = await runCompanion(["task", "--judge-role", "--tier", "auto", ...flags, "--cwd", ws, "Check this project"], { cwd: ws, env, timeout: 10000 });
      assert.notEqual(result.status, 0); assert.match(result.stderr, /judge-role is read-only/);
    }
    assert.equal(seen.length, 0);
  }));
});

test("both optional stop hooks perform their actual read-only review on the configured judge", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"); repo(cwd);
    await provider(() => text("unexpected executor request"), async (main, mainSeen) => provider(body => {
      return body.messages.some(m => m.role === "tool" && /base/.test(m.content || "")) ? tool("finish", { summary: "ALLOW: inspected value.txt" }) : tool("read_file", { path: "value.txt" });
    }, async (judge, judgeSeen) => {
      const env = childEnv(ws, main, { RECKON_API_KEY: "executor-fixture", RECKON_JUDGE_MODEL: "hook-judge", RECKON_JUDGE_BASE_URL: judge, RECKON_JUDGE_API_KEY: "judge-fixture", RECKON_JUDGES: "off", RECKON_MAX_ITERATIONS: "3", RECKON_AUTO_RETRY: "0", RECKON_COMPANION_ROOT: path.resolve("core") });
      const setup = spawnSync(process.execPath, ["--input-type=module", "-e", `import { setConfig } from ${JSON.stringify(pathToFileURL(path.resolve("core/scripts/lib/state.mjs")).href)};setConfig(process.cwd(), 'stopReviewGate', true);`], { cwd, env, encoding: "utf8" });
      assert.equal(setup.status, 0, setup.stderr);
      // The Cursor hook is checked on port/cursor, where that port lives; the core hook everywhere.
      for (const hook of ["core/scripts/stop-review-gate-hook.mjs", "ports/cursor/.cursor/reckon/hooks/stop-review-gate.mjs"].filter((h) => fs.existsSync(h))) {
        const before = judgeSeen.length;
        const result = await new Promise(resolve => {
          const child = spawn(process.execPath, [path.resolve(hook)], { cwd, env, windowsHide: true });
          let stdout = "", stderr = ""; child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
          child.stdout.on("data", d => { stdout += d; }); child.stderr.on("data", d => { stderr += d; });
          const timer = setTimeout(() => child.kill(), 60000);
          child.on("close", status => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
          child.stdin.end(JSON.stringify({ cwd, last_assistant_message: "Done" }));
        });
        assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), "", result.stdout);
        assert.ok(judgeSeen.length >= before + 2, `${hook} really executed the review`);
      }
      assert.equal(mainSeen.length, 0);
      for (const req of judgeSeen) { assert.equal(req.body.model, "hook-judge"); assert.equal(req.authorization, "Bearer judge-fixture"); }
    }));
  });
});
