// SPDX-License-Identifier: AGPL-3.0-or-later
// Two operator proposals, one shape: the engine knew something the model needed and never said it.
//
//   1. The run's accounting was OPERATOR-ONLY. `buildProgressLine` had exactly one consumer — emit(onProgress)
//      — and the budget-vs-clock warning v3.129.0 added is another. Both go to the party that can widen a
//      timeout; neither reaches the party that can narrow a plan.
//   2. A web lookup was reachable only from a methodology chosen from the brief BEFORE the run starts. Being
//      out of your depth is not a property of a brief.
//
// Both halves are calibrated against the failure that would make them worthless rather than merely absent: a
// status that guesses at a clock it does not have, and advice naming a tool the run's list does not carry —
// which is v3.129.0's field defect verbatim ("I need to use code_recall or code_search" → `search_text`).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { buildSelfStatus, clockBindsNow, resolveSelfStatusEvery } from "../scripts/lib/self-status.mjs";
import { runAgent, _internals, buildLockInNudge } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

const { buildReflectionPrompt } = _internals;

// ── the status block ──────────────────────────────────────────────────────────────────────────────────────

test("buildSelfStatus: the ordinary line — steps against the budget, what landed, and the plan as the MODEL's claim", () => {
  const out = buildSelfStatus({
    iteration: 12,
    limit: 40,
    elapsedMs: 6 * 60_000,
    editsApplied: 5,
    touchedFiles: ["a.go", "b.go"],
    plan: [{ status: "completed" }, { status: "completed" }, { status: "pending" }]
  });
  assert.match(out, /12\/40 steps used/);
  assert.match(out, /5 edits recorded in 2 files/);
  assert.match(out, /6m elapsed/);
  assert.match(out, /plan 2\/3 by your own checklist/, "the one number the engine did not measure says so");
  assert.match(out, /not your recollection/, "it is offered as the engine's accounting, not as memory");
});

test("buildSelfStatus: money is deliberately absent — a model cannot act on a spend figure", () => {
  // The operator's heartbeat carries tokens and dollars because an operator can widen a budget, steer, or
  // cancel on them. Pinned so a later 'while we are here' addition has to argue with this test first.
  const out = buildSelfStatus({ iteration: 12, limit: 40, elapsedMs: 60_000, editsApplied: 1, plan: null });
  assert.doesNotMatch(out, /\$/);
  assert.doesNotMatch(out, /token/i);
  assert.doesNotMatch(out, /cost|spen[dt]/i);
});

test("buildSelfStatus: with no clock it says NOTHING about time remaining — absence is not 'plenty of time'", () => {
  const out = buildSelfStatus({ iteration: 20, limit: 40, elapsedMs: 20 * 60_000, clockLeftMs: 0, editsApplied: 3 });
  assert.doesNotMatch(out, /wall clock/, "RECKON_RUN_TIMEOUT_MS=0 disables the clock; there is nothing to report");
  assert.doesNotMatch(out, /CLOCK BINDS/);
  assert.match(out, /20 steps would take/, "the pace projection needs no clock and still applies");
});

test("buildSelfStatus: the clock binds — name the reachable steps, and say NARROW, never hurry", () => {
  // 40s/step measured, 30 steps left, 5 minutes of clock: 7 steps are reachable. This is v3.129.0's field case
  // (a 271-step budget under a 60-minute ceiling, killed at 105) told to the party that can still act on it.
  const out = buildSelfStatus({
    iteration: 30,
    limit: 60,
    elapsedMs: 30 * 40_000,
    clockLeftMs: 5 * 60_000,
    editsApplied: 9
  });
  assert.match(out, /THE CLOCK BINDS BEFORE THE BUDGET DOES/);
  assert.match(out, /about 7 more steps are reachable/);
  assert.match(out, /not 30\./, "the number it contradicts is stated beside it");
  assert.match(out, /NARROW the remaining work/);
  assert.match(out, /gate is objective/, "why narrowing beats hurrying");
  // Not "contains no synonym for haste" — the standing line SAYS "not to hurry". The guarantee is that nothing
  // here instructs one: a rushed finish over incomplete work returns NOT DONE either way.
  assert.doesNotMatch(out, /hurry up|work faster|speed up|as quickly|move fast/i);
  assert.match(out, /not to hurry/, "and it says so outright");
});

