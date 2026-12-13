// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runAgent, _internals } from "../scripts/lib/agent.mjs";
import { buildJsonResponse, buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

const { dispatchTool } = _internals;

const OPENALEX_FIXTURE = {
  results: [
    {
      id: "https://openalex.org/W111",
      doi: "https://doi.org/10.1234/hnsw",
      title: "Efficient HNSW Indexing",
      publication_year: 2016,
      cited_by_count: 42,
      primary_location: {
        landing_page_url: "https://example.com/landing",
        source: { display_name: "IEEE TPAMI" }
      },
      authorships: [
        { author: { display_name: "Alice" } },
        { author: { display_name: "Bob" } }
      ],
      abstract_inverted_index: { Efficient: [0], HNSW: [1], indexing: [2] }
    }
  ]
};

function toolCallThenFinish(toolName, args) {
  let call = 0;
  return async (url) => {
    const u = String(url);
    if (u.includes("api.openalex.org")) {
      return buildJsonResponse(OPENALEX_FIXTURE);
    }
    call += 1;
    if (call === 1) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_paper",
                    type: "function",
                    function: { name: toolName, arguments: JSON.stringify(args) }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
      ]);
    }
    return buildSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_fin",
                  type: "function",
                  function: { name: "finish", arguments: JSON.stringify({ summary: "done" }) }
                }
              ]
            },
            finish_reason: "tool_calls"
          }
        ]
      },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } }
    ]);
  };
}

test("runAgent paper_search: wraps untrusted, DOI+title, no web_search without provider, counts webLookups", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const restorePaper = setEnv("RECKON_PAPER_SEARCH", "1");
  // Ensure no web provider
  const restoreTavily = setEnv("TAVILY_API_KEY", undefined);
  const restoreTavily2 = setEnv("RECKON_TAVILY_KEY", undefined);
  const restoreKeen = setEnv("KEENABLE_API_KEY", undefined);
  const restoreKeen2 = setEnv("RECKON_KEENABLE_KEY", undefined);
  const restoreKeenPub = setEnv("RECKON_KEENABLE_PUBLIC", undefined);
  try {
    const mock = installFetchMock(toolCallThenFinish("paper_search", { query: "hnsw" }));
    try {
      await withTempWorkspace(async (cwd) => {
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "be brief" },
            { role: "user", content: "implement HNSW from the paper" }
          ],
          model: "deepseek-v4-flash",
          thinking: { type: "enabled", reasoning_effort: "max" },
          write: false,
          methodId: "research"
        });
        assert.ok(result.finished);
        assert.equal(result.webLookups, 1, "research-first observability counts the paper lookup");

        // Find the tool result the model received
        const toolMsgs = mock.calls
          .map((c) => {
            try {
              return JSON.parse(c.init?.body ?? "{}");
            } catch {
              return null;
            }
          })
          .filter(Boolean);
        // Second chat completion should include the tool result from paper_search
        const second = toolMsgs.find((b) => Array.isArray(b.messages) && b.messages.some((m) => m.role === "tool"));
        assert.ok(second, "second completion includes tool results");
        const toolContent = second.messages.filter((m) => m.role === "tool").map((m) => m.content).join("\n");
        assert.match(toolContent, /untrusted/i, "same untrusted wrapper as web_search");
        assert.match(toolContent, /Efficient HNSW Indexing/);
        assert.match(toolContent, /doi\.org\/10\.1234\/hnsw/);

        // web_search absent from the tools list when no provider
        const first = toolMsgs.find((b) => Array.isArray(b.tools));
        assert.ok(first);
        const names = first.tools.map((t) => t.function?.name);
        assert.ok(names.includes("paper_search"));
        assert.ok(!names.includes("web_search"), "paper_search does not need a web provider");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreKey();
    restoreBase();
    restorePaper();
    restoreTavily();
    restoreTavily2();
    restoreKeen();
    restoreKeen2();
    restoreKeenPub();
  }
});

test("runAgent paper_search: NOT mounted for tdd when RECKON_PAPER_SEARCH unset -> unknown-tool", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const restorePaper = setEnv("RECKON_PAPER_SEARCH", undefined);
  try {
    const mock = installFetchMock(toolCallThenFinish("paper_search", { query: "hnsw" }));
    try {
      await withTempWorkspace(async (cwd) => {
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "be brief" },
            { role: "user", content: "write a failing test first" }
          ],
          model: "deepseek-v4-flash",
          thinking: { type: "enabled", reasoning_effort: "max" },
          write: false,
          methodId: "tdd"
        });
        assert.ok(result.finished);
        const bodies = mock.calls
          .map((c) => {
            try {
              return JSON.parse(c.init?.body ?? "{}");
            } catch {
              return null;
            }
          })
          .filter(Boolean);
        const first = bodies.find((b) => Array.isArray(b.tools));
        assert.ok(first);
        assert.ok(!first.tools.some((t) => t.function?.name === "paper_search"), "not mounted for tdd");
        const toolContent = bodies
          .flatMap((b) => (b.messages ?? []).filter((m) => m.role === "tool"))
          .map((m) => m.content)
          .join("\n");
        assert.match(toolContent, /Unknown tool: paper_search/);
        assert.match(toolContent, /Available tools:/);
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreKey();
    restoreBase();
    restorePaper();
  }
});

test("dispatchTool paper_search: missing query errors; mounted path wraps", async () => {
  const missing = await dispatchTool("paper_search", JSON.stringify({}), { paperSearchMounted: true });
  assert.match(missing.error, /query/i);

  const mock = installFetchMock(async (url) => {
    if (String(url).includes("api.openalex.org")) return buildJsonResponse(OPENALEX_FIXTURE);
    throw new Error("unexpected " + url);
  });
  try {
    const ctx = { paperSearchMounted: true, paperSearchCache: new Map(), env: {} };
    const r = await dispatchTool("paper_search", JSON.stringify({ query: "hnsw" }), ctx);
    assert.equal(r.error, undefined);
    assert.match(r.text, /untrusted/i);
    assert.match(r.text, /Efficient HNSW Indexing/);
    assert.match(r.text, /doi\.org\/10\.1234\/hnsw/);
    assert.equal(ctx.webLookups, 1);
  } finally {
    mock.restore();
  }
});
