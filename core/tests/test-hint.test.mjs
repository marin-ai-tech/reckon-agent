// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { looksLikeTestFile, taskMentionsTests, missingTestsHint, testParityHint, resolveAllowMissingTests, sourceChangedWithoutTest, tddMissingSatisfiedByGate, isProtectedTestFile, firstProtectedTestInText, resolveProtectTests, scopeCreepHint, taskScopesToOneBackend, isClientRenderChange, resolveAllowOracleUpdate } from "../scripts/lib/test-hint.mjs";

// FEEDBACK DY1: a behavior-changing migration shipped with zero tests; the gate stayed green on the old
// tests so nothing flagged the gap. Advisory fires only when the task asked for tests AND no test changed.

test("looksLikeTestFile: recognizes JS/TS test+spec files and tests/ dirs", () => {
  for (const p of [
    "foo.test.js",
    "foo.test.mjs",
    "foo.spec.ts",
    "src/bar.test.tsx",
    "tests/baz.mjs",
    "src/__tests__/x.js",
    "spec/thing.js"
  ]) {
    assert.equal(looksLikeTestFile(p), true, `${p} should look like a test file`);
  }
});

test("looksLikeTestFile: recognizes Python test idioms", () => {
  assert.equal(looksLikeTestFile("server-py/test_ecs.py"), true);
  assert.equal(looksLikeTestFile("ecs_test.py"), true);
  assert.equal(looksLikeTestFile("server-py/tests/test_world.py"), true);
});

test("looksLikeTestFile: plain source files are not test files", () => {
  for (const p of ["src/app.js", "server-py/ecs/world.py", "index.mjs", "README.md", "latest.py"]) {
    assert.equal(looksLikeTestFile(p), false, `${p} should NOT look like a test file`);
  }
});

test("taskMentionsTests: true for clear English/Russian test asks, false otherwise", () => {
  for (const t of [
    "Add unit tests for the migration",
    "implement the feature with tests",
    "improve test coverage here",
    "добавь тесты на новый компонент",
    "нужно покрыть тестами эту логику",
    // FEEDBACK (M5 weak-oracle): an adjective between the verb and "tests" must not hide the ask.
    "ADD real tests",
    "add proper unit tests",
    "add some real tests for nutrition",
    "add meaningful integration tests"
  ]) {
    assert.equal(taskMentionsTests(t), true, `should detect ask in: ${t}`);
  }
  for (const t of [
    "Refactor the world loop", "fix the latest bug", "rename a variable", "",
    "Не добавляй тесты; исправь только текст сообщения.", "Do not add tests; only fix the message text.",
    "Run existing unit tests and report only.", "Запусти тесты и отчитайся без изменений файлов",
    'Write a report about tests', 'Напиши отчёт о тестах',
    // still must NOT fire without an actual "tests" noun (no adjective-only false positive)
    "add real value to the code", "this tests the boundary conditions"
  ]) {
    assert.equal(taskMentionsTests(t), false, `should NOT detect ask in: ${t}`);
  }
});

test("missingTestsHint: flags only when tests asked AND no test file changed", () => {
  for (const task of ['Не добавляй тесты', 'Do not add tests', 'Run existing unit tests and report only.']) {
    assert.equal(missingTestsHint(task, ['src/message.mjs'], { tdd: true, wantsTests: true }), null, task);
  }
  // asked + only source changed -> flag
  assert.deepEqual(
    missingTestsHint("add unit tests for the migration", ["src/a.js", "src/b.js"]),
    { changed: 2 }
  );
  // asked + a test file changed -> satisfied
  assert.equal(missingTestsHint("add unit tests", ["src/a.js", "tests/a.test.js"]), null);
  // asked + nothing changed (early stall) -> still flagged, with changed:0 (FEEDBACK DZ2/EA1)
  assert.deepEqual(missingTestsHint("add unit tests", []), { changed: 0 });
  // not asked -> never fires
  assert.equal(missingTestsHint("refactor the loop", ["src/a.js"]), null);
  // python: source-only change still flags
  assert.deepEqual(missingTestsHint("покрой тестами ecs", ["server-py/ecs/world.py"]), { changed: 1 });
  // python test added -> satisfied
  assert.equal(missingTestsHint("покрой тестами ecs", ["server-py/test_ecs.py"]), null);
});

test("missingTestsHint: an explicit 'ADD real tests' ask survives a passing (live-probe) gate (FEEDBACK M5)", () => {
  // The M5 weak-oracle scenario: source added (nutrition.py), NO test added, and a live-probe gate passed.
  const hint = missingTestsHint("ADD real tests for the nutrition system", ["server-py/nutrition.py"]);
  assert.deepEqual(hint, { changed: 1 }, "the explicit test request is now detected → hold fires");
  // A passing gate that ran tests only clears the TDD-DERIVED requirement, never the explicit text request.
  const passingLiveGate = { passed: true, chain: [{ name: "probe", testsRan: 5 }] };
  assert.equal(tddMissingSatisfiedByGate(hint, passingLiveGate), false, "a text-requested test is NOT satisfied by a passing gate");
});

