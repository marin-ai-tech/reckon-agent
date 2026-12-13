// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0: independent real CLI/process regression fixtures; no paid provider.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { withTempWorkspace, withModelServer, childEnv, runCompanion } from "./helpers.mjs";
import { addTaskWorktree } from "../scripts/lib/git.mjs";
import { createThread, writeThread, readThread } from "../scripts/lib/threads.mjs";
import { upsertJob, writeJobFile, listJobs, readJobFile, resolveJobFile } from "../scripts/lib/state.mjs";

import { normalizeContract } from "../scripts/lib/task-result-contract.mjs";

const canonical = "Port the Java library to Go; preserve the HTTP contract. Explain the result in Russian.";
const turn = "Continue; preserve src/locked.java and the agreed criteria.";
const events = text => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
function git(cwd, ...args) { const r = spawnSync("git", args, { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; }
const spent = amount => ({ version: 1, currency: "USD", capUsd: 0.05, chainSpentUsd: amount, chainCalls: 1, chainUnknownCalls: 0, historyUnknown: false, stopped: null, updatedAt: new Date().toISOString() });
const conflicting = { v: 1, result_type: "mixed", output_language: "en", source: { task: canonical, answers: [{ id: "language", question: "Output language?", answer: "Русский" }] },
  criteria: [{ id: "description", text: "Explain the result", deliverable: "response", verification: "response", expected: "Explain the result" }, { id: "change", text: "Implement the requested change", deliverable: "change", verification: "command", command: "node -e 0" }] };

assert.equal(normalizeContract(conflicting).error, undefined, "fixture is structurally valid; only its language conflicts");

async function scenario({ legacy = false, deferred = true, history = spent(0), cap = "0", contract = null, background = false }, check) {
  await withTempWorkspace(async ws => {
    const repo = path.join(ws, "repo"), tmp = path.join(ws, "tmp"); fs.mkdirSync(repo); fs.mkdirSync(tmp);
    fs.writeFileSync(path.join(repo, "base.txt"), "base\n");
    git(repo, "init", "-q"); git(repo, "config", "user.name", "Fixture"); git(repo, "config", "user.email", "fixture@example.invalid"); git(repo, "add", "."); git(repo, "commit", "-qm", "base");
    const previous = process.env.CLAUDE_PLUGIN_DATA; process.env.CLAUDE_PLUGIN_DATA = path.join(ws, ".plugin-data");
    let wt;
    try {
      wt = addTaskWorktree(repo, "continuity-fixture", { tmpRoot: tmp });
      const thread = createThread(wt.path, { name: "Reckon Task", model: "deepseek-v4-pro" });
      thread.messages = [{ role: "system", content: "Fixture" }, { role: "user", content: legacy ? canonical : "Compacted earlier discussion; use the pinned original task." }];
      if (!legacy) thread.canonicalTask = canonical;
      if (history) thread.costBudget = history;
      if (contract) thread.resultContract = contract;
      writeThread(wt.path, thread);
      upsertJob(repo, { id: "previous-fixture", jobClass: "task", status: "completed", threadId: thread.id, write: true });
      writeJobFile(repo, "previous-fixture", { result: { worktree: wt } });
      await withModelServer(() => events('{"tier":"campaign","method":null,"rigor":"low","size":"small"}'), async (base, seen) => {
        const env = childEnv(ws, base, { TEMP: tmp, TMP: tmp, TMPDIR: tmp, RECKON_SEMANTIC_CLASSIFY: "1", RECKON_MAX_USD: cap,
          RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "1", RECKON_SAMPLES: "", RECKON_PLAN: "0", RECKON_JUDGES: "off" });
        const args = ["task", "--write", "--worktree", "--resume", "--tier", "auto", "--max-iterations", "1", "--cwd", repo];
        if (deferred) args.push("--setup", "node -e 0");
        if (background) args.push("--background", "--json");
        args.push(turn);
        let r = await runCompanion(args, { cwd: repo, env, timeout: 30_000 });
        assert.equal(r.timedOut, false, r.stderr);
        if (background) {
          assert.equal(r.status, 0, r.stderr);
          const jobId = JSON.parse(r.stdout).jobId;
          const finished = await runCompanion(["status", jobId, "--wait", "--timeout-ms", "20000", "--json", "--cwd", repo], { cwd: repo, env, timeout: 30_000 });
          const job = JSON.parse(finished.stdout).job;
          assert.ok(!["running", "queued"].includes(job.status), "the fixture worker has ended before cleanup");
          const log = job.logFile && fs.existsSync(job.logFile) ? fs.readFileSync(job.logFile, "utf8") : "";
          r = { ...finished, stderr: finished.stderr + log };
        }
        const latest = listJobs(repo).find(job => job.id !== "previous-fixture");
        const stored = latest ? readJobFile(resolveJobFile(repo, latest.id)) : null;
        await check({ r, seen, thread: readThread(wt.path, thread.id), stored, expectedTree: wt, latest });
      });
    } finally {
      if (wt) { const rel = path.relative(ws, wt.path); assert.ok(rel && !rel.startsWith("..") && !path.isAbsolute(rel)); git(repo, "worktree", "remove", "--force", wt.path); }
      if (previous === undefined) delete process.env.CLAUDE_PLUGIN_DATA; else process.env.CLAUDE_PLUGIN_DATA = previous;
    }
  });
}

for (const deferred of [false, true]) for (const legacy of [false, true]) test(`${deferred ? "deferred" : "entry"} worktree resume classifies canonical ask plus turn (${legacy ? "legacy first message" : "pinned canonical"})`, async () => {
  await scenario({ legacy, deferred }, ({ r, seen }) => {
    assert.match(r.stderr, /--worktree cannot be combined with best-of-N sampling/, "campaign fixture stops before agent dispatch");
    assert.equal(seen.length, 1);
    const messages = JSON.stringify(JSON.parse(seen[0].body).messages);
    assert.ok(messages.includes(canonical), "deferred classifier retains the original ask");
    assert.ok(messages.includes(turn), "deferred classifier also retains this turn's instruction");
  });
});

for (const deferred of [false, true]) for (const [label, history] of [["reached", spent(0.05)], ["unknown", null]]) test(`${deferred ? "deferred" : "entry"} worktree resume restores ${label} spend before any classifier request`, async () => {
  await scenario({ history, cap: "0.05", deferred }, ({ r, seen, stored, expectedTree, latest, thread }) => {
    assert.equal(seen.length, 0, "a stopped chain sends no deferred request");
    assert.match(r.stdout + r.stderr, label === "reached" ? /cost-limit/ : /cost-unknown/);
    assert.equal(stored?.result?.worktree?.path, expectedTree.path, "a cost refusal keeps the tree addressable");
    assert.equal(latest.threadId, thread.id, "the refusal still identifies the resumed thread");
  });
});

test("a priced worktree continuation below its cap really dispatches its classifier", async () => {
  // Positive control: missing local-provider prices must not hide a missing prior-spend guard.
  await scenario({ history: spent(0), cap: "0.05" }, ({ r, seen }) => {
    assert.equal(seen.length, 1, "known affordable history permits routing");
    assert.match(r.stdout + r.stderr, /--worktree cannot be combined with best-of-N sampling/);
    assert.doesNotMatch(r.stdout + r.stderr, /cost-limit|cost-unknown/);
  });
});

for (const deferred of [false, true]) test(`${deferred ? "deferred" : "entry"} worktree resume validates and persists human continuation before classification`, async () => {
  await scenario({ contract: conflicting, deferred }, ({ r, seen, thread, stored, expectedTree }) => {
    assert.equal(seen.length, 0, "conflicting criteria refuse before even a classifier request");
    assert.match(r.stdout + r.stderr, /task-contract-conflict/);
    assert.ok(thread.resultContract.source.answers.some(a => a.answer === turn), "the newest human instruction is kept on refusal");
    assert.ok(thread.resultContract.source.answers.some(a => a.answer === "Русский"), "the language answer is retained");
    assert.equal(stored?.result?.worktree?.path, expectedTree.path, "a criteria refusal keeps the tree addressable");
  });
});

test("background deferred worktree resume retains the original ask and current instruction", async () => {
  await scenario({ background: true }, ({ r, seen }) => {
    assert.match(r.stderr + r.stdout, /--worktree cannot be combined with best-of-N sampling/);
    assert.equal(seen.length, 1);
    const messages = JSON.stringify(JSON.parse(seen[0].body).messages);
    assert.ok(messages.includes(canonical)); assert.ok(messages.includes(turn));
  });
});
