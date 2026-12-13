// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  computeDiskChanges,
  mergeRetryAccounting,
  findLatestResumableTaskJob,
  isResumeBlockingJob,
  scopeSnapshotToWorkspace
} from "../scripts/reckon-companion.mjs";

// FEEDBACK (QA v3.22 — the ledger absorbed the tester's own notes file): git paths are repo-root
// relative; a --cwd run's snapshot must keep only files under its workspace prefix, re-expressed
// workspace-relative, so a parallel editor's file can never enter the footer or feed the scanners.
test("scopeSnapshotToWorkspace: subdir runs drop outside files and strip the prefix; root runs pass through", () => {
  const files = ["station14-lite/server/sim.mjs", "PLUGIN-DEV-FEEDBACK-v3.22.md", "station14-lite/server-py/test_fatigue.py"];
  assert.deepEqual(
    scopeSnapshotToWorkspace(files, "station14-lite/"),
    ["server/sim.mjs", "server-py/test_fatigue.py"],
    "the tester's root-level notes file never enters a station14-lite run"
  );
  assert.deepEqual(scopeSnapshotToWorkspace(files, ""), files, "a repo-root run keeps everything");
});

// FEEDBACK (QA v3.25 — a continuation ZEROED createdFiles, silencing the copy-under-test scanner and
// the test-imports line): the literal air-alarm shape — attempt 1 created the test file, the
// continuation created nothing, `...retry` clobbered the list. Set-valued/summed fields merge now.
test("mergeRetryAccounting: createdFiles/oracleTestUpdates union, blockedTestEdits/codegraph sum across attempts", () => {
  const first = {
    iterations: 23, maxIterations: 23, touchedFiles: ["client/air-alarm.test.mjs"],
    createdFiles: ["client/air-alarm.test.mjs"], oracleTestUpdates: ["server/sim.test.mjs"],
    blockedTestEdits: 2, codegraph: { available: true, calls: 3 }
  };
  const retry = {
    iterations: 1, maxIterations: 12, touchedFiles: [],
    createdFiles: [], oracleTestUpdates: [], blockedTestEdits: 1, codegraph: { available: true, calls: 0 }
  };
  const merged = mergeRetryAccounting(first, retry);
  assert.deepEqual(merged.createdFiles, ["client/air-alarm.test.mjs"], "the first attempt's created file SURVIVES the continuation");
  assert.deepEqual(merged.oracleTestUpdates, ["server/sim.test.mjs"], "declared oracle updates survive too (the breach check reads them)");
  assert.equal(merged.blockedTestEdits, 3);
  // v3.129.0: the merge carries what the attempts were OFFERED and whether the tools could run, because the
  // footer cannot tell "ignored the index" from "never had the tools" without them. Neither attempt here
  // reported either field, and absent knowledge merges to absent — not to "they were available".
  assert.deepEqual(merged.codegraph, {
    available: true,
    offered: { search: false, recall: false },
    usable: false,
    calls: 3
  });
});

test("mergeRetryAccounting: a tool offered in EITHER attempt counts as offered; usable if either could run it", () => {
  const first = { iterations: 5, touchedFiles: [], codegraph: { available: true, offered: { search: true, recall: false }, usable: false, calls: 0 } };
  const retry = { iterations: 3, touchedFiles: [], codegraph: { available: true, offered: { search: true, recall: true }, usable: true, calls: 2 } };
  const merged = mergeRetryAccounting(first, retry);
  assert.deepEqual(merged.codegraph, {
    available: true,
    offered: { search: true, recall: true },
    usable: true,
    calls: 2
  }, "the MCP came up for the continuation — the chain as a whole had code_recall and could run it");
});

test("mergeRetryAccounting: iteration segments accumulate per attempt (the 37 = 36/36 + 1/30 case)", () => {
  const first = { iterations: 36, maxIterations: 36, touchedFiles: [] };
  const retry = { iterations: 1, maxIterations: 30, touchedFiles: [] };
  const merged = mergeRetryAccounting(first, retry);
  assert.equal(merged.iterations, 37);
  // v3.175.0 (R6): a segment carries its planning steps and the retry's kind (`attempt` when none is given).
  assert.deepEqual(merged.iterationSegments, [{ iterations: 36, max: 36, planning: 0 }, { iterations: 1, max: 30, planning: 0, kind: "attempt" }]);
  // a third attempt chains onto the existing segments
  const again = mergeRetryAccounting(merged, { iterations: 4, maxIterations: 30, touchedFiles: [] }, { kind: "gate-loop" });
  assert.equal(again.iterations, 41);
  assert.equal(again.iterationSegments.length, 3);
  assert.equal(again.iterationSegments[2].kind, "gate-loop");
  // The planning steps of the run are summed like every other cost figure; the first segment keeps its own.
  const planned = mergeRetryAccounting({ iterations: 20, maxIterations: 36, planningSteps: 5, touchedFiles: [] }, { iterations: 3, maxIterations: 36, touchedFiles: [] }, { kind: "continuation" });
  assert.equal(planned.planningSteps, 5);
  assert.equal(planned.iterationSegments[0].planning, 5);
  assert.equal(planned.iterationSegments[1].kind, "continuation");
});

