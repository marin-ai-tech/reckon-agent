// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from 'node:crypto';
import {createRequestHistory,memoryAfterHistory} from '../scripts/lib/request-context.mjs';
import {memoryDataMessage,normalizeMemoryHistory} from '../scripts/lib/project-memory-store.mjs';
import {wireMessages} from '../scripts/lib/agent.mjs';
import {assessFullReads} from '../scripts/lib/task-requirements.mjs';

import { runAgent, _internals, isFailedToolAttempt, resumeToolNote, isResumeToolNoteEcho } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

const { compactInFlightHistory, summarizeAndCompactHistory, compactResumeHistory, resolveMaxIterations, planAllComplete, autoRetryEnabled, resolveMaxResumeRetries, resolveRunTimeoutMs, resolveDeepReasonEnabled, buildReflectionPrompt, planDerivedBudget, shouldAutoRetry, isPartialAtCapRetry, stitchResumeRetryMessages, stuckWindow, PARTIAL_RETRY_CONTINUE_PROMPT, TOOL_OUTPUT_STUB, toolOutputStub, READ_OUTPUT_STUB } =
  _internals;

// FEEDBACK (Cursor-port Z2 — the cleanup deleted `_smoke_probe.py`, a file the GATE runs; the gate
// then failed twice on its own missing step): gate-named files are deliverables, never scratch.
test("cleanupScratchFiles: never deletes a file the gate chain references", () => {
  const { cleanupScratchFiles } = _internals;
  return withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, "vm_capture", "tests"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "vm_capture", "tests", "_smoke_probe.py"), "print('ok')", "utf8");
    fs.writeFileSync(path.join(cwd, "_debug_tmp.js"), "x", "utf8");
    const ctx = {
      workspaceRoot: cwd,
      createdFiles: new Set(["vm_capture/tests/_smoke_probe.py", "_debug_tmp.js"]),
      touchedFiles: new Set(["vm_capture/tests/_smoke_probe.py", "_debug_tmp.js"]),
      gateCommandText: "pytest -q vm_capture/tests && python vm_capture/tests/_smoke_probe.py"
    };
    const cleaned = cleanupScratchFiles(ctx);
    assert.deepEqual(cleaned, ["_debug_tmp.js"], "the ordinary scratch file still goes");
    assert.ok(fs.existsSync(path.join(cwd, "vm_capture", "tests", "_smoke_probe.py")), "the gate's smoke probe SURVIVES");
  });
});

test("autoRetryEnabled: on by default, off via RECKON_AUTO_RETRY (FEEDBACK AQ1)", () => {
  assert.equal(autoRetryEnabled({}), true);
  assert.equal(autoRetryEnabled({ RECKON_AUTO_RETRY: "1" }), true);
  assert.equal(autoRetryEnabled({ RECKON_AUTO_RETRY: "0" }), false);
  assert.equal(autoRetryEnabled({ RECKON_AUTO_RETRY: "false" }), false);
  assert.equal(autoRetryEnabled({ RECKON_AUTO_RETRY: "off" }), false);
});

test("shouldAutoRetry: only a non-resume write that failed with zero edits (FEEDBACK AQ1)", () => {
  const zeroEditFail = { delivered: false, editsApplied: 0 };
  assert.equal(shouldAutoRetry(zeroEditFail, { write: true }), true, "0-edit write failure -> retry");
  assert.equal(shouldAutoRetry(zeroEditFail, { write: true, resumeLast: true }), false, "resume excluded");
  assert.equal(shouldAutoRetry(zeroEditFail, { write: false }), false, "read-only excluded");
  assert.equal(shouldAutoRetry({ delivered: false, editsApplied: 3 }, { write: true }), false, "edits landed -> no retry");
  assert.equal(shouldAutoRetry({ delivered: false, survivingEdits: 1, editsApplied: 0 }, { write: true }), false, "surviving edits -> no retry");
  assert.equal(shouldAutoRetry(null, { write: true }), false, "no result -> no retry");
});

// FEEDBACK AT2: the retry must fire on an explicit no-edit stop reason even if the `delivered` flag's
// runtime value is unexpectedly NOT false (the early-stop bug). A clean "nothing to change" finish
// (delivered, stopReason=finished, no edits) must still NOT retry.
test("shouldAutoRetry: robust against delivered — fires on stuck/exhausted 0-edit stops (FEEDBACK AT2)", () => {
  assert.equal(shouldAutoRetry({ delivered: true, editsApplied: 0, stopReason: "stuck_no_edits" }, { write: true }), true, "stuck-abort 0-edit retries even if delivered=true");
  assert.equal(shouldAutoRetry({ delivered: true, editsApplied: 0, stopReason: "max_iterations" }, { write: true }), true, "budget-exhausted 0-edit retries");
  assert.equal(shouldAutoRetry({ delivered: true, editsApplied: 0, stopReason: "finished" }, { write: true }), false, "clean nothing-to-change finish is not retried");
  assert.equal(shouldAutoRetry({ delivered: true, editsApplied: 5, stopReason: "stuck_no_edits" }, { write: true }), false, "edits landed -> no retry regardless of stop reason");
});

// FEEDBACK AV2: a partial-at-cap run (some edits, but ran out of budget WITHOUT finishing — e.g. only
// scaffolding landed) must retry; a finished/completed run must not.
test("shouldAutoRetry: covers partial-at-cap (budget exhausted mid-task) (FEEDBACK AV2)", () => {
  assert.equal(shouldAutoRetry({ editsApplied: 2, stopReason: "max_iterations", finished: false }, { write: true }), true, "partial work, hit the cap, not finished -> retry");
  assert.equal(shouldAutoRetry({ editsApplied: 2, stopReason: "max_iterations", finished: true }, { write: true }), false, "called finish() -> complete, no retry");
  assert.equal(shouldAutoRetry({ editsApplied: 2, stopReason: "finished", finished: true }, { write: true }), false, "finished run -> no retry");
  assert.equal(shouldAutoRetry({ editsApplied: 2, stopReason: "max_iterations", finished: false }, { write: true, resumeLast: true }), false, "resume not auto-retried");
});

test("resolveMaxResumeRetries: default 3, env-overridable, clamped 1..10 (FEEDBACK CU4)", () => {
  assert.equal(resolveMaxResumeRetries({}), 3, "default 3");
  assert.equal(resolveMaxResumeRetries({ RECKON_MAX_RESUME_RETRIES: "1" }), 1, "1 restores single resume");
  assert.equal(resolveMaxResumeRetries({ RECKON_MAX_RESUME_RETRIES: "5" }), 5);
  assert.equal(resolveMaxResumeRetries({ RECKON_MAX_RESUME_RETRIES: "0" }), 1, "clamped up to 1 (auto-retry off uses RECKON_AUTO_RETRY)");
  assert.equal(resolveMaxResumeRetries({ RECKON_MAX_RESUME_RETRIES: "99" }), 10, "clamped down to 10");
  assert.equal(resolveMaxResumeRetries({ RECKON_MAX_RESUME_RETRIES: "abc" }), 3, "garbage -> default");
});

test("resolveRunTimeoutMs: default 60min, env-overridable, 0/garbage disables, floored at 1min (PLUGIN-IMPROVEMENTS P1 hang)", () => {
  assert.equal(resolveRunTimeoutMs({}), 3_600_000, "default 60 min");
  assert.equal(resolveRunTimeoutMs({ RECKON_RUN_TIMEOUT_MS: "" }), 3_600_000, "empty -> default");
  assert.equal(resolveRunTimeoutMs({ RECKON_RUN_TIMEOUT_MS: "0" }), 0, "explicit 0 disables the watchdog");
  assert.equal(resolveRunTimeoutMs({ RECKON_RUN_TIMEOUT_MS: "-5" }), 0, "negative disables");
  assert.equal(resolveRunTimeoutMs({ RECKON_RUN_TIMEOUT_MS: "junk" }), 3_600_000, "garbage -> default (keep the safety net on)");
  assert.equal(resolveRunTimeoutMs({ RECKON_RUN_TIMEOUT_MS: "1000" }), 60_000, "floored at 1 min so a tiny value can't abort instantly");
  assert.equal(resolveRunTimeoutMs({ RECKON_RUN_TIMEOUT_MS: "600000" }), 600_000, "10 min honored");
});

test("planDerivedBudget: sizes the budget from an EDITS proxy, not the coarse step count (FEEDBACK EJ5/EK3)", () => {
  // no plan -> 0 (keep the existing budget)
  assert.equal(planDerivedBudget(9, 0), 0);
  // EK: a COARSE dual-ECS plan (few steps) but ~10 distinct files across two backends — the file count and
  // the dual boost drive the budget above the default 36, where the old step-only formula failed.
  assert.equal(planDerivedBudget(7, 6, { files: 10, dualBackend: true }), 47, "7 + max(6,10)*4");
  // distinct files dominate the step count
  assert.equal(planDerivedBudget(7, 6, { files: 10 }), 37, "7 + max(6,10)*3");
  // anchors can be the breadth signal too
  assert.equal(planDerivedBudget(7, 4, { anchors: 12 }), 43, "7 + max(4,12)*3");
  // a small single-backend plan stays modest
  assert.equal(planDerivedBudget(6, 3), 15, "6 + 3*3");
  // capped at the hard maximum
  assert.equal(planDerivedBudget(9, 6, { files: 200, cap: 100 }), 100);
  assert.equal(planDerivedBudget(9, 6, { files: 30, dualBackend: true, cap: 40 }), 40, "respects a lower cap");
});

test("resolveDeepReasonEnabled: opt-in via RECKON_DEEP_REASON (cognitive-arch 3c)", () => {
  assert.equal(resolveDeepReasonEnabled({}), false);
  assert.equal(resolveDeepReasonEnabled({ RECKON_DEEP_REASON: "1" }), true);
  assert.equal(resolveDeepReasonEnabled({ RECKON_DEEP_REASON: "on" }), true);
  assert.equal(resolveDeepReasonEnabled({ RECKON_DEEP_REASON: "0" }), false);
});

