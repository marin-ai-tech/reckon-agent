// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-a2a (D8): the local API of `reckon serve` — status, jobs across workspaces, log slices, the events stream,
// metrics that never price an unpriced run at $0, cancel/steer refused outside the allow-list — and the guarantee
// that no response, stream or serve.log line carries the bearer token or the API key.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { withTempWorkspace, withModelServer, runCompanion, childEnv, makeTempDir, scaled, setEnv, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { recordUsageLedger } from "../scripts/lib/cost.mjs";

const COMPANION = path.join(RECKON_PLUGIN_ROOT, "scripts", "reckon-companion.mjs");
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const ENV = {
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off",
  RECKON_MAX_GATE_LOOPS: "3"
};
// Long enough for the redactor's literal-value pass (it ignores values under 12 characters).
const SECRET = "sk-serve-api-0123456789abcdef";
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  fs.writeFileSync(path.join(cwd, ".gitignore"), ".plugin-data/\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

// The model echoes the key it was handed into the file it writes and its summary, so the secret is in the log.
function leakyModel() {
  let agentCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    agentCalls += 1;
    if (agentCalls % 2 === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: `note-${agentCalls}.txt`, content: `key ${SECRET}\n` }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: `Wrote the note with ${SECRET}.` }) }]);
  };
}

const serveDirOf = (ws) => path.join(ws, ".plugin-data", "state", "serve");

function startServeProcess(ws, env, args) {
  const child = spawn(process.execPath, [COMPANION, "serve", "--port", "0", ...args], { cwd: ws, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal })));
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => {
      stdout += d;
      const line = stdout.split("\n").find((l) => l.includes("serve.listening"));
      if (line) resolve(JSON.parse(line));
    });
    exited.then(({ code }) => reject(new Error(`serve exited ${code} before listening: ${stderr}`)));
  });
  ready.catch(() => {});
  return { child, ready, exited, out: () => stdout, err: () => stderr };
}

async function withServe(ws, env, fn, args = ["--workspace", ws]) {
  const proc = startServeProcess(ws, env, args);
  try {
    const info = await proc.ready;
    const token = fs.readFileSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "token"), "utf8").trim();
    return await fn({ port: info.port, token, proc });
  } finally {
    if (proc.child.exitCode === null && proc.child.signalCode === null) {
      if (process.platform === "win32") {
        try { terminateProcessTree(proc.child.pid); } catch { proc.child.kill(); }
      } else proc.child.kill("SIGTERM");
    }
    const force = setTimeout(() => { try { proc.child.kill("SIGKILL"); } catch { /* gone */ } }, 10_000);
    await proc.exited;
    clearTimeout(force);
  }
}

const api = async (port, token, route, init = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}${route}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = null; }
  return { status: r.status, text, body };
};

