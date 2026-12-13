// SPDX-License-Identifier: AGPL-3.0-or-later
// reckon-office field campaign §5.9 / §6.3 / §6.6 #1 (v3.33.0): ONE verdict that includes the GATE and always
// names its reasons, and the iteration accounting every surface shares. The literal field shapes are pinned:
//   * Z14 / Z21 — `completed` while the exit gate was RED (the gate was not in the exit status at all);
//   * Z30 / Z33 / Z34 / Z37 — `failed` beside "gate green / 287 passed" with no reason attached;
//   * Z1 / Z11 / Z30 — "42/30", "99/45": a summed iteration count over the LAST wave's cap.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { buildRunVerdict, verdictLine, verdictSummary, gateState } from "../scripts/lib/verdict.mjs";
import { buildTaskFooter, iterationAccounting, renderStoredJobResult } from "../scripts/lib/render.mjs";

const GREEN = { command: "pytest -q", passed: true, loops: 1, chain: [{ name: "tests", command: "pytest -q", passed: true, exitCode: 0, testsRan: 287 }] };
const RED = { command: "pytest -q", passed: false, exitCode: 1, loops: 3, failedStep: "tests", chain: [{ name: "tests", command: "pytest -q", passed: false, exitCode: 1 }] };

// ---- the gate is part of the verdict (Z14 / Z21) --------------------------------------------------

test("buildRunVerdict: a RED exit gate is NOT DONE — the half that was missing from the exit status", () => {
  const verdict = buildRunVerdict({ write: true, gate: RED });
  assert.equal(verdict.done, false, "exitStatus 0 on a red gate let the job report `completed` (Z14, Z21)");
  assert.equal(verdict.gate, "failed");
  assert.equal(verdict.reasons[0].code, "gate-red");
  assert.match(verdictLine(verdict, { gate: RED }), /NOT DONE/);
  assert.match(verdictLine(verdict, { gate: RED }), /exit gate is RED/);
});

test("buildRunVerdict: a green gate with nothing else outstanding is DONE", () => {
  const verdict = buildRunVerdict({ write: true, gate: GREEN });
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.done, true);
  assert.match(verdictLine(verdict, { gate: GREEN }), /✅ DONE/);
  assert.equal(verdictSummary(verdict), null);
});

test("gateState: no gate is a distinct state, and the verdict line says the run proved nothing", () => {
  assert.equal(gateState(null), null);
  assert.equal(gateState({}), null);
  assert.equal(gateState(GREEN), "passed");
  assert.equal(gateState(RED), "failed");
  const line = verdictLine(buildRunVerdict({ write: true, gate: null }), { gate: null });
  assert.match(line, /no objective check ran/);
  assert.match(line, /--until/);
});

// ---- a NOT-DONE verdict always names its reason (Z30 / Z33 / Z34 / Z37) ---------------------------

test("buildRunVerdict: every not-done reason is named, with the flag that lifts it", () => {
  const verdict = buildRunVerdict({
    write: true,
    gate: GREEN,
    docsUnverified: true,
    ranOutOfTime: true
  });
  assert.equal(verdict.done, false);
  assert.deepEqual(verdict.reasons.map((r) => r.code), ["docs-unverified", "timeout"]);
  const line = verdictLine(verdict, { gate: GREEN });
  // The field complaint verbatim: "failed" next to "287 passed" with nothing saying why.
  assert.match(line, /RECKON_ALLOW_UNVERIFIED_DOCS=1/);
  assert.match(line, /Exit gate: ✅ GREEN/, "the gate's own result stands beside the verdict, never instead of it");
  assert.match(verdictSummary(verdict), /\(\+1 more\)/);
  assert.match(verdictSummary(verdict), /exit gate green/);
});

test("buildRunVerdict: reason order puts the most damning first", () => {
  const verdict = buildRunVerdict({
    write: true,
    gate: RED,
    probeTamper: ["tests/oracle_probe.py"],
    notDelivered: true,
    testsRequestedButMissing: true,
    missingTests: { changed: 3 }
  });
  assert.deepEqual(verdict.reasons.map((r) => r.code), ["probe-tamper", "gate-red", "no-edits", "tests-missing"]);
  assert.match(verdictSummary(verdict), /off-limits judging file/);
});

