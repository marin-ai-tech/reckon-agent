// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (cost-cap, ENG-1): RECKON_MAX_USD - a run-scoped spend ceiling shared by every model call of a task chain,
// enforced at the one dispatch layer (llm.mjs) through the run's async context. These tests drive the real dispatch
// functions and the real agent loop against a mocked fetch (no network, no paid traffic): the ceiling, its exact
// threshold, the crossing response whose tool calls are not run, the next request that is never sent, serialised
// parallel calls, isolation between concurrent runs, a continuation that inherits the spend, unknown cost that is never
// $0, model-aware prices with explicit-zero overrides, and the named stops in the verdict.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";

import {
  parseMaxUsd,
  CostCapConfigError,
  BudgetStopError,
  isBudgetStop,
  createRunBudget,
  budgetFromEnv,
  runWithBudget,
  currentRunBudget,
  COST_LIMIT,
  COST_UNKNOWN
} from "../scripts/lib/run-cost-budget.mjs";
import {budgetStopText} from "../scripts/lib/run-cost-budget.mjs";
import { priceUsage, resolvePricing, estimateCostUsd, buildRunCostLine, isTrustedEngineOrigin, validateUsage } from "../scripts/lib/cost.mjs";
import { chatCompletion, streamChatCompletion } from "../scripts/lib/llm.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { withBudgetStop } from "../scripts/lib/task-engines.mjs";
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";
import { installFetchMock, buildSseResponse, buildJsonResponse, withTempWorkspace, withTempPluginData, setEnv } from "./helpers.mjs";

// 1 000 000 uncached prompt tokens at the engine table's $0.27/M input-miss rate: $0.27 a call.
const BIG = { prompt_tokens: 1_000_000, completion_tokens: 0, total_tokens: 1_000_000 };
const CALL_USD = 0.27;
const SMALL = { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 };
// v3.187.0 (cost-cap, round 2): the engine table now binds the provider too, so the mocked endpoint is the engine's own
// trusted origin (fetch is mocked - nothing leaves the process). Other providers are exercised explicitly below.
const BASE = "https://api.deepseek.com";
const NO_PRICE_ENV = { RECKON_PRICE_INPUT_HIT: "", RECKON_PRICE_INPUT_MISS: "", RECKON_PRICE_OUTPUT: "" };

const sse = (delta, usage, finish = "stop") => {
  const events = [{ choices: [{ delta, finish_reason: finish }] }];
  if (usage) events.push({ choices: [], usage });
  return buildSseResponse(events);
};
const textSse = (text, usage) => sse({ content: text }, usage);
const toolSse = (calls, usage) =>
  sse({ tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, usage, "tool_calls");

function withPriceEnvCleared(fn) {
  const restores = Object.entries(NO_PRICE_ENV).map(([k]) => setEnv(k, undefined));
  restores.push(setEnv("RECKON_MAX_USD", undefined));
  return Promise.resolve()
    .then(fn)
    .finally(() => restores.reverse().forEach((r) => r()));
}

// ── the setting ──────────────────────────────────────────────────────────────────────────────────────────────────

test("RECKON_MAX_USD: unset, blank and 0 disable the cap; a finite non-negative decimal is the cap", () => {
  assert.deepEqual(parseMaxUsd({}), { enabled: false, capUsd: null });
  assert.deepEqual(parseMaxUsd({ RECKON_MAX_USD: "  " }), { enabled: false, capUsd: null });
  assert.deepEqual(parseMaxUsd({ RECKON_MAX_USD: "0" }), { enabled: false, capUsd: null });
  assert.deepEqual(parseMaxUsd({ RECKON_MAX_USD: "2.5" }), { enabled: true, capUsd: 2.5 });
  assert.deepEqual(parseMaxUsd({ RECKON_MAX_USD: " .5 " }), { enabled: true, capUsd: 0.5 });
  assert.deepEqual(parseMaxUsd({ RECKON_MAX_USD: "1e1" }), { enabled: true, capUsd: 10 });
});

test("RECKON_MAX_USD: a malformed cap is a named validation failure - never silently no cap", () => {
  // v3.187.0 (cost-cap, round 2): "-0" and "-0.0" pin the SIGN rule - Number("-0") is -0, which a `< 0` check admits.
  for (const raw of ["abc", "-1", "NaN", "Infinity", "1e400", "$5", "5 USD", "0x10", "1,5", "-0", "-0.0", "-.5", "+-1"]) {
    assert.throws(
      () => parseMaxUsd({ RECKON_MAX_USD: raw }),
      (e) => e instanceof CostCapConfigError && e.code === "cost-cap-invalid" && e.message.startsWith(`cost-cap-invalid: RECKON_MAX_USD="${raw}"`) && /nothing was sent to the model/.test(e.message),
      raw
    );
  }
});

// ── prices: model-aware, unknown is never $0 ─────────────────────────────────────────────────────────────────────

test("pricing: the engine table prices only the engine's own models; any other model is unknown, never $0", () => {
  const env = {};
  assert.equal(priceUsage(BIG, { model: "deepseek-v4-flash", env }).costUsd, CALL_USD);
  assert.equal(priceUsage(BIG, { model: "deepseek-v4-pro", env }).status, "known");
  for (const model of ["gpt-4o", "local-llama", "deepseek-chat", ""]) {
    const p = priceUsage(BIG, { model, env });
    assert.equal(p.costUsd, null, model);
    assert.equal(p.status, "unknown", model);
    assert.equal(resolvePricing(model, env), null, model);
    assert.equal(estimateCostUsd(BIG, env, model), null, `estimateCostUsd(${model}) must not be a number`);
  }
});

test("pricing: a complete RECKON_PRICE_* trio prices any model - an explicit 0 is a real $0; partial or invalid overrides do not", () => {
  const zero = { RECKON_PRICE_INPUT_HIT: "0", RECKON_PRICE_INPUT_MISS: "0", RECKON_PRICE_OUTPUT: "0" };
  const p0 = priceUsage(BIG, { model: "local-llama", env: zero });
  assert.equal(p0.costUsd, 0);
  assert.equal(p0.status, "known");
  assert.match(p0.provenance, /RECKON_PRICE_\*/);
  const trio = { RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "2", RECKON_PRICE_OUTPUT: "3" };
  assert.equal(priceUsage(BIG, { model: "gpt-4o", env: trio }).costUsd, 2);
  assert.equal(priceUsage(BIG, { model: "gpt-4o", env: { RECKON_PRICE_INPUT_MISS: "2" } }).costUsd, null, "a partial override does not price an unknown model");
  assert.equal(priceUsage(BIG, { model: "deepseek-v4-flash", env: { RECKON_PRICE_INPUT_MISS: "2" } }).costUsd, 2, "a partial override adjusts the engine table");
  assert.equal(priceUsage(BIG, { model: "deepseek-v4-flash", env: { RECKON_PRICE_INPUT_MISS: "junk" } }).costUsd, null, "an unreadable override is unknown, not the default");
  assert.equal(priceUsage(null, { model: "deepseek-v4-flash", env: {} }).costUsd, null, "a response with no usage is unknown");
  assert.match(priceUsage(undefined, { model: "deepseek-v4-flash", env: {} }).reason, /carried no usage/);
});

// ── the budget ───────────────────────────────────────────────────────────────────────────────────────────────────

test("budget: the exact threshold stops - spend equal to the cap is reached; a hair under is not", async () => {
  const exact = createRunBudget({ capUsd: CALL_USD, env: {} });
  await exact.acquire({ model: "deepseek-v4-flash" });
  const stop = exact.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: BIG });
  assert.equal(stop?.reason, COST_LIMIT, "spend == cap is a reached cap");
  await assert.rejects(exact.acquire({ model: "deepseek-v4-flash" }), (e) => isBudgetStop(e) && e.code === COST_LIMIT);
  const under = createRunBudget({ capUsd: CALL_USD + 1e-9, env: {} });
  assert.equal(under.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: BIG }), null);
  assert.equal(under.stopped, null);
});

