// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  classifyByKeywords, recommendFromTask, recommendFromAnswers, validateRecommendation,
  formatRecommendationShell, INTERVIEW_QUESTIONS
} from "../scripts/lib/config-advisor.mjs";

// FEEDBACK (feature — auto-config): the advisor picks a small sensible flag set for a task. These pin the
// classification, the conservative autonomous recommendation, the interview mapping, and that EVERY recommendation
// is a valid catalog flag.
test("classifyByKeywords: maps task text to kind/rigor/size", () => {
  assert.equal(classifyByKeywords("fix the crash when loading a save").kind, "bugfix");
  assert.equal(classifyByKeywords("add unit tests for the parser").kind, "tests");
  assert.equal(classifyByKeywords("optimize the render loop, it's too slow").kind, "optimize");
  assert.equal(classifyByKeywords("implement a nutrition system").kind, "feature");
  assert.equal(classifyByKeywords("review this module for security issues").kind, "review");
  assert.equal(classifyByKeywords("explain how the gate loop works").kind, "explain");
  assert.equal(classifyByKeywords("reproduce the failing test then fix it").kind, "reproduce");

  assert.equal(classifyByKeywords("carefully fix this critical production bug").rigor, "max");
  assert.equal(classifyByKeywords("quick prototype, just a scratch draft").rigor, "fast");
  assert.equal(classifyByKeywords("add a helper").rigor, "balanced");

  assert.equal(classifyByKeywords("refactor auth across the codebase, many files").size, "large");
  assert.equal(classifyByKeywords("tweak one function").size, "normal");
});

test("recommendFromTask: sets the methodology from the kind", () => {
  assert.equal(recommendFromTask("fix the login bug").flags.RECKON_METHOD, "bugfix");
  assert.equal(recommendFromTask("add tests for X").flags.RECKON_METHOD, "tdd");
  assert.equal(recommendFromTask("optimize the hot path").flags.RECKON_METHOD, "optimize");
  assert.equal(recommendFromTask("build a feature").flags.RECKON_METHOD, undefined, "a plain feature gets no method directive");
});

test("recommendFromTask: high rigor adds cheap quality checks, and is conservative — never N×-compute", () => {
  const rec = recommendFromTask("carefully fix this critical bug, no regressions");
  assert.equal(rec.flags.RECKON_METHOD, "bugfix");
  assert.equal(rec.flags.RECKON_MUTATION_CHECK, "on", "mutation-check for a high-rigor task");
  assert.equal(rec.flags.RECKON_LUCKY_PASS_CHECK, "1", "lucky-pass probe for a high-rigor bugfix");
  assert.equal(rec.flags.RECKON_SAMPLES, undefined, "autonomous mode NEVER enables best-of-N (N× cost) on its own");
  assert.equal(rec.flags.RECKON_EVOLVE, undefined, "…nor evolution");
  assert.equal(rec.flags.RECKON_DIVERSE_TESTS, "1", "an independent test author for a high-rigor write/fix");
  assert.equal(rec.flags.RECKON_METAMORPHIC, "spec", "the cheap metamorphic-relations directive for a high-rigor write/fix");
  assert.equal(rec.flags.RECKON_DIAGNOSTICS, "1", "ground-truth typecheck/lint on changed files for a high-rigor write/fix");
  assert.equal(rec.flags.RECKON_SMOKE, "on", "headless runtime smoke on changed JS for a high-rigor write/fix");
  assert.equal(rec.flags.RECKON_DEEP_REASON, "1", "deep-reason stall fallback for a high-rigor write task");
});

