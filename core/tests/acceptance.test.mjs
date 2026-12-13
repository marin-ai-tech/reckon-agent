// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM humanlayer's `validate_plan`, v3.51.0 — it validates a plan PHASE BY PHASE against evidence (git
// artifacts, build output, test results, the modified files) instead of against the checkmarks the agent wrote
// itself. We had the front half and none of the back half:
//
//   * `update_plan` accepts an `acceptance` criterion per step, and its schema tells the model "this is the
//     step's done-criterion, CHECKED AT THE END against the spec";
//   * the criterion was captured, rendered into the plan digest, and quoted in the plan critique;
//   * and nothing in the engine ever read it — sixteen finish-time holds, none of them this one.
//
// That is worse than the v3.45.0 `confidence` case: an unread field makes no claims, while this one had the
// engine promising the model a check that did not exist.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  acceptanceTokens,
  createEvidenceStore,
  recordCommandEvidence,
  classifyAcceptance,
  auditAcceptance,
  acceptanceHoldMessage,
  acceptanceCoverage,
  acceptanceMissingHoldMessage,
  hasPassingEvidence,
  acceptanceSummary
} from "../scripts/lib/acceptance.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const storeWith = (...cmds) => {
  const s = createEvidenceStore();
  for (const c of cmds) recordCommandEvidence(s, c);
  return s;
};
const step = (description, acceptance, status = "completed") => ({ description, status, acceptance });

// ── what is checkable in a criterion ──────────────────────────────────────────────────────────────

test("acceptanceTokens: names of things, not English", () => {
  assert.deepEqual(acceptanceTokens("test_tray_title passes"), ["test_tray_title"]);
  assert.deepEqual(acceptanceTokens("tests/test_kb.py::test_search runs green"), ["tests/test_kb.py::test_search"]);
  assert.deepEqual(acceptanceTokens("StatsWindow opens after health closes"), ["StatsWindow"]);
  assert.deepEqual(acceptanceTokens("npm run build succeeds"), []);
  // Prose has nothing to match on, and saying so is the point — matching on "shows" or "icon" would call
  // anything evidenced.
  assert.deepEqual(acceptanceTokens("the tray icon shows the new title"), []);
  assert.deepEqual(acceptanceTokens("it works correctly for every user"), []);
  assert.deepEqual(acceptanceTokens(""), []);
  assert.deepEqual(acceptanceTokens(null), []);
});

// ── evidence ──────────────────────────────────────────────────────────────────────────────────────

test("only a command that PASSED is evidence — a name inside a failing run proves nothing", () => {
  const passed = storeWith({ command: "python -m pytest -k test_tray_title -q", exitCode: 0, stdout: "1 passed" });
  assert.deepEqual(classifyAcceptance("test_tray_title passes", passed), {
    state: "evidenced",
    token: "test_tray_title",
    where: "python -m pytest -k test_tray_title -q"
  });
  const failed = storeWith({ command: "python -m pytest -k test_tray_title -q", exitCode: 1, stdout: "1 failed" });
  assert.equal(classifyAcceptance("test_tray_title passes", failed).state, "unevidenced");
  // A name that only appears in the OUTPUT of a passing command counts too — that is how a whole-suite run
  // evidences one test.
  const viaOutput = storeWith({ command: "npm test", exitCode: 0, stdout: "ok 4 - test_tray_title" });
  const v = classifyAcceptance("test_tray_title passes", viaOutput);
  assert.equal(v.state, "evidenced");
  assert.match(v.where, /output of `npm test`/);
  // A failing command's output is never scanned at all.
  assert.equal(
    classifyAcceptance("test_tray_title passes", storeWith({ command: "npm test", exitCode: 1, stdout: "ok 4 - test_tray_title" })).state,
    "unevidenced"
  );
});

