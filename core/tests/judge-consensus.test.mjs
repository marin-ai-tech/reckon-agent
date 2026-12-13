// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { mergePanelReviews } from "../scripts/lib/review-panel.mjs";
import { debateSkipReason } from "../scripts/lib/review-debate.mjs";
const spot = { file: "src/a.js", line_start: 10, line_end: 12, title: "Unchecked input", body: "Evidence", severity: "high", confidence: 0.8 };
const critic = (model, lens = "correctness") => ({ model, lens, review: { verdict: "needs-attention", summary: "s", findings: [spot], next_steps: [] } });

test("aliases and repeated lenses do not manufacture independent consensus", () => {
  const merged = mergePanelReviews([critic("pro"), critic("deepseek-v4-pro", "security")]);
  assert.equal(merged.stats.consensus, 1, "legacy lens overlap remains compatible");
  assert.equal(merged.stats.crossModelConsensus, 0);
  assert.equal(merged.stats.crossLensOverlaps, 1);
  assert.deepEqual(merged.stats.models, ["deepseek-v4-pro"]);
  assert.doesNotMatch(merged.review.findings[0].body, /CONFIRMED INDEPENDENTLY/);
});

test("missing model metadata preserves overlap while reporting zero independent consensus", () => {
  const merged = mergePanelReviews([critic(undefined), critic(null, "security")]);
  assert.equal(merged.stats.consensus, 1, "legacy lens overlap remains compatible");
  assert.equal(merged.stats.crossLensOverlaps, 1);
  assert.equal(merged.stats.crossModelConsensus, 0);
  assert.deepEqual(merged.stats.models, []);
});

test("two models on one lens retain distinct author addresses and count both critics", () => {
  const merged = mergePanelReviews([critic("deepseek-v4-pro"), critic("other-model")]);
  assert.equal(merged.stats.consensus, 0, "one lens has no legacy overlap");
  assert.equal(merged.stats.crossModelConsensus, 1);
  assert.equal(merged.authors[0].length, 2);
  assert.equal(new Set(merged.authors[0]).size, 2);
  assert.match(merged.review.findings[0].body, /flagged by 2\/2 critics/);
  assert.equal(merged.stats.crossLensOverlaps, 0);
});

test("a debate cannot treat an alias of the critic or defender as another model", () => {
  assert.match(debateSkipReason({ debate: { judge: { model: "pro" } }, criticModels: ["deepseek-v4-pro"], defenderModel: "flash" }), /same model as the critic/);
  assert.match(debateSkipReason({ debate: { judge: { model: "chat" } }, criticModels: ["other"], defenderModel: "flash" }), /same model as the defender/);
  assert.equal(debateSkipReason({ debate: { judge: { model: "other" } }, criticModels: ["pro"], defenderModel: "flash" }), null);
});