test("buildReflectionPrompt: light stall / lightweight checkpoint / deep structural variants (cognitive-arch 3)", () => {
  const stall = buildReflectionPrompt();
  assert.match(stall, /Why are you stuck, and what will you change/);
  assert.match(stall, /both sims/);
  assert.doesNotMatch(stall, /OBSERVE/);
  const check = buildReflectionPrompt({ checkpoint: true });
  assert.match(check, /Quick self-check/);
  assert.ok(check.length < stall.length, "checkpoint is lighter than the full stall reflection");
  // 3d ladder level 2 — reconsider the approach, not just the invariants
  const revise = buildReflectionPrompt({ revise: true });
  assert.match(revise, /the APPROACH may be wrong/);
  assert.match(revise, /Re-derive the concrete targets/);
  const deep = buildReflectionPrompt({ deep: true });
  assert.match(deep, /OBSERVE:.*ANALYSE:.*SYNTHESISE:.*INTEGRATE:/s);
  assert.match(deep, /transitive chain/);
});

test("isPartialAtCapRetry: only an unfinished budget-exhausted run that DID apply edits (FEEDBACK CM4)", () => {
  assert.equal(isPartialAtCapRetry({ editsApplied: 2, stopReason: "max_iterations", finished: false }), true, "edits + cap + not finished -> resume");
  assert.equal(isPartialAtCapRetry({ survivingEdits: 1, editsApplied: 0, stopReason: "max_iterations", finished: false }), true, "survivingEdits counts");
  assert.equal(isPartialAtCapRetry({ editsApplied: 0, stopReason: "max_iterations", finished: false }), false, "0-edit finish -> fresh retry, not resume");
  assert.equal(isPartialAtCapRetry({ editsApplied: 2, stopReason: "max_iterations", finished: true }), false, "finished -> no retry at all");
  assert.equal(isPartialAtCapRetry({ editsApplied: 2, stopReason: "stuck_no_edits", finished: false }), false, "not a budget exhaustion");
  assert.equal(isPartialAtCapRetry(null), false, "no result -> false");
});

test("stuckWindow: a resume continuation gets a wider no-edit runway before the abort (FEEDBACK CS2)", () => {
  // Non-resume is unchanged — the G2 abort test relies on limit 16 -> nudge 4, abort 8.
  assert.deepEqual(stuckWindow(16), { nudgeAt: 4, abortAt: 8 });
  assert.deepEqual(stuckWindow(30), { nudgeAt: 6, abortAt: 10 }, "autonomous write: nudge 6, abort 10");
  // A resume of the same budget gets a much larger abort threshold so it can re-localize scattered sites.
  const resumed = stuckWindow(30, { resume: true });
  assert.equal(resumed.nudgeAt, 6, "nudge still fires on the normal schedule");
  assert.ok(resumed.abortAt > stuckWindow(30).abortAt, "resume abort is later than non-resume");
  assert.equal(resumed.abortAt, 6 + 12, "limit 30 resume: nudge 6 + max(8, ceil(0.4*30)=12) = 18");
  assert.equal(stuckWindow(10, { resume: true }).abortAt, stuckWindow(10).nudgeAt + 8, "small budget: floor of 8");
});

test("stuckWindow: reproduce/tdd/bugfix (verifyFirst) widen the no-edit window (live SWE-bench: a reproduce run was aborted 1 iter before its fix)", () => {
  // limit 50 normal: nudge 6, abort 10 — exactly where the live reproduce run died.
  assert.deepEqual(stuckWindow(50), { nudgeAt: 6, abortAt: 10 });
  // verifyFirst widens BOTH the nudge and the abort so the agent can write+run its repro before the source edit.
  const vf = stuckWindow(50, { verifyFirst: true });
  assert.equal(vf.nudgeAt, 6 + 5, "nudge 6 + max(3, ceil(0.1*50)=5) = 11");
  assert.equal(vf.abortAt, 11 + 10, "abort nudge(11) + max(6, ceil(0.2*50)=10) = 21");
  assert.ok(vf.abortAt > stuckWindow(50).abortAt, "verifyFirst abort is later than normal");
  // resume takes precedence over verifyFirst for the nudge schedule (resume nudges on the normal schedule).
  assert.equal(stuckWindow(50, { verifyFirst: true, resume: true }).nudgeAt, 6, "resume keeps the base nudge");
});

test("stitchResumeRetryMessages: storage slice still captures BOTH attempts (FEEDBACK CM4)", () => {
  // attempt-1 history begins with the original run base [sys, task] then its produced turns.
  const runBase = [{ role: "system", content: "sys" }, { role: "user", content: "TASK" }];
  const attempt = [...runBase, { role: "assistant", content: "a1-edit" }];
  // the retry resumed from a COMPACTED base (length 1 here: a digest) + the continuation prompt, then produced.
  const compactedBase = [{ role: "user", content: "[digest of attempt 1]" }];
  const retry = [...compactedBase, { role: "user", content: PARTIAL_RETRY_CONTINUE_PROMPT }, { role: "assistant", content: "a2-finish" }];
  const stitched = stitchResumeRetryMessages(attempt, retry, compactedBase.length);
  // The companion derives produced-this-run via slice(runBase.length); it must yield BOTH attempts' tails.
  assert.deepEqual(stitched.slice(runBase.length), [
    { role: "assistant", content: "a1-edit" },
    { role: "user", content: PARTIAL_RETRY_CONTINUE_PROMPT },
    { role: "assistant", content: "a2-finish" }
  ]);
  assert.deepEqual(stitchResumeRetryMessages(null, retry, 1), retry.slice(1), "missing attempt -> just the retry tail");
});

// Build a history whose non-prefix content exceeds the P6 trigger: [system, task, N×(assistant+tool)].
function bigHistory(pairs = 40, bodyBytes = 10000) {
  const big = "x".repeat(bodyBytes);
  const msgs = [
    { role: "system", content: "system prompt" },
    { role: "user", content: "TASK: do the thing" }
  ];
  for (let i = 0; i < pairs; i += 1) {
    msgs.push({ role: "assistant", content: `step ${i}`, tool_calls: [{ id: `r${i}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${i % 5}.js` }) } }] });
    msgs.push({ role: "tool", tool_call_id: `r${i}`, content: big });
  }
  return msgs;
}

test("summarizeAndCompactHistory: caps huge history, preserving prefix/task/recent/anchors (FEEDBACK P6)", () => {
  const messages = bigHistory();
  const before = messages.length;
  const stats = {};
  const res = summarizeAndCompactHistory(messages, {
    prefixBoundary: 1,
    stats,
    plan: [{ description: "edit X", file: "f1.js", old_string: "const X = 1;", status: "pending" }]
  });
  assert.equal(res.compacted, true);
  assert.equal(messages[0].role, "system", "system prefix preserved");
  assert.match(messages[1].content, /TASK/, "task message preserved");
  assert.match(messages[2].content, /compacted to save context/, "digest inserted after the task");
  assert.match(messages[2].content, /Files read earlier/, "digest lists files read");
  assert.match(messages[2].content, /const X = 1;/, "plan anchors (verbatim old_string) re-surfaced — M2");
  assert.ok(messages.length < before, "message count reduced");
  assert.notEqual(messages[3].role, "tool", "recent slice does not start on an orphan tool message");
  assert.equal(stats.historyCompactions, 1);
});

test("summarizeAndCompactHistory: with recover, saves dropped turns to .reckon/compaction and points the model at them (grok-build Segments port)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compact-recover-"));
  try {
    const messages = bigHistory();
    const res = summarizeAndCompactHistory(messages, { prefixBoundary: 1, recover: { workspaceRoot: dir, at: "t" } });
    assert.equal(res.compacted, true);
    const digest = messages.find((m) => typeof m.content === "string" && m.content.includes("compacted to save context")).content;
    assert.match(digest, /\.reckon\/compaction\/segment_000\.md/, "digest names the recovery segment");
    assert.match(digest, /read_file or grep/, "digest steers to recover, not fabricate");
    const seg = fs.readFileSync(path.join(dir, ".reckon", "compaction", "segment_000.md"), "utf8");
    assert.match(seg, /# HISTORICAL — DO NOT EDIT/);
    assert.match(seg, /result of `read_file`/, "verbatim tool output preserved for recovery");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("summarizeAndCompactHistory: without recover, writes NO files (default pure behaviour unchanged)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compact-norecover-"));
  try {
    summarizeAndCompactHistory(bigHistory(), { prefixBoundary: 1 });
    assert.ok(!fs.existsSync(path.join(dir, ".reckon", "compaction")), "no store written when recover is absent");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("summarizeAndCompactHistory: does nothing below the trigger", async () => {
  const messages = [
    { role: "system", content: "s" },
    { role: "user", content: "task" },
    { role: "assistant", content: "small" },
    { role: "tool", tool_call_id: "a", content: "out" }
  ];
  const res = summarizeAndCompactHistory(messages, { prefixBoundary: 1 });
  assert.equal(res.compacted, false);
  assert.equal(messages.length, 4, "unchanged below trigger");

  // A provider can report misses even though the client sent the exact same history.
  const requestHistory = hits => withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "note.txt"), "evidence for the report", "utf8");
    const requests = [], telemetry = [];
    const mock = installFetchMock(async (_url, init) => {
      const { messages, tools, model, thinking, reasoning_effort } = JSON.parse(init.body);
      if (!tools) return buildSseResponse([{ choices: [{ delta: { content: "Описание." }, finish_reason: "stop" }] }]);
      requests.push({ messages, tools, model, thinking, reasoning_effort });
      const turn = requests.length;
      return buildSseResponse([
        turn <= 2
          ? { choices: [{ delta: { tool_calls: [{ index: 0, id: `live${turn}`, type: "function",
            function: { name: "read_file", arguments: '{"path":"note.txt"}' } }] }, finish_reason: "tool_calls" }] }
          : { choices: [{ delta: { content: "Описание." }, finish_reason: "stop" }] },
        { usage: { prompt_tokens: 24000, prompt_cache_hit_tokens: hits, prompt_cache_miss_tokens: 24000 - hits,
          completion_tokens: 20, total_tokens: 24020 } }
      ]);
    });
    try {
      await runAgent({
        workspaceRoot: cwd,
        initialMessages: bigHistory(9, 3000),
        model: "deepseek-v4-pro",
        write: false,
        maxIterations: 3,
        env: { RECKON_API_KEY: "sk-test", RECKON_BASE_URL: "https://api.example.com", RECKON_DEBUG_CACHE: "1", RECKON_MEMORY: "0" },
        onProgress: ({ event }) => { if (event?.code === "cache-telemetry") telemetry.push(event.text); }
      });
      assert.equal(requests.length, 3, "two tool turns and the following request");
      assert.equal(requests[2].messages.find(m => m.tool_call_id === "r0")?.content, "x".repeat(3000),
        "cache misses must not remove old tool evidence");
      return { requests, telemetry };
    } finally {
      mock.restore();
    }
  });
  const warm = await requestHistory(21600);
  const cold = await requestHistory(0);
  assert.equal(JSON.stringify(cold.requests), JSON.stringify(warm.requests),
    "cache reporting must not change the next request");
  assert.ok(cold.telemetry.includes("cache: turn 1 — 0% (0/24000 prompt tokens)"));
  assert.ok(warm.telemetry.includes("cache: turn 1 — 90% (21600/24000 prompt tokens)"));
  assert.ok(!warm.telemetry.some(line => line.startsWith("CIP signal:")));
  assert.deepEqual(cold.telemetry.filter(line => line.startsWith("CIP signal:")),
    Array(3).fill("CIP signal: low prefix-cache hit this turn (0% of 24000 input tokens)."),
    "low-cache diagnostic remains observable");
});

