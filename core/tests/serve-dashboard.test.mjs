// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-dashboard-tray: the dashboard side of `reckon serve` — sign-in by a one-time code (never the token), the
// session cookie and its CSRF value, the static page under a strict CSP, pause / resume, the attention list, an
// answer given from the page, sessions grouped by context and thread, and a stop the tray can ask for.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { withTempWorkspace, withModelServer, runCompanion, childEnv, scaled, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { createSessionStore, safeNext, CODE_TTL_MS, SESSION_IDLE_MS } from "../scripts/lib/serve-session.mjs";

const COMPANION = path.join(RECKON_PLUGIN_ROOT, "scripts", "reckon-companion.mjs");
const UI_DIR = path.join(RECKON_PLUGIN_ROOT, "scripts", "lib", "serve-ui");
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
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const TERMINAL = new Set(["TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED"]);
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

function writeThenFinish() {
  let agentCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    agentCalls += 1;
    if (agentCalls % 2 === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: `feature-${agentCalls}.js`, content: `export const attempt = ${agentCalls};\n` }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Added the feature." }) }]);
  };
}

// Agent requests wait until `open()`; afterwards the server answers like writeThenFinish.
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
  return { child, ready, exited };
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

let rpcId = 0;
async function rpc(port, token, method, params) {
  const r = await fetch(`http://127.0.0.1:${port}/a2a/v1`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "A2A-Version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  return JSON.parse(await r.text());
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
const getTask = async (port, token, id) => (await rpc(port, token, "GetTask", { id })).result;
const untilState = (port, token, id, pred, label) => waitFor(async () => { const t = await getTask(port, token, id); return pred(t.status.state) ? t : null; }, label);

/** `serve open --print`, the one-time link, swapped for a session the way a browser would. */
async function signIn(ws, env, port, next) {
  const opened = await runCompanion(["serve", "open", "--print", ...(next ? ["--next", next] : [])], { cwd: ws, env, timeout: scaled(60_000) });
  assert.equal(opened.status, 0, opened.stderr);
  const link = opened.stdout.trim();
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:${port}/login\\?code=`));
  const r = await fetch(link, { redirect: "manual" });
  const cookie = String(r.headers.get("set-cookie") ?? "");
  const session = cookie.split(";")[0];
  return { link, response: r, cookie, session };
}

async function asBrowser(port, session, route, { method = "GET", csrf, body, origin } = {}) {
  const headers = { cookie: session };
  if (csrf) headers["x-reckon-csrf"] = csrf;
  if (origin) headers.origin = origin;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: r.status, headers: r.headers, text, json };
}

test("serve session store: a code works once and only for 60 s; a session ends after 12 idle hours; /login only redirects into the page", () => {
  let t = 1_000_000;
  const store = createSessionStore({ now: () => t });
  const { code } = store.mintCode();
  assert.ok(store.redeem(code), "the first use signs in");
  assert.equal(store.redeem(code), null, "a code works once");
  const late = store.mintCode().code;
  t += CODE_TTL_MS + 1;
  assert.equal(store.redeem(late), null, "an expired code is refused");
  const fresh = store.redeem(store.mintCode().code);
  assert.equal(store.lookup(fresh.id)?.id, fresh.id);
  t += SESSION_IDLE_MS + 1;
  assert.equal(store.lookup(fresh.id), null, "an idle session ends");
  assert.equal(safeNext("#/jobs/task-abc-123"), "/#/jobs/task-abc-123");
  for (const bad of ["//evil.example", "https://evil.example", "#/x?y=<script>", "/admin", ""]) assert.equal(safeNext(bad), "/", bad);
});

test("serve dashboard: sign-in by a one-time code sets an HttpOnly SameSite=Strict cookie; the page is served under a strict CSP from its own origin; the token never reaches it", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withModelServer(textEvents("unused"), async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const anonymous = await fetch(`http://127.0.0.1:${port}/`);
        assert.equal(anonymous.status, 401, "the page needs a session");
        assert.match(await anonymous.text(), /serve open/);

        const { link, response, cookie, session } = await signIn(ws, env, port, "#/jobs/task-x-1");
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("location"), "/#/jobs/task-x-1");
        assert.match(cookie, /^reckon_session=[A-Za-z0-9_-]{20,};/);
        assert.match(cookie, /;\s*HttpOnly/i, "the session cookie is HttpOnly");
        assert.match(cookie, /;\s*SameSite=Strict/i, "the session cookie is SameSite=Strict");
        assert.match(cookie, /;\s*Path=\//);
        assert.ok(!cookie.includes(token) && !link.includes(token), "the token is not in the link or the cookie");
        const again = await fetch(link, { redirect: "manual" });
        assert.equal(again.status, 403, "a sign-in code works once");
        assert.equal(again.headers.get("set-cookie"), null);

        const page = await asBrowser(port, session, "/");
        assert.equal(page.status, 200);
        assert.equal(page.headers.get("content-security-policy"), CSP, "the page carries the strict CSP");
        assert.ok(!page.text.includes(token), "the page holds no token");
        assert.ok(!/<script(?![^>]*\bsrc=)/i.test(page.text) && !/\sstyle=/i.test(page.text) && !/\son[a-z]+=/i.test(page.text), "no inline script, style or handler");
        const refs = [...page.text.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]).filter((r) => !r.startsWith("#"));
        assert.ok(refs.length >= 3, refs.join(","));
        for (const ref of refs) {
          assert.ok(!/^[a-z]+:|^\/\//i.test(ref), `asset ${ref} is the service's own`);
          const asset = await asBrowser(port, session, `/${ref}`);
          assert.equal(asset.status, 200, ref);
          assert.equal(asset.headers.get("content-security-policy"), CSP, ref);
        }
        const app = fs.readFileSync(path.join(UI_DIR, "app.js"), "utf8");
        assert.ok(!/https?:\/\//.test(app.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")), "app.js loads nothing from another origin");
        assert.ok(!/\.innerHTML\s*=|insertAdjacentHTML|document\.write/.test(app), "app.js never writes HTML from data");
        for (const pet of fs.readdirSync(path.join(UI_DIR, "pets"))) assert.equal((await asBrowser(port, session, `/pets/${pet}`)).status, 200, pet);
        assert.equal((await asBrowser(port, session, "/../serve-server.mjs")).status, 404, "nothing outside the page's folder");

        const who = await asBrowser(port, session, "/api/whoami");
        assert.equal(who.json.auth, "session");
        assert.ok(who.json.csrf && who.json.csrf.length >= 20);
        assert.equal((await asBrowser(port, session, "/api/status")).status, 200, "the API accepts the session");
        assert.equal((await asBrowser(port, session, "/api/login-code", { method: "POST", csrf: who.json.csrf })).status, 403, "a session cannot mint sign-in codes");
        const a2a = await fetch(`http://127.0.0.1:${port}/a2a/v1`, { method: "POST", headers: { cookie: session, "content-type": "application/json", "A2A-Version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ListTasks", params: {} }) });
        assert.equal(a2a.status, 401, "A2A takes the bearer token, not the browser session");
        const out = await asBrowser(port, session, "/api/logout", { method: "POST", csrf: who.json.csrf });
        assert.equal(out.status, 200);
        assert.equal((await asBrowser(port, session, "/api/status")).status, 401, "a signed-out session is gone");
      });
    });
  });
});

