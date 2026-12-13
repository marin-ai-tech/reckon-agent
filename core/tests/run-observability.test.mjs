// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-2/10/11: actual stream/agent/tool boundaries, with local fixtures and no paid requests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runAgent, compactResumeHistory, _internals } from "../scripts/lib/agent.mjs";
import { discloseContinuity } from "../scripts/lib/run-continuity.mjs";
import { distillOutput } from "../scripts/lib/output-distill.mjs";
import { apiHttpError, safeApiErrorDetail, explicitlyRequestedRepetition, repeatedPassage, repetitionRecoveryState } from "../scripts/lib/provider-response-guard.mjs";
import { chatCompletion, streamChatCompletion } from "../scripts/lib/llm.mjs";
import { createRunBudget, runWithBudget } from "../scripts/lib/run-cost-budget.mjs";
import { BackgroundPool } from "../scripts/lib/background-tasks.mjs";
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";
import { withTempWorkspace, installFetchMock, buildJsonResponse, buildSseResponse, setEnv } from "./helpers.mjs";

const passage = "The requested project overview must preserve the human language and permissions while describing the actual source files and their documented behavior. ";
const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
const finish = [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "done", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "Обзор подготовлен по исходным файлам без изменений." }) } }] }, finish_reason: "tool_calls" }] }, { usage }];
const replyOptions = { model: "deepseek-v4-pro", messages: [{ role: "user", content: "Объясни проект по-русски без правок файлов и запуска тестов." }], apiKey: "sk-test", maxRetries: 0 };

test("continuity: fresh/full/compacted counts and complete recovery are truthful", () => withTempWorkspace(async cwd => {
  const messages = [{ role: "system", content: "immutable" }, { role: "user", content: "Русский. Без правок." }, { role: "assistant", content: "read", tool_calls: [{ function: { name: "read_file", arguments: "{}" } }] }, { role: "tool", content: "original evidence", tool_call_id: "r" }];
  const original = JSON.stringify(messages), logs = [];
  assert.equal(discloseContinuity(messages, messages, { onProgress: p => logs.push(p.message) }).mode, "fresh");
  const full = [messages[0], messages[1], { role: "assistant", content: "plain" }];
  compactResumeHistory(full, { workspaceRoot: cwd, onProgress: p => logs.push(p.message) });
  assert.ok(logs.includes("continuity: full replay"));
  const compacted = compactResumeHistory(messages, { workspaceRoot: cwd, onProgress: p => logs.push(p.message) });
  assert.equal(compacted.length, 3);
  assert.match(logs.at(-1), /continuity: compacted; dropped 1 message\(s\); recoverable at \.reckon\/compaction\//);
  const rel = logs.at(-1).split("recoverable at ")[1];
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, rel), "utf8")).messages, messages);
  assert.equal(JSON.stringify(messages), original);
  // Native agent startup on a resume must not clear the recovery it is about to use.
  const mock = installFetchMock(() => buildSseResponse(finish));
  try { await runAgent({ workspaceRoot: cwd, initialMessages: compacted, model: "deepseek-v4-pro", apiKey: "sk-test", write: false, resume: true, maxIterations: 3, env: { ...process.env, RECKON_MEMORY: "0" }, onProgress: () => {} }); }
  finally { mock.restore(); }
  assert.ok(fs.existsSync(path.join(cwd, rel)));
}));

test("continuity: failure, oversize, disabled recovery and zero dropped-but-transformed turns", () => withTempWorkspace(cwd => {
  const old = [{ role: "assistant", content: " x ", reasoning: "historical" }], replay = [{ role: "assistant", content: "x" }];
  for (const options of [{ fsImpl: { realpathSync() { throw new Error("unwritable"); } } }, { recoveryEnabled: false }]) {
    const r = discloseContinuity(old, replay, { workspaceRoot: cwd, resume: true, ...options });
    assert.equal(r.mode, "compacted"); assert.equal(r.dropped, 0); assert.equal(r.recovery, null); assert.match(r.message, /recovery unavailable/);
  }
  const r = discloseContinuity([{ role: "tool", content: "x".repeat(530000) }], [], { workspaceRoot: cwd, resume: true });
  assert.equal(r.recovery, null);
  const capped = compactResumeHistory([{ role: "system", content: "authority" }, { role: "user", content: "old".repeat(100) }, { role: "user", content: "latest" }], { maxChars: 10 });
  assert.deepEqual(capped.map(m => m.content), ["authority", "latest"]);
}));