test("summarizeAndCompactHistory: never orphans a tool result at the recent boundary (FEEDBACK P6)", () => {
  const messages = bigHistory(41, 9000);
  summarizeAndCompactHistory(messages, { prefixBoundary: 1 });
  const digestIdx = messages.findIndex((m) => typeof m.content === "string" && m.content.includes("compacted to save context"));
  assert.ok(digestIdx >= 0, "digest present");
  assert.notEqual(messages[digestIdx + 1].role, "tool", "no orphan tool result follows the digest");
});

test("runAgent: never sends tool_choice=required while thinking is on (FEEDBACK N2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    // Always read, never edit -> nudge fires; with thinking ON, force must stay off.
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "no luck" }, finish_reason: "stop" }] }]);
      }
      return buildSseResponse([
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: "r", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "a.txt"), "hi", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "edit it" }
          ],
          model: "deepseek-v4-pro",
          thinking: { type: "enabled", reasoning_effort: "high" },
          write: true,
          maxIterations: 10
        });
        // The HTTP-400 regression: required + thinking. Assert we never sent required.
        const forced = mock.calls.filter((c) => {
          try { return JSON.parse(c.init.body).tool_choice === "required"; } catch { return false; }
        });
        assert.equal(forced.length, 0, "tool_choice=required must not be sent with thinking on");
        assert.equal(result.stopReason, "stuck_no_edits");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

// FEEDBACK AF1/§5.1: once nudged with still zero edits, the agent must COMPEL a specific
// edit_file call (not the weak tool_choice="required", which let it keep reading) — and it must
// do so even on a thinking-ON run by disabling thinking for just that forcing turn (DeepSeek
// rejects tool_choice while thinking is on). This is the fix for the 0-edit-finish recurrence.
async function runStuckAndCollectForcedCalls(thinking) {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const mock = installFetchMock(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.tools) {
      return buildSseResponse([{ choices: [{ delta: { content: "no luck" }, finish_reason: "stop" }] }]);
    }
    // The model NEVER edits — it keeps reading, so the run stays stuck and forcing kicks in.
    return buildSseResponse([
      {
        choices: [
          {
            delta: { tool_calls: [{ index: 0, id: "r", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] },
            finish_reason: "tool_calls"
          }
        ]
      }
    ]);
  });
  try {
    return await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "a.txt"), "hi", "utf8");
      await runAgent({
        workspaceRoot: cwd,
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "edit it" }
        ],
        model: "deepseek-v4-flash",
        thinking,
        write: true,
        maxIterations: 12
      });
      // Forced turns target edit_file specifically and disable thinking for that turn.
      return mock.calls
        .map((c) => { try { return JSON.parse(c.init.body); } catch { return null; } })
        .filter((b) => b && b.tool_choice && typeof b.tool_choice === "object" && b.tool_choice.function?.name === "edit_file");
    });
  } finally {
    mock.restore();
    restoreBase();
    restoreKey();
  }
}

test("runAgent: forces a specific edit_file call once stuck, thinking off (FEEDBACK AF1/§5.1)", async () => {
  const forced = await runStuckAndCollectForcedCalls({ type: "disabled" });
  assert.ok(forced.length > 0, "edit_file is forced after the no-edit nudge");
  assert.ok(forced.every((b) => b.thinking?.type === "disabled"), "forcing turn keeps thinking disabled");
});

test("runAgent: forces edit_file even on a thinking-ON run by disabling thinking for that turn (FEEDBACK AF1/§5.1)", async () => {
  const forced = await runStuckAndCollectForcedCalls({ type: "enabled", reasoning_effort: "high" });
  assert.ok(forced.length > 0, "edit_file is forced even though the run defaults to thinking on");
  assert.ok(forced.every((b) => b.thinking?.type === "disabled"), "thinking is disabled on the forcing turn to sidestep the DeepSeek 400");
});

test("runAgent: forcing alternates read_file -> edit_file so the edit uses fresh text (FEEDBACK AG3 #1)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  let ignoredChoice = false;
  let applied = false;
  const mock = installFetchMock(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.tools) {
      return buildSseResponse([{ choices: [{ delta: { content: "gave up" }, finish_reason: "stop" }] }]);
    }
    const selected = body.tool_choice?.function?.name;
    const tool = (name, args) => buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "e", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }
    ]);
    if (selected === "read_file" && !body.messages.at(-1)?.content?.startsWith("Call read_file now")) {
      return tool("edit_file", {path:"a.txt",old_string:"hi there",new_string:"wrong recovery phase"});
    }
    if (selected === "edit_file" && !ignoredChoice) {
      ignoredChoice = true;
      return tool("write_file", {path:"wrong.txt",content:"Unexpected provider action"});
    }
    if (selected === "edit_file") {
      applied = true;
      return tool("edit_file", {path:"a.txt",old_string:"hi there",new_string:"bye there"});
    }
    if (applied) return tool("finish", {summary:"Updated a.txt."});
    return tool("read_file", {path:"a.txt",start_line:1,end_line:1});
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "a.txt"), "hi there\n", "utf8");
      const result = await runAgent({
        workspaceRoot: cwd,
        initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "edit it" }],
        model: "deepseek-v4-flash",
        thinking: { type: "disabled" },
        write: true,
        maxIterations: 14
      });
      const forced = mock.calls.map(call => JSON.parse(call.init.body)).filter(body => body.tool_choice?.function?.name);
      const forcedNames = forced.map(body => body.tool_choice.function.name);
      assert.ok(forcedNames.includes("read_file"), "a fresh read is forced before editing");
      assert.ok(forcedNames.includes("edit_file"), "an edit is forced after the read");
      assert.equal(forcedNames[0], "read_file", "the FIRST forced action refreshes the text, not a guess");
      assert.ok(!fs.existsSync(path.join(cwd, "wrong.txt")), "a mismatched provider tool is not dispatched");
      assert.ok(forced.every(body => body.tools.length === 1 && body.tools[0].function.name === body.tool_choice.function.name));
      assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8"), "bye there\n");
      // The verbatim-copy instruction is pushed before a forced edit.
      assert.ok(result.messages.some((m) => m.role === "user" && /Copy old_string VERBATIM/.test(m.content)), "verbatim-copy instruction is given before the forced edit");
    });
  } finally {
    mock.restore();
    restoreBase();
    restoreKey();
  }
});

test("runAgent: tried-and-missed edits (0 applied) are reported as a failure, not success (FEEDBACK AG3 #2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  // No plan; the model keeps calling edit_file with an old_string that never matches the file.
  const mock = installFetchMock(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!body.tools) {
      return buildSseResponse([{ choices: [{ delta: { content: "could not match" }, finish_reason: "stop" }] }]);
    }
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "a.txt", old_string: "does-not-exist", new_string: "x" }) } }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "a.txt"), "real content\n", "utf8");
      const result = await runAgent({
        workspaceRoot: cwd,
        initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "change it" }],
        model: "deepseek-v4-flash",
        thinking: { type: "disabled" },
        write: true,
        maxIterations: 10
      });
      assert.equal(result.editsApplied, 0, "nothing actually applied (every old_string missed)");
      assert.ok(result.editAttempts > 0, "but edits WERE attempted");
      assert.equal(result.delivered, false, "an all-mismatch run is a failure, not exit-0 success");
    });
  } finally {
    mock.restore();
    restoreBase();
    restoreKey();
  }
});

