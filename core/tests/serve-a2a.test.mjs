// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-a2a: `reckon serve` as an A2A 1.0 server, end to end — the companion's own `serve` process against a local
// model server, real background jobs in a real git workspace. Discovery and auth, version negotiation, a gated
// rescue to COMPLETED, NOT DONE as FAILED, a question answered over A2A, cancel, streams, paging, the allow-list and
// a restart that keeps the queue.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { withTempWorkspace, withModelServer, runCompanion, childEnv, makeTempDir, scaled, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";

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
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
const TERMINAL = new Set(["TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED"]);

function seedRepo(cwd, extra = {}) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  fs.writeFileSync(path.join(cwd, ".gitignore"), ".plugin-data/\n", "utf8");
  for (const [name, content] of Object.entries(extra)) fs.writeFileSync(path.join(cwd, name), content, "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

// The model writes one file, then finishes (odd agent calls write, even ones finish).
function writeThenFinish() {
  let agentCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    agentCalls += 1;
    const write = (file, content) => ({ name: "write_file", arguments: JSON.stringify({ path: file, content }) });
    // A run of an epic is told in the board's guide how to leave a finding.
    const finding = body.includes("reckon-board/findings.json") ? [write("reckon-board/findings.json", JSON.stringify([{ type: "fact", text: "Attempts start at one.", path: `feature-${agentCalls}.js` }]))] : [];
    // The issue of the board test asks for a test, and only its text says so.
    const asked = body.includes("Please add it with a test.") ? [write(`feature-${agentCalls}.test.js`, `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { attempt } from "./feature-${agentCalls}.js";\ntest("attempt", () => assert.equal(attempt, ${agentCalls}));\n`)] : [];
    if (agentCalls % 2 === 1) return toolEvents([write(`feature-${agentCalls}.js`, `export const attempt = ${agentCalls};\n`), ...asked, ...finding]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Added the feature." }) }]);
  };
}

// A model server whose agent requests wait until `open()`; afterwards it answers like writeThenFinish.
async function withGateServer(fn) {
  const held = [];
  let opened = false;
  const reply = writeThenFinish();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const answer = () => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const ev of reply(body)) res.write(`data: ${JSON.stringify(ev)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      };
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { /* not json */ }
      if (!isAgentRequest(parsed) || opened) return answer();
      held.push(answer);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const open = () => {
    opened = true;
    for (const release of held.splice(0)) release();
  };
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, { held, open });
  } finally {
    open();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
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
  return { child, ready, exited, stderr: () => stderr };
}

async function stopServe(proc) {
  if (proc.child.exitCode === null && proc.child.signalCode === null) {
    if (process.platform === "win32") {
      try { terminateProcessTree(proc.child.pid); } catch { proc.child.kill(); }
    } else proc.child.kill("SIGTERM");
  }
  const force = setTimeout(() => { try { proc.child.kill("SIGKILL"); } catch { /* gone */ } }, 10_000);
  await proc.exited;
  clearTimeout(force);
}

async function withServe(ws, env, fn, args = ["--workspace", ws]) {
  const proc = startServeProcess(ws, env, args);
  try {
    const info = await proc.ready;
    const token = fs.readFileSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "token"), "utf8").trim();
    return await fn({ port: info.port, token, proc });
  } finally {
    await stopServe(proc);
  }
}

let rpcId = 0;
async function rpc(port, token, method, params, { version = "1.0" } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (version !== null) headers["A2A-Version"] = version;
  const r = await fetch(`http://127.0.0.1:${port}/a2a/v1`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  const text = await r.text();
  return { status: r.status, headers: r.headers, text, body: r.status === 200 && text ? JSON.parse(text) : null };
}

async function rpcStream(port, token, method, params) {
  // A stream that never closes is a failed assertion here, not a hung test.
  const signal = AbortSignal.timeout(scaled(60_000));
  const r = await fetch(`http://127.0.0.1:${port}/a2a/v1`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "A2A-Version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    signal
  });
  const type = String(r.headers.get("content-type") ?? "");
  let text = "";
  try {
    text = await r.text(); // resolves only when the service closes the stream
  } catch {
    assert.fail("the stream closes after the terminal status");
  }
  if (!type.startsWith("text/event-stream")) return { type, events: [], body: JSON.parse(text) };
  const events = text.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
  return { type, events, raw: text };
}

