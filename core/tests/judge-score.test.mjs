// SPDX-License-Identifier: AGPL-3.0-or-later
// LLM-as-a-Verifier (arXiv:2607.05391) G knob: a judge score is the EXPECTATION over the scoring-token
// logit distribution, not a coarse parsed integer. Pure core (extraction + expectation + independent
// scoring with injected calls) plus the llm.mjs logprobs plumbing through a mocked SSE stream.
import test from "node:test";
import assert from "node:assert/strict";

import {
  judgeLogprobsEnabled,
  extractScoreDistribution,
  expectedScore,
  scoreItemsIndependently,
  SCORE_TAIL_INSTRUCTION
} from "../scripts/lib/judge-score.mjs";
import { streamChatCompletion } from "../scripts/lib/llm.mjs";
import { installFetchMock, buildSseResponse, setEnv } from "./helpers.mjs";

const lp = (token, logprob, top = []) => ({ token, logprob, top_logprobs: top });

test("judgeLogprobsEnabled: default on, off for 0/false/off", () => {
  assert.equal(judgeLogprobsEnabled({}), true);
  assert.equal(judgeLogprobsEnabled({ RECKON_JUDGE_LOGPROBS: "0" }), false);
  assert.equal(judgeLogprobsEnabled({ RECKON_JUDGE_LOGPROBS: "off" }), false);
});

test("extractScoreDistribution: picks the LAST digit token; non-digit tops are dropped", () => {
  const content = [
    lp("SCORE", -0.1),
    lp(":", -0.1),
    lp(" 7", Math.log(0.6), [
      { token: " 7", logprob: Math.log(0.6) },
      { token: "8", logprob: Math.log(0.3) },
      { token: " ok", logprob: Math.log(0.1) }
    ])
  ];
  const found = extractScoreDistribution(content);
  assert.equal(found.emitted, 7);
  assert.deepEqual(found.dist.map((d) => d.value), [7, 8], "non-digit candidates carry no score meaning");
});

test("extractScoreDistribution: digit earlier in prose is not the score token trap — last digit wins", () => {
  const content = [lp("uses", -0.1), lp(" 3", -0.2), lp(" retries", -0.1), lp("SCORE", -0.1), lp(":", -0.1), lp("9", -0.05)];
  assert.equal(extractScoreDistribution(content).emitted, 9);
});

test("extractScoreDistribution: the EMITTED digit joins the dist even when top-k missed it (QA §L)", () => {
  const content = [
    lp("SCORE", -0.1),
    lp(":", -0.1),
    lp("7", Math.log(0.1), [
      { token: "8", logprob: Math.log(0.6) },
      { token: "9", logprob: Math.log(0.3) }
    ])
  ];
  const found = extractScoreDistribution(content);
  assert.deepEqual(found.dist.map((d) => d.value).sort(), [7, 8, 9], "the sampled digit is never excluded");
  // (0.1·7 + 0.6·8 + 0.3·9) / 1.0 = 8.2 — with the old exclusion this skewed to 8.33 toward the runners-up.
  const s = expectedScore({ content: "SCORE: 7", logprobs: content });
  assert.ok(Math.abs(s.score - 8.2) < 1e-9, `expected 8.2, got ${s.score}`);
  // No double-count when the emitted digit IS in the top-k under a different spelling.
  const dup = extractScoreDistribution([lp(" 7", Math.log(0.6), [{ token: "7", logprob: Math.log(0.6) }])]);
  assert.equal(dup.dist.length, 1, "same digit value is not double-counted");
});

test("expectedScore: renormalized expectation over the digit mass (the paper's φ-weighted score)", () => {
  const message = {
    content: "reasoning...\nSCORE: 7",
    logprobs: [lp("7", Math.log(0.6), [{ token: "7", logprob: Math.log(0.6) }, { token: "8", logprob: Math.log(0.2) }])]
  };
  const s = expectedScore(message);
  assert.equal(s.method, "logprobs");
  // mass 0.8 → (0.6·7 + 0.2·8)/0.8 = 7.25 — a continuous margin no discrete judge can express.
  assert.ok(Math.abs(s.score - 7.25) < 1e-9, `expected 7.25, got ${s.score}`);
});