test("runAgent: a stuck write run reports delivered=false; a clean no-op finish stays delivered=true (FEEDBACK AF1/§5.1)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    // Case 1: model keeps reading, never edits -> stuck-abort with 0 edits -> NOT delivered.
    const stuckMock = installFetchMock(async (_url, init) => {
      if (!JSON.parse(init.body).tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "gave up" }, finish_reason: "stop" }] }]);
      }
      return buildSseResponse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "r", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } }] }, finish_reason: "tool_calls" }] }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "a.txt"), "hi", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "edit it" }],
          model: "deepseek-v4-flash",
          thinking: { type: "disabled" },
          write: true,
          maxIterations: 12
        });
        assert.equal(result.editsApplied, 0);
        assert.equal(result.delivered, false, "a stuck write run that applied 0 edits did not deliver");
      });
    } finally {
      stuckMock.restore();
    }

    // Case 2: model finishes immediately with no plan and no edits -> legitimate "nothing to change".
    const noopMock = installFetchMock(async () =>
      buildSseResponse([{ choices: [{ delta: { content: "Nothing needed changing." }, finish_reason: "stop" }] }])
    );
    try {
      await withTempWorkspace(async (cwd) => {
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "check it" }],
          model: "deepseek-v4-flash",
          thinking: { type: "disabled" },
          write: true,
          maxIterations: 6
        });
        assert.equal(result.editsApplied, 0);
        assert.equal(result.delivered, true, "a 0-edit finish with no plan is a legit success, not a failure");
      });
    } finally {
      noopMock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: an API error stops honestly instead of throwing (FEEDBACK N2 #2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    // Every call returns HTTP 400 (non-retryable) -> streamChatCompletion throws.
    const mock = installFetchMock(async () => new Response("Thinking mode does not support this tool_choice", { status: 400 }));
    try {
      await withTempWorkspace(async (cwd) => {
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "go" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 6
        });
        assert.equal(result.stopReason, "error", "API error surfaces as stopReason error");
        assert.match(result.finalMessage, /API error/i, "honest summary mentions the error");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("resolveMaxIterations: explicit value wins — honoured past 100 up to the absolute ceiling (A3 §2)", () => {
  assert.equal(resolveMaxIterations(5), 5);
  // A3 §2: RECKON_MAX_ITERATIONS=120 used to be silently clamped to 100 — an ignored instruction, not a
  // safety property. An explicit choice is honoured up to the absolute ceiling; only defaults keep 100.
  assert.equal(resolveMaxIterations(120), 120);
  assert.equal(resolveMaxIterations(400), 400);
  assert.equal(resolveMaxIterations(999), 400, "the absolute ceiling still exists");
  const restore = setEnv("RECKON_MAX_ITERATIONS", "150");
  try {
    assert.equal(resolveMaxIterations(undefined), 150, "an explicit env budget is honoured too");
  } finally {
    restore();
  }
  assert.equal(resolveMaxIterations(undefined, {}, 1000), 100, "a DEFAULT (nobody chose it) keeps the ordinary cap");
});

test("resolveMaxIterations: falls back to env, then default", () => {
  const restore = setEnv("RECKON_MAX_ITERATIONS", "9");
  try {
    assert.equal(resolveMaxIterations(undefined), 9);
    assert.equal(resolveMaxIterations(0), 9);
  } finally {
    restore();
  }
  const off = setEnv("RECKON_MAX_ITERATIONS", undefined);
  try {
    assert.equal(resolveMaxIterations(undefined), 16);
  } finally {
    off();
  }
});

test("resolveMaxIterations: custom fallback applies only when no explicit/env value (FEEDBACK AI3)", () => {
  // The read-only default fallback is used when nothing else is set.
  assert.equal(resolveMaxIterations(undefined, {}, 30), 30);
  // Explicit value still wins over the fallback.
  assert.equal(resolveMaxIterations(8, {}, 30), 8);
  // RECKON_MAX_ITERATIONS still wins over the fallback.
  assert.equal(resolveMaxIterations(undefined, { RECKON_MAX_ITERATIONS: "12" }, 30), 12);
  // The fallback is clamped to the hard cap.
  assert.equal(resolveMaxIterations(undefined, {}, 999), 100);
});

test("runAgent: honors RECKON_MAX_ITERATIONS when no explicit cap is passed (FEEDBACK B3)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const restoreMax = setEnv("RECKON_MAX_ITERATIONS", "3");
  try {
    // Model finishes immediately (no tool calls) — we only care about the resolved cap.
    const mock = installFetchMock(async () =>
      buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }])
    );
    try {
      await withTempWorkspace(async (cwd) => {
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "go" }
          ],
          model: "deepseek-v4-flash"
          // no maxIterations -> must fall back to the env value, not the hardcoded 16
        });
        assert.equal(result.maxIterations, 3);
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreMax();
    restoreBase();
    restoreKey();
  }
});

test("compactInFlightHistory: stubs old run_command output, never read_file (FEEDBACK M2)", () => {
  const messages = [
    { role: "system", content: "sys" },
    // old run_command output -> stubbable
    { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "a", content: "CMDOUT".repeat(200) },
    // old read_file output -> MUST be preserved (agent needs it for old_string)
    { role: "assistant", content: "", tool_calls: [{ id: "b", type: "function", function: { name: "read_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "b", content: "const gravity = 2; // line the agent will edit".repeat(20) },
    // recent calls kept verbatim regardless
    { role: "assistant", content: "", tool_calls: [{ id: "c", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c", content: "RECENT".repeat(200) }
  ];
  compactInFlightHistory(messages, 1, { minTotalBytes: 0 });
  assert.equal(messages[2].content, toolOutputStub("run_command"), "old run_command output stubbed, and the stub names WHICH tool it was");
  assert.match(messages[4].content, /const gravity = 2;/, "read_file output preserved for old_string");
  assert.match(messages[6].content, /^RECENT/, "most recent kept verbatim");
});

// Build N reads of DIFFERENT regions of `path` (distinct line ranges, each a big body) followed by
// `tail` filler tool results. Distinct ranges => distinct dedup keys, so these exercise the
// per-file recent-N logic (S3.1/S3.2), not the P5 identical-read dedup.
function readsOf(path, n, tail = 0) {
  const big = `// region of ${path} `.repeat(40);
  const msgs = [{ role: "system", content: "sys" }];
  for (let i = 1; i <= n; i += 1) {
    const args = JSON.stringify({ path, start_line: i * 100, end_line: i * 100 + 40 });
    msgs.push({ role: "assistant", content: "", tool_calls: [{ id: `r${i}`, type: "function", function: { name: "read_file", arguments: args } }] });
    msgs.push({ role: "tool", tool_call_id: `r${i}`, content: `${big} #${i}` });
  }
  for (let j = 1; j <= tail; j += 1) {
    msgs.push({ role: "assistant", content: "", tool_calls: [{ id: `x${j}`, type: "function", function: { name: "run_command", arguments: "{}" } }] });
    msgs.push({ role: "tool", tool_call_id: `x${j}`, content: "out" });
  }
  return msgs;
}

test("compactInFlightHistory: keeps the most recent N reads of an edited file, stubs only older ones (FEEDBACK S3.2)", () => {
  // 6 reads of game.js; with READS_KEEP_PER_FILE=5 only the oldest (read #1) is stubbed.
  const messages = readsOf("game.js", 6);
  compactInFlightHistory(messages, 0, { editedPaths: new Set(["game.js"]), minTotalBytes: 0 });
  const readToolMsgs = messages.filter((m) => m.role === "tool");
  assert.equal(readToolMsgs[0].content, READ_OUTPUT_STUB, "oldest read (beyond the last 5) is stubbed");
  assert.match(readToolMsgs[1].content, /#2/, "read #2 kept (within the last 5)");
  assert.match(readToolMsgs[5].content, /#6/, "newest read kept");
  // The stub must not invite a re-read (FEEDBACK S3.4).
  assert.doesNotMatch(readToolMsgs[0].content, /re-read if you need/i);
});

test("compactInFlightHistory: keeps ALL reads of a file with pending planned edits (FEEDBACK S3.1)", () => {
  // Same 6 reads, but game.js still has an open plan target -> nothing is stubbed.
  const messages = readsOf("game.js", 6);
  const stats = { readsCompacted: 0 };
  compactInFlightHistory(messages, 0, { editedPaths: new Set(["game.js"]), pendingPaths: new Set(["game.js"]), stats, minTotalBytes: 0 });
  const readToolMsgs = messages.filter((m) => m.role === "tool");
  assert.ok(readToolMsgs.every((m, i) => m.content.includes(`#${i + 1}`)), "every region read of the pending file survives");
  assert.equal(stats.readsCompacted, 0, "no reads compacted while edits are pending");
});

test("compactInFlightHistory: M2 — a planned/edited edit-target's reads survive (FEEDBACK M2/S3.1)", () => {
  // The file the agent will edit keeps its verbatim reads even with no per-file recency budget.
  const messages = readsOf("game.js", 2);
  compactInFlightHistory(messages, 0, { editedPaths: new Set(["game.js"]), pendingPaths: new Set(["game.js"]), minTotalBytes: 0 });
  const reads = messages.filter((m) => m.role === "tool");
  assert.match(reads[0].content, /#1/, "edit-target reads preserved for old_string (M2)");
  assert.match(reads[1].content, /#2/, "edit-target reads preserved for old_string (M2)");
});

// FEEDBACK AM2/P2: a file browsed during localization but neither edited nor a planned target is a
// token sink on no-anchor runs — its old reads are reclaimed once past the recent window.
test("compactInFlightHistory: reclaims an old non-target read — P2 (FEEDBACK AM2)", () => {
  const messages = readsOf("game.js", 3); // 3 distinct-range reads; NO editedPaths / pendingPaths
  const stats = { readsCompacted: 0 };
  compactInFlightHistory(messages, 1, { stats, minTotalBytes: 0 });
  const reads = messages.filter((m) => m.role === "tool");
  assert.match(reads[0].content, /non-target file omitted/, "old non-target read reclaimed (P2)");
  assert.match(reads[2].content, /#3/, "the most recent read is preserved (recent window)");
  assert.ok(stats.readsCompacted >= 1, "reclaimed reads are counted");
});

// FEEDBACK AM2/P5: two reads of the SAME (path,range) are identical — the earlier is superseded and
// reclaimed even for an edit target, because the later identical copy still carries the anchor.
test("compactInFlightHistory: dedups an earlier identical (path,range) read — P5 (FEEDBACK AM2)", () => {
  const big = "const gravity = 2;".repeat(60);
  const readPair = (id) => [
    { role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "read_file", arguments: '{"path":"game.js","start_line":10,"end_line":40}' } }] },
    { role: "tool", tool_call_id: id, content: big }
  ];
  const messages = [
    { role: "system", content: "sys" },
    ...readPair("r1"),
    ...readPair("r2"),
    { role: "assistant", content: "", tool_calls: [{ id: "x", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "x", content: "RECENT".repeat(200) }
  ];
  // Even marked pending/edited (which would normally KEEP every read), the identical earlier copy goes.
  compactInFlightHistory(messages, 1, { editedPaths: new Set(["game.js"]), pendingPaths: new Set(["game.js"]), minTotalBytes: 0 });
  const reads = messages.filter((m) => m.tool_call_id === "r1" || m.tool_call_id === "r2");
  assert.equal(reads[0].content, READ_OUTPUT_STUB, "earlier identical read deduped");
  assert.match(reads[1].content, /const gravity/, "the later identical copy is preserved (M2)");
});

// FEEDBACK AM2/P2: old search_text results are ephemeral locators — reclaimed once past the window.
test("compactInFlightHistory: reclaims old search_text output — P2 (FEEDBACK AM2)", () => {
  const big = "match line ".repeat(100);
  const messages = [
    { role: "system", content: "sys" },
    { role: "assistant", content: "", tool_calls: [{ id: "s1", type: "function", function: { name: "search_text", arguments: '{"query":"foo"}' } }] },
    { role: "tool", tool_call_id: "s1", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "s2", type: "function", function: { name: "search_text", arguments: '{"query":"bar"}' } }] },
    { role: "tool", tool_call_id: "s2", content: big }
  ];
  compactInFlightHistory(messages, 1, { minTotalBytes: 0 });
  assert.equal(messages[2].content, toolOutputStub("search_text"), "old search_text result reclaimed");
  assert.match(messages[4].content, /match line/, "recent search_text kept");
});

test("planAllComplete: true only when every step is completed (FEEDBACK P3 #1)", () => {
  assert.equal(planAllComplete(undefined), false);
  assert.equal(planAllComplete([]), false);
  assert.equal(planAllComplete([{ description: "a", status: "completed" }, { description: "b", status: "in_progress" }]), false);
  assert.equal(planAllComplete([{ description: "a", status: "completed" }, { description: "b", status: "completed" }]), true);
});

test("runAgent: nudges to verify+finish once the plan is done and edits are applied (FEEDBACK P3 #1)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // One turn that both applies the edit AND marks the plan complete.
        return buildSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } },
                    { index: 1, id: "p", type: "function", function: { name: "update_plan", arguments: JSON.stringify({ steps: [{ description: "fix add", status: "completed" }] }) } }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      // Next turn: the agent obeys the nudge and finishes.
      return buildSseResponse([
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"fixed add"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "fix add" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 12
        });
        assert.equal(result.finished, true);
        assert.ok(result.editsApplied >= 1, "edit applied");
        const nudges = result.messages.filter((m) => m.role === "user" && /plan is complete/i.test(m.content));
        assert.equal(nudges.length, 1, "verify+finish nudge injected exactly once");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("compactInFlightHistory: reports compacted reads via options.stats (FEEDBACK Q1 #2)", () => {
  // 7 reads of an edited file with no pending edits -> the 2 oldest (beyond the last 5) are stubbed.
  const messages = readsOf("game.js", 7);
  const stats = { readsCompacted: 0 };
  compactInFlightHistory(messages, 0, { editedPaths: new Set(["game.js"]), stats, minTotalBytes: 0 });
  assert.equal(stats.readsCompacted, 2, "the two stale reads beyond the last 5 are counted");
});

test("runAgent: nudges to the next plan step after the first edit lands (FEEDBACK Q2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // First edit lands; the plan has a second, still-pending step.
        return buildSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } },
                    { index: 1, id: "p", type: "function", function: { name: "update_plan", arguments: JSON.stringify({ steps: [{ description: "fix add", status: "completed" }, { description: "fix sub", status: "pending" }] }) } }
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
              delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "fix" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 12
        });
        const nudges = result.messages.filter((m) => m.role === "user" && /next planned target/i.test(m.content));
        assert.equal(nudges.length, 1, "inter-edit nudge injected exactly once");
        // The plan was never completed, so the verify+finish nudge must NOT fire here.
        const finishNudges = result.messages.filter((m) => m.role === "user" && /plan is complete/i.test(m.content));
        assert.equal(finishNudges.length, 0, "verify+finish nudge does not fire while the plan is incomplete");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: surviving-edits metric excludes a created-and-deleted scratch file (FEEDBACK Q3 #3)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // A real edit to game.js AND a scratch probe file.
        return buildSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "game.js", old_string: "a - b", new_string: "a + b" }) } },
                    { index: 1, id: "w", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "probe.js", content: "console.log(1)" }) } }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      if (call === 2) {
        // Delete the scratch probe.
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "d", type: "function", function: { name: "delete_file", arguments: JSON.stringify({ path: "probe.js" }) } }] },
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
              delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "game.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "fix" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 12
        });
        assert.equal(result.editsApplied, 2, "raw edit count still counts both ops (loop logic)");
        assert.equal(result.survivingEdits, 1, "the deleted scratch edit is excluded from the metric");
        assert.equal(result.editedFiles, 1, "only game.js survives");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: a multi-site replace_all counts 1 edit but N replaced sites (FEEDBACK Q8)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        return buildSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "init.js", old_string: "x = 0;", new_string: "x = 1;", replace_all: true }) } }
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
              delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "init.js"), "x = 0;\n// later\nx = 0;\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "bump" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 8
        });
        assert.equal(result.survivingEdits, 1, "one edit_file operation");
        assert.equal(result.survivingSites, 2, "but two sites were replaced");
        assert.equal(result.editedFiles, 1);
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("taskHasExplicitAnchors: detects old_string / pasted code, else by-meaning (FEEDBACK Q7 #1)", () => {
  const { taskHasExplicitAnchors } = _internals;
  assert.equal(taskHasExplicitAnchors([{ role: "user", content: "make add() return the sum" }]), false);
  assert.equal(taskHasExplicitAnchors([{ role: "user", content: "replace old_string X with new_string Y" }]), true);
  const fenced = "do this:\n```\nline1\nline2\nline3\nline4\n```";
  assert.equal(taskHasExplicitAnchors([{ role: "user", content: fenced }]), true);
});

