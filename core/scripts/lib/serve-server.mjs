// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-a2a (D1/D2/D8/D9): `reckon serve` — one loopback HTTP service per user. It holds an exclusive lock and a
// bearer token under <stateRoot>/serve/, checks Host and Origin before anything else (DNS rebinding, cross-site
// requests), authenticates every request except discovery, and writes one line per request to serve.log (never a
// body, a token or task text). Every response body and SSE event goes through the secret redactor on the way out.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";

import { resolveStateRoot } from "./state.mjs";
import { BindRefused, hostPort, resolveBindList } from "./serve-bind.mjs";
import { ClientError, createClientStore } from "./serve-clients.mjs";
import { runDoctor } from "./serve-doctor.mjs";
import { askAssistant } from "./serve-assistant.mjs";
import { checkAddableWorkspace, mergeAllowList, readPersistedWorkspaces, writePersistedWorkspaces } from "./serve-workspaces.mjs";
import { applyAutostart, autostartPlan } from "./serve-autostart.mjs";
import { redactSecrets } from "./redact.mjs";
import { TaskStore, isTerminal, newContextId } from "./serve-tasks.mjs";
import { createBoardRunner } from "./board-runner.mjs";
import { DROP_LIMITS, DropError, analyzeDrop, classifyDrop, contextSnapshots, fallbackSuggestions, publicDrop, readDrop, stageDrop } from "./serve-drop.mjs";
import { RefineError, normalizeAnswers, publicRefine, runRefine, taskArgsFromCard } from "./serve-refine.mjs";
import { DEFAULT_MODEL, apiKeyProblem, getApiKey, getBaseUrl, chatCompletion } from "./llm.mjs";
import { A2A_VERSION, buildAgentCard, handleA2aRequest, rpcError } from "./serve-a2a.mjs";
import { ApiError, apiAttention, apiCancel, apiJob, apiJobLog, apiJobs, apiMetrics, apiSessions, apiStatus, apiSteer, jobEventLines } from "./serve-api.mjs";
import { CSRF_HEADER, clearedCookie, createSessionStore, readCookie, safeNext, sameSecret, sessionCookie } from "./serve-session.mjs";
import { PetError, TRAY_STATES, customPetStrip, desktopState, discoverCustomPets, markResultsSeen, petSound, petStrip, petsRoot, readPetPrefs, readSeen, trayIcon, updatePetPrefs } from "./serve-pet.mjs";
import { TelegramError, createTelegramNotifier } from "./serve-telegram.mjs";
import { budgetDecision } from "./serve-ui/pet-brain.js";
import { KINDS, MOODS, SIZES } from "./serve-ui/pet-art.js";

// serve-dashboard-tray (D1): the dashboard is static files served from beside this module; the page may load nothing
// from another origin and runs no inline script.
const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "serve-ui");
export const DASHBOARD_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const STATIC_TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml" };
const SIGN_IN_HELP = "<!doctype html><meta charset=\"utf-8\"><title>Reckon</title><p>Sign in with <code>reckon-companion serve open</code> (or the tray's Open dashboard); it opens this page with a one-time code.</p>";

export const DEFAULT_SERVE_PORT = 7710;
export const SERVE_PORT_ENV = "RECKON_SERVE_PORT";
const BODY_LIMIT = 1024 * 1024;
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;
// serve-onboarding (D4): the trial run's brief — read-only, no gate, small.
export const TRIAL_TEXT = "List the top-level folders of this repository and say in one sentence what each is for. Change nothing.";
const TICK_MS = 500;

export function resolveServeDir(stateRoot = resolveStateRoot()) {
  return path.join(stateRoot, "serve");
}

export class ServeError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Take the single-instance lock; a live holder is reported with its port, a dead one's lock is taken over. */
export function acquireServeLock(serveDir) {
  const lockFile = path.join(serveDir, "serve.lock");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockFile, "wx", 0o600);
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return {
        file: lockFile,
        release() {
          try {
            if (fs.readFileSync(lockFile, "utf8").trim() === String(process.pid)) fs.rmSync(lockFile, { force: true });
          } catch {
            /* already gone */
          }
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const holder = Number.parseInt(String(fs.readFileSync(lockFile, "utf8")).trim(), 10);
      if (pidAlive(holder) && holder !== process.pid) {
        const info = readJson(path.join(serveDir, "serve.json"));
        throw new ServeError("serve-already-running", `serve-already-running: pid ${holder}, port ${info?.port ?? "unknown"}`, { port: info?.port ?? null, pid: holder });
      }
      fs.rmSync(lockFile, { force: true });
    }
  }
  throw new ServeError("serve-lock-unavailable", "serve-lock-unavailable: could not take the service lock");
}

/** Read the token, or create it (32 random bytes, base64url, mode 0600). It is never printed and never logged. */
export function readOrCreateToken(serveDir) {
  const file = path.join(serveDir, "token");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    /* create below */
  }
  const token = randomBytes(32).toString("base64url");
  try {
    fs.writeFileSync(file, `${token}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    fs.writeFileSync(file, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  }
  try { fs.chmodSync(file, 0o600); } catch { /* not every OS honours modes */ }
  return token;
}

const digest = (value) => createHash("sha256").update(String(value ?? ""), "utf8").digest();

function createRequestLog(serveDir) {
  const file = path.join(serveDir, "serve.log");
  return (fields) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > LOG_ROTATE_BYTES) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...fields })}\n`, { encoding: "utf8", mode: 0o600 });
    } catch {
      /* the log is a side channel */
    }
  };
}