test("budget: with the cap on, a model with no trusted price is refused BEFORE dispatch (cost-unknown); missing usage stops too", async () => {
  const unknown={reason:COST_UNKNOWN,message:'cost-unknown: upstream timeout'};
  for(const env of [{RECKON_LANGUAGE:'ru'},{RECKON_LANGUAGE:'auto',LANG:'ru_RU.UTF-8'}]){
    const text=budgetStopText(unknown,{env});assert.match(text.summary,/Задача не завершена/);assert.match(text.message,/Неизвестный расход сохранён/);
    assert.doesNotMatch(text.message,/unset|снимите|отключите/);
  }
  assert.equal(budgetStopText(unknown,{env:{RECKON_LANGUAGE:'en',LANG:'ru_RU.UTF-8'}}).russian,false);
  assert.equal(budgetStopText(unknown,{env:{RECKON_LANGUAGE:'en'},language:'ru-RU'}).russian,true,'agreed language wins over configured default');
  const local=createRunBudget({capUsd:1,env:{RECKON_LANGUAGE:'ru'}});local.record({failed:true,reason:'response timed out'});
  assert.match(local.stopped.message,/точная стоимость/);assert.equal(local.snapshot().chainUnknownCalls,1);
  const b = createRunBudget({ capUsd: 5, env: {} });
  await assert.rejects(b.acquire({ model: "local-llama" }), (e) => e instanceof BudgetStopError && e.code === COST_UNKNOWN);
  assert.match(b.stopped.message, /^cost-unknown: the cost of a local-llama request is unknown/);
  const m = createRunBudget({ capUsd: 5, env: {} });
  assert.equal(m.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: null })?.reason, COST_UNKNOWN);
  assert.equal(m.snapshot().status, "unknown");
});

test("budget: with the cap off nothing stops - unknown calls are counted (status unknown/partial), never $0", () => {
  const b = budgetFromEnv({}, { scope: "test" });
  assert.equal(b.enabled, false);
  b.record({ model: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com", usage: SMALL });
  b.record({ model: "local-llama", baseUrl: "http://127.0.0.1:8000/v1", usage: SMALL });
  b.record({ model: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com", usage: null });
  const s = b.snapshot();
  assert.equal(b.stopped, null);
  assert.equal(s.status, "partial", "mixed providers: one priced, others unpriced");
  assert.equal(s.unknownCalls, 2);
  assert.deepEqual(s.models.map((x) => `${x.provider}|${x.model}|${x.unpriced_calls}`).sort(), ["127.0.0.1:8000|local-llama|1", "api.deepseek.com|deepseek-v4-flash|1"]);
});

test("budget: a resume seeds the chain's recorded spend; a reached chain refuses at once, an old thread is said to be one", () => {
  const b = createRunBudget({ capUsd: 1, env: {} });
  b.seed({ version: 1, chainSpentUsd: 1.2, chainUnknownCalls: 0, chainCalls: 4 });
  assert.equal(b.stopped?.reason, COST_LIMIT);
  assert.match(b.stopped.message, /already recorded ≈\$1\.20 of the \$1\.00 cap/);
  const fresh = createRunBudget({ capUsd: 1, env: {} });
  fresh.seed({ version: 1, chainSpentUsd: 0.4, chainUnknownCalls: 0, chainCalls: 1 });
  assert.equal(fresh.stopped, null);
  assert.equal(fresh.chainSpentUsd, 0.4);
  assert.equal(fresh.capLine(), "Cost cap: $1.00 (RECKON_MAX_USD) — $0.400 already recorded on this chain.");
  const old = createRunBudget({ capUsd: 1, env: {} });
  assert.equal(old.seed(undefined), "pre-cost-cap thread (no spend recorded)");
  assert.equal(old.persisted().chainSpentUsd, 0);
});

// ── the dispatch layer ───────────────────────────────────────────────────────────────────────────────────────────

test("dispatch: the response that crosses the cap is kept and marked; the NEXT request is never sent", async () => {
  await withPriceEnvCleared(async () => {
    const mock = installFetchMock(() => textSse("hi", BIG));
    try {
      const budget = createRunBudget({ capUsd: 0.2, env: {} });
      const first = await runWithBudget(budget, () => streamChatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: "x" }] }));
      assert.equal(first.content ?? first.message?.content ?? "hi", "hi");
      assert.equal(first.budgetStop?.reason, COST_LIMIT, "the crossing response carries the stop");
      await assert.rejects(
        runWithBudget(budget, () => streamChatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: "y" }] })),
        (e) => isBudgetStop(e) && e.code === COST_LIMIT
      );
      await assert.rejects(
        runWithBudget(budget, () => chatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: "z" }] })),
        (e) => isBudgetStop(e)
      );
      assert.equal(mock.calls.length, 1, "no HTTP request after the crossing");
    } finally {
      mock.restore();
    }
  });
});

