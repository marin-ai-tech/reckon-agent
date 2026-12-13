// SPDX-License-Identifier: AGPL-3.0-or-later
// Operator request: a budget announced in STEPS is only half the number you need — the other half is what
// those steps cost. The rate is not a constant we picked; it is this workspace's own spend divided by the
// steps that produced it, at whatever contract prices the operator set.
//
// Two properties matter more than the arithmetic. A review is one model call, not a stepped loop, so it must
// never enter the per-step rate — folding it in would bias every estimate the same way with nothing on screen
// to explain it. And with no history there is no rate: the note abstains rather than inventing a figure that
// would read exactly like a measurement standing next to a real budget.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  estimateBudgetCost,
  budgetCostNote,
  budgetExceedsClock,
  extendedBudgetPrice,
  recordUsageLedger,
  readUsageLedger,
  buildRunCostLine
} from "../scripts/lib/cost.mjs";
import { resolveStateDir } from "../scripts/lib/state.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const LEDGER = { stepped_runs: 14, stepped_iterations: 412, stepped_cost_usd: 1.83 };
const usageFor = (promptTokens) => ({ prompt_tokens: promptTokens, completion_tokens: 500, total_tokens: promptTokens + 500 });

test("the estimate is the workspace's own rate times the budget", () => {
  const e = estimateBudgetCost(271, LEDGER);
  assert.equal(e.iterations, 412);
  assert.equal(e.runs, 14);
  assert.ok(Math.abs(e.perStep - 1.83 / 412) < 1e-12, "rate is spend / steps, not a constant");
  assert.ok(Math.abs(e.total - (1.83 / 412) * 271) < 1e-12);
});

test("no history, no rate — it abstains instead of printing a number", () => {
  assert.equal(estimateBudgetCost(271, { stepped_runs: 0, stepped_iterations: 0, stepped_cost_usd: 0 }), null);
  assert.equal(estimateBudgetCost(271, {}), null, "an old ledger without the fields is absent history, not zero cost");
  assert.equal(estimateBudgetCost(271, null), null);
  assert.equal(estimateBudgetCost(0, LEDGER), null, "a zero budget has nothing to price");
  assert.equal(estimateBudgetCost(-5, LEDGER), null);
});

test("the note states the basis and refuses to call itself a forecast", () => {
  return withTempWorkspace((cwd) => {
    recordUsageLedger(cwd, usageFor(200_000), 1.83, { iterations: 412 });
    // 13 more stepped runs so the printed run count is the ledger's, not a guess.
    for (let i = 0; i < 13; i += 1) recordUsageLedger(cwd, usageFor(1000), 0, { iterations: 0 });

    const note = budgetCostNote(cwd, 271);
    assert.match(note, /if it uses the whole budget/, "a budget is a cap — the wording must not promise a forecast");
    assert.match(note, /a budget is a cap, not a forecast/);
    assert.match(note, /\/step/, "the rate is shown, not just the product");
    assert.match(note, /over 412 steps/, "…and the basis it came from");
    assert.match(note, /^≈\$/);
  });
});

test("the note is silent on a workspace with no stepped history", () => {
  return withTempWorkspace((cwd) => {
    assert.equal(budgetCostNote(cwd, 271), null, "first run: nothing to price against");
    recordUsageLedger(cwd, usageFor(50_000), 0.4, { iterations: 0 }); // a review only
    assert.equal(budgetCostNote(cwd, 271), null, "a review is still not a basis for a per-step rate");
  });
});

// The separation that keeps the rate honest.
test("a review contributes to the totals and NOT to the per-step rate", () => {
  return withTempWorkspace((cwd) => {
    recordUsageLedger(cwd, usageFor(100_000), 1.0, { iterations: 100 }); // a task: $0.01/step
    const beforeReview = estimateBudgetCost(10, readUsageLedger(cwd));
    assert.ok(Math.abs(beforeReview.perStep - 0.01) < 1e-12);

    recordUsageLedger(cwd, usageFor(200_000), 5.0, { iterations: 0 }); // an expensive review
    const led = readUsageLedger(cwd);
    assert.equal(led.runs, 2, "both runs count toward the workspace total");
    assert.equal(led.cost_usd, 6.0);
    assert.equal(led.stepped_runs, 1, "…but only the stepped one sets the rate");
    assert.equal(led.stepped_cost_usd, 1.0);
    const afterReview = estimateBudgetCost(10, led);
    assert.ok(Math.abs(afterReview.perStep - 0.01) < 1e-12, "the review did not move the per-step rate");
  });
});

test("buildRunCostLine records the step count it is given, and reviews pass none", () => {
  return withTempWorkspace((cwd) => {
    buildRunCostLine(cwd, usageFor(100_000), { iterations: 45 });
    let led = readUsageLedger(cwd);
    assert.equal(led.stepped_runs, 1);
    assert.equal(led.stepped_iterations, 45);
    assert.ok(led.stepped_cost_usd > 0, "a stepped run carries its cost into the rate");

    buildRunCostLine(cwd, usageFor(100_000)); // the review call shape: no iterations argument at all
    led = readUsageLedger(cwd);
    assert.equal(led.runs, 2);
    assert.equal(led.stepped_runs, 1, "the review left the rate alone");
    assert.equal(led.stepped_iterations, 45);
  });
});

