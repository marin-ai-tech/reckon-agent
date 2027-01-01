// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_MODEL,
  PRO_MODEL,
  BETA_BASE_URL,
  apiKeyProblem,
  chatCompletion,
  getApiKey,
  getBaseUrl,
  resolveModel,
  resolveRuntime,
  thinkingFromEffort,
  readOnlyEffortDefault,
  describeRuntime,
  normalizeReasoningEffort,
  extractReasoningSections,
  mergeUsage,
  strictToolsEnabled,
  ReckonError,
  getStreamIdleMs,
  iterateSseLines
} from "../scripts/lib/llm.mjs";
import { createRunBudget, runWithBudget } from "../scripts/lib/run-cost-budget.mjs";
import { startServe } from "../scripts/lib/serve-server.mjs";
import { setEnv } from "./helpers.mjs";
import { ReadableStream } from "node:stream/web";

test("models: V4 identifiers", async () => {
  assert.equal(DEFAULT_MODEL, "deepseek-v4-flash");
  assert.equal(PRO_MODEL, "deepseek-v4-pro");
  // v3.232.0 (provider-adapters): the Qwen models on Alibaba Cloud Model Studio take `enable_thinking`, not DeepSeek's
  // `thinking` object, and no forced tool while thinking; DeepSeek and any other endpoint get the body unchanged.
  const { providerDialect, adaptRequestBody, chatCompletion } = await import("../scripts/lib/llm.mjs");
  const qwen = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";
  assert.deepEqual([providerDialect(qwen), providerDialect("https://ws1.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1"), providerDialect("https://api.deepseek.com"), providerDialect("https://openrouter.ai/api/v1"), providerDialect("not a url")], ["dashscope", "dashscope", "deepseek", "openai", "openai"]);
  const deepseekBody = { model: "deepseek-v4-pro", messages: [{ role: "user", content: "x" }], thinking: { type: "enabled", reasoning_effort: "high" }, tool_choice: { type: "function", function: { name: "edit_file" } }, user_id: "u" };
  assert.equal(adaptRequestBody(deepseekBody, "https://api.deepseek.com"), deepseekBody, "DeepSeek's own dialect is untouched");
  const on = adaptRequestBody({ ...deepseekBody, messages: [{ role: "user", content: "x" }, { role: "assistant", content: "{", prefix: true }] }, qwen);
  assert.deepEqual(on, { model: "deepseek-v4-pro", messages: [{ role: "user", content: "x" }, { role: "assistant", content: "{", partial: true }], enable_thinking: true });
  assert.deepEqual(adaptRequestBody({ model: "qwen3.8-flash", messages: [], thinking: { type: "disabled" }, tool_choice: { type: "function", function: { name: "f" } } }, qwen), { model: "qwen3.8-flash", messages: [], enable_thinking: false, tool_choice: { type: "function", function: { name: "f" } } }, "off is sent explicitly; a forced tool stays when not thinking");
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await chatCompletion({ apiKey: "sk-test", baseUrl: qwen, model: "qwen4-max", messages: [{ role: "user", content: "hi" }], thinking: { type: "disabled" } });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(sent[0].url, `${qwen}/chat/completions`);
  assert.equal(sent[0].body.enable_thinking, false);
  assert.ok(!("thinking" in sent[0].body) && !("user_id" in sent[0].body), "the wire body carries the Qwen dialect only");
  // Field (the first comparison): a helper call names no model; on DashScope it took deepseek-v4-flash and got 404.
  const { defaultModelFor, ReckonError: RE } = await import("../scripts/lib/llm.mjs");
  assert.equal(defaultModelFor("https://api.deepseek.com", {}), DEFAULT_MODEL);
  assert.equal(defaultModelFor("https://proxy.local/v1", {}), DEFAULT_MODEL, "another endpoint keeps the engine's helper model");
  assert.equal(defaultModelFor(qwen, { RECKON_AUX_MODEL: " qwen3.8-flash " }), "qwen3.8-flash");
  assert.throws(() => defaultModelFor(qwen, {}), (e) => e instanceof RE && /RECKON_AUX_MODEL/.test(e.message));
  const restoreAux = setEnv("RECKON_AUX_MODEL", "qwen3.8-flash");
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await chatCompletion({ apiKey: "sk-test", baseUrl: qwen, messages: [{ role: "user", content: "classify" }], thinking: { type: "disabled" } });
  } finally {
    globalThis.fetch = realFetch;
    restoreAux();
  }
  assert.equal(sent.at(-1).body.model, "qwen3.8-flash", "a helper call on DashScope goes to the helper model the provider serves");
});

