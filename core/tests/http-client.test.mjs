// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  chatCompletion,
  pingApi,
  streamChatCompletion,
  ReckonError
} from "../scripts/lib/llm.mjs";
import { buildJsonResponse, buildSseResponse, installFetchMock, setEnv } from "./helpers.mjs";

function withApiKey(fn) {
  const restore = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      restoreBase();
      restore();
    });
}

test("pingApi: returns available when /models responds 200", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () => buildJsonResponse({ data: [] }));
    try {
      const result = await pingApi();
      assert.equal(result.available, true);
      assert.equal(mock.calls[0].url, "https://api.example.com/models");
      assert.equal(mock.calls[0].init.method, "GET");
      assert.equal(mock.calls[0].init.headers.Authorization, "Bearer sk-test");
    } finally {
      mock.restore();
    }
  });
});

test("pingApi: surfaces safe HTTP authority/status/cause without the provider body", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () =>
      new Response("forbidden; credential=do-not-echo", { status: 403, headers: { "content-type": "text/plain" } })
    );
    try {
      const result = await pingApi();
      assert.equal(result.available, false);
      assert.equal(result.detail, "API error from api.example.com: HTTP 403 (forbidden)");
    } finally {
      mock.restore();
    }
  });
});

test("pingApi: returns helpful detail when no key", async () => {
  const restore = setEnv("RECKON_API_KEY", undefined);
  try {
    const result = await pingApi();
    assert.equal(result.available, false);
    assert.match(result.detail, /RECKON_API_KEY/);
  } finally {
    restore();
  }
});

test("chatCompletion: posts to /chat/completions with payload", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () =>
      buildJsonResponse({
        choices: [
          { index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }
        ],
        usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 }
      })
    );
    try {
      const result = await chatCompletion({
        model: "deepseek-chat",
        messages: [{ role: "user", content: "hi" }],
        temperature: 0.2
      });
      assert.equal(result.choices[0].message.content, "hi");
      const call = mock.calls[0];
      assert.equal(call.url, "https://api.example.com/chat/completions");
      assert.equal(call.init.method, "POST");
      const body = JSON.parse(call.init.body);
      assert.equal(body.model, "deepseek-chat");
      assert.equal(body.stream, false);
      assert.equal(body.temperature, 0.2);
      assert.equal(body.messages.length, 1);
      assert.equal(body.messages[0].role, "user");
      assert.ok(body.messages[0].content.startsWith("hi\n\n[Reckon communication language]"));
      assert.match(body.messages[0].content, /explicitly requested by the human.*priority/);
    } finally {
      mock.restore();
    }
  });
});

test("chatCompletion: throws ReckonError on non-retryable non-2xx", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () =>
      new Response("bad request; credential=do-not-echo", { status: 400, headers: { "content-type": "text/plain" } })
    );
    try {
      await assert.rejects(
        chatCompletion({ model: "deepseek-v4-flash", messages: [{ role: "user", content: "x" }] }),
        (error) => {
          assert.ok(error instanceof ReckonError);
          assert.equal(error.status, 400);
          assert.equal(error.body, null, "arbitrary provider response bodies are not relayed");
          assert.equal(error.message, "API error from api.example.com: HTTP 400 (bad request)");
          return true;
        }
      );
      // 400 must not be retried.
      assert.equal(mock.calls.length, 1);
    } finally {
      mock.restore();
    }
  });
});

test("chatCompletion: retries 429 then succeeds", async () => {
  await withApiKey(async () => {
    let call = 0;
    const mock = installFetchMock(async () => {
      call += 1;
      if (call === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "content-type": "text/plain", "retry-after": "0" }
        });
      }
      return buildJsonResponse({
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }]
      });
    });
    try {
      const result = await chatCompletion({
        model: "deepseek-v4-flash",
        messages: [{ role: "user", content: "x" }]
      });
      assert.equal(result.choices[0].message.content, "ok");
      assert.equal(mock.calls.length, 2, "should retry once after 429");
    } finally {
      mock.restore();
    }
  });
});

test("chatCompletion: thinking parameter is forwarded in the body", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () =>
      buildJsonResponse({
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }]
      })
    );
    try {
      await chatCompletion({
        model: "deepseek-v4-pro",
        thinking: { type: "enabled", reasoning_effort: "max" },
        messages: [{ role: "user", content: "x" }]
      });
      const body = JSON.parse(mock.calls[0].init.body);
      assert.deepEqual(body.thinking, { type: "enabled", reasoning_effort: "max" });
      assert.equal(body.model, "deepseek-v4-pro");
    } finally {
      mock.restore();
    }
  });
});