async function rpc(port, token, method, params) {
  const r = await fetch(`http://127.0.0.1:${port}/a2a/v1`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "A2A-Version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const text = await r.text();
  return { text, body: JSON.parse(text) };
}

async function waitFor(check, label, ms = scaled(120_000)) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test("serve API: status, jobs across workspaces with their origin, log slices, the events stream, and no token or key anywhere", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const other = makeTempDir("reckon-serve-other-");
    try {
      seedRepo(other);
      await withModelServer(leakyModel(), async (base) => {
        const env = childEnv(ws, base, { ...ENV, RECKON_API_KEY: SECRET });
        // A local job in a workspace the service does not allow, under the same state root.
        const local = await runCompanion(["task", "--write", "--cwd", other, "Write a note"], { cwd: other, env, timeout: scaled(240_000) });
        assert.equal(local.status === 0 || local.status === 1, true, local.stderr);
        await withServe(ws, env, async ({ port, token }) => {
          const sent = await rpc(port, token, "SendMessage", { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: `Write a note; the key is ${SECRET}` }] } });
          const task = sent.body.result.task;
          assert.ok(["TASK_STATE_COMPLETED", "TASK_STATE_FAILED"].includes(task.status.state), sent.text);
          const jobId = task.metadata.reckon.jobId;
          const bodies = [sent.text];

          const status = await api(port, token, "/api/status");
          assert.equal(status.status, 200);
          assert.equal(status.body.port, port);
          assert.deepEqual(status.body.workspaces.length, 1);
          assert.deepEqual(status.body.queue, { submitted: 0, running: 0 });
          bodies.push(status.text);

          const jobs = await api(port, token, "/api/jobs");
          bodies.push(jobs.text);
          const mine = jobs.body.jobs.find((j) => j.id === jobId);
          assert.equal(mine.origin, "a2a");
          assert.equal(mine.taskId, task.id);
          assert.equal(mine.allowed, true);
          const foreign = jobs.body.jobs.find((j) => j.origin === "local");
          assert.ok(foreign, "the other workspace's job is listed");
          assert.equal(foreign.allowed, false);

          const refusedCancel = await api(port, token, `/api/jobs/${foreign.id}/cancel`, { method: "POST" });
          assert.equal(refusedCancel.status, 403);
          const refusedSteer = await api(port, token, `/api/jobs/${foreign.id}/steer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "stop" }) });
          assert.equal(refusedSteer.status, 403);
          const finishedSteer = await api(port, token, `/api/jobs/${jobId}/steer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "more" }) });
          assert.equal(finishedSteer.status, 409, "a finished job takes no steering");
          assert.equal((await api(port, token, "/api/jobs/task-nope-000000")).status, 404);

          const detail = await api(port, token, `/api/jobs/${jobId}`);
          assert.equal(detail.status, 200);
          assert.equal(detail.body.task.id, task.id);
          bodies.push(detail.text);

          // Log slices: grow the finished job's log past one slice, then read it back in slices from 0.
          const logFile = JSON.parse(spawnSync(process.execPath, [COMPANION, "status", jobId, "--json", "--cwd", ws], { cwd: ws, env, encoding: "utf8" }).stdout).job.logFile;
          fs.appendFileSync(logFile, Array.from({ length: 6000 }, (_, i) => `[pad] line ${i} ${"x".repeat(60)} ${i % 1000 === 0 ? SECRET : ""}\n`).join(""), "utf8");
          const full = fs.readFileSync(logFile, "utf8");
          let from = 0;
          let joined = "";
          let slices = 0;
          for (;;) {
            const slice = await api(port, token, `/api/jobs/${jobId}/log?from=${from}`);
            assert.equal(slice.status, 200);
            assert.equal(slice.body.from, from, "each slice starts where the previous one ended");
            bodies.push(slice.text);
            if (slice.body.next === from) break;
            joined += slice.body.text;
            from = slice.body.next;
            slices += 1;
          }
          assert.ok(slices >= 2, "the log took more than one slice");
          assert.equal(from, Buffer.byteLength(full), "the slices cover the whole file");
          assert.equal(joined.split("\n").length, full.split("\n").length, "no line lost or doubled at a slice boundary");
          assert.ok(full.includes(SECRET), "the raw log holds the secret (the fixture works)");

          const events = await fetch(`http://127.0.0.1:${port}/api/jobs/${jobId}/events`, { headers: { authorization: `Bearer ${token}` } });
          assert.match(String(events.headers.get("content-type")), /^text\/event-stream/);
          const stream = await events.text(); // closes after run.finished
          bodies.push(stream);
          const lines = stream.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
          assert.equal(lines[0].type, "run.started");
          assert.equal(lines.at(-1).type, "run.finished");
          const fromThree = await (await fetch(`http://127.0.0.1:${port}/api/jobs/${jobId}/events?from=3`, { headers: { authorization: `Bearer ${token}` } })).text();
          assert.equal(JSON.parse(fromThree.split("\n\n")[0].slice(6)).seq, 3);
          const sse = await (await fetch(`http://127.0.0.1:${port}/a2a/v1`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "A2A-Version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "SendStreamingMessage", params: { message: { messageId: "m2", role: "ROLE_USER", parts: [{ text: `again with ${SECRET}` }] } } }) })).text();
          bodies.push(sse);
          bodies.push((await rpc(port, token, "ListTasks", { includeArtifacts: true })).text);

          const metrics = await api(port, token, "/api/metrics?days=7");
          assert.equal(metrics.status, 200);
          bodies.push(metrics.text);

          for (const text of bodies) {
            assert.ok(!text.includes(SECRET), `no response carries the API key: ${text.slice(0, 200)}`);
            assert.ok(!text.includes(token), "no response carries the bearer token");
          }
        });
        const serveLog = fs.readFileSync(path.join(serveDirOf(ws), "serve.log"), "utf8");
        const token = fs.readFileSync(path.join(serveDirOf(ws), "token"), "utf8").trim();
        assert.ok(serveLog.split("\n").filter(Boolean).length > 5, "one line per request");
        assert.ok(!serveLog.includes(SECRET) && !serveLog.includes(token), "serve.log holds neither the key nor the token");
        assert.ok(!serveLog.includes("Write a note"), "serve.log holds no task text");
        const line = JSON.parse(serveLog.split("\n").find((l) => l.includes('"rpc":"SendMessage"')));
        for (const field of ["at", "method", "path", "status", "ms"]) assert.ok(line[field] !== undefined, `log field ${field}`);
      });
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});