const LOOPBACK_HOSTS = (port) => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);

/**
 * Start the service. Returns { port, url, close() }. `env` is the environment the started jobs inherit (the CLI's
 * own); `allow` is the resolved workspace allow-list.
 */
export async function startServe({ port = DEFAULT_SERVE_PORT, allow = [], env = process.env, version = "0.0.0", stateRoot = resolveStateRoot(), spawnImpl, onShutdown = null, bind = [], boardRun } = {}) {
  const keyProblem = apiKeyProblem(getApiKey(env));
  if (keyProblem) throw new ServeError("api-key-invalid", keyProblem);
  // serve-bind: the extra addresses are checked before the lock and before anything listens, so a refused start
  // leaves nothing behind. The CLI checked them already; a library caller gets the same refusal.
  let bindList;
  try {
    bindList = resolveBindList(bind, {});
  } catch (error) {
    throw error instanceof BindRefused ? new ServeError("serve-bind-refused", error.message) : error;
  }
  const serveDir = resolveServeDir(stateRoot);
  fs.mkdirSync(serveDir, { recursive: true });
  const lock = acquireServeLock(serveDir);
  let token;
  let store;
  try {
    token = readOrCreateToken(serveDir);
    store = new TaskStore({ serveDir, env, ...(spawnImpl ? { spawnImpl } : {}) });
    store.load();
  } catch (error) {
    lock.release();
    throw error;
  }
  // The token joins the redactor's secret values under a secret-shaped name, so it can never leave in a body.
  const redactEnv = { ...env, SERVE_BEARER_TOKEN: token };
  // serve-telegram: the bot token joins the redactor too, whenever it is set or changed.
  const telegram = createTelegramNotifier({ serveDir, env, secrets: () => [token, env.RECKON_API_KEY].filter(Boolean) });
  const redact = (text) => redactSecrets(text, telegram.token() ? { ...redactEnv, TELEGRAM_BOT_TOKEN: telegram.token() } : redactEnv);
  const log = createRequestLog(serveDir);
  const startedAt = new Date().toISOString();
  const streams = new Set();
  // serve-onboarding (D3): the allow-list is the fixed entries plus the ones added on the dashboard; it can change
  // while the service runs, so every reader takes `ctx.allow` at the time of the request.
  const merged = mergeAllowList(allow, readPersistedWorkspaces(serveDir));
  const ctx = { store, allow: merged.allow, missing: merged.missing, fixedAllow: allow, env, version, port: 0, startedAt, stateRoot, serveDir, bind: bindList };
  // board-intake: issues of a configured GitHub board, for the allowed workspaces only.
  const board = createBoardRunner({ tasks: store, allow: () => ctx.allow, env, run: boardRun });
  const clients = createClientStore(serveDir);
  const refreshAllow = () => {
    const next = mergeAllowList(ctx.fixedAllow, readPersistedWorkspaces(serveDir));
    ctx.allow = next.allow;
    ctx.missing = next.missing;
  };
  const sessions = createSessionStore();
  let todayCost = () => null;
  let serviceView = () => ({ status: null, attention: { questions: [], recent: [] }, jobs: [] });
  let trayLastSeenAt = null;
  let close = async () => {};

  const sendJson = (res, status, body, headers = {}) => {
    const text = redact(JSON.stringify(body));
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
    res.end(text);
  };
  const sendSse = async (req, res, iterable, toData, controller) => {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-content-type-options": "nosniff" });
    const entry = { res, controller };
    streams.add(entry);
    // The response's close (the client went away, or the stream ended) — not the request's, which Node emits as soon
    // as the request body has been read.
    res.on("close", () => controller.abort());
    try {
      for await (const item of iterable) {
        if (controller.signal.aborted) break;
        res.write(`data: ${redact(toData(item))}\n\n`);
      }
    } catch (error) {
      if (!controller.signal.aborted) res.write(`event: error\ndata: ${redact(JSON.stringify({ message: String(error?.message ?? error) }))}\n\n`);
    } finally {
      streams.delete(entry);
      res.end();
    }
  };

  const readBody = (req, limit = BODY_LIMIT) =>
    new Promise((resolve) => {
      const chunks = [];
      let size = 0;
      let over = false;
      req.on("data", (d) => {
        size += d.length;
        if (size > limit) over = true;
        else chunks.push(d);
      });
      req.on("end", () => resolve(over ? { over: true } : { text: Buffer.concat(chunks).toString("utf8") }));
      req.on("error", () => resolve({ over: true }));
    });

  // The bearer token, or (serve-dashboard-tray) the session cookie a one-time code was swapped for.
  const authenticateBearer = (req) => {
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
    return m && timingSafeEqual(digest(m[1]), digest(token)) ? { kind: "bearer" } : null;
  };
  const authenticate = (req) => {
    const header = String(req.headers.authorization ?? "");
    const m = /^Bearer\s+(\S+)$/i.exec(header);
    if (m) return timingSafeEqual(digest(m[1]), digest(token)) ? { kind: "bearer" } : null;
    const session = sessions.lookup(readCookie(req.headers.cookie));
    return session ? { kind: "session", session } : null;
  };

  const sendStatic = (res, name) => {
    const file = path.join(UI_DIR, name);
    if (path.dirname(file) !== UI_DIR && path.dirname(file) !== path.join(UI_DIR, "pets") && path.dirname(file) !== path.join(UI_DIR, "help")) return false;
    const type = STATIC_TYPES[path.extname(file)];
    let body;
    try {
      body = type ? fs.readFileSync(file) : null;
    } catch {
      body = null;
    }
    if (!body) return false;
    res.writeHead(200, { "content-type": type, "content-security-policy": DASHBOARD_CSP, "cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY" });
    res.end(body);
    return true;
  };

  // serve-bind: `scope` is the listener a request came in on. Loopback serves everything as before; an extra
  // (bind) listener serves the card and A2A only, to its own Host, to no browser, with the bearer token only.
  const BIND_ROUTES = new Set(["GET /healthz", "GET /.well-known/agent-card.json", "POST /a2a/v1"]);
  const handle = async (req, res, scope = { kind: "loopback" }) => {
    const started = Date.now();
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = url.pathname;
    let rpcMethod = null;
    let clientName = null;
    let status = 0;
    const finish = (code) => { status = code; };
    try {
      // 1. Host and Origin first: a rebinding page or another site gets nothing, authenticated or not.
      if (scope.kind === "bind") {
        if (String(req.headers.host ?? "").toLowerCase() !== hostPort(scope.ip, ctx.port)) {
          finish(403);
          return sendJson(res, 403, { error: "forbidden-host" });
        }
        if (req.headers.origin !== undefined) {
          finish(403);
          return sendJson(res, 403, { error: "forbidden-origin" });
        }
        if (!BIND_ROUTES.has(`${req.method} ${route}`)) {
          finish(403);
          return sendJson(res, 403, { error: "loopback-only" });
        }
      } else if (!LOOPBACK_HOSTS(ctx.port).has(String(req.headers.host ?? "").toLowerCase())) {
        finish(403);
        return sendJson(res, 403, { error: "forbidden-host" });
      }
      const origin = req.headers.origin;
      if (scope.kind === "loopback" && origin !== undefined && !new Set([`http://127.0.0.1:${ctx.port}`, `http://localhost:${ctx.port}`, `http://[::1]:${ctx.port}`]).has(String(origin).toLowerCase())) {
        finish(403);
        return sendJson(res, 403, { error: "forbidden-origin" });
      }
      // 2. Discovery is public: the card names no workspace and no secret.
      if (req.method === "GET" && route === "/healthz") {
        finish(200);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "GET" && route === "/.well-known/agent-card.json") {
        const body = JSON.stringify(buildAgentCard({ baseUrl: `http://${scope.kind === "bind" ? hostPort(scope.ip, ctx.port) : `127.0.0.1:${ctx.port}`}`, version }));
        const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
        if (req.headers["if-none-match"] === etag) {
          finish(304);
          res.writeHead(304, { etag, "cache-control": "max-age=60" });
          return res.end();
        }
        finish(200);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "max-age=60", etag, "x-content-type-options": "nosniff" });
        return res.end(body);
      }
      // 3. The one-time code swap (loopback only: the bind scope stopped every other route above): a valid unused code becomes a session cookie, then the dashboard.
      if (req.method === "GET" && route === "/login") {
        const session = sessions.redeem(url.searchParams.get("code"));
        if (!session) {
          finish(403);
          res.writeHead(403, { "content-type": "text/html; charset=utf-8", "content-security-policy": DASHBOARD_CSP, "cache-control": "no-store" });
          return res.end(SIGN_IN_HELP.replace("<p>", "<p>That sign-in code has been used or has expired. "));
        }
        finish(302);
        res.writeHead(302, { "set-cookie": sessionCookie(session.id), location: safeNext(url.searchParams.get("next")), "cache-control": "no-store", "referrer-policy": "no-referrer" });
        return res.end();
      }
      // 4. Everything else needs the token or a session; a bind listener never looks at a cookie.
      let who = scope.kind === "bind" ? authenticateBearer(req) : authenticate(req);
      // serve-onboarding (D5): a client token opens A2A and nothing else; anywhere else it is no credential at all.
      if (!who && route === "/a2a/v1") {
        const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
        const client = m ? clients.match(m[1]) : null;
        if (client) {
          who = { kind: "client", client };
          clientName = client.name;
          clients.touch(client.id);
        }
      }
      if (!who && route === "/api/assistant") {
        const mAssistClient = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
        const assistClient = mAssistClient ? clients.match(mAssistClient[1]) : null;
        if (assistClient) { finish(401); return sendJson(res, 401, { error: "unauthorized" }); }
      }
      if (!who) {
        finish(401);
        if (req.method === "GET" && (route === "/" || route === "/index.html")) {
          res.writeHead(401, { "www-authenticate": 'Bearer realm="reckon"', "content-type": "text/html; charset=utf-8", "content-security-policy": DASHBOARD_CSP, "cache-control": "no-store" });
          return res.end(SIGN_IN_HELP);
        }
        res.writeHead(401, { "www-authenticate": 'Bearer realm="reckon"', "cache-control": "no-store" });
        return res.end();
      }
      if (route === "/a2a/v1" && who.kind !== "bearer" && who.kind !== "client") {
        // A2A clients are agents with the token; the browser session is for the dashboard's own API.
        finish(401);
        res.writeHead(401, { "www-authenticate": 'Bearer realm="reckon"', "cache-control": "no-store" });
        return res.end();
      }
      // A cookie rides along on every request the browser makes, so a state change made with one must also carry the
      // page's own CSRF value (a page on another site cannot read it).
      if (who.kind === "bearer" && String(req.headers["x-reckon-client"] ?? "").toLowerCase() === "tray") trayLastSeenAt = Date.now();
      if (who.kind === "session" && req.method !== "GET" && req.method !== "HEAD" && !sameSecret(String(req.headers[CSRF_HEADER] ?? ""), who.session.csrf)) {
        finish(403);
        return sendJson(res, 403, { error: "csrf-required" });
      }
      if (req.method === "GET" && !route.startsWith("/api/") && route !== "/a2a/v1") {
        const name = route === "/" ? "index.html" : route.slice(1);
        if (sendStatic(res, name)) {
          finish(200);
          return;
        }
        finish(404);
        return sendJson(res, 404, { error: "not-found" });
      }
      if (route === "/a2a/v1") {
        if (req.method !== "POST") {
          finish(405);
          return sendJson(res, 405, { error: "method-not-allowed" }, { allow: "POST" });
        }
        const body = await readBody(req);
        if (body.over) {
          finish(200);
          sendJson(res, 200, rpcError(null, -32600, `Request body over ${BODY_LIMIT} bytes`));
          return req.destroy();
        }
        let msg;
        try {
          msg = JSON.parse(body.text);
        } catch {
          finish(200);
          return sendJson(res, 200, rpcError(null, -32700, "Parse error"));
        }
        rpcMethod = typeof msg?.method === "string" ? msg.method.slice(0, 64) : null;
        const version = String(req.headers["a2a-version"] ?? url.searchParams.get("A2A-Version") ?? "").trim();
        const controller = new AbortController();
        res.on("close", () => controller.abort());
        const out = await handleA2aRequest(msg, { ...ctx, version, signal: controller.signal, client: who.kind === "client" ? who.client : null });
        finish(200);
        if (out.stream) {
          return sendSse(req, res, out.stream, (item) => JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result: item }), controller);
        }
        if (!res.writableEnded && !res.destroyed) sendJson(res, 200, out.response, { "a2a-version": A2A_VERSION });
        return;
      }
      if (route.startsWith("/api/")) {
        const parts = route.split("/").filter(Boolean); // ["api", ...]
        if (req.method === "GET" && parts.length === 2 && parts[1] === "status") { finish(200); return sendJson(res, 200, apiStatus(ctx)); }
        if (req.method === "GET" && parts.length === 2 && parts[1] === "jobs") { finish(200); return sendJson(res, 200, apiJobs(ctx, url.searchParams)); }
        if (req.method === "GET" && parts.length === 2 && parts[1] === "metrics") { finish(200); return sendJson(res, 200, apiMetrics(ctx, url.searchParams)); }
        if (req.method === "GET" && parts.length === 2 && parts[1] === "attention") { finish(200); return sendJson(res, 200, apiAttention(ctx)); }
        if (req.method === "GET" && parts.length === 2 && parts[1] === "board") { finish(200); return sendJson(res, 200, { boards: board.view() }); }
        if (req.method === "GET" && parts.length === 2 && parts[1] === "sessions") { finish(200); return sendJson(res, 200, apiSessions(ctx)); }
        // serve-onboarding: self-check, workspaces, start at logon, a trial run, agent clients.
        const readJsonBody = async () => {
          const body = await readBody(req);
          if (body.over) throw new ApiError(413, "Request body too large");
          if (!body.text.trim()) return {};
          try { return JSON.parse(body.text); } catch { throw new ApiError(400, "The body must be JSON"); }
        };
        if (req.method === "GET" && parts.length === 2 && parts[1] === "doctor") {
          const quick = url.searchParams.get("quick") === "1";
          const report = await runDoctor({ env, allow: ctx.allow, missing: ctx.missing, serveDir, port: ctx.port, bind: bindList, probeApi: !quick, trayLastSeenAt });
          finish(200);
          return sendJson(res, 200, report);
        }
        if (parts[1] === "workspaces" && parts.length === 2 && req.method === "GET") {
          finish(200);
          return sendJson(res, 200, { workspaces: ctx.allow.map((w) => ({ root: w.root, source: w.source ?? "fixed" })), missing: ctx.missing });
        }
        if (parts[1] === "workspaces" && req.method === "POST" && (parts.length === 2 || (parts.length === 3 && parts[2] === "remove"))) {
          const { path: dir } = await readJsonBody();
          const persisted = readPersistedWorkspaces(serveDir);
          if (parts.length === 2) {
            const check = checkAddableWorkspace(dir);
            if (!check.ok) throw new ApiError(400, check.reason);
            if (ctx.allow.some((w) => w.key === check.key)) { finish(200); return sendJson(res, 200, { added: false, root: check.root, reason: "already allowed" }); }
            writePersistedWorkspaces(serveDir, [...persisted, check.root]);
            refreshAllow();
            store.pump();
            finish(200);
            return sendJson(res, 200, { added: true, root: check.root });
          }
          const target = String(dir ?? "");
          if (ctx.fixedAllow.some((w) => w.root === target)) throw new ApiError(409, "This workspace comes from --workspace or RECKON_SERVE_WORKSPACES; change it where the service is started");
          const left = persisted.filter((r) => r !== target);
          if (left.length === persisted.length) throw new ApiError(404, "This workspace was not added on the dashboard");
          writePersistedWorkspaces(serveDir, left);
          refreshAllow();
          finish(200);
          return sendJson(res, 200, { removed: true, root: target });
        }
        if (parts[1] === "autostart" && parts.length === 2 && req.method === "POST") {
          const { action } = await readJsonBody();
          if (action !== "enable" && action !== "disable") throw new ApiError(400, "action is enable or disable");
          let plan;
          try {
            plan = autostartPlan({ workspaces: ctx.allow.map((w) => w.root), bind: bindList, pluginData: env.CLAUDE_PLUGIN_DATA || null, stateRoot, env, requireWorkspaces: action === "enable" });
          } catch (error) {
            throw new ApiError(400, String(error?.message ?? error));
          }
          const result = applyAutostart(plan, action, { keyVisible: Boolean(env.RECKON_API_KEY) });
          finish(200);
          return sendJson(res, 200, { action, ok: result.steps.every((s) => s.ok), steps: result.steps.map((s) => ({ command: s.command, ok: s.ok })), notes: result.notes });
        }
        // serve-pet: a new task from the pet's Quick Chat (the dashboard or the desktop pet) — an ordinary A2A task with the
        // operator as its client, in an allowed workspace; refused for agent client tokens.
        if (parts[1] === "tasks" && parts.length === 2 && req.method === "POST") {
          if (who.kind === "client") throw new ApiError(401, "unauthorized");
          const { text, workspace, until, dropId, card } = await readJsonBody();
          const hasCard = card !== undefined && card !== null;
          const brief = typeof text === "string" ? text.trim() : "";
          if (!brief && !hasCard) throw new ApiError(400, "text is required");
          if (brief.length > 8000) throw new ApiError(400, "text is longer than 8000 characters");
          const roots = ctx.allow.map((w) => w.root);
          if (!roots.length) throw new ApiError(409, "No workspace is allowed yet; add one on Setup");
          const cwd = workspace === undefined || workspace === null || workspace === "" ? roots[0] : String(workspace);
          if (!roots.includes(cwd)) throw new ApiError(400, "workspace must be one of the allowed workspaces");
          if (until !== undefined && until !== null && until !== "" && (typeof until !== "string" || until.length > 2000)) throw new ApiError(400, "until is a check command of at most 2000 characters");
          // serve-pet-refine / serve-pet-drop: a reviewed card, dropped files or both make a task the service creates
          // itself (images, context files and the contract are internal arguments A2A cannot set).
          if (hasCard || (dropId !== undefined && dropId !== null && dropId !== "")) {
            let taskText = brief;
            let args = { skill: "rescue", ...(until ? { until: String(until).trim() } : {}) };
            if (hasCard) {
              try { ({ text: taskText, args } = taskArgsFromCard(card)); } catch (error) { throw error instanceof RefineError ? new ApiError(error.status, error.message) : error; }
            }
            let manifest = null;
            if (dropId !== undefined && dropId !== null && dropId !== "") {
              try { manifest = readDrop(serveDir, dropId); } catch (error) { throw new ApiError(error.status ?? 404, error.message); }
              args = { ...args, images: manifest.images.map((i) => i.file), contextFiles: contextSnapshots(serveDir, manifest), dropId: manifest.id };
            }
            const message = { messageId: `pet-${Date.now()}-${randomBytes(4).toString("hex")}`, role: "ROLE_USER", parts: [{ text: taskText }] };
            const rec = store.create({ workspaceRoot: cwd, skill: "rescue", args, text: taskText, message, contextId: newContextId(), client: { id: "dashboard", name: "dashboard" } });
            store.pump();
            finish(200);
            return sendJson(res, 200, { taskId: rec.taskId, state: rec.state, workspace: cwd, dropId: manifest?.id ?? null });
          }
          const reckon = { cwd, ...(until ? { until: String(until).trim() } : {}) };
          const msg = { jsonrpc: "2.0", id: "pet", method: "SendMessage", params: { message: { messageId: `pet-${Date.now()}-${randomBytes(4).toString("hex")}`, role: "ROLE_USER", parts: [{ text: brief }], metadata: { reckon } }, configuration: { returnImmediately: true } } };
          const out = await handleA2aRequest(msg, { ...ctx, version: A2A_VERSION, signal: new AbortController().signal, client: { id: "dashboard", name: "dashboard" } });
          if (out.response?.error) throw new ApiError(400, out.response.error.message);
          finish(200);
          return sendJson(res, 200, { taskId: out.response.result.task.id, state: out.response.result.task.status.state, workspace: cwd });
        }
        // serve-pet-refine: the engine's `refine` for the pet's Quick Chat - questions, then the card; nothing starts.
        if (parts[1] === "refine" && parts.length === 2 && req.method === "POST") {
          if (who.kind === "client") throw new ApiError(401, "unauthorized");
          const { text, workspace, dropId, answers } = await readJsonBody();
          const brief = typeof text === "string" ? text.trim() : "";
          if (!brief) throw new ApiError(400, "text is required");
          if (brief.length > 8000) throw new ApiError(400, "text is longer than 8000 characters");
          const roots = ctx.allow.map((w) => w.root);
          if (!roots.length) throw new ApiError(409, "No workspace is allowed yet; add one on Setup");
          const cwd = workspace === undefined || workspace === null || workspace === "" ? roots[0] : String(workspace);
          if (!roots.includes(cwd)) throw new ApiError(400, "workspace must be one of the allowed workspaces");
          let contextFiles = [];
          if (dropId !== undefined && dropId !== null && dropId !== "") {
            try { contextFiles = contextSnapshots(serveDir, readDrop(serveDir, dropId)); } catch (error) { throw new ApiError(error.status ?? 404, error.message); }
          }
          let normalized;
          try { normalized = normalizeAnswers(answers); } catch (error) { throw new ApiError(error.status ?? 400, error.message); }
          const result = await runRefine({ serveDir, env, workspace: cwd, text: brief, answers: normalized, contextFiles });
          finish(200);
          return sendJson(res, 200, { ...publicRefine(result), workspace: cwd });
        }
        // serve-pet-drop: files dropped on the pet are uploaded, kept as a snapshot and analysed; nothing starts.
        if (parts[1] === "drop" && parts.length === 2 && req.method === "POST") {
          if (who.kind === "client") throw new ApiError(401, "unauthorized");
          const body = await readBody(req, DROP_LIMITS.maxBodyBytes);
          if (body.over) throw new ApiError(413, "The drop is larger than 40 MB");
          let parsed;
          try { parsed = JSON.parse(body.text || "{}"); } catch { throw new ApiError(400, "The body must be JSON"); }
          let manifest;
          try { manifest = stageDrop(serveDir, classifyDrop(parsed?.files)); } catch (error) { throw error instanceof DropError ? new ApiError(error.status, error.message) : error; }
          const apiKey = getApiKey(env);
          const analysis = await analyzeDrop(manifest, { env, model: DEFAULT_MODEL, hasKey: Boolean(apiKey), chat: (o) => chatCompletion({ ...o, apiKey, baseUrl: getBaseUrl(env) }) });
          // When the model gave nothing to pick, the pet still offers plain actions that fit what was dropped.
          const offered = analysis.suggestions?.length ? analysis : { ...analysis, suggestions: fallbackSuggestions(manifest), fallback: true };
          finish(200);
          return sendJson(res, 200, { ...publicDrop(manifest), ...offered });
        }
        if (parts[1] === "trial" && parts.length === 2 && req.method === "POST") {
          const { workspace } = await readJsonBody();
          const trialMsg = { jsonrpc: "2.0", id: "trial", method: "SendMessage", params: { message: { messageId: `trial-${Date.now()}`, role: "ROLE_USER", parts: [{ text: TRIAL_TEXT }], metadata: { reckon: { readOnly: true, ...(workspace ? { cwd: String(workspace) } : {}) } } }, configuration: { returnImmediately: true } } };
          const out = await handleA2aRequest(trialMsg, { ...ctx, version: A2A_VERSION, signal: new AbortController().signal, client: { id: "trial", name: "trial run" } });
          if (out.response?.error) throw new ApiError(400, out.response.error.message);
          finish(200);
          return sendJson(res, 200, { taskId: out.response.result.task.id, state: out.response.result.task.status.state });
        }
        if (parts[1] === "clients") {
          if (who.kind === "client") throw new ApiError(401, "unauthorized");
          try {
            if (req.method === "GET" && parts.length === 2) { finish(200); return sendJson(res, 200, { clients: clients.list() }); }
            if (req.method === "POST" && parts.length === 2) {
              const { name } = await readJsonBody();
              const made = clients.add(name);
              finish(200);
              // The token leaves once, here, and the redactor must not hide it from its owner.
              const text = JSON.stringify({ ...made, note: "Copy the token now; it is not stored and cannot be shown again." });
              res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
              return res.end(text);
            }
            if (req.method === "POST" && parts.length === 4 && parts[3] === "revoke") { finish(200); return sendJson(res, 200, clients.revoke(decodeURIComponent(parts[2]))); }
          } catch (error) {
            if (error instanceof ClientError) throw new ApiError(error.status, error.message);
            throw error;
          }
        }
        if (parts[1] === "assistant" && parts.length === 2 && req.method === "POST") {
          const body = await readJsonBody();
          let doctor = null;
          if (body?.mode === "intro") doctor = await runDoctor({ env, allow: ctx.allow, missing: ctx.missing, serveDir, port: ctx.port, bind: bindList, probeApi: false, trayLastSeenAt });
          const out = await askAssistant({ body, env, serveDir, doctor });
          finish(out.status);
          return sendJson(res, out.status, out.json);
        }
        if (req.method === "GET" && parts.length === 2 && parts[1] === "whoami") {
          finish(200);
          return sendJson(res, 200, who.kind === "session" ? { auth: "session", csrf: who.session.csrf, csrfHeader: CSRF_HEADER } : { auth: "bearer" });
        }
        if (req.method === "POST" && parts.length === 2 && (parts[1] === "pause" || parts[1] === "resume")) {
          store.paused = parts[1] === "pause";
          if (!store.paused) store.pump();
          finish(200);
          return sendJson(res, 200, { paused: store.paused });
        }
        if (req.method === "POST" && parts.length === 2 && parts[1] === "logout") {
          if (who.kind === "session") sessions.end(who.session.id);
          finish(200);
          return sendJson(res, 200, { ok: true }, { "set-cookie": clearedCookie() });
        }
        // Minting a sign-in code and stopping the service are for token holders (the CLI, the tray), never a cookie.
        if (req.method === "POST" && parts.length === 2 && (parts[1] === "login-code" || parts[1] === "shutdown")) {
          if (who.kind !== "bearer") {
            finish(403);
            return sendJson(res, 403, { error: "bearer-required" });
          }
          finish(200);
          if (parts[1] === "login-code") return sendJson(res, 200, { ...sessions.mintCode(), url: `http://127.0.0.1:${ctx.port}/login` });
          sendJson(res, 200, { stopping: true });
          setImmediate(() => { close().finally(() => onShutdown?.()); });
          return;
        }
        // serve-telegram: the settings (never the token), a change, and a test message with the form's values.
        if (parts[1] === "telegram") {
          if (who.kind === "client") throw new ApiError(401, "unauthorized");
          try {
            if (parts.length === 2 && req.method === "GET") { finish(200); return sendJson(res, 200, telegram.config()); }
            if (parts.length === 2 && req.method === "POST") { const out = telegram.update(await readJsonBody()); finish(200); return sendJson(res, 200, out); }
            if (parts.length === 3 && parts[2] === "test" && req.method === "POST") { const out = await telegram.test(await readJsonBody()); finish(200); return sendJson(res, 200, out); }
          } catch (error) {
            if (error instanceof TelegramError) throw new ApiError(error.status, error.message);
            throw error;
          }
        }
        // serve-pet: the service's pet (shared by the dashboard and the tray), the operator's custom pets and the tray's icons.
        if (parts[1] === "pet" || parts[1] === "pets") {
          const sendPng = (bytes) => {
            finish(200);
            res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" });
            return res.end(bytes);
          };
          try {
            if (parts[1] === "pet" && parts.length === 2 && req.method === "GET") {
              const root = petsRoot(env);
              finish(200);
              return sendJson(res, 200, { prefs: readPetPrefs(serveDir), kinds: KINDS, moods: MOODS, sizes: SIZES, custom: discoverCustomPets(root), petsRoot: root });
            }
            if (parts[1] === "pet" && parts.length === 2 && req.method === "POST") {
              const prefs = updatePetPrefs(serveDir, await readJsonBody(), { env });
              finish(200);
              return sendJson(res, 200, { prefs });
            }
            if (parts[1] === "pet" && parts.length === 3 && parts[2] === "icon" && req.method === "GET") {
              const state = url.searchParams.get("state") ?? "idle";
              if (!Object.hasOwn(TRAY_STATES, state)) throw new ApiError(400, `state is one of ${Object.keys(TRAY_STATES).join(", ")}`);
              return sendPng(trayIcon(readPetPrefs(serveDir), state, url.searchParams.get("size") ?? 32));
            }
            // The desktop pet (the tray's window outside the browser): its state, and one state's frames as a strip.
            if (parts[1] === "pet" && parts.length === 3 && parts[2] === "state" && req.method === "GET") {
              finish(200);
              return sendJson(res, 200, desktopState({ ...serviceView(), cost: todayCost(), prefs: readPetPrefs(serveDir), ledger: readSeen(serveDir) }));
            }
            if (parts[1] === "pet" && parts.length === 3 && parts[2] === "strip" && req.method === "GET") {
              const q = url.searchParams;
              return sendPng(petStrip(readPetPrefs(serveDir), { mood: q.get("mood") ?? "idle", pose: q.get("pose") ?? "mood", worried: q.get("worried") === "1", size: q.get("size") ?? 72, flat: q.get("flat") === "1", unread: q.get("unread") ?? 0 }));
            }
            // One ledger of results looked at, shared by every browser and the desktop pet.
            if (parts[1] === "pet" && parts.length === 3 && parts[2] === "seen" && req.method === "GET") {
              finish(200);
              return sendJson(res, 200, readSeen(serveDir));
            }
            if (parts[1] === "pet" && parts.length === 3 && parts[2] === "seen" && req.method === "POST") {
              const ledger = markResultsSeen(serveDir, await readJsonBody(), apiAttention(ctx).recent);
              finish(200);
              return sendJson(res, 200, ledger);
            }
            if (parts[1] === "pet" && parts.length === 3 && parts[2] === "sound" && req.method === "GET") {
              const wav = petSound(url.searchParams.get("name") ?? "");
              finish(200);
              res.writeHead(200, { "content-type": "audio/wav", "cache-control": "no-store", "x-content-type-options": "nosniff" });
              return res.end(wav);
            }
            if (parts[1] === "pets" && parts.length === 4 && req.method === "GET") {
              const m = /^([a-z-]+)\.png$/.exec(parts[3]);
              if (!m) throw new ApiError(404, "not-found");
              let folder;
              try { folder = decodeURIComponent(parts[2]); } catch { throw new ApiError(404, "not-found"); }
              return sendPng(customPetStrip(env, folder, m[1]));
            }
          } catch (error) {
            if (error instanceof PetError) throw new ApiError(error.status, error.message);
            throw error;
          }
        }
        if (parts[1] === "jobs" && parts.length >= 3) {
          const jobId = decodeURIComponent(parts[2]);
          const action = parts[3] ?? null;
          if (req.method === "GET" && parts.length === 3) { finish(200); return sendJson(res, 200, apiJob(ctx, jobId)); }
          if (req.method === "GET" && action === "log" && parts.length === 4) { finish(200); return sendJson(res, 200, apiJobLog(ctx, jobId, url.searchParams)); }
          if (req.method === "GET" && action === "events" && parts.length === 4) {
            const from = Number.parseInt(url.searchParams.get("from") ?? "0", 10);
            // Resolve the job before the 200 goes out, so an unknown id is a 404 and not an empty stream.
            apiJob(ctx, jobId);
            const controller = new AbortController();
            const lines = jobEventLines(ctx, jobId, { from: Number.isInteger(from) && from > 0 ? from : 0, signal: controller.signal });
            finish(200);
            return sendSse(req, res, lines, (line) => line, controller);
          }
          if (req.method === "POST" && (action === "cancel" || action === "steer") && parts.length === 4) {
            const body = await readBody(req);
            if (body.over) throw new ApiError(413, "Request body too large");
            let parsed = {};
            if (body.text.trim()) {
              try { parsed = JSON.parse(body.text); } catch { throw new ApiError(400, "The body must be JSON"); }
            }
            const result = action === "cancel" ? await apiCancel(ctx, jobId) : apiSteer(ctx, jobId, parsed);
            finish(200);
            return sendJson(res, 200, result);
          }
        }
        finish(404);
        return sendJson(res, 404, { error: "not-found" });
      }
      finish(404);
      return sendJson(res, 404, { error: "not-found" });
    } catch (error) {
      const code = error instanceof ApiError ? error.status : 500;
      finish(code);
      if (!res.headersSent) sendJson(res, code, { error: error instanceof ApiError ? error.message : "internal-error" });
      else res.end();
    } finally {
      log({ method: req.method, path: route.slice(0, 200), ...(rpcMethod ? { rpc: rpcMethod } : {}), ...(clientName ? { client: clientName } : {}), status, ms: Date.now() - started });
    }
  };

  const makeServer = (scope) => {
    const s = http.createServer((req, res) => {
      handle(req, res, scope).catch(() => {
        try { if (!res.headersSent) { res.writeHead(500); } res.end(); } catch { /* gone */ }
      });
    });
    s.headersTimeout = 30_000;
    s.requestTimeout = 0; // streams and blocking SendMessage stay open; the job's own deadline bounds them
    return s;
  };
  const server = makeServer({ kind: "loopback" });
  const extraServers = [];

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    lock.release();
    throw error.code === "EADDRINUSE" ? new ServeError("serve-port-in-use", `serve-port-in-use: 127.0.0.1:${port} is taken; pass --port or ${SERVE_PORT_ENV}`) : error;
  }
  ctx.port = server.address().port;
  // serve-bind: each extra address on the same port, after loopback has it (so --port 0 gives one port for all).
  for (const ip of bindList) {
    const extra = makeServer({ kind: "bind", ip });
    try {
      await new Promise((resolve, reject) => {
        extra.once("error", reject);
        extra.listen(ctx.port, ip, () => {
          extra.off("error", reject);
          resolve();
        });
      });
      extraServers.push(extra);
    } catch (error) {
      for (const s of [server, ...extraServers]) await new Promise((resolve) => s.close(() => resolve()));
      lock.release();
      throw new ServeError("serve-bind-unavailable", `serve-bind-unavailable: cannot listen on ${hostPort(ip, ctx.port)} (${error.code ?? error.message}); is the address on this host, and the port free there?`);
    }
  }
  const infoFile = path.join(serveDir, "serve.json");
  fs.writeFileSync(infoFile, `${JSON.stringify({ v: 1, pid: process.pid, port: ctx.port, startedAt, version, bind: bindList })}\n`, { encoding: "utf8", mode: 0o600 });

  const tick = setInterval(() => {
    try {
      for (const rec of store.all()) if (!isTerminal(rec.state)) store.refresh(rec);
      store.pump();
    } catch {
      /* the next tick retries */
    }
  }, TICK_MS);
  tick.unref?.();

  // serve-telegram and the budget guard: one look at the service every 5 s; today's spend at most once a minute.
  let costCache = { at: 0, cost: null };
  todayCost = () => {
    if (Date.now() - costCache.at >= 60_000) {
      let cost = null;
      try { cost = apiMetrics(ctx, new URLSearchParams("days=1")).total.cost; } catch { cost = null; }
      costCache = { at: Date.now(), cost };
    }
    return costCache.cost;
  };
  serviceView = () => {
    const attention = apiAttention(ctx);
    return { status: apiStatus(ctx), attention, jobs: apiJobs(ctx, new URLSearchParams("limit=200")).jobs };
  };
  const watch = setInterval(() => {
    try {
      const cfg = telegram.config();
      if (!cfg.enabled) return;
      const view = serviceView();
      const prefs = readPetPrefs(serveDir);
      const budget = prefs.budgetUsd === null ? null : budgetDecision(todayCost(), prefs.budgetUsd, new Date().toISOString().slice(0, 10));
      telegram.scan({
        jobs: view.jobs.filter((j) => j.allowed).map((j) => ({ id: j.id, status: j.status, title: j.title, kind: j.kind, notDone: j.notDone, outcome: j.summary || j.outcome?.headline || "" })),
        questions: view.attention.questions.filter((q) => q.allowed).map((q) => ({ jobId: q.jobId, questionId: q.questionId, at: q.at, title: q.title })),
        budget
      });
    } catch {
      /* the next look retries */
    }
  }, 5000);
  watch.unref?.();
  const boardTick = setInterval(() => { board.tick(); }, 2000);
  boardTick.unref?.();
  store.pump();

  let closed = false;
  close = async () => {
    if (closed) return;
    closed = true;
    clearInterval(tick);
    clearInterval(watch);
    clearInterval(boardTick);
    for (const entry of streams) entry.controller.abort();
    await Promise.all([server, ...extraServers].map((s) => new Promise((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections?.();
    })));
    // Running jobs are detached workers: they keep going, and the next start picks their tasks up again.
    try {
      if (readJson(infoFile)?.pid === process.pid) fs.rmSync(infoFile, { force: true });
    } catch {
      /* best effort */
    }
    lock.release();
  };
  return { port: ctx.port, url: `http://127.0.0.1:${ctx.port}`, bind: bindList, close, store };
}