test("dispatch: a non-streaming side call (a judge, a review) is charged to the same run budget", async () => {
  await withPriceEnvCleared(async () => {
    const mock = installFetchMock(() => buildJsonResponse({ choices: [{ message: { role: "assistant", content: "ok" } }], usage: BIG }));
    try {
      const budget = createRunBudget({ capUsd: 10, env: {} });
      await runWithBudget(budget, async () => {
        await chatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: "judge" }] });
        // A nested helper several awaits deep still sees the run's budget.
        await Promise.resolve().then(() => chatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-pro", messages: [{ role: "user", content: "review" }] }));
      });
      assert.equal(budget.calls, 2);
      assert.equal(Number(budget.spentUsd.toFixed(6)), 2 * CALL_USD);
    } finally {
      mock.restore();
    }
  });
});

test("dispatch: with the cap on, parallel requests are serialised - the one after the crossing is refused, not sent", async () => {
  await withPriceEnvCleared(async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const mock = installFetchMock(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 30));
      inFlight -= 1;
      return textSse("p", BIG);
    });
    try {
      const budget = createRunBudget({ capUsd: 0.5, env: {} });
      const call = (i) => runWithBudget(budget, () => streamChatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: `p${i}` }] }));
      const settled = await Promise.allSettled([call(1), call(2), call(3), call(4)]);
      assert.equal(maxInFlight, 1, "requests under a cap never overlap");
      assert.equal(mock.calls.length, 2, "two calls reach $0.54 >= $0.50; the rest are refused");
      assert.equal(settled.filter((s) => s.status === "rejected" && isBudgetStop(s.reason)).length, 2);
    } finally {
      mock.restore();
    }
  });
});

test("dispatch: concurrent runs keep separate budgets - one run's stop does not stop the other", async () => {
  await withPriceEnvCleared(async () => {
    const mock = installFetchMock(() => textSse("c", BIG));
    try {
      const a = createRunBudget({ capUsd: 0.2, env: {} });
      const b = createRunBudget({ capUsd: 10, env: {} });
      const run = (budget, n) =>
        runWithBudget(budget, async () => {
          const out = [];
          for (let i = 0; i < n; i += 1) {
            try {
              await streamChatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: String(i) }] });
              out.push("sent");
            } catch (e) {
              out.push(isBudgetStop(e) ? "refused" : "error");
            }
            assert.equal(currentRunBudget(), budget, "the async context keeps its own budget");
          }
          return out;
        });
      const [ra, rb] = await Promise.all([run(a, 3), run(b, 3)]);
      assert.deepEqual(ra, ["sent", "refused", "refused"]);
      assert.deepEqual(rb, ["sent", "sent", "sent"]);
      assert.equal(a.calls, 1);
      assert.equal(b.calls, 3);
    } finally {
      mock.restore();
    }
  });
});

