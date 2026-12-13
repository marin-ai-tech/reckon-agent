// SPDX-License-Identifier: AGPL-3.0-or-later
// pet-insights (PET-1): the per-call `maxRetries` option of the shared provider adapter. `maxRetries: 0` makes a 429,
// a 5xx or a dropped connection exactly ONE HTTP request (what `insights --rewrite` needs); without the option, or
// with an invalid value, the transport keeps its default bounded retry. Local server only, no external network.
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { chatCompletion, streamChatCompletion } from "../scripts/lib/llm.mjs";
import { withModelStage, currentModelStage, observeModelCalls } from "../scripts/lib/model-stage.mjs";

const KEY = "sk-test-llm-retry-0000000000000000";
const MESSAGES = [{ role: "user", content: "x" }];

async function localServer(handler) {
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits += 1;
    const n = hits;
    req.resume();
    req.on("end", () => handler(req, res, n));
  });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    get hits() {
      return hits;
    },
    close: () =>
      new Promise((resolve) => {
        srv.closeAllConnections?.();
        srv.close(resolve);
      })
  };
}

const status = (code) => (req, res) => {
  res.writeHead(code, { "Content-Type": "application/json", "retry-after": "1" });
  res.end("{}");
};
const drop = (req) => req.socket.destroy();
const okJson = (req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "hi" } }] }));
};
const okStream = (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
};

for (const [name, handler] of [["HTTP 500", status(500)], ["HTTP 429", status(429)], ["a dropped connection", drop]]) {
  test(`chatCompletion maxRetries:0 on ${name}: exactly one HTTP request, then the error`, async () => {
    const s = await localServer(handler);
    const events = [];
    try {
      await assert.rejects(observeModelCalls(e => events.push(e), () => withModelStage('consistency', () =>
        chatCompletion({ apiKey: KEY, baseUrl: s.url, messages: MESSAGES, maxRetries: 0, timeoutMs: 10_000 }))));
      assert.equal(s.hits, 1);
      assert.equal(events.at(-1).outcome, 'failed');
      assert.equal(events.at(-1).usage, null);
      assert.equal(events.at(-1).attempts, 1);
      assert.ok(events.every(e => e.stage === 'consistency' && e.callId === events[0].callId));
      assert.ok(!JSON.stringify(events).includes(KEY));
    } finally {
      await s.close();
    }
  });

  test(`streamChatCompletion maxRetries:0 on ${name}: exactly one HTTP request, then the error`, async () => {
    const s = await localServer(handler);
    try {
      await assert.rejects(streamChatCompletion({ apiKey: KEY, baseUrl: s.url, messages: MESSAGES, maxRetries: 0, timeoutMs: 10_000 }));
      assert.equal(s.hits, 1);
    } finally {
      await s.close();
    }
  });
}

test("default chatCompletion (no maxRetries) still retries a transient 500 and succeeds", async () => {
  const s = await localServer((req, res, n) => (n === 1 ? status(500)(req, res) : okJson(req, res)));
  const events = [];
  try {
    const body = await observeModelCalls(e => events.push(e), () => withModelStage('execution', () =>
      chatCompletion({ apiKey: KEY, baseUrl: s.url, messages: [{ role: 'user', content: 'SCHEMA RECOVERY TASK CONTRACT CONSISTENCY You assess a delivered result RESULT CORRECTION' }], timeoutMs: 10_000 })));
    assert.equal(body.choices[0].message.content, "hi");
    assert.equal(s.hits, 2);
    assert.ok(events.every(e => e.stage === 'execution'));
    assert.equal(new Set(events.map(e => e.callId)).size, 1);
    assert.deepEqual(events.filter(e => e.type === 'attempt-start').map(e => e.attempt), [1, 2]);
    assert.deepEqual(events.filter(e => e.type === 'attempt-headers').map(e => e.status), [500, 200]);
    assert.equal(events.at(-1).outcome, 'completed');
    assert.equal(events.at(-1).usage, null, 'absent usage is not zero cost');
  } finally {
    await s.close();
  }
});

test("default streamChatCompletion (no maxRetries) still retries a transient 429 and succeeds", async () => {
  const s = await localServer((req, res, n) => (n === 1 ? status(429)(req, res) : okStream(req, res)));
  try {
    const out = await streamChatCompletion({ apiKey: KEY, baseUrl: s.url, messages: MESSAGES, timeoutMs: 10_000 });
    assert.equal(out.message.content, "hi");
    assert.equal(s.hits, 2);
    const events = [];
    const delayed = await localServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      setTimeout(() => res.end('data: {"choices":[{"delta":{"content":"body"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":1,"prompt_tokens_details":{"cached_tokens":2}}}\n\ndata: [DONE]\n\n'), 35);
    });
    try {
      await observeModelCalls(e => { events.push(e); if(e.usage) e.usage.prompt_tokens_details.cached_tokens=99; throw Error('broken observer'); }, () => Promise.all(['execution', 'acceptance'].map(stage =>
        withModelStage(stage, async () => {
          await Promise.resolve();
          assert.equal(currentModelStage(), stage);
          const result=await streamChatCompletion({ apiKey: KEY, baseUrl: delayed.url, messages: MESSAGES, maxRetries: 0 });
          assert.equal(result.usage.prompt_tokens_details.cached_tokens,2,'observer cannot mutate returned nested usage');
          await withModelStage('evidence-recovery', async () => { await Promise.resolve(); assert.equal(currentModelStage(), 'evidence-recovery'); });
          assert.equal(currentModelStage(), stage);
        }))));
      const ends = events.filter(e => e.type === 'call-end');
      assert.deepEqual(ends.map(e => e.stage).sort(), ['acceptance', 'execution']);
      assert.equal(new Set(ends.map(e => e.callId)).size, 2);
      for (const end of ends) {
        const headers = events.find(e => e.callId === end.callId && e.type === 'attempt-headers');
        assert.ok(end.elapsedMs > headers.headersMs, 'whole response is measured, not headers alone');
        assert.equal(end.usage.prompt_tokens,3); assert.equal(end.usage.completion_tokens,1);
      }
      assert.equal(currentModelStage(), 'auxiliary');
    } finally { await delayed.close(); }
  } finally {
    await s.close();
  }
});

test("an invalid maxRetries value keeps the default retry", async () => {
  for (const maxRetries of [-1, 1.5, "0", null]) {
    const s = await localServer((req, res, n) => (n === 1 ? status(503)(req, res) : okJson(req, res)));
    try {
      await chatCompletion({ apiKey: KEY, baseUrl: s.url, messages: MESSAGES, maxRetries, timeoutMs: 10_000 });
      assert.equal(s.hits, 2, `maxRetries ${JSON.stringify(maxRetries)}`);
    } finally {
      await s.close();
    }
  }
});
