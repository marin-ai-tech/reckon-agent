// SPDX-License-Identifier: AGPL-3.0-or-later
// Canonical task as gospel (hyperresearch-inspired): the verbatim original ask is pinned on the thread,
// re-surfaced on every resume, and restated by the focus chain — so continuations serve the actual task.
import test from "node:test";
import assert from "node:assert/strict";

import { canonicalTaskReminder, canonicalTaskLine } from "../scripts/lib/task-session.mjs";
import { createThread, writeThread, readThread } from "../scripts/lib/threads.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { renderFocusChain } = _internals;

test("canonicalTaskReminder: carries the verbatim ask under the gospel header", () => {
  const text = canonicalTaskReminder("Fix the DST off-by-one in the scheduler.\nKeep the API unchanged.");
  assert.match(text, /^CANONICAL TASK \(verbatim/);
  assert.match(text, /Fix the DST off-by-one in the scheduler\.\nKeep the API unchanged\./);
});

test("canonicalTaskReminder: retains the accepted tail and is empty for an empty ask", () => {
  const huge = "x".repeat(5000)+" Keep the original public API.";
  const text = canonicalTaskReminder(huge);
  assert.ok(text.endsWith(huge), "no accepted requirement may be clipped on continuation");
  assert.equal(canonicalTaskReminder("   "), "");
});

test("canonicalTaskLine: one tidy line for the focus chain", () => {
  assert.equal(canonicalTaskLine("a\n  b   c"), "a b c");
});

test("thread.canonicalTask survives the write/read roundtrip", () => {
  return withTempWorkspace((cwd) => {
    const thread = createThread(cwd, { name: "Reckon Task: x" });
    thread.canonicalTask = "Make the exporter stream instead of buffering.";
    writeThread(cwd, { ...thread, messages: [{ role: "user", content: "hi" }] });
    const back = readThread(cwd, thread.id);
    assert.equal(back.canonicalTask, "Make the exporter stream instead of buffering.");
  });
});

test("renderFocusChain: restates the canonical task alongside the checklist", () => {
  const plan = [
    { description: "locate handler", status: "completed" },
    { description: "apply fix", status: "in_progress", file: "src/a.js" }
  ];
  const text = renderFocusChain(plan, 8, "Fix the retry loop; keep backoff jitter.");
  assert.match(text, /1\/2 done/);
  assert.match(text, /Canonical task \(verbatim ask this plan serves\): Fix the retry loop; keep backoff jitter\./);
  // Without a canonical task the line is absent (legacy behavior unchanged).
  assert.doesNotMatch(renderFocusChain(plan, 8), /Canonical task/);
});

test("renderFocusChain: clips a long canonical ask to one ~200-char line", () => {
  const long = "verylongword ".repeat(40);
  const text = renderFocusChain([{ description: "s", status: "pending" }, { description: "t", status: "pending" }], 6, long);
  const line = text.split("\n").find((l) => l.startsWith("Canonical task"));
  assert.ok(line.length < 260, `focus-chain canonical line stays short, got ${line.length}`);
  assert.match(line, /\.\.\.$/);
});