test("dispatch: a response with no usage is unknown - with the cap on it stops (cost-unknown), with it off it never reads as $0", async () => {
  for(const trusted of [true,false]){
    const refusal=trusted?new BudgetStopError({reason:COST_LIMIT,message:'local dispatch allowance exhausted'}):Object.assign(new Error('untrusted error label'),{name:'BudgetStopError',code:COST_LIMIT});
    let attempts=0;
    const mock=installFetchMock(()=>{attempts++;throw refusal;}),budget=createRunBudget({capUsd:5,env:{}});
    try{
      await assert.rejects(runWithBudget(budget,()=>chatCompletion({apiKey:'k',baseUrl:BASE,model:'deepseek-v4-flash',messages:[{role:'user',content:'u'}]})),e=>e instanceof BudgetStopError);
      assert.equal(budget.snapshot().calls,trusted?0:1,'trusted local denial is not billed; a spoofed error label cannot erase possible billing');
      assert.equal(budget.snapshot().unknownCalls,trusted?0:1);assert.equal(attempts,1);
    }finally{mock.restore();}
  }
  // Field stream replay: many genuine deltas, only public phase changes; usage and text are retained.
  {
    const events=Array.from({length:4096},(_,i)=>({choices:[{delta:{reasoning_content:`r${i};`}}]}));
    events.push({choices:[{delta:{content:'Ответ.'}}]},{choices:[{delta:{reasoning_content:'tail;'}}]},{choices:[{delta:{},finish_reason:'stop'}],usage:SMALL});
    const mock=installFetchMock(()=>buildSseResponse(events)),notices=[];
    try {
      const r=await streamChatCompletion({apiKey:'k',baseUrl:BASE,model:'deepseek-v4-flash',allowRepetition:true,messages:[{role:'user',content:'u'}],onProgress:e=>notices.push(e)});
      assert.equal(r.message.content,'Ответ.');assert.ok(r.message.reasoning_content.startsWith('r0;r1;'));assert.ok(r.message.reasoning_content.endsWith('tail;'));
      assert.deepEqual(r.usage,SMALL);
      const phases=notices.filter(e=>e.event?.code==='provider-stream');
      assert.deepEqual(phases.map(e=>e.phase),['thinking','writing','thinking'],'only real stream phase transitions reach the UI');
      assert.equal(mock.calls.length,1);
    }finally{mock.restore();}
  }
  // Real response bodies deliberately never close; protocol completion must release
  // them without waiting for EOF or an unresolving cancel promise.
  for(const kind of ['done-with-usage','finish-usage','usage-only','done-no-usage']){
    let cancelled=0;
    const usage=kind==='done-no-usage'?undefined:SMALL;
    const events=[{choices:[{delta:{content:'Ответ.'},finish_reason:kind==='done-with-usage'?null:'stop'}],usage:kind==='usage-only'?undefined:usage}];
    if(kind==='usage-only')events.push({choices:[],usage});
    const wire=events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')+(['finish-usage','usage-only'].includes(kind)?'':'data: [DONE]\n\n');
    const mock=installFetchMock(()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(wire));},cancel(){cancelled++;return new Promise(()=>{});}}),{headers:{'Content-Type':'text/event-stream'}}));
    const budget=createRunBudget({capUsd:5,env:{}});
    try{
      let r;
      await assert.doesNotReject(async()=>{r=await runWithBudget(budget,()=>streamChatCompletion({apiKey:'k',baseUrl:BASE,model:'deepseek-v4-flash',messages:[{role:'user',content:'u'}],timeoutMs:100}));},'protocol completion must not wait for EOF');
      assert.equal(r.message.content,'Ответ.');assert.equal(cancelled,1,'a protocol-complete stream is cancelled without waiting for EOF');
      assert.equal(budget.snapshot().unknownCalls,kind==='done-no-usage'?1:0,'terminal delivery preserves actual usage instead of inventing it');
      assert.equal(mock.calls.length,1);
    }finally{mock.restore();}
  }
  await withPriceEnvCleared(async () => {
    const mock = installFetchMock(() => textSse("u", null));
    try {
      const on = createRunBudget({ capUsd: 5, env: {} });
      const r = await runWithBudget(on, () => streamChatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: "u" }] }));
      assert.equal(r.budgetStop?.reason, COST_UNKNOWN);
      const off = createRunBudget({ env: {} });
      await runWithBudget(off, () => streamChatCompletion({ apiKey: "k", baseUrl: BASE, model: "deepseek-v4-flash", messages: [{ role: "user", content: "u" }] }));
      assert.equal(off.stopped, null);
      assert.equal(off.snapshot().status, "unknown");
      assert.equal(off.spentUsd, 0);
      await withTempPluginData(async () => {
        await withTempWorkspace(async (cwd) => {
          const line = buildRunCostLine(cwd, null, { iterations: 1, accounting: off.snapshot() });
          assert.equal(line.costLine, "cost: unknown this run (1 of 1 model call(s) unpriced)");
          assert.equal(line.costUsdEst, null);
          assert.doesNotMatch(line.costLine, /\$0\.0+\b/);
        });
      });
    } finally {
      mock.restore();
    }
  });
});

test("dispatch: an explicit-zero price trio lets a capped run use a model the engine table does not know", async () => {
  await withPriceEnvCleared(async () => {
    const restores = [setEnv("RECKON_PRICE_INPUT_HIT", "0"), setEnv("RECKON_PRICE_INPUT_MISS", "0"), setEnv("RECKON_PRICE_OUTPUT", "0")];
    const mock = installFetchMock(() => textSse("z", BIG));
    try {
      const budget = createRunBudget({ capUsd: 0.01 });
      for (let i = 0; i < 3; i += 1) {
        await runWithBudget(budget, () => streamChatCompletion({ apiKey: "k", baseUrl: BASE, model: "local-llama", messages: [{ role: "user", content: "z" }] }));
      }
      assert.equal(budget.stopped, null);
      assert.equal(budget.snapshot().status, "known");
      assert.equal(budget.spentUsd, 0);
      assert.equal(mock.calls.length, 3);
    } finally {
      mock.restore();
      restores.reverse().forEach((r) => r());
    }
  });
});

// ── the agent loop ───────────────────────────────────────────────────────────────────────────────────────────────

async function runAgentIn(cwd, answer, extra = {}) {
  let n = 0;
  const mock = installFetchMock(() => {
    n += 1;
    return answer(n);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "cost-cap",
      apiKey: "sk-test",
      baseUrl: BASE,
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "in calc.js replace `return a - b` with `return a + b`" }
      ],
      model: "deepseek-v4-flash",
      write: true,
      maxIterations: 6,
      onProgress: () => {},
      ...extra
    });
    return { result, calls: mock.calls.length };
  } finally {
    mock.restore();
  }
}

const editAt = (usage) => toolSse([{ name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) }], usage);
const finishAt = (usage) => toolSse([{ name: "finish", arguments: JSON.stringify({ summary: "done" }) }], usage);

test("agent: the response that crosses the cap is kept but its edit is NOT run, and no further request is made", async () => {
  await withTempWorkspace(async cwd=>{
    const restore=setEnv('RECKON_MAX_USD','5');
    try{
      const mock=installFetchMock(()=>buildSseResponse([{choices:[{delta:{reasoning_content:'Проверяю текущее поведение.'},finish_reason:'length'}],usage:SMALL}]));
      const budget=createRunBudget({capUsd:5,env:{}});
      try{
        const r=await runWithBudget(budget,()=>runAgent({workspaceRoot:cwd,jobId:'output-cap',apiKey:'k',baseUrl:BASE,model:'deepseek-v4-pro',initialMessages:[{role:'user',content:'Объясни код без команд.'}],write:false,maxIterations:3,env:{...process.env,RECKON_LANGUAGE:'ru'}}));
        assert.equal(mock.calls.length,1,'reasoning-only output exhaustion never triggers another paid turn');
        assert.equal(r.finished,false);assert.equal(r.stopReason,'model-output-limit');assert.match(r.finalMessage,/Задача не завершена/);
        assert.equal(buildRunVerdict({write:false,stopReason:r.stopReason}).done,false,'uncontracted read-only output exhaustion is never DONE');
        assert.equal(buildRunVerdict({write:false,stopReason:r.stopReason}).reasons[0].code,'model-output-limit','output exhaustion is not a network outage');
        assert.equal(budget.snapshot().unknownCalls,0);assert.equal(budget.snapshot().calls,1,'actual usage is charged exactly once');
      }finally{mock.restore();}
    }finally{restore();}
  });
  await withPriceEnvCleared(async () => {
    const restore = setEnv("RECKON_MAX_USD", "0.2");
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const { result, calls } = await runAgentIn(cwd, (n) => (n === 1 ? editAt(BIG) : finishAt(SMALL)),{env:{...process.env,RECKON_LANGUAGE:'en'},resultContract:{output_language:'ru'}});
        assert.equal(result.stopReason, COST_LIMIT);
        assert.equal(result.finished, false);
        assert.equal(calls, 1, "no request after the crossing");
        assert.match(result.finalMessage,/Задача не завершена|достигнут согласованный лимит/,'actual agent fallback respects the agreed language');
        assert.equal(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), "function add(a,b){ return a - b; }\n", "the crossing response's edit was run");
      });
    } finally {
      restore();
    }
  });
});