const userMessage = (text, extra = {}) => ({ messageId: `m-${++rpcId}`, role: "ROLE_USER", parts: [{ text }], ...extra });

async function waitFor(check, label, ms = scaled(120_000)) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const getTask = async (port, token, id, extra = {}) => (await rpc(port, token, "GetTask", { id, ...extra })).body.result;
const untilState = (port, token, id, pred, label, ms) => waitFor(async () => { const t = await getTask(port, token, id); return pred(t.status.state) ? t : null; }, label, ms);
const tasksDirCount = (ws) => { try { return fs.readdirSync(path.join(serveDirOf(ws), "tasks")).filter((f) => f.endsWith(".json")).length; } catch { return 0; } };

function readJobRecord(ws, env, jobId) {
  const r = spawnSync(process.execPath, [COMPANION, "status", jobId, "--json", "--cwd", ws], { cwd: ws, env, encoding: "utf8" });
  return JSON.parse(r.stdout).job;
}

test("serve: the card is public, everything else needs the token, Host and the A2A version are checked, and only loopback listens", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withModelServer(textEvents("unused"), async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const card = await fetch(`http://127.0.0.1:${port}/.well-known/agent-card.json`);
        assert.equal(card.status, 200);
        assert.match(String(card.headers.get("cache-control")), /max-age=\d+/);
        const etag = card.headers.get("etag");
        assert.ok(etag, "an ETag");
        const text = await card.text();
        const body = JSON.parse(text);
        for (const field of ["name", "description", "version", "supportedInterfaces", "capabilities", "defaultInputModes", "defaultOutputModes", "skills"]) assert.ok(body[field] !== undefined, `card.${field}`);
        assert.deepEqual(body.supportedInterfaces, [{ url: `http://127.0.0.1:${port}/a2a/v1`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }]);
        assert.deepEqual(body.capabilities, { streaming: true, pushNotifications: false, extendedAgentCard: false });
        assert.deepEqual(body.skills.map((s) => s.id), ["rescue", "review", "adversarial-review"]);
        for (const s of body.skills) for (const f of ["id", "name", "description", "tags"]) assert.ok(s[f], `skill.${f}`);
        assert.ok(body.securitySchemes.bearer.httpAuthSecurityScheme, "the bearer scheme is declared");
        assert.ok(!text.includes(ws) && !text.includes(ws.replace(/\\/g, "\\\\")), "the card names no workspace path");
        assert.ok(!text.includes(token), "the card holds no token");
        const again = await fetch(`http://127.0.0.1:${port}/.well-known/agent-card.json`, { headers: { "if-none-match": etag } });
        assert.equal(again.status, 304);

        const health = await fetch(`http://127.0.0.1:${port}/healthz`);
        assert.equal(health.status, 200);

        const noToken = await rpc(port, null, "SendMessage", { message: userMessage("do it") });
        assert.equal(noToken.status, 401, "a request without the token is refused");
        assert.equal(noToken.headers.get("www-authenticate"), 'Bearer realm="reckon"');
        assert.equal(noToken.text, "", "no body detail");
        const badToken = await rpc(port, `${token}x`, "GetTask", { id: "a2a-x" });
        assert.equal(badToken.status, 401, "a wrong token is refused");
        const api = await fetch(`http://127.0.0.1:${port}/api/status`);
        assert.equal(api.status, 401);
        assert.equal(tasksDirCount(ws), 0, "no task record was created");

        const noVersion = await rpc(port, token, "GetTask", { id: "a2a-x" }, { version: null });
        assert.equal(noVersion.body.error.code, -32009);
        const old = await rpc(port, token, "GetTask", { id: "a2a-x" }, { version: "0.3" });
        assert.equal(old.body.error.code, -32009);
        const viaQuery = await fetch(`http://127.0.0.1:${port}/a2a/v1?A2A-Version=1.0`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "a2a-none" } }) });
        assert.equal((await viaQuery.json()).error.code, -32001, "the query parameter negotiates too");

        // DNS rebinding: an authenticated request under a foreign Host is refused before anything runs.
        const rebound = await new Promise((resolve, reject) => {
          const req = http.request({ host: "127.0.0.1", port, path: "/a2a/v1", method: "POST", headers: { host: `attacker.example:${port}`, authorization: `Bearer ${token}`, "a2a-version": "1.0", "content-type": "application/json" } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
          req.on("error", reject);
          req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: userMessage("x") } }));
        });
        assert.equal(rebound, 403, "a foreign Host is refused");
        const foreignOrigin = await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { authorization: `Bearer ${token}`, origin: "http://evil.example" } });
        assert.equal(foreignOrigin.status, 403);
        assert.equal(tasksDirCount(ws), 0, "nothing ran");

        // Loopback only: every non-internal IPv4 address of this machine refuses the port.
        const external = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a.address);
        for (const address of external.slice(0, 3)) {
          const outcome = await new Promise((resolve) => {
            const socket = net.connect({ host: address, port });
            socket.setTimeout(3000, () => { socket.destroy(); resolve("timeout"); });
            socket.on("connect", () => { socket.destroy(); resolve("connected"); });
            socket.on("error", (e) => resolve(e.code));
          });
          assert.notEqual(outcome, "connected", `no listener on ${address}`);
        }

        const info = JSON.parse(fs.readFileSync(path.join(serveDirOf(ws), "serve.json"), "utf8"));
        assert.equal(info.v, 1);
        assert.equal(info.port, port);
        assert.ok(Number.isInteger(info.pid) && info.startedAt && info.version);

        const methods = await Promise.all([
          rpc(port, token, "CreateTaskPushNotificationConfig", {}),
          rpc(port, token, "GetExtendedAgentCard", {}),
          rpc(port, token, "NoSuchMethod", {})
        ]);
        assert.deepEqual(methods.map((m) => m.body.error.code), [-32003, -32004, -32601]);
      });
    });
  });
});

