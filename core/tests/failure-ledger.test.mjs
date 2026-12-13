// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM Manus ("Context Engineering for AI Agents"), lesson 5 — "keep the wrong stuff in": *"Erasing
// failure removes evidence. And without evidence, the model can't adapt."*
//
// Five of their six lessons this engine already held (a date-only stamp so the cacheable prefix survives; one
// tool array built before the loop and never mutated; reversible spill/segment compression; the focus-chain
// recitation; a loop detector instead of injected noise). This one it did not.
//
// TWO THINGS THIS FILE EXISTS TO PIN, and the second is the one that nearly shipped broken:
//
//   * The digest builder walks only `assistant` turns, so a fold carried the files read and the model's last
//     note and NOTHING about what had failed.
//   * The recording cannot happen at fold time. `compactInFlightHistory` runs FIRST (200 KB vs 300 KB) and
//     replaces every failed result past the last three with a contentless marker, so a ledger built from the
//     folded middle would find almost nothing. The first draft did exactly that and would have been a silent
//     no-op in every real run.
//
// The existing policy is NOT reversed: the verbatim error still goes ("re-feeding the error each turn wastes
// tokens and can re-anchor it on the dead path"). What comes back is the lesson, de-duplicated and bounded.
import test from "node:test";
import assert from "node:assert/strict";

import {
  recordFailure,
  ledgerFromLog,
  failureLedger,
  renderFailureLedger
} from "../scripts/lib/compaction-store.mjs";
import { compactInFlightHistory, summarizeAndCompactHistory } from "../scripts/lib/agent.mjs";

const toolIds = new Map([
  ["a", "edit_file"],
  ["b", "edit_file"],
  ["c", "edit_file"],
  ["d", "run_command"],
  ["e", "read_file"]
]);
const toolMsg = (id, payload) => ({ role: "tool", tool_call_id: id, content: JSON.stringify(payload) });
const callMsg = (id, name, args = "{}") => ({
  role: "assistant",
  content: "",
  tool_calls: [{ id, type: "function", function: { name, arguments: args } }]
});

// ── what counts as a failure ───────────────────────────────────────────────────────────────────────

test("identical failures collapse into one row with a count, most-repeated first", () => {
  const led = failureLedger(
    [
      toolMsg("a", { error: "old_string not found in src/game.js" }),
      toolMsg("e", { error: "File not found: src/gone.py. Use write_file to create a new file." }),
      toolMsg("b", { error: "old_string not found in src/game.js" }),
      toolMsg("c", { error: "old_string not found in src/game.js" })
    ],
    toolIds
  );
  assert.equal(led.total, 4);
  assert.equal(led.distinct, 2);
  assert.deepEqual(led.rows[0], { tool: "edit_file", shape: "old_string not found in src/game.js", count: 3 });
  assert.equal(led.rows[1].tool, "read_file");
  const text = renderFailureLedger(led);
  assert.match(text, /edit_file ×3 — old_string not found in src\/game\.js/);
  assert.match(text, /read_file — File not found/, "a single occurrence carries no ×1");
  assert.match(text, /Do not repeat one of these unchanged/);
});

test("a command that merely exited non-zero is NOT a failed action", () => {
  // Running a suite to watch it fail is the job; folding those in would drown the rows that matter.
  const led = failureLedger(
    [
      toolMsg("d", { stdout: "12 failed, 300 passed", status: 1 }),
      toolMsg("d", { stdout: "", stderr: "Traceback (most recent call last)", status: 1 })
    ],
    toolIds
  );
  assert.equal(led.total, 0);
  assert.equal(renderFailureLedger(led), null, "nothing failed, nothing said");
  // Only an `error` field — the tool refusing or being unable — counts.
  assert.equal(failureLedger([toolMsg("d", { error: "Command blocked (catastrophic): rm -rf ~" })], toolIds).total, 1);
});

test("malformed, empty and non-tool turns are non-events", () => {
  assert.equal(failureLedger([], toolIds).total, 0);
  assert.equal(failureLedger(null, toolIds).total, 0);
  assert.equal(failureLedger([{ role: "assistant", content: "error: I failed" }], toolIds).total, 0, "prose is not a tool error");
  assert.equal(failureLedger([{ role: "tool", tool_call_id: "a", content: "not json" }], toolIds).total, 0);
  assert.equal(failureLedger([toolMsg("a", { error: "   " })], toolIds).total, 0, "a blank error is not a failure");
  assert.equal(failureLedger([toolMsg("zz", { error: "orphan id" })], toolIds).rows[0].tool, "tool");
  assert.equal(failureLedger([toolMsg("a", { error: "x" })], undefined).rows[0].tool, "tool", "no id map is survivable");
  assert.equal(recordFailure(null, "edit_file", '{"error":"x"}'), false, "no log, no crash");
  assert.deepEqual(ledgerFromLog(null), { rows: [], distinct: 0, total: 0 });
});