test("agent: a malformed RECKON_MAX_USD fails a direct runAgent before any request", async () => {
  await withPriceEnvCleared(async () => {
    const restore = setEnv("RECKON_MAX_USD", "five");
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        let calls = -1;
        await assert.rejects(
          (async () => {
            const r = await runAgentIn(cwd, () => finishAt(SMALL));
            calls = r.calls;
          })(),
          (e) => e instanceof CostCapConfigError
        );
        assert.equal(calls, -1);
      });
    } finally {
      restore();
    }
  });
});

test("agent: a continuation (gate loop, auto-resume, child run) inherits the enclosing budget - it never starts from $0", async () => {
  await withPriceEnvCleared(async () => {
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
      const chain = createRunBudget({ capUsd: 0.5, env: process.env });
      chain.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: BIG }); // the first attempt's $0.27
      const second = await runWithBudget(chain, () => runAgentIn(cwd, (n) => (n === 1 ? editAt(BIG) : finishAt(SMALL))));
      assert.equal(second.result.stopReason, COST_LIMIT, "the continuation crossed the CHAIN's cap");
      assert.equal(second.calls, 1);
      const third = await runWithBudget(chain, () => runAgentIn(cwd, () => finishAt(SMALL)));
      assert.equal(third.result.stopReason, COST_LIMIT, "a later continuation is refused at once");
      assert.equal(third.calls, 0, "and sends nothing");
    });
  });
});

// ── the named stop downstream ────────────────────────────────────────────────────────────────────────────────────

test("engines: a result produced after a swallowed budget stop still carries the stop (an optional critic cannot hide it)", async () => {
  const budget = createRunBudget({ capUsd: 0.2, env: {} });
  budget.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: BIG });
  const wrapped = runWithBudget(budget, () => withBudgetStop({ stopReason: "finished", finished: true, summary: "ok" }));
  assert.equal(wrapped.stopReason, COST_LIMIT);
  assert.equal(wrapped.finished, false);
  const open = runWithBudget(createRunBudget({ capUsd: 5, env: {} }), () => withBudgetStop({ stopReason: "finished", finished: true }));
  assert.equal(open.stopReason, "finished");
});

test("verdict: cost-limit and cost-unknown are named non-success reasons", () => {
  for (const stopReason of [COST_LIMIT, COST_UNKNOWN]) {
    const v = buildRunVerdict({ write: true, stopReason, editedCount: 1, finished: false });
    assert.equal(v.done, false, stopReason);
    assert.ok(JSON.stringify(v).includes(`"${stopReason}"`), JSON.stringify(v));
  }
});

// ── v3.187.0 (cost-cap, round 2): the lead's six counterexamples (review.mjs), each closed as a CATEGORY ──────────────

const OPERATOR_RATES = { RECKON_PRICE_INPUT_HIT: "0.07", RECKON_PRICE_INPUT_MISS: "0.27", RECKON_PRICE_OUTPUT: "1.1" };

test("provider binding: only the exact trusted DeepSeek origin may use the engine table - lookalikes, userinfo, ports and paths are not it", () => {
  const trusted = ["https://api.deepseek.com", "https://api.deepseek.com/", "https://api.deepseek.com/v1", "https://api.deepseek.com/beta", "https://API.DeepSeek.com/beta", "https://api.deepseek.com:443/v1"];
  const untrusted = [
    "https://unpriced.example.invalid/v1",
    "http://api.deepseek.com",
    "https://api.deepseek.com.evil.test/v1",
    "https://evil-api.deepseek.com",
    "https://api-deepseek.com",
    "https://xapi.deepseek.com",
    "https://api.deepseek.com./v1",
    "https://api.deepseek.com@evil.test/v1",
    "https://user:pw@api.deepseek.com/v1",
    "https://user@api.deepseek.com",
    "https://api.deepseek.com:8443/v1",
    "https://api.deepseek.com:80",
    "https://api.deepseek.com/proxy/v1",
    "https://api.deepseek.com/v1?x=1",
    "https://api.deepseek.com/beta#frag",
    "http://127.0.0.1:11434/v1",
    "not a url",
    ""
  ];
  // The engine table's own provenance is pinned here, at the trusted origin (the e2e local server uses operator rates).
  assert.match(priceUsage(BIG, { model: "deepseek-v4-pro", env: {}, baseUrl: "https://api.deepseek.com" }).provenance, /^engine table/);
  for (const url of trusted) {
    assert.equal(isTrustedEngineOrigin(url), true, url);
    assert.equal(priceUsage(BIG, { model: "deepseek-v4-flash", env: {}, baseUrl: url }).costUsd, CALL_USD, url);
  }
  for (const url of untrusted) {
    assert.equal(isTrustedEngineOrigin(url), false, url);
    if (url) {
      assert.equal(resolvePricing("deepseek-v4-flash", {}, { baseUrl: url }), null, url);
      assert.equal(priceUsage(BIG, { model: "deepseek-v4-flash", env: {}, baseUrl: url }).costUsd, null, url);
      // A complete operator trio prices the same endpoint - the operator, not the model id, vouches for the rate.
      assert.equal(priceUsage(BIG, { model: "deepseek-v4-flash", env: OPERATOR_RATES, baseUrl: url }).costUsd, CALL_USD, url);
    }
  }
  // The environment's provider is the actual one when the call names none (RECKON_BASE_URL), for preflight and the legacy helper.
  assert.equal(resolvePricing("deepseek-v4-flash", { RECKON_BASE_URL: "https://api.deepseek.com.evil.test" }), null);
  assert.equal(estimateCostUsd(BIG, { RECKON_BASE_URL: "https://api.deepseek.com.evil.test" }), null, "the legacy helper keeps the table only in its trusted context");
  assert.equal(estimateCostUsd(BIG, {}), CALL_USD, "the legacy helper still prices the engine's own origin");
  assert.equal(estimateCostUsd(BIG, { ...OPERATOR_RATES, RECKON_BASE_URL: "http://127.0.0.1:1" }), CALL_USD);
  // Explicit zero rates for a custom local provider stay a real, known $0.
  const zero = priceUsage(BIG, { model: "local-llama", env: { RECKON_PRICE_INPUT_HIT: "0", RECKON_PRICE_INPUT_MISS: "0", RECKON_PRICE_OUTPUT: "0" }, baseUrl: "http://127.0.0.1:11434/v1" });
  assert.equal(zero.costUsd, 0);
  assert.equal(zero.status, "known");
  // A partial trio does not make an untrusted endpoint trusted; an unreadable rate is never a default.
  assert.equal(priceUsage(BIG, { model: "deepseek-v4-flash", env: { RECKON_PRICE_INPUT_MISS: "0.27" }, baseUrl: "https://unpriced.example.invalid/v1" }).costUsd, null);
  for (const bad of ["-1", "NaN", "Infinity", "0x10", "1e400", "abc"]) {
    assert.equal(priceUsage(BIG, { model: "gpt-4o", env: { ...OPERATOR_RATES, RECKON_PRICE_OUTPUT: bad }, baseUrl: "http://127.0.0.1:1" }).costUsd, null, bad);
  }
});

