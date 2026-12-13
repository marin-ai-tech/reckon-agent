// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const RECKON_PLUGIN_ROOT = PLUGIN_ROOT;

export function reckonModule(relative) {
  return path.join(PLUGIN_ROOT, "scripts", "lib", relative);
}

export function makeTempDir(prefix = "reckon-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function withTempPluginData(fn) {
  const dir = makeTempDir();
  const previousPluginData = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = dir;
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      if (previousPluginData === undefined) {
        delete process.env.CLAUDE_PLUGIN_DATA;
      } else {
        process.env.CLAUDE_PLUGIN_DATA = previousPluginData;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    });
}

// v3.187.0 (chat-polish, TEST-1): the workspace helper also owns the child homes childEnv made for it (and for any
// path inside it): they are removed after `fn` settles - resolved or rejected - with the same retries as the workspace.
export function withTempWorkspace(fn) {
  const dir = makeTempDir("reckon-ws-");
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(async () => {
      await removeWithRetry(dir, "withTempWorkspace");
      for (const [owner, rec] of [...TEST_HOMES]) {
        if (owner !== dir && !isInside(owner, dir)) continue;
        TEST_HOMES.delete(owner);
        await removeOwnedHome(rec, "withTempWorkspace (child home)");
      }
    });
}

async function removeWithRetry(dir, who) {
  const rm = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  try {
    rm();
  } catch {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      rm();
    } catch {
      process.stderr.write(`${who}: left behind ${dir}\n`);
    }
  }
}

// ── v3.187.0 (chat-polish, TEST-1): hermetic timing and child homes ─────────────────────────────────────────────────
// Field: the full runs of v3.181.0-v3.185.0 each lost one or more timing tests that pass alone (CHANGELOG 125/155/187,
// BACKLOG 364/457-458), and idea-e2e S1 left a PowerShell cache file in the workspace because childEnv pointed the
// child's home at it (BACKLOG 257-260). RECKON_TEST_TIME_SCALE stretches TEST-side wait upper bounds only (poll limits,
// waitFor bounds, node test timeouts, runCompanion timeouts at the inventoried sites); it never reaches an engine
// child (childEnv strips it) and never scales a product deadline, a product --timeout-ms, a pool timeout, a gate step
// timeout or the 15 s cancel promise.
export const TIME_SCALE_MIN = 1;
export const TIME_SCALE_MAX = 10;

// A finite number clamped to [1, 10]; unset, blank, non-numeric, NaN and Infinity are "not given" (null), never 0.
function parseTimeScale(raw) {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (text === "") return null;
  const n = Number(text);
  if (!Number.isFinite(n)) return null;
  return Math.min(TIME_SCALE_MAX, Math.max(TIME_SCALE_MIN, n));
}

export function testTimeScale(env = process.env) {
  return parseTimeScale(env?.RECKON_TEST_TIME_SCALE) ?? 1;
}

// idea-e2e only: a valid RECKON_E2E_TIME_SCALE wins, else a valid RECKON_TEST_TIME_SCALE, else the v3.184.0 default 3.
// The two never multiply.
export function e2eTimeScale(env = process.env) {
  return parseTimeScale(env?.RECKON_E2E_TIME_SCALE) ?? parseTimeScale(env?.RECKON_TEST_TIME_SCALE) ?? 3;
}

/** A test-side wait upper bound in ms, stretched by RECKON_TEST_TIME_SCALE. Never pass it a product deadline. */
export function scaled(ms, env = process.env) {
  return Math.round(ms * testTimeScale(env));
}

const TEST_HOME_PREFIX = "reckon-home-";
const TEST_HOMES = new Map(); // owner (a workspace path) -> { path, real, dev, ino } of the child home made for it

const norm = (p) => {
  const abs = path.resolve(p);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
};