test("bounded, and it says what it cut rather than truncating silently", () => {
  const many = Array.from({ length: 9 }, (_, i) => toolMsg("a", { error: `distinct failure number ${i}` }));
  const led = failureLedger(many, toolIds, { maxRows: 6 });
  assert.equal(led.rows.length, 6);
  assert.equal(led.distinct, 9);
  assert.match(renderFailureLedger(led), /\+3 more distinct failure\(s\); the archived segments hold all of them verbatim/);
  // A very long error is trimmed to a recognisable prefix, and the trim is visible.
  const long = failureLedger([toolMsg("a", { error: `${"x".repeat(300)} tail` })], toolIds);
  assert.ok(long.rows[0].shape.length <= 100);
  assert.match(long.rows[0].shape, /…$/);
  // Only the FIRST line is kept: a stack trace must not become the row.
  const multi = failureLedger([toolMsg("a", { error: "top line\nsecond line\nthird" })], toolIds);
  assert.equal(multi.rows[0].shape, "top line");
});

test("rendering never mutates the log it rendered from", () => {
  const log = new Map();
  recordFailure(log, "edit_file", JSON.stringify({ error: "nope" }));
  recordFailure(log, "edit_file", JSON.stringify({ error: "nope" }));
  const before = ledgerFromLog(log);
  ledgerFromLog(log);
  assert.equal(before.total, 2);
  assert.equal(ledgerFromLog(log).total, 2, "counting twice must not double the counts");
});

// ── the ordering bug this nearly shipped with ─────────────────────────────────────────────────────

test("the failure is recorded when in-flight stubbing DESTROYS it, not at fold time", () => {
  // Six failing edits; in-flight compaction keeps the last 3 tool results and stubs the rest.
  const messages = [{ role: "system", content: "s" }, { role: "user", content: "task" }];
  for (let i = 0; i < 6; i += 1) {
    messages.push(callMsg("a", "edit_file", '{"path":"src/game.js"}'));
    messages.push(toolMsg("a", { error: "old_string not found in src/game.js" }));
  }
  const failureLog = new Map();
  compactInFlightHistory(messages, 3, { prefixBoundary: 2, failureLog, stats: {}, minTotalBytes: 0 });

  const stubbed = messages.filter((m) => m.role === "tool" && m.content.startsWith("[earlier failed tool attempt"));
  assert.equal(stubbed.length, 3, "the old failures were dropped, as the existing policy requires");
  const led = ledgerFromLog(failureLog);
  assert.equal(led.total, 3, "and each one was recorded on its way out");
  assert.deepEqual(led.rows[0], { tool: "edit_file", shape: "old_string not found in src/game.js", count: 3 });
  // Rebuilding from what is LEFT in the history would have found only the survivors — which is what makes
  // recording-at-stub-time the whole fix rather than a detail.
  assert.equal(failureLedger(messages, toolIds).total, 3, "the three still-live ones");
});

test("the digest carries the ledger: what was stubbed away AND what is still live", () => {
  const messages = [{ role: "system", content: "s" }, { role: "user", content: "task" }];
  for (let i = 0; i < 30; i += 1) {
    messages.push(callMsg("a", "edit_file", '{"path":"src/game.js"}'));
    messages.push(toolMsg("a", { error: "old_string not found in src/game.js" }));
  }
  for (let i = 0; i < 14; i += 1) messages.push({ role: "assistant", content: `recent ${i}` });

  // Exactly the production order: in-flight stubbing first, then the fold.
  const failureLog = new Map();
  compactInFlightHistory(messages, 3, { prefixBoundary: 2, failureLog, stats: {}, minTotalBytes: 0 });
  const result = summarizeAndCompactHistory(messages, {
    prefixBoundary: 2,
    triggerBytes: 100,
    keepRecentMsgs: 12,
    failureLog
  });

  assert.equal(result.compacted, true);
  const digest = messages.find((m) => typeof m.content === "string" && m.content.startsWith("[Earlier turns compacted"));
  assert.ok(digest, "the middle was replaced by a digest");
  assert.match(digest.content, /Approaches that already FAILED earlier in this run/);
  assert.match(digest.content, /edit_file ×30 — old_string not found in src\/game\.js/, "all 30, not just the survivors");
  assert.ok(digest.content.length < 4000, "a few bounded lines, not a re-expansion of the middle");
  // The run-scoped log is NOT bumped by rendering — a second fold must not double the counts.
  assert.equal(ledgerFromLog(failureLog).total, 27, "the log still holds only what stubbing recorded");
});

test("the digest stays silent when nothing failed", () => {
  const messages = [{ role: "system", content: "s" }, { role: "user", content: "task" }];
  for (let i = 0; i < 30; i += 1) {
    messages.push(callMsg("e", "read_file", '{"path":"src/a.js"}'));
    messages.push(toolMsg("e", { content: "fine" }));
  }
  for (let i = 0; i < 14; i += 1) messages.push({ role: "assistant", content: `recent ${i}` });
  summarizeAndCompactHistory(messages, { prefixBoundary: 2, triggerBytes: 100, keepRecentMsgs: 12, failureLog: new Map() });
  const digest = messages.find((m) => typeof m.content === "string" && m.content.startsWith("[Earlier turns compacted"));
  assert.ok(!digest.content.includes("FAILED"), "no failures, no block — the digest is not padded with a header");
});
