// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { buildRunCostLine, estimateCostUsd, formatUsd, reasoningTokens, recordUsageLedger, readUsageLedger } from "../scripts/lib/cost.mjs";
import { setEnv } from "./helpers.mjs";

// FEEDBACK (field, Cursor v3.110.0 run): the operator's agent looked for the run stats and reported "the
// review contains no stats footer" — because the cost line and the ledger entry were computed ONLY in the
// task path. So a review printed no price at all (an adversarial panel on v4-pro at max reasoning is the
// most expensive single call this product makes), the cumulative per-workspace ledger silently undercounted
// every review ever run, and the Cursor skill instructed the agent to present a footer that never existed —
// the same class as the self-collect instruction fixed in 3.110: a directive about an artifact the runtime
// does not produce. One helper now computes it for EVERY run class.
test("buildRunCostLine: one cost line + ledger entry for any run class (review included)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-cost-"));
  try {
    const usage = { prompt_tokens: 1_000_000, prompt_cache_hit_tokens: 900_000, completion_tokens: 20_000 };
    const first = buildRunCostLine(dir, usage);
    assert.match(first.costLine, /^cost: ≈\$0\.112 this run/, "the run price is stated");
    assert.match(first.costLine, /across 1 runs/, "and the cumulative ledger is part of the same line");
    assert.ok(Math.abs(first.costUsdEst - 0.112) < 1e-9, "the numeric estimate travels for the MCP payload");

    // A second run accumulates — proof the ledger was actually written, not just formatted.
    const second = buildRunCostLine(dir, usage);
    assert.match(second.costLine, /across 2 runs/);
    assert.equal(readUsageLedger(dir).runs, 2, "the workspace ledger counts review runs like any other");

    // No usage (a failed call) yields no line rather than a fabricated zero.
    assert.deepEqual(buildRunCostLine(dir, null), { costLine: null, costUsdEst: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Ideas #2 (cost ledger in $) and #3 (reasoning tokens), adapted from chutes-cursor-agent's token_tracker.

test("estimateCostUsd: honors the prefix-cache discount and is null on bad input", () => {
  // 1M prompt, 900K cached + 20K out at default prices (miss 0.27, hit 0.07, out 1.10 per 1M).
  const usage = { prompt_tokens: 1_000_000, prompt_cache_hit_tokens: 900_000, completion_tokens: 20_000 };
  // 100k*0.27 + 900k*0.07 + 20k*1.10 = 27000 + 63000 + 22000 = 112000 / 1e6
  assert.ok(Math.abs(estimateCostUsd(usage) - 0.112) < 1e-9);
  assert.equal(estimateCostUsd(null), null);
  assert.equal(estimateCostUsd({}), null);
});

test("estimateCostUsd: prices are overridable via env (operator's contract rates)", () => {
  const restore = setEnv("RECKON_PRICE_OUTPUT", "2.0");
  try {
    assert.ok(Math.abs(estimateCostUsd({ prompt_tokens: 0, completion_tokens: 1_000_000 }) - 2.0) < 1e-9);
  } finally {
    restore();
  }
});

test("formatUsd: more decimals for sub-cent, fewer for larger", () => {
  assert.equal(formatUsd(0.0001234), "$0.0001");
  assert.equal(formatUsd(0.123), "$0.123");
  assert.equal(formatUsd(1.5), "$1.50");
  assert.equal(formatUsd(null), null);
});

test("reasoningTokens: reads flat and nested shapes", () => {
  assert.equal(reasoningTokens({ reasoning_tokens: 7 }), 7);
  assert.equal(reasoningTokens({ completion_tokens_details: { reasoning_tokens: 9 } }), 9);
  assert.equal(reasoningTokens({}), 0);
  assert.equal(reasoningTokens(null), 0);
});

test("recordUsageLedger: accumulates tokens/cost/reasoning across runs per workspace", () => {
  const restore = setEnv("CLAUDE_PLUGIN_DATA", fs.mkdtempSync(path.join(os.tmpdir(), "ledger-data-")));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-ws-"));
  try {
    const usage = { prompt_tokens: 1000, prompt_cache_hit_tokens: 800, completion_tokens: 200, total_tokens: 1200, reasoning_tokens: 50 };
    const c1 = recordUsageLedger(ws, usage, 0.01);
    assert.equal(c1.runs, 1);
    assert.equal(c1.prompt_tokens, 1000);
    assert.equal(c1.reasoning_tokens, 50);
    const c2 = recordUsageLedger(ws, usage, 0.01);
    assert.equal(c2.runs, 2);
    assert.equal(c2.prompt_tokens, 2000);
    assert.equal(c2.reasoning_tokens, 100);
    assert.ok(Math.abs(c2.cost_usd - 0.02) < 1e-9);
    assert.equal(readUsageLedger(ws).runs, 2);
  } finally {
    restore();
  }
});