// FEEDBACK BA3: the working-tree reconciliation that catches broken edit accounting — a tool-call
// parse failure can zero the recorded edits while the feature lands on disk.
test("computeDiskChanges: returns files that became dirty during the run", () => {
  const before = new Set(["already-dirty.js"]);
  const after = new Set(["already-dirty.js", "game.js", "index.html"]);
  assert.deepEqual(computeDiskChanges(before, after), ["game.js", "index.html"]);
});

test("computeDiskChanges: a clean run (no new changes) returns nothing", () => {
  const tree = new Set(["a.js", "b.js"]);
  assert.deepEqual(computeDiskChanges(tree, tree), []);
  assert.deepEqual(computeDiskChanges(new Set(), new Set()), []);
});

test("computeDiskChanges: ignores files already dirty before the run", () => {
  const before = new Set(["game.js"]);
  const after = new Set(["game.js"]);
  assert.deepEqual(computeDiskChanges(before, after), []);
});

test("computeDiskChanges: ignores the plugin's own .reckon job/thread storage", () => {
  const before = new Set();
  const after = new Set([".reckon/threads/x.json", "src/game.js"]);
  assert.deepEqual(computeDiskChanges(before, after), ["src/game.js"]);
});

test("computeDiskChanges: non-Set inputs (git unavailable) are treated as no-op", () => {
  assert.deepEqual(computeDiskChanges(null, new Set(["x"])), []);
  assert.deepEqual(computeDiskChanges(new Set(["x"]), null), []);
});

// FEEDBACK BN3: aggregate edit/file/token accounting across the auto-retry boundary so the structured
// summary reflects the whole run, not just the retry segment.
test("mergeRetryAccounting: unions files and sums edits/tokens across the retry boundary", () => {
  const first = {
    touchedFiles: ["game.js", "index.html"],
    editsApplied: 7,
    survivingEdits: 7,
    survivingSites: 7,
    editAttempts: 7,
    firstEditIteration: 5,
    delivered: true,
    stopReason: "max_iterations",
    usage: { prompt_tokens: 200000, completion_tokens: 3000, total_tokens: 203000 }
  };
  const retry = {
    touchedFiles: ["game.js"],
    editsApplied: 1,
    survivingEdits: 1,
    survivingSites: 1,
    editAttempts: 1,
    firstEditIteration: 3,
    delivered: true,
    stopReason: "finished",
    finished: true,
    finalMessage: "done",
    existingCheck: { verdict: "different from combo", expected: true },
    usage: { prompt_tokens: 50000, completion_tokens: 1000, total_tokens: 51000 }
  };
  const m = mergeRetryAccounting(first, retry);
  assert.deepEqual(m.touchedFiles, ["game.js", "index.html"]);
  assert.equal(m.editedFiles, 2);
  assert.equal(m.survivingEdits, 8);
  assert.equal(m.editsApplied, 8);
  assert.equal(m.usage.total_tokens, 254000);
  // The retry's final outcome is kept.
  assert.equal(m.stopReason, "finished");
  assert.equal(m.finalMessage, "done");
  assert.deepEqual(m.existingCheck, { verdict: "different from combo", expected: true });
  // The earliest edit iteration comes from the first attempt.
  assert.equal(m.firstEditIteration, 5);
});

test("mergeRetryAccounting: delivered if either attempt landed edits; null-safe", () => {
  const first = { touchedFiles: ["a.js"], survivingEdits: 4, delivered: true };
  const retry = { touchedFiles: [], survivingEdits: 0, delivered: false, stopReason: "stuck_no_edits" };
  assert.equal(mergeRetryAccounting(first, retry).delivered, true, "first attempt's work counts as delivered");
  assert.equal(mergeRetryAccounting(null, retry), retry);
  assert.equal(mergeRetryAccounting(first, null), first);
});