test("serve: a gated rescue sent with SendMessage returns COMPLETED with report and verdict artifacts, and existing readers see the job", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws, { "check.cjs": "process.exit(require('fs').readdirSync('.').some((f) => f.startsWith('feature-')) ? 0 : 1);\n" });
    await withModelServer(writeThenFinish(), async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const r = await rpc(port, token, "SendMessage", { message: userMessage("Add a feature file", { metadata: { reckon: { skill: "rescue", until: "node check.cjs" } } }) });
        assert.equal(r.status, 200, r.text);
        assert.ok(r.body.result?.task, r.text);
        const task = r.body.result.task;
        assert.equal(task.status.state, "TASK_STATE_COMPLETED", JSON.stringify(task.status));
        assert.match(task.id, /^a2a-[a-z0-9]+-[a-f0-9]{6}$/);
        assert.match(task.contextId, /^ctx-/);
        const names = (task.artifacts ?? []).map((a) => a.name);
        assert.deepEqual(names, ["report", "verdict"]);
        const verdict = task.artifacts.find((a) => a.name === "verdict").parts[0].data;
        assert.equal(verdict.done, true);
        assert.ok(task.artifacts.find((a) => a.name === "report").parts[0].text.length > 0);
        assert.ok(!r.text.includes('"kind"'), "no part carries a kind member");
        for (const a of task.artifacts) assert.ok(a.artifactId, "artifactId spelling");

        const jobId = task.metadata.reckon.jobId;
        assert.match(jobId, /^task-/);
        const job = readJobRecord(ws, env, jobId);
        assert.equal(job.status, "completed", "`status --json` reads the service's job");
        const events = spawnSync(process.execPath, [COMPANION, "events", jobId, "--cwd", ws], { cwd: ws, env, encoding: "utf8" });
        const lines = events.stdout.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
        assert.equal(lines[0].type, "run.started");
        assert.equal(lines.at(-1).type, "run.finished");

        const short = await getTask(port, token, task.id, { historyLength: 1 });
        assert.equal(short.history.length, 1);
        const none = await getTask(port, token, task.id, { historyLength: 0 });
        assert.equal(none.history, undefined);
        const full = await getTask(port, token, task.id);
        assert.equal(full.history[0].role, "ROLE_USER");
        assert.ok(full.history.some((m) => m.role === "ROLE_AGENT"));

        const after = await rpc(port, token, "SendMessage", { message: userMessage("more", { taskId: task.id }) });
        assert.equal(after.body.error.code, -32004, "a terminal task takes no follow-up");
        const cancel = await rpc(port, token, "CancelTask", { id: task.id });
        assert.equal(cancel.body.error.code, -32002);
        const sub = await rpc(port, token, "SubscribeToTask", { id: task.id });
        assert.equal(sub.body.error.code, -32004);
      });
    });
  });
});

