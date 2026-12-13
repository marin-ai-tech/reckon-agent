// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-onboarding: the self-check (serve doctor, /api/doctor), workspaces added and removed while the service runs,
// a trial run, and agent clients whose own tokens open A2A only, are named on their tasks and can be revoked.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";

import { withTempWorkspace, withModelServer, runCompanion, childEnv, makeTempDir, scaled, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { createClientStore, CLIENT_TOKEN_PREFIX } from "../scripts/lib/serve-clients.mjs";
import { runDoctor, renderDoctor } from "../scripts/lib/serve-doctor.mjs";
import { checkAddableWorkspace, mergeAllowList, canonicalWorkspace } from "../scripts/lib/serve-workspaces.mjs";

const COMPANION = path.join(RECKON_PLUGIN_ROOT, "scripts", "reckon-companion.mjs");
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const ENV = { RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_MAX_GATE_LOOPS: "3" };
const SECRET = "sk-serve-onboarding-0123456789abcdef";

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  fs.writeFileSync(path.join(cwd, ".gitignore"), ".plugin-data/\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

test("agent clients: a token shown once and stored as a hash, matched while active, refused once revoked", () => {
  const dir = makeTempDir("reckon-clients-");
  try {
    const store = createClientStore(dir);
    const made = store.add("build agent");
    assert.ok(made.token.startsWith(CLIENT_TOKEN_PREFIX));
    const onDisk = fs.readFileSync(store.file, "utf8");
    assert.ok(!onDisk.includes(made.token), "the token is not stored");
    assert.ok(!JSON.stringify(store.list()).includes(made.token), "nor listed");
    assert.deepEqual(store.match(made.token), { id: made.client.id, name: "build agent" }, "an active token matches its client");
    assert.equal(store.match(`${made.token}x`), null);
    assert.equal(store.match("not-a-client-token"), null);
    assert.throws(() => store.add("Build Agent"), (e) => e.status === 409, "one active client per name");
    assert.throws(() => store.add(""), (e) => e.status === 400);
    assert.throws(() => store.add("../etc"), (e) => e.status === 400);
    store.revoke(made.client.id);
    assert.equal(store.match(made.token), null, "a revoked token is refused at once");
    assert.equal(store.list()[0].active, false);
    assert.ok(store.add("build agent").token, "the name is free again after the revoke");
    if (process.platform !== "win32") assert.equal(fs.statSync(store.file).mode & 0o077, 0, "clients.json is private");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("serve doctor: each check says why and how to fix; no key means fail with the command; the key never appears", async () => {
  const repo = makeTempDir("reckon-doctor-repo-");
  const plain = makeTempDir("reckon-doctor-plain-");
  try {
    if (gitAvailable()) seedRepo(repo);
    const allow = [canonicalWorkspace(repo)];
    const noKey = await runDoctor({ env: {}, allow, missing: ["/gone/workspace"], probeApi: true, autostart: false });
    const byId = Object.fromEntries(noKey.checks.map((c) => [c.id, c]));
    assert.equal(noKey.ok, false);
    assert.equal(byId["api-key"].status, "fail");
    assert.match(byId["api-key"].fix, /RECKON_API_KEY/, "the fix names the variable and where it goes");
    assert.equal(byId.api.status, "skipped", "no provider call without a key");
    assert.equal(byId.card.status, "skipped", "no running service: the card check says so");
    assert.equal(noKey.checks.find((c) => c.id.startsWith("workspace:missing")).status, "fail", "a workspace that is gone is named");
    if (gitAvailable()) assert.equal(byId["workspace:1"].status, "pass");
    for (const c of noKey.checks) for (const k of ["id", "title", "status", "detail"]) assert.ok(c[k] !== undefined, `${c.id} has ${k}`);

    const withKey = await runDoctor({ env: { RECKON_API_KEY: SECRET }, allow: [], probeApi: false, autostart: false });
    assert.equal(withKey.checks.find((c) => c.id === "api-key").status, "pass");
    assert.equal(withKey.checks.find((c) => c.id === "api").status, "skipped", "the quick check does not call the provider");
    assert.equal(withKey.checks.find((c) => c.id === "workspaces").status, "fail", "no workspace is a failure with a fix");
    assert.ok(!JSON.stringify(withKey).includes(SECRET) && !renderDoctor(withKey).includes(SECRET), "the key never appears");

    assert.equal(checkAddableWorkspace(plain).ok, false, "a folder that is not a git work tree is refused");
    assert.match(checkAddableWorkspace(plain).reason, /git/);
    assert.equal(checkAddableWorkspace("relative/path").ok, false);
    assert.equal(checkAddableWorkspace(path.join(plain, "nope")).ok, false);
    if (gitAvailable()) assert.equal(checkAddableWorkspace(repo).ok, true);
    const merged = mergeAllowList([], [repo, path.join(plain, "gone")]);
    assert.equal(merged.allow.length, 1);
    assert.equal(merged.allow[0].source, "added");
    assert.deepEqual(merged.missing, [path.join(plain, "gone")]);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
function finishModel() {
  return (body) => {
    const parsed = JSON.parse(body);
    if (!(Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish"))) return textEvents("ok");
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Looked around." }) }]);
  };
}

async function withServe(ws, env, fn) {
  const child = spawn(process.execPath, [COMPANION, "serve", "--port", "0", "--workspace", ws], { cwd: ws, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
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
    return await fn({ port: info.port, token });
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

async function waitFor(check, label, ms = scaled(120_000)) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test("serve onboarding: doctor, workspaces added and removed live, a trial run, and A2A-only client tokens named on their tasks", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const second = makeTempDir("reckon-onboarding-second-");
    const plain = makeTempDir("reckon-onboarding-plain-");
    try {
      seedRepo(second);
      await withModelServer(finishModel(), async (base) => {
        const env = childEnv(ws, base, { ...ENV, RECKON_API_KEY: SECRET, RECKON_SERVE_BIND: "" });
        const serveDir = path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve");
        await withServe(ws, env, async ({ port, token }) => {
          const call = async (route, { method = "GET", body, bearer = token } = {}) => {
            const r = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...(route === "/a2a/v1" ? { "a2a-version": "1.0" } : {}) }, body: body ? JSON.stringify(body) : undefined });
            const text = await r.text();
            let json = null;
            try { json = JSON.parse(text); } catch { json = null; }
            return { status: r.status, text, json };
          };
          const bodies = [];

          // The self-check through the service.
          const doctor = await call("/api/doctor?quick=1");
          assert.equal(doctor.status, 200);
          bodies.push(doctor.text);
          const ids = doctor.json.checks.map((c) => c.id);
          for (const id of ["node", "git", "api-key", "api", "workspaces", "workspace:1", "token", "card"]) assert.ok(ids.includes(id), `doctor runs ${id}`);
          assert.equal(doctor.json.checks.find((c) => c.id === "card").status, "pass", "the running service's card answers");
          const cli = await runCompanion(["serve", "doctor", "--json", "--quick"], { cwd: ws, env, timeout: scaled(60_000) });
          bodies.push(cli.stdout);
          assert.ok(JSON.parse(cli.stdout).checks.some((c) => c.id === "card" && c.status === "pass"), "serve doctor asks the running service");

          // Workspaces: refuse a non-repository, add a repository, use it, remove it.
          const refused = await call("/api/workspaces", { method: "POST", body: { path: plain } });
          assert.equal(refused.status, 400, refused.text);
          assert.match(refused.json.error, /git/);
          assert.equal(fs.existsSync(path.join(serveDir, "workspaces.json")), false, "nothing persisted for a refused folder");
          const added = await call("/api/workspaces", { method: "POST", body: { path: second } });
          assert.equal(added.json.added, true, added.text);
          const listed = await call("/api/workspaces");
          assert.deepEqual(listed.json.workspaces.map((w) => w.source).sort(), ["added", "fixed"]);
          assert.ok(JSON.parse(fs.readFileSync(path.join(serveDir, "workspaces.json"), "utf8")).roots.includes(added.json.root));
          const inSecond = await call("/a2a/v1", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { messageId: "w1", role: "ROLE_USER", parts: [{ text: "Say what is here" }], metadata: { reckon: { readOnly: true, cwd: second } } }, configuration: { returnImmediately: true } } } });
          assert.ok(inSecond.json.result?.task?.id, `a task runs in the added workspace: ${inSecond.text.slice(0, 200)}`);
          assert.equal((await call("/api/workspaces/remove", { method: "POST", body: { path: listed.json.workspaces.find((w) => w.source === "fixed").root } })).status, 409, "a fixed workspace cannot be removed here");
          const removed = await call("/api/workspaces/remove", { method: "POST", body: { path: added.json.root } });
          assert.equal(removed.json.removed, true, removed.text);
          const afterRemove = await call("/a2a/v1", { method: "POST", body: { jsonrpc: "2.0", id: 2, method: "SendMessage", params: { message: { messageId: "w2", role: "ROLE_USER", parts: [{ text: "Again" }], metadata: { reckon: { readOnly: true, cwd: second } } }, configuration: { returnImmediately: true } } } });
          assert.equal(afterRemove.json.error?.code, -32602, "a removed workspace is refused for new tasks");

          // Agent clients: create, use on A2A only, see the name, revoke.
          const made = await call("/api/clients", { method: "POST", body: { name: "ci-bot" } });
          assert.equal(made.status, 200, made.text);
          const clientToken = made.json.token;
          assert.ok(clientToken.startsWith("rkc_"));
          assert.ok(!fs.readFileSync(path.join(serveDir, "clients.json"), "utf8").includes(clientToken), "the token is not stored");
          for (const route of ["/api/status", "/api/clients", "/api/jobs", "/api/doctor"]) assert.equal((await call(route, { bearer: clientToken })).status, 401, `a client token opens no ${route}`);
          assert.equal((await call("/api/login-code", { method: "POST", bearer: clientToken })).status, 401, "nor a sign-in code");
          const fromClient = await call("/a2a/v1", { method: "POST", bearer: clientToken, body: { jsonrpc: "2.0", id: 3, method: "SendMessage", params: { message: { messageId: "c1", role: "ROLE_USER", parts: [{ text: "Look around" }], metadata: { reckon: { readOnly: true } } }, configuration: { returnImmediately: true } } } });
          assert.ok(fromClient.json.result?.task?.id, `a client token sends a task: ${fromClient.text.slice(0, 200)}`);
          const clientJob = await waitFor(async () => (await call("/api/jobs")).json.jobs.find((j) => j.client === "ci-bot"), "the client's job");
          assert.equal(clientJob.origin, "a2a");
          const clients = await call("/api/clients");
          assert.ok(clients.json.clients.find((c) => c.name === "ci-bot").lastUsedAt, "last use is recorded");
          bodies.push(clients.text);
          await call(`/api/clients/${clients.json.clients.find((c) => c.name === "ci-bot").id}/revoke`, { method: "POST" });
          assert.equal((await call("/a2a/v1", { method: "POST", bearer: clientToken, body: { jsonrpc: "2.0", id: 4, method: "ListTasks", params: {} } })).status, 401, "a revoked token is refused");

          // The trial run: a read-only task through the same path, named as such.
          const trial = await call("/api/trial", { method: "POST", body: { workspace: ws } });
          assert.equal(trial.status, 200, trial.text);
          const trialJob = await waitFor(async () => (await call("/api/jobs")).json.jobs.find((j) => j.client === "trial run"), "the trial job");
          assert.match(trialJob.brief.text, /top-level folders/);
          assert.equal(trialJob.brief.mode, "read-only", "the trial run is read-only");

          // The new pages are served by the service, under the same CSP.
          const helpJs = await fetch(`http://127.0.0.1:${port}/help.js`, { headers: { authorization: `Bearer ${token}` } });
          assert.equal(helpJs.status, 200);
          assert.match(String(helpJs.headers.get("content-security-policy")), /script-src 'self'/);

          await waitFor(async () => { const q = (await call("/api/status")).json.queue; return q.running === 0 && q.submitted === 0; }, "the queue to drain");
          for (const text of bodies) {
            assert.ok(!text.includes(SECRET), "no body carries the API key");
            assert.ok(!text.includes(token), "nor the owner token");
          }
        });
        const log = fs.readFileSync(path.join(serveDir, "serve.log"), "utf8");
        assert.ok(log.includes('"client":"ci-bot"'), "serve.log names the client");
        assert.ok(!/rkc_[A-Za-z0-9_-]{20,}/.test(log), "and never its token");

        // Without a service and without a key: the local self-check fails with the fix and exits 1.
        const { RECKON_API_KEY: _drop, ...noKeyEnv } = env;
        const offline = await runCompanion(["serve", "doctor", "--json", "--quick"], { cwd: ws, env: noKeyEnv, timeout: scaled(60_000) });
        assert.equal(offline.status, 1, "a failing self-check exits 1");
        const report = JSON.parse(offline.stdout);
        assert.equal(report.checks.find((c) => c.id === "api-key").status, "fail");
        assert.equal(report.checks.find((c) => c.id === "card").status, "skipped", "no service: the card check says so");
      });
    } finally {
      fs.rmSync(second, { recursive: true, force: true });
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });
});


test("help coverage: topics, actions, dictionaries and Russian search", async () => {
  const uiDir = path.join(RECKON_PLUGIN_ROOT, "scripts", "lib", "serve-ui");
  // Russian is optional (the public tree ships English only); when it is there, it is complete.
  const ruPresent = fs.existsSync(path.join(uiDir, "help", "ru.js")) && fs.existsSync(path.join(uiDir, "i18n-ru.js"));
  const { SECTIONS: SEC_EN, TOPICS: TOP_EN, ACTIONS: ACT_EN } = await import("../scripts/lib/serve-ui/help/en.js");
  const { HELP_FOR_VIEW, HELP_BY_LANG, LANGS, missingTopics, searchTopics, topicIdForCheck, dataActionIds, tKeysInSource } = await import("../scripts/lib/serve-ui/help.js");
  const { DICT } = await import("../scripts/lib/serve-ui/i18n.js");
  assert.deepEqual(LANGS, ruPresent ? ["en", "ru"] : ["en"], "the switch offers exactly the languages with strings and topics");
  const langs = LANGS.map((l) => ({ l, ...HELP_BY_LANG[l] }));
  const idsEn = TOP_EN.map((t) => t.id);
  const known = new Set(idsEn);
  const NAMES = { en: "English", ru: "Russian" };
  for (const { l, SECTIONS, TOPICS, ACTIONS } of langs) {
    assert.deepEqual(missingTopics(TOP_EN, TOPICS), [], "every topic exists in " + NAMES[l]);
    assert.deepEqual(missingTopics(TOPICS, TOP_EN), [], "no extra topic in " + NAMES[l]);
    assert.deepEqual(SEC_EN.map((s) => s.id), SECTIONS.map((s) => s.id), l + ": the same section ids");
    assert.deepEqual(Object.keys(ACT_EN).sort(), Object.keys(ACTIONS).sort(), l + ": the same ACTIONS keys");
    for (const t of TOPICS) {
      for (const id of t.related ?? []) assert.ok(known.has(id), "related " + id + " of " + t.id + " exists");
      assert.ok(t.summary, t.id + " has a summary");
    }
  }
  for (const [view, id] of Object.entries(HELP_FOR_VIEW)) assert.ok(known.has(id), "HELP_FOR_VIEW " + view + " -> " + id);
  const report = await runDoctor({ env: {}, allow: [], missing: ["/gone/workspace"], probeApi: false, autostart: false });
  for (const c of report.checks) {
    const tid = topicIdForCheck(c.id);
    assert.ok(known.has(tid), "self-check " + c.id + " has " + tid);
  }
  for (const extra of ["check-disk", "check-workspace", "check-bind", "check-tray"]) assert.ok(known.has(extra), extra);
  const appSrc = fs.readFileSync(path.join(uiDir, "app.js"), "utf8");
  for (const id of dataActionIds(appSrc)) {
    for (const { l, ACTIONS } of langs) assert.ok(ACTIONS[id]?.hint, "action " + id + " has a hint in " + l);
  }
  for (const key of tKeysInSource(appSrc)) {
    for (const l of LANGS) assert.ok(DICT[l][key] != null, "dictionary key " + key + " in " + l);
  }
  // Without the Russian files the dashboard is English only and the switch is hidden.
  const bare = makeTempDir("reckon-ui-en-");
  for (const rel of ["help.js", "i18n.js", "agent-prompt.js", path.join("help", "en.js")]) {
    fs.mkdirSync(path.dirname(path.join(bare, rel)), { recursive: true });
    fs.copyFileSync(path.join(uiDir, rel), path.join(bare, rel));
  }
  const bareHelp = await import(pathToFileURL(path.join(bare, "help.js")).href);
  const bareI18n = await import(pathToFileURL(path.join(bare, "i18n.js")).href);
  assert.deepEqual(bareHelp.LANGS, ["en"], "English only without the Russian files");
  assert.deepEqual(Object.keys(bareI18n.DICT), ["en"], "no Russian strings without i18n-ru.js");
  assert.equal(bareI18n.setLang("ru"), "en", "asking for Russian falls back to English");
  assert.ok(/LANGS\.length > 1/.test(appSrc), "the page hides the switch with one language");
  // The agent connection prompt: the help shows the Agents page's prompt with placeholders, the page fills in the real
  // values, and both trays open the page at the token form.
  const { agentPrompt } = await import("../scripts/lib/serve-ui/agent-prompt.js");
  for (const { l, TOPICS } of langs) {
    const topic = TOPICS.find((t) => t.id === "agent-prompt");
    assert.ok(topic?.blocks.some(([kind, value]) => kind === "code" && value === agentPrompt(l)), l + ": the help shows the Agents page's prompt");
    assert.ok(TOPICS.some((t) => t.id === "agent-standard"), l + ": the standard connection topic exists");
  }
  const filled = agentPrompt("en", { card: "http://127.0.0.1:7710/.well-known/agent-card.json", a2a: "http://127.0.0.1:7710/a2a/v1", token: "tok-123", workspaces: ["/w"] });
  assert.ok(filled.includes("Bearer tok-123") && !filled.includes("<token>") && !filled.includes("<a2a-url>"), "the filled prompt carries the token and the endpoint");
  assert.ok(filled.includes('"cwd":"/w"'), "the only workspace becomes the example's cwd");
  for (const tray of [path.join("tray", "windows", "reckon-tray.ps1"), path.join("tray", "linux", "reckon-tray.py")]) {
    assert.ok(fs.readFileSync(path.join(RECKON_PLUGIN_ROOT, "..", tray), "utf8").includes("#/agents/connect"), tray + " has Connect an agent");
  }
  if (ruPresent) {
    const hits = searchTopics(HELP_BY_LANG.ru.TOPICS, "токен");
    assert.ok(hits.length > 0, "search finds a Russian topic by a Russian word");
    assert.ok(hits.some((t) => /токен/i.test(t.title + t.summary)), "a title or summary can mention the word");
  }
});

test("the help assistant is read-only, limited and refused for client tokens and bind", { skip: !gitAvailable() }, async () => {
  const { askAssistant } = await import("../scripts/lib/serve-assistant.mjs");
  const off = await askAssistant({ body: { mode: "ask", lang: "en", view: "page-help", messages: [{ role: "user", content: "hi" }] }, env: { RECKON_SERVE_ASSISTANT: "off", RECKON_API_KEY: SECRET }, serveDir: makeTempDir("reckon-assist-off-") });
  assert.equal(off.status, 404);
  assert.equal(off.json.error, "assistant-off");
  const noKey = await askAssistant({ body: { mode: "ask", lang: "en", view: "page-help", messages: [{ role: "user", content: "hi" }] }, env: { RECKON_SERVE_ASSISTANT: "on" }, serveDir: makeTempDir("reckon-assist-nokey-") });
  assert.equal(noKey.status, 503);
  assert.equal(noKey.json.error, "no-api-key");

  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const helpModel = () => (body) => {
      JSON.parse(body);
      return textEvents("See [[start]] and [[workspaces]].");
    };
    await withModelServer(helpModel(), async (base, seen) => {
      const env = childEnv(ws, base, { ...ENV, RECKON_API_KEY: SECRET, RECKON_SERVE_BIND: "127.0.0.2", RECKON_SERVE_ASSISTANT_DAILY: "1" });
      const serveDir = path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve");
      await withServe(ws, env, async ({ port, token }) => {
        const call = async (route, { method = "GET", body, bearer = token, host, extraHeaders = {} } = {}) => {
          const headers = { ...(bearer ? { authorization: "Bearer " + bearer } : {}), ...(body ? { "content-type": "application/json" } : {}), ...extraHeaders };
          const url = host ? "http://" + host + route : "http://127.0.0.1:" + port + route;
          if (host) headers.host = host;
          const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
          const text = await r.text();
          let json = null;
          try { json = JSON.parse(text); } catch { json = null; }
          return { status: r.status, text, json };
        };
        const askBody = { mode: "ask", lang: "ru", view: "page-setup", messages: [{ role: "user", content: "How do I add a workspace?" }] };
        const first = await call("/api/assistant", { method: "POST", body: askBody });
        assert.equal(first.status, 200, first.text);
        assert.ok(first.json.topics?.includes("start") || first.json.topics?.includes("workspaces"), "cited topics come back");
        assert.ok(!first.text.includes(SECRET), "the key never appears in the response");
        const sent = seen.map((e) => { try { return JSON.parse(e.body); } catch { return {}; } }).filter((b) => b.model);
        assert.ok(sent.length >= 1);
        assert.ok(!("tools" in sent[0]) && !sent[0].tools && !sent[0].functions && !("functions" in sent[0]), "the assistant sends no tools");
        const sys = (sent[0].messages ?? []).find((m) => m.role === "system")?.content ?? "";
        // Russian topics are optional (the public tree ships English only); without them the English topics are sent.
        const { LANGS } = await import("../scripts/lib/serve-ui/help.js");
        const topicText = LANGS.includes("ru") ? /С чего начать|Что это|Рабоч|Настройк/ : /Getting started|What this is|Workspaces|Setup/;
        assert.ok(topicText.test(sys), "the system prompt holds the topic text in the asked language, or English without it");
        const usageFile = path.join(serveDir, "assistant-usage.json");
        const usage = JSON.parse(fs.readFileSync(usageFile, "utf8"));
        assert.ok(usage.questions >= 1 && usage.day && usage.inputTokens != null, "usage file has counters");
        const usageText = fs.readFileSync(usageFile, "utf8");
        assert.ok(!usageText.includes("workspace") && !usageText.includes("How do I") && !usageText.includes(SECRET), "usage file has no message text");

        const before = seen.length;
        const second = await call("/api/assistant", { method: "POST", body: askBody });
        assert.equal(second.status, 429, "the daily limit refuses before any model call");
        assert.equal(second.json.error, "daily-limit");
        assert.equal(seen.length, before, "the daily limit refuses before any model call");

        const made = await call("/api/clients", { method: "POST", body: { name: "help-bot" } });
        assert.equal(made.status, 200, made.text);
        const denied = await call("/api/assistant", { method: "POST", bearer: made.json.token, body: askBody });
        assert.ok(denied.status === 401 || denied.status === 403, "an agent client token cannot ask the assistant");
        assert.equal(seen.length, before, "an agent client token cannot ask the assistant");

        const bindHost = "127.0.0.2:" + port;
        const bound = await call("/api/assistant", { method: "POST", body: askBody, host: bindHost });
        assert.ok(bound.status === 403 || bound.status === 401, "the bind listener has no assistant route: " + bound.status + " " + bound.text);
      });
    });
  });
});

test("tray liveness: a status request with the header turns the check into pass", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    // A desktop session is declared: a headless Linux reports the tray as skipped, which is not what is under test.
    const env = childEnv(ws, "http://127.0.0.1:9", { ...ENV, RECKON_API_KEY: SECRET, RECKON_SERVE_BIND: "", RECKON_BASE_URL: "http://127.0.0.1:9", DISPLAY: ":99" });
    await withServe(ws, env, async ({ port, token }) => {
      const call = async (route, headers = {}) => {
        const r = await fetch("http://127.0.0.1:" + port + route, { headers: { authorization: "Bearer " + token, ...headers } });
        return { status: r.status, json: await r.json() };
      };
      const before = await call("/api/doctor?quick=1");
      assert.equal(before.status, 200);
      const trayBefore = before.json.checks.find((c) => c.id === "tray");
      assert.ok(trayBefore, "tray check is present");
      if (trayBefore.status !== "skipped" && trayBefore.detail !== "the tray script is not in this copy of Reckon") {
        assert.equal(trayBefore.status, "warn", "without a recent tray the check warns");
        assert.match(trayBefore.detail, /the tray is not running/);
      }
      const ping = await call("/api/status", { "X-Reckon-Client": "tray" });
      assert.equal(ping.status, 200);
      const after = await call("/api/doctor?quick=1");
      const trayAfter = after.json.checks.find((c) => c.id === "tray");
      assert.equal(trayAfter.status, "pass", "a tray seen recently is running");
      assert.equal(trayAfter.detail, "running", "a tray seen recently is running");
    });
  });
});
