// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM Omni-Scientist/OmniScientist, v3.59.0: "a validation gate confirms all reported values appeared in
// actual run outputs before approving the draft" — every number in a generated paper links to an execution record.
//
// That is this project's own thesis on a surface it had left entirely uncovered. We verify a review finding's
// quoted code against the tree, a plan step's acceptance criterion against a passing command, the summary's prose
// against the recorded edits, the accounting against the disk — and the sentences an operator actually acts on
// ("287 tests pass", "340ms down to 12ms", "coverage 61% → 88%") were the model's word and nothing else.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  measurementClaims,
  classifyClaim,
  auditNumbers,
  numberHoldMessage,
  numberSummary
} from "../scripts/lib/number-provenance.mjs";
import { createEvidenceStore, recordCommandEvidence, classifyAcceptance } from "../scripts/lib/acceptance.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const storeWith = (...cmds) => {
  const s = createEvidenceStore();
  for (const c of cmds) recordCommandEvidence(s, c);
  return s;
};

// ── what counts as a measurement ──────────────────────────────────────────────────────────────────

test("the four measurement shapes are found, and nothing else is", () => {
  const claims = measurementClaims(
    "287 passed, 12 failed in 12.3s. Coverage 61% → 88%. Now 4x faster (340ms down to 12ms)."
  );
  assert.deepEqual(claims.map((c) => c.raw), ["287 passed", "12 failed", "61%", "88%", "12.3s", "340ms", "12ms", "4x"]);
  assert.deepEqual([...new Set(claims.map((c) => c.kind))], ["tests", "percent", "duration", "factor"]);
});

test("numbers that are NOT measurements are left alone — the whole reason this is usable", () => {
  // A check that flagged every integer in a summary would be noise, and noise is how a check stops being read.
  const text =
    "Edited ui_thread.py line 42 and tray.py:118. Bumped to v3.58.0 on Python 3.11, port 8080, issue #412, step 3.";
  assert.deepEqual(measurementClaims(text), []);
  // Counts of our own work are covered by the edit accounting, not by this.
  assert.deepEqual(measurementClaims("Changed 3 files and added 2 functions."), []);
  assert.deepEqual(measurementClaims(""), []);
  assert.deepEqual(measurementClaims(null), []);
});

// ── grounding ─────────────────────────────────────────────────────────────────────────────────────

test("a value is grounded by a command that RAN — including one that failed", () => {
  // The opposite of the acceptance check, deliberately: acceptance asserts success, so only a PASSING command can
  // evidence it. Provenance asks where a figure came from. "12 tests still fail" is an honest number out of a red
  // run, and demanding it come from a green one would punish the honest report.
  const red = storeWith({ command: "python -m pytest -q", exitCode: 1, stdout: "287 passed, 12 failed in 12.30s" });
  assert.equal(classifyClaim({ value: "12", unit: "failed" }, red).state, "grounded");
  assert.equal(classifyClaim({ value: "287", unit: "passed" }, red).state, "grounded");
  // ...and the acceptance check is UNAFFECTED by that widening: it still ignores every failed entry.
  assert.equal(classifyAcceptance("test_thing passes", storeWith({ command: "pytest -k test_thing", exitCode: 1, stdout: "ok" })).state, "unevidenced");
});

test("trailing zeros are the same measurement — pytest prints 12.30s, a model writes 12.3s", () => {
  const store = storeWith({ command: "pytest -q", exitCode: 0, stdout: "3 passed in 12.30s" });
  assert.equal(classifyClaim({ value: "12.3", unit: "s" }, store).state, "grounded");
  assert.equal(classifyClaim({ value: "12.30", unit: "s" }, store).state, "grounded");
  assert.equal(classifyClaim({ value: "12", unit: "s" }, store).state, "ungrounded", "12s is not 12.3s");
  // The other direction too: a claim of 5s against a printed 5.00s.
  assert.equal(classifyClaim({ value: "5", unit: "s" }, storeWith({ command: "x", exitCode: 0, stdout: "in 5.00s" })).state, "grounded");
});