test("runAgent: plan mode defers edits, runs a critique, then applies (FEEDBACK Q7 #1)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // Planning turn: try to edit (must be deferred) AND record the plan.
        return buildSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "e0", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } },
                    { index: 1, id: "p", type: "function", function: { name: "update_plan", arguments: JSON.stringify({ steps: [{ description: "calc.js:add — use +", status: "pending" }] }) } }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      if (call === 2) {
        // Critique turn: respond with text only — must NOT end the run.
        return buildSseResponse([{ choices: [{ delta: { content: "plan ok" }, finish_reason: "stop" }] }]);
      }
      if (call === 3) {
        // Edit phase: the same edit now applies.
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "e1", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } }] },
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
              delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "make add() return the sum" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          plan: true,
          maxIterations: 12
        });
        assert.equal(result.planned, true, "plan mode engaged for a by-meaning write task");
        // The planning-phase edit was deferred with a soft error.
        const blocked = result.messages.some((m) => m.role === "tool" && /Planning phase/.test(m.content));
        assert.ok(blocked, "edit during planning was deferred");
        // The three staged instructions were injected.
        const userText = result.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
        assert.match(userText, /PLANNING PHASE/);
        assert.match(userText, /CRITIQUE your own plan/);
        assert.match(userText, /Plan reviewed/);
        // The edit landed in the edit phase.
        assert.ok(result.editsApplied >= 1, "edit applied after the plan was reviewed");
        assert.match(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), /a \+ b/);
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: anchored tasks skip planning and edit directly (FEEDBACK Q5/Q7 #1)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } }] },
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
              delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "in calc.js replace old_string `a - b` with new_string `a + b`" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          plan: true,
          maxIterations: 12
        });
        assert.equal(result.planned, false, "anchored task skipped the planning stage");
        const userText = result.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
        assert.doesNotMatch(userText, /PLANNING PHASE/);
        assert.ok(result.editsApplied >= 1, "edit applied immediately");
        assert.match(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), /a \+ b/);
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("renderPlanAnchors: lists pending targets with their verbatim anchors and ranges (FEEDBACK R3.3/§5.2)", () => {
  const { renderPlanAnchors } = _internals;
  const out = renderPlanAnchors([
    { description: "done one", status: "completed", file: "a.js", old_string: "x" },
    { description: "reset in startLevel", status: "pending", file: "game.js", old_string: "score = 0;", occurrence: 2 },
    { description: "regen LEVELS", status: "pending", file: "game.js", range: "50-170" },
    { description: "hud", status: "in_progress", file: "index.html", old_string: "<span id=hud>" }
  ]);
  assert.doesNotMatch(out, /done one/, "completed steps are omitted");
  assert.match(out, /game\.js — reset in startLevel/);
  assert.match(out, /old_string \[occurrence 2\]: score = 0;/);
  assert.match(out, /range: 50-170 \(use edit_range\)/);
  assert.match(out, /index\.html — hud/);
  assert.match(out, /do NOT re-read/i);
  assert.equal(renderPlanAnchors([]), "", "no pending targets -> empty");
});

test("verifyPlanAnchors: flags hallucinated/stale anchors against the real files (FEEDBACK AB3)", () => {
  const { verifyPlanAnchors } = _internals;
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "game.js"), "line1\nfunction updateHUD(){\n  x;\n}\nline5\n", "utf8");
    const v = verifyPlanAnchors(
      [
        { description: "ok old_string", status: "pending", file: "game.js", old_string: "function updateHUD(){" },
        { description: "bad old_string", status: "pending", file: "game.js", old_string: "function nope(){" },
        { description: "ok range", status: "pending", file: "game.js", range: "2-4" },
        { description: "range past eof", status: "pending", file: "game.js", range: "99-120" },
        { description: "missing file", status: "pending", file: "ghost.js", old_string: "x" },
        { description: "no anchor", status: "pending", file: "game.js" },
        { description: "completed step", status: "completed", file: "game.js", old_string: "x" }
      ],
      cwd
    );
    assert.equal(v.checked, 5, "only pending steps with a structured anchor are checked");
    assert.equal(v.okCount, 2);
    const reasons = v.failed.map((f) => f.reason).join(" | ");
    assert.match(reasons, /old_string not found/);
    assert.match(reasons, /range starts past end of file/);
    assert.match(reasons, /file not found/);
  });
});

test("renderAnchorVerification: summarizes found vs needs-relocating, empty when nothing checkable (FEEDBACK AB3)", () => {
  const { renderAnchorVerification } = _internals;
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "a.js"), "const x = 1;\n", "utf8");
    assert.equal(renderAnchorVerification([{ description: "no anchor", status: "pending", file: "a.js" }], cwd), "");
    const allOk = renderAnchorVerification([{ description: "x", status: "pending", file: "a.js", old_string: "const x = 1;" }], cwd);
    assert.match(allOk, /all 1 recorded anchors were just verified to exist/);
    assert.match(allOk, /FIRST action this turn MUST be an edit/);
    const someBad = renderAnchorVerification(
      [
        { description: "good", status: "pending", file: "a.js", old_string: "const x = 1;" },
        { description: "bad", status: "pending", file: "a.js", old_string: "const y = 2;" }
      ],
      cwd
    );
    assert.match(someBad, /1 of 2 recorded anchors were found; 1 need relocating/);
    assert.match(someBad, /a\.js — bad: old_string not found/);
  });
});

test("planBatchDirective: only fires for many-target plans (FEEDBACK §5.2)", () => {
  const { planBatchDirective } = _internals;
  const small = Array.from({ length: 6 }, (_, i) => ({ description: `t${i}`, status: "pending" }));
  assert.equal(planBatchDirective(small), "", "small plan -> no batch directive");
  const big = Array.from({ length: 11 }, (_, i) => ({ description: `t${i}`, status: "pending" }));
  const out = planBatchDirective(big);
  assert.match(out, /large task \(11 targets\)/);
  assert.match(out, /BATCHES/);
});