test("recommendFromTask: SMOKE is write-verifiable-scoped; DEEP_REASON is any-write; neither on a read-only review", () => {
  // a read-only review at max rigor gets neither the runtime smoke (nothing to load) nor deep-reason (no write run)
  const roReview = recommendFromTask("carefully review this critical module for bugs");
  assert.equal(roReview.flags.RECKON_SMOKE, undefined);
  assert.equal(roReview.flags.RECKON_DEEP_REASON, undefined);
  // a high-rigor optimize is a write task → deep-reason yes, but SMOKE is scoped to feature/bugfix/reproduce/tests
  const opt = recommendFromTask("optimize the hot path, must be correct");
  assert.equal(opt.flags.RECKON_DEEP_REASON, "1");
  assert.equal(opt.flags.RECKON_SMOKE, undefined, "SMOKE is scoped to build/fix kinds, not optimize");
  // balanced rigor → neither (reserved for max)
  assert.equal(recommendFromTask("fix a small bug").flags.RECKON_SMOKE, undefined);
  assert.equal(recommendFromTask("fix a small bug").flags.RECKON_DEEP_REASON, undefined);
});

test("recommendFromTask: diverse test-gen only for high-rigor WRITE-verifiable kinds", () => {
  // high-rigor feature → diverse tests recommended
  assert.equal(recommendFromTask("build this feature carefully, must be correct").flags.RECKON_DIVERSE_TESTS, "1");
  // high-rigor but READ-ONLY kind (review / explain) → NOT recommended (nothing to run tests / diagnostics against)
  const roReview = recommendFromTask("carefully review this critical module for bugs");
  assert.equal(roReview.flags.RECKON_DIVERSE_TESTS, undefined);
  assert.equal(roReview.flags.RECKON_METAMORPHIC, undefined);
  assert.equal(roReview.flags.RECKON_DIAGNOSTICS, undefined, "no write-scoped checks on a read-only review");
  assert.equal(recommendFromTask("explain carefully how this production auth flow works").flags.RECKON_DIVERSE_TESTS, undefined);
  // balanced rigor → not recommended (it costs a model call; reserved for max rigor)
  assert.equal(recommendFromTask("add a small helper").flags.RECKON_DIVERSE_TESTS, undefined);
});

test("recommendFromTask: read-only analysis/review kinds raise RECKON_RO_EFFORT (ground claims by reasoning deeply)", () => {
  // architect-test §2 P1: terse read-only briefs run thinking-off at the `low` default and hallucinate; high effort
  // forces deep reasoning + search to ground claims.
  assert.equal(recommendFromTask("review this module for bugs").flags.RECKON_RO_EFFORT, "high");
  assert.equal(recommendFromTask("explain how the gate loop works").flags.RECKON_RO_EFFORT, "high");
  // a WRITE kind does not get RO_EFFORT (it's inert on writes)
  assert.equal(recommendFromTask("fix the login bug").flags.RECKON_RO_EFFORT, undefined);
  assert.equal(recommendFromTask("build a feature").flags.RECKON_RO_EFFORT, undefined);
});

test("recommendFromTask: a large/multi-module task recommends boomerang sub-tasks", () => {
  const rec = recommendFromTask("refactor the event system across the whole codebase");
  assert.equal(rec.flags.RECKON_SUBTASKS, "3");
});

// FEEDBACK (tester v2.52 B2): RECKON_JUDGES is inert without best-of-N (no passer pool), so it must ride WITH the
// samples choice, never with the rigor tier alone — else the recommendation is a silent no-op.
test("recommendFromAnswers: judges pair with best-of-N, not the rigor tier (no inert judges)", () => {
  const single = recommendFromAnswers({ rigor: "max", compute: "single" });
  assert.equal(single.flags.RECKON_JUDGES, undefined, "max rigor alone never sets an inert RECKON_JUDGES");
  assert.equal(single.flags.RECKON_MUTATION_CHECK, "on", "…the other max-rigor checks still apply");
  const bestOf = recommendFromAnswers({ compute: "best-of-3" });
  assert.equal(bestOf.flags.RECKON_SAMPLES, "3");
  assert.equal(bestOf.flags.RECKON_JUDGES, "3", "judges ride with best-of-N, where the panel actually runs");
});

