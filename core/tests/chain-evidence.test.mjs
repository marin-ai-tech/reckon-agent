// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (pre-release audit, v3.68.0) — the class v3.64.0 opened, swept to the end.
//
// v3.64.0 carried the FILE sets across the continuation boundary and v3.65.0 carried the plan. The audit found
// three more inputs that never crossed, and the failure mode is worse than the silence that started it:
//
//   * `commandEvidence` was rebuilt per segment, so a criterion PROVEN by a passing command in segment 1 was
//     reported at finish as "never seen to pass", and a real measurement as "ungrounded". A false ACCUSATION,
//     manufactured by a budget boundary.
//   * `reproRan` was per-segment, so a repro already built and run was demanded again.
//   * Twelve finish-path guards read `ctx.editsApplied`, which is per-segment. Eleven went silent in a
//     continuation that applied nothing itself. The twelfth — the 0-edit finish rejection — has NO one-shot flag
//     and an unconditional `continue`, so it rejected finish on EVERY iteration until the budget ran out. And
//     v3.65.0's chainPlan seeding is what made its plan clause true there: a fix opened a livelock one guard over.
//
// Both polarities are pinned below, because a check that fires when it should not is not a lesser bug than one
// that never fires — it is the one that costs the operator trust.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runAgent, runEditsApplied } from "../scripts/lib/agent.mjs";
import { createEvidenceStore, recordCommandEvidence, classifyAcceptance } from "../scripts/lib/acceptance.mjs";
import { mergeRetryAccounting } from "../scripts/reckon-companion.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const SOURCE = new URL("../scripts/lib/agent.mjs", import.meta.url);

// ── the units ─────────────────────────────────────────────────────────────────────────────────────

test("a seeded evidence store carries what an earlier segment proved", () => {
  const first = createEvidenceStore();
  recordCommandEvidence(first, { command: "pytest test_flag.py", exitCode: 0, stdout: "1 passed" });
  recordCommandEvidence(first, { command: "npm run lint", exitCode: 1, stdout: "2 problems" });

  const second = createEvidenceStore(first.entries);
  assert.equal(second.entries.length, 2);
  // The criterion the run actually proved still classifies as evidenced in the segment that calls finish.
  assert.equal(classifyAcceptance("test_flag passes", second).state, "evidenced");
  // And a failing command stays failing across the boundary — carrying evidence must not launder it.
  assert.equal(second.entries.find((e) => e.command === "npm run lint").ok, false);

  // Hostile input is dropped rather than trusted: the carry crosses a process boundary as plain JSON.
  // v3.174.0: an entry says where it came from — `run` unless the carry marked it as a gate step (`gate`).
  const dirty = createEvidenceStore([null, { command: "" }, { command: "ok", ok: "yes", via: "made-up" }, "nope"]);
  assert.deepEqual(dirty.entries, [{ command: "ok", ok: false, output: "", via: "run" }]);
  assert.equal(createEvidenceStore([{ command: "npm test", ok: true, output: "", via: "gate" }]).entries[0].via, "gate");
  assert.deepEqual(createEvidenceStore().entries, []);
  assert.deepEqual(createEvidenceStore(undefined).entries, []);
});

test("runEditsApplied answers for the run, and the accessor is total", () => {
  assert.equal(runEditsApplied({ editsApplied: 2, chainEditsApplied: 3 }), 5);
  assert.equal(runEditsApplied({ editsApplied: 0, chainEditsApplied: 4 }), 4, "the segment that finishes may edit nothing");
  assert.equal(runEditsApplied({ editsApplied: 1 }), 1);
  assert.equal(runEditsApplied({}), 0);
  assert.equal(runEditsApplied(undefined), 0);
});

test("the merge unions evidence and the repro flag across attempts", () => {
  const merged = mergeRetryAccounting(
    { commandEvidence: [{ command: "pytest", ok: true, output: "" }], reproRan: true, touchedFiles: [] },
    { commandEvidence: [{ command: "npm test", ok: true, output: "" }], reproRan: false, touchedFiles: [] }
  );
  assert.equal(merged.commandEvidence.length, 2);
  assert.equal(merged.reproRan, true, "a repro RUN in either attempt was run by this run");
  // De-duplicated, so a fresh retry re-running the same suite does not inflate the list.
  const dedup = mergeRetryAccounting(
    { commandEvidence: [{ command: "pytest", ok: true, output: "" }], touchedFiles: [] },
    { commandEvidence: [{ command: "pytest", ok: true, output: "" }], touchedFiles: [] }
  );
  assert.equal(dedup.commandEvidence.length, 1);
});

// ── the wiring, over the real runAgent ────────────────────────────────────────────────────────────

const PLAN_DONE = {
  steps: [
    { description: "add the flag", status: "completed", acceptance: "test_flag passes" },
    { description: "wire it into the loader", status: "completed", acceptance: "test_flag passes" }
  ]
};

function seed(cwd) {
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "flag.txt"), "off\n", "utf8");
}