test("buildSelfStatus: a clock the budget fits is reported, not warned about", () => {
  const out = buildSelfStatus({ iteration: 10, limit: 20, elapsedMs: 10 * 10_000, clockLeftMs: 3_600_000, editsApplied: 4 });
  assert.match(out, /wall clock remains/);
  assert.doesNotMatch(out, /CLOCK BINDS/, "a warning that fires on the ordinary case is noise");
});

test("buildSelfStatus: no budget means no denominator and no projection over a remainder we cannot compute", () => {
  const out = buildSelfStatus({ iteration: 7, limit: 0, elapsedMs: 70_000, editsApplied: 2 });
  assert.match(out, /7 steps used/);
  assert.doesNotMatch(out, /\/0 steps/);
  assert.doesNotMatch(out, /would take/);
});

test("buildSelfStatus: one step is not a pace, and step zero has nothing to report", () => {
  const first = buildSelfStatus({ iteration: 1, limit: 30, elapsedMs: 9_000, clockLeftMs: 600_000 });
  assert.match(first, /1\/30 steps used/);
  assert.doesNotMatch(first, /measured pace/, "a single sample is not a pace");
  assert.equal(buildSelfStatus({ iteration: 0, limit: 30 }), null);
  assert.equal(buildSelfStatus(), null);
});

test("buildSelfStatus: a nearly-spent budget warns without promising the run ends there", () => {
  const out = buildSelfStatus({ iteration: 19, limit: 20, elapsedMs: 19 * 5_000, editsApplied: 6 });
  assert.match(out, /Only 1 step of the budget remains/);
  assert.match(out, /may be extended if you keep landing edits/, "the adaptive extension is real — do not deny it");
  assert.match(out, /do not plan on it/, "…and it is not a promise either");
  // The clock warning owns the same slot when it applies; two 'you are running out' banners is one too many.
  const bound = buildSelfStatus({ iteration: 19, limit: 20, elapsedMs: 19 * 60_000, clockLeftMs: 10_000, editsApplied: 6 });
  assert.match(bound, /CLOCK BINDS/);
  assert.doesNotMatch(bound, /Only 1 step of the budget remains/);
});

// FEEDBACK (QA harness, A/B protocol): the block is TWO treatments — facts, and the ⚠️ NARROW directive that
// only appears when the clock binds. Their §4 instruments the experiment on how many injections carried the
// clause, and voids a treatment run with zero. Both counters were unreadable: `selfStatusInjections` was
// incremented and never surfaced, and the clash was not counted at all.
test("clockBindsNow: the predicate the clause and the counter SHARE, so they cannot disagree", () => {
  // The same numbers as the clock-binds case above: 40s/step, 30 steps left, 5 minutes of clock.
  const bound = clockBindsNow({ iteration: 30, limit: 60, elapsedMs: 30 * 40_000, clockLeftMs: 5 * 60_000 });
  assert.equal(bound?.reachableSteps, 7);
  assert.match(buildSelfStatus({ iteration: 30, limit: 60, elapsedMs: 30 * 40_000, clockLeftMs: 5 * 60_000 }), /CLOCK BINDS/);
  // …and every abstention of the block is an abstention of the predicate, by construction.
  assert.equal(clockBindsNow({ iteration: 10, limit: 20, elapsedMs: 100_000, clockLeftMs: 3_600_000 }), null, "a clock the budget fits");
  assert.equal(clockBindsNow({ iteration: 20, limit: 40, elapsedMs: 1_200_000, clockLeftMs: 0 }), null, "no clock at all");
  assert.equal(clockBindsNow({ iteration: 1, limit: 30, elapsedMs: 9_000, clockLeftMs: 600 }), null, "one step is not a pace");
  assert.equal(clockBindsNow({ iteration: 30, limit: 30, elapsedMs: 60_000, clockLeftMs: 600 }), null, "no steps left to project");
  assert.equal(clockBindsNow(), null);
});

