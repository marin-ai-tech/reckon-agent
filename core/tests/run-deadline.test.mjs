// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { withRunDeadline, armRunDeadline, remainingRunTime } from "../scripts/lib/run-deadline.mjs";
import { chatCompletion, streamChatCompletion } from "../scripts/lib/llm.mjs";

test("an expired clock refuses both actual transports before dispatch; a separate scope is unaffected", async () => {
  const before = globalThis.fetch; let requests = 0;
  globalThis.fetch = async () => { requests++; return { ok: true, json: async () => ({ choices: [] }), body: { cancel: async () => {} } }; };
  try {
    for (const call of [chatCompletion, streamChatCompletion]) await assert.rejects(withRunDeadline(Date.now() - 1, () => call({ apiKey: "fixture" })), /Whole-run time limit reached/);
    assert.equal(requests, 0);
    await chatCompletion({ apiKey: "fixture" }); assert.equal(requests, 1);
    await Promise.all([
      withRunDeadline(Date.now() - 1, async () => { await new Promise(r => setTimeout(r, 5)); assert.equal(remainingRunTime(), 0); }),
      withRunDeadline(null, async () => { assert.equal(remainingRunTime(), Infinity); await chatCompletion({ apiKey: "fixture" }); })
    ]);
    assert.equal(requests, 2);
  } finally { globalThis.fetch = before; }
});

test("a nested child cannot extend or disable its parent's clock", async () => {
  await withRunDeadline(Date.now() + 1000, async () => {
    const before = remainingRunTime();
    await withRunDeadline(Date.now() + 100000, () => assert.ok(remainingRunTime() <= before));
    armRunDeadline(null); assert.ok(remainingRunTime() <= before);
    armRunDeadline(Date.now() - 1); assert.equal(remainingRunTime(), 0);
  });
  assert.equal(remainingRunTime(), Infinity);
});

test("an HTTP retry cannot dispatch after the whole-run deadline, even though its first attempt had time", async () => {
  const before = globalThis.fetch; let requests = 0;
  globalThis.fetch = async () => {
    requests++; armRunDeadline(Date.now() - 1);
    return { status: 503, headers: { get: () => null }, body: { cancel: async () => {} } };
  };
  try {
    await assert.rejects(withRunDeadline(Date.now() + 10000, () => chatCompletion({ apiKey: "fixture" })), /Whole-run time limit reached/);
    assert.equal(requests, 1);
  } finally { globalThis.fetch = before; }
});

test("a request's actual abort signal is bounded by the shared deadline", async () => {
  const before = globalThis.fetch;
  globalThis.fetch = async (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    const keepAlive = setTimeout(resolve, 1000); signal.addEventListener("abort", () => clearTimeout(keepAlive), { once: true });
  });
  try {
    const started = Date.now();
    await assert.rejects(withRunDeadline(Date.now() + 40, () => chatCompletion({ apiKey: "fixture", timeoutMs: 50000 })), { name: "TimeoutError" });
    assert.ok(Date.now() - started < 1000);
  } finally { globalThis.fetch = before; }
});
