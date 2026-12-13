// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runAgent } from "../scripts/lib/agent.mjs";
import { runBestOfNTask } from "../scripts/lib/task-engines.mjs";
import { snapshotCarry, applyCarry, prepareTaskWorktree } from "../scripts/lib/worktree-setup.mjs";
import { addTaskWorktree } from "../scripts/lib/git.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const finishResponse = () => new Response([
  { choices: [{ delta: { tool_calls: [{ index: 0, id: "finish-1", type: "function", function: { name: "finish", arguments: '{"summary":"Overview provided"}' } }] }, finish_reason: "tool_calls" }] },
  { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
].map(event => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
const profile = { RECKON_MAX_ITERATIONS: "2", RECKON_SAMPLES: "2", RECKON_JUDGES: "off", RECKON_PLAN: "0", RECKON_MAX_USD: "0" };
const git = (cwd, ...args) => { const r = spawnSync("git", args, { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
function repo(cwd) { fs.mkdirSync(cwd); git(cwd, "init", "-q"); git(cwd, "config", "user.name", "Fixture"); git(cwd, "config", "user.email", "fixture@example.invalid"); fs.writeFileSync(path.join(cwd, "base.txt"), "base\n"); git(cwd, "add", "."); git(cwd, "commit", "-qm", "base"); }

test("the actual agent reads its request's iteration profile without changing the global environment", async () => {
  await withTempWorkspace(async ws => {
    const previous = process.env.RECKON_MAX_ITERATIONS, fetch = globalThis.fetch; let calls = 0; const messages = [];
    process.env.RECKON_MAX_ITERATIONS = "11";
    globalThis.fetch = async () => { calls++; return finishResponse(); };
    try {
      const r = await runAgent({ workspaceRoot: ws, initialMessages: [{ role: "user", content: "Explain the workspace" }], apiKey: "fixture", baseUrl: "http://fixture.invalid", model: "fixture", env: profile, onProgress: p => messages.push(p.message) });
      assert.equal(r.finished, true); assert.equal(calls, 1);
      assert.ok(messages.some(m => /Budget: 2 edit steps/.test(m)), messages.join("\n"));
      assert.equal(process.env.RECKON_MAX_ITERATIONS, "11");
    } finally { globalThis.fetch = fetch; if (previous === undefined) delete process.env.RECKON_MAX_ITERATIONS; else process.env.RECKON_MAX_ITERATIONS = previous; }
  });
});

test("best-of-N uses the same request profile for the actual number of candidate runs", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"); repo(cwd);
    const fetch = globalThis.fetch, previous = process.env.RECKON_SAMPLES; let calls = 0;
    process.env.RECKON_SAMPLES = "1"; globalThis.fetch = async () => { calls++; return finishResponse(); };
    try {
      const r = await runBestOfNTask({ workspaceRoot: cwd, gateChain: [], runOptions: { workspaceRoot: cwd, write: false, initialMessages: [{ role: "user", content: "Explain workspace" }], apiKey: "fixture", baseUrl: "http://fixture.invalid", model: "fixture", env: profile } });
      assert.equal(r.sampling.samples, 2); assert.equal(calls, 2); assert.equal(process.env.RECKON_SAMPLES, "1");
    } finally { globalThis.fetch = fetch; if (previous === undefined) delete process.env.RECKON_SAMPLES; else process.env.RECKON_SAMPLES = previous; }
  });
});

test("a newly carried path cannot write through a destination junction outside the worktree", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"), outside = path.join(ws, "outside"); repo(cwd); fs.mkdirSync(outside);
    const wt = addTaskWorktree(cwd, "profile-junction-" + Date.now());
    try {
      fs.mkdirSync(path.join(cwd, "folder")); fs.writeFileSync(path.join(cwd, "folder/new.txt"), "caller\n");
      fs.symlinkSync(outside, path.join(wt.path, "folder"), process.platform === "win32" ? "junction" : "dir");
      const snap = snapshotCarry({ callerRoot: cwd, tmpDir: path.join(ws, "snapshot") });
      assert.throws(() => applyCarry(snap, wt), /destination symlink or junction outside/);
      assert.equal(fs.existsSync(path.join(outside, "new.txt")), false);
    } finally { git(cwd, "worktree", "remove", "--force", wt.path); }
  });
});

test("setup progress never prints a configured secret embedded in the explicit command", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"); repo(cwd); const wt = addTaskWorktree(cwd, "profile-secret-" + Date.now());
    const secret = "fixture-secret-2189621", messages = [];
    try {
      await prepareTaskWorktree({ callerRoot: cwd, worktree: wt, setup: `"${process.execPath}" -e "process.stdout.write('${secret}')"`, env: { ...process.env, RECKON_API_KEY: secret }, onProgress: p => messages.push(p.message) });
      assert.ok(!messages.join("\n").includes(secret)); assert.ok(messages.some(m => m.includes("REDACTED")));
    } finally { git(cwd, "worktree", "remove", "--force", wt.path); }
  });
});

test("a deferred campaign tier cannot bypass the existing worktree/sampling exclusion", async () => {
  await withTempWorkspace(async ws => {
    const cwd = path.join(ws, "repo"), tmp = path.join(ws, "tmp"); repo(cwd); fs.mkdirSync(tmp);
    try {
      await withModelServer(body => JSON.parse(body).tools
        ? [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "finish-profile", type: "function", function: { name: "finish", arguments: '{"summary":"Checked"}' } }] }, finish_reason: "tool_calls" }] }]
        : [{ choices: [{ delta: { content: '{"tier":"campaign","method":null,"rigor":"low","size":"small"}' }, finish_reason: "stop" }] }], async (base, seen) => {
        const r = await runCompanion(["task", "--write", "--worktree", "--tier", "auto", "--max-iterations", "1", "--setup", "node -e 0", "--cwd", cwd, "check"], { cwd, env: childEnv(ws, base, { RECKON_SEMANTIC_CLASSIFY: "1", RECKON_SAMPLES: "", RECKON_MAX_USD: "0", TEMP: tmp, TMP: tmp, TMPDIR: tmp }), timeout: 30000 });
        assert.notEqual(r.status, 0); assert.match(r.stderr, /--worktree cannot be combined with best-of-N sampling/);
        assert.equal(seen.length, 1, "only the deferred classifier ran, no agent or sample dispatch");
      });
    } finally {
      const trees = git(cwd, "worktree", "list", "--porcelain").split("\n").filter(l => l.startsWith("worktree ")).map(l => l.slice(9).trim());
      for (const tree of trees.slice(1)) { const relative = path.relative(ws, tree); assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative)); git(cwd, "worktree", "remove", "--force", tree); }
    }
  });
});