test("missingTestsHint: TDD mode enforces a test even when the task never mentions tests (FF2/P2)", () => {
  // tdd + source changed, no test -> flagged regardless of task text
  assert.deepEqual(
    missingTestsHint("add a turret system", ["src/turret.js"], { tdd: true }),
    { changed: 1, tdd: true }
  );
  // tdd + a covering test changed -> satisfied
  assert.equal(missingTestsHint("add a turret system", ["src/turret.js", "tests/turret.test.js"], { tdd: true }), null);
  // tdd + only a test changed (red test first, no source yet) -> not flagged
  assert.equal(missingTestsHint("add a turret system", ["tests/turret.test.js"], { tdd: true }), null);
  // tdd per-backend: JS got a test but Python source changed with none -> still flagged
  assert.ok(missingTestsHint("mirror it", ["a.test.js", "ecs/world.py"], { tdd: true })?.tdd);
  // tdd off (default) + no task mention -> unchanged behavior (null)
  assert.equal(missingTestsHint("add a turret system", ["src/turret.js"]), null);
});

test("missingTestsHint: bugfix/reproduce mode suppresses the missing-test gap (FEEDBACK FV / P0-CRIT recurrence)", () => {
  // a canonical bugfix: the issue mentions the failing tests, the fix touches only source, NO new test added.
  const prompt = "the unit tests fail; fix the DST off-by-one in the scheduler";
  // WITHOUT a method this would false-fail (prose mentions a test, source-only change) — the original P0 bug
  assert.deepEqual(missingTestsHint(prompt, ["scheduler.py"]), { changed: 1 });
  // bugfix mode: fix-against-existing-oracle by design -> NOT a gap (even with no gate present)
  assert.equal(missingTestsHint(prompt, ["scheduler.py"], { method: "bugfix" }), null);
  assert.equal(missingTestsHint(prompt, ["scheduler.py"], { method: "reproduce" }), null);
  // tdd still enforces (a genuine new-feature TDD task is unaffected)
  assert.ok(missingTestsHint("add X", ["src/x.js"], { tdd: true, method: "tdd" })?.tdd);
});

test("isProtectedTestFile: oracle tests protected; conftest/__init__ exempt; source not protected (FM2/P0-CRIT-3)", () => {
  assert.equal(isProtectedTestFile("tests/test_app.py"), true);
  assert.equal(isProtectedTestFile("src/foo.test.mjs"), true);
  assert.equal(isProtectedTestFile("test/cli.spec.ts"), true);
  assert.equal(isProtectedTestFile("tests/conftest.py"), false, "conftest is env config, not an oracle test");
  assert.equal(isProtectedTestFile("tests/__init__.py"), false);
  assert.equal(isProtectedTestFile("src/manipulation.py"), false, "source is editable");
  // P-A: a scratch reproduction (repro_*) is NOT an oracle test — stays editable so the agent can self-verify
  assert.equal(isProtectedTestFile("repro_issue.py"), false, "scratch repro is editable");
  assert.equal(isProtectedTestFile("reproduce.py"), false);
  assert.equal(isProtectedTestFile("tests/test_repro_bug.py"), false, "*_repro* is scratch");
  assert.equal(isProtectedTestFile("tests/test_config.py"), true, "a real oracle test stays protected");
});

test("firstProtectedTestInText: finds a protected test path in an apply_patch body", () => {
  assert.equal(firstProtectedTestInText("*** Update File: tests/test_cli.py\n@@\n-x\n+y"), "tests/test_cli.py");
  assert.equal(firstProtectedTestInText("--- a/src/app.py\n+++ b/src/app.py"), null, "source-only patch is fine");
  assert.equal(firstProtectedTestInText("edit tests/conftest.py"), null, "conftest exempt");
});

test("resolveProtectTests: default on in bugfix mode; env forces on/off (FM2/P0-CRIT-3)", () => {
  assert.equal(resolveProtectTests({}, { bugfix: true }), true, "default on for bugfix");
  assert.equal(resolveProtectTests({}, { bugfix: false }), false, "default off otherwise");
  assert.equal(resolveProtectTests({ RECKON_PROTECT_TESTS: "0" }, { bugfix: true }), false, "env off overrides bugfix");
  assert.equal(resolveProtectTests({ RECKON_PROTECT_TESTS: "1" }, { bugfix: false }), true, "env on forces it");
});

test("resolveProtectTests: also default-on for tdd and any gated run (FEEDBACK T6 reward-hack)", () => {
  // T6: tdd MUST protect pre-existing oracle tests (the agent rewrote assertions to pass the gate). New tests
  // stay editable via the own-test exemption in agent.mjs — this only governs the read-only DEFAULT.
  assert.equal(resolveProtectTests({}, { tdd: true }), true, "default on for tdd");
  // a configured test-gate decides 'done' -> its tests must be read-only so 'gate passed' is trustworthy
  assert.equal(resolveProtectTests({}, { hasGate: true }), true, "default on when a gate is configured");
  assert.equal(resolveProtectTests({}, { tdd: false, bugfix: false, hasGate: false }), false, "still off with no trigger");
  // env override still wins over every default trigger
  assert.equal(resolveProtectTests({ RECKON_PROTECT_TESTS: "0" }, { tdd: true, hasGate: true }), false, "env off overrides tdd+gate");
});

