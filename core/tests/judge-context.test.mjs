// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { resolveJudgeContext, resolveReviewEndpoint, judgeCallOptions, publicJudgeContext, modelIdentity, judgeChatCompletion } from "../scripts/lib/judge-context.mjs";

const main = { model: "pro", baseUrl: "https://main.invalid/v1", apiKey: "main-secret-fixture" };
test("no judge override retains call options, same-origin model override reuses only the same origin credential", () => {
  const defaults = resolveJudgeContext({ env: {}, ...main });
  const options = { model: "flash", thinking: { type: "disabled" }, responseFormat: { type: "json_object" } };
  assert.deepEqual(judgeCallOptions(defaults, options), options);
  const context = resolveJudgeContext({ env: { RECKON_JUDGE_MODEL: "judge-model", RECKON_JUDGE_BASE_URL: "https://main.invalid/another-api" }, ...main });
  const actual = judgeCallOptions(context, options);
  assert.equal(actual.apiKey, main.apiKey); assert.equal(actual.model, "judge-model"); assert.equal(actual.baseUrl, "https://main.invalid/another-api");
  assert.equal(main.model, "pro"); assert.equal(options.model, "flash"); assert.ok(Object.isFrozen(context));
});

test("a distinct origin never inherits the main credential, including scheme and port changes", () => {
  for (const base of ["https://another.invalid/v1", "http://main.invalid/v1", "https://main.invalid:8443/v1"]) {
    assert.throws(() => resolveJudgeContext({ env: { RECKON_JUDGE_BASE_URL: base }, ...main }), /judge-config-invalid.*RECKON_JUDGE_API_KEY/);
  }
  const context = resolveJudgeContext({ env: { RECKON_JUDGE_MODEL: "foreign-model", RECKON_JUDGE_BASE_URL: "https://another.invalid/v1", RECKON_JUDGE_API_KEY: "judge-secret-fixture" }, ...main });
  const messages = [{ role: "assistant", content: "plain", reasoning_content: "private reasoning", prefix: true }, { role: "tool", content: "result", tool_call_id: "one" }];
  const call = judgeCallOptions(context, { model: "pro", messages, thinking: { type: "disabled" }, prefix: "{", responseFormat: { type: "json_object" }, logprobs: true });
  assert.equal(call.apiKey, "judge-secret-fixture"); assert.equal(call.model, "foreign-model"); assert.equal(call.baseUrl, "https://another.invalid/v1");
  for (const k of ["thinking", "prefix", "responseFormat", "logprobs"]) assert.equal(k in call, false);
  assert.deepEqual(call.messages, [{ role: "assistant", content: "plain" }, { role: "tool", content: "result", tool_call_id: "one" }]);
  assert.equal(messages[0].reasoning_content, "private reasoning", "wire conversion never mutates persisted history");
  const publicText = JSON.stringify(publicJudgeContext(context)); assert.ok(!publicText.includes("secret")); assert.ok(!publicText.includes("/v1"));
});

test("malformed endpoint and credential values fail without reflecting their secrets", () => {
  const secret = "credential-fixture-not-public";
  for (const base of [`https://user:${secret}@host.invalid`, `https://host.invalid?key=${secret}`, `https://host.invalid/#${secret}`, "file:///tmp/socket", "not a URL", "https://host.invalid\r\ninjected"]) {
    assert.throws(() => resolveJudgeContext({ env: { RECKON_JUDGE_BASE_URL: base, RECKON_JUDGE_API_KEY: secret }, ...main }), e => /judge-config-invalid/.test(e.message) && !e.message.includes(secret));
  }
  assert.throws(() => resolveJudgeContext({ env: { RECKON_JUDGE_API_KEY: "header\rinjection" }, ...main }), /single-line/);
  assert.throws(() => resolveJudgeContext({ env: { RECKON_JUDGE_MODEL: "x".repeat(257) }, ...main }), /bounded/);
});

test("explicit REVIEW configuration retains a separate safe author route", () => {
  const env = { RECKON_JUDGE_MODEL: "judge", RECKON_REVIEW_MODEL: "reviewer", RECKON_REVIEW_BASE_URL: "http://localhost:9001/api", RECKON_REVIEW_API_KEY: "review-secret" };
  const reviewer = resolveReviewEndpoint({ env, ...main }), judge = resolveJudgeContext({ env, ...main });
  assert.equal(reviewer.model, "reviewer"); assert.equal(reviewer.apiKey, "review-secret"); assert.equal(judge.model, "judge"); assert.equal(judge.apiKey, main.apiKey);
});

test("concurrent requests cannot exchange judge records; aliases do not create distinct model identities", async () => {
  const contexts = await Promise.all(["one", "two"].map(async name => { await Promise.resolve(); return resolveJudgeContext({ env: { RECKON_JUDGE_MODEL: name, RECKON_JUDGE_API_KEY: name + "-key" }, ...main }); }));
  assert.equal(contexts[0].model, "one"); assert.equal(contexts[1].apiKey, "two-key"); assert.equal(contexts[0].apiKey, "one-key");
  assert.equal(modelIdentity("pro"), modelIdentity("deepseek-v4-pro")); assert.equal(modelIdentity("chat"), modelIdentity("flash")); assert.equal(modelIdentity(""), null);
});

test("a provider's credential echo is removed even when the key came only from the request overlay", async () => {
  const context = resolveJudgeContext({ env: { RECKON_JUDGE_API_KEY: "overlay-secret-192721" }, ...main });
  const error = new Error("provider rejected overlay-secret-192721"); error.code = "PROVIDER_REJECTED";
  error.body = '{"error":"overlay-secret-192721 was rejected"}';
  await assert.rejects(judgeChatCompletion(context, {}, async () => { throw error; }), actual => {
    assert.equal(actual, error); assert.equal(actual.code, "PROVIDER_REJECTED");
    assert.doesNotMatch(actual.message + actual.stack + actual.body, /overlay-secret-192721/); return true;
  });
});
