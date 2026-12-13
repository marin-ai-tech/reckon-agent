// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-bind: `serve --bind <ip>` opens A2A and the Agent Card — nothing else — on one more private address, to its
// own Host, to no browser, with the bearer token only; the card names the address it was fetched on. Unspecified,
// public, link-local and named addresses refuse the start before anything listens. Loopback is unchanged.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { withTempWorkspace, withModelServer, childEnv, scaled, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { classifyBindAddress, resolveBindList, hostPort } from "../scripts/lib/serve-bind.mjs";
import { autostartPlan } from "../scripts/lib/serve-autostart.mjs";
import { buildAgentCard } from "../scripts/lib/serve-a2a.mjs";

const COMPANION = path.join(RECKON_PLUGIN_ROOT, "scripts", "reckon-companion.mjs");
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const ENV = { RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_MAX_GATE_LOOPS: "3" };
const SECRET = "sk-serve-bind-0123456789abcdef";

test("classifyBindAddress: private literals only; unspecified, public, link-local, multicast and names refused", () => {
  for (const ok of ["127.0.0.2", "10.1.2.3", "172.16.0.1", "172.17.0.1", "172.31.255.254", "192.168.1.10", "::1", "fd00::1", "fc00::5", "[fd12::1]", "::ffff:10.0.0.1"]) {
    assert.equal(classifyBindAddress(ok).ok, true, `${ok} is accepted`);
  }
  for (const [bad, why] of [["0.0.0.0", /every interface/], ["::", /every interface/], ["8.8.8.8", /public/], ["172.32.0.1", /public/], ["172.15.0.1", /public/], ["169.254.1.1", /link-local/], ["fe80::1", /link-local/], ["fe80::1%eth0", /zoned/], ["224.0.0.1", /multicast/], ["ff02::1", /multicast/], ["2001:db8::1", /public/], ["::ffff:8.8.8.8", /public/], ["example.com", /IP literal/], ["localhost", /IP literal/], ["", /empty/]]) {
    const c = classifyBindAddress(bad);
    assert.equal(c.ok, false, `${bad || "(empty)"} is refused`);
    assert.match(c.reason, why, `${bad}: ${c.reason}`);
  }
  assert.deepEqual(resolveBindList(["172.17.0.1", "127.0.0.1", "172.17.0.1"], {}), ["172.17.0.1"], "loopback itself and duplicates drop");
  assert.deepEqual(resolveBindList([], { RECKON_SERVE_BIND: "10.0.0.5, 192.168.0.2" }), ["10.0.0.5", "192.168.0.2"], "the environment list");
  assert.deepEqual(resolveBindList(["10.0.0.9"], { RECKON_SERVE_BIND: "8.8.8.8" }), ["10.0.0.9"], "--bind overrides the environment");
  assert.throws(() => resolveBindList(["0.0.0.0"], {}), (e) => e.code === "serve-bind-refused" && /0\.0\.0\.0/.test(e.message));
  assert.equal(hostPort("fd00::1", 7710), "[fd00::1]:7710");
  assert.equal(buildAgentCard({ baseUrl: "http://172.17.0.1:7710", version: "1" }).supportedInterfaces[0].url, "http://172.17.0.1:7710/a2a/v1");
  assert.equal(buildAgentCard({ port: 7710, version: "1" }).supportedInterfaces[0].url, "http://127.0.0.1:7710/a2a/v1", "the loopback card is unchanged");
});

test("serve --bind refuses 0.0.0.0, ::, a public, a link-local and a named address before anything listens", async () => {
  await withTempWorkspace(async (ws) => {
    const env = { ...process.env, CLAUDE_PLUGIN_DATA: path.join(ws, ".plugin-data"), RECKON_SERVE_BIND: "" };
    for (const addr of ["0.0.0.0", "::", "8.8.8.8", "169.254.1.1", "example.com"]) {
      const r = spawnSync(process.execPath, [COMPANION, "serve", "--port", "0", "--workspace", ws, "--bind", addr], { cwd: ws, env, encoding: "utf8", timeout: scaled(30_000) });
      assert.notEqual(r.status, 0, `${addr}: the start is refused`);
      assert.match(r.stderr, /serve-bind-refused/, `${addr}: ${r.stderr}`);
      assert.ok(r.stderr.includes(addr), `${addr} is named`);
      assert.ok(!r.stdout.includes("serve.listening"), `${addr}: nothing listened`);
      assert.equal(fs.existsSync(path.join(ws, ".plugin-data", "state", "serve", "serve.json")), false, `${addr}: no serve.json`);
    }
    const viaEnv = spawnSync(process.execPath, [COMPANION, "serve", "--port", "0", "--workspace", ws], { cwd: ws, env: { ...env, RECKON_SERVE_BIND: "8.8.8.8" }, encoding: "utf8", timeout: scaled(30_000) });
    assert.notEqual(viaEnv.status, 0);
    assert.match(viaEnv.stderr, /serve-bind-refused: 8\.8\.8\.8/, "RECKON_SERVE_BIND is checked the same way");
  });
});