test("expectedScore: discrete fallback from the SCORE tail, then from a bare trailing digit, else null", () => {
  assert.deepEqual(expectedScore({ content: "…\nSCORE: 6" }), { score: 6, method: "discrete" });
  assert.deepEqual(expectedScore({ content: "I rate this 8" }), { score: 8, method: "discrete" });
  assert.equal(expectedScore({ content: "no score here" }), null);
});

test("scoreItemsIndependently: averages votes per item; empty item scores 0; prompt carries the tail instruction", async () => {
  const prompts = [];
  const call = async (messages) => {
    prompts.push(messages[0].content);
    return { message: { content: "SCORE: 8", logprobs: [lp("8", Math.log(0.9), [{ token: "8", logprob: Math.log(0.9) }])] } };
  };
  const scores = await scoreItemsIndependently({ items: ["diff A", "", "diff C"], taskText: "task", call, votes: 2 });
  assert.equal(scores.length, 3);
  assert.ok(Math.abs(scores[0] - 8) < 1e-9);
  assert.equal(scores[1], 0, "an empty item is never sent to a judge");
  assert.ok(prompts.every((p) => p.includes(SCORE_TAIL_INSTRUCTION)), "every judge prompt demands the scoring tail");
  assert.equal(prompts.length, 4, "2 votes × 2 non-empty items");
});

test("scoreItemsIndependently: NO logprobs anywhere → null (caller keeps its comparative fallback)", async () => {
  const call = async () => ({ message: { content: "SCORE: 5" } }); // discrete only — no G advantage
  const scores = await scoreItemsIndependently({ items: ["diff A"], taskText: "task", call, votes: 1 });
  assert.equal(scores, null);
});

test("scoreItemsIndependently: a throwing vote is skipped, the other vote still counts", async () => {
  let n = 0;
  const call = async () => {
    n += 1;
    if (n === 1) throw new Error("transient");
    return { message: { content: "SCORE: 4", logprobs: [lp("4", Math.log(0.8), [{ token: "4", logprob: Math.log(0.8) }])] } };
  };
  const scores = await scoreItemsIndependently({ items: ["diff"], taskText: "t", call, votes: 2 });
  assert.ok(Math.abs(scores[0] - 4) < 1e-9);
});

test("llm plumbing: logprobs are requested and accumulated from the SSE stream", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  let sentBody = null;
  const mock = installFetchMock(async (_url, init) => {
    sentBody = JSON.parse(init.body);
    return buildSseResponse([
      { choices: [{ delta: { role: "assistant", content: "SCORE:" }, logprobs: { content: [lp("SCORE", -0.2), lp(":", -0.1)] } }] },
      { choices: [{ delta: { content: " 7" }, logprobs: { content: [lp(" 7", Math.log(0.7), [{ token: " 7", logprob: Math.log(0.7) }])] } }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } }
    ]);
  });
  try {
    const res = await streamChatCompletion({
      model: "deepseek-v4-flash",
      messages: [{ role: "user", content: "judge" }],
      thinking: { type: "disabled" },
      logprobs: true
    });
    assert.equal(sentBody.logprobs, true, "logprobs requested");
    assert.equal(sentBody.top_logprobs, 20, "default granularity G=20");
    assert.equal(res.message.content, "SCORE: 7");
    assert.equal(res.message.logprobs.length, 3, "per-token entries accumulated across chunks");
    const s = expectedScore(res.message);
    assert.equal(s.method, "logprobs");
    assert.ok(Math.abs(s.score - 7) < 1e-9);
  } finally {
    mock.restore();
    restoreBase();
    restoreKey();
  }
});

test("llm plumbing: without the option no logprobs field is sent and none attached", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  let sentBody = null;
  const mock = installFetchMock(async (_url, init) => {
    sentBody = JSON.parse(init.body);
    return buildSseResponse([{ choices: [{ delta: { role: "assistant", content: "ok" } }] }]);
  });
  try {
    const res = await streamChatCompletion({ model: "deepseek-v4-flash", messages: [{ role: "user", content: "x" }] });
    assert.ok(!("logprobs" in sentBody), "no logprobs field by default");
    assert.ok(!("logprobs" in res.message), "no logprobs attached by default");
  } finally {
    mock.restore();
    restoreBase();
    restoreKey();
  }
});
