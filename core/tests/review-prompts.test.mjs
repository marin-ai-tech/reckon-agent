// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  buildReviewSystemPrompt,
  buildReviewUserPrompt,
  parseStructuredOutput,
  buildReviewCoverageNote,
  appendCoverageNote,
  parseJudgeVerdict
} from "../scripts/lib/review-prompts.mjs";

// Extracted from the companion monolith; now unit-testable in isolation (they were previously internal).

test("parseStructuredOutput: parses JSON, strips ```json fences, reports errors, honors fallback", () => {
  assert.deepEqual(parseStructuredOutput('{"a":1}').parsed, { a: 1 });
  assert.deepEqual(parseStructuredOutput('```json\n{"a":2}\n```').parsed, { a: 2 });
  assert.deepEqual(parseStructuredOutput("```\n{\"a\":3}\n```").parsed, { a: 3 });
  const bad = parseStructuredOutput("not json");
  assert.equal(bad.parsed, null);
  assert.ok(bad.parseError);
  const empty = parseStructuredOutput("", { failureMessage: "nope", extra: 9 });
  assert.equal(empty.parsed, null);
  assert.equal(empty.parseError, "nope");
  assert.equal(empty.extra, 9, "fallback fields are spread through");
});

test("parseJudgeVerdict: JSON verdict, prose fallback, fail-open to not-refuted", () => {
  assert.deepEqual(parseJudgeVerdict('{"refuted":true,"reason":"wrong"}'), { refuted: true, reason: "wrong" });
  assert.equal(parseJudgeVerdict('prose {"refuted": false} more').refuted, false);
  assert.equal(parseJudgeVerdict('the finding is refuted: yes').refuted, true, "textual fallback");
  assert.equal(parseJudgeVerdict("garbage with no verdict").refuted, false, "fail-open: ambiguous never condemns");
  assert.equal(parseJudgeVerdict(null).refuted, false);
  assert.equal(parseJudgeVerdict('{"refuted":"1"}').refuted, true, "stringy truthy refuted");
});

test("coverage note: lists excluded files + diff omission, empty when full coverage; append formats section", () => {
  assert.equal(buildReviewCoverageNote({ excludedFiles: [], diffOmitted: false }), "");
  const note = buildReviewCoverageNote({ excludedFiles: [{ path: "big.py", reason: "too large" }], diffOmitted: true });
  assert.match(note, /big\.py — too large/);
  assert.match(note, /summary, not the full diff/);
  // append only when there's a note, under a "## Review coverage" heading
  assert.equal(appendCoverageNote("BODY", ""), "BODY");
  assert.match(appendCoverageNote("BODY\n", note), /BODY\n\n## Review coverage\n/);
});

test("prompt builders: include the target label and branch/context", () => {
  assert.match(buildReviewSystemPrompt({ label: "PR #7" }), /Target: PR #7\./);
  const u = buildReviewUserPrompt({ branch: "main", summary: "S", collectionGuidance: "G", content: "C" });
  assert.match(u, /Branch: main\./);
  assert.match(u, /Repository context:\nC/);
});

// Classical-fallacy checklists (inspired by EvilFreelancer/logika — Chelpanov's fallacy catalog): the
// review/judge surfaces name the specific reasoning failures of agent "done" claims, so critics catch
// "green ≠ solved" instead of relying on generic skepticism.
test("adversarial-review template carries the reasoning-fallacies section", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const core = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const adversarial = fs.readFileSync(path.join(core, "prompts", "adversarial-review.md"), "utf8");
  assert.match(adversarial, /<reasoning_fallacies>/);
  assert.match(adversarial, /affirming the consequent/);
  assert.match(adversarial, /hasty generalization/);
  assert.match(adversarial, /circular verification/);
  assert.match(adversarial, /ignoratio elenchi/);
  const stopGate = fs.readFileSync(path.join(core, "prompts", "stop-review-gate.md"), "utf8");
  assert.match(stopGate, /<reasoning_check>/);
  assert.match(stopGate, /affirming the consequent/);
  assert.match(stopGate, /not to BLOCK by itself/);
});