test("serve: the review skill runs a detached `review --events` job and completes with its report", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    fs.writeFileSync(path.join(ws, "README.md"), "fixture\nchanged line\n", "utf8");
    await withModelServer(textEvents("Review: the change is a one-line README edit; no issues."), async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        // Flags inside the focus text must stay text: unguarded, `--cwd` would move the review out of the workspace.
        const r = await rpc(port, token, "SendMessage", { message: userMessage(`check the README edit --cwd ${os.tmpdir()} --scope branch`, { metadata: { reckon: { skill: "review" } } }), configuration: { returnImmediately: true } });
        assert.ok(r.body.result?.task, r.text);
        const task = await untilState(port, token, r.body.result.task.id, (s) => TERMINAL.has(s), "the review completes in its own workspace", scaled(90_000));
        assert.equal(task.status.state, "TASK_STATE_COMPLETED", `the review completes in its own workspace: ${JSON.stringify(task.status)}`);
        assert.match(task.metadata.reckon.jobId, /^review-/);
        const report = task.artifacts.find((a) => a.name === "report");
        assert.ok(report && report.parts[0].text.length > 0, "the review's report");
        assert.equal(readJobRecord(ws, env, task.metadata.reckon.jobId).status, "completed", "`status` reads the review job");
        assert.equal(fs.realpathSync.native(readJobRecord(ws, env, task.metadata.reckon.jobId).workspaceRoot), fs.realpathSync.native(ws), "flags inside the focus text never retarget the review");
      });
    });
  });
});

test("serve: a NOT DONE run is TASK_STATE_FAILED with the verdict line and the named reasons", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws, { "fail.cjs": "process.exit(1);\n" });
    await withModelServer(writeThenFinish(), async (base) => {
      const env = childEnv(ws, base, { ...ENV, RECKON_MAX_GATE_LOOPS: "1" });
      await withServe(ws, env, async ({ port, token }) => {
        const r = await rpc(port, token, "SendMessage", { message: userMessage("Add a feature file", { metadata: { reckon: { until: "node fail.cjs" } } }) });
        const task = r.body.result.task;
        assert.equal(task.status.state, "TASK_STATE_FAILED", JSON.stringify(task.status));
        assert.match(task.status.message.parts[0].text, /NOT DONE/);
        const verdict = task.artifacts.find((a) => a.name === "verdict").parts[0].data;
        assert.equal(verdict.done, false);
        assert.ok(verdict.reasons.length >= 1, "at least one named reason");
        for (const reason of verdict.reasons) assert.ok(reason.code, `reason code: ${JSON.stringify(reason)}`);
      });
    });
  });
});

test("serve: the agent asks, the task is INPUT_REQUIRED, and a SendMessage on the same task delivers the answer to the run", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    let agentCalls = 0;
    let answerSeen = false;
    const model = (body) => {
      const parsed = JSON.parse(body);
      if (!isAgentRequest(parsed)) return textEvents("ok");
      if ((parsed.messages ?? []).some((m) => m.role === "tool" && String(m.content ?? "").includes("use port 8080"))) answerSeen = true;
      agentCalls += 1;
      if (agentCalls === 1) return toolEvents([{ name: "ask_user_question", arguments: JSON.stringify({ question: "Which port?", options: ["8080", "9090"], suggested_answer: "8080" }) }]);
      if (agentCalls === 2) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "port.js", content: "export const port = 8080;\n" }) }]);
      return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Set the port." }) }]);
    };
    await withModelServer(model, async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const first = await rpc(port, token, "SendMessage", { message: userMessage("Set the port; ask me which") });
        const task = first.body.result.task;
        assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED", JSON.stringify(task.status));
        assert.match(task.status.message.parts[0].text, /Which port\?/);
        const data = task.status.message.parts.find((p) => p.data)?.data;
        assert.deepEqual(data.options, ["8080", "9090"]);
        assert.equal(data.suggested, "8080");

        const wrongContext = await rpc(port, token, "SendMessage", { message: userMessage("x", { taskId: task.id, contextId: "ctx-other" }) });
        assert.equal(wrongContext.body.error.code, -32602);

        const second = await rpc(port, token, "SendMessage", { message: userMessage("use port 8080", { taskId: task.id, contextId: task.contextId }) });
        const done = second.body.result.task;
        assert.ok(TERMINAL.has(done.status.state), `the answered run finished: ${JSON.stringify(done.status)}`);
        assert.equal(done.id, task.id);
        assert.ok(answerSeen, "the answer reached the run as the tool's result");
        assert.ok(done.history.filter((m) => m.role === "ROLE_USER").length === 2, "both client messages are in the history");
      });
    });
  });
});

