// SPDX-License-Identifier: AGPL-3.0-or-later
// The periodic heartbeat: tokens, money, what has been recorded, elapsed, pace. Operator-requested, because a
// long run said nothing about its own cost until the footer — by which point the decision those numbers inform
// (keep going, steer, cancel) had already been made.
//
// What these tests are really guarding is the wording. Every figure on this line is easy to overstate: the
// remaining-time projection wants to become an ETA, the model's checklist wants to become "progress: 67%", and
// the edit count wants to become a claim about the disk. Each is pinned as what it is.
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildProgressLine,
  formatDuration,
  formatTokens,
  resolveProgressEvery,
  shouldEmitProgress
} from "../scripts/lib/progress-stats.mjs";

const USAGE = { prompt_tokens: 380_000, completion_tokens: 12_000, total_tokens: 392_000, prompt_cache_hit_tokens: 340_000 };

test("the line carries the measured facts in one place", () => {
  const line = buildProgressLine({
    iteration: 20, limit: 45, usage: USAGE, editsApplied: 3, touchedFiles: ["a.go", "b.go"], elapsedMs: 260_000
  });
  assert.match(line, /^step 20\/45 · /);
  assert.match(line, /3 edits recorded in 2 files/);
  assert.match(line, /392k tokens/);
  assert.match(line, /≈\$/);
  assert.match(line, /4m 20s elapsed/);
});

// The three overstatement traps.
test("the time figure is a projection over the budget, never an ETA", () => {
  const line = buildProgressLine({ iteration: 20, limit: 45, usage: USAGE, elapsedMs: 260_000 });
  assert.match(line, /more at the full budget/, "a budget is a cap; 'ETA' would promise a forecast");
  assert.doesNotMatch(line, /ETA|remaining time|will finish|expected to finish/i);
  // 260s over 20 steps = 13s/step, 25 steps left ≈ 5m 25s.
  assert.match(line, /≈5m 25s more/);
});

test("the model's checklist is always labelled as the model's, and never rendered as a percentage", () => {
  const line = buildProgressLine({
    iteration: 5, limit: 30, usage: USAGE, elapsedMs: 60_000,
    plan: [{ status: "completed" }, { status: "completed" }, { status: "pending" }]
  });
  assert.match(line, /plan 2\/3 by the model's own checklist/);
  assert.doesNotMatch(line, /progress: ?\d+%/i, "a model's account of itself is not a progress measurement");
});

test("edits are 'recorded', not claimed against the disk", () => {
  const line = buildProgressLine({ iteration: 4, limit: 30, usage: USAGE, editsApplied: 7, touchedFiles: ["x.go"], elapsedMs: 1000 });
  assert.match(line, /7 edits recorded in 1 file\b/);
  assert.doesNotMatch(line, /applied to disk|changed on disk/i, "disk reconciliation happens at the end, not here");
});

// Abstentions: the same family as the absent snapshot and the absent cost history.
test("a pace with one step behind it is not projected", () => {
  const one = buildProgressLine({ iteration: 1, limit: 45, usage: USAGE, elapsedMs: 9000 });
  assert.match(one, /9s elapsed$|9s elapsed ·/, "elapsed is measured, so it prints");
  assert.doesNotMatch(one, /at the full budget/, "one sample is not a pace");
  const two = buildProgressLine({ iteration: 2, limit: 45, usage: USAGE, elapsedMs: 18_000 });
  assert.match(two, /at the full budget/, "…two is");
});

test("nothing measured, nothing claimed", () => {
  const line = buildProgressLine({ iteration: 3, limit: 30, usage: null, editsApplied: 0, touchedFiles: [], elapsedMs: 0 });
  assert.equal(line, "step 3/30 · no edits yet", "no tokens, no price, no time — and no invented ones");
  assert.equal(buildProgressLine({ iteration: 0 }), null, "before the first step there is nothing to report");
  assert.equal(buildProgressLine(), null);
});

test("a run at its budget projects nothing further", () => {
  const line = buildProgressLine({ iteration: 45, limit: 45, usage: USAGE, elapsedMs: 600_000 });
  assert.doesNotMatch(line, /at the full budget/, "there is no remaining budget to project over");
  assert.match(line, /step 45\/45/);
});

test("the cadence is every N steps, default 10, and mutable to off", () => {
  assert.equal(resolveProgressEvery({}), 10);
  assert.equal(resolveProgressEvery({ RECKON_PROGRESS_EVERY: "5" }), 5);
  for (const off of ["0", "off", "false", "no", "OFF"]) {
    assert.equal(resolveProgressEvery({ RECKON_PROGRESS_EVERY: off }), 0, `${off} mutes it`);
  }
  assert.equal(resolveProgressEvery({ RECKON_PROGRESS_EVERY: "nonsense" }), 10, "a bad value falls back, it does not disable");

  assert.equal(shouldEmitProgress(10, 10), true);
  assert.equal(shouldEmitProgress(20, 10), true);
  assert.equal(shouldEmitProgress(11, 10), false);
  assert.equal(shouldEmitProgress(10, 0), false, "muted stays muted");
  assert.equal(shouldEmitProgress(0, 10), false);
});

test("the units read the way a human reads them", () => {
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(392_000), "392k");
  assert.equal(formatTokens(2_400_000), "2.4M");
  assert.equal(formatTokens(0), "0");
  assert.equal(formatDuration(9_000), "9s");
  assert.equal(formatDuration(90_000), "1m 30s");
  assert.equal(formatDuration(120_000), "2m");
  assert.equal(formatDuration(3_600_000), "1h");
  assert.equal(formatDuration(5_400_000), "1h 30m");
});