test("runAgent: the injection count and the clock-bound count are READABLE — a counter nobody can read is none", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const restoreEvery = setEnv("RECKON_SELF_STATUS_EVERY", "2");
  const restoreWeb = withoutWebProviders();
  let n = 0;
  const mock = installFetchMock(async () => {
    n += 1;
    if (n <= 5) return toolSse(`r${n}`, "read_file", { path: "x.js" });
    return toolSse("f", "finish", { summary: "read it" });
  });
  try {
    let result;
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "x.js"), "const a = 1;\n", "utf8");
      result = await runAgent({
        workspaceRoot: cwd,
        initialMessages: [{ role: "system", content: "review" }, { role: "user", content: "read x.js" }],
        model: "deepseek-v4-pro",
        write: false,
        maxIterations: 10
      });
    });
    assert.ok(result.reliability.selfStatusInjections >= 1, "the harness's void-rule needs this number from outside");
    assert.equal(typeof result.reliability.selfStatusClashes, "number", "…and Regime B needs its own");
    assert.equal(result.reliability.selfStatusClashes, 0, "an hour of clock and a ten-step budget does not bind");
  } finally {
    mock.restore();
    restoreWeb();
    restoreEvery();
    restoreBase();
    restoreKey();
  }
});

test("resolveSelfStatusEvery: default, override, mute, and garbage", () => {
  assert.equal(resolveSelfStatusEvery({}), 10);
  assert.equal(resolveSelfStatusEvery({ RECKON_SELF_STATUS_EVERY: "4" }), 4);
  assert.equal(resolveSelfStatusEvery({ RECKON_SELF_STATUS_EVERY: "0" }), 0, "0 mutes it");
  assert.equal(resolveSelfStatusEvery({ RECKON_SELF_STATUS_EVERY: "off" }), 0);
  assert.equal(resolveSelfStatusEvery({ RECKON_SELF_STATUS_EVERY: "junk" }), 10, "garbage falls back to the default");
});

// ── the web clause on the stuck path ──────────────────────────────────────────────────────────────────────

test("web clause: absent tool, absent clause — every stuck prompt reads exactly as it did before", () => {
  // The v3.129.0 rule. A run with no provider and no forwarded web MCP must never be told to look something up.
  for (const opts of [{}, { revise: true }, { deep: true }, { checkpoint: true }]) {
    const out = buildReflectionPrompt(opts);
    assert.doesNotMatch(out, /web_search|look it up|UNTRUSTED/, `unexpected web clause in ${JSON.stringify(opts)}`);
  }
  assert.doesNotMatch(buildLockInNudge("edit_file:a.go"), /web_search|look it up/);
});

test("web clause: it rides the rungs that doubt the APPROACH, and the lock-in nudge", () => {
  const revise = buildReflectionPrompt({ revise: true, webTool: "web_search" });
  const deep = buildReflectionPrompt({ deep: true, webTool: "web_search" });
  const lock = buildLockInNudge("edit_file:a.go", { webTool: "web_search" });
  for (const [label, out] of [["revise", revise], ["deep", deep], ["lock-in", lock]]) {
    assert.match(out, /call `web_search` and look it up/, `${label} offers the lookup`);
    assert.match(out, /UNTRUSTED reference/, `${label} carries the untrusted caveat — never a naked 'look it up'`);
    assert.match(out, /verify it against the real code/, `${label} says what verification means`);
  }
});

test("web clause: the cheap rungs stay cheap — a ladder whose rungs all cost the same is not a ladder", () => {
  assert.doesNotMatch(buildReflectionPrompt({ webTool: "web_search" }), /web_search/, "rung 1 is the light pass");
  assert.doesNotMatch(buildReflectionPrompt({ checkpoint: true, webTool: "web_search" }), /web_search/, "the mid-run checkpoint is not a stall");
});

test("web clause: it names the tool the run actually has, not the one we happen to ship", () => {
  // A forwarded MCP search tool has its own name. Naming `web_search` at it would be the v3.129.0 defect with
  // the labels swapped — the model reaches for a name that is not in its list and substitutes something else.
  const out = buildReflectionPrompt({ deep: true, webTool: "mcp__tavily__tavily-search" });
  assert.match(out, /call `mcp__tavily__tavily-search`/);
  assert.doesNotMatch(out, /`web_search`/);
});

