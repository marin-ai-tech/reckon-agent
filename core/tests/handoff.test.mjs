// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolvePlanHandoff, deriveRemaining, buildHandoffPlan, parseHandoffPlan, renderHandoffSeed } from "../scripts/lib/handoff.mjs";

test("resolvePlanHandoff: opt-in only", () => {
  assert.equal(resolvePlanHandoff({}), false);
  assert.equal(resolvePlanHandoff({ RECKON_PLAN_HANDOFF: "1" }), true);
  assert.equal(resolvePlanHandoff({ RECKON_PLAN_HANDOFF: "true" }), true);
  assert.equal(resolvePlanHandoff({ RECKON_PLAN_HANDOFF: "no" }), false);
});

test("deriveRemaining: turns failing signals into concrete remaining-work lines", () => {
  const rem = deriveRemaining({
    stopReason: "timeout",
    gate: { passed: false, failedStep: "test" },
    notDelivered: true,
    missingTests: { changed: 2 },
    diagnosticsErrors: [{ file: "a.ts", line: 3, message: "boom", severity: "error" }]
  });
  assert.ok(rem.some((r) => /exit gate.*FAILING at: test/.test(r)));
  assert.ok(rem.some((r) => /0 edits were delivered/.test(r)));
  assert.ok(rem.some((r) => /tests the task asked for/.test(r)));
  assert.ok(rem.some((r) => /compiler\/linter error\(s\).*a\.ts:3 boom/.test(r)));
  assert.ok(rem.some((r) => /wall-clock ceiling/.test(r)));
});

test("deriveRemaining: no failing signal -> a safe generic line", () => {
  assert.deepEqual(deriveRemaining({}), ["Review the task against the changes and finish any remaining steps."]);
});

