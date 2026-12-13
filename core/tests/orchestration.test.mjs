// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";
import { stopResponse, readResponse, editResponse, isToolRequest } from "./orchestration-helpers.mjs";
import { runAgent, shouldAutoRetry, isPartialAtCapRetry, autoRetryEnabled } from "../scripts/lib/agent.mjs";
import { executeTaskRun, mergeRetryAccounting } from "../scripts/reckon-companion.mjs";
import { appendSteering, pendingSteering } from "../scripts/lib/inbox.mjs";

// FEEDBACK (audit #4 — orchestration wiring untested): the auto-retry chain was only covered at the predicate
// level with hand-built fixtures. These drive the REAL runAgent in-process (scripted fetch mock) and compose the
// REAL orchestration primitives exactly as executeTaskRun does — proving the chain works on real agent output,
// not fixtures. executeTaskRun invokes runAgent in-process (reckon-companion.mjs:1595/1663 etc.), so no
// subprocess or live API is needed.
const OPTS = (cwd) => ({
  workspaceRoot: cwd,
  initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "change hi to bye in a.txt" }],
  model: "deepseek-v4-flash",
  thinking: { type: "disabled" },
  write: true
});

function withKeys(fn) {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  return Promise.resolve().then(fn).finally(() => { restoreBase(); restoreKey(); });
}

test("auto-retry chain: a 0-edit capped run is retry-worthy, the retry lands the edit, accounting merges (audit #4)", async () => {
  await withKeys(() => withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "a.txt"), "hi\n", "utf8");

    // Attempt 1: the model only ever reads — it never edits — so it exhausts a tiny iteration budget with 0 edits.
    const mock1 = installFetchMock(async (_url, init) => (isToolRequest(init) ? readResponse("a.txt") : stopResponse()));
    const first = await runAgent({ ...OPTS(cwd), maxIterations: 2 });
    mock1.restore();

    assert.equal(first.editsApplied, 0, "attempt 1 made no edits");
    assert.equal(first.stopReason, "max_iterations", "attempt 1 exhausted its budget");
    assert.equal(shouldAutoRetry(first, { write: true }), true, "a 0-edit capped write IS retry-worthy (real result → real predicate)");
    assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8").trim(), "hi", "the file is unchanged after attempt 1");

    // Attempt 2 (fresh re-run, as executeTaskRun does for a 0-edit finish): edit once, then finish.
    let edited = false;
    const mock2 = installFetchMock(async (_url, init) => {
      if (!isToolRequest(init)) return stopResponse();
      if (!edited) { edited = true; return editResponse("a.txt", "hi", "bye"); }
      return stopResponse("done");
    });
    const retry = await runAgent({ ...OPTS(cwd), maxIterations: 6 });
    mock2.restore();

    assert.equal(retry.editsApplied, 1, "the retry applied the edit");
    assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8").trim(), "bye", "the retry actually changed the file on disk");

    const merged = mergeRetryAccounting(first, retry);
    assert.equal(merged.editsApplied, 1, "merged accounting sums both attempts (0 + 1)");
    assert.equal(merged.delivered, true, "merged run is delivered (the retry landed a surviving edit)");
    assert.equal(merged.stopReason, retry.stopReason, "merged keeps the retry's final outcome");

    // Exercise the actual tracked orchestrator. The inbox cursor advanced before the
    // zero-edit attempt ended, so the second attempt cannot simply claim it again.
    fs.writeFileSync(path.join(cwd, "a.txt"), "hi\n", "utf8");
    const jobId = "task-steering-fresh-retry";
    const steering = "Use the replacement approved by the operator.";
    let retried = false;
    let queued = false;
    let firstSawSteering = false;
    let retrySteeringCount = 0;
    let retryEdited = false;
    const tracked = installFetchMock(async (_url, init) => {
      if (!isToolRequest(init)) return stopResponse();
      const { messages } = JSON.parse(init.body);
      const claims = messages.filter(message => message.role === "user" && String(message.content).includes(steering));
      if (!retried) {
        if (claims.length === 1) firstSawSteering = true;
        if (!queued) {
          appendSteering(cwd, jobId, steering);
          queued = true;
        }
        return readResponse("a.txt");
      }
      if (!retryEdited) {
        retryEdited = true;
        retrySteeringCount = claims.length;
        return editResponse("a.txt", "hi", claims.length === 1 ? "approved" : "bye");
      }
      return stopResponse("done");
    });
    try {
      await executeTaskRun({
        cwd, jobId, prompt: "Change hi to bye in a.txt", write: true, model: "flash",
        maxIterations: 2, env: {...process.env, RECKON_PLAN: "0", RECKON_AUTO_RETRY: "1"},
        onProgress: ({ message }) => {
          if (/Retrying once with a fresh attempt/.test(message ?? "")) retried = true;
        }
      });
      assert.ok(firstSawSteering && retried, "the first attempt claimed the steer and the orchestrator retried");
      assert.equal(retrySteeringCount, 1, "the fresh provider attempt receives the consumed steering exactly once");
      assert.equal(pendingSteering(cwd, jobId), 0, "the inbox cursor remains advanced");
      assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8").trim(), "approved");
    } finally {
      tracked.restore();
    }
  }));
});

test("auto-retry chain: a partial-at-cap run (edits landed, budget exhausted) is classified for a RESUME retry (audit #4)", async () => {
  await withKeys(() => withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "a.txt"), "hi\n", "utf8");

    // Edit once, then keep reading until the budget is exhausted → some edits landed but the run never finished.
    let edited = false;
    const mock = installFetchMock(async (_url, init) => {
      if (!isToolRequest(init)) return stopResponse();
      if (!edited) { edited = true; return editResponse("a.txt", "hi", "bye"); }
      return readResponse("a.txt");
    });
    const result = await runAgent({ ...OPTS(cwd), maxIterations: 3 });
    mock.restore();

    assert.ok(result.editsApplied >= 1, "at least one edit landed");
    assert.equal(result.stopReason, "max_iterations", "but the budget was exhausted");
    assert.notEqual(result.finished, true, "and the run never finished");
    assert.equal(isPartialAtCapRetry(result), true, "→ classified as partial-at-cap (a RESUME retry, not a fresh re-run)");
    assert.equal(shouldAutoRetry(result, { write: true }), true, "and it is retry-worthy");
  }));
});

test("auto-retry chain: a clean delivered write is NOT retried (no wasted re-run) (audit #4)", async () => {
  await withKeys(() => withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "a.txt"), "hi\n", "utf8");

    let edited = false;
    const mock = installFetchMock(async (_url, init) => {
      if (!isToolRequest(init)) return stopResponse();
      if (!edited) { edited = true; return editResponse("a.txt", "hi", "bye"); }
      return stopResponse("done");
    });
    const result = await runAgent({ ...OPTS(cwd), maxIterations: 6 });
    mock.restore();

    assert.equal(result.editsApplied, 1, "the edit landed and the run finished");
    assert.equal(shouldAutoRetry(result, { write: true }), false, "a delivered edit must NOT trigger a retry");
    assert.equal(isPartialAtCapRetry(result), false);
  }));
});

test("auto-retry chain: RECKON_AUTO_RETRY=0 disables the retry gate regardless of the result (audit #4)", () => {
  assert.equal(autoRetryEnabled({ RECKON_AUTO_RETRY: "0" }), false);
  assert.equal(autoRetryEnabled({ RECKON_AUTO_RETRY: "off" }), false);
  assert.equal(autoRetryEnabled({}), true, "default on");
});