test("a criterion with nothing checkable in it is PROSE, never a failure", () => {
  const store = storeWith({ command: "npm test", exitCode: 0, stdout: "all good" });
  assert.equal(classifyAcceptance("the tray icon shows the new title", store).state, "prose");
  // ...and it stays prose even when nothing ran at all: the engine's limit is not the model's fault.
  assert.equal(classifyAcceptance("the tray icon shows the new title", createEvidenceStore()).state, "prose");
});

test("the evidence store is bounded and survives junk", () => {
  const store = createEvidenceStore();
  for (let i = 0; i < 60; i += 1) recordCommandEvidence(store, { command: `cmd ${i}`, exitCode: 0, stdout: "x" });
  assert.equal(store.entries.length, 40, "the last N commands, not every command a long run ever ran");
  assert.equal(store.entries[0].command, "cmd 20");
  assert.equal(recordCommandEvidence(store, { command: "   ", exitCode: 0 }), false);
  assert.equal(recordCommandEvidence(null, { command: "x", exitCode: 0 }), false);
  // A failing command is recorded with its output too (v3.59.0 — number provenance needs it, and "12 tests still
  // fail" is an honest figure out of a red run). Acceptance is unaffected: classifyAcceptance skips every !ok
  // entry, because a criterion asserts success and only a passing command can evidence that.
  recordCommandEvidence(store, { command: "npm test", exitCode: 1, stdout: "test_x passed" });
  assert.equal(store.entries.at(-1).ok, false);
  assert.match(store.entries.at(-1).output, /test_x passed/, "retained for provenance, not for acceptance");
  assert.equal(
    classifyAcceptance("test_x passes", storeWith({ command: "npm test", exitCode: 1, stdout: "test_x passed" })).state,
    "unevidenced",
    "a name inside a FAILING run still evidences nothing"
  );
});

// ── the audit ─────────────────────────────────────────────────────────────────────────────────────

const PLAN = [
  step("Rename the tray", "test_tray_title passes"),
  step("Wire hotkeys", "test_hotkey_binding passes"),
  step("Polish the icon", "the tray icon shows the new title"),
  step("Later work", "test_later passes", "pending"),
  step("No criterion given", undefined)
];

test("auditAcceptance: only COMPLETED steps with a criterion are claims worth auditing", () => {
  const audit = auditAcceptance(PLAN, storeWith({ command: "pytest -k test_tray_title", exitCode: 0, stdout: "1 passed" }));
  assert.equal(audit.audited, 3, "the pending step and the criterion-less step are not claims");
  assert.deepEqual(audit.evidenced.map((r) => r.description), ["Rename the tray"]);
  assert.deepEqual(audit.unevidenced.map((r) => r.description), ["Wire hotkeys"]);
  assert.deepEqual(audit.prose.map((r) => r.description), ["Polish the icon"]);
  assert.equal(audit.evidenced[0].where, "pytest -k test_tray_title", "the report can show WHAT was matched");
  assert.deepEqual(auditAcceptance(null, createEvidenceStore()).audited, 0);
  assert.deepEqual(auditAcceptance([], createEvidenceStore()).audited, 0);
});

test("the hold fires on unevidenced ONLY — never on a criterion nothing can check", () => {
  const store = storeWith({ command: "pytest -k test_tray_title", exitCode: 0, stdout: "1 passed" });
  const hold = acceptanceHoldMessage(auditAcceptance(PLAN, store));
  assert.match(hold, /finish refused \(one-time check\)/);
  assert.match(hold, /step "Wire hotkeys" — acceptance: test_hotkey_binding passes/);
  assert.match(hold, /nothing matching `test_hotkey_binding` was seen to pass/);
  assert.ok(!hold.includes("Polish the icon"), "a prose criterion must not be held against the run");
  assert.ok(!hold.includes("Rename the tray"), "nor an evidenced one");
  assert.match(hold, /If a criterion CANNOT be checked by running anything/, "the honest way out is offered");
  assert.match(hold, /Do not re-word the criterion to make it look checked/);

  // A plan whose only unmet criteria are prose does NOT hold.
  const proseOnly = [step("Polish", "the icon looks right"), step("Rename", "test_tray_title passes")];
  assert.equal(acceptanceHoldMessage(auditAcceptance(proseOnly, store)), null);
  assert.equal(acceptanceHoldMessage(auditAcceptance([], store)), null);
  assert.equal(acceptanceHoldMessage(null), null);
});

