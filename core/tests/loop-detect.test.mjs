// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolveLoopLimit, toolCallSignature, detectActionLoop, actionLoopRun, loopNudgeThresholds, toolCountsForLoop } from "../scripts/lib/agent.mjs";

test("resolveLoopLimit: default 4, env-overridable, floor 3, 0 disables", () => {
  assert.equal(resolveLoopLimit({}), 4);
  assert.equal(resolveLoopLimit({ RECKON_LOOP_LIMIT: "6" }), 6);
  assert.equal(resolveLoopLimit({ RECKON_LOOP_LIMIT: "1" }), 3, "floored at 3");
  assert.equal(resolveLoopLimit({ RECKON_LOOP_LIMIT: "0" }), 0, "disabled");
  assert.equal(resolveLoopLimit({ RECKON_LOOP_LIMIT: "junk" }), 4);
});

test("toolCallSignature: stable for same name+args; differs on args", () => {
  assert.equal(toolCallSignature("read_file", '{"path":"a.js"}'), toolCallSignature("read_file", '{"path":"a.js"}'));
  assert.notEqual(toolCallSignature("read_file", '{"path":"a.js"}'), toolCallSignature("read_file", '{"path":"b.js"}'));
  assert.notEqual(toolCallSignature("read_file", "{}"), toolCallSignature("search_text", "{}"));
  // object args are JSON-stringified
  assert.equal(toolCallSignature("x", { a: 1 }), "x::{\"a\":1}");
});

test("detectActionLoop: fires only when the last `limit` signatures are identical", () => {
  const sig = (p) => toolCallSignature("read_file", `{"path":"${p}"}`);
  // 4 identical in a row -> loop
  assert.equal(detectActionLoop([sig("a"), sig("a"), sig("a"), sig("a")], 4), sig("a"));
  // the repeat is the TAIL even after earlier varied calls
  assert.equal(detectActionLoop([sig("x"), sig("y"), sig("a"), sig("a"), sig("a"), sig("a")], 4), sig("a"));
  // not enough repeats -> null
  assert.equal(detectActionLoop([sig("a"), sig("a"), sig("a")], 4), null);
  // mixed tail -> null
  assert.equal(detectActionLoop([sig("a"), sig("a"), sig("b"), sig("a")], 4), null);
  // history shorter than limit -> null
  assert.equal(detectActionLoop([sig("a")], 4), null);
  // disabled
  assert.equal(detectActionLoop([sig("a"), sig("a")], 0), null);
});

// ── dsh-adopted refinements (v3.34.0, deepseek-harness repeat-tool-guard) ─────────────────────────

test("toolCallSignature: CANONICAL args — key order is not progress", () => {
  // The model re-emits arguments as fresh JSON each turn; key order is not stable. Comparing raw text let a
  // reordered repeat read as a new call, so a loop could hide behind its own serialization.
  assert.equal(
    toolCallSignature("read_file", '{"path":"a.js","limit":40}'),
    toolCallSignature("read_file", '{"limit":40,"path":"a.js"}')
  );
  assert.equal(
    toolCallSignature("search_text", { query: "x", opts: { b: 1, a: 2 } }),
    toolCallSignature("search_text", { opts: { a: 2, b: 1 }, query: "x" })
  );
  // Genuinely different arguments still differ, and malformed JSON still yields a usable key.
  assert.notEqual(toolCallSignature("read_file", '{"path":"a.js"}'), toolCallSignature("read_file", '{"path":"b.js"}'));
  assert.equal(toolCallSignature("x", "{not json"), toolCallSignature("x", "  {not json  "));
});

test("toolCountsForLoop: bookkeeping calls are TRANSPARENT — they neither extend nor reset a chain", () => {
  assert.equal(toolCountsForLoop("read_file"), true);
  assert.equal(toolCountsForLoop("update_plan"), false);
  assert.equal(toolCountsForLoop("report_existing_check"), false);
  // The field shape this fixes: a repeat woven through a bookkeeping call. With update_plan filtered out at
  // record time, the history the detector sees is the pure repeat it always was.
  const sig = toolCallSignature("read_file", '{"path":"a.js"}');
  const recorded = ["read_file", "update_plan", "read_file", "update_plan", "read_file", "update_plan", "read_file"]
    .filter(toolCountsForLoop)
    .map(() => sig);
  assert.equal(actionLoopRun(recorded).count, 4);
  assert.equal(detectActionLoop(recorded, 4), sig);
});

test("actionLoopRun: counts the trailing identical run, not just 'at least the limit'", () => {
  const a = toolCallSignature("read_file", '{"path":"a.js"}');
  const b = toolCallSignature("read_file", '{"path":"b.js"}');
  assert.deepEqual(actionLoopRun([]), { sig: null, count: 0 });
  assert.deepEqual(actionLoopRun([b, a, a, a]), { sig: a, count: 3 });
  assert.deepEqual(actionLoopRun([a, a, b]), { sig: b, count: 1 }, "a different call ends the run");
});

test("loopNudgeThresholds: escalation, not one shot", () => {
  // Our guard nudged once per signature and then went quiet — a model that ignored it repeated in silence.
  assert.deepEqual(loopNudgeThresholds(4), [4, 6, 9]);
  assert.deepEqual(loopNudgeThresholds(3), [3, 5, 8], "matches dsh's measured defaults at their limit");
});