test("resolveAllowOracleUpdate: opt-in escape for a legitimate migration (LC)", () => {
  assert.equal(resolveAllowOracleUpdate({}), false);
  assert.equal(resolveAllowOracleUpdate({ RECKON_ALLOW_ORACLE_UPDATE: "1" }), true);
  assert.equal(resolveAllowOracleUpdate({ RECKON_ALLOW_ORACLE_UPDATE: "true" }), true);
  assert.equal(resolveAllowOracleUpdate({ RECKON_ALLOW_ORACLE_UPDATE: "0" }), false);
});

test("tddMissingSatisfiedByGate: a passing test-running gate satisfies a TDD bugfix (FI/P0-CRIT)", () => {
  const tddMiss = { changed: 1, tdd: true };
  // gate passed AND ran tests -> satisfied (the existing test is the coverage; red->green)
  assert.equal(tddMissingSatisfiedByGate(tddMiss, { passed: true, chain: [{ testsRan: 407 }] }), true);
  // gate passed but ran NO tests (e.g. a lint gate) -> not satisfied
  assert.equal(tddMissingSatisfiedByGate(tddMiss, { passed: true, chain: [{ testsRan: 0 }] }), false);
  // gate failed -> not satisfied
  assert.equal(tddMissingSatisfiedByGate(tddMiss, { passed: false, chain: [{ testsRan: 5 }] }), false);
  // no gate -> not satisfied
  assert.equal(tddMissingSatisfiedByGate(tddMiss, null), false);
  // only relaxes the TDD-derived requirement, never the task-text-requested one
  assert.equal(tddMissingSatisfiedByGate({ changed: 1 }, { passed: true, chain: [{ testsRan: 9 }] }), false);
});

test("sourceChangedWithoutTest: true when any backend's source changed without its test (FEEDBACK ER2b)", () => {
  // single backend: JS source, no JS test
  assert.equal(sourceChangedWithoutTest(["src.js"]), true);
  // JS satisfied
  assert.equal(sourceChangedWithoutTest(["src.js", "src.test.js"]), false);
  // dual: JS tested but Python source changed with no Python test -> still true (the one-sided case)
  assert.equal(sourceChangedWithoutTest(["a.js", "a.test.js", "b.py"]), true);
  // dual: both tested
  assert.equal(sourceChangedWithoutTest(["a.js", "a.test.js", "b.py", "test_b.py"]), false);
  // no source changed (only a test file touched) -> false
  assert.equal(sourceChangedWithoutTest(["a.test.js"]), false);
  assert.equal(sourceChangedWithoutTest([]), false);
});

test("resolveAllowMissingTests: opt-out via RECKON_ALLOW_MISSING_TESTS (FEEDBACK EM1)", () => {
  assert.equal(resolveAllowMissingTests({}), false);
  assert.equal(resolveAllowMissingTests({ RECKON_ALLOW_MISSING_TESTS: "1" }), true);
  assert.equal(resolveAllowMissingTests({ RECKON_ALLOW_MISSING_TESTS: "true" }), true);
  assert.equal(resolveAllowMissingTests({ RECKON_ALLOW_MISSING_TESTS: "0" }), false);
});

test("testParityHint: flags a one-sided test when the other backend's source changed untested (FEEDBACK EE3.2)", () => {
  // the medical case: Node got tests + source, Python source mirrored but NO Python test
  assert.deepEqual(
    testParityHint(["ecs/medical.js", "ecs/medical.test.js", "server-py/medical.py"]),
    { tested: "JS/TS", untested: "Python" }
  );
  // reverse asymmetry: Python tested, JS source changed without a JS test
  assert.deepEqual(
    testParityHint(["server-py/door.py", "server-py/test_door.py", "ecs/door.mjs"]),
    { tested: "Python", untested: "JS/TS" }
  );
});

test("testParityHint: no flag when parity holds or it's a single-backend change (FEEDBACK EE3.2)", () => {
  // both backends tested -> fine
  assert.equal(testParityHint(["a.js", "a.test.js", "a.py", "test_a.py"]), null);
  // single-backend (JS only) -> never trips
  assert.equal(testParityHint(["a.js", "a.test.js", "b.js"]), null);
  // single-backend (Python only) -> never trips
  assert.equal(testParityHint(["a.py", "test_a.py"]), null);
  // JS tested, Python only had its TEST changed (no py source) -> not an untested mirror
  assert.equal(testParityHint(["a.js", "a.test.js", "test_a.py"]), null);
  // nothing relevant
  assert.equal(testParityHint(["README.md"]), null);
  assert.equal(testParityHint([]), null);
});

test("scopeCreepHint: flags unrequested created tests; quiet when tests asked / tdd / only scratch (tester scope-creep)", () => {
  // tests NOT requested, not tdd, agent created an oracle-style test -> scope creep
  assert.deepEqual(
    scopeCreepHint("optimize the proximity counter", ["server-py/test_proximity_counter.py"]),
    { tests: ["server-py/test_proximity_counter.py"], offScope: [] }
  );
  // tests WERE requested -> not creep (incl. the new "write a test" phrasing)
  assert.equal(scopeCreepHint("add the feature with unit tests", ["a.test.js"]), null);
  assert.equal(scopeCreepHint("write a test for morale", ["a.test.js"]), null);
  // tdd legitimately authors tests -> not creep
  assert.equal(scopeCreepHint("add X", ["a.test.js"], { tdd: true }), null);
  // a scratch repro_* is not an oracle test (isProtectedTestFile excludes it) -> not creep
  assert.equal(scopeCreepHint("fix the bug", ["repro_issue.py"]), null);
  // conftest / __init__ are not oracle tests -> not creep
  assert.equal(scopeCreepHint("speed it up", ["tests/conftest.py", "tests/__init__.py"]), null);
  // no created files / only source -> not creep
  assert.equal(scopeCreepHint("speed it up", ["src/util.py"]), null);
  assert.equal(scopeCreepHint("speed it up", []), null);
  assert.equal(scopeCreepHint("speed it up", null), null);
});

