// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA harness report v3.91.0 §1): the field found `stopReason` accepted by buildRunVerdict and never
// read — in the function the harness had tested most heavily. Their diagnosis: "Deep coverage of the wired
// paths is exactly what makes a dead parameter invisible: everything I asserted passed, because everything I
// asserted was about something else." The harness closed the gap on its side (§AT4: every documented signal
// must be able to flip a baseline DONE). This file is the engine-side closure, one step stronger because the
// engine owns the source: the inventory of accepted signals is read out of the destructure in verdict.mjs
// ITSELF and must equal the classification below — so a fourteenth signal added without an assertion fails
// here, at `npm test`, instead of in a field report ten releases later.
//
// Scope is deliberate: buildRunVerdict is the one place where a dead signal inverts the engine's thesis
// (printing DONE over unfinished work). Other option-bags are partially consumed by design and are pinned by
// their own wiring tests; sweeping them into this mechanism would assert an invariant they don't hold.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildRunVerdict } from "../scripts/lib/verdict.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// Every signal buildRunVerdict accepts, classified. A FLIP signal must, alone, turn a baseline DONE into
// NOT DONE with exactly its own reason code and exactly its documented lift flag (undefined = deliberately
// none). METADATA signals are read — the verdict carries or renders them — but never accuse on their own.
const FLIP = {
  probeTamper: { value: ["scoring/oracle.test.mjs"], code: "probe-tamper", flag: undefined },
  gate: { value: { command: "npm test", passed: false, exitCode: 1 }, code: "gate-red", flag: undefined },
  notDelivered: { value: true, code: "no-edits", flag: undefined },
  // Field (Java→Go migration): the footer printed the NO-OP banner and `Verdict: ✅ DONE` four lines apart.
  // The banner lived only in the renderer, so the verdict never knew. No lift flag on purpose — nothing should
  // SUPPRESS "the tree is unchanged"; the remedy is to find out why the edits did not land.
  noOp: { value: true, code: "no-op", flag: undefined },
  testsRequestedButMissing: { value: true, code: "tests-missing", flag: "RECKON_ALLOW_MISSING_TESTS=1" },
  parityUnmet: { value: true, code: "parity-unmet", flag: "RECKON_ALLOW_MISSING_TESTS=1" },
  optimizedWithoutProfile: { value: true, code: "no-profile", flag: "RECKON_ALLOW_NO_PROFILE=1" },
  docsUnverified: { value: true, code: "docs-unverified", flag: "RECKON_ALLOW_UNVERIFIED_DOCS=1" },
  autoVerify: { value: { regression: true, command: "go test ./..." }, code: "verify-regression", flag: undefined },
  planUnreconciled: { value: "2 of 6 plan items unreconciled after the finish-time ask", code: "plan-unfinished", flag: "RECKON_ALLOW_UNFINISHED_PLAN=1" },
  // Harness study 2026-12-07: a stray rules.test.mjs, created unasked and left after the finish hold, went out as DONE.
  unrequestedTests: { value: ["rules.test.mjs"], code: "unrequested-test", flag: "RECKON_ALLOW_UNREQUESTED_TESTS=1" },
  // v3.147.0, operator: "if the analysis shows it is not ready while the gate shows it is ready, that is a
  // signal to continue the work." The readiness review had been advisory by construction — a green `go test`
  // over a port the reviewer rejected on four contract defects still read DONE. It is the ONLY judgment-shaped
  // signal in this table, so its bar is set in readinessBlocksDone rather than here: the level must be
  // not-ready AND a high-severity concern must have anchored to the run's own material. What arrives here is
  // already that decision, never an opinion.
  readinessBlocked: { value: { count: 1, claims: ["query parameters are not encoded"] }, code: "not-ready", flag: "RECKON_ALLOW_UNREADY=1" },
  // v3.156.0 (docs/completeness-proposal.md P3): a check the model never saw. Red here is the one finding no
  // hold can make — the model could not have built to it — so there is deliberately no lift: an operator who
  // wants the run accepted unsets RECKON_HIDDEN_GATE, or reveals it for one loop. The hostile value is what
  // summarizeHiddenGate returns for a red step; it carries no command, by construction.
  hiddenGate: { value: { passed: false, exitCode: 1, timedOut: false, hollow: false, revealed: false, loops: 0, output: "2 failed" }, code: "held-out-red", flag: undefined },
  ranOutOfTime: { value: true, code: "timeout", flag: "RECKON_RUN_TIMEOUT_MS" },
  // A2 §3: a write run that ended with no final message and no finish() reported nothing — and skipped every
  // finish-time hold. Silence is never DONE; no lift flag, the remedy is a resume that finishes properly.
  endedSilently: { value: true, code: "silent-end", flag: undefined },
  // v3.170.0 (docs/port-pipeline-proposal.md §4.3): strict completeness — the ledger's rows short of evidence
  // in the gated kinds, computed by completeness.mjs and null under the default mode. The field's accepted port
  // said DONE with `types 1/35`, thirty-three DTOs declared away; the ledger knew and the verdict never read it.
  // The lift is the mode itself: `default` is what unset means, so the flag names a value, not a `1`.
  completeness: { value: { mode: "strict", source: "env", count: 1, summary: "types 1 blocked", rows: [{ kind: "port-type", id: "FolderDTO", status: "blocked", note: "blocked: declared nowhere in the tree" }] }, code: "incomplete", flag: "RECKON_COMPLETENESS=default" },
  // v3.174.0 (field, project A run 1 — R1): the run's own `CONTRADICTS: <test> — <reason>` — the honest stop
  // for an oracle the run could not satisfy without bending the product. The lift is the oracle-update escape that
  // already exists: under it the test is the run's to change, and the companion passes null.
  oracleContradictions: { value: [{ test: "tests/review-assistant.test.mjs", reason: "it publishes a second version with the same digest and expects success; the registry rejects a duplicate digest by design" }], code: "oracle-contradiction", flag: "RECKON_ALLOW_ORACLE_UPDATE=1" },
  // v3.174.0 (the same run): the 0011 migration that rebuilt `artifact_versions` without its `quality` column, unrequested
  // by the brief. Data dropped is the operator's decision; the lift is explicit and the footer line prints under it too.
  destructiveMigrations: { value: [{ file: "packages/server/migrations/0011_review_assistant_digest.sql", statements: ["DROP TABLE artifact_versions"] }], code: "destructive-migration", flag: "RECKON_ALLOW_DESTRUCTIVE_MIGRATION=1" },
  // task-result-contract (field report 2026-10-21): the per-criterion assessment of the actual result. A content criterion
  // a green command cannot close stays failed / not-verified, and that is NOT DONE; no lift flag - the remedy is evidence.
  resultAssessment: { value: { v: 1, status: "not-verified", criteria: [{ id: "AC1", outcome: "not-verified", method: "semantic", reason: "the semantic assessment was unavailable" }] }, code: "result-unverified", flag: undefined },
  // Two hostile shapes, and NEITHER carries a lift flag: raising the budget PREVENTS the situation, it must
  // never SUPPRESS the finding (the rejected-first-attempt note in the field fix, pinned).
  stopReason: [
    { value: "max_iterations", code: "budget-exhausted", flag: undefined },
    { value: "stuck_no_edits", code: "stuck", flag: undefined },
    // Benchmarks §3 #3 — the third stored-not-raised: B3 died on HTTP 503 and the verdict blamed the agent
    // ("planned concrete targets but applied 0 edits"). A dead provider is a named reason now, flagless —
    // the remedy is a retry, not a lift.
    { value: "error", code: "provider-error", flag: undefined }
  ]
};
const METADATA = ["write", "missingTests"];

