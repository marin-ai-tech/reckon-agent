// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator question): "can we drop the Cyrillic patterns and rely on semantics — the model
// understands Russian anyway?"
//
// The answer turned out not to be an architectural argument but a missing measurement. The brief-level signals
// are each an OR of two independent voters — a cheap LLM classification that is deliberately conservative (its
// own prompt says "use null when unsure, never guess") and a bilingual regex the config catalogue calls "the
// fallback and the enforcement floor". So the real question is whether the floor still decides anything the
// classifier does not, and whether that matters more on a Cyrillic brief, where an English-only pattern would
// silently not fire at all.
//
// This records the answer per run instead of arguing about it. Behaviour is unchanged by construction: the
// recorder returns the same OR the call sites computed before.
import test from "node:test";
import assert from "node:assert/strict";

import {
  briefHasCyrillic,
  createDecisionLog,
  recordDecision,
  decisionSourceSummary,
  decisionSourceNote
} from "../scripts/lib/decision-source.mjs";

test("recordDecision returns the same OR the call sites computed before — behaviour is unchanged", () => {
  const log = createDecisionLog("add tests");
  assert.equal(recordDecision(log, "a", { semantic: true, regex: false }), true);
  assert.equal(recordDecision(log, "b", { semantic: false, regex: true }), true);
  assert.equal(recordDecision(log, "c", { semantic: true, regex: true }), true);
  assert.equal(recordDecision(log, "d", { semantic: false, regex: false }), false);
  // Defaults matter: a call site that passes only one voter must not have the other read as true.
  assert.equal(recordDecision(log, "e", {}), false);
  assert.equal(recordDecision(null, "f", { semantic: true }), true, "an absent log must not change the answer");
});

test("the four sources are distinguished — `regex-floor` is the one that justifies keeping the floor", () => {
  const log = createDecisionLog("сделай красивее");
  recordDecision(log, "openEnded", { semantic: false, regex: true });
  recordDecision(log, "liveAcceptance", { semantic: true, regex: false });
  recordDecision(log, "integrationProne", { semantic: true, regex: true });
  recordDecision(log, "wantsTests", { semantic: false, regex: false });

  const summary = decisionSourceSummary(log);
  assert.deepEqual(summary.decisions, {
    openEnded: "regex-floor",
    liveAcceptance: "semantic",
    integrationProne: "both",
    wantsTests: "neither"
  });
  assert.deepEqual(summary.counts, { both: 1, semantic: 1, "regex-floor": 1, neither: 1 });
});

test("the brief's script is recorded, because the question is specifically about Cyrillic briefs", () => {
  assert.equal(briefHasCyrillic("сделай красивее и живее"), true);
  assert.equal(briefHasCyrillic("add a retry to the python client"), false);
  assert.equal(briefHasCyrillic("fix утилиту"), true, "a mixed brief counts as Cyrillic");
  assert.equal(briefHasCyrillic(""), false);
  assert.equal(briefHasCyrillic(null), false);

  assert.equal(createDecisionLog("почини баг").cyrillic, true);
  assert.equal(createDecisionLog("fix the bug").cyrillic, false);
  // Without this field the counts cannot answer the question that prompted them.
  assert.equal(decisionSourceSummary(createDecisionLog("почини баг")).cyrillic, true);
});

test("the note names the signals the floor decided ALONE — burying them in a total defeats the measurement", () => {
  const log = createDecisionLog("сделай красивее");
  recordDecision(log, "openEnded", { semantic: false, regex: true });
  recordDecision(log, "liveAcceptance", { semantic: true, regex: true });
  recordDecision(log, "integrationProne", { semantic: false, regex: false });

  const note = decisionSourceNote(log);
  assert.match(note, /Cyrillic brief/);
  assert.match(note, /openEnded=regex-floor/);
  assert.match(note, /liveAcceptance=both/);
  assert.equal(note.includes("integrationProne"), false, "a signal that did not fire is not attributed");
  assert.match(note, /The regex floor decided this alone: openEnded\./);

  // A Latin brief says so, so the two populations can be told apart in a sweep.
  const latin = createDecisionLog("make it prettier");
  recordDecision(latin, "openEnded", { semantic: true, regex: true });
  assert.match(decisionSourceNote(latin), /Latin brief/);

  // Nothing fired: no line at all, rather than a line reporting nothing.
  const quiet = createDecisionLog("rename the tray title");
  recordDecision(quiet, "openEnded", { semantic: false, regex: false });
  assert.equal(decisionSourceNote(quiet), "");
  assert.equal(decisionSourceNote(createDecisionLog("x")), "");
});

test("the recorder is total — a malformed log never breaks a run", () => {
  assert.deepEqual(decisionSourceSummary(null).counts, { both: 0, semantic: 0, "regex-floor": 0, neither: 0 });
  assert.deepEqual(decisionSourceSummary(undefined).decisions, {});
  assert.equal(decisionSourceNote(null), "");
  assert.equal(decisionSourceSummary({}).cyrillic, false);
});