function isInside(child, parent) {
  const rel = path.relative(norm(parent), norm(child));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** True only for a direct reckon-home-* child of the OS temp dir: the one shape cleanup may remove recursively. */
export function isOwnedTestHome(dir) {
  if (typeof dir !== "string" || dir === "" || !path.isAbsolute(dir)) return false;
  const abs = path.resolve(dir);
  return norm(path.dirname(abs)) === norm(os.tmpdir()) && path.basename(abs).startsWith(TEST_HOME_PREFIX);
}

function makeWritable(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, ".reckon-write-probe");
  fs.writeFileSync(probe, "ok", "utf8");
  fs.rmSync(probe, { force: true });
}

/**
 * The child home for workspace `ws`, made once per workspace: a fresh reckon-home-* under the OS temp dir (never the
 * workspace, never the real profile, never an existing cache) with AppData/Roaming, AppData/Local and .cache created
 * and checked writable. On Windows os.tmpdir() normally lies under the user's profile; its fresh child is still a
 * test-owned directory.
 */
export function testHomeFor(ws) {
  const key = path.resolve(ws);
  const known = TEST_HOMES.get(key);
  if (known) {
    // v3.187.0 (correction round 2): reused only while it is still the very directory made here; a path that became a
    // link, a junction or another directory is never handed out again - a fresh home is made instead.
    if (sameIdentity(plainDirIdentity(known.path), known)) return known.path;
    TEST_HOMES.delete(key);
    dropAlias(known.path);
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), TEST_HOME_PREFIX));
  for (const sub of [path.join("AppData", "Roaming"), path.join("AppData", "Local"), ".cache"]) makeWritable(path.join(home, sub));
  const id = plainDirIdentity(home);
  if (!id || !isOwnedTestHome(home)) throw new Error(`testHomeFor: ${home} is not a plain test-owned temp directory`);
  TEST_HOMES.set(key, { path: home, ...id });
  return home;
}

// ── v3.187.0 (chat-polish, TEST-1, correction round 2): a home is trusted by what it IS, not by its name ─────────────
// Field: the lead's fixture replaced a generated home by a Windows junction to another directory and got it back as
// HOME, and an explicit `{ home: ws }` passed because the workspace itself lies under the temp dir (the original
// PowerShell-cache dirty-worktree bug, BACKLOG 257-260, through the side door). So a home is checked at use AND at
// cleanup: a plain directory (lstat, never followed) whose real path and file identity are the ones recorded when it
// was made; cleanup walks without following any link or junction and never touches a link's target.
const realOf = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};
const samePath = (a, b) => norm(a) === norm(b);

/** { real, dev, ino } of a plain directory (not a link or junction, no alias in its last component), else null. */
function plainDirIdentity(p) {
  if (typeof p !== "string" || p === "") return null;
  const abs = path.resolve(p);
  let st;
  try {
    st = fs.lstatSync(abs, { bigint: true });
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return null;
  const real = realOf(abs);
  const parentReal = realOf(path.dirname(abs));
  if (!real || !parentReal || !samePath(real, path.join(parentReal, path.basename(abs)))) return null;
  return { real, dev: st.dev, ino: st.ino };
}

function sameIdentity(a, b) {
  return Boolean(a && b) && samePath(a.real, b.real) && a.dev === b.dev && a.ino === b.ino;
}

// A link or junction standing where a home was is removed as a link only (its target is never entered); a real
// directory that replaced it is not ours and stays.
function dropAlias(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return;
  }
  if (!st.isSymbolicLink()) return;
  try {
    fs.unlinkSync(p);
  } catch {
    try {
      fs.rmdirSync(p);
    } catch {
      // left as is: never a recursive removal through a link
    }
  }
}