test("getApiKey: returns null when unset", () => {
  const restore = setEnv("RECKON_API_KEY", undefined);
  try {
    assert.equal(getApiKey(), null);
  } finally {
    restore();
  }
});

test("getApiKey: trims surrounding whitespace, and text that cannot be a key is refused before any request", async () => {
  const restore = setEnv("RECKON_API_KEY", "  sk-abc  ");
  try {
    assert.equal(getApiKey(), "sk-abc");
    assert.equal(apiKeyProblem("sk-abc"), null);
    // Found in a live run: the clipboard held a sentence, and the run ended as a request of unknown cost.
    const wrong = "\u0412\u043e\u0442 key";
    const budget = createRunBudget({ capUsd: 1 });
    await assert.rejects(runWithBudget(budget, () => chatCompletion({ apiKey: wrong, messages: [{ role: "user", content: "x" }] })), (e) => e.code === "api-key-invalid" && !e.message.includes(wrong));
    assert.deepEqual([budget.calls, budget.stopped], [0, null], "a wrong key is not a request of unknown cost");
    await assert.rejects(startServe({ env: { RECKON_API_KEY: wrong }, stateRoot: "/nonexistent/reckon" }), { code: "api-key-invalid" });
  } finally {
    restore();
  }
});

test("getBaseUrl: defaults to api.deepseek.com", () => {
  const restoreUrl = setEnv("RECKON_BASE_URL", undefined);
  const restoreStrict = setEnv("RECKON_STRICT_TOOLS", undefined);
  try {
    assert.equal(getBaseUrl(), "https://api.deepseek.com");
  } finally {
    restoreStrict();
    restoreUrl();
  }
});

test("getBaseUrl: strips trailing slash", () => {
  const restore = setEnv("RECKON_BASE_URL", "https://example.com/v1/");
  try {
    assert.equal(getBaseUrl(), "https://example.com/v1");
  } finally {
    restore();
  }
});

test("getBaseUrl: strict tools switch to beta endpoint when no explicit base", () => {
  const restoreUrl = setEnv("RECKON_BASE_URL", undefined);
  const restoreStrict = setEnv("RECKON_STRICT_TOOLS", "1");
  try {
    assert.equal(strictToolsEnabled(), true);
    assert.equal(getBaseUrl(), BETA_BASE_URL);
  } finally {
    restoreStrict();
    restoreUrl();
  }
});

test("getBaseUrl: explicit RECKON_BASE_URL wins over strict tools", () => {
  const restoreUrl = setEnv("RECKON_BASE_URL", "https://proxy.local");
  const restoreStrict = setEnv("RECKON_STRICT_TOOLS", "1");
  try {
    assert.equal(getBaseUrl(), "https://proxy.local");
  } finally {
    restoreStrict();
    restoreUrl();
  }
});

test("resolveModel: defaults to v4-flash when null/empty", () => {
  assert.equal(resolveModel(null), DEFAULT_MODEL);
  assert.equal(resolveModel(""), DEFAULT_MODEL);
  assert.equal(resolveModel("   "), DEFAULT_MODEL);
});

test("resolveModel: maps aliases including legacy ids", () => {
  assert.equal(resolveModel("flash"), DEFAULT_MODEL);
  assert.equal(resolveModel("v4"), DEFAULT_MODEL);
  assert.equal(resolveModel("PRO"), PRO_MODEL);
  assert.equal(resolveModel("v4-pro"), PRO_MODEL);
  assert.equal(resolveModel("chat"), DEFAULT_MODEL);
  assert.equal(resolveModel("deepseek-chat"), DEFAULT_MODEL);
  assert.equal(resolveModel("reasoner"), DEFAULT_MODEL);
  assert.equal(resolveModel("deepseek-reasoner"), DEFAULT_MODEL);
  assert.equal(resolveModel("r1"), DEFAULT_MODEL);
  assert.equal(resolveModel("spark"), DEFAULT_MODEL);
});