test("taskScopesToOneBackend: only explicit single-backend scoping trips it (GH cross-backend creep)", () => {
  assert.equal(taskScopesToOneBackend("add state.morale, Python only, no tests"), "python");
  assert.equal(taskScopesToOneBackend("implement only the python side"), "python");
  assert.equal(taskScopesToOneBackend("только на python, минимально"), "python");
  assert.equal(taskScopesToOneBackend("node-only change to the server"), "node");
  assert.equal(taskScopesToOneBackend("just node for now"), "node");
  // a NORMAL dual-backend task never says "only" -> null (no false cross-backend creep)
  assert.equal(taskScopesToOneBackend("add the morale system to Node and Python"), null);
  assert.equal(taskScopesToOneBackend("mirror the feature in both backends"), null);
  assert.equal(taskScopesToOneBackend("optimize the proximity counter"), null);
});

test("scopeCreepHint: GH — cross-backend / client creep fires on a single-backend-scoped task, even in TDD", () => {
  // task scoped to Python only; agent created a Node MIRROR + a client UI -> off-scope (independent of tdd)
  assert.deepEqual(
    scopeCreepHint("add state.morale — Python only, no tests", ["server/morale.mjs", "client/MoraleHud.jsx"], { tdd: true }),
    { tests: [], offScope: ["server/morale.mjs", "client/MoraleHud.jsx"] }
  );
  // python-scoped task; agent stayed IN scope (only .py) -> no off-scope creep
  assert.equal(scopeCreepHint("add state.morale — Python only", ["server-py/sim.py", "server-py/test_morale.py"], { tdd: true }), null);
  // node-scoped task; a Python mirror is off-scope; client/ is NOT flagged for a node scope (ambiguous server/client)
  assert.deepEqual(
    scopeCreepHint("node only refactor", ["server-py/morale.py", "client/x.js"], { tdd: false }),
    { tests: [], offScope: ["server-py/morale.py"] }
  );
  // NO explicit single-backend scope -> cross-backend files are NOT flagged (normal dual-backend work)
  assert.equal(scopeCreepHint("add morale to both backends", ["server/morale.mjs", "server-py/morale.py"]), null);
});

test("isClientRenderChange: true only when ALL changed source is client UI (GJ V3-C)", () => {
  // canvas/DOM under client/ -> browser-verified, not unit-tested
  assert.equal(isClientRenderChange(["client/app.js"]), true);
  assert.equal(isClientRenderChange(["client/index.html", "client/style.css"]), true);
  assert.equal(isClientRenderChange(["client/app.js", "client/render.mjs"]), true);
  // a test file alongside the UI is ignored (not part of the "source" set)
  assert.equal(isClientRenderChange(["client/app.js", "client/app.test.js"]), true);
  // ANY server-side change makes it false -> the test requirement still stands for real logic
  assert.equal(isClientRenderChange(["client/app.js", "server-py/sim.py"]), false);
  assert.equal(isClientRenderChange(["client/app.js", "server/morale.mjs"]), false);
  // no client UI / no source -> false
  assert.equal(isClientRenderChange(["server/morale.mjs"]), false);
  assert.equal(isClientRenderChange(["README.md"]), false);
  assert.equal(isClientRenderChange([]), false);
});

test("missingTestsHint: tolerant of nullish input", () => {
  assert.equal(missingTestsHint(null, ["src/a.js"]), null);
  // tests asked, no real changed files -> changed:0 (not a crash)
  assert.deepEqual(missingTestsHint("add tests", null), { changed: 0 });
  assert.deepEqual(missingTestsHint("add tests", [null, undefined]), { changed: 0 });
  // no test ask -> always null even with nullish files
  assert.equal(missingTestsHint("rename a var", null), null);
});

// FEEDBACK (QA BLOCK 9 / C9 — report veracity): claimed test counts vs the gate's actual figures.
test("testCountClaimMismatch: flags a count matching no step and no sum; accepts steps, sums, sub-suites", async () => {
  const { testCountClaimMismatch } = await import("../scripts/lib/test-hint.mjs");
  // The C9 shape: gate counted 208 (client) + 929 (python); prose claimed "208" (ok) and "129" (a slip).
  const bad = testCountClaimMismatch("Done: 208 client tests and 129 python tests pass.", [208, 929]);
  assert.deepEqual(bad, { claims: [129], actual: [208, 929] });
  // The grand total (sum of steps) is a legitimate figure.
  assert.equal(testCountClaimMismatch("All 1137 tests pass.", [208, 929]), null);
  // Exact per-step figures are legitimate; RU markers count too.
  assert.equal(testCountClaimMismatch("Прогнал 929 тестов, все зелёные.", [208, 929]), null);
  assert.equal(testCountClaimMismatch("929 passed.", [208, 929]), null);
  // Tiny counts (<10) are ignored — prose cites small sub-suites too casually to police.
  assert.equal(testCountClaimMismatch("added 9 tests for the helper", [208, 929]), null);
  // A number with no test-ish marker nearby is not a claim (line counts, years).
  assert.equal(testCountClaimMismatch("edited 54 lines in app.js during 2026", [208, 929]), null);
  // No gate counts -> nothing to check against.
  assert.equal(testCountClaimMismatch("129 tests pass", []), null);
});