test("provider binding: preflight AND recording both use the request's provider - a capped DeepSeek-shaped id at another host is refused", async () => {
  const b = createRunBudget({ capUsd: 1, env: {} });
  await assert.rejects(b.acquire({ model: "deepseek-v4-flash", baseUrl: "https://unpriced.example.invalid/v1" }), (e) => isBudgetStop(e) && e.code === COST_UNKNOWN);
  assert.match(b.stopped.message, /no trusted price for this model at unpriced\.example\.invalid/);
  const r = createRunBudget({ capUsd: 1, env: {} });
  assert.equal(r.record({ model: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com@evil.test/v1", usage: SMALL })?.reason, COST_UNKNOWN);
  const ok = createRunBudget({ capUsd: 1, env: {} });
  const release = await ok.acquire({ model: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com/beta" });
  release();
  assert.equal(ok.record({ model: "deepseek-v4-flash", baseUrl: "https://api.deepseek.com/beta", usage: SMALL }), null);
  assert.equal(ok.snapshot().status, "known");
  const local = createRunBudget({ capUsd: 1, env: OPERATOR_RATES });
  (await local.acquire({ model: "deepseek-v4-flash", baseUrl: "http://127.0.0.1:9/v1" }))();
  assert.equal(local.stopped, null, "complete operator rates admit any provider");
});

test("usage validation: missing, partial, negative, fractional, non-finite and inconsistent usage is unknown - never a known, negative or NaN bill", () => {
  const env = {};
  const invalid = [
    { prompt_tokens: 100 },
    { completion_tokens: 100 },
    { prompt_tokens: 100, completion_tokens: null },
    { prompt_tokens: -1000, completion_tokens: -1000 },
    { prompt_tokens: 100, completion_tokens: -1 },
    { prompt_tokens: 1.5, completion_tokens: 1 },
    { prompt_tokens: NaN, completion_tokens: 1 },
    { prompt_tokens: Infinity, completion_tokens: 1 },
    { prompt_tokens: "100", completion_tokens: "10" },
    { prompt_tokens: Number.MAX_SAFE_INTEGER + 2, completion_tokens: 0 },
    { prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 101 },
    { prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: -1 },
    { prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 60, prompt_cache_miss_tokens: 60 },
    { prompt_tokens: 100, completion_tokens: 1, prompt_cache_miss_tokens: 101 },
    { prompt_tokens: 100, completion_tokens: 10, total_tokens: 50 },
    { prompt_tokens: 100, completion_tokens: 10, total_tokens: -110 },
    [],
    "usage",
    0
  ];
  for (const usage of invalid) {
    const label = JSON.stringify(usage);
    assert.equal(validateUsage(usage).ok, false, label);
    const p = priceUsage(usage, { model: "deepseek-v4-flash", env });
    assert.equal(p.costUsd, null, label);
    assert.equal(p.status, "unknown", label);
    assert.equal(estimateCostUsd(usage, env), null, `legacy estimateCostUsd(${label})`);
    assert.equal(estimateCostUsd(usage, env, "deepseek-v4-flash"), null, `model-aware estimateCostUsd(${label})`);
  }
  assert.match(priceUsage({ prompt_tokens: 100 }, { model: "deepseek-v4-flash", env }).reason, /carried no completion_tokens/);
  // Explicitly reported zero usage, priced, IS a known $0; a consistent cache split prices at the discount.
  const zero = priceUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, { model: "deepseek-v4-flash", env });
  assert.equal(zero.costUsd, 0);
  assert.equal(zero.status, "known");
  const split = priceUsage({ prompt_tokens: 1_000_000, prompt_cache_hit_tokens: 900_000, prompt_cache_miss_tokens: 100_000, completion_tokens: 20_000 }, { model: "deepseek-v4-flash", env });
  assert.ok(Math.abs(split.costUsd - 0.112) < 1e-9, String(split.costUsd));
  // A rate that overflows the dollar sum is not a number either.
  const huge = { RECKON_PRICE_INPUT_HIT: "1e308", RECKON_PRICE_INPUT_MISS: "1e308", RECKON_PRICE_OUTPUT: "1e308" };
  assert.equal(priceUsage({ prompt_tokens: 9_000_000_000, completion_tokens: 9_000_000_000 }, { model: "x", env: huge }).costUsd, null);
});

test("usage validation: invalid usage can never LOWER a chain's spend - the budget records it as unknown", () => {
  const b = createRunBudget({ capUsd: 1, env: {} });
  assert.equal(b.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: SMALL }), null);
  const before = b.chainSpentUsd;
  assert.equal(b.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: { prompt_tokens: -1_000_000, completion_tokens: -1_000_000 } })?.reason, COST_UNKNOWN);
  assert.equal(b.chainSpentUsd, before, "a negative usage was subtracted");
  assert.equal(b.snapshot().status, "partial");
  const off = budgetFromEnv({});
  off.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: { prompt_tokens: 100 } });
  assert.equal(off.snapshot().status, "unknown");
  assert.equal(off.spentUsd, 0);
  assert.equal(off.stopped, null, "with the cap off nothing stops");
});