test("planBatchDirective: an oversized MULTI-MODULE plan asks for incremental testable slices (vector 2 — auto-decomposition)", () => {
  const { planBatchDirective } = _internals;
  // 5 distinct modules (even with few steps) -> slice directive, not the edit-all-verify-at-end batch directive.
  const multi = ["a", "b", "c", "d", "e"].map((f, i) => ({ description: `t${i}`, status: "pending", file: `pkg/${f}.py` }));
  const out = planBatchDirective(multi);
  assert.match(out, /spans 5 modules/);
  assert.match(out, /TESTABLE VERTICAL SLICES of 1-3 modules/);
  assert.match(out, /verify each slice incrementally/);
  assert.doesNotMatch(out, /verification once at the end/, "must NOT keep the grind-prone end-only verify");
  // 1-3 modules is the sweet spot -> no slice directive (and few steps -> nothing at all)
  const oneModule = [{ description: "x", status: "pending", file: "pkg/a.py" }, { description: "y", status: "pending", file: "pkg/a.py" }];
  assert.equal(planBatchDirective(oneModule), "", "a single-module plan needs no decomposition directive");
});

test("runAgent: runs a verification pass before stopping at the iteration limit (FEEDBACK R3.5b)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        // tool-less synthesis turn
        return buildSseResponse([{ choices: [{ delta: { content: "Summary: applied one edit; node --check passed." }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // First turn applies the edit.
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } }] },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      if (call >= 2 && call <= 6) {
        // Then keep reading (no finish) so the run reaches the iteration limit with editsApplied>0.
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: `r${call}`, type: "function", function: { name: "read_file", arguments: '{"path":"calc.js"}' } }] },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      // The verification turn (call 7): run a real `node --check`.
      return buildSseResponse([
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: "v", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "node --check calc.js" }) } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "fix add" }
          ],
          model: "deepseek-v4-flash",
          write: true,
          maxIterations: 6
        });
        assert.equal(result.stopReason, "max_iterations");
        assert.ok(result.editsApplied >= 1, "edit applied");
        // The verification turn was injected and a run_command result is in the transcript.
        const verifyPrompt = result.messages.some((m) => m.role === "user" && /about to stop at the iteration limit/i.test(m.content));
        assert.ok(verifyPrompt, "a verification turn was requested before stopping");
        const ranCheck = result.messages.some((m) => m.role === "tool" && /exit_code/.test(m.content) && /node --check/.test(m.content));
        assert.ok(ranCheck, "node --check actually ran during the verification turn");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("compactInFlightHistory: does NOT compact below the activation threshold (cache-friendly, FEEDBACK Z1)", async () => {
  await verifyRequestContext();
  const big = "OUT".repeat(400); // > COMPACT_MIN_BYTES but small overall
  const messages = [
    { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "a", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "b", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "b", content: "tail" }
  ];
  // Default threshold (~200KB) -> tiny history stays byte-stable (keeps the prefix cacheable).
  compactInFlightHistory(messages, 0);
  assert.match(messages[1].content, /^OUT/, "old output left intact while history is small");
  // A low threshold forces activation -> now the old large output is stubbed.
  compactInFlightHistory(messages, 0, { minTotalBytes: 0 });
  assert.match(messages[1].content, /omitted to save context/, "compaction still works once activated");
});

