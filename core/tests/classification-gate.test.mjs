// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator): "users can write in ANY language — singling Russian out is not logical, the base is
// English. And if the brief could not be classified because the model was unavailable, the logical thing is to
// STOP so it can be run again later."
//
// The first half was measured. The same brief with no model in the loop: English 2/5, Russian 2/5, Spanish 0/5,
// German 0/5, Chinese 0/5, Japanese 0/5 — and nothing reported the zeros, so a run on a Chinese brief with the
// classifier down looked exactly like a run that had nothing to detect.
//
// The COVERAGE PROBE lives here rather than in a scratch file, because the gate's script list is a claim about
// what the patterns actually contain, and a claim about the code belongs in a test that fails when it stops
// being true.
import test from "node:test";
import assert from "node:assert/strict";

import { classificationGate, floorCanRead, scriptProfile, allowUnclassified } from "../scripts/lib/classification-gate.mjs";
import { taskIsOpenEnded, taskDemandsLiveAcceptance, taskInvolvesIntegration } from "../scripts/lib/methodology.mjs";
import { taskMentionsTests, taskScopesToOneBackend } from "../scripts/lib/test-hint.mjs";

const SIGNALS = [taskIsOpenEnded, taskDemandsLiveAcceptance, taskInvolvesIntegration, taskMentionsTests, (t) => taskScopesToOneBackend(t) != null];
const floorHits = (brief) =>
  SIGNALS.filter((fn) => {
    try {
      return fn(brief);
    } catch {
      return false;
    }
  }).length;

// The QA harness filed the Cyrillic omission as a bug (BLOCK 20 §AO1b), reasoning from a doc comment that
// said "the English regex floor". The behaviour was right — a Russian brief scores 2/5 on the floor, the same
// as English — and the DESCRIPTION was stale. This test is the invariant that ties the two together, so the
// coupling can never drift silently again: if the Russian alternatives are ever removed, this fails and points
// straight at the gate's script list.
test("the coverage claim the gate rests on: which languages the floor can actually read", () => {
  // If someone adds patterns for a language, or removes them, this is the test that notices — and the gate's
  // script list has to be corrected in the same change, or it will halt a brief the floor could have read.
  const covered = [
    ["English", "make the UI prettier and add tests, verify it live in the running app"],
    ["Russian", "сделай интерфейс красивее и добавь тесты, проверь вживую в запущенном приложении"]
  ];
  const uncovered = [
    ["Chinese", "让界面更漂亮并添加测试，在运行的应用中实时验证"],
    ["Japanese", "UIをより美しくしてテストを追加し、実行中のアプリでライブ検証する"]
  ];
  for (const [lang, brief] of covered) {
    assert.ok(floorHits(brief) > 0, `${lang}: the floor is expected to read this`);
    assert.equal(floorCanRead(brief).readable, true, `${lang}: and the gate must agree`);
  }
  for (const [lang, brief] of uncovered) {
    assert.equal(floorHits(brief), 0, `${lang}: the floor has no patterns for this`);
    assert.equal(floorCanRead(brief).readable, false, `${lang}: and the gate must agree`);
  }
});

test("a classified run always proceeds — the classifier reads any language", () => {
  for (const brief of ["make it prettier", "сделай красивее", "让界面更漂亮", "UIを美しく"]) {
    assert.equal(classificationGate({ semantics: { method: null }, taskText: brief, env: {} }).halt, false, brief);
  }
});

test("unclassified + a script with no patterns halts; unclassified + a readable script proceeds", () => {
  const halted = classificationGate({ semantics: null, taskText: "让界面更漂亮并添加测试", env: {} });
  assert.equal(halted.halt, true);
  assert.match(halted.message, /Stopped before starting/);
  // The message has to be actionable, and each exit has to be real.
  assert.match(halted.message, /Nothing has been changed and nothing has been spent/);
  assert.match(halted.message, /run the same command again once the model is reachable/);
  assert.match(halted.message, /re-state the brief in English/);
  assert.match(halted.message, /RECKON_ALLOW_UNCLASSIFIED=1/);
  // And it must say WHY, or the operator cannot tell this from a crash.
  assert.match(halted.message, /a script the fallback patterns do not cover/);
  // And it must name what they DO cover, or "re-state it" is not actionable. This is the clause whose earlier
  // wording ("the fallback patterns are English") led the QA harness to file the Cyrillic omission as a bug.
  assert.match(halted.message, /English or Russian/);

  for (const brief of ["make the UI prettier", "сделай интерфейс красивее", "haz la interfaz más bonita"]) {
    assert.equal(classificationGate({ semantics: null, taskText: brief, env: {} }).halt, false, brief);
  }
});

test("the override proceeds but SAYS what the run is giving up", () => {
  const g = classificationGate({ semantics: null, taskText: "让界面更漂亮", env: { RECKON_ALLOW_UNCLASSIFIED: "1" } });
  assert.equal(g.halt, false);
  assert.match(g.warn, /NO brief-level signal detection/);
  assert.match(g.warn, /RECKON_ALLOW_UNCLASSIFIED=1/);
  assert.equal(allowUnclassified({ RECKON_ALLOW_UNCLASSIFIED: "1" }), true);
  assert.equal(allowUnclassified({ RECKON_ALLOW_UNCLASSIFIED: "0" }), false);
  assert.equal(allowUnclassified({}), false);
});

test("a dominant share decides, so an English brief quoting a foreign string is not halted", () => {
  // A brief that is English prose with one CJK literal in it is an English brief; halting it would be a false
  // stop on exactly the kind of task an operator most often has.
  const mixed = "fix the parser so it handles the 名前 field correctly and add a test for it";
  assert.ok(scriptProfile(mixed).nonLatinShare < 0.4);
  assert.equal(classificationGate({ semantics: null, taskText: mixed, env: {} }).halt, false);

  // A brief that is genuinely CJK with an ASCII identifier in it is still CJK.
  const cjk = "修复 parseFoo 的解析问题并添加测试";
  assert.ok(scriptProfile(cjk).nonLatinShare >= 0.4);
  assert.equal(classificationGate({ semantics: null, taskText: cjk, env: {} }).halt, true);

  // Pure code or an empty brief has no letters to judge, and must never halt.
  assert.equal(classificationGate({ semantics: null, taskText: "fix parseFoo() in src/a.mjs", env: {} }).halt, false);
  assert.equal(classificationGate({ semantics: null, taskText: "", env: {} }).halt, false);
  assert.equal(classificationGate({ semantics: null, taskText: null, env: {} }).halt, false);
});