test("buildHandoffPlan: renders all sections with a passing/failing/none gate", () => {
  const md = buildHandoffPlan({
    task: "Add pagination to the list endpoint",
    method: "feature",
    stopReason: "cap",
    gate: { passed: false, failedStep: "pytest" },
    changedFiles: ["api/list.py"],
    remaining: ["Wire the page param through the query"],
    decisions: ["Keep the default page size at 20"]
  });
  assert.match(md, /^# Task Handoff Plan/);
  assert.match(md, /## Task\nAdd pagination/);
  assert.match(md, /gate: FAILING \(step: pytest\)/);
  assert.match(md, /## Done \(files changed this run\)\n- api\/list\.py/);
  assert.match(md, /## Remaining\n- Wire the page param/);
  assert.match(md, /## Decisions & constraints\n- Keep the default page size at 20/);
  // none-gate and empty lists degrade gracefully
  const empty = buildHandoffPlan({ task: "x" });
  assert.match(empty, /gate: none/);
  assert.match(empty, /- \(no file changes survived\)/);
});

test("buildHandoffPlan -> parseHandoffPlan: round-trips the re-seed signal", () => {
  const md = buildHandoffPlan({
    task: "Fix the CSV parser",
    method: "bugfix",
    stopReason: "timeout",
    gate: { passed: false, failedStep: "npm test" },
    changedFiles: ["src/csv.mjs", "src/util.mjs"],
    remaining: ["Handle quoted commas", "Add a regression test"],
    decisions: ["Do not change the public API"]
  });
  const p = parseHandoffPlan(md);
  assert.equal(p.task, "Fix the CSV parser");
  assert.deepEqual(p.changedFiles, ["src/csv.mjs", "src/util.mjs"]);
  assert.deepEqual(p.remaining, ["Handle quoted commas", "Add a regression test"]);
  assert.deepEqual(p.decisions, ["Do not change the public API"]);
  assert.equal(p.stopReason, "timeout");
  assert.match(p.gate, /FAILING \(step: npm test\)/);
});

test("parseHandoffPlan: placeholder '(none recorded)' lines are dropped, not treated as work", () => {
  const md = buildHandoffPlan({ task: "y", changedFiles: [], remaining: [], decisions: [] });
  const p = parseHandoffPlan(md);
  assert.deepEqual(p.changedFiles, []);
  assert.deepEqual(p.decisions, []);
  // remaining falls back to deriveRemaining's generic line, which IS real content
  assert.ok(p.remaining.length >= 1);
});

test("renderHandoffSeed: forward instructions from a parsed plan (clean restart, not compaction)", () => {
  const md = buildHandoffPlan({
    task: "Add a --json flag",
    changedFiles: ["cli.mjs"],
    remaining: ["Print the result as JSON when --json is set"],
    decisions: ["Keep human output the default"]
  });
  const seed = renderHandoffSeed(parseHandoffPlan(md));
  assert.match(seed, /RESUMING a task a previous run left INCOMPLETE/);
  assert.match(seed, /TASK: Add a --json flag/);
  assert.match(seed, /Already changed.*\n- cli\.mjs/s);
  assert.match(seed, /Still to do:\n- Print the result as JSON/);
  assert.match(seed, /Honor these decisions.*\n- Keep human output the default/s);
  assert.match(seed, /Verify against the exit gate/);
  // accepts a raw markdown string too (parses internally)
  assert.match(renderHandoffSeed(md), /TASK: Add a --json flag/);
});

// ── the handoff carries the dead ends (v3.52.0, humanlayer `create_handoff` "Learnings", grounded) ──
//
// Their handoff has a Learnings section — model prose about patterns and root causes. Ours is the run's own
// failure ledger (v3.50.0): the approaches that were TRIED and did not work. The handoff exists to re-seed a
// clean loop "without dragging dead ends forward" — but dropping the evidence of WHICH paths are dead ends made
// the fresh run pay for them again. The dead ends are worth carrying; the transcript that produced them is not.
import { mergeFailureRows } from "../scripts/reckon-companion.mjs";

const FAILURES = [
  { tool: "edit_file", shape: "old_string not found in src/tray.py", count: 4 },
  { tool: "run_command", shape: "Command blocked: rm -rf ~", count: 1 }
];

test("the plan carries what already failed, round-trips it, and re-states it in the seed", () => {
  const md = buildHandoffPlan({
    task: "Add the tray title",
    stopReason: "budget_exhausted",
    gate: { passed: false, failedStep: "pytest" },
    changedFiles: ["src/tray.py"],
    remaining: ["Make the exit gate pass"],
    failures: FAILURES
  });
  assert.match(md, /## Already tried and failed \(do not repeat unchanged\)/);
  assert.match(md, /- edit_file ×4 — old_string not found in src\/tray\.py/);
  assert.match(md, /- run_command — Command blocked: rm -rf ~/, "a single occurrence carries no count");

  const parsed = parseHandoffPlan(md);
  assert.equal(parsed.failures.length, 2, "the section survives the round trip");
  assert.equal(parsed.remaining.length, 1, "and does not bleed into the section before it");

  const seed = renderHandoffSeed(parsed);
  assert.match(seed, /already tried these and they FAILED/);
  assert.match(seed, /old_string not found in src\/tray\.py/);
  assert.match(seed, /do not repeat one unchanged/);
});

test("no failures, no section — a clean run's handoff is not padded with an empty header", () => {
  const md = buildHandoffPlan({ task: "t", stopReason: "budget_exhausted", changedFiles: [], remaining: ["x"] });
  assert.ok(!md.includes("Already tried and failed"));
  assert.deepEqual(parseHandoffPlan(md).failures, []);
  assert.ok(!renderHandoffSeed(parseHandoffPlan(md)).includes("already tried"));
  // Malformed rows are dropped rather than rendered as blanks.
  const junk = buildHandoffPlan({ task: "t", failures: [null, { count: 3 }, { tool: "x" }] });
  assert.ok(!junk.includes("Already tried and failed"));
});

test("the section is bounded — a run with many dead ends does not turn the handoff into a log", () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ tool: "edit_file", shape: `failure ${i}`, count: 1 }));
  const md = buildHandoffPlan({ task: "t", failures: many });
  assert.equal(parseHandoffPlan(md).failures.length, 6);
});

test("mergeFailureRows: a retry does not erase what the FIRST attempt learned", () => {
  const merged = mergeFailureRows(
    [{ tool: "edit_file", shape: "old_string not found", count: 4 }],
    [
      { tool: "edit_file", shape: "old_string not found", count: 2 },
      { tool: "read_file", shape: "File not found: gone.py", count: 1 }
    ]
  );
  assert.deepEqual(merged, [
    { tool: "edit_file", shape: "old_string not found", count: 6 },
    { tool: "read_file", shape: "File not found: gone.py", count: 1 }
  ]);
  assert.deepEqual(mergeFailureRows(), []);
  assert.deepEqual(mergeFailureRows(null, null), []);
  assert.deepEqual(mergeFailureRows([{ tool: "x" }], []), [], "a row with no shape is not a failure");
});
