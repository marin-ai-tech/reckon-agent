// SPDX-License-Identifier: AGPL-3.0-or-later
// PORT-4 baseline: token0 emitted nothing; other tokens received an object and null total.
import test from "node:test";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { ProgressRegistry, progressEmitter } from "../port-kit/mcp-session.mjs";
import { makeProgressSender, runMcpServer } from "../scripts/lib/mcp-server.mjs";
import { setEnv, withTempWorkspace } from "./helpers.mjs";

const registry = (out, extra = {}) => new ProgressRegistry({
  send: message => out.push(message), sanitize: text => text.replaceAll("fixture-secret", "[redacted]"), intervalMs: 0, ...extra
});

test("MCP progress: zero and empty tokens carry numeric increasing bounded values with no invented total", () => {
  for (const token of [0, "", 1, "one"]) {
    const out = [], owner = registry(out).begin("id", token);
    owner.progress({ message: "start fixture-secret", total: null, logBody: "never forward" });
    owner.progress({ message: "x".repeat(900) });
    assert.equal(out.length, 2);
    assert.deepEqual(out.map(message => message.params.progress), [1, 2]);
    assert.ok(out.every(message => message.params.progressToken === token && !Object.hasOwn(message.params, "total")));
    assert.ok(!JSON.stringify(out).includes("fixture-secret"));
    assert.ok(!JSON.stringify(out).includes("logBody"));
    assert.equal(out[1].params.message.length, 256);
    assert.equal(owner.progress({ message: "   ", event: { type: "plan.updated", steps: [] } }), false);
    assert.equal(out.length, 2, "typed-only/blank progress is not a sentence");
    owner.complete();
    assert.equal(owner.progress("late"), false);
  }
});

test("MCP progress: exact owner receipts fence ID/token reuse and isolated cancellation", () => {
  const out = [], current = registry(out), old = current.begin(1, "shared");
  old.progress("old"); old.complete();
  const next = current.begin(1, "shared"), other = current.begin("other", "other");
  assert.equal(old.progress("stale"), false);
  assert.equal(old.cancel(), false);
  assert.equal(current.activeCount, 2);
  next.progress("current"); next.cancel(); other.progress("other");
  assert.deepEqual(out.map(message => message.params.message), ["old", "current", "other"]);
  other.complete();
  assert.equal(current.activeCount, 0);
});

test("MCP progress: rate bounds do not invent percentages, revive closed work or forward reasoning", () => {
  let time = 0;
  const out = [], current = registry(out, { clock: () => time, intervalMs: 100 }), owner = current.begin("a", 0);
  owner.progress("first"); owner.progress("fast"); time = 99; owner.progress("still fast");
  time = 100; owner.progress("later");
  assert.deepEqual(out.map(message => message.params.progress), [1, 4]);
  time = 200;
  assert.equal(owner.progress({ message: "reasoning", event: { type: "message", kind: "thought", text: "private" } }), false);
  current.close(); time = 300;
  assert.equal(owner.progress("closed"), false);
  assert.equal(current.activeCount, 0);
  assert.equal(out.length, 2);
  assert.throws(() => current.begin("resurrect", 0), /Session closed/);
});

test("MCP progress: unavailable tokens, duplicate owners and invalid bounds cannot dispatch or claim progress", () => {
  const out = [], current = registry(out), noToken = current.begin("none");
  assert.equal(noToken.progress("none"), false);
  const owner = current.begin("a", "t");
  assert.throws(() => current.begin("a", "new"));
  assert.throws(() => current.begin("new", "t"));
  assert.throws(() => current.begin({}, "new"));
  assert.throws(() => current.begin("new", Number.NaN));
  assert.throws(() => current.begin("new", Number.MAX_SAFE_INTEGER + 1));
  assert.throws(() => current.begin("new", "x".repeat(129)));
  const third = current.begin("third", "third"), fourth = current.begin("fourth", "fourth");
  assert.throws(() => current.begin("fifth", "fifth"), /Active request limit/);
  assert.throws(() => progressEmitter({ token: 0, isActive: () => true, send: () => {}, sanitize: text => text, intervalMs: -1 }));
  owner.cancel(); noToken.complete(); third.complete(); fourth.complete();
  assert.equal(current.activeCount, 0);
  assert.equal(out.length, 0);
});