test("serve dashboard: a cookie request without the CSRF header cannot cancel a running job; with it, it can", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withGateServer(async (base, { held }) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const task = (await rpc(port, token, "SendMessage", { message: userMessage("Add a feature"), configuration: { returnImmediately: true } })).result.task;
        await waitFor(() => held.length > 0, "the job reached the model");
        const running = await untilState(port, token, task.id, (s) => s === "TASK_STATE_WORKING", "WORKING");
        const jobId = running.metadata.reckon.jobId;
        const { session } = await signIn(ws, env, port);
        const who = await asBrowser(port, session, "/api/whoami");

        const forged = await asBrowser(port, session, `/api/jobs/${jobId}/cancel`, { method: "POST" });
        assert.equal(forged.status, 403, "a cookie request without the CSRF header is refused");
        const wrong = await asBrowser(port, session, `/api/jobs/${jobId}/cancel`, { method: "POST", csrf: `${who.json.csrf}x` });
        assert.equal(wrong.status, 403, "a wrong CSRF value is refused");
        const foreign = await asBrowser(port, session, `/api/jobs/${jobId}/cancel`, { method: "POST", csrf: who.json.csrf, origin: "http://evil.example" });
        assert.equal(foreign.status, 403, "another origin is refused");
        await new Promise((r) => setTimeout(r, 1500));
        assert.equal((await getTask(port, token, task.id)).status.state, "TASK_STATE_WORKING", "the job keeps running");

        const ok = await asBrowser(port, session, `/api/jobs/${jobId}/cancel`, { method: "POST", csrf: who.json.csrf, origin: `http://127.0.0.1:${port}` });
        assert.equal(ok.status, 200, ok.text);
        assert.equal((await untilState(port, token, task.id, (s) => TERMINAL.has(s), "cancelled")).status.state, "TASK_STATE_CANCELED");
      });
    });
  });
});