test("serve: a running task reads WORKING on the wire, `status` lists its job, and CancelTask cancels it through the verified cancel", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withGateServer(async (base, { held }) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const sent = await rpc(port, token, "SendMessage", { message: userMessage("Add a feature file"), configuration: { returnImmediately: true } });
        const id = sent.body.result.task.id;
        await waitFor(() => held.length > 0, "the worker reached the model");
        const running = await untilState(port, token, id, (s) => s === "TASK_STATE_WORKING", "WORKING");
        const raw = (await rpc(port, token, "GetTask", { id })).text;
        assert.ok(!raw.includes('"kind"'), "no kind member on the wire");
        assert.ok(raw.includes('"contextId"'));
        const jobId = running.metadata.reckon.jobId;
        const status = spawnSync(process.execPath, [COMPANION, "status", "--json", "--cwd", ws], { cwd: ws, env, encoding: "utf8" });
        assert.ok(JSON.parse(status.stdout).running.some((j) => j.id === jobId), "`status --json` lists the service's running job");

        const cancelled = await rpc(port, token, "CancelTask", { id });
        assert.equal(cancelled.body.result.status.state, "TASK_STATE_CANCELED", cancelled.text);
        const job = readJobRecord(ws, env, jobId);
        assert.equal(job.status, "cancelled");
        assert.equal(job.pid ?? null, null, "the worker is gone");
      });
    });
  });
});

test("serve: SendStreamingMessage streams task, WORKING, the artifacts and COMPLETED in order, then closes", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws, { "check.cjs": "process.exit(require('fs').readdirSync('.').some((f) => f.startsWith('feature-')) ? 0 : 1);\n" });
    await withModelServer(writeThenFinish(), async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const { type, events } = await rpcStream(port, token, "SendStreamingMessage", { message: userMessage("Add a feature file", { metadata: { reckon: { until: "node check.cjs" } } }) });
        assert.match(type, /^text\/event-stream/);
        const results = events.map((e) => e.result);
        const kinds = results.map((r) => Object.keys(r)[0]);
        assert.equal(kinds[0], "task", kinds.join(","));
        for (const r of results) assert.equal(Object.keys(r).length, 1, "a StreamResponse holds exactly one member");
        const firstArtifact = kinds.indexOf("artifactUpdate");
        const working = results.findIndex((r) => r.statusUpdate?.status.state === "TASK_STATE_WORKING");
        assert.ok(working > 0 && working < firstArtifact, `WORKING before the artifacts: ${kinds.join(",")}`);
        assert.deepEqual(results.filter((r) => r.artifactUpdate).map((r) => r.artifactUpdate.artifact.name), ["report", "verdict"]);
        assert.equal(results.at(-1).statusUpdate?.status.state, "TASK_STATE_COMPLETED");
        assert.ok(firstArtifact < results.length - 1, "artifacts before the final status");
        assert.ok(!JSON.stringify(results).includes('"kind"'));
      });
    });
  });
});