test("the summary names all three states, and says nothing when no step made a claim", () => {
  const line = acceptanceSummary(auditAcceptance(PLAN, storeWith({ command: "pytest -k test_tray_title", exitCode: 0, stdout: "ok" })));
  assert.match(line, /1\/3 acceptance criteria backed by a passing command/);
  assert.match(line, /1 named a check that was never seen to pass/);
  assert.match(line, /1 not mechanically verifiable \(stated as behaviour, not a command\)/);
  assert.equal(acceptanceSummary(auditAcceptance([], createEvidenceStore())), null, "no claims, no line");
  assert.equal(acceptanceSummary(null), null);
  // A fully evidenced plan says so without listing anything.
  const clean = acceptanceSummary(
    auditAcceptance([step("A", "test_a passes")], storeWith({ command: "pytest -k test_a", exitCode: 0, stdout: "ok" }))
  );
  assert.equal(clean, "Plan acceptance: 1/1 acceptance criteria backed by a passing command.");
});

// ── the loop actually holds (integration over runAgent with a stubbed model) ───────────────────────

test("runAgent: finish is held once when a completed step's acceptance never passed, then accepted", async () => {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index === 0) {
      // Plan a step, mark it complete, and give it a criterion naming a test.
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "p",
                    type: "function",
                    function: {
                      name: "update_plan",
                      arguments: JSON.stringify({
                        steps: [{ description: "Add the flag", status: "completed", acceptance: "test_flag_enabled passes" }]
                      })
                    }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    if (index === 1) {
      // Land an edit so the earlier zero-edit holds do not fire instead of ours.
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "w",
                    type: "function",
                    function: { name: "write_file", arguments: JSON.stringify({ path: "flag.txt", content: "on\n" }) }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    // Every later turn tries to finish.
    return buildSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: `f${index}`,
                  type: "function",
                  function: { name: "finish", arguments: JSON.stringify({ summary: "done" }) }
                }
              ]
            },
            finish_reason: "tool_calls"
          }
        ]
      }
    ]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      const result = await runAgent({
        workspaceRoot: cwd,
        jobId: "task-acceptance",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "add the flag" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 8
      });

      const held = bodies.some((b) => b.includes("you marked these step(s) COMPLETE"));
      assert.ok(held, "the first finish must be refused — the criterion named a test nothing ran");
      assert.ok(bodies.some((b) => b.includes("test_flag_enabled")), "and the refusal quotes the criterion");
      // One-shot: the run still ends. Edits already exist, so a repeating hold could only stall it.
      assert.equal(result.finished, true, "the second finish is accepted — the hold is one-shot by design");
      assert.deepEqual(result.acceptance.unevidenced.map((r) => r.acceptance), ["test_flag_enabled passes"]);
      assert.equal(result.acceptance.evidenced.length, 0);
      assert.match(
        acceptanceSummary(result.acceptance),
        /0\/1 acceptance criteria backed by a passing command; 1 named a check that was never seen to pass/,
        "and the run REPORTS the unevidenced claim rather than swallowing it"
      );
    });
  } finally {
    mock.restore();
  }
});

// ── the worst instance of the same class (harness v3.60.0 §1, swept) ──────────────────────────────
//
// The tester reported `remapScores` treating JSON `null` as a zero. The class is
// `Number.isFinite(Number(x))` doing double duty as "is a number" and "was provided" — and this site carried the
// serious one. `ok = Number(exitCode) === 0`, and a command killed by a signal or by OUR OWN TIMEOUT has
// `status: null` (verified: spawnSync on timeout returns `{status: null, signal: "SIGTERM", error: ETIMEDOUT}`).
// So a suite that never finished was recorded as one that PASSED, and then stood as evidence that an acceptance
// criterion was met. A type coercion was issuing the one thing this engine exists to refuse: a pass that never
// happened.

