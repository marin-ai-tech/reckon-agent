// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.182.0 (deepseek-recipe-alignment, part 1 / D1): the model's own reasoning goes back inside the tool loop, behind
// RECKON_REASONING_PASSBACK (default off). DeepSeek's reference template renders every earlier assistant turn's
// `reasoning_content` in a thinking-mode tool loop (`drop_thinking = !renders_tool_prompt`); without it the turn is an
// empty reasoning block. The engine used to drop it on purpose. These cases drive a REAL runAgent against a scripted
// model (reasoning + tool calls every turn) and read the request bodies it sent: what the flag adds, that it is decided
// per REQUEST (a thinking-disabled request never carries reasoning), and that the history's internal field never
// reaches the wire.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runAgent, wireMessages, pairToolMessages, summarizeAndCompactHistory } from "../scripts/lib/agent.mjs";
import { thinkingFromEffort } from "../scripts/lib/llm.mjs";
import { CONFIG_SCHEMA } from "../scripts/lib/config-catalog.mjs";
import { installFetchMock, buildSseResponse, buildJsonResponse, withTempWorkspace } from "./helpers.mjs";

const THINKING_ON = { type: "enabled", reasoning_effort: "high" };
const R1 = "R1: list the workspace root first.";
const R2 = "R2: the readme names the entry point; read it.";
const R3 = "R3: enough seen, finish.";
const THREE_TURNS = [
  { reasoning: R1, calls: [{ name: "list_directory", args: { path: "." } }] },
  { reasoning: R2, calls: [{ name: "read_file", args: { path: "README.md" } }] },
  { reasoning: R3, calls: [{ name: "finish", args: { summary: "Looked around; nothing to change." } }] }
];