test("resume: an explicit seed of unknown or invalid history under a cap stops cost-unknown; a fresh budget starts at a measured $0", async () => {
  const fresh = createRunBudget({ capUsd: 1, env: {} });
  assert.equal(fresh.snapshot().historyUnknown, false);
  (await fresh.acquire({ model: "deepseek-v4-flash" }))();
  assert.equal(fresh.stopped, null, "a never-seeded budget is a fresh chain");
  const unknownHistories = [
    null,
    undefined,
    {},
    { chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1 },
    { version: 2, chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1 },
    { version: 1, chainSpentUsd: null, chainUnknownCalls: 0, chainCalls: 1 },
    { version: 1, chainSpentUsd: "0.1", chainUnknownCalls: 0, chainCalls: 1 },
    { version: 1, chainSpentUsd: -5, chainUnknownCalls: 0, chainCalls: 1 },
    { version: 1, chainSpentUsd: NaN, chainUnknownCalls: 0, chainCalls: 1 },
    { version: 1, chainSpentUsd: 0.1, chainUnknownCalls: -1, chainCalls: 1 },
    { version: 1, chainSpentUsd: 0.1, chainUnknownCalls: 2, chainCalls: 1 },
    { version: 1, chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1.5 },
    { version: 1, chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1, currency: "EUR" },
    { version: 1, chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1, historyUnknown: "no" },
    "0.1",
    []
  ];
  for (const persisted of unknownHistories) {
    const label = JSON.stringify(persisted) ?? String(persisted);
    const b = createRunBudget({ capUsd: 1, env: {} });
    b.seed(persisted);
    assert.equal(b.stopped?.reason, COST_UNKNOWN, label);
    await assert.rejects(b.acquire({ model: "deepseek-v4-flash" }), (e) => isBudgetStop(e) && e.code === COST_UNKNOWN, label);
    assert.ok(b.chainSpentUsd >= 0, label);
  }
  // A record that says its history is unknown keeps saying so - a valid record with historyUnknown is still unknown.
  const tainted = createRunBudget({ capUsd: 1, env: {} });
  tainted.seed({ version: 1, chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1, historyUnknown: true });
  assert.equal(tainted.stopped?.reason, COST_UNKNOWN);
  const known = createRunBudget({ capUsd: 1, env: {} });
  known.seed({ version: 1, currency: "USD", chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1, historyUnknown: false });
  assert.equal(known.stopped, null, "a valid, fully known record continues");
  assert.equal(known.chainSpentUsd, 0.1);
});

test("resume: with the cap off an unknown history continues, and stays unknown in the status and in what is persisted (never laundered)", () => {
  const off = budgetFromEnv({});
  off.seed(null);
  assert.equal(off.stopped, null);
  off.record({ model: "deepseek-v4-flash", baseUrl: BASE, usage: SMALL });
  const s = off.snapshot();
  assert.equal(s.status, "known", "this process's own calls were priced");
  assert.equal(s.historyUnknown, true);
  assert.notEqual(s.chainStatus, "known", "the CHAIN is not known");
  const p = off.persisted();
  assert.equal(p.historyUnknown, true);
  // The next resume (another process) reads the persisted record back - still unknown, under a cap still refused.
  const next = createRunBudget({ capUsd: 5, env: {} });
  next.seed(JSON.parse(JSON.stringify(p)));
  assert.equal(next.stopped?.reason, COST_UNKNOWN);
  const nextOff = budgetFromEnv({});
  nextOff.seed(JSON.parse(JSON.stringify(p)));
  assert.equal(nextOff.persisted().historyUnknown, true);
});

async function withLoneFetch(handler, fn) {
  const before = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (...args) => {
    calls += 1;
    return handler(calls, ...args);
  };
  try {
    return await fn(() => calls);
  } finally {
    globalThis.fetch = before;
  }
}

const okJson = (usage) => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }], usage }), { status: 200, headers: { "content-type": "application/json" } });

test("lost dispatch: a fetch that throws after the request may have been billed is NOT retried under a cap - one request, cost-unknown", async () => {
  const lost = () => {
    throw new TypeError("connection closed after the request was accepted");
  };
  for (const stream of [false, true]) {
    const budget = budgetFromEnv({ RECKON_MAX_USD: "1", ...OPERATOR_RATES });
    await withLoneFetch((n) => (n === 1 ? lost() : stream ? textSse("ok", SMALL) : okJson(SMALL)), async (calls) => {
      const send = stream ? streamChatCompletion : chatCompletion;
      await assert.rejects(
        runWithBudget(budget, () => send({ apiKey: "k", model: "custom-test-model", baseUrl: "http://127.0.0.1:9", messages: [{ role: "user", content: "t" }] })),
        (e) => isBudgetStop(e) && e.code === COST_UNKNOWN
      );
      assert.equal(calls(), 1, `stream=${stream}: the potentially billed request was retried`);
    });
    assert.equal(budget.snapshot().status, "unknown");
    assert.match(budget.stopped.message, /dispatched but its response was lost/);
  }
});

