// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (pet-drop-suggestions, correction round 2): the per-call retry budget of chatCompletion and
// streamChatCompletion. `maxRetries: 0` means exactly ONE actual HTTP request on a 500, a 429 or a network error (what
// `suggest` needs); without the option - or with a value that is not a non-negative integer - the transport keeps its
// default bounded retry (DEFAULT_MAX_RETRIES = 2, i.e. three requests), so every existing caller behaves as before.
import test from "node:test";
import assert from "node:assert/strict";

import { chatCompletion, streamChatCompletion, perCallMaxRetries, ReckonError } from "../scripts/lib/llm.mjs";
import { installFetchMock, buildJsonResponse, buildSseResponse } from "./helpers.mjs";

const BASE = { apiKey: "test-key-not-real", baseUrl: "http://provider.invalid", messages: [{ role: "user", content: "hi" }] };
// retry-after: 1 keeps the default-retry cases at about one second per retry.
const status = (code) => () => buildJsonResponse({ error: { message: `scripted ${code}` } }, { status: code, headers: { "retry-after": "1" } });
const networkError = () => {
  throw new TypeError("fetch failed (scripted network error)");
};
const okStream = () => buildSseResponse([{ choices: [{ delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }]);
const okJson = () => buildJsonResponse({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });

// The attempt is counted BEFORE the scripted answer, so a thrown network error is counted too.
async function attempt(fn, impl) {
  let count = 0;
  const mock = installFetchMock((url, init) => impl(url, init, count++));
  try {
    let error = null;
    let value = null;
    try {
      value = await fn();
    } catch (e) {
      error = e;
    }
    return { calls: count, error, value };
  } finally {
    mock.restore();
  }
}

test("perCallMaxRetries: only a non-negative integer overrides the default", () => {
  assert.equal(perCallMaxRetries(0), 0);
  assert.equal(perCallMaxRetries(3), 3);
  for (const v of [undefined, null, -1, 1.5, "0", NaN, Infinity]) assert.equal(perCallMaxRetries(v), undefined, String(v));
});

for (const [name, call] of [
  ["streamChatCompletion", (o) => streamChatCompletion({ ...BASE, ...o })],
  ["chatCompletion", (o) => chatCompletion({ ...BASE, ...o })]
]) {
  test(`${name}: maxRetries 0 makes exactly one request on HTTP 500, 429 and a network error`, async () => {
    for (const [label, impl] of [["500", status(500)], ["429", status(429)], ["network", networkError]]) {
      const r = await attempt(() => call({ maxRetries: 0 }), impl);
      assert.equal(r.calls, 1, `${label}: one actual request`);
      assert.ok(r.error, `${label}: the failure is thrown, not swallowed`);
      if (label !== "network") {
        assert.ok(r.error instanceof ReckonError, `${label}: ${r.error}`);
        assert.equal(r.error.status, Number(label));
      }
    }
  });

  test(`${name}: without the option the default retry is kept (three requests on a persistent 500)`, async () => {
    const r = await attempt(() => call({}), status(500));
    assert.equal(r.calls, 3);
    assert.equal(r.error?.status, 500);
  });

  test(`${name}: a value that is not a non-negative integer keeps the default retry`, async () => {
    const r = await attempt(() => call({ maxRetries: -1 }), status(503));
    assert.equal(r.calls, 3);
  });

  test(`${name}: the default still recovers from a transient network error`, async () => {
    const good = name === "chatCompletion" ? okJson : okStream;
    const r = await attempt(() => call({}), (url, init, n) => (n === 0 ? networkError() : good()));
    assert.equal(r.error, null, String(r.error));
    assert.equal(r.calls, 2, "one failed request, one retry");
  });
}
