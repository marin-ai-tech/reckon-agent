// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0: a transport deadline may settle before the agent watchdog's timer callback.
import test from "node:test";
import assert from "node:assert/strict";
import { runAgent } from "../scripts/lib/agent.mjs";
import { withRunDeadline } from "../scripts/lib/run-deadline.mjs";
import { withTempWorkspace, installFetchMock, buildJsonResponse, buildSseResponse } from "./helpers.mjs";

const env = { RECKON_PLAN: "0", RECKON_MEMORY: "0", RECKON_MAX_USD: "0", RECKON_JUDGES: "off", RECKON_SEMANTIC_CLASSIFY: "0" };
const finish = () => buildSseResponse([
  { choices: [{ delta: { tool_calls: [{ index: 0, id: "done", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "The requested explanation is complete. The available options have been compared and their practical tradeoffs described." }) } }] }, finish_reason: "tool_calls" }] },
  { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
]);

async function scenario({ retry = false, inherited = false, programmatic = false, expire = true, cancel = false }, check) {
  await withTempWorkspace(async cwd => {
    const now = Date.now, deadline = now() + 60_000, caller = new AbortController();
    let calls = 0, virtualNow = null;
    const progress = [];
    const mock = installFetchMock((_url, init) => {
      calls++;
      assert.ok(JSON.parse(init.body).tools.some(t => t.function.name === "finish"), "the fixture reaches an actual agent turn");
      if (retry && calls === 1) return buildJsonResponse({ error: { message: "fixture shape refusal" } }, { status: 400 });
      if (!expire && calls > 1) return finish();
      // Advance the observed wall clock in the fetch callback, before either real timer can run. No sleep/race.
      if (expire) { virtualNow = programmatic ? now() + 120_000 : deadline + 1; Date.now = () => virtualNow; }
      if (cancel) caller.abort();
      throw new DOMException("fixture transport abort before watchdog callback", "AbortError");
    });
    try {
      const run = () => runAgent({ workspaceRoot: cwd, apiKey: "sk-fixture", baseUrl: "https://fixture.invalid", model: "deepseek-v4-flash",
        initialMessages: [{ role: "system", content: "Answer the user." }, { role: "user", content: "Explain the options." }],
        maxIterations: 2, ...(programmatic ? { runTimeoutMs: 60_000 } : { runDeadline: deadline + (inherited ? 60_000 : 0) }), signal: caller.signal, env,
        onProgress: e => progress.push(typeof e === "string" ? e : e.message ?? "") });
      const result = inherited ? await withRunDeadline(deadline, run) : await run();
      Date.now = now;
      await check({ result, calls, progress });
    } finally { Date.now = now; mock.restore(); }
  });
}

for (const [name, options] of [["first request", {}], ["thinking-off retry", { retry: true }], ["earlier inherited deadline", { inherited: true }], ["programmatic run clock", { programmatic: true }]]) {
  test(`run deadline ordering: ${name} is timeout before the watchdog callback`, async () => {
    await scenario(options, ({ result, calls, progress }) => {
      assert.equal(result.stopReason, "timeout", "an expired whole-run deadline is not a provider fault");
      assert.equal(calls, options.retry ? 2 : 1, "no provider dispatch or summary follows expiration");
      assert.ok(progress.some(s => /time limit reached/i.test(s)));
      assert.equal(progress.filter(s => /Model call failed:.*retrying/.test(s)).length, options.retry ? 1 : 0, "only the pre-deadline refusal may enter ordinary recovery");
      assert.ok(!progress.some(s => /Model call failed again/.test(s)), "expiration is not a second provider fault");
    });
  });
}
test("run deadline ordering: an early transport abort still uses ordinary recovery", async () => {
  await scenario({ expire: false }, ({ result, calls }) => {
    assert.equal(result.stopReason, "finished"); assert.equal(calls, 2);
  });
});
test("run deadline ordering: caller cancellation is not relabelled as a clock timeout", async () => {
  await scenario({ cancel: true }, ({ result }) => { assert.notEqual(result.stopReason, "timeout"); });
});