test("resolveModel: passes unknown name through verbatim", () => {
  assert.equal(resolveModel("custom-finetune-2"), "custom-finetune-2");
});

test("normalizeReasoningEffort: accepts valid values, rejects unknown", () => {
  for (const value of ["none", "minimal", "low", "medium", "high", "xhigh"]) {
    assert.equal(normalizeReasoningEffort(value), value);
  }
  assert.equal(normalizeReasoningEffort("HIGH"), "high");
  assert.equal(normalizeReasoningEffort(null), null);
  assert.equal(normalizeReasoningEffort(""), null);
  assert.throws(() => normalizeReasoningEffort("ultra"), /Unsupported reasoning effort/);
});

test("readOnlyEffortDefault: cheaper default for read-only without --effort (FEEDBACK DC4)", () => {
  assert.equal(readOnlyEffortDefault({ write: false, explicitEffort: null }, {}), "low", "RO + no effort -> cheap");
  assert.equal(readOnlyEffortDefault({ write: true, explicitEffort: null }, {}), null, "write task unaffected");
  assert.equal(readOnlyEffortDefault({ write: false, explicitEffort: "high" }, {}), null, "explicit --effort wins");
  assert.equal(readOnlyEffortDefault({ write: false, explicitEffort: "" }, {}), "low", "blank effort -> cheap");
  assert.equal(readOnlyEffortDefault({ write: false, explicitEffort: null }, { RECKON_RO_EFFORT: "high" }), "high", "env override");
  assert.equal(readOnlyEffortDefault({ write: false, explicitEffort: null }, { RECKON_RO_EFFORT: "off" }), null, "env 'off' restores engine default");
});

test("thinkingFromEffort: maps CLI levels onto the V4 thinking parameter", () => {
  assert.equal(thinkingFromEffort(null), null);
  assert.deepEqual(thinkingFromEffort("none"), { type: "disabled" });
  assert.deepEqual(thinkingFromEffort("minimal"), { type: "disabled" });
  assert.deepEqual(thinkingFromEffort("low"), { type: "disabled" });
  assert.deepEqual(thinkingFromEffort("medium"), { type: "enabled", reasoning_effort: "high" });
  assert.deepEqual(thinkingFromEffort("high"), { type: "enabled", reasoning_effort: "high" });
  assert.deepEqual(thinkingFromEffort("xhigh"), { type: "enabled", reasoning_effort: "max" });
});

test("resolveRuntime: defaults to flash + thinking high", () => {
  assert.deepEqual(resolveRuntime(null), {
    model: DEFAULT_MODEL,
    thinking: { type: "enabled", reasoning_effort: "high" }
  });
});

test("resolveRuntime: explicit effort overrides everything", () => {
  assert.deepEqual(resolveRuntime("chat", "xhigh"), {
    model: DEFAULT_MODEL,
    thinking: { type: "enabled", reasoning_effort: "max" }
  });
  assert.deepEqual(resolveRuntime("pro", "none"), {
    model: PRO_MODEL,
    thinking: { type: "disabled" }
  });
});

test("resolveRuntime: alias thinking hints apply when no effort given", () => {
  // legacy "chat"/"spark" meant non-thinking
  assert.deepEqual(resolveRuntime("chat"), { model: DEFAULT_MODEL, thinking: { type: "disabled" } });
  assert.deepEqual(resolveRuntime("spark"), { model: DEFAULT_MODEL, thinking: { type: "disabled" } });
  // legacy "reasoner"/"r1" meant thinking enabled
  assert.deepEqual(resolveRuntime("r1"), {
    model: DEFAULT_MODEL,
    thinking: { type: "enabled", reasoning_effort: "high" }
  });
});