function destructuredSignalNames() {
  const src = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "verdict.mjs"), "utf8");
  const fnAt = src.indexOf("export function buildRunVerdict");
  assert.ok(fnAt >= 0, "buildRunVerdict exists in verdict.mjs");
  const openAt = src.indexOf("const {", fnAt);
  const closeAt = src.indexOf("} = signals;", openAt);
  assert.ok(openAt > fnAt && closeAt > openAt, "the signals destructure block is where this test expects it");
  const names = [];
  for (const rawLine of src.slice(openAt + "const {".length, closeAt).split("\n")) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    for (const chunk of line.split(",")) {
      const m = chunk.trim().match(/^([A-Za-z_$][\w$]*)/);
      if (m) names.push(m[1]);
    }
  }
  return names;
}

test("the signal inventory is read from the source and must equal the classification — a new signal cannot be added silently", () => {
  const names = destructuredSignalNames();
  assert.equal(new Set(names).size, names.length, "the destructure has no duplicate names");
  const classified = [...Object.keys(FLIP), ...METADATA];
  assert.deepEqual(
    names.slice().sort(),
    classified.slice().sort(),
    "buildRunVerdict's destructure and this test's classification diverged — classify the new signal as FLIP (with its hostile value, reason code and exact lift flag) or METADATA (read but never accusing), and assert it below"
  );
});