test("the extension form is compact, priced on the EXTRA steps, and empty without a basis", () => {
  return withTempWorkspace((cwd) => {
    assert.equal(extendedBudgetPrice(cwd, 15), "", "concatenable: no basis yields no text, not 'undefined'");
    recordUsageLedger(cwd, usageFor(100_000), 1.0, { iterations: 100 }); // $0.01/step

    const s = extendedBudgetPrice(cwd, 15);
    assert.match(s, /^ \(≈\$0\.150 for the extra 15 steps, est\.\)$/, "15 × $0.01, in the inline form");
    // It must survive blind concatenation onto the emit — that is why it returns "" rather than null.
    assert.equal(`Edits in progress — extending budget to 45 iterations${extendedBudgetPrice(cwd, 15)}.`.endsWith("steps, est.)."), true);
  });
});

// ── the budget vs the clock ─────────────────────────────────────────────────────────────────────────────────
// The field case, reproduced from its own log: the engine announced a 271-step budget and a 60-minute wall
// clock in the same breath, then stopped the run at step 105 — 39% of what it had just granted. Both ceilings
// were defensible alone; together they promised a budget the clock forbade.
test("a budget the clock cannot cover is named, with the step count that IS reachable", () => {
  const led = { stepped_iterations: 105, stepped_ms: 3_600_000 }; // the measured pace: 105 steps in an hour
  const clash = budgetExceedsClock(271, 3_600_000, led);
  assert.ok(clash, "271 steps at 34s/step cannot fit an hour");
  assert.equal(clash.reachableSteps, 105, "…and the reachable count is exactly where the real run died");
  assert.ok(clash.projectedMs > 9_000_000, "≈2h35m projected");
  assert.equal(clash.clockMs, 3_600_000);
});

test("a budget that fits says nothing — a warning on the ordinary case is noise", () => {
  const led = { stepped_iterations: 105, stepped_ms: 3_600_000 };
  assert.equal(budgetExceedsClock(50, 3_600_000, led), null);
  assert.equal(budgetExceedsClock(105, 3_600_000, led), null, "exactly reachable is not a clash");
});

test("no pace, no clock, no budget — it abstains rather than guessing at any of them", () => {
  const led = { stepped_iterations: 105, stepped_ms: 3_600_000 };
  assert.equal(budgetExceedsClock(271, 3_600_000, { stepped_iterations: 0, stepped_ms: 0 }), null, "no history");
  assert.equal(budgetExceedsClock(271, 3_600_000, {}), null, "an older ledger is absent history, not zero time");
  assert.equal(budgetExceedsClock(271, 0, led), null, "a disabled clock cannot be exceeded");
  assert.equal(budgetExceedsClock(0, 3_600_000, led), null);
  assert.equal(budgetExceedsClock(271, -1, led), null);
});

test("the clock compared against is whatever REMAINS, so a resumed segment is judged honestly", () => {
  const led = { stepped_iterations: 105, stepped_ms: 3_600_000 }; // 34s/step
  // Four minutes left and a 30-step budget: ~7 steps are reachable, and the run should be told so.
  const clash = budgetExceedsClock(30, 240_000, led);
  assert.ok(clash);
  assert.equal(clash.reachableSteps, 7);
});

test("wall time is recorded per stepped run, and a review contributes none", () => {
  return withTempWorkspace((cwd) => {
    recordUsageLedger(cwd, usageFor(100_000), 1.0, { iterations: 100, elapsedMs: 600_000 });
    let led = readUsageLedger(cwd);
    assert.equal(led.stepped_ms, 600_000);
    assert.equal(led.stepped_iterations, 100);

    recordUsageLedger(cwd, usageFor(50_000), 0.5, { iterations: 0, elapsedMs: 300_000 }); // a review
    led = readUsageLedger(cwd);
    assert.equal(led.stepped_ms, 600_000, "a review's minutes do not move the per-step pace either");
    assert.equal(led.runs, 2);
  });
});

test("buildRunCostLine carries the elapsed time into the ledger", () => {
  return withTempWorkspace((cwd) => {
    buildRunCostLine(cwd, usageFor(100_000), { iterations: 45, elapsedMs: 900_000 });
    const led = readUsageLedger(cwd);
    assert.equal(led.stepped_ms, 900_000);
    assert.ok(budgetExceedsClock(271, 600_000, led), "and the next run can be warned from it");
  });
});

test("the ledger keeps working for a file written before these fields existed", () => {
  return withTempWorkspace((cwd) => {
    // Ask the code where the ledger lives rather than re-deriving the path here — a test that duplicates the
    // locator can pass against a file nothing reads.
    const dir = resolveStateDir(cwd);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "usage-ledger.json"), JSON.stringify({ runs: 9, cost_usd: 2.5 }), "utf8");

    const led = readUsageLedger(cwd);
    assert.equal(led.runs, 9, "the old fields survive");
    assert.equal(led.stepped_iterations, 0, "the new ones default to absent");
    assert.equal(budgetCostNote(cwd, 100), null, "and absent history abstains rather than dividing by zero");

    recordUsageLedger(cwd, usageFor(1000), 0.5, { iterations: 50 });
    assert.equal(readUsageLedger(cwd).runs, 10, "an old ledger still accumulates");
    assert.ok(budgetCostNote(cwd, 100), "…and starts pricing once a stepped run lands in it");
  });
});
