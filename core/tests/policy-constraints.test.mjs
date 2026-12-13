// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.58.0 — `buildHandoffPlan` has taken a `decisions` parameter since it was written, and the only call site
// never passed one. Every handoff ever produced rendered `- (none recorded)` under a header that claims we looked.
//
// THE DISTINCTION THIS FILE EXISTS TO HOLD, because it is the only thing that makes the section worth filling
// rather than deleting:
//
//   failure ledger (v3.50.0) — what the run TRIED that did not work.  "old_string not found in src/game.js"
//   constraints              — a RULE still in force next time.       "src/oracle_test.py is off-limits"
//
// A fresh loop re-seeded from the handoff already gets the dead ends. It did not get the fences, and it walks
// into them again at full price.
import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyPolicyRefusal,
  recordPolicyRefusal,
  policyConstraintLines
} from "../scripts/lib/policy-constraints.mjs";
import { buildHandoffPlan, parseHandoffPlan, renderHandoffSeed } from "../scripts/lib/handoff.mjs";
import { mergeRetryAccounting } from "../scripts/reckon-companion.mjs";

const OFF_LIMITS =
  'Refusing to edit "tests/oracle_test.py": the brief marks it OFF-LIMITS (a judging probe / oracle / gate file). ' +
  "Editing the file that judges your work is not allowed";
const BLOCKED = "Command blocked by safety policy: do not stage the user git index.";
const TIERED = "Command blocked (catastrophic target): rm -rf resolves to the home directory";
const OUTSIDE = "Path escapes workspace: ../secrets/.env";
const CHARSET =
  "Write rejected: this content puts a raw control character U+0000 NULL into src/store.py at line 2, column 2.";

test("a standing rule becomes a constraint, and names what to do instead", () => {
  assert.match(classifyPolicyRefusal(OFF_LIMITS).constraint, /`tests\/oracle_test\.py` is OFF-LIMITS/);
  assert.match(classifyPolicyRefusal(OFF_LIMITS).constraint, /solve the task without editing it/);
  assert.match(classifyPolicyRefusal(BLOCKED).constraint, /refused by policy: do not stage the user git index/);
  assert.match(classifyPolicyRefusal(BLOCKED).constraint, /It will be refused again/);
  assert.match(classifyPolicyRefusal(TIERED).constraint, /\(catastrophic target\)/);
  assert.match(classifyPolicyRefusal(OUTSIDE).constraint, /`\.\.\/secrets\/\.env` is outside the workspace/);
  assert.match(classifyPolicyRefusal(CHARSET).constraint, /Raw control characters \(U\+0000\) are refused/);
});

test("a phase or MODE refusal is recognised and deliberately NOT carried", () => {
  // These are true of that invocation, not of the project. A resume may not share them, so stating them as
  // constraints would put a false sentence into a document meant to carry facts.
  assert.equal(classifyPolicyRefusal("Planning phase: first locate ALL target locations and record them."), null);
  assert.equal(classifyPolicyRefusal("Workspace is read-only. Pass --write to edit."), null);
  assert.equal(classifyPolicyRefusal("write_file may only CREATE new files in this mode."), null);
});

test("an attempt failure is the LEDGER's job, and is not a constraint", () => {
  for (const e of [
    "old_string not found in src/game.js",
    "File not found: src/gone.py. Use write_file to create a new file.",
    "Refusing to overwrite big.py: the new content (12 bytes) is much smaller than the existing file",
    "occurrence 4 is out of range: old_string matches 2 time(s)",
    ""
  ]) {
    assert.equal(classifyPolicyRefusal(e), null, e.slice(0, 40));
  }
  assert.equal(classifyPolicyRefusal(null), null);
});

test("a rule hit ten times is ONE line, with the count — the fence, not the collisions", () => {
  const store = new Map();
  for (let i = 0; i < 10; i += 1) recordPolicyRefusal(store, BLOCKED);
  recordPolicyRefusal(store, OFF_LIMITS);
  recordPolicyRefusal(store, "old_string not found in x.js");
  assert.equal(store.size, 2, "the attempt failure recorded nothing");
  const lines = policyConstraintLines(store);
  assert.match(lines[0], /hit 10×/, "most-repeated first — the fence it kept walking into");
  assert.ok(!lines[1].includes("hit"), "a single occurrence carries no count");
  assert.equal(recordPolicyRefusal(null, BLOCKED), false, "no store, no crash");
  assert.deepEqual(policyConstraintLines(null), []);
});

test("bounded: a run that hits forty distinct rules does not turn the handoff into a log", () => {
  const store = new Map();
  for (let i = 0; i < 20; i += 1) recordPolicyRefusal(store, `Path escapes workspace: ../out${i}/x`);
  assert.equal(policyConstraintLines(store).length, 6);
  assert.equal(policyConstraintLines(store, { max: 2 }).length, 2);
});

test("the handoff finally fills the section, and the seed re-states it", () => {
  const store = new Map();
  recordPolicyRefusal(store, OFF_LIMITS);
  recordPolicyRefusal(store, BLOCKED);
  const decisions = policyConstraintLines(store);

  const md = buildHandoffPlan({
    task: "Wire the alarm",
    stopReason: "budget_exhausted",
    gate: { passed: false, failedStep: "pytest" },
    changedFiles: ["src/alarm.py"],
    remaining: ["Make the exit gate pass"],
    failures: [{ tool: "edit_file", shape: "old_string not found in src/alarm.py", count: 3 }],
    decisions
  });
  assert.match(md, /## Decisions & constraints\n- /);
  assert.ok(!md.includes("## Decisions & constraints\n- (none recorded)"), "the header no longer claims we looked");
  assert.match(md, /is OFF-LIMITS/);
  // The two sections stay distinct — that separation is the point of filling this one at all.
  assert.match(md, /## Already tried and failed[\s\S]*old_string not found/);

  const parsed = parseHandoffPlan(md);
  assert.equal(parsed.decisions.length, 2, "the section round-trips");
  assert.equal(parsed.failures.length, 1, "and does not absorb the section after it");
  const seed = renderHandoffSeed(parsed);
  assert.match(seed, /Honor these decisions\/constraints:/);
  assert.match(seed, /is OFF-LIMITS/);
  assert.match(seed, /already tried these and they FAILED/, "both survive into the fresh loop");
});

test("no rules hit, no section — a clean run's handoff is not padded", () => {
  const md = buildHandoffPlan({ task: "t", stopReason: "budget_exhausted", remaining: ["x"], decisions: [] });
  assert.match(md, /## Decisions & constraints\n- \(none recorded\)/, "the empty rendering is unchanged");
  assert.deepEqual(parseHandoffPlan(md).decisions, [], "and '(none recorded)' is not parsed back as a constraint");
});

test("a fence hit by EITHER attempt survives the continuation boundary", () => {
  const merged = mergeRetryAccounting(
    { editsApplied: 0, constraints: ["`a.py` is OFF-LIMITS"], iterations: 5 },
    { editsApplied: 0, constraints: ["`a.py` is OFF-LIMITS", "`../x` is outside the workspace"], iterations: 4 }
  );
  assert.deepEqual(merged.constraints, ["`a.py` is OFF-LIMITS", "`../x` is outside the workspace"], "union, de-duplicated");
  assert.deepEqual(mergeRetryAccounting({ editsApplied: 0 }, { editsApplied: 0 }).constraints, []);
});