test("resolveRuntime: defaults override (adversarial-review shape)", () => {
  const runtime = resolveRuntime(null, null, {
    model: PRO_MODEL,
    thinking: { type: "enabled", reasoning_effort: "max" }
  });
  assert.deepEqual(runtime, {
    model: PRO_MODEL,
    thinking: { type: "enabled", reasoning_effort: "max" }
  });
});

test("resolveRuntime: user model beats defaults.model", () => {
  const runtime = resolveRuntime("flash", null, {
    model: PRO_MODEL,
    thinking: { type: "enabled", reasoning_effort: "max" }
  });
  assert.equal(runtime.model, DEFAULT_MODEL);
});

test("describeRuntime: human-readable labels", () => {
  assert.equal(
    describeRuntime({ model: DEFAULT_MODEL, thinking: { type: "enabled", reasoning_effort: "max" } }),
    "deepseek-v4-flash (thinking max)"
  );
  assert.equal(
    describeRuntime({ model: PRO_MODEL, thinking: { type: "disabled" } }),
    "deepseek-v4-pro (thinking off)"
  );
});

test("mergeUsage: accumulates token counts across iterations", () => {
  let usage = null;
  usage = mergeUsage(usage, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  usage = mergeUsage(usage, { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 });
  usage = mergeUsage(usage, null);
  assert.deepEqual(usage, { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 });
});

test("mergeUsage: carries DeepSeek cache hit/miss tokens when present (FEEDBACK Y1)", () => {
  let usage = null;
  usage = mergeUsage(usage, { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 20 });
  usage = mergeUsage(usage, { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_cache_hit_tokens: 90, prompt_cache_miss_tokens: 10 });
  assert.equal(usage.prompt_cache_hit_tokens, 170);
  assert.equal(usage.prompt_cache_miss_tokens, 30);
  // No cache fields -> none added (stays backward-compatible).
  const plain = mergeUsage(null, { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
  assert.equal(plain.prompt_cache_hit_tokens, undefined);
});

test("extractReasoningSections: splits on blank lines", () => {
  assert.deepEqual(extractReasoningSections(null), []);
  assert.deepEqual(extractReasoningSections({ reasoning_content: "" }), []);
  const text = "First thought.\n\nSecond thought.";
  assert.deepEqual(extractReasoningSections({ reasoning_content: text }), [
    "First thought.",
    "Second thought."
  ]);
});

test("ReckonError carries status and body", () => {
  const error = new ReckonError("oops", { status: 503, body: "Service unavailable" });
  assert.equal(error.status, 503);
  assert.equal(error.body, "Service unavailable");
  assert.ok(error instanceof Error);
});

// FEEDBACK (tester — API-hang without recovery): a stalled stream must abort promptly, not hang until the
// (large) total request budget.
function makeStream(chunks) {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    }
  });
}

test("getStreamIdleMs: default 2min, env override, 10s floor, 0/garbage disables", () => {
  assert.equal(getStreamIdleMs({}), 120000);
  assert.equal(getStreamIdleMs({ RECKON_STREAM_IDLE_MS: "300000" }), 300000);
  assert.equal(getStreamIdleMs({ RECKON_STREAM_IDLE_MS: "5000" }), 10000, "floored at 10s");
  assert.equal(getStreamIdleMs({ RECKON_STREAM_IDLE_MS: "0" }), 0, "disabled");
  assert.equal(getStreamIdleMs({ RECKON_STREAM_IDLE_MS: "nope" }), 0, "garbage -> disabled");
});

test("iterateSseLines: yields lines from a live stream (idle never fires)", async () => {
  const lines = [];
  for await (const line of iterateSseLines({ body: makeStream(["data: a\n", "data: b\n"]) }, 1000)) {
    lines.push(line);
  }
  assert.deepEqual(lines, ["data: a", "data: b"]);
});

test("iterateSseLines: a stalled stream aborts with a stalled ReckonError (API-hang)", async () => {
  // emits one line then never sends more and never closes -> the idle timeout must fire
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("data: a\n")); }
  });
  const gen = iterateSseLines({ body }, 50);
  const first = await gen.next();
  assert.equal(first.value, "data: a");
  await assert.rejects(() => gen.next(), (e) => e instanceof ReckonError && e.stalled === true);
});