// ── wiring: a guard nobody calls is not a guard (v3.124.0 CC1) ────────────────────────────────────────────

const USAGE = { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
const toolSse = (id, name, args) =>
  buildSseResponse([
    { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] },
    USAGE
  ]);

/** Every provider key cleared, so "no web tool" in a test means no web tool on the machine running it. */
function withoutWebProviders() {
  const restores = ["TAVILY_API_KEY", "RECKON_TAVILY_KEY", "KEENABLE_API_KEY", "RECKON_KEENABLE_KEY", "RECKON_KEENABLE_PUBLIC", "RECKON_WEB_PROVIDER"].map(
    (n) => setEnv(n, undefined)
  );
  return () => restores.forEach((r) => r());
}

function historyOf(mock) {
  const body = JSON.parse(mock.calls[mock.calls.length - 1].init.body);
  return body.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
}

test("runAgent: the status actually reaches the model, and RECKON_SELF_STATUS_EVERY=0 actually mutes it", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const restoreWeb = withoutWebProviders();
  const drive = async (every) => {
    const restoreEvery = setEnv("RECKON_SELF_STATUS_EVERY", every);
    let n = 0;
    const mock = installFetchMock(async () => {
      n += 1;
      if (n <= 5) return toolSse(`r${n}`, "read_file", { path: "x.js" });
      return toolSse("f", "finish", { summary: "read it" });
    });
    try {
      let txt = "";
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "x.js"), "const a = 1;\n", "utf8");
        await runAgent({
          workspaceRoot: cwd,
          initialMessages: [{ role: "system", content: "review" }, { role: "user", content: "read x.js" }],
          model: "deepseek-v4-pro",
          write: false,
          maxIterations: 10
        });
        txt = historyOf(mock);
      });
      return txt;
    } finally {
      mock.restore();
      restoreEvery();
    }
  };
  try {
    const on = await drive("2");
    assert.match(on, /RUN STATUS/, "the injection is reached by the loop, not merely buildable");
    assert.match(on, /steps used/);
    const off = await drive("0");
    assert.doesNotMatch(off, /RUN STATUS/, "the mute is a mute");
  } finally {
    restoreWeb();
    restoreBase();
    restoreKey();
  }
});

test("runAgent: a stalled run is pointed at the web when a provider is configured — and never when none is", async () => {
  const restoreKey = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  const restoreStatus = setEnv("RECKON_SELF_STATUS_EVERY", "0"); // isolate: this test is about the stuck path
  const drive = async (configured) => {
    const restoreWeb = withoutWebProviders();
    const restoreTavily = configured ? setEnv("TAVILY_API_KEY", "tvly-test") : () => {};
    let n = 0;
    const mock = installFetchMock(async () => {
      n += 1;
      // Never edits: the reflection ladder escalates to rung 2 (revise) and rung 3 (deep) on the way to the
      // force-edit floor, which is exactly where an outside lookup is worth its cost.
      if (n <= 7) return toolSse(`r${n}`, "read_file", { path: "x.js" });
      return toolSse("f", "finish", { summary: "blocked" });
    });
    try {
      let txt = "";
      await withTempWorkspace(async (cwd) => {
        fs.writeFileSync(path.join(cwd, "x.js"), "const a = 1;\n", "utf8");
        await runAgent({
          workspaceRoot: cwd,
          initialMessages: [{ role: "system", content: "edit" }, { role: "user", content: "port this to Go" }],
          model: "deepseek-v4-pro",
          write: true,
          maxIterations: 30
        });
        txt = historyOf(mock);
      });
      return txt;
    } finally {
      mock.restore();
      restoreTavily();
      restoreWeb();
    }
  };
  try {
    const withWeb = await drive(true);
    assert.match(withWeb, /the APPROACH may be wrong/, "the run really did reach the escalated rung");
    assert.match(withWeb, /call `web_search` and look it up/, "…and the rung offered the lookup");
    const withoutWeb = await drive(false);
    assert.match(withoutWeb, /the APPROACH may be wrong/, "same stall, same rung");
    assert.doesNotMatch(withoutWeb, /web_search/, "no provider, no advice about one");
  } finally {
    restoreStatus();
    restoreBase();
    restoreKey();
  }
});