/** Recursive removal that never follows a link or junction: a link met anywhere is unlinked as a link. */
function removeTreeNoFollow(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch (err) {
    if (err?.code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink()) {
    try {
      fs.unlinkSync(p);
    } catch {
      fs.rmdirSync(p);
    }
    return;
  }
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(p)) removeTreeNoFollow(path.join(p, name));
    fs.rmdirSync(p);
    return;
  }
  try {
    fs.unlinkSync(p);
  } catch (err) {
    if (err?.code === "ENOENT") return;
    if (err?.code !== "EPERM" && err?.code !== "EACCES") throw err;
    fs.chmodSync(p, 0o666);
    fs.unlinkSync(p);
  }
}

/** Removes a home recorded by testHomeFor only if it still is that directory; otherwise only an alias link goes. */
function removeOwnedHomeSync(rec) {
  if (!rec || !isOwnedTestHome(rec.path)) return "not owned";
  if (!sameIdentity(plainDirIdentity(rec.path), rec)) {
    dropAlias(rec.path);
    return fs.existsSync(rec.path) ? "changed" : "gone";
  }
  removeTreeNoFollow(rec.path);
  return "removed";
}

async function removeOwnedHome(rec, who) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const how = removeOwnedHomeSync(rec);
      if (how === "changed") process.stderr.write(`${who}: left behind ${rec.path} (it is no longer the directory made for the test)\n`);
      return;
    } catch {
      if (attempt >= 10) {
        process.stderr.write(`${who}: left behind ${rec.path}\n`);
        return;
      }
      await new Promise((r) => setTimeout(r, attempt === 9 ? 2000 : 250));
    }
  }
}

/** Why `home` cannot be an explicit fixture home for workspace `ws`, or null. Judged on given AND real paths. */
function fixtureHomeProblem(home, ws) {
  if (typeof home !== "string" || home === "" || !path.isAbsolute(home)) return "not an absolute path";
  const id = plainDirIdentity(home);
  if (!id) return "not an existing plain directory (a link, a junction or an alias is refused)";
  const tmpReal = realOf(os.tmpdir()) ?? path.resolve(os.tmpdir());
  if (!isInside(home, os.tmpdir()) || !isInside(id.real, tmpReal)) return "not inside the temp dir";
  const wsAbs = path.resolve(ws);
  const wsReal = realOf(wsAbs) ?? wsAbs;
  for (const h of [path.resolve(home), id.real]) {
    for (const w of [wsAbs, wsReal]) {
      if (samePath(h, w) || isInside(h, w) || isInside(w, h)) return "the workspace, inside it or an ancestor of it";
    }
  }
  return null;
}

// Best-effort sweep for a childEnv built outside withTempWorkspace: only owned, identity-verified homes, nothing else.
process.on("exit", () => {
  for (const rec of TEST_HOMES.values()) {
    try {
      removeOwnedHomeSync(rec);
    } catch {
      // best-effort at exit
    }
  }
});

export function buildJsonResponse(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) }
  });
}

export function buildSseResponse(events) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const event of events) {
        const payload = typeof event === "string" ? event : JSON.stringify(event);
        controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  });
}

export function installFetchMock(impl) {
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const result = await impl(url, init, calls.length);
    calls.push({ url: String(url), init, returned: result });
    return result;
  };
  return {
    calls,
    restore() {
      globalThis.fetch = previous;
    }
  };
}

export function setEnv(name, value) {
  const previous = process.env[name];
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
  return () => {
    if (previous === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = previous;
    }
  };
}
const COMPANION = path.join(PLUGIN_ROOT, "scripts", "reckon-companion.mjs");