test("mergeRetryAccounting: docAccuracyHeld is sticky across the resume chain (GG2)", () => {
  // the hold fired in attempt-1 (then budget-exhausted); the resume finished without re-firing it
  const first = { touchedFiles: [], survivingEdits: 0, delivered: true, docAccuracyHeld: true };
  const retry = { touchedFiles: [], survivingEdits: 1, delivered: true, finished: true, docAccuracyHeld: false };
  assert.equal(mergeRetryAccounting(first, retry).docAccuracyHeld, true, "verification in EITHER attempt counts");
  // never held in any attempt -> stays false
  const retry2 = { ...retry, docAccuracyHeld: false };
  assert.equal(mergeRetryAccounting({ ...first, docAccuracyHeld: false }, retry2).docAccuracyHeld, false);
});

// FEEDBACK CC2: a cancelled task must not be a --resume candidate (cancel bumps its recency, so it
// would otherwise win over the real last run); a failed task stays resumable.
test("findLatestResumableTaskJob: excludes cancelled, keeps completed/failed, skips a LIVE running job", () => {
  const jobs = [
    { jobClass: "task", threadId: "thr-zombie", status: "cancelled" },
    { jobClass: "task", threadId: "thr-real", status: "completed" }
  ];
  assert.equal(findLatestResumableTaskJob(jobs)?.threadId, "thr-real");
  assert.equal(findLatestResumableTaskJob([{ jobClass: "task", threadId: "t", status: "failed" }])?.threadId, "t");
  // B10 §3.4: a running job with a LIVE pid stays out of the resumable pool; a running record whose pid
  // is dead (or that lacks one entirely) is an orphan and IS resumable — its thread holds the work.
  const live = () => true;
  assert.equal(findLatestResumableTaskJob([{ jobClass: "task", threadId: "t", status: "running", pid: 1 }], live), null);
  assert.equal(findLatestResumableTaskJob([{ jobClass: "task", threadId: "t", status: "running" }])?.threadId, "t", "dead/absent pid -> orphan -> resumable");
  assert.equal(findLatestResumableTaskJob([]), null);
});

// FEEDBACK CC1: a running job whose pid is dead is a stale zombie and must not block --resume forever.
// FEEDBACK (QA BLOCK 10 §9.2 — "iterations: 1/100 · first edit @ iter 26"): the merged accounting kept
// only the RETRY's iteration count, so a 26-iteration first attempt followed by a 1-iteration retry
// printed a self-contradictory footer. Iterations are cumulative like every other cost figure.
test("mergeRetryAccounting: iterations sum across attempts (no self-contradicting footer)", () => {
  const first = { iterations: 26, editsApplied: 4, firstEditIteration: 26, touchedFiles: ["systems.mjs"] };
  const retry = { iterations: 1, editsApplied: 0, touchedFiles: [] };
  const merged = mergeRetryAccounting(first, retry);
  assert.equal(merged.iterations, 27, "26 + 1, never just the retry's 1");
  assert.equal(merged.firstEditIteration, 26);
  assert.ok(merged.iterations >= merged.firstEditIteration, "the footer can no longer contradict itself");
});

// FEEDBACK (QA BLOCK 10 §3.4 — a 24-hour "running" record with ZERO live processes blocked --resume):
// Windows recycles pids, so a dead orphan can read "alive" through an unrelated process holding its old
// pid. The heartbeat is the arbiter: a record silent past the stale window never blocks — and it becomes
// RESUMABLE, because its thread holds the partial work the user wants to continue.
test("isResumeBlockingJob: a stale heartbeat unblocks even when the pid probe says alive (recycled pid)", () => {
  const live = () => true;
  const now = Date.parse("2026-07-29T12:00:00Z");
  const dayOld = { jobClass: "task", status: "running", pid: 1234, updatedAt: "2026-07-28T12:00:00Z" };
  assert.equal(isResumeBlockingJob(dayOld, live, now), false, "24h silent -> orphan, not running");
  const fresh = { jobClass: "task", status: "running", pid: 1234, updatedAt: "2026-07-29T11:55:00Z" };
  assert.equal(isResumeBlockingJob(fresh, live, now), true, "5 minutes ago -> genuinely active");
  const staleQueued = { jobClass: "task", status: "queued", updatedAt: "2026-07-28T12:00:00Z" };
  assert.equal(isResumeBlockingJob(staleQueued, live, now), false, "a stale queued orphan does not block either");
});