test("footer: the verdict is the FIRST line, and a green gate under a failed run is stated as such", () => {
  const lines = buildTaskFooter({
    verdict: buildRunVerdict({ write: true, gate: GREEN, docsUnverified: true }),
    gate: GREEN,
    write: true,
    stopReason: "max_iterations",
    iterations: 99,
    maxIterations: 30,
    iterationSegments: [{ iterations: 45, max: 45 }, { iterations: 30, max: 30 }, { iterations: 24, max: 30 }],
    editsApplied: 12,
    touchedFiles: ["vm_capture/kb_editor_ui.py"]
  });
  assert.match(lines[0], /^Verdict: ❌ NOT DONE/);
  assert.match(lines[0], /Exit gate: ✅ GREEN/);
  // A run with no verdict in its meta (an older stored payload) simply has no verdict line.
  assert.ok(!buildTaskFooter({ write: true, iterations: 4 }).some((l) => l.startsWith("Verdict:")));
});

// ---- iteration accounting: one denominator, every surface (Z1 "42/30", Z30 "99/45") ---------------

test("iterationAccounting: waves are summed, not divided by the last wave's cap", () => {
  const three = iterationAccounting({
    iterations: 99,
    maxIterations: 30,
    iterationSegments: [{ iterations: 45, max: 45 }, { iterations: 30, max: 30 }, { iterations: 24, max: 30 }]
  });
  assert.equal(three.cap, 105, "the budget is the SUM of the waves' caps");
  assert.equal(three.split, "45/45 + 30/30 + 24/30");
  // v3.175.0 (R6): a single segment reads `30 of 30` — the pair the footer prints; the fraction is gone.
  assert.equal(iterationAccounting({ iterations: 30, maxIterations: 30 }).detail, "30 of 30");
  assert.equal(iterationAccounting({ iterations: 12 }).cap, null);
});