// A local SSE server standing in for the provider: every chat completion answers with the given body.
// What the companion SENT is kept, so the test reads the prompt the model got.
export async function withModelServer(answer, fn, { connectionClose = false } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    // Contract fixtures measure exact dispatch accounting; a reused loopback socket can fail between SSE calls
    // under Node 24. Opt in per fixture, never by changing product networking or hiding lost-response charges.
    if (connectionClose) res.setHeader("Connection", "close");
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ url: req.url, body });
      if (!/chat\/completions/.test(req.url ?? "")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not here" }));
        return;
      }
      const payload = typeof answer === "function" ? answer(body, seen.length) : answer;
      // Owned protocol barriers may hold one fixture reply while the test reads
      // independent product state. Ordinary synchronous fixtures keep their path.
      const send = (payload) => {
      if (res.destroyed || res.writableEnded) return;
      // v3.176.0: `{ status, body }` answers with that HTTP status and a JSON body (a 402 balance refusal, a 429) instead of a stream.
      if (payload && !Array.isArray(payload) && Number.isFinite(payload.status)) {
        res.writeHead(payload.status, { "content-type": "application/json" });
        res.end(JSON.stringify(payload.body ?? {}));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const ev of payload) res.write(`data: ${JSON.stringify(ev)}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      };
      if (payload && typeof payload.then === "function") payload.then(send, () => {
        if (!res.destroyed && !res.writableEnded) { res.writeHead(500); res.end("fixture-reply-error"); }
      });
      else send(payload);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, seen);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

// The companion is spawned ASYNCHRONOUSLY: a spawnSync would block this process's event loop, and the mock
// server above lives on it — the child would connect to a server that never answers.
// On timeout: kill the child AND wait for close before resolving; mark timedOut so tests fail clearly.
export function runCompanion(args, { cwd, env, timeout = 240_000, launch = spawn, terminate = terminateProcessTree }) {
  return new Promise((resolve) => {
    const child = launch(process.execPath, [COMPANION, ...args], { cwd, env, windowsHide: true, detached: process.platform !== "win32" });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    // Decoded as streams, not chunk by chunk: a multi-byte character split across two chunks (the log's arrows,
    // guillemets and Cyrillic) would otherwise land as two replacement characters and fail an exact match.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    let escalation;
    const timer = setTimeout(() => {
      timedOut = true;
      try { terminate(child.pid); } catch { child.kill("SIGKILL"); }
      escalation = setTimeout(() => { try { process.kill(process.platform === "win32" ? child.pid : -child.pid,"SIGKILL"); } catch { /* already stopped */ } },500);
      escalation.unref?.();
    }, timeout);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      clearTimeout(escalation);
      resolve({ status, signal, stdout, stderr, timedOut });
    });
  });
}

// v3.187.0 (chat-polish, TEST-1): the child's home is a test-owned temp home (testHomeFor), no longer the workspace,
// and it is assigned AFTER `...extra`, as is the removal of the test-only scale flags - so an extra cannot bring the
// workspace, the real profile or RECKON_TEST_TIME_SCALE back into an engine child. A test that needs another home
// passes `{ home }`, which must itself be a temporary fixture under the OS temp dir (its creator owns its cleanup).
// v3.187.0 (correction round 2): "under the temp dir" alone let `{ home: ws }` through - the workspace is under it too.
// The explicit home must be an existing plain directory (no link/junction) strictly inside the real temp dir and
// neither the workspace, inside it nor an ancestor of it, on the given and the real paths (fixtureHomeProblem).
export function childEnv(ws, base, extra = {}, { home = null, quietProjectTests = true } = {}) {
  if (home !== null) {
    const why = fixtureHomeProblem(home, ws);
    if (why) throw new Error(`childEnv: home must be a temporary fixture under ${os.tmpdir()} outside the workspace (${why}), got ${home}`);
  }
  const env = {
    PATH: process.env.PATH,
    Path: process.env.Path,
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot,
    CLAUDE_PLUGIN_DATA: path.join(ws, ".plugin-data"),
    RECKON_API_KEY: "sk-test",
    RECKON_BASE_URL: base,
    RECKON_SEMANTIC_CLASSIFY: "0",
    RECKON_MEMORY: "0",
    ...extra
  };
  delete env.RECKON_TEST_TIME_SCALE;
  delete env.RECKON_E2E_TIME_SCALE;
  // TEST-3 (post-3.195.0): synthetic project gates need no second Node worker/console per tiny test file.
  // Only fixture CHILDREN get this option; the canonical suite keeps per-file process isolation and literal argv.
  // An explicit fixture NODE_OPTIONS wins. Older Node versions without either option keep their native behavior.
  if (quietProjectTests && process.platform === "win32" && !Object.hasOwn(extra, "NODE_OPTIONS")) {
    const flag = ["--test-isolation", "--experimental-test-isolation"].find(name => process.allowedNodeEnvironmentFlags.has(name));
    if (flag) env.NODE_OPTIONS = `${flag}=none`;
  }
  const h = home ?? testHomeFor(ws);
  env.HOME = h;
  env.USERPROFILE = h;
  env.APPDATA = path.join(h, "AppData", "Roaming");
  env.LOCALAPPDATA = path.join(h, "AppData", "Local");
  env.XDG_CACHE_HOME = path.join(h, ".cache");
  return env;
}

// v3.178.0 (agent-event-stream): tiny JSON-Schema subset for the agent-event contract tests.
// No dependency: only the keywords the schema uses (type, enum, const, required, properties,
// additionalProperties, items, oneOf, minimum, minLength, and since v3.187.0 maxLength). Returns an array of error strings.
export function validateAgainstSchema(schema, value, path = "") {
  const errors = [];
  const here = path || "$";

  if (!schema || typeof schema !== "object") {
    return errors;
  }

  if (Object.prototype.hasOwnProperty.call(schema, "const") && value !== schema.const) {
    errors.push(`${here}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
    return errors;
  }

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${here}: value ${JSON.stringify(value)} not in enum`);
    return errors;
  }

  if (schema.oneOf) {
    const matches = [];
    for (let i = 0; i < schema.oneOf.length; i += 1) {
      const branchErrors = validateAgainstSchema(schema.oneOf[i], value, `${here}/oneOf/${i}`);
      if (branchErrors.length === 0) {
        matches.push(i);
      }
    }
    if (matches.length !== 1) {
      errors.push(`${here}: oneOf matched ${matches.length} branches (want 1)`);
    }
    return errors;
  }

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = types.some((t) => {
      if (t === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
      if (t === "array") return Array.isArray(value);
      if (t === "integer") return typeof value === "number" && Number.isInteger(value);
      if (t === "number") return typeof value === "number" && Number.isFinite(value);
      if (t === "string") return typeof value === "string";
      if (t === "boolean") return typeof value === "boolean";
      if (t === "null") return value === null;
      return false;
    });
    if (!ok) {
      errors.push(`${here}: expected type ${types.join("|")}, got ${Array.isArray(value) ? "array" : value === null ? "null" : typeof value}`);
      return errors;
    }
  }

  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) {
    errors.push(`${here}: ${value} < minimum ${schema.minimum}`);
  }

  if (typeof value === "string" && schema.minLength !== undefined && value.length < schema.minLength) {
    errors.push(`${here}: length ${value.length} < minLength ${schema.minLength}`);
  }

  // v3.187.0 (chat-polish, IDE-4): question.answered.answer is bounded at 4000 characters; without this keyword the
  // bound in the schema would be decoration the contract tests never check.
  if (typeof value === "string" && schema.maxLength !== undefined && value.length > schema.maxLength) {
    errors.push(`${here}: length ${value.length} > maxLength ${schema.maxLength}`);
  }

  if (Array.isArray(value) && schema.items) {
    value.forEach((item, i) => {
      errors.push(...validateAgainstSchema(schema.items, item, `${here}/${i}`));
    });
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value) && schema.properties) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
          errors.push(`${here}: missing required property "${key}"`);
        }
      }
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        errors.push(...validateAgainstSchema(child, value[key], `${here}/${key}`));
      }
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties));
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) {
          errors.push(`${here}: additional property "${key}" not allowed`);
        }
      }
    }
  }

  return errors;
}