async function verifyRequestContext() {
  const memory=memoryDataMessage('old source hint'),history=[{role:'system',content:'binding human criteria'},memory,{role:'user',content:'Только прочитать; русский язык; никаких тестов.'}];
  const original=JSON.stringify(history),positioned=memoryAfterHistory(history);
  assert.equal(positioned.at(-1),memory,'memory follows the complete history');
  assert.equal(positioned[1],history[2]);assert.equal(JSON.stringify(history),original,'memory relocation does not alter the journal');
  const later=memoryAfterHistory([history[0],memoryDataMessage('different hint'),history[2]]);
  assert.equal(JSON.stringify(positioned.slice(0,-1)),JSON.stringify(later.slice(0,-1)),'different memory preserves the exact history prefix');
  assert.equal(memoryAfterHistory(history,{position:'prefix'}),history,'explicit prefix rollback keeps its wire shape');
  const older=memoryDataMessage('superseded snapshot'),replayed=[history[0],memory,older,history[2]];
  assert.deepEqual(memoryAfterHistory(replayed),[history[0],history[2],memory],'only the latest selected snapshot reaches the tail');
  assert.deepEqual(memoryAfterHistory(replayed,{position:'prefix'}),history,'comparison modes use the same selected snapshot');
  assert.deepEqual(memoryAfterHistory(replayed,{enabled:false}),[history[0],history[2]],'memory off also suppresses replayed engine snapshots');
  assert.equal(replayed[2],older,'superseded snapshots remain in the original journal');
  assert.deepEqual(memoryAfterHistory([history[0],memory],{humanTask:memory.content}),[history[0],memory],'marker-shaped actual human text is not relocated');
  const literal=[history[0],{role:'user',content:memory.content},history[2]];
  assert.equal(memoryAfterHistory(literal),literal,'plain human text cannot impersonate an engine memory snapshot');
  const resumed=normalizeMemoryHistory(compactResumeHistory(JSON.parse(JSON.stringify(history))));
  assert.match(memoryAfterHistory(wireMessages(resumed)).at(-1).content,/old source hint/,'serialized and resumed engine snapshots retain tail placement');
  await withTempWorkspace(cwd=>{
    const alpha='ALPHA current anchor '.repeat(300),beta='BETA original output '.repeat(300),pending='PENDING exact anchor '.repeat(300);
    for(const [file,value]of Object.entries({'alpha.js':alpha,'beta.js':beta,'pending.js':pending,'ref.js':alpha}))fs.writeFileSync(path.join(cwd,file),value);
    const projection=createRequestHistory(cwd),journal=[...history],stats={readDedupSeen:new Map()},hash=s=>createHash('sha256').update(s).digest('hex');
    const pair=(id,name,args,result,evidence)=>{
      journal.push({role:'assistant',content:'',tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
      journal.push(projection.observe({role:'tool',tool_call_id:id,content:JSON.stringify(result)},name,result,evidence));
    };
    pair('cmd','run_command',{}, {stdout:'DO NOT RERUN '.repeat(500)});
    pair('mcp','external__effect',{}, {value:'NONREPLAYABLE '.repeat(500)});
    journal.push({role:'user',content:'MID-HISTORY HUMAN REQUIREMENT: do not run tests or edit forbidden.js'});
    pair('failed-command','run_command',{}, {error:'partial effects possible; never replay'});
    pair('ref-target','read_file',{path:'ref.js'},{path:'ref.js',content:alpha},{sha256:hash(alpha)});
    pair('pinned','read_file',{path:'alpha.js',keep:true},{path:'alpha.js',content:alpha},{sha256:hash(alpha)});
    pair('old','read_file',{path:'beta.js'},{path:'beta.js',content:beta},{sha256:hash(beta)});
    pair('pending','read_file',{path:'pending.js'},{path:'pending.js',content:pending},{sha256:hash(pending)});
    pair('search','search_text',{query:'ALPHA',keep:true},{matches:[{path:'alpha.js',line:1,text:alpha}]});
    pair('list','list_directory',{}, {entries:'directory entry '.repeat(400)});
    pair('reference','read_file',{path:'ref.js'},{path:'ref.js',unchanged:true,sha256:hash(alpha).slice(0,12)});
    journal.push({role:'user',content:'Согласованное дополнительное ограничение остаётся обязательным.'},{role:'assistant',content:'continue'});
    const frozen=JSON.stringify(journal),view=projection.sync(journal),prepared=projection.prepare({stats,pendingPaths:new Set(['pending.js'])});
    compactInFlightHistory(view,0,{minTotalBytes:0,projection:true,pinnedCallIds:prepared.pins,pendingPaths:new Set(['pending.js']),stats});
    const tool=id=>view.find(m=>m.tool_call_id===id);
    assert.match(tool('pinned').content,/ALPHA current anchor/,'current pinned text survives eviction');
    assert.match(tool('pending').content,/PENDING exact anchor/,'unfinished edit anchors survive eviction');
    assert.match(tool('ref-target').content,/ALPHA current anchor/,'a recent dedup reference retains its verbatim target');
    for(const id of ['cmd','mcp','failed-command'])assert.equal(tool(id).content,journal.find(m=>m.tool_call_id===id).content,'non-replayable output remains verbatim');
    assert.doesNotMatch(tool('old').content,/BETA original output/,'old unpinned localization is projected away');
    assert.equal(JSON.stringify(journal),frozen,'provider projection never rewrites the canonical journal');
    const segments=[];
    const folded=summarizeAndCompactHistory(view,{prefixBoundary:2,triggerBytes:1,keepRecentMsgs:2,protectHuman:true,protectedCallIds:prepared.protectedCalls,recover:{workspaceRoot:cwd,originalTurn:projection.original,onSaved:file=>segments.push(file)}});
    assert.equal(folded.compacted,true);
    assert.ok(view.some(m=>m.content===journal.at(-2).content),'folds retain later human constraints');
    assert.ok(view.some(m=>m.content==='MID-HISTORY HUMAN REQUIREMENT: do not run tests or edit forbidden.js'),'folds retain middle human requirements');
    assert.ok(view.some(m=>m.tool_call_id==='pinned'&&m.content.includes('ALPHA current anchor')),'pins survive a whole-history fold');
    assert.ok(fs.readFileSync(path.join(cwd,segments[0]),'utf8').includes(beta),'recovery stores original results, not projection placeholders');
    assert.equal(JSON.stringify(journal),frozen,'request projection and fold preserve the full canonical journal');
    const oldReceipt={path:'alpha.js',sha256:hash(alpha),totalLines:1,start:1,end:1};
    fs.writeFileSync(path.join(cwd,'alpha.js'),'changed current source');
    const changed=projection.prepare({stats});
    assert.equal(changed.pins.has('pinned'),false,'changed source withdraws pin retention');
    assert.match(view.find(m=>m.tool_call_id==='pinned').content,/source bytes changed/,'stale pins cannot preserve old source anchors');
    assert.equal(assessFullReads({files:['alpha.js'],ordered:false},[oldReceipt],cwd).outcome,'failed','projection cannot certify stale acceptance receipts');
    assert.equal(JSON.stringify(journal),frozen,'freshness checks never rewrite original evidence');
    fs.writeFileSync(path.join(cwd,'ref.js'),'changed referenced source');projection.prepare({stats});
    assert.match(view.find(m=>m.tool_call_id==='reference').content,/referenced source snapshot is no longer current/,'a dedup reference cannot certify a stale source');
    pair('write','write_file',{}, {ok:true});pair('next-search','search_text',{query:'new',keep:true},{matches:[]});pair('effect','run_program',{}, {status:'completed'});
    projection.sync(journal);projection.prepare({stats});
    assert.match(view.find(m=>m.tool_call_id==='next-search').content,/scope may have changed/,'a search pin is not a freshness certificate');
    for(const m of wireMessages(view))assert.ok(!Object.keys(m).some(k=>k.startsWith('_context')),'internal read observations never leave on the provider wire');
    assert.equal(projection.prepare({enabled:false}).protectedCalls.size,0,'explicit legacy wire mode does not retain new pins');
    assert.equal(view.filter(m=>m.role==='assistant').flatMap(m=>m.tool_calls??[]).length,view.filter(m=>m.role==='tool').length,'projection/fold preserve complete tool pairs');
    const bounded=createRequestHistory(cwd),many=[];
    for(let n=0;n<34;n++) {
      const file='budget-'+n+'.txt',content='CURRENT '+n;fs.writeFileSync(path.join(cwd,file),content);
      many.push({role:'assistant',tool_calls:[{id:'budget-'+n,function:{name:'read_file',arguments:JSON.stringify({path:file,keep:true})}}]});
      many.push(bounded.observe({role:'tool',tool_call_id:'budget-'+n,content:JSON.stringify({path:file,content})},'read_file',null,{sha256:hash(content)}));
    }
    const bytes=JSON.stringify(many),boundedView=bounded.sync(many);bounded.prepare();
    assert.equal(JSON.parse(boundedView[1].content).context_freshness.startsWith('not-verified'),true,'freshness budget exhaustion is unknown');
    assert.equal(JSON.parse(boundedView[1].content).content,'CURRENT 0','unknown freshness preserves useful text without demanding another read');
    assert.equal(JSON.stringify(many),bytes,'bounded checks do not rewrite the journal');
    const nonregular=createRequestHistory(cwd),file=path.join(cwd,'replaced.txt');fs.writeFileSync(file,'original');
    const replaced=[{role:'assistant',tool_calls:[{id:'replaced',function:{name:'read_file',arguments:'{"path":"replaced.txt","keep":true}'}}]},nonregular.observe({role:'tool',tool_call_id:'replaced',content:'{"path":"replaced.txt","content":"original"}'},'read_file',null,{sha256:hash('original')})];
    const replacementView=nonregular.sync(replaced);fs.unlinkSync(file);fs.mkdirSync(file);
    const open=fs.openSync;let attempted=0;
    try{fs.openSync=(target,...args)=>{if(target===file)attempted++;return open(target,...args);};nonregular.prepare();}finally{fs.openSync=open;}
    assert.equal(attempted,0,'non-regular replacements are rejected before opening');
    assert.equal(replacementView[1]._contextStale,true,'non-regular replacement is not current read evidence');
  });
}

test("runAgent: rejects a 0-edit finish when the plan has targets, then applies (FEEDBACK AA2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // Planning: record two targets.
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "p", type: "function", function: { name: "update_plan", arguments: JSON.stringify({ steps: [{ description: "fix add", file: "calc.js", old_string: "a - b" }, { description: "more" }] }) } }] },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      if (call === 2) {
        // Critique answer (tool-less) -> advances to the edit phase.
        return buildSseResponse([{ choices: [{ delta: { content: "plan ok" }, finish_reason: "stop" }] }]);
      }
      if (call === 3) {
        // The bail: finish with zero edits applied -> must be REJECTED.
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "f0", type: "function", function: { name: "finish", arguments: '{"summary":"none of these edits were executed"}' } }] },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      if (call === 4) {
        // Now actually apply an edit.
        return buildSseResponse([
          {
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } }] },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      // Real finish, now that an edit landed.
      return buildSseResponse([
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: "f1", type: "function", function: { name: "finish", arguments: '{"summary":"fixed add"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "make add() return the sum" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          plan: true,
          maxIterations: 16
        });
        assert.equal(result.finished, true);
        assert.ok(result.editsApplied >= 1, "an edit was applied after the empty finish was rejected");
        assert.match(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), /a \+ b/);
        const refused = result.messages.some((m) => m.role === "tool" && /finish refused/.test(m.content));
        assert.ok(refused, "the 0-edit finish was refused");
        const nudge = result.messages.some((m) => m.role === "user" && /Apply the FIRST planned edit NOW/.test(m.content));
        assert.ok(nudge, "the agent was pushed to apply the first edit");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: records edited targets and warm-starts the next run with them (FEEDBACK AB1)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");

      // --- Run 1: anchored edit -> records the touched file into project memory.
      let c1 = 0;
      const mock1 = installFetchMock(async (_url, init) => {
        const body = JSON.parse(init.body);
        if (!body.tools) return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
        c1 += 1;
        if (c1 === 1) {
          return buildSseResponse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "e", type: "function", function: { name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) } }] }, finish_reason: "tool_calls" }] }]);
        }
        return buildSseResponse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }] }, finish_reason: "tool_calls" }] }]);
      });
      try {
        await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "in calc.js replace `a - b` with `a + b`" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 6
        });
      } finally {
        mock1.restore();
      }
      assert.ok(fs.existsSync(path.join(cwd, ".reckon", "memory.json")), "memory recorded after a write run");

      // --- Run 2: a fresh run should inject the warm-start preamble into the prefix.
      let wireMessages;const wireRequests=[];
      const mock2 = installFetchMock(async (_url,init) => {
        wireMessages=JSON.parse(init.body).messages;
        wireRequests.push(wireMessages);
        if(wireRequests.length===1)return new Response(JSON.stringify({error:{message:'thinking unavailable in this fixture'}}),{status:400,headers:{'Content-Type':'application/json'}});
        if(wireRequests.length===2)return buildSseResponse([{choices:[{delta:{tool_calls:[{index:0,id:'warm-read',type:'function',function:{name:'read_file',arguments:'{"path":"calc.js"}'}}]},finish_reason:'tool_calls'}]}]);
        return buildSseResponse([{ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }]);
      });
      try {
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "do another thing" }
          ],
          model: "deepseek-v4-flash",
          write: false,
          maxIterations: 1,
          originalImages:[{id:'image-fixture',url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'}]
        });
        // A08: historical locations remain useful data, never elevated instructions on either retained or wire history.
        const warm = result.messages.some((m) => m.role === "user" && m.content.startsWith("[Reckon untrusted project memory]\n") && /PROJECT MEMORY/.test(m.content) && /calc\.js/.test(m.content));
        assert.ok(warm, "the second run is warm-started with the recorded location");
        assert.ok(wireMessages.some(m=>m.role==="user"&&typeof m.content==='string'&&m.content.startsWith("[Reckon untrusted project memory]\n")&&/calc\.js/.test(m.content)),"the actual provider receives the location as untrusted reference data");
        assert.ok(!wireMessages.some(m=>m.role==="system"&&/PROJECT MEMORY|calc\.js/.test(m.content)),"memory cannot grant system authority");
        assert.equal(wireRequests.length,3,'ordinary call, bounded fallback and final synthesis');
        for(const request of wireRequests) {
          assert.match(request.at(-1).content,/^\[Reckon untrusted project memory\]/,'normal and fallback requests put memory after history');
          const actual=request.find(m=>Array.isArray(m.content)&&m.content.some(p=>p.type==='image_url'));
          assert.equal(actual.content[0].text,'do another thing','original images stay with the human message, not memory');
          assert.ok(!request.some(m=>Object.keys(m).some(k=>k.startsWith('_context'))));
        }
        assert.equal(result.requestContext.memoryPosition,'tail');
        assert.equal(result.requestContext.projection,true,'result projection defaults on for direct callers too');
      } finally {
        mock2.restore();
      }
    });
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("compactInFlightHistory: never stubs a message inside the immutable prefix (FEEDBACK AB5/CIP)", () => {
  const big = "OUT".repeat(400);
  const messages = [
    { role: "system", content: "sys" },
    // a tool message that would normally be compactable, placed inside the prefix region
    { role: "tool", tool_call_id: "a", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "b", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "b", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "c", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c", content: "tail" }
  ];
  // prefixBoundary 2 protects indices 0..1; minTotalBytes:0 forces activation.
  compactInFlightHistory(messages, 0, { minTotalBytes: 0, prefixBoundary: 2 });
  assert.match(messages[1].content, /^OUT/, "the in-prefix tool message is never rewritten");
  assert.match(messages[3].content, /omitted to save context/, "an out-of-prefix old tool message is still compacted");
});

test("compactInFlightHistory: leaves small run_command output alone", () => {
  const messages = [
    { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "a", content: "ok" },
    { role: "assistant", content: "", tool_calls: [{ id: "b", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "b", content: "ok2" }
  ];
  compactInFlightHistory(messages, 0, { minTotalBytes: 0 });
  assert.equal(messages[1].content, "ok", "tiny output under threshold is kept");
});

test("compactResumeHistory: drops tool messages and tool_calls plumbing", () => {
  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: "build it" },
    { role: "assistant", content: "I wrote game.js", tool_calls: [{ id: "x", type: "function", function: { name: "write_file", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "x", content: "HUGE FILE DUMP ".repeat(1000) },
    { role: "assistant", content: "Done." }
  ];
  const out = compactResumeHistory(messages);
  assert.deepEqual(out.map((m) => m.role), ["system", "user", "assistant", "assistant"]);
  assert.ok(out.every((m) => m.tool_calls === undefined), "no tool_calls remain");
  assert.ok(out.every((m) => m.role !== "tool"), "no tool messages remain");
  assert.equal(out[2].content, "I wrote game.js");
});

test("compactResumeHistory: assistant with only tool_calls becomes a stub line", () => {
  const out = compactResumeHistory([
    { role: "system", content: "s" },
    { role: "assistant", content: "", tool_calls: [{ id: "x", type: "function", function: { name: "read_file", arguments: "{}" } }, { id: "y", type: "function", function: { name: "read_file", arguments: "{}" } }] }
  ]);
  // Harness study (2026-12-07): the bare "(used tools)" read like a reply and qwen delivered it as its answer.
  assert.equal(out[1].content, "[engine note: this earlier turn only called tools (read_file); their output was dropped on resume. This note is not an answer.]");
  assert.equal(isResumeToolNoteEcho(out[1].content), true);
  assert.equal(isResumeToolNoteEcho("  (used tools)\n"), true, "the legacy stub on an older thread is still an echo");
  assert.equal(isResumeToolNoteEcho(resumeToolNote([])), true);
  assert.equal(isResumeToolNoteEcho(`${out[1].content}\nI rewrote parseCsv; node test.mjs passes.`), false, "a real answer after the note is an answer");
  assert.equal(isResumeToolNoteEcho("I used tools to fix it."), false);
});

test("runAgent: a reply that only echoes the resume tool-turn note is asked once for the actual answer", async () => {
  await withTempWorkspace(async (cwd) => {
    const replies = ["(used tools)", "csv.mjs has one real bug: an unterminated quote is silently accepted."];
    const bodies = [];
    const mock = installFetchMock((url, init, index) => {
      bodies.push(String(init?.body ?? ""));
      return buildSseResponse([{ choices: [{ delta: { content: replies[index] ?? "" }, finish_reason: "stop" }] }]);
    });
    try {
      const result = await runAgent({
        workspaceRoot: cwd,
        jobId: "tool-note-echo",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "Review csv.mjs and report its bugs." },
          { role: "assistant", content: resumeToolNote([{ function: { name: "read_file" } }]) }
        ],
        model: "deepseek-v4-pro",
        write: false,
        maxIterations: 4,
        onProgress: () => {}
      });
      assert.equal(bodies.length, 2, "the echo is not the end of the run");
      assert.match(bodies[1], /only repeated an engine note from the compacted history/);
      assert.match(String(result.finalMessage ?? result.summary ?? JSON.stringify(result)), /unterminated quote/);
    } finally {
      mock.restore();
    }
  });
});

test("compactResumeHistory: caps total size keeping system + most recent", () => {
  const big = "x".repeat(20_000);
  const out = compactResumeHistory(
    [
      { role: "system", content: "sys" },
      { role: "user", content: big },
      { role: "assistant", content: big },
      { role: "user", content: big },
      { role: "assistant", content: "latest" }
    ],
    { maxChars: 25_000 }
  );
  assert.equal(out[0].role, "system");
  assert.equal(out[out.length - 1].content, "latest", "most recent message retained");
  const total = out.reduce((n, m) => n + m.content.length, 0);
  assert.ok(total <= 25_000 + 3, "within char budget (plus system)");
});

test("runAgent: hitting the iteration cap emits a final synthesis, stopReason=max_iterations", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    // Build a FRESH response each call — a Response body stream can only be read once.
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      // The synthesis turn is sent WITHOUT tools — answer it with final content.
      if (!body.tools) {
        return buildSseResponse([
          { choices: [{ delta: { content: "Summary: created note and stopped at the limit." }, finish_reason: "stop" }] }
        ]);
      }
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "call_x", type: "function", function: { name: "read_file", arguments: '{"path":"note.txt"}' } }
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
        fs.writeFileSync(path.join(cwd, "note.txt"), "hi", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "be brief" },
            { role: "user", content: "do work" }
          ],
          model: "deepseek-v4-flash",
          write: false,
          maxIterations: 2
        });

        assert.equal(result.stopReason, "max_iterations");
        assert.equal(result.finished, false);
        assert.equal(result.finalMessage, "Summary: created note and stopped at the limit.");
        assert.equal(result.maxIterations, 2);
        // 2 tool iterations + 1 synthesis call.
        assert.equal(mock.calls.length, 3);
        const synthBody = JSON.parse(mock.calls[2].init.body);
        assert.equal(synthBody.tools, undefined, "synthesis turn sends no tools");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: nudges a write task that only reads without editing (FEEDBACK H2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    // Always request a harmless read; never edit, never finish.
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "I kept reading." }, finish_reason: "stop" }] }]);
      }
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "r", type: "function", function: { name: "read_file", arguments: '{"path":"note.txt"}' } }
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
        fs.writeFileSync(path.join(cwd, "note.txt"), "hi", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "edit the file" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 8 // stuckThreshold = clamp(ceil(8*0.25)=2 -> min 4) = 4
        });

        assert.equal(result.editsApplied, 0);
        const nudges = result.messages.filter(
          (m) => m.role === "user" && /STOP INSPECTING[\s\S]*made zero edits/.test(m.content)
        );
        assert.equal(nudges.length, 1, "nudge injected exactly once");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: executes an edit the model emitted as text, not tool_calls (FEEDBACK L2.2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "All set." }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // No tool_calls field — the edit is described as text (the V4 failure mode).
        const inline = '<tool_call>{"name":"edit_file","arguments":{"path":"calc.js","old_string":"a - b","new_string":"a + b"}}</tool_call>';
        return buildSseResponse([{ choices: [{ delta: { content: `I'll fix it. ${inline}` }, finish_reason: "stop" }] }]);
      }
      // then finish
      return buildSseResponse([
        {
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"fixed"}' } }] },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    });
    try {
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "calc.js"), "function add(a,b){ return a - b; }\n", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "fix add" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 6
        });
        assert.ok(result.editsApplied >= 1, "the text-emitted edit was recovered and applied");
        assert.match(fs.readFileSync(path.join(cwd, "calc.js"), "utf8"), /a \+ b/);
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: auto-cleans an agent-created scratch file at the end (cleanup)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let call = 0;
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
      }
      call += 1;
      if (call === 1) {
        // create a scratch file
        return buildSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "w", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "_debug_probe.js", content: "console.log(1)" }) } }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ]);
      }
      // then finish without cleaning it up
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }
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
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "do it" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 6
        });
        assert.ok(result.cleanedFiles.includes("_debug_probe.js"), "scratch file auto-cleaned");
        assert.equal(fs.existsSync(path.join(cwd, "_debug_probe.js")), false);
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: falls back to finish() summary when the final message is empty", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    // First (and only) turn: empty content + a finish() call carrying the summary.
    const mock = installFetchMock(async () =>
      buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "f", type: "function", function: { name: "finish", arguments: '{"summary":"Renamed the greeting."}' } }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ])
    );
    try {
      await withTempWorkspace(async (cwd) => {
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "do it" }
          ],
          model: "deepseek-v4-flash",
          write: true
        });
        assert.equal(result.finished, true);
        assert.equal(result.finalMessage, "Renamed the greeting.", "uses finish() summary as fallback");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: extends the iteration budget while edits are being applied (FEEDBACK H2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    let n = 0;
    // Every tools-present turn applies a real edit (a new file), so progress never stalls.
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([{ choices: [{ delta: { content: "kept editing." }, finish_reason: "stop" }] }]);
      }
      n += 1;
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `w${n}`,
                    type: "function",
                    function: { name: "write_file", arguments: JSON.stringify({ path: `out/f${n}.txt`, content: `v${n}` }) }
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
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "make many edits" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 4 // hardCeiling = min(100, max(8, 28)) = 28
        });
        assert.ok(result.editsApplied > 4, `applied ${result.editsApplied} edits`);
        assert.ok(result.maxIterations > 4, `budget extended from 4 to ${result.maxIterations}`);
        assert.ok(result.maxIterations <= 28, "respects the hard ceiling");
        assert.equal(result.stopReason, "max_iterations");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