test("continuity: archive masks values before JSON encoding and refuses linked stores", () => withTempWorkspace(cwd => {
  const secret = 'multiline-key\nwith-"quotes"-12345';
  const old = [{ role: "tool", content: "actual output " + secret }];
  const r = discloseContinuity(old, [], { workspaceRoot: cwd, resume: true, env: { SERVICE_SECRET: secret } });
  assert.ok(r.recovery);
  const recorded = JSON.parse(fs.readFileSync(path.join(cwd, r.recovery), "utf8"));
  assert.equal(recorded.messages[0].content, "actual output ***REDACTED***"); assert.equal(old[0].content, "actual output " + secret);
  const other = path.join(cwd, "another-owned-scope"), linked = path.join(cwd, "linked-project"); fs.mkdirSync(other); fs.mkdirSync(linked); fs.mkdirSync(path.join(linked, ".reckon"));
  fs.symlinkSync(other, path.join(linked, ".reckon", "compaction"), "junction");
  assert.equal(discloseContinuity(old, [], { workspaceRoot: linked, resume: true }).recovery, null);
  assert.deepEqual(fs.readdirSync(other), []);
}));

test("API failures: actual authority, fixed causes and no credential/query/body in either transport", async () => {
  assert.equal(safeApiErrorDetail(JSON.stringify({ error: { message: "Thinking mode does not support this tool_choice; credential=do-not-echo" } })), "Thinking mode does not support this tool_choice");
  assert.equal(safeApiErrorDetail(JSON.stringify({ error: { message: "credential=do-not-echo", param: "thinking" } })), "Rejected parameter: thinking");
  assert.equal(safeApiErrorDetail(JSON.stringify({ error: { message: "thinking is enabled; credential=do-not-echo" } })), null);
  assert.equal(apiHttpError("https://user:pass@alternate.example/v1?secret=query", 402), "API error from alternate.example: HTTP 402 (insufficient balance)");
  assert.equal(apiHttpError("https://api.deepseek.com/v1", 401), "API error from api.deepseek.com: HTTP 401 (unauthorized)");
  for (const call of [chatCompletion, streamChatCompletion]) {
    const mock = installFetchMock(() => buildJsonResponse({ error: { message: "arbitrary-password", param: "not-a-safe-param" } }, { status: 402 }));
    try { await assert.rejects(call({ ...replyOptions, baseUrl: "https://user:pass@alternate.example/v1?secret=query" }), error => {
      assert.match(error.message, /alternate.example.*402/); assert.doesNotMatch(JSON.stringify({ message: error.message, body: error.body }), /user:pass|secret=query|arbitrary-password/); return true;
    }); } finally { mock.restore(); }
  }
});

test("repetition: prose guard is bounded, explicit EN/RU and structured payloads stay intact", () => {
  const r = repeatedPassage(passage.repeat(6)); assert.ok(r?.detected); assert.equal(r.content, passage); assert.equal(r.copies, 6);
  for (const s of ["hello ".repeat(100), "```js\n" + passage.repeat(6), "Example:\n```js\n" + passage.repeat(6), JSON.stringify({ text: passage.repeat(6) }), "ordinary short prose"]) assert.equal(repeatedPassage(s), null);
  for (const s of ["Repeat the passage 6 times", "Повтори предложение 6 раз", "Повторяй строку три раза"]) assert.equal(explicitlyRequestedRepetition(s), true, s);
  assert.equal(explicitlyRequestedRepetition("Please explain without repeating an unrelated test"), false);
  const budget = {}; assert.equal(repetitionRecoveryState(budget), repetitionRecoveryState(budget)); assert.notEqual(repetitionRecoveryState({}), repetitionRecoveryState({}));
});