test("baseline: all-benign is DONE — asserted first so nothing below can pass vacuously", () => {
  const v = buildRunVerdict({});
  assert.equal(v.done, true);
  assert.deepEqual(v.reasons, []);
  // A benign gate is read in the benign direction too, not merely ignored:
  const green = buildRunVerdict({ gate: { command: "npm test", passed: true } });
  assert.equal(green.done, true);
  assert.equal(green.gate, "passed");
});

test("every flip signal, alone, produces exactly its own reason with its exact lift flag", () => {
  for (const [name, spec] of Object.entries(FLIP)) {
    for (const c of Array.isArray(spec) ? spec : [spec]) {
      const v = buildRunVerdict({ [name]: c.value });
      assert.equal(v.done, false, `${name} = ${JSON.stringify(c.value)} must flip the baseline DONE`);
      assert.equal(v.reasons.length, 1, `${name} alone yields exactly one reason, its own`);
      assert.equal(v.reasons[0].code, c.code, `${name} names its reason`);
      assert.equal(v.reasons[0].flag, c.flag, `${name}: the lift flag must be exactly ${c.flag ?? "ABSENT"} — a flag that does not do what it promises is worse than none`);
    }
  }
});

test("all hostile at once: no reason shadows another, and the most damning leads", () => {
  const everything = {};
  for (const [name, spec] of Object.entries(FLIP)) everything[name] = Array.isArray(spec) ? spec[0].value : spec.value;
  const v = buildRunVerdict(everything);
  assert.equal(v.done, false);
  // stopReason can only hold one value at a time, so eighteen distinct reasons coexist (13 before v3.147.0's
  // `not-ready`, 14 before v3.156.0's `held-out-red`, 15 before v3.170.0's `incomplete`, 16 before v3.174.0's
  // `oracle-contradiction` and `destructive-migration`). The number moves with the table above and must FAIL when a
  // signal is added without it.
  // task-result-contract: 19 with `result-unverified` (the per-criterion assessment of the actual result).
  // adaptive-control: 20 with `unrequested-test` (a test file the request never asked for, left after the finish hold).
  assert.equal(v.reasons.length, 20, "every hostile signal contributes its reason; none is swallowed");
  assert.equal(v.reasons[0].code, "probe-tamper", "the documented order: a tampered oracle discredits everything after it");
  assert.equal(v.reasons[1].code, "gate-red");
  assert.equal(v.reasons[2].code, "held-out-red", "a red check the model never saw sits directly under the visible gate");
});

test("metadata and boundaries: read but never accusing — write, missingTests, an unknown stopReason, a non-regression autoVerify", () => {
  const w = buildRunVerdict({ write: true });
  assert.equal(w.done, true);
  assert.equal(w.write, true, "write is READ into the verdict, not merely accepted");

  const detailAlone = buildRunVerdict({ missingTests: { changed: 3 } });
  assert.equal(detailAlone.done, true, "the detail-carrier alone accuses nobody");
  const detailWired = buildRunVerdict({ testsRequestedButMissing: true, missingTests: { changed: 3 } });
  assert.match(detailWired.reasons[0].text, /\(3 files\)/, "…but it is READ: it feeds the reason's text");

  const unknown = buildRunVerdict({ stopReason: "operator-interrupt" });
  assert.equal(unknown.done, true, "an unrecognised stopReason is not invented into an accusation");
  assert.equal(unknown.stopReason, "operator-interrupt", "…and is still carried on the verdict");

  const noRegression = buildRunVerdict({ autoVerify: { regression: false, command: "npm test" } });
  assert.equal(noRegression.done, true, "an after-run check that matches the baseline is not this run's fault");
  assert.deepEqual(noRegression.autoVerify, { regression: false, command: "npm test" }, "…and the probe result is carried");
});