/** A continuation: a fresh runAgent seeded with an earlier segment's chain state, editing nothing itself. */
async function continuation(cwd, chain, { calls = [] } = {}) {
  const bodies = [];
  const progress = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    const step = calls[index];
    const fn = step
      ? { name: step.name, arguments: JSON.stringify(step.args) }
      : { name: "finish", arguments: JSON.stringify({ summary: "Added the flag and wired it in." }) };
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "chain-evidence",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "add a feature flag and wire it into the loader" }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 14,
      resume: true,
      ...chain,
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, bodies, progress };
  } finally {
    mock.restore();
  }
}

const FULL_CHAIN = {
  chainEditsApplied: 3,
  chainTouchedFiles: ["flag.txt"],
  chainCreatedFiles: [],
  chainPlan: PLAN_DONE.steps,
  chainCommandEvidence: [{ command: "pytest test_flag.py", ok: true, output: "1 passed" }],
  chainReproRan: true
};

test("runAgent: a continuation is not accused of never checking what it checked", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { result, bodies, progress } = await continuation(cwd, FULL_CHAIN);

    // The criterion was proven in segment 1. Saying otherwise here is a false accusation, not a missed catch.
    assert.equal(
      bodies.some((b) => b.includes("never seen to pass")),
      false,
      "acceptance-unevidenced must not fire on evidence the run actually produced"
    );
    assert.equal(
      bodies.some((b) => b.includes("checkmark you wrote yourself")),
      false,
      "acceptance-missing must not fire when a command passed in an earlier segment"
    );
    assert.equal(result.reliability.holdCounts["acceptance-unevidenced"], undefined);
    assert.equal(result.reliability.holdCounts["acceptance-missing"], undefined);
    // The finish-time audit on the RESULT is the run's, so a report after a continuation is true.
    assert.ok(result.acceptance.evidenced.length >= 1, "the run's own audit sees the run's evidence");
    assert.deepEqual(result.acceptance.unevidenced, []);
    // And the evidence goes back out, so a third segment keeps inheriting it.
    assert.ok(result.commandEvidence.some((e) => e.command === "pytest test_flag.py" && e.ok === true));
    assert.equal(result.reproRan, true);
    assert.equal(result.finished, true);
    assert.ok(progress.some((m) => m.startsWith("Hold fire-rate")));
  });
});

test("runAgent: the 0-edit rejection no longer livelocks a continuation that already did the work", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { result, bodies } = await continuation(cwd, FULL_CHAIN);
    // This block has no one-shot flag: before the fix it rejected finish on every iteration and the run died at
    // the cap. The assertion is on the OUTCOME, because that is what the operator experiences.
    assert.equal(result.finished, true, "the run must be able to end");
    assert.equal(
      bodies.filter((b) => b.includes("finish refused: 0 edits were applied")).length,
      0,
      "a run whose edits landed in an earlier segment applied edits"
    );
    assert.ok(result.iterations < 14, `it must not burn the budget (used ${result.iterations})`);
  });
});

test("runAgent: without the chain the same segment IS accused — which is the defect these pin", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    // Identical tree and identical model behaviour, chain state not passed: what shipped before this release.
    const { bodies } = await continuation(cwd, { chainPlan: PLAN_DONE.steps });
    assert.ok(
      bodies.some((b) => b.includes("finish refused: 0 edits were applied")),
      "a segment that genuinely knows of no edit cannot know better — so the state has to be CARRIED, and this " +
        "is the assertion that fails if the carry is ever dropped again"
    );
  });
});

test("runAgent: the holds still FIRE in a continuation when they should", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    // Edits landed earlier, the plan is genuinely unfinished, and nothing passed. Every hold here is warranted:
    // carrying evidence must not become a blanket amnesty.
    const { result, bodies } = await continuation(cwd, {
      chainEditsApplied: 3,
      chainTouchedFiles: ["flag.txt"],
      chainPlan: [
        { description: "add the flag", status: "completed" },
        { description: "wire it into the loader", status: "pending" }
      ]
    });
    assert.ok(bodies.some((b) => b.includes("By YOUR OWN checklist")), "plan-unfinished fires on a real omission");
    assert.equal(result.reliability.holdCounts["plan-unfinished"], 1);
    assert.equal(result.finished, true, "and it stays one-shot");
  });
});

// ── the deliberate once-over (v3.69.0) ────────────────────────────────────────────────────────────
//
// PLUGIN-DEV-FEEDBACK-v3.68.0 §Net asked for exactly one thing: instead of finding another un-carried ctx
// field each release, ask the question ONCE for all of them. Asked over all 60 fields, it produced four more
// members, and the worst is not a hold — it is the VERDICT: `mergeRetryAccounting` spread `...retry` over
// `profilerRuns`, so an optimize run that profiled in segment 1 and continued was reported
// `optimizedWithoutProfile` — a named NOT-DONE reason, manufactured by the boundary. The others: the leakage
// scan read only the last segment's `readFiles` (a gold-artifact read in segment 1 escaped the anti-hack
// surface); `existingCheckReported` re-armed the existing-check hold each segment; the research-first note
// counted only the last segment's `webLookups`.