test("repetition: content/reasoning cancels a live reader and drops pending tool calls", async () => {
  for (const channel of ["content", "reasoning_content"]) {
    let cancelled = false;
    const mock = installFetchMock(() => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ choices: [{ delta: { [channel]: passage.repeat(6), tool_calls: [{ index: 0, id: "bad", type: "function", function: { name: "write_file", arguments: '{"path":"bad.txt"}' } }] } }] }) + "\n\n"));
    }, cancel() { cancelled = true; } }), { headers: { "content-type": "text/event-stream" } }));
    try { const r = await streamChatCompletion(replyOptions); assert.equal(r.repetition.detected, true); assert.deepEqual(r.message.tool_calls ?? [], []); assert.equal(cancelled, true); }
    finally { mock.restore(); }
  }
});

for (const recover of [true, false]) test(`agent repetition: ${recover ? "one recovery succeeds" : "second recurrence stops, no third dispatch or write"}`, () => withTempWorkspace(async cwd => {
  const seen = [], logs = [];
  const mock = installFetchMock((url, init, index) => {
    seen.push(JSON.parse(init.body));
    return buildSseResponse(recover && index > 0 ? finish : [{ choices: [{ delta: { content: passage.repeat(6), tool_calls: [{ index: 0, id: "bad", type: "function", function: { name: "write_file", arguments: '{"path":"bad.txt","content":"bad"}' } }] } }] }]);
  });
  try {
    const r = await runAgent({ ...replyOptions, workspaceRoot: cwd, initialMessages: replyOptions.messages, write: false, maxIterations: 4, env: { ...process.env, RECKON_MEMORY: "0" }, onProgress: p => logs.push(p.message) });
    assert.equal(seen.length, 2); assert.equal(fs.existsSync(path.join(cwd, "bad.txt")), false);
    assert.ok(seen[1].messages.some(m => m.content === replyOptions.messages[0].content));
    assert.ok(seen[1].messages.some(m => m.content.includes("Preserve the human's exact language, constraints, permissions and acceptance criteria")));
    assert.equal(logs.filter(m => m === "Repeated model output interrupted; retrying once").length, 1);
    if (!recover) { assert.equal(r.stopReason, "repeated-output"); assert.equal(r.finished, false); const verdict = buildRunVerdict({ stopReason: r.stopReason }); assert.equal(verdict.done, false); assert.ok(verdict.reasons.some(row => row.code === "provider-error")); }
    else assert.equal(r.finished, true);
  } finally { mock.restore(); }
}));

test("cost cap blocks repetition recovery when the interrupted stream has unknown usage", () => withTempWorkspace(async cwd => {
  const logs = [];
  const mock = installFetchMock(() => buildSseResponse([{ choices: [{ delta: { content: passage.repeat(6) } }] }]));
  try {
    const budget = createRunBudget({ capUsd: 1, env: {} });
    const r = await runWithBudget(budget, () => runAgent({ ...replyOptions, workspaceRoot: cwd, initialMessages: replyOptions.messages, write: false, maxIterations: 4, env: { ...process.env, RECKON_MEMORY: "0" }, onProgress: p => logs.push(p.message) }));
    assert.equal(mock.calls.length, 1); assert.equal(r.stopReason, "cost-unknown");
    assert.ok(!logs.includes("Repeated model output interrupted; retrying once"));
  } finally { mock.restore(); }
}));

test("iteration exhaustion cannot turn repetition recovery into an unbounded final summary", () => withTempWorkspace(async cwd => {
  const mock = installFetchMock(() => buildSseResponse([{ choices: [{ delta: { content: passage.repeat(6) } }] }]));
  try {
    const r = await runAgent({ ...replyOptions, workspaceRoot: cwd, initialMessages: replyOptions.messages, write: false, maxIterations: 1, env: { ...process.env, RECKON_MEMORY: "0" }, onProgress: () => {} });
    assert.equal(mock.calls.length, 1); assert.equal(r.stopReason, "repeated-output");
  } finally { mock.restore(); }
}));