test("chatCompletion: prefix appends a prefix assistant message (FEEDBACK §5.5)", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () =>
      buildJsonResponse({
        choices: [{ index: 0, message: { role: "assistant", content: '"findings":[]}' }, finish_reason: "stop" }]
      })
    );
    try {
      await chatCompletion({
        model: "deepseek-v4-pro",
        messages: [{ role: "user", content: "review this" }],
        prefix: "{"
      });
      const body = JSON.parse(mock.calls[0].init.body);
      const last = body.messages[body.messages.length - 1];
      assert.deepEqual(last, { role: "assistant", content: "{", prefix: true });
      // No prefix -> no trailing assistant message.
      mock.calls.length = 0;
      await chatCompletion({ model: "deepseek-v4-pro", messages: [{ role: "user", content: "x" }] });
      const body2 = JSON.parse(mock.calls[0].init.body);
      assert.notEqual(body2.messages[body2.messages.length - 1].role, "assistant");
    } finally {
      mock.restore();
    }
  });
});

test("chatCompletion: missing API key throws", async () => {
  const restore = setEnv("RECKON_API_KEY", undefined);
  try {
    await assert.rejects(
      chatCompletion({ model: "deepseek-chat", messages: [{ role: "user", content: "x" }] }),
      /RECKON_API_KEY is not set/
    );
  } finally {
    restore();
  }
});

test("streamChatCompletion: accumulates streamed deltas", async () => {
  await withApiKey(async () => {
    const events = [
      { choices: [{ delta: { role: "assistant" } }] },
      { choices: [{ delta: { content: "Hel" } }] },
      { choices: [{ delta: { content: "lo!" } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }], usage: { total_tokens: 12 } }
    ];
    const mock = installFetchMock(async () => buildSseResponse(events));
    const progress = [];
    try {
      const result = await streamChatCompletion({
        model: "deepseek-chat",
        messages: [{ role: "user", content: "hi" }],
        onProgress: (event) => progress.push(typeof event === "string" ? event : event.message)
      });
      assert.equal(result.message.role, "assistant");
      assert.equal(result.message.content, "Hello!");
      assert.equal(result.finishReason, "stop");
      assert.deepEqual(result.usage, { total_tokens: 12 });
      assert.ok(progress.some((m) => m && m.includes("Calling")));
    } finally {
      mock.restore();
    }
  });
});

test("streamChatCompletion: reconstructs tool_calls across deltas", async () => {
  await withApiKey(async () => {
    const events = [
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: "call_1", type: "function", function: { name: "get_" } }
              ]
            }
          }
        ]
      },
      {
        choices: [
          { delta: { tool_calls: [{ index: 0, function: { name: "weather" } }] } }
        ]
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: "{\"city\":\"Moscow\"}" } }]
            },
            finish_reason: "tool_calls"
          }
        ]
      }
    ];
    const mock = installFetchMock(async () => buildSseResponse(events));
    try {
      const result = await streamChatCompletion({
        model: "deepseek-chat",
        messages: [{ role: "user", content: "weather" }]
      });
      assert.equal(result.finishReason, "tool_calls");
      assert.equal(result.message.content, "");
      const toolCalls = result.message.tool_calls;
      assert.equal(toolCalls.length, 1);
      assert.equal(toolCalls[0].id, "call_1");
      assert.equal(toolCalls[0].function.name, "get_weather");
      assert.equal(toolCalls[0].function.arguments, '{"city":"Moscow"}');
      // The accumulator should strip the internal `index` field.
      assert.equal(toolCalls[0].index, undefined);
    } finally {
      mock.restore();
    }
  });
});

test("streamChatCompletion: captures reasoning_content", async () => {
  await withApiKey(async () => {
    const events = [
      { choices: [{ delta: { reasoning_content: "Let me think " } }] },
      { choices: [{ delta: { reasoning_content: "carefully." } }] },
      { choices: [{ delta: { content: "Answer." }, finish_reason: "stop" }] }
    ];
    const mock = installFetchMock(async () => buildSseResponse(events));
    try {
      const result = await streamChatCompletion({
        model: "deepseek-reasoner",
        messages: [{ role: "user", content: "deep" }]
      });
      assert.equal(result.message.reasoning_content, "Let me think carefully.");
      assert.equal(result.message.content, "Answer.");
    } finally {
      mock.restore();
    }
  });
});

test("streamChatCompletion: throws ReckonError on non-retryable non-2xx", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () =>
      new Response("bad", { status: 400, headers: { "content-type": "text/plain" } })
    );
    try {
      await assert.rejects(
        streamChatCompletion({
          model: "deepseek-v4-flash",
          messages: [{ role: "user", content: "x" }]
        }),
        (error) => error instanceof ReckonError && error.status === 400
      );
      assert.equal(mock.calls.length, 1);
    } finally {
      mock.restore();
    }
  });
});

test("streamChatCompletion: sends stream_options.include_usage and thinking", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () =>
      buildSseResponse([
        { choices: [{ delta: { content: "x" }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }
      ])
    );
    try {
      const result = await streamChatCompletion({
        model: "deepseek-v4-flash",
        thinking: { type: "disabled" },
        messages: [{ role: "user", content: "x" }]
      });
      const body = JSON.parse(mock.calls[0].init.body);
      assert.deepEqual(body.stream_options, { include_usage: true });
      assert.deepEqual(body.thinking, { type: "disabled" });
      assert.deepEqual(result.usage, { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    } finally {
      mock.restore();
    }
  });
});