test("recommendFromAnswers: maps interview answers to the union of their flags", () => {
  const rec = recommendFromAnswers({ kind: "bugfix", rigor: "max", compute: "best-of-3", tests: "optional" });
  assert.equal(rec.flags.RECKON_METHOD, "bugfix");
  assert.equal(rec.flags.RECKON_MUTATION_CHECK, "on");
  assert.equal(rec.flags.RECKON_JUDGES, "3", "judges ride with the best-of-3 compute choice");
  assert.equal(rec.flags.RECKON_DIVERSE_TESTS, "1", "max rigor includes the independent test author");
  assert.equal(rec.flags.RECKON_METAMORPHIC, "spec", "max rigor includes the metamorphic-relations directive");
  assert.equal(rec.flags.RECKON_SAMPLES, "3", "best-of-3 chosen explicitly via the compute question");
  assert.equal(rec.flags.RECKON_ALLOW_MISSING_TESTS, "1");
  // an unknown / omitted answer contributes nothing
  assert.deepEqual(recommendFromAnswers({}).flags, {});
  assert.deepEqual(recommendFromAnswers({ kind: "nonsense" }).flags, {});
});

test("recommendFromAnswers: the read-only 'review' kind raises RO_EFFORT — parity with autonomous mode", () => {
  // autonomous recommendFromTask sets RO_EFFORT=high for a read-only review/explain; the interview must match so the
  // two paths don't diverge (the gap that existed after RO_EFFORT was added to autonomous in v2.62).
  assert.equal(recommendFromAnswers({ kind: "review" }).flags.RECKON_RO_EFFORT, "high");
  assert.equal(recommendFromTask("review this module for bugs").flags.RECKON_RO_EFFORT, "high", "autonomous side unchanged");
  // a write kind gets no RO_EFFORT from the interview either
  assert.equal(recommendFromAnswers({ kind: "feature" }).flags.RECKON_RO_EFFORT, undefined);
});

test("every recommendation the advisor can emit is a valid catalog flag", () => {
  // autonomous over a spread of task shapes
  const tasks = [
    "fix the critical bug carefully", "add tests for the parser", "optimize the slow loop",
    "research the canonical algorithm from the paper", "refactor across the whole codebase", "build a feature"
  ];
  for (const t of tasks) assert.deepEqual(validateRecommendation(recommendFromTask(t).flags), [], `autonomous rec for "${t}" must be catalog-valid`);
  // every interview option's flags
  for (const q of INTERVIEW_QUESTIONS) {
    for (const opt of q.options) {
      assert.deepEqual(validateRecommendation(opt.flags), [], `interview ${q.id}=${opt.value} must be catalog-valid`);
    }
  }
});

test("formatRecommendationShell: rationale comments + export lines, and a defaults-fit message when empty", () => {
  const out = formatRecommendationShell(recommendFromTask("fix a bug carefully"));
  assert.match(out, /export RECKON_METHOD=bugfix/);
  assert.match(out, /# RECKON_METHOD=bugfix —/);
  assert.match(formatRecommendationShell(recommendFromTask("build a feature")), /No tuning recommended/);
});

// FEATURE (semantic classification, phase 2): the advisor consumes the semantic method as its KIND.
test("recommendFromTask: semantic method overrides the regex kind; regex stays the fallback", async () => {
  const { recommendFromTask } = await import("../scripts/lib/config-advisor.mjs");
  // A brief with no regex bugfix hints still classifies as bugfix when the semantics say so.
  const withSem = recommendFromTask("поведение виджета отличается от ожидаемого при повторном открытии", { method: "bugfix" });
  assert.equal(withSem.flags.RECKON_METHOD, "bugfix");
  // Without semantics the same brief keeps whatever the regex hints derive (no bugfix hint words).
  const withoutSem = recommendFromTask("поведение виджета отличается от ожидаемого при повторном открытии");
  assert.notEqual(withoutSem.flags.RECKON_METHOD, "bugfix");
  // A method with no advisor kind (ddd) leaves the regex classification untouched.
  const ddd = recommendFromTask("refactor the domain model boundaries", { method: "ddd" });
  assert.ok(!ddd.flags.RECKON_METHOD || ddd.flags.RECKON_METHOD !== "bugfix");
});
