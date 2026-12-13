// GENERATED from core/port-kit/mcp-transport.mjs — do NOT edit here.
// Edit the canonical file, then run: node core/port-kit/sync.mjs
// SPDX-License-Identifier: AGPL-3.0-or-later
// PORT-4: a cancelled notification must bypass the workspace queue, while its old callback cannot
// reply into a reused request ID. A connection owns its controllers, writer and progress receipts.
import net from "node:net";
import { createHash, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { ProgressRegistry, isProgressToken } from "./mcp-session.mjs";

export const LIMITS = Object.freeze({ line: 262144, output: 1048576, clients: 4, requests: 4 });
const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const workspaces = new Map();
// Serialize all calls touching the same real workspace across connections (FX#2), including aliases.
export async function inWorkspace(cwd, signal, run) {
  let key = realpathSync(cwd);
  if (process.platform === "win32") key = key.toLowerCase();
  const previous = workspaces.get(key) ?? Promise.resolve();
  let release;
  const turn = new Promise(resolve => { release = resolve; });
  const tail = previous.catch(() => {}).then(() => turn);
  workspaces.set(key, tail);
  tail.finally(() => { if (workspaces.get(key) === tail) workspaces.delete(key); });
  let onAbort;
  try {
    await Promise.race([previous.catch(() => {}), new Promise((_, reject) => {
      onAbort = () => reject(signal.reason ?? new Error("Request cancelled"));
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    })]);
    signal?.throwIfAborted();
    return await run();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    release();
  }
}

export function createSession({ input, output, dispatch, sanitize, secret = null, drainOnEnd = false }) {
  let closed = false, buffer = "", authenticated = secret === null;
  const active = new Map(), pending = new Set();
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const close = () => {
    if (closed) return;
    closed = true; buffer = ""; registry.close();
    for (const owner of active.values()) owner.controller.abort(new Error("Session closed"));
    input.removeListener("data", receive);
    // A closed stdio session must release its read handle even when the caller
    // leaves stdin open. SIGTERM otherwise leaves the POSIX process alive.
    input.pause?.();
    Promise.allSettled([...pending]).then(() => resolveDone({ remaining: "" }));
  };
  const send = message => {
    if (closed || output.destroyed) return false;
    let line;
    try {
      // Redact all human/project result strings too; the transport credential is deliberately absent
      // from workers, so only this parent still knows its exact value. Protocol IDs/tokens stay opaque.
      let nodes = 0;
      const clean = (value, depth = 0) => {
        if (++nodes > 32768 || depth > 64) throw new Error("Output limit exceeded");
        if (typeof value === "string") return sanitize(value);
        if (Array.isArray(value)) return value.map(v => clean(v, depth + 1));
        if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, v]) => [sanitize(key), clean(v, depth + 1)]));
        return value;
      };
      const safe = { ...message };
      if (Object.hasOwn(safe, "result")) safe.result = clean(safe.result);
      line = JSON.stringify(safe) + "\n";
    } catch { close(); output.destroy?.(); return false; }
    if (Buffer.byteLength(line) > LIMITS.output || (output.writableLength ?? 0) + Buffer.byteLength(line) > LIMITS.output) {
      close(); output.destroy?.(); return false;
    }
    output.write(line); return true;
  };
  const registry = new ProgressRegistry({ send, sanitize });
  const fail = message => { send(rpcError(null, -32000, message)); close(); input.destroy?.(); };
  const digest = value => createHash("sha256").update(value).digest();
  const handle = msg => {
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string" ||
        (msg.id !== undefined && !isProgressToken(msg.id))) { send(rpcError(null, -32600, "Invalid request")); return; }
    if (!authenticated) {
      if (msg.method !== "reckon/authenticate" || msg.id === undefined || typeof msg.params?.token !== "string" ||
          !timingSafeEqual(digest(msg.params.token), digest(secret))) { fail("Authentication failed"); return; }
      authenticated = true; send({ jsonrpc: "2.0", id: msg.id, result: {} }); return;
    }
    if (msg.method === "notifications/cancelled" && msg.id === undefined) {
      const owner = active.get(msg.params?.requestId);
      if (owner && owner.method !== "initialize" && !owner.cancelled) {
        owner.cancelled = true; owner.receipt.cancel();
        send({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", logger: "reckon", data: "Request cancelled" } });
        owner.controller.abort(new Error("Request cancelled"));
      }
      return;
    }
    if (msg.id === undefined) return;
    const meta = msg.params?._meta;
    if (meta != null && (typeof meta !== "object" || Array.isArray(meta) ||
        Object.hasOwn(meta, "progressToken") && !isProgressToken(meta.progressToken))) {
      send(rpcError(msg.id, -32602, "Invalid progress metadata")); return;
    }
    // Keep a cancelled ID occupied until the real child has stopped; no late-finally can erase a new owner.
    if (active.has(msg.id)) { send(rpcError(null, -32600, "Active request ID")); return; }
    let receipt;
    try { receipt = registry.begin(msg.id, meta?.progressToken); }
    catch { send(rpcError(msg.id, -32000, "Active request or token limit exceeded")); return; }
    const owner = { controller: new AbortController(), receipt, method: msg.method, cancelled: false };
    active.set(msg.id, owner);
    const task = Promise.resolve().then(() => {
      owner.controller.signal.throwIfAborted();
      return dispatch(msg, { signal: owner.controller.signal, progress: receipt.progress });
    }).then(result => {
      if (!owner.cancelled) send({ jsonrpc: "2.0", id: msg.id, result });
    }, error => {
      if (!owner.cancelled) send(rpcError(msg.id, Number.isInteger(error?.code) ? error.code : -32000,
        sanitize(String(error?.message ?? "Engine failure")).slice(0, 512)));
    }).finally(() => { receipt.complete(); active.delete(msg.id); pending.delete(task); });
    pending.add(task);
  };
  function receive(chunk) {
    if (closed) return;
    buffer += chunk.toString();
    let nl;
    while (!closed && (nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1);
      if (Buffer.byteLength(line) > LIMITS.line) { fail("Input limit exceeded"); return; }
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { send(rpcError(null, -32700, "Parse error")); continue; }
      handle(msg);
    }
    if (Buffer.byteLength(buffer) > LIMITS.line) fail("Input limit exceeded");
  }
  input.setEncoding("utf8"); input.on("data", receive);
  input.on("end", () => {
    if (!drainOnEnd) close();
    else {
      if (buffer.trim()) receive("\n");
      Promise.allSettled([...pending]).then(close);
    }
  });
  input.on("error", close); output.on("error", close);
  input.on("close", () => { if (!drainOnEnd) close(); });
  return Object.freeze({ close, done });
}

// Deliberately a custom loopback NDJSON transport, not MCP Streamable HTTP.
export async function listenLoopback({ port, secret, createDispatch, sanitize }) {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535 || typeof secret !== "string" ||
      !/^[\x21-\x7e]{32,256}$/.test(secret) || new Set(secret).size < 12) throw new Error("Invalid loopback socket configuration");
  const sessions = new Set();
  const server = net.createServer(socket => {
    if (sessions.size >= LIMITS.clients) { socket.destroy(); return; }
    const session = createSession({ input: socket, output: socket, dispatch: createDispatch(), sanitize, secret });
    sessions.add(session);
    socket.setTimeout(300000, () => socket.destroy());
    session.done.finally(() => { sessions.delete(session); socket.destroy(); });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  return { host: server.address().address, port: server.address().port, close: async () => {
    for (const session of sessions) session.close();
    await Promise.all([...sessions].map(session => session.done));
    await new Promise(resolve => server.close(resolve));
  } };
}