test("serve dashboard: pause keeps the running job, a new task waits as submitted with a paused status, resume starts it; sessions group by context and thread", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withGateServer(async (base, { held, open }) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const api = (route, init = {}) => fetch(`http://127.0.0.1:${port}${route}`, { ...init, headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
        const a = (await rpc(port, token, "SendMessage", { message: userMessage("first", { contextId: "ctx-pair" }), configuration: { returnImmediately: true } })).result.task;
        await waitFor(() => held.length > 0, "the first job reached the model");
        assert.deepEqual(await api("/api/pause", { method: "POST" }), { paused: true });
        assert.equal((await api("/api/status")).paused, true);
        const started = Date.now();
        const b = (await rpc(port, token, "SendMessage", { message: userMessage("second", { contextId: "ctx-pair" }) })).result.task;
        assert.ok(Date.now() - started < scaled(10_000), "a paused service answers a blocking SendMessage at once");
        assert.equal(b.status.state, "TASK_STATE_SUBMITTED");
        assert.match(b.status.message.parts[0].text, /Paused/);
        open();
        const first = await untilState(port, token, a.id, (s) => TERMINAL.has(s), "the running job finishes while paused");
        assert.ok(TERMINAL.has(first.status.state));
        await new Promise((r) => setTimeout(r, 1500));
        assert.equal((await getTask(port, token, b.id)).status.state, "TASK_STATE_SUBMITTED", "nothing new starts while paused");
        assert.deepEqual(await api("/api/resume", { method: "POST" }), { paused: false });
        const second = await untilState(port, token, b.id, (s) => TERMINAL.has(s), "the second task runs after resume");
        assert.ok(TERMINAL.has(second.status.state));

        const sessions = await api("/api/sessions");
        const pair = sessions.contexts.find((c) => c.contextId === "ctx-pair");
        assert.deepEqual(pair.tasks.map((t) => t.taskId), [a.id, b.id], "both tasks under their context, in order");
        assert.ok(sessions.threads.length >= 1, "the jobs' threads are listed");
        for (const t of sessions.threads) assert.ok(t.jobs.every((j) => j.origin === "a2a"));
      });
    });
  });
});

test("serve dashboard: a pending question is on /api/attention, and an answer sent from the page reaches the run", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    let agentCalls = 0;
    let answerSeen = false;
    const model = (body) => {
      const parsed = JSON.parse(body);
      if (!isAgentRequest(parsed)) return textEvents("ok");
      if ((parsed.messages ?? []).some((m) => m.role === "tool" && String(m.content ?? "").includes("blue, please"))) answerSeen = true;
      agentCalls += 1;
      if (agentCalls === 1) return toolEvents([{ name: "ask_user_question", arguments: JSON.stringify({ question: "Which colour?", options: ["blue", "red"] }) }]);
      if (agentCalls === 2) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "colour.js", content: "export const colour = 'blue';\n" }) }]);
      return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Set the colour." }) }]);
    };
    await withModelServer(model, async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token }) => {
        const task = (await rpc(port, token, "SendMessage", { message: userMessage("Pick a colour; ask me") })).result.task;
        assert.equal(task.status.state, "TASK_STATE_INPUT_REQUIRED", JSON.stringify(task.status));
        const { session } = await signIn(ws, env, port);
        const who = await asBrowser(port, session, "/api/whoami");
        const attention = await asBrowser(port, session, "/api/attention");
        const q = attention.json.questions.find((x) => x.taskId === task.id);
        assert.ok(q, "the question is on the attention list");
        assert.equal(q.question, "Which colour?");
        assert.deepEqual(q.options, ["blue", "red"]);
        const detail = await asBrowser(port, session, `/api/jobs/${q.jobId}`);
        assert.equal(detail.json.pendingQuestion.question, "Which colour?", "the job page shows it");

        const answered = await asBrowser(port, session, `/api/jobs/${q.jobId}/steer`, { method: "POST", csrf: who.json.csrf, body: { text: "blue, please" } });
        assert.equal(answered.status, 200, answered.text);
        const done = await untilState(port, token, task.id, (s) => TERMINAL.has(s), "the answered run finishes");
        assert.ok(TERMINAL.has(done.status.state));
        assert.ok(answerSeen, "the answer reached the run through the steering inbox");
        const later = await asBrowser(port, session, "/api/attention");
        assert.ok(!later.json.questions.some((x) => x.taskId === task.id), "the question left the list");
        assert.ok(later.json.recent.some((r) => r.jobId === q.jobId), "the finished run is in the recent list the tray announces");
      });
    });
  });
});

test("serve dashboard: a session cannot stop the service; the bearer token can, and the stop is clean", { skip: !gitAvailable() || process.platform === "win32" }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withModelServer(textEvents("unused"), async (base) => {
      const env = childEnv(ws, base, ENV);
      await withServe(ws, env, async ({ port, token, proc }) => {
        const { session } = await signIn(ws, env, port);
        const who = await asBrowser(port, session, "/api/whoami");
        assert.equal((await asBrowser(port, session, "/api/shutdown", { method: "POST", csrf: who.json.csrf })).status, 403);
        const r = await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
        assert.equal(r.status, 200);
        const { code } = await proc.exited;
        assert.equal(code, 0, "the service exits cleanly");
        assert.ok(!fs.existsSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "serve.json")), "serve.json is removed");
        assert.ok(!fs.existsSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "serve.lock")), "the lock is released");
      });
    });
  });
});