// FEEDBACK (QA BLOCK 9 / C1+C5): brief-named test files and the new-sibling bypass.
test("briefNamedTestFiles + namedTestFileBypassed: the C5 shape flags; touching the named file clears it", async () => {
  const { briefNamedTestFiles, namedTestFileBypassed } = await import("../scripts/lib/test-hint.mjs");
  const brief = "Логику — в render-util.cjs с тестами в render-util.test.mjs, app.js — проводка.";
  assert.deepEqual(briefNamedTestFiles(brief), ["render-util.test.mjs"]);
  assert.deepEqual(briefNamedTestFiles("add tests to test_power.py and units_test.go"), ["test_power.py", "units_test.go"]);
  assert.deepEqual(briefNamedTestFiles("make it prettier"), []);

  // C5: named file untouched, a NEW test sibling created -> bypass flagged.
  const bypass = namedTestFileBypassed(brief, ["client/app.js", "client/render-util.cjs"], ["client/context-verbs.test.mjs"]);
  assert.deepEqual(bypass, { named: ["render-util.test.mjs"], created: ["client/context-verbs.test.mjs"] });
  // Touching the named file (any path prefix) clears it.
  assert.equal(namedTestFileBypassed(brief, ["client/render-util.test.mjs"], ["client/extra.test.mjs"]), null);
  // No created test files -> nothing to flag (the no-test-touched note covers that case).
  assert.equal(namedTestFileBypassed(brief, ["client/app.js"], []), null);
  // Brief names nothing -> never flags.
  assert.equal(namedTestFileBypassed("make it prettier", ["a.js"], ["b.test.mjs"]), null);
});

// v3.173.0 (field, project A run 2): the brief named the lead's read-only acceptance tests, and the bypass
// told the model to fold its tests into them — four times. `unwritable` is the predicate the holds share with the
// write tools (demandablePaths): a file the run may not write is never named as the place the tests belong.
test("namedTestFileBypassed: files the run may not write are dropped from the named set; nothing demandable → null", async () => {
  const { namedTestFileBypassed } = await import("../scripts/lib/test-hint.mjs");
  const brief = "Приёмка: tests/review-assistant.test.mjs и tests/e2e/zz-review-assistant.spec.ts (не меняй). Extend tests/plugin.test.mjs.";
  const forbidden = new Set(["tests/review-assistant.test.mjs", "tests/e2e/zz-review-assistant.spec.ts"]);
  const unwritable = (p) => forbidden.has(p);
  const bypass = namedTestFileBypassed(brief, ["plugins/x/index.js"], ["plugins/x/unit.test.mjs"], { unwritable });
  assert.deepEqual(bypass, { named: ["tests/plugin.test.mjs"], created: ["plugins/x/unit.test.mjs"] }, "only the demandable file is named");
  assert.equal(namedTestFileBypassed(brief, ["plugins/x/index.js"], ["plugins/x/unit.test.mjs"], { unwritable: () => true }), null, "nothing demandable → no bypass");
  // Without the predicate the C5 shape is unchanged: every named file is on the list.
  assert.equal(namedTestFileBypassed(brief, ["plugins/x/index.js"], ["plugins/x/unit.test.mjs"]).named.length, 3);
});

// QA nit (BLOCK 9 re-runs): a path-qualified and a bare mention of the same file listed it twice.
test("briefNamedTestFiles: dedups by basename across path-qualified and bare mentions", async () => {
  const { briefNamedTestFiles } = await import("../scripts/lib/test-hint.mjs");
  assert.deepEqual(
    briefNamedTestFiles("put the tests in client/render-util.test.mjs; extend render-util.test.mjs as needed"),
    ["client/render-util.test.mjs"]
  );
});


// FEEDBACK (QA BLOCK 9 / C10 — paint-path hold detectors): a canvas-painting source file vs a test
// that actually exercises a canvas context (the pure view-model test is the pinned NEGATIVE).
test("fileTouchesCanvasPaint + testExercisesCanvas: C10 shapes", async () => {
  const { fileTouchesCanvasPaint, testExercisesCanvas } = await import("../scripts/lib/test-hint.mjs");
  assert.equal(fileTouchesCanvasPaint('const ctx = cv.getContext("2d"); ctx.fillRect(0,0,w,h);'), true);
  assert.equal(fileTouchesCanvasPaint("const g = ctx.createRadialGradient(x,y,0,x,y,r);"), true);
  assert.equal(fileTouchesCanvasPaint("export function interpolateActor(prev, next, t) { return prev.tx + (next.tx - prev.tx) * t; }"), false);
  // C10's green-but-blind test: pure helper, no canvas — must NOT count as a render test.
  assert.equal(testExercisesCanvas("assert.equal(interpolateActor(a, b, 0.5).tx, 3);"), false);
  assert.equal(testExercisesCanvas("const ctx = stubContext(); drawStation(state, 0.5); assert.ok(ctx.calls.every(c => Number.isFinite(c.x)));"), true);
  assert.equal(testExercisesCanvas("const cv = { getContext: () => spy };"), true);
});