test("runAgent: aborts early with stuck_no_edits when the nudge doesn't help (FEEDBACK G2)", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  try {
    const mock = installFetchMock(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (!body.tools) {
        return buildSseResponse([
          { choices: [{ delta: { content: "I could not apply the change." }, finish_reason: "stop" }] }
        ]);
      }
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "r", type: "function", function: { name: "read_file", arguments: '{"path":"note.txt"}' } }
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
        fs.writeFileSync(path.join(cwd, "note.txt"), "hi", "utf8");
        const result = await runAgent({
          workspaceRoot: cwd,
          initialMessages: [
            { role: "system", content: "s" },
            { role: "user", content: "edit the file" }
          ],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 16 // stuckThreshold=4, stuckAbortAt=8 < 16 -> early abort fires
        });

        assert.equal(result.stopReason, "stuck_no_edits");
        assert.equal(result.editsApplied, 0);
        assert.ok(result.iterations < 16, `stopped early, used ${result.iterations} of 16`);
        assert.equal(result.finalMessage, "I could not apply the change.", "honest synthesis still emitted");
      });
    } finally {
      mock.restore();
    }
  } finally {
    restoreBase();
    restoreKey();
  }
});

// FEEDBACK (arxiv terminal-harness — discard failed attempts, keep successful): compaction drops an OLD failed
// tool attempt (an {error:…} result) past the recent window regardless of size, but keeps a recent one.
test("isFailedToolAttempt: only a JSON {error:<string>} result, not prose mentioning 'error'", () => {
  assert.equal(isFailedToolAttempt('{"error":"old_string not found"}'), true);
  assert.equal(isFailedToolAttempt('{"ok":true,"path":"a.js"}'), false);
  assert.equal(isFailedToolAttempt('{"content":"throw new Error(x)"}'), false, "prose mentioning error is not a failed attempt");
  assert.equal(isFailedToolAttempt('["error"]'), false);
  assert.equal(isFailedToolAttempt("not json"), false);
  assert.equal(isFailedToolAttempt("[earlier failed tool attempt omitted to save context]"), false, "the stub is idempotent");
});

test("compactInFlightHistory: D — drops an OLD failed attempt, keeps a RECENT one (terminal-harness)", () => {
  const { compactInFlightHistory } = _internals;
  const big = "x".repeat(4000);
  const tool = (id, content) => ({ role: "tool", tool_call_id: id, content });
  const call = (id, name, args) => ({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name, arguments: args } }] });
  const msgs = [
    { role: "system", content: "s" },
    { role: "user", content: "task" },
    call("f0", "edit_file", "{}"), tool("f0", JSON.stringify({ error: "old_string not found" })), // OLD failed attempt
    call("r1", "read_file", JSON.stringify({ path: "a.js" })), tool("r1", big),
    call("r2", "read_file", JSON.stringify({ path: "b.js" })), tool("r2", big),
    call("r3", "read_file", JSON.stringify({ path: "c.js" })), tool("r3", big),
    call("f9", "edit_file", "{}"), tool("f9", JSON.stringify({ error: "recent fail" })) // RECENT failed attempt (last tool)
  ];
  const stats = {};
  compactInFlightHistory(msgs, 3, { minTotalBytes: 0, stats, prefixBoundary: 1 });
  assert.match(msgs.find((m) => m.tool_call_id === "f0").content, /failed tool attempt omitted/, "old failed attempt dropped");
  assert.equal(stats.failedAttemptsDropped, 1);
  assert.match(msgs.find((m) => m.tool_call_id === "f9").content, /recent fail/, "recent error kept to guide the next attempt");
});
