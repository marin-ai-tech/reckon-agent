// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { parseApiKeys, chatApiKeys, typedQuotaResponse } from "../scripts/lib/provider-keys.mjs";
import { getApiKey, chatCompletion, streamChatCompletion } from "../scripts/lib/llm.mjs";
import { redactSecrets } from "../scripts/lib/redact.mjs";
import { sanitizeSubprocessEnv, isSecretEnvName } from "../scripts/lib/process.mjs";
import { createRunBudget, runWithBudget, isBudgetStop } from "../scripts/lib/run-cost-budget.mjs";
import { withRunDeadline, armRunDeadline } from "../scripts/lib/run-deadline.mjs";

test("pool validation is opt-in, bounded, deduplicated and does not echo bad values", () => {
  assert.deepEqual(parseApiKeys({}), []);
  assert.deepEqual(parseApiKeys({ RECKON_API_KEYS: '[" first ","second","first"]' }), ["first", "second"]);
  assert.equal(getApiKey({ RECKON_API_KEYS: '["first"]' }), "first");
  for (const raw of ['private-invalid', '[]', '[""]', '[1]', JSON.stringify(Array(17).fill("private")), '["a\\nb"]']) {
    assert.throws(() => parseApiKeys({ RECKON_API_KEYS: raw }), e => !e.message.includes(raw) && /RECKON_API_KEYS/.test(e.message));
  }
  assert.deepEqual(chatApiKeys({ apiKey: "judge" }, "main", { RECKON_API_KEYS: '["main"]' }), []);
  assert.throws(() => chatApiKeys({ baseUrl: "other" }, "main", { RECKON_API_KEYS: '["main"]' }), /explicit API key/);
});

test("only typed rate and quota responses qualify", async () => {
  const response = (status, body) => new Response(body, { status });
  assert.equal(await typedQuotaResponse(response(429, "anything")), true);
  assert.equal(await typedQuotaResponse(response(402, '{"error":{"code":"insufficient_quota"}}')), true);
  for (const r of [response(401, '{"error":{"code":"insufficient_quota"}}'), response(500,"quota"), response(402,"quota exhausted"), response(402,'{"error":{"code":"invalid_key"}}'), response(402,"x".repeat(9000))]) {
    assert.equal(await typedQuotaResponse(r), false);
  }
});

test("every member, including short keys, is redacted and stripped despite keep list", () => {
  const env = { RECKON_API_KEYS: '["tiny","private-long-key-123"]' };
  assert.equal(redactSecrets(`tiny private-long-key-123 ${env.RECKON_API_KEYS}`, env).includes("tiny"), false);
  assert.equal(redactSecrets("private-long-key-123", env).includes("private-long-key-123"), false);
  assert.deepEqual(sanitizeSubprocessEnv({ ...env, reckon_api_keys: env.RECKON_API_KEYS, PATH: "safe" }, ["RECKON_API_KEYS", "reckon_api_keys"]), { PATH: "safe" });
  assert.equal(isSecretEnvName("reckon_api_keys"), true);
  const odd='quote"and\\slash';const escaped=JSON.stringify(odd).slice(1,-1);
  assert.equal(redactSecrets(odd,{RECKON_API_KEYS:JSON.stringify([odd])}).includes(odd),false);
  assert.equal(redactSecrets(escaped,{RECKON_API_KEYS:JSON.stringify([odd])}).includes(escaped),false);
});

test("both real chat transports rotate within retry cap and isolate explicit credentials", async () => {
  const oldFetch = globalThis.fetch;
  const prior = { pool: process.env.RECKON_API_KEYS, key: process.env.RECKON_API_KEY };
  process.env.RECKON_API_KEYS = '["pool-one","pool-two"]';
  process.env.RECKON_API_KEY = "legacy-key";
  try {
    for (const transport of [chatCompletion, streamChatCompletion]) {
      for (const shape of ["rate", "quota", "server", "prose", "explicit", "one", "foreign", "network", "auth", "cancel"]) {
        const seen = [];
        globalThis.fetch = async (_url, init) => {
          seen.push(init.headers.Authorization);
          if(seen.length===1&&shape==="network")throw Object.assign(new Error("local network failure"),{cause:{code:"ECONNREFUSED"}});
          if(seen.length===1&&shape==="cancel")throw new DOMException("local cancellation","AbortError");
          if (seen.length === 1) return new Response(shape === "quota" ? '{"error":{"code":"insufficient_quota"}}' : "quota", { status: shape === "quota" || shape === "prose" ? 402 : shape === "server" ? 503 : shape === "auth" ? 401 : 429, headers: { "Retry-After": "0" } });
          return transport === chatCompletion ? Response.json({ choices: [{ message: { content: "ok" } }] }) : new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        };
        const options = { model: "deepseek-v4-flash", messages: [{ role: "user", content: "probe" }], maxRetries: shape === "one" ? 0 : 1,
          ...(shape === "explicit" ? { apiKey: "judge-own" } : {}), ...(shape === "foreign" ? { baseUrl: "https://other.invalid", apiKey: "foreign-own" } : {}) };
        if (["one", "prose", "auth", "cancel"].includes(shape)) await assert.rejects(() => transport(options));
        else await transport(options);
        const first = shape === "explicit" ? "judge-own" : shape === "foreign" ? "foreign-own" : "pool-one";
        assert.equal(seen[0], `Bearer ${first}`, shape);
        assert.equal(seen.length, ["one", "prose", "auth", "cancel"].includes(shape) ? 1 : 2, shape);
        if (seen.length > 1) assert.equal(seen[1], `Bearer ${["rate", "quota"].includes(shape) ? "pool-two" : first}`, shape);
      }
    }
  } finally {
    globalThis.fetch = oldFetch;
    for (const [key, value] of [["RECKON_API_KEYS", prior.pool], ["RECKON_API_KEY", prior.key]]) { if (value == null) delete process.env[key]; else process.env[key] = value; }
  }
});

test("rotation rechecks the actual shared budget and deadline before another dispatch",async()=>{
  const prior=process.env.RECKON_API_KEYS,oldFetch=globalThis.fetch;process.env.RECKON_API_KEYS='["pool-one","pool-two"]';
  try {
    for(const transport of [chatCompletion,streamChatCompletion])for(const mode of ["budget","deadline","foreign"]){
      let requests=0;const model="deepseek-v4-pro",baseUrl="https://api.deepseek.com";
      const budget=createRunBudget({capUsd:0.01,env:{}});
      globalThis.fetch=async()=>{requests++;if(mode==="budget")budget.record({model,baseUrl,usage:{prompt_tokens:1000000,completion_tokens:0,total_tokens:1000000}});if(mode==="deadline")armRunDeadline(Date.now()-1);return new Response("rate",{status:429,headers:{"Retry-After":"0"}});};
      const call=()=>transport({model,messages:[{role:"user",content:"probe"}],maxRetries:1,...(mode==="foreign"?{baseUrl:"https://other.invalid"}:{})});
      if(mode==="budget")await assert.rejects(()=>runWithBudget(budget,call),e=>isBudgetStop(e));
      else if(mode==="deadline")await assert.rejects(()=>withRunDeadline(Date.now()+60000,call),e=>e.name==="AbortError");
      else await assert.rejects(call,/explicit API key/);
      assert.equal(requests,mode==="foreign"?0:1,mode);
    }
  } finally {globalThis.fetch=oldFetch;if(prior==null)delete process.env.RECKON_API_KEYS;else process.env.RECKON_API_KEYS=prior;}
});