test("serve: ListTasks pages, tasks of one workspace run one after another, and bad requests fail with the A2A codes", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const outside = makeTempDir("reckon-serve-outside-");
    try {
      await withModelServer(writeThenFinish(), async (base) => {
        const env = childEnv(ws, base, ENV);
        await withServe(ws, env, async ({ port, token }) => {
          const ids = [];
          for (let i = 0; i < 3; i += 1) {
            const r = await rpc(port, token, "SendMessage", { message: userMessage(`Add feature ${i}`, { contextId: "ctx-shared" }), configuration: { returnImmediately: true } });
            ids.push(r.body.result.task.id);
          }
          const page1 = (await rpc(port, token, "ListTasks", { pageSize: 2, contextId: "ctx-shared" })).body.result;
          assert.equal(page1.tasks.length, 2);
          assert.equal(page1.totalSize, 3);
          assert.equal(page1.pageSize, 2);
          assert.ok(page1.nextPageToken, "a next page");
          assert.equal(page1.tasks[0].artifacts, undefined, "includeArtifacts defaults to false");
          const page2 = (await rpc(port, token, "ListTasks", { pageSize: 2, contextId: "ctx-shared", pageToken: page1.nextPageToken })).body.result;
          assert.equal(page2.tasks.length, 1);
          assert.equal(page2.nextPageToken, "");
          assert.deepEqual([...page1.tasks, ...page2.tasks].map((t) => t.id).sort(), [...ids].sort());
          assert.equal((await rpc(port, token, "ListTasks", { pageSize: 0 })).body.error.code, -32602);
          assert.equal((await rpc(port, token, "ListTasks", { pageToken: "not-ours" })).body.error.code, -32602);

          const finished = [];
          for (const id of ids) finished.push(await untilState(port, token, id, (s) => TERMINAL.has(s), `task ${id} terminal`));
          const jobs = finished.map((t) => readJobRecord(ws, env, t.metadata.reckon.jobId));
          for (let i = 1; i < jobs.length; i += 1) {
            assert.ok(Date.parse(jobs[i].startedAt) >= Date.parse(jobs[i - 1].completedAt), `job ${i} started after job ${i - 1} ended`);
          }
          const sorted = (await rpc(port, token, "ListTasks", {})).body.result.tasks.map((t) => t.status.timestamp);
          assert.deepEqual(sorted, [...sorted].sort().reverse(), "newest status first");
          const done = (await rpc(port, token, "ListTasks", { status: "TASK_STATE_COMPLETED", includeArtifacts: true })).body.result;
          assert.ok(done.tasks.every((t) => t.status.state === "TASK_STATE_COMPLETED" && t.artifacts));

          const before = tasksDirCount(ws);
          const refused = await rpc(port, token, "SendMessage", { message: userMessage("x", { metadata: { reckon: { cwd: outside } } }) });
          assert.equal(refused.body.error?.code, -32602, "a path outside the allow-list is refused");
          assert.match(refused.body.error.message, /RECKON_SERVE_WORKSPACES/);
          assert.match(refused.body.error.message, new RegExp(path.basename(outside)));
          const unknown = await rpc(port, token, "SendMessage", { message: userMessage("x", { metadata: { reckon: { speed: "fast" } } }) });
          assert.equal(unknown.body.error.code, -32602);
          assert.match(unknown.body.error.message, /speed/);
          const misplaced = await rpc(port, token, "SendMessage", { message: userMessage("x", { metadata: { reckon: { skill: "review", until: "true" } } }) });
          assert.equal(misplaced.body.error.code, -32602);
          const missing = await rpc(port, token, "SendMessage", { message: userMessage("x", { taskId: "a2a-nope-000000" }) });
          assert.equal(missing.body.error.code, -32001);
          const raw = await rpc(port, token, "SendMessage", { message: { messageId: "m-raw", role: "ROLE_USER", parts: [{ raw: "aGk=" }] } });
          assert.equal(raw.body.error.code, -32005);
          const legacy = await rpc(port, token, "SendMessage", { message: { messageId: "m-k", role: "ROLE_USER", parts: [{ kind: "text", text: "x" }] } });
          assert.equal(legacy.body.error.code, -32602, "a 0.3 `kind` member is refused by name");
          assert.equal(tasksDirCount(ws), before, "no refused request created a task");
        });
      });
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("serve: a second instance refuses with the running port, and a restart keeps the running and the submitted task", { skip: !gitAvailable() || process.platform === "win32" }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withGateServer(async (base, { held, open }) => {
      const env = childEnv(ws, base, ENV);
      let ids;
      await withServe(ws, env, async ({ port, token }) => {
        const second = await runCompanion(["serve", "--port", "0", "--workspace", ws], { cwd: ws, env, timeout: scaled(60_000) });
        assert.notEqual(second.status, 0);
        assert.match(second.stderr, /serve-already-running/);
        assert.match(second.stderr, new RegExp(`port ${port}`));
        const a = (await rpc(port, token, "SendMessage", { message: userMessage("first"), configuration: { returnImmediately: true } })).body.result.task;
        await waitFor(() => held.length > 0, "the first job reached the model");
        await untilState(port, token, a.id, (s) => s === "TASK_STATE_WORKING", "first WORKING");
        const b = (await rpc(port, token, "SendMessage", { message: userMessage("second"), configuration: { returnImmediately: true } })).body.result.task;
        assert.equal((await getTask(port, token, b.id)).status.state, "TASK_STATE_SUBMITTED");
        ids = [a.id, b.id];
      });
      assert.ok(!fs.existsSync(path.join(serveDirOf(ws), "serve.json")), "a clean stop removes serve.json");
      await withServe(ws, env, async ({ port, token }) => {
        assert.equal((await getTask(port, token, ids[0])).status.state, "TASK_STATE_WORKING", "the running job kept going");
        assert.equal((await getTask(port, token, ids[1])).status.state, "TASK_STATE_SUBMITTED", "the submitted task kept its place");
        open();
        const first = await untilState(port, token, ids[0], (s) => TERMINAL.has(s), "first terminal");
        const second = await untilState(port, token, ids[1], (s) => TERMINAL.has(s), "second terminal");
        const jobA = readJobRecord(ws, env, first.metadata.reckon.jobId);
        const jobB = readJobRecord(ws, env, second.metadata.reckon.jobId);
        assert.ok(Date.parse(jobB.startedAt) >= Date.parse(jobA.completedAt), "the submitted task started after the running one");
      });
    });
  });
});