test("a number boundary is enforced — a coincidence must not ground a claim", () => {
  const store = storeWith({ command: "npm test", exitCode: 0, stdout: "1287 passed" });
  assert.equal(classifyClaim({ value: "287", unit: "passed" }, store).state, "ungrounded", "1287 is not 287");
  assert.equal(classifyClaim({ value: "1287", unit: "passed" }, store).state, "grounded");
  // The unit is required with the number: a bare 88 in a build log grounds nothing.
  assert.equal(classifyClaim({ value: "88", unit: "%" }, storeWith({ command: "build", exitCode: 0, stdout: "88 modules" })).state, "ungrounded");
  assert.equal(classifyClaim({ value: "88", unit: "%" }, storeWith({ command: "cov", exitCode: 0, stdout: "TOTAL 88%" })).state, "grounded");
  // The word family bridges the model's spelling and the tool's: "287 tests pass" vs pytest's "287 passed".
  assert.equal(classifyClaim({ value: "287", unit: "pass" }, storeWith({ command: "pytest", exitCode: 0, stdout: "287 passed" })).state, "grounded");
});

// v3.174.0 (field, project A run 2 — segment 2, iteration 8): node:test prints its summary UNIT-FIRST,
// `ℹ pass 8` / TAP `# pass 8`, and the model wrote `8 pass, 0 fail`. Even with the gate's output in the store the
// count stayed "ungrounded", because the matcher read number-then-unit only. A runner's own summary grounds the
// count it prints in whichever order the runner spells it; the digit boundary holds in that direction too.
test("node:test's unit-first summary grounds the count it prints — `ℹ pass 8` ⇄ `8 pass`", () => {
  const spec = storeWith({ command: "node --test tests/review-assistant.test.mjs", exitCode: 0, stdout: "ℹ tests 8\nℹ suites 0\nℹ pass 8\nℹ fail 0\n" });
  assert.equal(classifyClaim({ value: "8", unit: "pass" }, spec).state, "grounded");
  assert.equal(classifyClaim({ value: "0", unit: "fail" }, spec).state, "grounded");
  assert.equal(classifyClaim({ value: "8", unit: "pass" }, spec).where, "node --test tests/review-assistant.test.mjs");
  const tap = storeWith({ command: "node --test --test-reporter=tap x.test.mjs", exitCode: 0, stdout: "# tests 8\n# pass 8\n# fail 0\n" });
  assert.equal(classifyClaim({ value: "8", unit: "passed" }, tap).state, "grounded");
  // The boundary is kept: `pass 80` does not ground a claim of 8, and `pass 8` does not ground 80.
  assert.equal(classifyClaim({ value: "8", unit: "pass" }, storeWith({ command: "x", exitCode: 0, stdout: "ℹ pass 80" })).state, "ungrounded");
  assert.equal(classifyClaim({ value: "80", unit: "pass" }, spec).state, "ungrounded");
  // Only the test-count family is spelled unit-first by a runner; a duration or a percentage is not.
  assert.equal(classifyClaim({ value: "12", unit: "ms" }, storeWith({ command: "x", exitCode: 0, stdout: "ms 12" })).state, "ungrounded");
  assert.equal(classifyClaim({ value: "88", unit: "%" }, storeWith({ command: "x", exitCode: 0, stdout: "% 88" })).state, "ungrounded");
});

test("the command LINE grounds a value too, not only its output", () => {
  const store = storeWith({ command: "node bench.mjs --budget 500ms", exitCode: 0, stdout: "" });
  assert.match(classifyClaim({ value: "500", unit: "ms" }, store).where ?? "", /bench\.mjs/);
  // ...but the unit still has to be there. A bare number in a command line grounds nothing: the first version of
  // this test asserted that `--iters 500` grounds a claim of "500×", and it does not — correctly.
  const bare = storeWith({ command: "./bench --iters 500", exitCode: 0, stdout: "" });
  assert.equal(classifyClaim({ value: "500", unit: "x" }, bare).state, "ungrounded");
});