test("explicit repeat requests and structured tool arguments are preserved on the wire", async () => {
  for (const options of [{ humanTask: "Повтори этот абзац 6 раз" }, { responseFormat: { type: "json_object" } }]) {
    const text = passage.repeat(6), mock = installFetchMock(() => buildSseResponse([{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }]));
    try { const r = await streamChatCompletion({ ...replyOptions, ...options }); assert.equal(r.message.content, text); assert.equal(r.repetition, undefined); }
    finally { mock.restore(); }
  }
  const args = JSON.stringify({ content: passage.repeat(6) }), mock = installFetchMock(() => buildSseResponse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "w", type: "function", function: { name: "write_file", arguments: args } }] }, finish_reason: "tool_calls" }] }]));
  try { const r = await streamChatCompletion(replyOptions); assert.equal(r.message.tool_calls[0].function.arguments, args); assert.equal(r.repetition, undefined); }
  finally { mock.restore(); }
});

test("one recovery allowance is shared by actual child loops in the same run budget", () => withTempWorkspace(async cwd => {
  const logs = [], budget = createRunBudget({ env: {} });
  const mock = installFetchMock((url, init, index) => buildSseResponse(index === 1 ? finish : [{ choices: [{ delta: { content: passage.repeat(6) } }] }]));
  const options = { ...replyOptions, workspaceRoot: cwd, initialMessages: replyOptions.messages, write: false, maxIterations: 4, env: { ...process.env, RECKON_MEMORY: "0" }, onProgress: p => logs.push(p.message) };
  try {
    await runWithBudget(budget, async () => { assert.equal((await runAgent(options)).finished, true); assert.equal((await runAgent({ ...options, resume: true })).stopReason, "repeated-output"); });
    assert.equal(mock.calls.length, 3); assert.equal(logs.filter(m => m === "Repeated model output interrupted; retrying once").length, 1);
  } finally { mock.restore(); }
}));

for (const write of [false, true]) test(`repetition in the final ${write ? "verification" : "summary"} phase stops without an extra dispatch`, () => withTempWorkspace(async cwd => {
  const mock = installFetchMock((url, init, index) => buildSseResponse(index === 0 ? [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "work", type: "function", function: { name: write ? "write_file" : "list_directory", arguments: JSON.stringify(write ? { path: "output.txt", content: "requested output" } : { path: "." }) } }] }, finish_reason: "tool_calls" }] }] : [{ choices: [{ delta: { content: passage.repeat(6) } }] }]));
  try {
    const r = await runAgent({ ...replyOptions, workspaceRoot: cwd, initialMessages: [{ role: "user", content: write ? "Create output.txt with the requested text." : "Inspect the project." }], write, maxIterations: 1, plan: false, env: { ...process.env, RECKON_MEMORY: "0", RECKON_PLAN: "0" }, onProgress: () => {} });
    assert.equal(mock.calls.length, 2); assert.equal(r.stopReason, "repeated-output");
  } finally { mock.restore(); }
}));