// A `gh` that keeps its GitHub in one JSON file: enough for two issues, and it records the environment it was given.
const FAKE_GH = `#!/usr/bin/env node
const fs = require("node:fs"), file = process.env.FAKE_GH_STATE;
const db = JSON.parse(fs.readFileSync(file, "utf8")), a = process.argv.slice(2), method = a[2], route = a[3].split("?")[0];
const body = a.includes("--input") ? JSON.parse(fs.readFileSync(0, "utf8")) : null;
let out = [], m;
if (route === "graphql" && body.query.includes("viewer")) out = { data: { viewer: { login: "owner" } } };
else if (route === "graphql") out = { data: { repository: { issue: { number: body.variables.number, title: "Add the feature", body: "Please add it with a test.", state: "OPEN", url: "u", lastEditedAt: null, parent: { number: 10, title: "Epic", repository: { nameWithOwner: "acme/app" } }, timelineItems: { nodes: [] } } } } };
else if ((m = /issues\\/(\\d+)\\/comments$/.exec(route))) { const rows = db.comments[m[1]] ??= []; if (method === "POST") { rows.push({ id: rows.length + 1, body: body.body, user: { type: "User", login: "owner" } }); out = rows.at(-1); } else out = rows; }
else if (/pulls$/.test(route)) { if (method === "POST") { db.pulls.push({ number: 9, html_url: "https://github.com/acme/app/pull/9", state: "open", ...body }); out = db.pulls[0]; } else out = db.pulls; }
else if (/pulls\\/9$/.test(route)) out = { state: "closed", merged: true, head: { sha: "x" } };
fs.writeFileSync(file, JSON.stringify(db));
process.stdout.write(JSON.stringify(out));
`;