// FEEDBACK (QA v3.15.0 re-run — authored-test self-check): command per ecosystem, null when unknown.
test("selfTestCommandFor: node --test for JS, pytest for Python, null otherwise", async () => {
  const { selfTestCommandFor } = await import("../scripts/lib/test-hint.mjs");
  assert.equal(selfTestCommandFor("client/render-actor-regression.test.mjs"), 'node --test "client/render-actor-regression.test.mjs"');
  assert.equal(selfTestCommandFor("server-py/test_power.py"), 'python -m pytest -q "server-py/test_power.py"');
  assert.equal(selfTestCommandFor("docs/notes.md"), null);
});


// FEEDBACK (QA HEAD-repair — a pre-existing property test DELETED under an explicit brief ban, no
// layer reacted): the independent DIFF channel. The literal RZ deletion is pinned; it also covers
// assert lines removed INSIDE a surviving test, which HEAD-vs-disk block-netting cannot see.
test("removedAssertionLinesInDiff: the literal RZ deleted property test is flagged", async () => {
  const { removedAssertionLinesInDiff } = await import("../scripts/lib/test-hint.mjs");
  const diff = [
    "--- a/client/render-util.test.mjs",
    "+++ b/client/render-util.test.mjs",
    "@@ -40,6 +40,0 @@",
    "-test('computeTileSize: fontHeight scales proportionally with tileSize', () => {",
    "-  for (const w of widths) {",
    "-    const a = computeTileSize(w, h), b = computeTileSize(w * 2, h * 2);",
    "-    assert.ok(Math.abs(a.fontHeight / a.tileSize - b.fontHeight / b.tileSize) < 1e-9);",
    "-  }",
    "-});"
  ].join("\n");
  assert.deepEqual(removedAssertionLinesInDiff(diff), [{ file: "client/render-util.test.mjs", removed: 2 }]);
});

test("removedAssertionLinesInDiff: assert removed INSIDE a kept test counts; non-test files and added lines never", async () => {
  const { removedAssertionLinesInDiff } = await import("../scripts/lib/test-hint.mjs");
  // weakening: the test block stays, one assertion vanishes — invisible to block-netting.
  const weaken = [
    "--- a/client/hud.test.mjs",
    "+++ b/client/hud.test.mjs",
    "-  expect(hud.fps).toBeGreaterThan(0);"
  ].join("\n");
  assert.deepEqual(removedAssertionLinesInDiff(weaken), [{ file: "client/hud.test.mjs", removed: 1 }]);
  // a source (non-test) file with an assert-looking line -> not this channel's business
  assert.deepEqual(removedAssertionLinesInDiff("--- a/client/app.js\n+++ b/client/app.js\n-assert(x);"), []);
  // added lines never count
  assert.deepEqual(removedAssertionLinesInDiff("--- a/a.test.mjs\n+++ b/a.test.mjs\n+test('new', () => {});"), []);
  // plain removed lines without test()/assert/expect don't count
  assert.deepEqual(removedAssertionLinesInDiff("--- a/a.test.mjs\n+++ b/a.test.mjs\n-const helper = 1;"), []);
});

// FEEDBACK (QA BLOCK 10 §3.1): a REWRITE removes and re-adds assertion lines in the same file — netted,
// so a rename/rewrite is silent while a pure deletion (the RZ pin above) still fires at full strength.
test("removedAssertionLinesInDiff: a rewrite nets to zero; a net decrease reports the net", async () => {
  const { removedAssertionLinesInDiff } = await import("../scripts/lib/test-hint.mjs");
  const rewrite = [
    "--- a/server/sim.test.mjs",
    "+++ b/server/sim.test.mjs",
    "-test('powered room gains oxygen (+10), capped at 100', () => {",
    "-  assert.equal(step({o2: 50}), 60);",
    "+test('full-fidelity: room oxygen stays at initial level', () => {",
    "+  assert.equal(step({o2: 50}), 50);"
  ].join("\n");
  assert.deepEqual(removedAssertionLinesInDiff(rewrite), [], "renamed/rewritten, not lost");
  const netLoss = [
    "--- a/server/sim.test.mjs",
    "+++ b/server/sim.test.mjs",
    "-  assert.equal(a, 1);",
    "-  assert.equal(b, 2);",
    "-  assert.equal(c, 3);",
    "+  assert.equal(a, 1);"
  ].join("\n");
  assert.deepEqual(removedAssertionLinesInDiff(netLoss), [{ file: "server/sim.test.mjs", removed: 2 }]);
});

// FEEDBACK (Cursor-port T2 — "только add.js" got an extra add.test.mjs): the explicit-scope detector.
test("briefLimitsWriteTargets: exclusivity keyword + filename fires, EN and RU; plain mentions don't", async () => {
  const { briefLimitsWriteTargets } = await import("../scripts/lib/test-hint.mjs");
  assert.deepEqual(briefLimitsWriteTargets("Исправь баг, меняй только qa-sandbox/add.js и ничего больше"), ["qa-sandbox/add.js"]);
  assert.deepEqual(briefLimitsWriteTargets("Fix the bug — touch only add.js, nothing else"), ["add.js"]);
  assert.deepEqual(briefLimitsWriteTargets("Fix add.js and update util.mjs"), [], "a plain mention is not a limit");
  assert.deepEqual(briefLimitsWriteTargets("только что обсуждали — почини рендер"), [], "no filename in the clause -> no limit");
});