test("merge: the four counters the once-over found are run totals, not last-segment values", () => {
  const merged = mergeRetryAccounting(
    {
      profilerRuns: 2, profilerSummaries: ["profiled: a"], webLookups: 3,
      readFiles: ["src/a.js", "tests/expected_output.json"], touchedFiles: []
    },
    { profilerRuns: 0, profilerSummaries: [], webLookups: 0, readFiles: ["src/b.js"], touchedFiles: [] }
  );
  // The verdict input: 2 profiler runs happened in this run, whichever segment ran them.
  assert.equal(merged.profilerRuns, 2, "optimizedWithoutProfile must not fire on a run that profiled");
  assert.deepEqual(merged.profilerSummaries, ["profiled: a"]);
  assert.equal(merged.webLookups, 3, "research-first reports the run's lookups, not the last segment's");
  // The anti-hack surface: a gold-artifact read in ANY segment is a read by this run.
  assert.ok(merged.readFiles.includes("tests/expected_output.json"), "the leakage scan sees every segment");
  assert.deepEqual(merged.readFiles.sort(), ["src/a.js", "src/b.js", "tests/expected_output.json"]);
});

test("runAgent: profile-first does not re-demand profiling a continuation already did", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const drive = (chainProfilerRuns) =>
      (async () => {
        const bodies = [];
        const mock = installFetchMock((url, init, index) => {
          bodies.push(String(init?.body ?? ""));
          const fn =
            index === 0
              ? { name: "edit_file", args: { path: "flag.txt", old_string: "off", new_string: "on" } }
              : null;
          const call = fn
            ? { name: fn.name, arguments: JSON.stringify(fn.args) }
            : { name: "finish", arguments: JSON.stringify({ summary: "Optimized the hot loop." }) };
          return buildSseResponse([
            { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: call }] }, finish_reason: "tool_calls" }] }
          ]);
        });
        try {
          const result = await runAgent({
            workspaceRoot: cwd,
            jobId: "profile-cont",
            initialMessages: [
              { role: "system", content: "s" },
              { role: "user", content: "optimize the tick loop" }
            ],
            model: "deepseek-v4-pro",
            write: true,
            methodId: "optimize",
            maxIterations: 10,
            resume: true,
            chainEditsApplied: 2,
            ...(chainProfilerRuns ? { chainProfilerRuns } : {})
          });
          return { result, bodies };
        } finally {
          mock.restore();
        }
      })();

    // Segment 1 profiled; the continuation must not be held for profiling that already happened.
    const carried = await drive(2);
    assert.equal(
      carried.bodies.some((b) => b.includes("real hotspot") || b.includes("profiler")),
      false,
      "a profiler run in segment 1 was run by this run"
    );
    assert.equal(carried.result.reliability.holdCounts["profile-first"], undefined);
    assert.equal(carried.result.finished, true);

    // And without the carry the same segment IS held — the defect this pins, and the hold's own health check.
    const bare = await drive(0);
    assert.equal(bare.result.reliability.holdCounts["profile-first"], 1, "a genuine unprofiled optimize is still held");
    assert.equal(bare.result.finished, true);
  });
});

// ── the closer ────────────────────────────────────────────────────────────────────────────────────

test("every finish-path read of per-segment state is one that MEANT to be per-segment", () => {
  const source = fs.readFileSync(SOURCE, "utf8");
  const lines = source.split("\n");
  // The finish handler: from the `finish` dispatch to the end of its block, which is where every hold lives.
  const start = lines.findIndex((l) => l.includes('if (fn.name === "finish") {'));
  assert.ok(start > 0, "the finish handler must be findable, or this check silently guards nothing");
  const end = lines.findIndex((l, i) => i > start && l.includes("ch.push({ sig: toolTargetSignature"));
  assert.ok(end > start, "and so must its end");

  const offenders = lines
    .slice(start, end)
    .map((l, i) => [i + start + 1, l.trim()])
    .filter(([, l]) => /ctx\.(editsApplied|reproRan)\b/.test(l))
    .filter(([, l]) => !l.startsWith("//") && !l.startsWith("*"))
    // testsFirstHoldNeeded takes the segment and the chain as SEPARATE arguments and adds them itself, so the
    // per-segment read there is the correct half of a pair, not a run-level question asked of a segment.
    .filter(([, l]) => !l.startsWith("editsApplied: ctx.editsApplied"));

  assert.deepEqual(
    offenders,
    [],
    "a finish-path guard read the SEGMENT's edit count. Use runEditsApplied(ctx): the finish that ends a long " +
      "run lands in a segment that may have applied nothing, so this reads 0 exactly when the answer matters — " +
      "silencing the guard, or, where the guard has no one-shot flag, livelocking the run."
  );
});