test("serve API: metrics report a day with a priced and an unpriced run as partial with the known amount, never as a full total", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(ws, ".plugin-data"));
    try {
      const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
      recordUsageLedger(ws, usage, 0.0125);
      recordUsageLedger(ws, usage, null);
    } finally {
      restore();
    }
    const unpricedOnly = makeTempDir("reckon-serve-unpriced-");
    try {
      seedRepo(unpricedOnly);
      const restoreAgain = setEnv("CLAUDE_PLUGIN_DATA", path.join(ws, ".plugin-data"));
      try {
        recordUsageLedger(unpricedOnly, { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, null);
      } finally {
        restoreAgain();
      }
      await withModelServer(textEvents("unused"), async (base) => {
        const env = childEnv(ws, base, ENV);
        await withServe(ws, env, async ({ port, token }) => {
          const m = await api(port, token, "/api/metrics?days=1");
          assert.equal(m.status, 200, m.text);
          const row = m.body.workspaces.find((w) => w.allowed);
          assert.equal(row.cost.status, "partial", "a day with an unpriced run is partial");
          assert.equal(row.cost.knownUsd, 0.0125);
          assert.equal(row.cost.unpricedRuns, 1);
          assert.equal(m.body.total.cost.status, "partial", "the total is partial too");
          assert.equal((await api(port, token, "/api/metrics?days=0")).status, 400);
        }, ["--workspace", ws]);
        await withServe(unpricedOnly, childEnv(unpricedOnly, base, { ...ENV, CLAUDE_PLUGIN_DATA: path.join(ws, ".plugin-data") }), async ({ port }) => {
          const token = fs.readFileSync(path.join(serveDirOf(ws), "token"), "utf8").trim();
          const m = await api(port, token, "/api/metrics?days=1");
          const row = m.body.workspaces.find((w) => w.allowed);
          assert.equal(row.cost.status, "unknown", "an unpriced-only day is unknown");
          assert.equal(row.cost.knownUsd, null, "and not $0");
        }, ["--workspace", unpricedOnly]);
      });
    } finally {
      fs.rmSync(unpricedOnly, { recursive: true, force: true });
    }
  });
});

test("serve API: metrics count a workspace once however its path is spelled (allow-list realpath vs a job's own spelling)", async () => {
  const real = makeTempDir("reckon-serve-spelling-");
  const linkParent = makeTempDir("reckon-serve-link-");
  const link = path.join(linkParent, "ws-link");
  try {
    try {
      fs.symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // no way to make a second spelling here
    }
    const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(real, ".plugin-data"));
    try {
      const { upsertJob, resolveStateRoot } = await import("../scripts/lib/state.mjs");
      const { apiMetrics } = await import("../scripts/lib/serve-api.mjs");
      const now = new Date();
      recordUsageLedger(real, { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, 0.0095);
      upsertJob(real, { id: "task-spelling-000001", status: "completed", workspaceRoot: link, startedAt: new Date(now.getTime() - 1000).toISOString(), completedAt: now.toISOString() });
      const ctx = { allow: [{ root: real }], stateRoot: resolveStateRoot(), store: { byJobId: () => null, all: () => [], paused: false } };
      const m = apiMetrics(ctx, new URLSearchParams("days=1"), { now });
      assert.equal(m.workspaces.length, 1, `one row for one workspace: ${m.workspaces.map((w) => w.workspaceRoot).join(" | ")}`);
      assert.equal(m.workspaces[0].runs, 1);
      assert.equal(m.total.cost.knownUsd, 0.0095, "the ledger is counted once, not once per spelling");
    } finally {
      restore();
    }
  } finally {
    fs.rmSync(linkParent, { recursive: true, force: true });
    fs.rmSync(real, { recursive: true, force: true });
  }
});
