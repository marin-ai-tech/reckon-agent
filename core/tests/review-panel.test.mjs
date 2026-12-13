// SPDX-License-Identifier: AGPL-3.0-or-later
// Adversarial critic panel (hyperresearch-inspired): N lens-scoped critics merged into one deduplicated
// report — overlap collapses, worst severity wins, cross-lens consensus is surfaced.
import test from "node:test";
import assert from "node:assert/strict";

import { resolveReviewPanel, mergePanelReviews, REVIEW_LENSES } from "../scripts/lib/review-panel.mjs";

function review(overrides = {}) {
  return { verdict: "approve", summary: "ok", findings: [], next_steps: [], ...overrides };
}

function finding(overrides = {}) {
  return {
    severity: "medium",
    title: "Issue",
    body: "body",
    file: "src/a.js",
    line_start: 10,
    line_end: 20,
    confidence: 0.5,
    recommendation: "",
    ...overrides
  };
}

test("resolveReviewPanel: off by default, clamps, 'on' means 3, 1 is not a panel", () => {
  assert.equal(resolveReviewPanel({}), 0);
  assert.equal(resolveReviewPanel({ RECKON_REVIEW_PANEL: "off" }), 0);
  assert.equal(resolveReviewPanel({ RECKON_REVIEW_PANEL: "1" }), 0);
  assert.equal(resolveReviewPanel({ RECKON_REVIEW_PANEL: "on" }), 3);
  assert.equal(resolveReviewPanel({ RECKON_REVIEW_PANEL: "2" }), 2);
  assert.equal(resolveReviewPanel({ RECKON_REVIEW_PANEL: "99" }), REVIEW_LENSES.length);
  assert.equal(resolveReviewPanel({ RECKON_REVIEW_PANEL: "garbage" }), 0);
});

test("mergePanelReviews: overlapping findings collapse — worst severity, best confidence, consensus note", () => {
  const { review: merged, stats } = mergePanelReviews([
    { lens: "correctness", review: review({ findings: [finding({ severity: "medium", confidence: 0.5, body: "short" })] }) },
    {
      lens: "security",
      review: review({
        verdict: "needs-attention",
        findings: [finding({ severity: "critical", confidence: 0.9, line_start: 15, line_end: 25, body: "a much longer explanation of the issue" })]
      })
    }
  ]);
  assert.equal(merged.findings.length, 1, "overlapping ranges merged");
  const f = merged.findings[0];
  assert.equal(f.severity, "critical", "worst severity wins");
  assert.equal(f.confidence, 0.9, "best confidence wins");
  assert.equal(f.line_start, 10);
  assert.equal(f.line_end, 25, "range widened to the union");
  assert.match(f.body, /much longer explanation/);
  // v3.45.0: this fixture was ALREADY a case of two critics disagreeing about their own certainty (0.50 vs
  // 0.90) and the merge flattening it to the winner. The headline still takes the highest claim; the spread
  // now rides along instead of disappearing.
  assert.match(f.body, /\[panel: flagged by 2\/2 critics — correctness, security; self-rated 0\.50 \/ 0\.90\]/);
  assert.equal(merged.verdict, "needs-attention", "any needs-attention wins");
  // v3.190.0: keep the original external diagnostic contract and separately assert no invented independence.
  assert.equal(stats.consensus, 1, "legacy raw-lens overlap remains compatible");
  assert.equal(stats.crossModelConsensus, 0, "no recorded models means no independent agreement");
  assert.equal(stats.crossLensOverlaps, 1, "cross-lens overlap remains observable");
});

test("mergePanelReviews: distinct findings stay separate; same-title different-lines also merges", () => {
  const { review: merged } = mergePanelReviews([
    { lens: "correctness", review: review({ findings: [finding({ title: "Race in init", line_start: 5, line_end: 6 })] }) },
    { lens: "regressions", review: review({ findings: [finding({ title: "Race in init", line_start: 300, line_end: 301 })] }) },
    { lens: "tests", review: review({ findings: [finding({ title: "Other file", file: "src/b.js" })] }) }
  ]);
  assert.equal(merged.findings.length, 2, "same title merges, different file stays");
});

test("mergePanelReviews: summary names the lenses; next_steps dedupe case-insensitively", () => {
  const { review: merged } = mergePanelReviews([
    { lens: "correctness", review: review({ summary: "looks fine", next_steps: ["Run the suite"] }) },
    { lens: "security", review: review({ summary: "no injection found", next_steps: ["run the suite", "Rotate the key"] }) }
  ]);
  assert.match(merged.summary, /Critic panel \(2 critics: correctness, security\)/);
  // v3.46.0: no model was recorded for these critics, so the summary must not claim to know whose they were.
  assert.ok(!merged.summary.includes("same model"), "an unrecorded provenance is not a claim about provenance");
  assert.match(merged.summary, /\[security\] no injection found/);
  assert.deepEqual(merged.next_steps, ["Run the suite", "Rotate the key"]);
});

test("mergePanelReviews: null/failed critics are ignored; empty panel yields an empty approve", () => {
  const { review: merged, stats } = mergePanelReviews([{ lens: "correctness", review: null }]);
  assert.equal(stats.critics, 0);
  assert.equal(merged.verdict, "approve");
  assert.deepEqual(merged.findings, []);
});

test("REVIEW_LENSES: five distinct lens keys in value order", () => {
  assert.deepEqual(
    REVIEW_LENSES.map((l) => l.key),
    ["correctness", "security", "regressions", "tests", "logic"]
  );
});

test("logic lens (logika-inspired): targets formal-logic defects, not style", () => {
  const logic = REVIEW_LENSES.find((l) => l.key === "logic");
  assert.match(logic.directive, /De Morgan/);
  assert.match(logic.directive, /tautological/);
  assert.match(logic.directive, /some-vs-every|quantifier/i);
  assert.match(logic.directive, /unreachable branches/i);
  assert.match(logic.directive, /Ignore style/);
});