test("findLatestResumableTaskJob: a stale running orphan IS resumable; a genuinely active job is not", () => {
  const live = () => true;
  const now = Date.parse("2026-07-29T12:00:00Z");
  const orphan = [{ jobClass: "task", status: "running", pid: 5, threadId: "t1", updatedAt: "2026-07-28T12:00:00Z" }];
  assert.equal(findLatestResumableTaskJob(orphan, live, now)?.threadId, "t1", "the orphan's thread holds the partial work");
  const active = [{ jobClass: "task", status: "running", pid: 5, threadId: "t2", updatedAt: "2026-07-29T11:59:00Z" }];
  assert.equal(findLatestResumableTaskJob(active, live, now), null, "a live run is neither blocked past nor resumed over");
  const cancelled = [{ jobClass: "task", status: "cancelled", threadId: "t3", updatedAt: "2026-07-28T12:00:00Z" }];
  assert.equal(findLatestResumableTaskJob(cancelled, live, now), null, "cancelled stays excluded (CC2)");
});

test("isResumeBlockingJob: blocks queued and running-with-live-pid; ignores dead-pid zombies", () => {
  const dead = () => false;
  const live = () => true;
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "running", pid: 99999 }, dead), false, "dead pid -> not blocking");
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "running", pid: 1234 }, live), true, "live pid -> blocking");
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "queued" }, dead), true, "queued -> blocking");
  assert.equal(isResumeBlockingJob({ jobClass: "task", status: "completed", pid: null }, live), false);
  assert.equal(isResumeBlockingJob({ jobClass: "review", status: "running", pid: 1 }, live), false, "non-task -> not blocking");
  assert.equal(isResumeBlockingJob(null, live), false);
});

// ── FEEDBACK (harness v3.41.0 Finding A, reproduced on 3.48.0 across six runs) ─────────────────────
//
// A `--write` run that correctly applied ZERO edits, while an external process rewrote a file it had read,
// was told under the word "Authoritative" that its own honest report was WRONG because of "a tool-call parse
// failure". Nothing failed to parse. The freshness layer had already named the external writer one line
// earlier in the same log. The tester asked for both polarities pinned, so both are here.
import {
  accountingContradictsDisk,
  diskChangedByAnotherWriter,
  unexplainedDiskChanges,
  renderTaskResult
} from "../scripts/lib/render.mjs";

const zeroEditRun = (overrides = {}) => ({ write: true, editsApplied: 0, diskChangedFiles: [], ...overrides });

test("a genuine tool-call parse failure STILL fires — the fix is a subtraction, not a silencing", () => {
  const meta = zeroEditRun({ diskChangedFiles: ["src/feature.py"] });
  assert.equal(accountingContradictsDisk(meta), true);
  assert.equal(diskChangedByAnotherWriter(meta), false);
  assert.deepEqual(unexplainedDiskChanges(meta), ["src/feature.py"]);
  const text = renderTaskResult({ rawOutput: "I made no changes." }, meta);
  // v3.53.0 (harness residual): the cause is still named FIRST, but no longer as the only possibility — the
  // engine cannot separate a lost tool call from a second writer on a file it never opened.
  assert.match(text, /Authoritative note[\s\S]*a tool-call parse failure/);
  assert.match(text, /or something outside the run wrote that file/);
  assert.match(text, /src\/feature\.py/);
});

test("the field case: an external writer is no longer misreported as a broken parser", () => {
  // The tester's exact setup: the run reads settings.py, sleeps 12s, applies nothing; something else
  // rewrites settings.py meanwhile, and the freshness layer catches it.
  const meta = zeroEditRun({ diskChangedFiles: ["settings.py"], externalWrites: ["settings.py"] });
  assert.equal(accountingContradictsDisk(meta), false, "no accusation when a second writer explains it all");
  assert.equal(diskChangedByAnotherWriter(meta), true);
  assert.deepEqual(unexplainedDiskChanges(meta), []);
  const text = renderTaskResult({ rawOutput: "I made no changes." }, meta);
  assert.ok(!text.includes("tool-call parse failure"), "the false misdiagnosis must be gone");
  assert.ok(!text.includes("is WRONG"), "and the run's correct report must not be called wrong");
  assert.match(text, /settings\.py changed on disk during this run, but NOT by this run/);
  assert.match(text, /formatter invoked by the gate command/, "the three real causes are named");
  assert.match(text, /"0 edits" report above is correct/);
});

test("a MIXED run still accuses — but only over the files no second writer explains", () => {
  const meta = zeroEditRun({
    diskChangedFiles: ["settings.py", "src/feature.py"],
    externalWrites: ["settings.py"]
  });
  assert.equal(accountingContradictsDisk(meta), true);
  assert.deepEqual(unexplainedDiskChanges(meta), ["src/feature.py"]);
  const text = renderTaskResult({ rawOutput: "done" }, meta);
  assert.match(text, /shows changes to src\/feature\.py, which this run did not record/, "the mismatch names only the unexplained file");
  assert.match(text, /1 further file\(s\) changed too, but something outside this run was seen to rewrite those/);
  assert.ok(!/shows changes to settings\.py/.test(text), "the externally-written file is not blamed on the run");
});

