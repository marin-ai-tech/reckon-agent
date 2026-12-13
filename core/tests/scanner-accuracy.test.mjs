// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM waku-agent (`evals/judge/test_retrieval_gate_accuracy.py`): score a heuristic against a hand-labelled
// corpus and report COST-WEIGHTED accuracy — `1 - incurred/worst` — because a miss and a false alarm do not cost the
// same thing. Their gate weights a missed retrieval 4× a needless one and says why; the weight IS the design
// decision.
//
// What this adds over `scanner-precision.test.mjs` (which stays: it proves silence over our whole real tree, a
// property no per-case corpus can): both polarities, per-scanner weights argued from what the mistake costs an
// operator, and a number a change has to keep. Field reports become labelled cases here instead of being argued
// once and forgotten.
import test from "node:test";
import assert from "node:assert/strict";

import { CASES, RUNNERS, SCANNER_COSTS } from "./scanner-corpus.mjs";

/**
 * Cost-weighted accuracy over labelled outcomes. `worst` is the cost of getting EVERY case wrong, so the score is
 * 1 for a perfect run, 0 for a completely wrong one — and a single miss on an FN-heavy scanner moves it far more
 * than a single false alarm, which is the entire point.
 */
export function scoreOutcomes(outcomes, { fn: fnCost, fp: fpCost }) {
  let tp = 0;
  let tn = 0;
  let fp = 0;
  let fn = 0;
  for (const o of outcomes) {
    if (o.expect && o.fired) tp += 1;
    else if (o.expect && !o.fired) fn += 1;
    else if (!o.expect && o.fired) fp += 1;
    else tn += 1;
  }
  const incurred = fn * fnCost + fp * fpCost;
  const worst = (tp + fn) * fnCost + (tn + fp) * fpCost;
  return {
    tp,
    tn,
    fp,
    fn,
    incurred,
    worst,
    accuracy: worst === 0 ? 1 : Number((1 - incurred / worst).toFixed(4))
  };
}

test("scoreOutcomes: the weight decides how much a mistake moves the number", () => {
  const heavy = { fn: 4, fp: 1 };
  const perfect = [{ expect: true, fired: true }, { expect: false, fired: false }];
  assert.equal(scoreOutcomes(perfect, heavy).accuracy, 1);
  // Same single mistake, opposite direction: on an FN-heavy scanner the miss costs 4× the false alarm.
  const oneMiss = scoreOutcomes([{ expect: true, fired: false }, { expect: false, fired: false }], heavy);
  const oneFalseAlarm = scoreOutcomes([{ expect: true, fired: true }, { expect: false, fired: true }], heavy);
  assert.equal(oneMiss.incurred, 4);
  assert.equal(oneFalseAlarm.incurred, 1);
  assert.ok(oneMiss.accuracy < oneFalseAlarm.accuracy, "a miss must hurt more where a miss costs more");
  // Everything wrong is 0, by construction.
  assert.equal(scoreOutcomes([{ expect: true, fired: false }, { expect: false, fired: true }], heavy).accuracy, 0);
  assert.equal(scoreOutcomes([], heavy).accuracy, 1, "an empty corpus cannot fail a scanner");
});

test("the labelled corpus is well-formed (a corpus nobody can trust proves nothing)", () => {
  assert.ok(CASES.length >= 18, "enough cases to be worth a number");
  const ids = new Set();
  for (const c of CASES) {
    assert.ok(!ids.has(c.id), `duplicate case id: ${c.id}`);
    ids.add(c.id);
    assert.ok(RUNNERS[c.scanner], `case ${c.id} names an unknown scanner`);
    assert.ok(SCANNER_COSTS[c.scanner], `scanner ${c.scanner} has no cost model`);
    assert.equal(typeof c.expect, "boolean", `case ${c.id} must be labelled`);
    assert.ok(String(c.why ?? "").length > 30, `case ${c.id} must say WHY that label is right`);
  }
  // Both polarities for every scanner — a one-sided corpus measures nothing (that was the old precision guard's
  // limit: silence proved, recall unproven).
  for (const scanner of Object.keys(SCANNER_COSTS)) {
    const mine = CASES.filter((c) => c.scanner === scanner);
    assert.ok(mine.some((c) => c.expect), `${scanner}: no should-fire case`);
    assert.ok(mine.some((c) => !c.expect), `${scanner}: no should-stay-silent case`);
  }
});

test("cost-weighted accuracy: every scanner holds its threshold", () => {
  const rows = [];
  for (const [scanner, cost] of Object.entries(SCANNER_COSTS)) {
    const outcomes = CASES.filter((c) => c.scanner === scanner).map((c) => ({
      id: c.id,
      expect: c.expect,
      knownMiss: Boolean(c.knownMiss),
      fired: RUNNERS[scanner](c.input)
    }));
    const score = scoreOutcomes(outcomes, cost);
    rows.push({ scanner, ...score, threshold: cost.threshold, weights: `fn ${cost.fn} : fp ${cost.fp}` });

    // An UNEXPECTED wrong answer is a bug; a case marked knownMiss is accepted debt that the score already pays
    // for. Naming the case in the failure keeps a regression from hiding behind an aggregate.
    for (const o of outcomes) {
      if (o.expect === o.fired || o.knownMiss) continue;
      assert.fail(
        `${o.id}: expected the scanner to ${o.expect ? "FIRE" : "STAY SILENT"} and it did the opposite. ` +
          "If this is a deliberate trade, label the case `knownMiss: true` with the reason — do not delete it."
      );
    }
    assert.ok(
      score.accuracy >= cost.threshold,
      `${scanner}: cost-weighted accuracy ${score.accuracy} < ${cost.threshold} (fp ${score.fp}, fn ${score.fn}, weights ${cost.fn}:${cost.fp})`
    );
  }
  // Printed so a change to a scanner shows its cost in the test output, not only in a red assertion.
  console.log(
    `\n  scanner accuracy (cost-weighted, corpus of ${CASES.length} labelled cases)\n` +
      rows
        .map((r) => `  ${r.scanner.padEnd(20)} ${String(r.accuracy).padEnd(8)} (${r.weights}; tp ${r.tp} tn ${r.tn} fp ${r.fp} fn ${r.fn}, floor ${r.threshold})`)
        .join("\n")
  );
});

test("known misses are declared, not silent — each one names what closing it would take", () => {
  const known = CASES.filter((c) => c.knownMiss);
  for (const c of known) {
    const fired = RUNNERS[c.scanner](c.input);
    assert.equal(fired, !c.expect, `${c.id} is marked knownMiss but now behaves correctly — drop the marker and raise the threshold`);
    assert.match(c.why, /ACCEPTED MISS/, `${c.id}: a known miss must say so in plain words`);
  }
  // The debt is small and visible; if this ever grows, the corpus is being used to excuse a scanner instead of
  // measuring it.
  assert.ok(known.length <= 3, `too much accepted debt (${known.length} known misses) — fix one before adding another`);
});