// ── the audit, the refusal, the report ────────────────────────────────────────────────────────────

test("the audit splits the summary, and the refusal names only what is unbacked", () => {
  const store = storeWith(
    { command: "python -m pytest -q", exitCode: 1, stdout: "287 passed, 12 failed in 12.30s" },
    { command: "coverage report", exitCode: 0, stdout: "TOTAL 1200 140 88%" }
  );
  const audit = auditNumbers("287 passed and 12 failed in 12.3s. Coverage is 88%. Now 4x faster (12ms).", store);
  assert.deepEqual(audit.grounded.map((c) => c.raw), ["287 passed", "12 failed", "88%", "12.3s"]);
  assert.deepEqual(audit.ungrounded.map((c) => c.raw), ["12ms", "4x"]);
  assert.equal(audit.checked, 6);
  const hold = numberHoldMessage(audit);
  assert.match(hold, /appear in no command this run actually ran: `12ms`, `4x`/);
  assert.ok(!hold.includes("287"), "a grounded value is never named in the refusal");
  assert.match(hold, /Either RUN the thing that produces it and quote what it printed/);
  assert.match(hold, /If the value came from reading a file rather than running anything, say so/,
    "the honest way out for a figure that was read, not measured");
  assert.match(numberSummary(audit), /4\/6 measured value\(s\) traced to a command this run ran/);
});

test("a summary with no measurements, and a fully grounded one, are both silent about failure", () => {
  const clean = auditNumbers("Renamed the tray and wired the hotkeys.", storeWith({ command: "x", exitCode: 0 }));
  assert.equal(clean.checked, 0);
  assert.equal(numberHoldMessage(clean), null);
  assert.equal(numberSummary(clean), null, "no claims, no line");
  const all = auditNumbers("3 passed.", storeWith({ command: "pytest", exitCode: 0, stdout: "3 passed" }));
  assert.equal(numberHoldMessage(all), null);
  assert.equal(numberSummary(all), "Reported numbers: 1/1 measured value(s) traced to a command this run ran.");
});

test("a run that ran NOTHING gets the sharpest form of the refusal", () => {
  const audit = auditNumbers("All 287 tests pass and coverage is 88%.", createEvidenceStore());
  assert.equal(audit.ranCommands, 0);
  assert.match(numberHoldMessage(audit), /did not run a single command, so there is nowhere these could have come from/);
});

// ── the loop actually holds ───────────────────────────────────────────────────────────────────────

test("runAgent: a finish claiming a measurement nothing produced is refused once, then accepted", async () => {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index === 0) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "w", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "a.txt", content: "x\n" }) } }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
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
                  function: { name: "finish", arguments: JSON.stringify({ summary: "Done — all 287 tests pass and the path is 4x faster." }) }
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
        jobId: "task-numbers",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "rename the tray title" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 8
      });
      const held = bodies.find((b) => b.includes("appear in no command this run actually ran"));
      assert.ok(held, "the first finish must be refused");
      assert.match(held, /287 tests pass/);
      assert.match(held, /did not run a single command/);
      assert.equal(result.finished, true, "one-shot — rewriting a sentence is free, stalling is not");
      assert.equal(result.numbers.ungrounded.length, 2, "and the run REPORTS the unbacked claims rather than swallowing them");
    });
  } finally {
    mock.restore();
  }
});

test("runAgent: an honest summary with no measurements is never held", async () => {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index === 0) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "w", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "a.txt", content: "x\n" }) } }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    return buildSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: `f${index}`, type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "Created a.txt with the flag enabled." }) } }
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
      await runAgent({
        workspaceRoot: cwd,
        jobId: "task-honest-numbers",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "rename the tray title" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 6
      });
      assert.ok(!bodies.some((b) => b.includes("appear in no command this run actually ran")));
    });
  } finally {
    mock.restore();
  }
});