test("a command that never reported an exit code is NOT a passing command", () => {
  const killed = createEvidenceStore();
  recordCommandEvidence(killed, { command: "pytest -k test_slow", exitCode: null, stdout: "test_slow ..." });
  assert.equal(killed.entries[0].ok, false, "a timed-out or signal-killed command did not pass");
  assert.equal(
    classifyAcceptance("test_slow passes", killed).state,
    "unevidenced",
    "and it must not evidence the criterion it was named by"
  );
  // Its output is still retained — number provenance asks where a figure came from, not whether it was good news.
  assert.match(killed.entries[0].output, /test_slow/);
  // Every other absent shape reads the same way, and a real 0 still passes.
  for (const absent of [undefined, "", "   "]) {
    const s = createEvidenceStore();
    recordCommandEvidence(s, { command: "x", exitCode: absent });
    assert.equal(s.entries[0].ok, false, JSON.stringify(absent));
  }
  const green = createEvidenceStore();
  recordCommandEvidence(green, { command: "x", exitCode: 0 });
  assert.equal(green.entries[0].ok, true, "a reported zero is still a pass");
  recordCommandEvidence(green, { command: "y", exitCode: "0" });
  assert.equal(green.entries[1].ok, true, "and so is a numeric string, which is how a JSON payload delivers one");
});

// ── the audit's own opt-out (v3.67.0) ─────────────────────────────────────────────────────────────
//
// PROMPTED BY the ARC-AGI-3 skill report. Its mechanism is not a prompt and not really a skill: the tool call is
// REJECTED unless the model filled in its reasoning and its prediction of the next step. The field is not
// optional, so there is no way to answer without doing the thinking.
//
// Held against this module it names a hole that shipped with it. `auditAcceptance` opens with
// `if (!criterion) continue;`, and `update_plan`'s schema calls the field "Optional but recommended" — so the
// whole v3.51.0 mechanism was opt-out at the model's discretion and free to take: state a criterion and it may
// be held against you, state none and nothing is checked at all. The plan-critique prompt asks for one, which
// made it a directive with no check behind it.

test("a plan that states no criterion at all is the ONE configuration the audit could not see", () => {
  const store = createEvidenceStore();
  const plan = [
    { description: "add the system", status: "completed" },
    { description: "register it", status: "completed" }
  ];
  // The pre-existing audit: nothing to audit, nothing to say. That is correct for what it does, and it is also
  // exactly how a run opts out of it.
  assert.deepEqual(auditAcceptance(plan, store).audited, 0);
  assert.equal(acceptanceHoldMessage(auditAcceptance(plan, store)), null);

  const coverage = acceptanceCoverage(plan);
  assert.deepEqual(
    { completed: coverage.completed, withCriterion: coverage.withCriterion, absent: coverage.absent },
    { completed: 2, withCriterion: 0, absent: true }
  );
  const hold = acceptanceMissingHoldMessage(coverage, store);
  assert.match(hold, /finish refused \(one-time check\)/);
  assert.match(hold, /rests on a checkmark you wrote yourself/);
  assert.match(hold, /say so explicitly/, "the 'nothing here is runnable' exit stays open");
});

