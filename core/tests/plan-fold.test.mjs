// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (AgentFold, arXiv:2510.24699 — deep consolidation at sub-task completion, adapted to our
// objective signal): a plan step flipping to `completed` (update_plan) requests a boundary fold — the
// turns that served the finished sub-task consolidate at a far lower threshold than the last-resort
// compaction. Their per-turn folding is deliberately NOT adopted (it would mutate the mid-prefix every
// turn and lose the prefix-cache discount that our cost model rides on). Second tier (fold-of-folds):
// prior digests swallowed by a new consolidation carry forward as one line each — including their
// recovery-segment pointers, which a second compaction used to DROP silently.
import test from "node:test";
import assert from "node:assert/strict";

import { _internals } from "../scripts/lib/agent.mjs";

const { summarizeAndCompactHistory, dispatchTool } = _internals;

function bigMiddle(n, size = 900) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    out.push({ role: "assistant", content: `notes ${i} ${"x".repeat(size)}` });
    out.push({ role: "user", content: `ack ${i}` });
  }
  return out;
}

test("summarizeAndCompactHistory: a fold request consolidates at the low threshold with the step label", () => {
  const messages = [
    { role: "system", content: "prefix" },
    { role: "user", content: "the task" },
    ...bigMiddle(12),
    { role: "assistant", content: "recent work" },
    { role: "user", content: "go on" }
  ];
  const r = summarizeAndCompactHistory(messages, { prefixBoundary: 1, triggerBytes: 8000, foldLabel: "wire the overlay", keepRecentMsgs: 2 });
  assert.equal(r.compacted, true);
  const digest = messages[2];
  assert.equal(digest.role, "user");
  assert.match(digest.content, /^\[Fold — plan step completed: "wire the overlay"/);
  assert.match(digest.content, /the sub-task is done/);
  // without a fold label the threshold header stays byte-identical to the historical form
  const messages2 = [
    { role: "system", content: "prefix" },
    { role: "user", content: "the task" },
    ...bigMiddle(12),
    { role: "assistant", content: "recent" },
    { role: "user", content: "go" }
  ];
  summarizeAndCompactHistory(messages2, { prefixBoundary: 1, triggerBytes: 8000, keepRecentMsgs: 2 });
  assert.match(messages2[2].content, /^\[Earlier turns compacted to save context/);
});

test("summarizeAndCompactHistory: fold-of-folds — prior digests carry forward their labels AND segment pointers", () => {
  const priorDigest = {
    role: "user",
    content:
      '[Fold — plan step completed: "step one" — 6 earlier messages consolidated; the sub-task is done, its intermediate steps are archived.]\n' +
      "Full pre-compaction detail (exact tool outputs and the text you generated across these 6 turns) was " +
      "saved to `.reckon/compaction/segment_001.md`. Use read_file or grep on `.reckon/compaction/` to recover a specific output."
  };
  const messages = [
    { role: "system", content: "prefix" },
    { role: "user", content: "the task" },
    priorDigest,
    ...bigMiddle(12),
    { role: "assistant", content: "recent" },
    { role: "user", content: "go" }
  ];
  const r = summarizeAndCompactHistory(messages, { prefixBoundary: 1, triggerBytes: 8000, foldLabel: "step two", keepRecentMsgs: 2 });
  assert.equal(r.compacted, true);
  const digest = messages[2].content;
  assert.match(digest, /Prior consolidations/);
  assert.match(digest, /- step one → archived at `\.reckon\/compaction\/segment_001\.md`/, "the earlier segment pointer SURVIVES the second consolidation");
});

test("update_plan: a step flipping to completed requests a fold; a fully-completed plan does not", async () => {
  const ctx = {};
  await dispatchTool(
    "update_plan",
    JSON.stringify({ steps: [{ description: "wire the overlay", status: "in_progress" }, { description: "add the tests", status: "pending" }] }),
    ctx
  );
  assert.equal(ctx.foldRequest ?? null, null, "no completion -> no fold request");
  await dispatchTool(
    "update_plan",
    JSON.stringify({ steps: [{ description: "wire the overlay", status: "completed" }, { description: "add the tests", status: "in_progress" }] }),
    ctx
  );
  assert.equal(ctx.foldRequest?.label, "wire the overlay", "the completed step's description labels the fold");
  // consumed by the loop; the FINAL completion (whole plan done) must not request a dying-context fold
  ctx.foldRequest = null;
  await dispatchTool(
    "update_plan",
    JSON.stringify({ steps: [{ description: "wire the overlay", status: "completed" }, { description: "add the tests", status: "completed" }] }),
    ctx
  );
  assert.equal(ctx.foldRequest ?? null, null, "plan fully complete -> the run is ending, no fold");
});

test("update_plan: several steps completing at once fold under one label with a count", async () => {
  const ctx = {
    plan: [
      { description: "a", status: "in_progress" },
      { description: "b", status: "in_progress" },
      { description: "c", status: "pending" }
    ]
  };
  await dispatchTool(
    "update_plan",
    JSON.stringify({ steps: [{ description: "a", status: "completed" }, { description: "b", status: "completed" }, { description: "c", status: "in_progress" }] }),
    ctx
  );
  assert.equal(ctx.foldRequest?.label, "a (+1 more)");
});