test("the subtraction is inert everywhere it should be", () => {
  // A read-only run, a run that recorded edits, and a run with no disk delta are all untouched.
  assert.equal(accountingContradictsDisk(zeroEditRun({ write: false, diskChangedFiles: ["a.py"] })), false);
  assert.equal(accountingContradictsDisk(zeroEditRun({ editsApplied: 3, diskChangedFiles: ["a.py"] })), false);
  assert.equal(accountingContradictsDisk(zeroEditRun()), false);
  assert.equal(diskChangedByAnotherWriter(zeroEditRun()), false);
  // No externalWrites recorded at all (an older payload, or a run whose freshness layer never fired) behaves
  // exactly as before the fix — the accusation is the default, not the exception.
  assert.equal(accountingContradictsDisk(zeroEditRun({ diskChangedFiles: ["a.py"], externalWrites: undefined })), true);
  assert.deepEqual(unexplainedDiskChanges({}), []);
});

test("mergeRetryAccounting: a second writer seen by either attempt survives the continuation boundary", () => {
  const merged = mergeRetryAccounting(
    { editsApplied: 0, externalWrites: ["settings.py"], iterations: 5, maxIterations: 30 },
    { editsApplied: 0, externalWrites: ["settings.py", "conf.ini"], iterations: 4, maxIterations: 30 }
  );
  assert.deepEqual(merged.externalWrites.sort(), ["conf.ini", "settings.py"], "union, de-duplicated");
  const plain = mergeRetryAccounting({ editsApplied: 0, iterations: 1 }, { editsApplied: 0, iterations: 1 });
  assert.deepEqual(plain.externalWrites, [], "an attempt that saw no second writer contributes nothing");
});

// The plumbing itself: detectStaleReads -> ctx.externalWrites -> the run's result. The render logic above is
// pure and easy to get right; the part that silently fails is the wiring, so it gets a real runAgent.
import fs from "node:fs";
import path from "node:path";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

test("runAgent: a file rewritten by SOMEONE ELSE mid-run comes back named in the result", async () => {
  let target = null;
  const mock = installFetchMock((url, init, index) => {
    if (index === 0) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: "r", type: "function", function: { name: "read_file", arguments: '{"path":"settings.py"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    if (index === 1) {
      // The run keeps working (the tester's case runs a 12-second command here) and, while it does, an external
      // process rewrites the file it read: their editor, a second job, or a formatter the gate invoked. The
      // freshness check runs at the ITERATION BOUNDARY, so the write has to land before the next one — which is
      // exactly the field timing, and what makes this a wiring test rather than a unit test.
      if (target) fs.writeFileSync(target, "RETRIES = 99\n", "utf8");
      return buildSseResponse([
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: "l", type: "function", function: { name: "list_files", arguments: "{}" } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    return buildSseResponse([{ choices: [{ delta: { content: "I made no changes." }, finish_reason: "stop" }] }]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      target = path.join(cwd, "settings.py");
      fs.writeFileSync(target, "RETRIES = 3\n", "utf8");

      const result = await runAgent({
        workspaceRoot: cwd,
        jobId: "task-external",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "look at settings.py" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 5
      });

      assert.equal(result.editsApplied, 0, "the run genuinely applied nothing — that report is CORRECT");
      assert.deepEqual(result.externalWrites, ["settings.py"], "and the second writer is named, not guessed at");
      // End to end: with this set in hand the banner states the true thing.
      const text = renderTaskResult(
        { rawOutput: "I made no changes." },
        { write: true, editsApplied: 0, diskChangedFiles: ["settings.py"], externalWrites: result.externalWrites }
      );
      assert.ok(!text.includes("tool-call parse failure"));
      assert.match(text, /NOT by this run/);
    });
  } finally {
    mock.restore();
  }
});

test("runAgent: a quiet run reports no external writers at all", async () => {
  const mock = installFetchMock(() =>
    buildSseResponse([{ choices: [{ delta: { content: "nothing to do" }, finish_reason: "stop" }] }])
  );
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      const result = await runAgent({
        workspaceRoot: cwd,
        jobId: "task-quiet",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "do nothing" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 2
      });
      assert.deepEqual(result.externalWrites, [], "no second writer, no claim about one");
    });
  } finally {
    mock.restore();
  }
});