// FEEDBACK SB (V18 — PE-class hang recurrence): a slow-but-live stream (reads keep resolving under the idle
// window for hours) is only caught by the run wall-clock watchdog. The reader must observe the abort SIGNAL
// directly — not rely on fetch->body abort propagation — so the ceiling reliably interrupts a stuck/slow read.
function stuckResponse() {
  let cancelled = false;
  return {
    response: {
      body: {
        getReader: () => ({
          read: () => new Promise(() => {}), // never resolves: a read that outlives the idle window
          cancel: async () => { cancelled = true; },
          releaseLock() {}
        })
      }
    },
    cancelled: () => cancelled
  };
}

test("iterateSseLines: an abort signal interrupts a stuck/slow read at the ceiling (FEEDBACK SB)", async () => {
  const s = stuckResponse();
  const ac = new AbortController();
  const gen = iterateSseLines(s.response, 0, ac.signal); // idle disabled: ONLY the signal can break the hang
  const p = gen.next();
  setTimeout(() => ac.abort(new Error("run wall-clock ceiling (60 min) exceeded")), 10);
  await assert.rejects(p, (e) => /run wall-clock ceiling/.test(e.message));
  assert.equal(s.cancelled(), true, "the reader is cancelled when the run watchdog aborts");
});

// FEEDBACK (hang P1 — reproduced 2/2 long runs): the read race DID reject on idle/abort, but cleanup then
// `await reader.cancel()` on a frozen socket hung forever, swallowing the abort so the run never ended and no
// footer was written. A reader whose read() AND cancel() both hang must STILL make iterateSseLines throw promptly.
function deadSocketResponse() {
  return {
    body: {
      getReader: () => ({
        read: () => new Promise(() => {}),   // never resolves
        cancel: () => new Promise(() => {}),  // never resolves either — the dead socket won't cancel cleanly
        releaseLock() {}
      })
    }
  };
}

test("iterateSseLines: a hung cancel() cannot swallow the idle timeout (FEEDBACK hang P1)", async () => {
  const gen = iterateSseLines(deadSocketResponse(), 30, null); // 30ms idle, no signal — only the idle timer can break it
  // Guard: if the fix regresses, the await-cancel hangs and this rejects via the test-level race instead.
  const watchdog = new Promise((_, reject) => setTimeout(() => reject(new Error("HUNG: cancel swallowed the abort")), 4000));
  await assert.rejects(Promise.race([gen.next(), watchdog]), (e) => /stalled/.test(e.message));
});

test("iterateSseLines: a hung cancel() cannot swallow a watchdog abort (FEEDBACK hang P1)", async () => {
  const ac = new AbortController();
  const gen = iterateSseLines(deadSocketResponse(), 0, ac.signal); // idle disabled: only the signal can break it
  const p = gen.next();
  setTimeout(() => ac.abort(new Error("run wall-clock ceiling exceeded")), 10);
  const watchdog = new Promise((_, reject) => setTimeout(() => reject(new Error("HUNG: cancel swallowed the abort")), 4000));
  await assert.rejects(Promise.race([p, watchdog]), (e) => /run wall-clock ceiling/.test(e.message));
});

test("iterateSseLines: an already-aborted signal throws before the first read (FEEDBACK SB)", async () => {
  const s = stuckResponse();
  const ac = new AbortController();
  ac.abort(new Error("aborted upfront"));
  await assert.rejects(() => iterateSseLines(s.response, 0, ac.signal).next(), (e) => /aborted upfront/.test(e.message));
  assert.equal(s.cancelled(), true);
});

test("iterateSseLines: the idle timer AND the abort signal coexist — a live stream still yields (FEEDBACK SB)", async () => {
  const lines = [];
  const ac = new AbortController(); // never aborted
  for await (const line of iterateSseLines({ body: makeStream(["data: a\n", "data: b\n"]) }, 1000, ac.signal)) {
    lines.push(line);
  }
  assert.deepEqual(lines, ["data: a", "data: b"], "the abort race must not disturb a normal live stream");
});
