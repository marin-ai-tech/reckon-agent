// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM opencode (`@opencode-ai/http-recorder`). Measured motivation: 324 uses of `installFetchMock`
// across 29 test files, every one handing the parser a body the TEST wrote as `data: ${json}\n\n` — one event
// per chunk, LF endings, no comments, no split JSON, no multi-byte character across a boundary. A real socket
// does all four, and the engine that refuses a model's unproven claim was asserting against a fiction of what
// the API returns.
//
// So this file does not mock fetch. It starts a REAL HTTP server that frames its SSE the way a real one can,
// drives the REAL streamChatCompletion through the REAL fetch, records the bytes, and replays them. The
// awkward framing is the instrument: each shape below is a way a stream legally arrives and a way a tidy mock
// never does.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import {
  CASSETTE_VERSION, recordingFetch, replayFetch, writeCassette, readCassette,
  redactHeaders, redactCassetteBody, matchExchange, installCassetteRecorder
} from "../scripts/lib/cassette.mjs";
import { streamChatCompletion } from "../scripts/lib/llm.mjs";
import { withTempWorkspace, setEnv } from "./helpers.mjs";

// Reasoning text with a multi-byte character positioned so a chunk boundary can fall INSIDE it.
const REASONING = "Проверяю контракт";
const ANSWER = "done";

/**
 * The awkward-but-legal stream, byte by byte:
 *   - an SSE comment (`: keepalive`) the spec allows and no mock sends
 *   - CRLF line endings
 *   - a data frame split MID-JSON across two writes
 *   - a split that falls inside a multi-byte UTF-8 character
 *   - two events in one write, and a frame with no trailing newline before [DONE]
 */
function awkwardSseBytes() {
  const ev = (o) => `data: ${JSON.stringify(o)}\r\n\r\n`;
  const head = ": keepalive\r\n\r\n" + ev({ choices: [{ delta: { role: "assistant" } }] });
  const reasoning = ev({ choices: [{ delta: { reasoning_content: REASONING } }] });
  const content = ev({ choices: [{ delta: { content: ANSWER } }] }) + ev({ usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } });
  const done = "data: [DONE]\r\n\r\n";

  const all = Buffer.from(head + reasoning + content + done, "utf8");
  // Find a byte index strictly inside the first multi-byte character of REASONING.
  const marker = Buffer.from(REASONING.slice(0, 1), "utf8"); // 2 bytes for Cyrillic
  const at = all.indexOf(marker);
  assert.ok(at > 0 && marker.length > 1, "the fixture must contain a multi-byte character to split");
  const cuts = [Math.floor(head.length / 2), at + 1, all.length - done.length + 4];
  const chunks = [];
  let prev = 0;
  for (const c of [...new Set(cuts)].sort((a, b) => a - b)) {
    chunks.push(all.subarray(prev, c));
    prev = c;
  }
  chunks.push(all.subarray(prev));
  return chunks.filter((c) => c.length > 0);
}

async function withSseServer(chunks, fn) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const body = [];
    req.on("data", (d) => body.push(d));
    req.on("end", async () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: Buffer.concat(body).toString("utf8") });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      for (const c of chunks) {
        res.write(c);
        await new Promise((r) => setImmediate(r)); // separate TCP writes, so the client really sees the boundaries
      }
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(url, seen);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const callModel = () =>
  streamChatCompletion({
    apiKey: "sk-test-not-a-real-key-000000000000",
    model: "deepseek-v4-flash",
    messages: [{ role: "user", content: "hi" }]
  });

test("the real parser survives a real stream: comments, CRLF, split JSON, split multi-byte character", async () => {
  const chunks = awkwardSseBytes();
  assert.ok(chunks.length >= 4, "the fixture splits the body into several writes");
  const restore = setEnv("RECKON_BASE_URL", null);
  await withSseServer(chunks, async (base) => {
    const undo = setEnv("RECKON_BASE_URL", base);
    try {
      const result = await callModel();
      // This is the assertion a fetch mock cannot make: the text survived boundaries that fell inside a
      // JSON frame and inside a UTF-8 character.
      assert.equal(result.message.reasoning_content, REASONING, "a multi-byte character split across chunks is not corrupted");
      assert.equal(result.message.content, ANSWER);
      assert.equal(result.usage?.total_tokens, 14);
    } finally {
      undo();
    }
  });
  restore();
});