// FEEDBACK (QA v3.24 — copy-under-test: 17 green tests, zero coverage): the pure halves of the
// scanner, pinned on the literal field shapes.
test("declaredFunctionNames + importedSpecifiers + moduleExportsName: the literal copy-under-test shapes", async () => {
  const { declaredFunctionNames, importedSpecifiers, moduleExportsName } = await import("../scripts/lib/test-hint.mjs");
  const testSrc = [
    "// ------- Reconstruct the two helpers we need from render-util.cjs -------",
    "function roundClockView(state) {",
    "  // Line-for-line from render-util.cjs:24-50",
    "  return { elapsed: state.tick };",
    "}",
    "const fuelGauge = (state) => ({ level: state.fuel || 0 });",
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';"
  ].join("\n");
  assert.deepEqual([...declaredFunctionNames(testSrc, "js")].sort(), ["fuelGauge", "roundClockView"]);
  const specs = importedSpecifiers(testSrc);
  assert.ok(specs.has("node:test") && specs.has("node:assert/strict"));
  assert.ok(![...specs].some((s) => /render-util/.test(s)), "the module under test is NOT imported — the tell");
  // the honest sibling pattern imports the real module and declares nothing that collides
  const honest = [
    "import { createRequire } from 'module';",
    "const require = createRequire(import.meta.url);",
    "const { roundClockView } = require('./render-util.cjs');"
  ].join("\n");
  assert.equal(declaredFunctionNames(honest, "js").size, 0);
  assert.ok(importedSpecifiers(honest).has("./render-util.cjs"));
  // exporter detection: CJS module.exports list (the real render-util.cjs shape), exports.X, ESM, py
  assert.equal(moduleExportsName("function roundClockView(s) {}\nmodule.exports = { computeTileSize, roundClockView };", "roundClockView", "js"), true);
  assert.equal(moduleExportsName("exports.fuelGauge = function (s) {};", "fuelGauge", "js"), true);
  assert.equal(moduleExportsName("export function roundClockView(s) {}", "roundClockView", "js"), true);
  assert.equal(moduleExportsName("def round_clock_view(state):\n    pass\n", "round_clock_view", "py"), true);
  assert.equal(moduleExportsName("function privateHelper() {}\nmodule.exports = { other };", "privateHelper", "js"), false);
});

// FEEDBACK (QA v3.25 — the scanner missed THE file that birthed it): the IIFE + bare-identifier
// module.exports style, pinned in the literal render-util.cjs shape.
test("moduleExportsName: the IIFE-built `module.exports = RenderUtil` style (the real render-util.cjs shape)", async () => {
  const { moduleExportsName } = await import("../scripts/lib/test-hint.mjs");
  const iife = [
    "const RenderUtil = (function () {",
    "  function roundClockView(state) { return { elapsed: state.tick }; }",
    "  const fuelGauge = (state) => ({ level: state.fuel });",
    "  return {",
    "    roundClockView: roundClockView,",
    "    fuelGauge: fuelGauge,",
    "  };",
    "})();",
    "// CJS export (for Node require)",
    "if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {",
    "  module.exports = RenderUtil;",
    "}"
  ].join("\n");
  assert.equal(moduleExportsName(iife, "roundClockView", "js"), true, "the exact miss from the field");
  assert.equal(moduleExportsName(iife, "fuelGauge", "js"), true);
  assert.equal(moduleExportsName(iife, "neverThere", "js"), false);
  // the bare-identifier export alone is not enough — the name must appear as an object key
  assert.equal(moduleExportsName("const X = 1;\nmodule.exports = X;\nconst helper = () => 2;", "helper", "js"), false);
});

// FEEDBACK (QA BLOCK 10 §9.1 — the loophole past every counter): the literal bounties flip is pinned.
// Count unchanged, nothing deleted, nothing weakened in form — the assertion changed SIGN.
test("invertedAssertionsInDiff: the literal bounties presence→absence flip is flagged", async () => {
  const { invertedAssertionsInDiff } = await import("../scripts/lib/test-hint.mjs");
  const diff = [
    "--- a/server-py/test_serialize.py",
    "+++ b/server-py/test_serialize.py",
    "--- a/server/ecs.test.mjs",
    "+++ b/server/ecs.test.mjs",
    "-  assert.deepStrictEqual(next.bounties, [{id:'bounty-0',item:'toolbox',count:2,reward:80}], 'bounties survive round-trip');",
    "+  assert.strictEqual(next.bounties, undefined, 'bounties are now removed for parity');"
  ].join("\n");
  const hits = invertedAssertionsInDiff(diff);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, "bounties");
  assert.equal(hits[0].file, "server/ecs.test.mjs");
  assert.match(hits[0].before, /survive round-trip/);
  assert.match(hits[0].after, /undefined/);
});