test("it is narrow on purpose — partial coverage, a one-step plan, and a passing command are all silence", () => {
  const store = createEvidenceStore();
  // ONE criterion is enough: the audit is live and doing its work, so a second mechanism would only add noise.
  assert.equal(
    acceptanceCoverage([
      { description: "a", status: "completed", acceptance: "test_a passes" },
      { description: "b", status: "completed" }
    ]).absent,
    false
  );
  // A one-step plan is a formality, and an unstarted plan has nothing to claim.
  assert.equal(acceptanceCoverage([{ description: "a", status: "completed" }]).absent, false);
  assert.equal(acceptanceCoverage([{ description: "a", status: "pending" }, { description: "b", status: "pending" }]).absent, false);
  assert.equal(acceptanceCoverage([]).absent, false);
  assert.equal(acceptanceCoverage(null).absent, false);

  // And a run that actually RAN something green is not resting on its checkmarks — demanding a per-step
  // criterion there would be asking for prose on top of evidence, which is the wrong way round.
  const plan = [
    { description: "add the system", status: "completed" },
    { description: "register it", status: "completed" }
  ];
  assert.equal(hasPassingEvidence(store), false);
  assert.ok(acceptanceMissingHoldMessage(acceptanceCoverage(plan), store));
  recordCommandEvidence(store, { command: "npm test", exitCode: 0, stdout: "12 passing" });
  assert.equal(hasPassingEvidence(store), true);
  assert.equal(acceptanceMissingHoldMessage(acceptanceCoverage(plan), store), null);

  // A command that FAILED is not a pass, and neither is one killed by a timeout (exitCode null) — the same
  // provenance rule the rest of this module runs on.
  const red = createEvidenceStore();
  recordCommandEvidence(red, { command: "npm test", exitCode: 1, stdout: "1 failing" });
  recordCommandEvidence(red, { command: "pytest", exitCode: null, stdout: "" });
  assert.equal(hasPassingEvidence(red), false);
  assert.ok(acceptanceMissingHoldMessage(acceptanceCoverage(plan), red));
});

test("runAgent: the omission is held at finish, and the run still ends", async () => {
  const bodies = [];
  const progress = [];
  const step = (index) => {
    if (index === 0) {
      // Two completed steps, NO acceptance criterion on either — the configuration the audit skipped in silence.
      return {
        name: "update_plan",
        arguments: JSON.stringify({
          steps: [
            { description: "Add the flag", status: "completed" },
            { description: "Wire it into the loader", status: "completed" }
          ]
        })
      };
    }
    if (index === 1) {
      return { name: "write_file", arguments: JSON.stringify({ path: "flag.txt", content: "on\n" }) };
    }
    return { name: "finish", arguments: JSON.stringify({ summary: "Added the flag and wired it in." }) };
  };
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: step(index) }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      const result = await runAgent({
        workspaceRoot: cwd,
        jobId: "acceptance-missing",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "add a feature flag and wire it into the loader" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 12,
        onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
      });
      // The unit tests above pass whether or not this is wired — that is the lesson of the self-wired hold, which
      // was green in its unit test and dead at the call site for eight releases. This is the assertion that fails
      // if the hold is ever disconnected.
      assert.ok(
        bodies.some((b) => b.includes("rests on a checkmark you wrote yourself")),
        "the hold reached the model"
      );
      assert.equal(result.reliability.holdCounts["acceptance-missing"], 1, "and it is counted, like every hold");
      assert.ok(progress.some((m) => /state no acceptance criterion/.test(m)));
      assert.equal(result.finished, true, "one-shot: the second finish is accepted, so a run can never stall here");
    });
  } finally {
    mock.restore();
  }
});

// FEEDBACK (benchmarks §7 #3 — E3: a truthful "600 passed" flagged as appearing in no command): the store
// kept the HEAD of a command's output, and a test runner prints its summary at the END — every long suite
// run lost exactly the line the audits need. Head AND tail are kept now.
test("recordCommandEvidence keeps the tail — a long suite run's summary line survives into the audit", async () => {
  const store = createEvidenceStore();
  const dots = ".".repeat(12000);
  recordCommandEvidence(store, {
    command: "python -m pytest tests/ -q",
    exitCode: 1,
    stdout: dots + "\n1 failed, 600 passed, 178 skipped in 62.15s",
    stderr: ""
  });
  assert.ok(store.entries[0].output.includes("600 passed"), "the summary at the tail is evidence now");
  const { auditNumbers } = await import("../scripts/lib/number-provenance.mjs");
  const audit = auditNumbers("The suite reports 600 passed and 178 skipped.", store);
  assert.equal(audit.ungrounded.length, 0, "the truthful report grounds — no false accusation");
});