test("record then replay: the same bytes, the same boundaries, the same parse", async () => {
  await withTempWorkspace(async (cwd) => {
    const chunks = awkwardSseBytes();
    const exchanges = [];
    let live;
    const undoBase = setEnv("RECKON_BASE_URL", null);
    await withSseServer(chunks, async (base, seen) => {
      const undo = setEnv("RECKON_BASE_URL", base);
      const previousFetch = globalThis.fetch;
      globalThis.fetch = recordingFetch({ fetchImpl: previousFetch, onExchange: (e) => exchanges.push(e) });
      try {
        live = await callModel();
      } finally {
        globalThis.fetch = previousFetch;
        undo();
      }
      assert.equal(seen.length, 1, "the request really went over HTTP");
      assert.match(seen[0].auth ?? "", /^Bearer sk-test/, "…with the key the client sends");
    });
    undoBase();

    // The recorder drains a teed branch detached from the caller, so give it the turn it needs to finish.
    for (let i = 0; i < 50 && exchanges.length === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(exchanges.length, 1, "one exchange recorded");
    const recorded = exchanges[0];
    assert.equal(recorded.request.method, "POST");
    assert.ok(recorded.response.chunks.length >= 2, "the recorded chunks preserve the framing, not one blob");

    const file = writeCassette(path.join(cwd, "cassettes", "awkward.json"), exchanges, { note: "local server" });
    const raw = fs.readFileSync(file, "utf8");
    assert.equal(readCassette(file).version, CASSETTE_VERSION);
    assert.ok(!raw.includes("sk-test-not-a-real-key-000000000000"), "a cassette never carries the key");
    assert.match(raw, /\*\*\*REDACTED\*\*\*/, "…it carries the redaction instead");

    // Replay with NO server running: the bytes come from the cassette, framed as recorded.
    const previousFetch = globalThis.fetch;
    globalThis.fetch = replayFetch(readCassette(file));
    let replayed;
    try {
      const undo = setEnv("RECKON_BASE_URL", "http://127.0.0.1:1"); // nothing listens here
      try {
        replayed = await callModel();
      } finally {
        undo();
      }
    } finally {
      globalThis.fetch = previousFetch;
    }
    // Not "replayed equals live" alone: two undefineds are equal, and the first draft of this test passed
    // that way. Assert the CONTENT first, then that replay reproduced it.
    assert.equal(live.message.reasoning_content, REASONING, "the live run really parsed the reasoning");
    assert.equal(replayed.message.reasoning_content, REASONING);
    assert.equal(replayed.message.content, live.message.content);
    assert.equal(replayed.message.content, ANSWER);
    assert.deepEqual(replayed.usage, live.usage, "replay reproduces the recorded run exactly");
    assert.equal(replayed.usage?.total_tokens, 14);
  });
});

test("redaction: secret headers and secrets in the body never reach the file", () => {
  const headers = redactHeaders({ Authorization: "Bearer sk-live-abc", "Content-Type": "application/json", "X-API-Key": "k" });
  assert.equal(headers.authorization, "***REDACTED***");
  assert.equal(headers["x-api-key"], "***REDACTED***");
  assert.equal(headers["content-type"], "application/json", "an ordinary header is preserved — a cassette must stay useful");
  assert.equal(redactHeaders(new Headers({ authorization: "Bearer x" })).authorization, "***REDACTED***");
  assert.equal(redactHeaders(undefined).authorization, undefined);
  // The body goes through the engine's own scrubber, so a cassette can never carry what a report cannot.
  assert.doesNotMatch(redactCassetteBody('{"key":"sk-live-1234567890abcdefghij"}'), /sk-live-1234567890abcdefghij/);
  assert.equal(redactCassetteBody(""), "");
  assert.equal(redactCassetteBody(null), "");
});

test("matchExchange prefers method+url and falls back to position; a miss is loud", async () => {
  const exchanges = [
    { request: { method: "POST", url: "https://a/x" }, response: { status: 200, chunks: [] } },
    { request: { method: "POST", url: "https://b/y" }, response: { status: 200, chunks: [] } }
  ];
  assert.equal(matchExchange(exchanges, "https://b/y", { method: "POST" }, 0).request.url, "https://b/y", "matched by identity, not by turn");
  assert.equal(matchExchange(exchanges, "https://unknown/", { method: "POST" }, 1).request.url, "https://b/y", "positional fallback");
  assert.equal(matchExchange(exchanges, "https://unknown/", { method: "POST" }, 5), null);
  await assert.rejects(() => replayFetch({ exchanges: [] })("https://a/", { method: "POST" }), /cassette miss/);
});

test("installCassetteRecorder is opt-in, restores fetch, and writes what it captured", async () => {
  await withTempWorkspace(async (cwd) => {
    assert.equal(installCassetteRecorder(null, { env: {} }), null, "no directory, no recorder");
    const before = globalThis.fetch;
    const rec = installCassetteRecorder(path.join(cwd, "out"), { env: {} });
    assert.notEqual(globalThis.fetch, before, "installed");
    const file = rec.stop();
    assert.equal(globalThis.fetch, before, "restored");
    assert.deepEqual(readCassette(file).exchanges, []);
  });
});