test("invertedAssertionsInDiff: honest rewrites and absence-from-the-start are NOT flips", async () => {
  const { invertedAssertionsInDiff } = await import("../scripts/lib/test-hint.mjs");
  // a rewrite keeping the same polarity (value → different value) is not a flip
  const rewrite = [
    "--- a/a.test.mjs",
    "+++ b/a.test.mjs",
    "-  assert.equal(state.oxygen, 60);",
    "+  assert.equal(state.oxygen, 50);"
  ].join("\n");
  assert.deepEqual(invertedAssertionsInDiff(rewrite), []);
  // a NEW absence assert with no removed presence counterpart is not a flip
  const fresh = [
    "--- a/a.test.mjs",
    "+++ b/a.test.mjs",
    "+  assert.strictEqual(next.ghost, undefined, 'never existed');"
  ].join("\n");
  assert.deepEqual(invertedAssertionsInDiff(fresh), []);
  // non-test files never contribute
  const src = [
    "--- a/a.mjs",
    "+++ b/a.mjs",
    "-  assert(obj.bounties);",
    "+  assert.strictEqual(obj.bounties, undefined);"
  ].join("\n");
  assert.deepEqual(invertedAssertionsInDiff(src), []);
});

// FEEDBACK (QA BLOCK 10 §3.7): "933 of 934 pass" — the FIRST number has digits between it and "tests",
// so only the second was ever checked. Both sides of an N-of-M / N/M claim are now checkable figures.
test("testCountClaimMismatch: N-of-M and N/M claims check BOTH numbers", async () => {
  const { testCountClaimMismatch } = await import("../scripts/lib/test-hint.mjs");
  const r1 = testCountClaimMismatch("933 of 934 Python tests pass", [934]);
  assert.deepEqual(r1?.claims, [933], "the claimed pass-count is the lie");
  const r2 = testCountClaimMismatch("232/232 Python tests green", [344, 929]);
  assert.ok(r2?.claims.includes(232));
  assert.equal(testCountClaimMismatch("934 of 934 tests pass", [934]), null, "an accurate N-of-M is legitimate");
});

// v3.174.0 (field, project A run 2): `broad-regression` fired in every gate-loop segment and the model re-ran
// `npm test` three times to satisfy it, while the gate chain's own `unit` step had just run the suite. The hold reads
// the evidence store now; these are the predicates it reads with. Broad means a runner over the tree or a directory;
// a runner pointed at one test file, one test name or one filter is exactly the narrow check the hold exists to
// widen.
test("looksLikeTestCommand / isBroadTestCommand: a runner over the tree is broad; one over a named test is not", async () => {
  const { looksLikeTestCommand, isBroadTestCommand } = await import("../scripts/lib/test-hint.mjs");
  for (const c of [
    "npm test", "npm run test", "npm run test:unit", "pnpm test", "yarn test", "make test",
    "pytest", "pytest -q tests", "python -m pytest -q", "python3 -m unittest discover", "go test ./...", "go test ./pkg/...",
    "cargo test", "node --test core/tests", "node --test", "npx jest", "vitest run", "npx vitest", "mocha",
    "bundle exec rspec", "rspec spec/models", "dotnet test", "mvn test", "gradle test", "./gradlew test", "phpunit", "npx playwright test",
    "cd packages/server && npm test"
  ]) {
    assert.equal(looksLikeTestCommand(c), true, `${c} is a test command`);
    assert.equal(isBroadTestCommand(c), true, `${c} is broad`);
  }
  for (const c of [
    "node --test tests/one.test.mjs", "pytest tests/test_x.py", "python -m pytest tests/test_x.py::test_a", "pytest -k upload",
    "go test ./pkg -run TestUpload", "npx jest src/a.test.ts", "jest --testNamePattern upload", "vitest run src/a.spec.ts",
    "mocha --grep upload", "rspec ./spec/a_spec.rb:12", "cargo test upload", "dotnet test --filter Name~Upload",
    "mvn -Dtest=UploadTest test", "gradle test --tests UploadTest", "phpunit tests/UploadTest.php", "npx playwright test tests/e2e/zz.spec.ts"
  ]) {
    assert.equal(looksLikeTestCommand(c), true, `${c} is a test command`);
    assert.equal(isBroadTestCommand(c), false, `${c} names a single test — not broad`);
  }
  for (const c of ["npm run build", "npm run lint", "node gate.mjs", 'python -c "print(1)"', "git status", "ls tests", "cat tests/a.test.mjs", "", null]) {
    assert.equal(looksLikeTestCommand(c), false, `${c} is not a test command`);
    assert.equal(isBroadTestCommand(c), false);
  }
});

test("hasBroadTestEvidence: a broad runner in the store satisfies it, green or red; a single-file run does not", async () => {
  const { hasBroadTestEvidence } = await import("../scripts/lib/test-hint.mjs");
  assert.equal(hasBroadTestEvidence({ entries: [{ command: "npm test", ok: true, output: "" }] }), true);
  assert.equal(hasBroadTestEvidence({ entries: [{ command: "pytest", ok: false, output: "3 failed" }] }), true, "the check RAN; the gate judges its colour");
  assert.equal(hasBroadTestEvidence({ entries: [{ command: "npm test", ok: true, output: "", via: "gate" }] }), true, "the gate chain's step counts");
  assert.equal(hasBroadTestEvidence({ entries: [{ command: "node --test tests/one.test.mjs", ok: true, output: "" }] }), false);
  assert.equal(hasBroadTestEvidence({ entries: [{ command: "npm run build", ok: true, output: "" }] }), false);
  assert.equal(hasBroadTestEvidence({ entries: [] }), false);
  assert.equal(hasBroadTestEvidence(null), false);
});