test("MCP progress: session writer is captured and the lifetime event cap bounds dispatch", () => {
  const original = [], other = [];
  const options = { send: message => original.push(message), sanitize: text => text, intervalMs: 0 };
  const current = new ProgressRegistry(options);
  options.send = message => other.push(message);
  current.begin("one", "one").progress("kept by original session");
  assert.equal(original.length, 1); assert.equal(other.length, 0);
  let sent = 0;
  // A trusted transport can shorten its allowance but cannot lift the hard ceiling.
  const opts = { token: 0, isActive: () => true, send: () => { sent++; }, sanitize: text => text, intervalMs: 0, maxEvents: 3 };
  const emit = progressEmitter(opts);
  for (let i = 0; i < 5; i++) emit("bounded");
  assert.equal(sent, 3);
  assert.throws(() => progressEmitter({ ...opts, maxEvents: 1000001 }), /event bound/);
});

test("actual engine sender retains zero, redacts before truncating, shares its counter and fences late callbacks", async () => {
  const key = "opaque-fixture-" + "q".repeat(180), restore = setEnv("RECKON_API_KEY", key);
  try {
    const owner = { progressToken: 0 }, pending = new Map([["request", owner]]), out = [];
    const send = message => out.push(message), emit = makeProgressSender("request", pending, send);
    emit({ message: "x".repeat(200) + key, logBody: key });
    await new Promise(resolve => setTimeout(resolve, 120));
    makeProgressSender("request", pending, send)({ message: "next" });
    assert.deepEqual(out.map(message => message.params.progress), [1, 2]);
    assert.ok(out.every(message => message.params.progressToken === 0));
    assert.ok(!JSON.stringify(out).includes(key.slice(0, 30)), "a clipped opaque credential prefix cannot survive");
    pending.delete("request"); pending.set("request", { progressToken: 0 });
    await new Promise(resolve => setTimeout(resolve, 120)); // A missing owner fence must not hide behind rate limiting.
    assert.equal(emit({ message: "late from old owner" }), false);
    assert.equal(out.length, 2);
    makeProgressSender("request", pending, send)({ message: "new owner" });
    assert.equal(out.length, 3);
    assert.equal(out[2].params.message, "new owner");
  } finally { restore(); }
});

async function drive(workspace, meta) {
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "reckon_task", arguments: { prompt: "Describe the project", cwd: workspace, write: false, tier: "quick" }, _meta: meta } }
  ].map(value => JSON.stringify(value) + "\n");
  const output = []; let calls = 0;
  await runMcpServer({ executeTaskRun: async request => {
    calls++; request.onProgress({ message: "Reading project" });
    return { exitStatus: 0, summary: "Observed", payload: { gate: null, editsApplied: 0, touchedFiles: [], diskChangedFiles: [] } };
  } }, { stdin: Readable.from(lines), stdout: new Writable({ write(chunk, _encoding, done) { output.push(String(chunk)); done(); } }) });
  return { calls, messages: output.join("").trim().split("\n").map(line => JSON.parse(line)) };
}

test("actual MCP entry validates progress metadata before execution and emits a valid token0 notification", async () => {
  await withTempWorkspace(async workspace => {
    for (const meta of [[], { progressToken: null }, { progressToken: {} }, { progressToken: 1.5 }, { progressToken: Number.MAX_SAFE_INTEGER + 1 }, { progressToken: "x".repeat(129) }]) {
      const result = await drive(workspace, meta);
      assert.equal(result.calls, 0);
      assert.equal(result.messages.at(-1).error.code, -32602);
      assert.equal(result.messages.at(-1).error.message, "Invalid progress metadata");
    }
    const result = await drive(workspace, { progressToken: 0 });
    assert.equal(result.calls, 1);
    const progress = result.messages.filter(message => message.method === "notifications/progress");
    assert.ok(progress.length >= 1);
    assert.equal(progress[0].params.progressToken, 0);
    assert.equal(typeof progress[0].params.progress, "number");
    assert.equal(Object.hasOwn(progress[0].params, "total"), false);
    assert.equal(result.messages.at(-1).id, 2);
  });
});