test("board: the service finishes an issue as a pull request through a real run, and a killed worker is reported and not repeated", { skip: !gitAvailable() || process.platform === "win32" }, async () => {
  const side = makeTempDir("reckon-board-e2e-");
  try {
    await withTempWorkspace(async (ws) => {
      seedRepo(ws);
      const bare = path.join(side, "remote.git"), bin = path.join(side, "bin"), state = path.join(side, "gh.json");
      git(side, "init", "--bare", "--initial-branch=main", bare);
      git(ws, "remote", "add", "origin", "https://github.com/acme/app.git");
      git(ws, "config", `url.${bare}.insteadOf`, "https://github.com/acme/app.git");
      assert.equal(git(ws, "push", "origin", "main").status, 0);
      const base0 = git(ws, "rev-parse", "HEAD").stdout.trim();
      // The operator's copy moves on without a push: the run must start from the remote's commit.
      git(ws, "commit", "--allow-empty", "-m", "local only");
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, "gh"), FAKE_GH, { mode: 0o755 });
      fs.writeFileSync(state, JSON.stringify({ comments: {}, pulls: [] }));
      const db = () => JSON.parse(fs.readFileSync(state, "utf8"));
      await withGateServer(async (base, { held, open }) => {
        const env = { ...childEnv(ws, base, ENV), RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "1", FAKE_GH_STATE: state, GH_TOKEN: "operator-only-value" };
        env.PATH = `${bin}${path.delimiter}${env.PATH}`;
        const board = async (...args) => {
          const r = await runCompanion(["board", ...args, "--cwd", ws, "--json"], { cwd: ws, env, timeout: scaled(60_000) });
          assert.equal(r.status, 0, r.stderr);
          return JSON.parse(r.stdout);
        };
        // Another end than the expected one fails at once and says what the service wrote on the issue.
        const item = async (n, wanted) => {
          const found = await waitFor(async () => (await board("status")).items.find((i) => i.issue === n && ["blocked", "done", "closed"].includes(i.state)), `issue ${n} to end`, scaled(45_000))
            .catch(async (e) => assert.fail(`${e.message}: ${JSON.stringify((await board("status")).items)}`));
          assert.equal(found.state, wanted, db().comments[n].at(-1).body);
          return found;
        };
        // The check also proves what the run could see: no token, and gh without a login folder of its own.
        await board("configure", "--repo", "acme/app", "--max-usd", "5", "--daily-usd", "50", "--check", 'tests=test -z "$GH_TOKEN" && test "$(git config credential.helper)" = "" && ls feature-*.js');
        await withServe(ws, env, async ({ port, token }) => {
          await board("take", "1");
          // A run that ends before the model is asked fails here at once, with what the service told the issue.
          await waitFor(() => held.length > 0 || db().comments[1]?.length > 1, "the run reached the model", scaled(30_000));
          assert.ok(held.length > 0, db().comments[1].at(-1).body);
          const body = (await board("status")).items[0];
          assert.equal(body.state, "running");
          const task = await getTask(port, token, body.taskId);
          const action = JSON.parse(fs.readFileSync(waitForFile(ws, env, task.metadata.reckon.jobId), "utf8"));
          process.kill(action.owner.pid, "SIGKILL");
          await item(1, "blocked");
          assert.match((await getTask(port, token, body.taskId)).status.message.parts[0].text, /^Interrupted: /);
          assert.match(db().comments[1].at(-1).body, /was interrupted\. It was not repeated/);
          assert.equal(git(bare, "branch", "--list", "reckon/*").stdout.trim(), "", "the claim is given back");
          const report = await runCompanion(["recover", "--dispatch", "--json", "--cwd", ws], { cwd: ws, env, timeout: scaled(60_000) });
          assert.deepEqual(JSON.parse(report.stdout).actions.map((a) => a.status), ["recovery-required"]);

          open();
          await board("take", "2");
          const done = await item(2, "done");
          assert.equal(done.prUrl, "https://github.com/acme/app/pull/9");
          assert.equal(git(bare, "rev-parse", "reckon/issue-2^").stdout.trim(), base0, "one commit on the remote's base");
          assert.match(git(bare, "diff", "--name-only", "main", "reckon/issue-2").stdout, /^feature-\d+\.js\nfeature-\d+\.test\.js\n$/);
          assert.match(db().pulls[0].body, /^Fixes #2\n[\s\S]*summary:\n\n```text\nAdded the feature\./, "the pull request holds the run's own answer");
          const shared = db().comments[10].map((c) => c.body);
          assert.equal(shared.length, 2, shared.join("\n"));
          assert.match(shared[0], /\*\*risk\*\* · #1 [\s\S]*did not finish/);
          assert.match(shared[1], /\*\*fact\*\* · #2 · [a-f0-9]{40} · `feature-\d+\.js`\n\n```text\nAttempts start at one\./);
          const view = await (await fetch(`http://127.0.0.1:${port}/api/board`, { headers: { authorization: `Bearer ${token}` } })).json();
          assert.deepEqual([view.boards.length, view.boards[0].error, view.boards[0].items.length], [1, null, 2]);
        });
      });
    });
  } finally {
    fs.rmSync(side, { recursive: true, force: true });
  }
});

function waitForFile(ws, env, jobId) {
  const root = path.join(env.CLAUDE_PLUGIN_DATA, "state");
  const dir = fs.readdirSync(root).map((d) => path.join(root, d, "actions", `${jobId}.json`)).find((f) => fs.existsSync(f));
  assert.ok(dir, "the action record of the run");
  return dir;
}