test("serve autostart carries --bind on every system, refuses a bad address and never writes the key", () => {
  const prior = process.env.RECKON_API_KEY;
  process.env.RECKON_API_KEY = SECRET;
  try {
    const common = { node: "/usr/bin/node", workspaces: ["/srv/repo"], stateRoot: "/tmp/state", home: "/home/u", uid: 1000, tray: null, bind: ["172.17.0.1"] };
    const linux = autostartPlan({ ...common, platform: "linux" });
    const unit = linux.files[0].text;
    assert.match(unit.split("\n").find((l) => l.startsWith("ExecStart=")), /serve "?--bind"? "?172\.17\.0\.1"?/, "the unit passes --bind");
    assert.ok(unit.includes("EnvironmentFile=-%h/.config/reckon/serve.env"), "the key still comes from serve.env");
    const win = autostartPlan({ ...common, platform: "win32", stateRoot: "C:\\state" });
    assert.match(win.files[0].text, /serve '--bind' '172\.17\.0\.1'/, "the Windows launcher passes --bind");
    const mac = autostartPlan({ ...common, platform: "darwin" });
    assert.match(mac.files[0].text, /<string>serve<\/string>\s*<string>--bind<\/string>\s*<string>172\.17\.0\.1<\/string>/, "the launch agent passes --bind");
    for (const plan of [linux, win, mac]) for (const f of plan.files) assert.ok(!f.text.includes(SECRET), "no key in any artifact");
    assert.throws(() => autostartPlan({ ...common, platform: "linux", bind: ["0.0.0.0"] }), (e) => e.code === "serve-bind-refused");
    assert.ok(!autostartPlan({ ...common, platform: "linux", bind: [] }).files[0].text.includes("--bind"), "no --bind without an address");
  } finally {
    if (prior === undefined) delete process.env.RECKON_API_KEY;
    else process.env.RECKON_API_KEY = prior;
  }
});

/** A raw HTTP request: fetch cannot set Host. */
function raw(ip, port, method, route, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: ip, port, method, path: route, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on("error", reject);
    if (body) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

async function canBind(ip) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(0, ip, () => s.close(() => resolve(true)));
  });
}

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  fs.writeFileSync(path.join(cwd, ".gitignore"), ".plugin-data/\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
function finishModel() {
  return (body) => {
    const parsed = JSON.parse(body);
    if (!(Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish"))) return textEvents("ok");
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Looked around." }) }]);
  };
}

async function withServe(ws, env, args, fn) {
  const child = spawn(process.execPath, [COMPANION, "serve", "--port", "0", "--workspace", ws, ...args], { cwd: ws, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => {
      stdout += d;
      const line = stdout.split("\n").find((l) => l.includes("serve.listening"));
      if (line) resolve(JSON.parse(line));
    });
    exited.then((code) => reject(new Error(`serve exited ${code} before listening: ${stderr}`)));
  });
  ready.catch(() => {});
  try {
    const info = await ready;
    const token = fs.readFileSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "token"), "utf8").trim();
    return await fn({ info, port: info.port, token, stderr: () => stderr });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === "win32") {
        try { terminateProcessTree(child.pid); } catch { child.kill(); }
      } else child.kill("SIGTERM");
    }
    const force = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 10_000);
    await exited;
    clearTimeout(force);
  }
}

/** Every check the extra listener owes, on `ip`. */
async function checkBindListener({ ip, port, token, ws }) {
  const own = hostPort(ip, port);
  const auth = { authorization: `Bearer ${token}` };
  const card = await raw(ip, port, "GET", "/.well-known/agent-card.json", { host: own });
  assert.equal(card.status, 200, card.text);
  assert.equal(card.json.supportedInterfaces[0].url, `http://${own}/a2a/v1`, "the card names the address it was fetched on");
  assert.equal((await raw(ip, port, "GET", "/healthz", { host: own })).status, 200);

  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `attacker.example:${port}`]) {
    const r = await raw(ip, port, "GET", "/.well-known/agent-card.json", { host });
    assert.equal(r.status, 403, `Host ${host} on the extra listener is refused`);
    assert.equal(r.json.error, "forbidden-host");
  }
  const withOrigin = await raw(ip, port, "POST", "/a2a/v1", { host: own, origin: `http://${own}`, ...auth, "a2a-version": "1.0" }, { jsonrpc: "2.0", id: 1, method: "ListTasks", params: {} });
  assert.equal(withOrigin.status, 403, "a browser Origin is refused on the extra listener");
  for (const route of ["/", "/index.html", "/login?code=abc", "/api/status", "/api/jobs", "/api/whoami"]) {
    const r = await raw(ip, port, "GET", route, { host: own, ...auth });
    assert.equal(r.status, 403, `${route} is loopback-only`);
    assert.equal(r.json.error, "loopback-only");
  }
  assert.equal((await raw(ip, port, "POST", "/api/shutdown", { host: own, ...auth })).status, 403, "shutdown is loopback-only");
  const noToken = await raw(ip, port, "POST", "/a2a/v1", { host: own, "a2a-version": "1.0" }, { jsonrpc: "2.0", id: 1, method: "ListTasks", params: {} });
  assert.equal(noToken.status, 401, "A2A without the token is refused");
  const cookieOnly = await raw(ip, port, "POST", "/a2a/v1", { host: own, cookie: "reckon_session=whatever", "a2a-version": "1.0" }, { jsonrpc: "2.0", id: 1, method: "ListTasks", params: {} });
  assert.equal(cookieOnly.status, 401, "a cookie is never a credential there");

  const sent = await raw(ip, port, "POST", "/a2a/v1", { host: own, ...auth, "a2a-version": "1.0" }, { jsonrpc: "2.0", id: 2, method: "SendMessage", params: { message: { messageId: `m-${ip}`, role: "ROLE_USER", parts: [{ text: "Say what is in the README" }], metadata: { reckon: { readOnly: true, cwd: ws } } } } });
  assert.equal(sent.status, 200, sent.text);
  assert.ok(["TASK_STATE_COMPLETED", "TASK_STATE_FAILED"].includes(sent.json?.result?.task?.status?.state), `SendMessage over the extra address runs a task: ${sent.text.slice(0, 300)}`);
}