/** turns: { reasoning, calls } answered as one SSE chunk, or { status, body } answered as that HTTP error. */
async function drive(cwd, { turns, env = {}, thinking = THINKING_ON }) {
  fs.writeFileSync(path.join(cwd, "README.md"), "# demo\nentry: index.js\n");
  const raw = [];
  const mock = installFetchMock((url, init, index) => {
    raw.push(String(init?.body ?? ""));
    const turn = turns[index] ?? { calls: [{ name: "finish", args: { summary: "Done." } }] };
    if (Number.isFinite(turn.status)) {
      return buildJsonResponse(turn.body ?? { error: { message: "scripted rejection", type: "invalid_request_error" } }, { status: turn.status });
    }
    const delta = {
      ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
      tool_calls: turn.calls.map((c, i) => ({ index: i, id: `p${index}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }))
    };
    return buildSseResponse([{ choices: [{ delta, finish_reason: "tool_calls" }] }]);
  });
  try {
    await runAgent({
      workspaceRoot: cwd,
      jobId: "reasoning-passback",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "Look around the workspace, then finish." }
      ],
      model: "deepseek-v4-pro",
      thinking,
      write: false,
      maxIterations: 8,
      apiKey: "sk-test",
      env: { ...process.env, RECKON_PROTECT_PATHS: "", RECKON_REASONING_PASSBACK: undefined, ...env },
      onProgress: () => {}
    });
  } finally {
    mock.restore?.();
  }
  const bodies = raw.map((b) => {
    try {
      return JSON.parse(b);
    } catch {
      return null;
    }
  });
  return { raw, bodies };
}

const assistants = (body) => (body?.messages ?? []).filter((m) => m.role === "assistant");
const anyReasoning = (body) => (body?.messages ?? []).some((m) => Object.prototype.hasOwnProperty.call(m, "reasoning_content"));

function assertNoInternalField(raw) {
  for (const [i, b] of raw.entries()) assert.ok(!b.includes('"_reasoning"'), `request ${i} carries the internal field: ${b.slice(0, 400)}`);
}

test("(a) flag off (the default): no request of a 3-turn tool run carries reasoning_content, though every turn reasoned", async () => {
  await withTempWorkspace(async (cwd) => {
    const { raw, bodies } = await drive(cwd, { turns: THREE_TURNS });
    assert.ok(bodies.length >= 3, `expected the three scripted turns, got ${bodies.length} request(s)`);
    assert.equal(assistants(bodies[2]).length, 2, "the third request holds both earlier assistant turns");
    for (const [i, body] of bodies.entries()) assert.equal(anyReasoning(body), false, `request ${i} sent reasoning_content with the flag off`);
    assertNoInternalField(raw);
  });
});

test("(a2) flag explicitly off behaves exactly like unset", async () => {
  await withTempWorkspace(async (cwd) => {
    const { raw, bodies } = await drive(cwd, { turns: THREE_TURNS, env: { RECKON_REASONING_PASSBACK: "off" } });
    assert.ok(bodies.length >= 3);
    for (const body of bodies) assert.equal(anyReasoning(body), false);
    assertNoInternalField(raw);
  });
});

test("(b) flag on, thinking enabled: each request carries every earlier assistant turn's own reasoning, in order", async () => {
  await withTempWorkspace(async (cwd) => {
    const { raw, bodies } = await drive(cwd, { turns: THREE_TURNS, env: { RECKON_REASONING_PASSBACK: "on" } });
    assert.ok(bodies.length >= 3, `expected the three scripted turns, got ${bodies.length} request(s)`);
    assert.equal(bodies[0].thinking?.type, "enabled");
    assert.equal(assistants(bodies[0]).length, 0, "the first request has no assistant turn yet");
    const second = assistants(bodies[1]);
    assert.equal(second.length, 1);
    assert.equal(second[0].reasoning_content, R1);
    assert.equal(second[0].tool_calls?.[0]?.id, "p0-0", "the reasoning rides on the turn that produced it");
    const third = assistants(bodies[2]);
    assert.deepEqual(third.map((m) => m.reasoning_content), [R1, R2]);
    assert.deepEqual(third.map((m) => m.tool_calls?.[0]?.id), ["p0-0", "p1-0"]);
    // nothing else gained the field
    for (const body of bodies) {
      for (const m of body.messages) if (m.role !== "assistant") assert.equal("reasoning_content" in m, false, `${m.role} message carries reasoning_content`);
    }
    assertNoInternalField(raw);
  });
});

test("(c) flag on but the run is thinking-disabled (--effort low): no request carries reasoning_content", async () => {
  await withTempWorkspace(async (cwd) => {
    const low = thinkingFromEffort("low");
    assert.deepEqual(low, { type: "disabled" }, "--effort low is the thinking-disabled run");
    const { raw, bodies } = await drive(cwd, { turns: THREE_TURNS, thinking: low, env: { RECKON_REASONING_PASSBACK: "on" } });
    assert.ok(bodies.length >= 3);
    for (const [i, body] of bodies.entries()) {
      assert.equal(body.thinking?.type, "disabled");
      assert.equal(anyReasoning(body), false, `request ${i} is thinking-disabled and still sent reasoning_content`);
    }
    assertNoInternalField(raw);
  });
});

test("(c2) decided per REQUEST: after a 400 the thinking-off retry carries no reasoning, though the history kept the earlier turn's", async () => {
  await withTempWorkspace(async (cwd) => {
    const { raw, bodies } = await drive(cwd, {
      turns: [THREE_TURNS[0], { status: 400 }, THREE_TURNS[1], THREE_TURNS[2]],
      env: { RECKON_REASONING_PASSBACK: "on" }
    });
    assert.ok(bodies.length >= 4, `expected 4 requests, got ${bodies.length}`);
    // the rejected request was thinking-enabled and carried turn 1's reasoning
    assert.equal(bodies[1].thinking?.type, "enabled");
    assert.deepEqual(assistants(bodies[1]).map((m) => m.reasoning_content), [R1]);
    // the retry is thinking-disabled: the same history, without reasoning
    assert.equal(bodies[2].thinking?.type, "disabled");
    assert.equal(assistants(bodies[2])[0]?.tool_calls?.[0]?.id, "p0-0", "the retry resends turn 1");
    assert.equal(anyReasoning(bodies[2]), false, "a thinking-disabled request carried reasoning_content");
    // the 400 latched thinking off, so every later request is disabled and carries none either
    for (const body of bodies.slice(3)) {
      assert.equal(body.thinking?.type, "disabled");
      assert.equal(anyReasoning(body), false);
    }
    assertNoInternalField(raw);
  });
});

test("(d) the internal field never reaches the wire, flag on or off, thinking on or off", async () => {
  for (const [flag, thinking] of [["on", THINKING_ON], ["on", { type: "disabled" }], ["off", THINKING_ON]]) {
    await withTempWorkspace(async (cwd) => {
      const { raw } = await drive(cwd, { turns: THREE_TURNS, thinking, env: { RECKON_REASONING_PASSBACK: flag } });
      assert.ok(raw.length >= 3);
      assertNoInternalField(raw);
    });
  }
});

// ── (e) the pure mapping ────────────────────────────────────────────────────────────────────────────────────────
function history() {
  return [
    { role: "system", content: "s" },
    { role: "user", content: "task" },
    { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "list_directory", arguments: "{}" } }], _reasoning: "first thought" },
    { role: "tool", tool_call_id: "a", content: "[]" },
    { role: "assistant", content: "no thought this turn" },
    { role: "assistant", content: "empty thought", _reasoning: "" },
    { role: "assistant", content: "stale wire field", reasoning_content: "should never be resent" }
  ];
}

test("(e1) wireMessages on x thinking on: only an assistant with _reasoning gains reasoning_content; _reasoning is stripped", () => {
  const input = history();
  const out = wireMessages(input, { passback: true, thinkingEnabled: true });
  assert.equal(out.length, input.length);
  assert.equal(out[2].reasoning_content, "first thought");
  assert.equal("_reasoning" in out[2], false);
  assert.deepEqual(out[2].tool_calls, input[2].tool_calls);
  assert.equal(out[2].content, "");
  assert.equal("reasoning_content" in out[4], false, "a message without reasoning gains nothing");
  assert.equal("reasoning_content" in out[5], false, "an empty thought is not sent");
  assert.equal("_reasoning" in out[5], false);
  assert.equal("reasoning_content" in out[6], false, "only _reasoning feeds the wire field");
  for (const m of out) assert.equal("_reasoning" in m, false);
});

test("(e2) wireMessages on x thinking off, off x on, off x off, and no options: no reasoning_content, no _reasoning", () => {
  for (const opts of [{ passback: true, thinkingEnabled: false }, { passback: false, thinkingEnabled: true }, { passback: false, thinkingEnabled: false }, undefined]) {
    const out = wireMessages(history(), opts);
    for (const m of out) {
      assert.equal("reasoning_content" in m, false, `${JSON.stringify(opts)}: ${JSON.stringify(m)}`);
      assert.equal("_reasoning" in m, false, `${JSON.stringify(opts)}: ${JSON.stringify(m)}`);
    }
  }
});

test("(e3) wireMessages is pure: the input is not mutated, untouched messages are the same objects", () => {
  for (const opts of [{ passback: true, thinkingEnabled: true }, { passback: false, thinkingEnabled: false }]) {
    const input = history();
    const snapshot = structuredClone(input);
    const out = wireMessages(input, opts);
    assert.deepEqual(input, snapshot, "the history must keep its _reasoning for the next request");
    assert.notEqual(out, input, "a new array");
    for (const i of [0, 1, 3, 4]) assert.equal(out[i], input[i], `message ${i} has neither field and passes through as the same object`);
    for (const i of [2, 5, 6]) assert.notEqual(out[i], input[i], `message ${i} is copied, not edited`);
  }
  assert.deepEqual(wireMessages([], { passback: true, thinkingEnabled: true }), []);
});

// ── tool calls and their results stay paired ────────────────────────────────────────────────────────────────────
// Field, an epic item's exit check (2026-12-22): one 400 about reasoning_content, then four about tool_call until the
// budget was gone. A turn of two failing calls tripped the retry-loop note on its first call, the note went between
// the two results, and DeepSeek refuses such a history on every later request, thinking or not.
const unpairedReason = (messages) => {
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m.role === "tool" && !(messages[i - 1]?.role === "tool" || messages[i - 1]?.tool_calls?.length)) return `tool message ${i} answers no call`;
    if (m.role !== "assistant" || !m.tool_calls?.length) continue;
    const ids = messages.slice(i + 1, i + 1 + m.tool_calls.length).map((r) => (r.role === "tool" ? r.tool_call_id : null));
    if (m.tool_calls.some((c) => !ids.includes(c.id))) return `insufficient tool messages following tool_calls message ${i}`;
  }
  return null;
};

test("pairToolMessages: a note between results moves after them, a call without a result gets one, an orphan result goes", () => {
  const call = (id) => ({ id, type: "function", function: { name: "read_file", arguments: "{}" } });
  const paired = [{ role: "user", content: "task" }, { role: "assistant", content: "", tool_calls: [call("a"), call("b")] },
    { role: "tool", tool_call_id: "a", content: "A" }, { role: "tool", tool_call_id: "b", content: "B" }, { role: "user", content: "note" }];
  assert.equal(pairToolMessages(paired), paired, "a paired history is the same array");
  const out = pairToolMessages([paired[0], paired[1], paired[2], paired[4], paired[3], { role: "tool", tool_call_id: "zz", content: "orphan" },
    { role: "assistant", content: "", tool_calls: [call("c")] }, { role: "user", content: "later" }]);
  assert.deepEqual(out.map((m) => m.tool_call_id ?? m.content), ["task", "", "a", "b", "note", "", "c", "later"]);
  assert.match(out[6].content, /no result was recorded/);
  assert.equal(unpairedReason(out), null);
});

test("a retry-loop note inside a turn of two calls, then a reasoning_content 400: every request stays paired and the run finishes", async () => {
  await withTempWorkspace(async (cwd) => {
    const missing = { name: "read_file", args: { path: "missing.txt" } };
    const bodies = [];
    let rejected = 0;
    const mock = installFetchMock((url, init, index) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      bodies.push(body);
      const problem = unpairedReason(body.messages ?? []);
      if (problem) return buildJsonResponse({ error: { message: `An assistant message with 'tool_calls' must be followed by tool messages: ${problem}`, type: "invalid_request_error" } }, { status: 400 });
      if (index === 2) {
        rejected += 1;
        return buildJsonResponse({ error: { message: "The `reasoning_content` in the thinking mode must be passed back to the API.", type: "invalid_request_error" } }, { status: 400 });
      }
      const calls = index < 2 ? [missing, missing] : [{ name: "finish", args: { summary: "missing.txt does not exist." } }];
      const delta = { reasoning_content: `thought ${index}`, tool_calls: calls.map((c, i) => ({ index: i, id: `t${index}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) };
      return buildSseResponse([{ choices: [{ delta, finish_reason: "tool_calls" }] }]);
    });
    let result;
    try {
      result = await runAgent({
        workspaceRoot: cwd,
        jobId: "tool-pairing",
        initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "Read missing.txt, then finish." }],
        model: "deepseek-v4-flash",
        thinking: THINKING_ON,
        write: false,
        maxIterations: 8,
        apiKey: "sk-test",
        env: { ...process.env, RECKON_PROTECT_PATHS: "", RECKON_REASONING_PASSBACK: undefined, RECKON_TOOL_ERROR_LIMIT: "3" },
        onProgress: () => {}
      });
    } finally {
      mock.restore?.();
    }
    assert.equal(rejected, 1, "the scripted reasoning_content 400 was sent once");
    assert.ok(bodies[2].messages.some((m) => m.role === "user" && /RETRY LOOP/.test(m.content)), "the retry-loop note fired inside the second turn");
    for (const [i, body] of bodies.entries()) assert.equal(unpairedReason(body.messages), null, `request ${i}`);
    assert.equal(bodies[3].thinking?.type, "disabled", "the retry after the 400 runs thinking-off");
    assert.equal(unpairedReason(result.messages), null, "the journal itself is paired, not only the wire");
    assert.ok(result.messages.some((m) => m.tool_calls?.some((c) => c.function.name === "finish")), "the run reached finish");
  });
});