test("footer: NO surface prints a count over a stale cap (the 42/30 and 99/45 sightings)", () => {
  const meta = {
    write: true,
    gate: GREEN,
    stopReason: "max_iterations",
    iterations: 99,
    maxIterations: 45,
    iterationSegments: [{ iterations: 45, max: 45 }, { iterations: 30, max: 30 }, { iterations: 24, max: 30 }],
    editsApplied: 3,
    touchedFiles: ["a.py"]
  };
  const text = buildTaskFooter(meta).join("\n");
  assert.ok(!/\b99\/45\b/.test(text), "the summed count must never sit over one wave's cap");
  assert.match(text, /105-step limit across 3 attempts \(45\/45 \+ 30\/30 \+ 24\/30\)/);
  assert.match(text, /iterations: 99 \(45\/45 \+ 30\/30 \+ 24\/30/);
  assert.match(text, /ran out of its budget \(99 of 105 iteration\(s\) across 3 attempts/);
});

test("stored result: the per-wave split survives into the report the operator reads later", () => {
  // The live footer was taught the split in v3.22; renderStoredJobResult dropped `iterationSegments`, so
  // /reckon:result regressed to `99/45` — the shape the field report kept seeing.
  const out = renderStoredJobResult(
    { id: "task-1", threadId: null, write: true },
    {
      result: {
        rawOutput: "done",
        stopReason: "max_iterations",
        iterations: 99,
        maxIterations: 45,
        iterationSegments: [{ iterations: 45, max: 45 }, { iterations: 30, max: 30 }, { iterations: 24, max: 30 }],
        verdict: buildRunVerdict({ write: true, gate: GREEN, docsUnverified: true }),
        gate: GREEN
      }
    }
  );
  assert.ok(!/\b99\/45\b/.test(out));
  assert.match(out, /45\/45 \+ 30\/30 \+ 24\/30/);
  assert.match(out, /Verdict: ❌ NOT DONE/, "the stored result carries the same verdict as the live footer");
});

// FEEDBACK (migration benchmark A2 §3): a write run that burnt its output on one reasoning block and
// returned nothing — no content, no tool call, no finish() — rendered ✅ DONE with 0 edits and no gate,
// while the run that did the work and hit the cap got an honest ❌. The companion had ALREADY computed the
// fact (failureMessage: "The task ended without a final message.") and only stored it — the stopReason bug,
// different field, caught by the same report family.
test("buildRunVerdict (A2 §3): silence is never DONE — the report's one-boolean-apart table, both rows honest now", () => {
  const silent = buildRunVerdict({ write: true, endedSilently: true });
  assert.equal(silent.done, false);
  assert.equal(silent.reasons[0].code, "silent-end");
  assert.equal(silent.reasons[0].flag, undefined, "no lift — the remedy is a resume that finishes properly");
  const capped = buildRunVerdict({ write: true, notDelivered: true, stopReason: "max_iterations" });
  assert.equal(capped.done, false, "the row that already worked keeps working");
  // A read-only report run is judged by its own delivery guard, not by this signal:
  assert.equal(buildRunVerdict({ write: false, endedSilently: false }).done, true);
});

test("THE WIRING (A2 §3): the companion turns the stored fact into the signal, and rawOutput exists before the verdict", () => {
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes('endedSilently: Boolean(request.write) && !String(rawOutput ?? "").trim()'), "the signal is computed from the same fact failureMessage uses");
  const defAt = companion.indexOf("const rawOutput = agentResult.finalMessage");
  const useAt = companion.indexOf("endedSilently: Boolean(request.write)");
  assert.ok(defAt > 0 && useAt > defAt, "rawOutput is bound BEFORE the verdict reads it (the changed/bare-env scope lesson)");
  // And the agent-side half: the tool-less-end nudge arms on ANY write run now, with a no-edits variant.
  const agent = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.ok(agent.includes("if (write && !nudgedToollessEnd) {"), "the nudge no longer requires edits to arm");
  assert.ok(agent.includes("no finish(), and no edits applied"), "the empty-run variant speaks to the empty run");
});

// FEEDBACK (benchmarks §3 #3): B3's re-run died on HTTP 503; the engine retried, stopped honestly, printed
// every 503 — and the verdict said "the agent planned concrete targets but applied 0 edits". The third of
// the stored-not-raised family: the fact was in hand as stopReason === "error" and never became a reason.
test("provider-error leads, and the no-edits accusation is suppressed — zero edits under a dead provider is a consequence", () => {
  const v = buildRunVerdict({ write: true, notDelivered: true, stopReason: "error" });
  assert.equal(v.done, false);
  assert.equal(v.reasons[0].code, "provider-error", "the outage explains the run and gets read first");
  assert.ok(!v.reasons.some((r) => r.code === "no-edits"), "the agent is not blamed for the provider");
  assert.match(v.reasons[0].text, /not the agent's doing/);
  // A red gate stays factual alongside — the outage contextualises, it does not erase the record:
  const withGate = buildRunVerdict({ write: true, notDelivered: true, stopReason: "error", gate: { command: "x", passed: false, exitCode: 1 } });
  assert.ok(withGate.reasons.some((r) => r.code === "gate-red"));
  // And without the provider error the accusation still fires exactly as before:
  assert.equal(buildRunVerdict({ write: true, notDelivered: true }).reasons[0].code, "no-edits");
});

test("verify-regression names the collapse — a red baseline does not excuse a suite that no longer loads", () => {
  const v = buildRunVerdict({
    write: true,
    autoVerify: { regression: true, collapsed: true, command: "python -m pytest -q", testsRanBaseline: 779, testsRanAfter: 0 }
  });
  assert.equal(v.reasons[0].code, "verify-regression");
  assert.match(v.reasons[0].text, /779 test\(s\) at the run-start baseline and runs 0 now/);
  assert.match(v.reasons[0].text, /no longer loads/);
});