test("serve --bind 127.0.0.2: the card and A2A on the extra address, nothing else; loopback unchanged", { skip: !gitAvailable() }, async (t) => {
  if (!(await canBind("127.0.0.2"))) return t.skip("127.0.0.2 cannot be bound on this host");
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withModelServer(finishModel(), async (base) => {
      const env = childEnv(ws, base, { ...ENV, RECKON_API_KEY: SECRET, RECKON_SERVE_BIND: "" });
      await withServe(ws, env, ["--bind", "127.0.0.2"], async ({ info, port, token }) => {
        assert.deepEqual(info.bind, ["127.0.0.2"], "the listening line names the extra address");
        const recorded = JSON.parse(fs.readFileSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "serve.json"), "utf8"));
        assert.deepEqual(recorded.bind, ["127.0.0.2"], "serve.json records it");
        await checkBindListener({ ip: "127.0.0.2", port, token, ws });

        // Loopback is what it was: its own card URL, the API, the dashboard sign-in page.
        const loop = await raw("127.0.0.1", port, "GET", "/.well-known/agent-card.json", { host: `127.0.0.1:${port}` });
        assert.equal(loop.json.supportedInterfaces[0].url, `http://127.0.0.1:${port}/a2a/v1`);
        assert.equal((await raw("127.0.0.1", port, "GET", "/api/status", { host: `127.0.0.1:${port}`, authorization: `Bearer ${token}` })).status, 200);
        assert.equal((await raw("127.0.0.1", port, "GET", "/", { host: `127.0.0.1:${port}` })).status, 401, "the dashboard still answers on loopback (sign-in help)");
        assert.equal((await raw("127.0.0.1", port, "GET", "/api/status", { host: `127.0.0.2:${port}`, authorization: `Bearer ${token}` })).status, 403, "the extra Host is not a loopback Host");
      });
      // Without --bind nothing but loopback listens.
      await withServe(ws, env, [], async ({ info, port }) => {
        assert.deepEqual(info.bind, []);
        await assert.rejects(raw("127.0.0.2", port, "GET", "/healthz", { host: `127.0.0.2:${port}` }), "no listener on 127.0.0.2 by default");
      });
    });
  });
});

test("serve --bind on this host's private interface address, when it has one; an absent address refuses and leaves nothing", { skip: !gitAvailable() }, async () => {
  const mine = Object.values(os.networkInterfaces()).flat().filter((a) => a && !a.internal && a.family === "IPv4").map((a) => a.address);
  const usable = [];
  for (const ip of mine.filter((ip) => classifyBindAddress(ip).ok && ip !== "127.0.0.1")) if (await canBind(ip)) usable.push(ip);
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withModelServer(finishModel(), async (base) => {
      const env = childEnv(ws, base, { ...ENV, RECKON_API_KEY: SECRET, RECKON_SERVE_BIND: "" });
      if (usable.length) {
        await withServe(ws, env, ["--bind", usable[0]], async ({ port, token }) => {
          await checkBindListener({ ip: usable[0], port, token, ws });
        });
      }
      const absent = ["10.254.253.252", "192.168.253.252", "172.30.253.252"].find((ip) => !mine.includes(ip));
      const r = spawnSync(process.execPath, [COMPANION, "serve", "--port", "0", "--workspace", ws, "--bind", absent], { cwd: ws, env, encoding: "utf8", timeout: scaled(30_000) });
      assert.notEqual(r.status, 0, "an address this host does not have refuses");
      assert.match(r.stderr, /serve-bind-unavailable/, r.stderr);
      assert.equal(fs.existsSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "serve.json")), false, "no serve.json is left");
      // The lock was released: a plain start works right after.
      await withServe(ws, env, [], async ({ info }) => assert.deepEqual(info.bind, []));
    });
  });
});