test("compaction: a compacted turn loses its _reasoning and the digest does not resurrect it", async () => {
  await withTempWorkspace(async (cwd) => {
    const secret = "PRIVATE-CHAIN-OF-THOUGHT";
    const messages = [
      { role: "system", content: "s" },
      { role: "user", content: "task" },
      { role: "assistant", content: "turn one notes", tool_calls: [{ id: "c1", type: "function", function: { name: "list_directory", arguments: "{}" } }], _reasoning: `${secret} one` },
      { role: "tool", tool_call_id: "c1", content: "x".repeat(500) },
      { role: "assistant", content: "turn two notes", tool_calls: [{ id: "c2", type: "function", function: { name: "list_directory", arguments: "{}" } }], _reasoning: `${secret} two` },
      { role: "tool", tool_call_id: "c2", content: "y".repeat(500) },
      { role: "assistant", content: "recent", tool_calls: [{ id: "c3", type: "function", function: { name: "list_directory", arguments: "{}" } }], _reasoning: "kept thought" },
      { role: "tool", tool_call_id: "c3", content: "z" }
    ];
    const saved = [];
    const res = summarizeAndCompactHistory(messages, {
      prefixBoundary: 1,
      keepRecentMsgs: 2,
      triggerBytes: 10,
      recover: { workspaceRoot: cwd, onSaved: (rel) => saved.push(rel) }
    });
    assert.equal(res.compacted, true);
    const text = JSON.stringify(messages);
    assert.ok(!text.includes(secret), `compacted reasoning survived: ${text.slice(0, 600)}`);
    assert.equal(messages.filter((m) => m._reasoning).length, 1, "only the kept recent turn still has its reasoning");
    assert.equal(messages.find((m) => m._reasoning)._reasoning, "kept thought");
    for (const rel of saved) {
      const seg = fs.readFileSync(path.join(cwd, rel), "utf8");
      assert.ok(!seg.includes(secret), "the recovery segment must not carry the reasoning either");
    }
    // and the wire view of the compacted history is still well-formed
    const wire = wireMessages(messages, { passback: true, thinkingEnabled: true });
    assert.deepEqual(wire.filter((m) => m.reasoning_content).map((m) => m.reasoning_content), ["kept thought"]);
  });
});

test("(f) the flag is catalogued: enum off|on, default off, core, operator-only", () => {
  const entry = CONFIG_SCHEMA.find((e) => e.name === "RECKON_REASONING_PASSBACK");
  assert.ok(entry, "RECKON_REASONING_PASSBACK must be in config-catalog.mjs");
  assert.equal(entry.type, "enum");
  assert.deepEqual(entry.values, ["off", "on"]);
  assert.equal(entry.default, "off");
  assert.equal(entry.group, "core");
  assert.equal(entry.autoMode, "operator-only");
  assert.match(entry.purpose, /reasoning_content/);
  assert.match(entry.purpose, /v3\.182\.0/);
});