const tap = Array.from({ length: 300 }, (_, i) => `# Subtest: check ${i}\nok ${i + 1} - check ${i}\n  ---\n  duration_ms: 0.1\n  ...`).join("\n") + "\n# tests 300\n# suites 0\n# pass 298\n# fail 0\n# cancelled 0\n# skipped 2\n# todo 0\n# duration_ms 300\n";
const formats = [
  ["node --test", tap, ["# tests 300", "# pass 298", "# skipped 2", "# duration_ms 300"]],
  ["pytest -v", "test.py::a PASSED\n".repeat(700) + "UserWarning: retained warning\n================ 700 passed, 2 skipped, 1 warning in 1.20s ================", ["700 passed, 2 skipped", "UserWarning: retained warning"]],
  ["npm ci", "reify download progress\n".repeat(700) + "npm WARN deprecated retained\nadded 400 packages, and audited 401 packages in 2s\n2 vulnerabilities (1 low, 1 high)", ["added 400 packages", "audited 401 packages", "npm WARN deprecated retained", "2 vulnerabilities"]],
  ["git status", 'On branch main\nChanges not staged for commit:\n' + '  (use "git add" to update)\n'.repeat(700) + "\tmodified:   source/file with spaces.js\nUntracked files:\n\tnew-file.js", ["M source/file with spaces.js", "new-file.js", "On branch main"]],
  ["git diff --stat", " file.js | 700 " + "+".repeat(10000) + "\n 1 file changed, 700 insertions(+)\n", ["file.js | 700", "1 file changed, 700 insertions(+)"]]
];
for (const [command, raw, required] of formats) test(`GREEN ${command} retains exact evidence and the real spill locator`, () => {
  const out = distillOutput(raw, { command, exitCode: 0, limit: 1000, note: "saved output: spill-123" });
  assert.match(out, /^\[GREEN /); assert.ok(out.length <= 1000); for (const text of required) assert.ok(out.includes(text), text); assert.ok(out.includes("saved output: spill-123"));
  for (const exitCode of [null, 1, undefined]) assert.doesNotMatch(distillOutput(raw, { command, exitCode, limit: 1000 }), /^\[GREEN /);
  assert.doesNotMatch(distillOutput(raw + "\nERROR: diagnostic remains\n", { command, exitCode: 0, limit: 1000 }), /^\[GREEN /);
});

test("GREEN controls: unknown/compound/malformed counters remain on the existing renderer", () => {
  for (const command of ["unrecognized runner", "node --test && echo green"]) assert.doesNotMatch(distillOutput(tap, { command, exitCode: 0, limit: 1000 }), /^\[GREEN /);
  assert.doesNotMatch(distillOutput(tap.replace("# pass 298", "# pass 297"), { command: "node --test", exitCode: 0, limit: 1000 }), /^\[GREEN /);
  assert.doesNotMatch(distillOutput(tap, { command: "node --test", exitCode: 0, limit: 50 }), /^\[GREEN /);
});

test("unknown status retains measured TAP totals without claiming GREEN", () => {
  const result = distillOutput(tap, { command: "node --test", limit: 8000 });
  assert.ok(result.includes("# tests 300")); assert.ok(result.includes("# pass 298")); assert.ok(result.includes("# skipped 2")); assert.doesNotMatch(result, /^\[GREEN /);
});

test("native foreground/background wiring uses measured status and accounts real savings", () => withTempWorkspace(async cwd => {
  const restoreContext = setEnv("NODE_TEST_CONTEXT", undefined);
  try {
  fs.writeFileSync(path.join(cwd, "checks.mjs"), 'import test from "node:test"; for(let i=0;i<300;i++) test("actual native check "+i,()=>{});');
  const ctx = { workspaceRoot: cwd, write: true, allowOutbound: false, protectedPaths: [], createdFiles: new Set(), touchedFiles: new Set(), commandEvidence: { entries: [] }, onProgress: () => {} };
  const command = "node --test --test-reporter=tap checks.mjs";
  const fg = await _internals.executeRunCommand({ command }, ctx);
  assert.equal(fg.exit_code, 0); assert.ok(ctx.savedDistillChars > 0, JSON.stringify(fg)); assert.match(fg.stdout, /^\[GREEN node TAP summary\]/); assert.ok(fg.stdout.includes("# pass 300"));
  const pool = new BackgroundPool({ cwd, hardCapMs: 10000, onEvent: () => {} }); ctx.backgroundPool = pool;
  try {
    const start = await _internals.executeRunCommand({ command, background: true }, ctx);
    const before = ctx.savedDistillChars;
    const done = await _internals.TOOL_HANDLERS.get("background_wait")({ task_id: start.task_id, timeout_seconds: 5 }, ctx);
    assert.equal(done.exit_code, 0); assert.ok(done.stdout.includes("# pass 300"));
    const full = await _internals.TOOL_HANDLERS.get("background_output")({ task_id: start.task_id, tail_lines: 3000 }, ctx);
    assert.match(full.stdout, /^\[GREEN node TAP summary\]/); assert.ok(ctx.savedDistillChars > before);
  } finally { pool.reapAll({ silent: true }); }
  } finally { restoreContext(); }
}));