test("lost dispatch: with the cap off the transport retries exactly as before - and the lost attempt is still counted as unknown", async () => {
  const budget = budgetFromEnv({ ...OPERATOR_RATES });
  await withLoneFetch((n) => {
    if (n === 1) throw new TypeError("socket hang up");
    return okJson(SMALL);
  }, async (calls) => {
    const out = await runWithBudget(budget, () => chatCompletion({ apiKey: "k", model: "custom-test-model", baseUrl: "http://127.0.0.1:9", messages: [{ role: "user", content: "t" }] }));
    assert.equal(out.choices[0].message.content, "ok");
    assert.equal(calls(), 2, "cap-off retry behaviour changed");
  });
  assert.equal(budget.stopped, null);
  assert.equal(budget.snapshot().status, "partial", "one priced call, one lost (unknown) attempt");
});

test("lost dispatch: a definite no-dispatch (connection refused) and an HTTP 503 refusal are still retried under a cap", async () => {
  const refused = () => {
    const e = new TypeError("fetch failed");
    e.cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:9"), { code: "ECONNREFUSED" });
    throw e;
  };
  const budget = budgetFromEnv({ RECKON_MAX_USD: "1", ...OPERATOR_RATES });
  await withLoneFetch((n) => (n === 1 ? refused() : n === 2 ? new Response("busy", { status: 503 }) : okJson(SMALL)), async (calls) => {
    const out = await runWithBudget(budget, () => chatCompletion({ apiKey: "k", model: "custom-test-model", baseUrl: "http://127.0.0.1:9", messages: [{ role: "user", content: "t" }] }));
    assert.equal(out.choices[0].message.content, "ok");
    assert.equal(calls(), 3);
  });
  assert.equal(budget.stopped, null);
  assert.equal(budget.snapshot().status, "known", "a refusal that billed nothing is not an unknown cost");
});

test("lost dispatch: a malformed successful reply and a broken stream under a cap propagate BudgetStopError - no retry, no fallback", async () => {
  const malformed = budgetFromEnv({ RECKON_MAX_USD: "1", ...OPERATOR_RATES });
  await withLoneFetch(() => new Response("{not json", { status: 200, headers: { "content-type": "application/json" } }), async (calls) => {
    await assert.rejects(
      runWithBudget(malformed, () => chatCompletion({ apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9", messages: [{ role: "user", content: "t" }] })),
      (e) => isBudgetStop(e) && e.code === COST_UNKNOWN
    );
    await assert.rejects(runWithBudget(malformed, () => chatCompletion({ apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9", messages: [{ role: "user", content: "again" }] })), (e) => isBudgetStop(e));
    assert.equal(calls(), 1);
  });
  const broken = budgetFromEnv({ RECKON_MAX_USD: "1", ...OPERATOR_RATES });
  const brokenStream = () =>
    new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"par"}}]}\n\n'));
        c.error(new TypeError("terminated"));
      }
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
  await withLoneFetch(brokenStream, async (calls) => {
    await assert.rejects(
      runWithBudget(broken, () => streamChatCompletion({ apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9", messages: [{ role: "user", content: "t" }] })),
      (e) => isBudgetStop(e) && e.code === COST_UNKNOWN
    );
    assert.equal(calls(), 1);
  });
  // Cap off: the stream's own error is unchanged, and the call is counted as unknown.
  const off = budgetFromEnv({ ...OPERATOR_RATES });
  await withLoneFetch(brokenStream, async () => {
    await assert.rejects(runWithBudget(off, () => streamChatCompletion({ apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9", messages: [{ role: "user", content: "t" }] })), (e) => !isBudgetStop(e));
  });
  assert.equal(off.snapshot().status, "unknown");
});

test("lost dispatch: a cancellation keeps its precedence - the caller's abort propagates, the call is unknown, the budget is not stopped", async () => {
  const budget = budgetFromEnv({ RECKON_MAX_USD: "1", ...OPERATOR_RATES });
  const controller = new AbortController();
  await withLoneFetch(async (n, url, init) => {
    controller.abort(new DOMException("cancelled by the operator", "AbortError"));
    const e = new DOMException("The operation was aborted.", "AbortError");
    throw e;
  }, async (calls) => {
    await assert.rejects(
      runWithBudget(budget, () => chatCompletion({ apiKey: "k", model: "m", baseUrl: "http://127.0.0.1:9", signal: controller.signal, messages: [{ role: "user", content: "t" }] })),
      (e) => !isBudgetStop(e) && e.name === "AbortError"
    );
    assert.equal(calls(), 1);
  });
  assert.equal(budget.stopped, null, "a cancellation did not become cost-unknown");
  assert.equal(budget.snapshot().status, "unknown");
});

test("lost dispatch: a REAL local stub that accepts the body then drops the connection receives exactly one request under a cap", async () => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      requests += 1;
      JSON.parse(Buffer.concat(chunks).toString("utf8")); // the body was accepted in full
      req.socket.destroy();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const capped = budgetFromEnv({ RECKON_MAX_USD: "1", ...OPERATOR_RATES });
    await assert.rejects(
      runWithBudget(capped, () => chatCompletion({ apiKey: "k", model: "custom-test-model", baseUrl: base, messages: [{ role: "user", content: "t" }] })),
      (e) => isBudgetStop(e) && e.code === COST_UNKNOWN
    );
    assert.equal(requests, 1, "a capped run re-sent a potentially billed request");
    assert.equal(capped.snapshot().status, "unknown");
    // The same stub with the cap off: the historical transport retries (default maxRetries 2) - three requests.
    requests = 0;
    const off = budgetFromEnv({ ...OPERATOR_RATES });
    await assert.rejects(runWithBudget(off, () => chatCompletion({ apiKey: "k", model: "custom-test-model", baseUrl: base, messages: [{ role: "user", content: "t" }] })), (e) => !isBudgetStop(e));
    assert.equal(requests, 3);
    assert.equal(off.snapshot().unknownCalls, 3);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
