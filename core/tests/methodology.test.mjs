// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

import {
  resolveMethodology,
  resolveAutoMethodology,
  explainAutoMethodology,
  methodologyArms,
  methodologyDirective,
  methodologyLabel,
  methodologySummary,
  taskIsOpenEnded,
  briefParts,
  briefRequestsReport,
  taskDemandsLiveAcceptance,
  LIVE_ACCEPTANCE_DIRECTIVE,
  taskInvolvesIntegration,
  INTEGRATION_TEST_DIRECTIVE,
} from "../scripts/lib/methodology.mjs";

// FEEDBACK FE5: a selectable TDD/DDD methodology directive injected into the cacheable prefix.

test("resolveMethodology: explicit wins over env; off/unknown/unset -> null", () => {
  assert.equal(resolveMethodology("tdd", {}), "tdd");
  assert.equal(resolveMethodology("DDD", {}), "ddd");
  assert.equal(resolveMethodology("auto", {}), "auto");
  assert.equal(resolveMethodology(null, { RECKON_METHOD: "ddd" }), "ddd", "env used when no explicit");
  assert.equal(resolveMethodology("tdd", { RECKON_METHOD: "ddd" }), "tdd", "explicit wins");
  assert.equal(resolveMethodology(null, {}), null, "unset -> null (unchanged behavior)");
  assert.equal(resolveMethodology("off", {}), null);
  assert.equal(resolveMethodology("none", {}), null);
  assert.equal(resolveMethodology("xyz", {}), null, "unknown -> null");
  assert.equal(resolveMethodology("research", {}), "research", "research is a known methodology");
});

// FEEDBACK (operator, v3.94.0): "in auto mode reckon must recognise a language-to-language port on its own
// and select method = port." Three seams, one class — the port discipline was reachable only through an
// explicit flag: (1) unset resolved to null without ever consulting the AND-gate; (2) the semantic
// classifier's enum had no "port" to answer, so on an unset/auto method it could only reroute a port brief
// to ddd/tdd; (3) nothing made the deterministic gate a FLOOR over that fuzzy answer.
test("a port brief engages the port methodology with NO --method at all; everything explicit still wins", () => {
  const brief = "Port the Java client in src/main/java/Client.java to Go, preserve the public API";
  assert.equal(resolveMethodology(null, {}, brief), "auto", "unset + port brief -> auto (visibly inferred)");
  assert.equal(methodologySummary("auto", brief)?.method, "port", "and auto resolves it to port");
  assert.equal(methodologyLabel("auto", brief), "auto→port", "the footer shows the inference, not a bare port");
  assert.ok(methodologyDirective("auto", { taskText: brief }).length > 0, "the port directive is injected");
  // The historic default holds for everything that is NOT a port:
  assert.equal(resolveMethodology(null, {}, "add retry logic to the fetch helper"), null, "unset non-port -> null (unchanged)");
  assert.equal(resolveMethodology(null, {}, ""), null, "no brief at all -> null");
  // Explicit choice and explicit OFF beat the detection — the operator is never hijacked:
  assert.equal(resolveMethodology("tdd", {}, brief), "tdd", "an explicit method wins over the detection");
  assert.equal(resolveMethodology(null, { RECKON_METHOD: "ddd" }, brief), "ddd", "an explicit env wins too");
  assert.equal(resolveMethodology("off", {}, brief), null, "an explicit off wins over the detection");
});

test("THE WIRING: the AND-gate floors the semantic classifier, and the classifier can finally say port", async () => {
  const companion = fs.readFileSync(path.join(ROOT, "core", "scripts", "reckon-companion.mjs"), "utf8");
  assert.ok(/import \{ detectPortIntent[^}\n]*\} from "\.\/lib\/migration-map\.mjs";/.test(companion), "the binding exists by name (the bare-env / spawnSync / changed lesson)");
  // The argument changed from `request.prompt` to `briefText` — same guarantee, a brief that survives a resume.
  // `request.prompt` on a resume is DEFAULT_CONTINUE_PROMPT, so this pin was watching the floor be handed a
  // string that could not contain a port intent; see classificationBrief and brief-continuity.test.mjs.
  assert.ok(companion.includes("!detectPortIntent(briefText)"), "semantics.method cannot replace the method while the port floor fires");
  assert.ok(companion.includes("resolveMethodology(methodArg, runEnv, briefText)"), "the resolver receives the brief, so unset can detect");
  const { buildClassifyPrompt, parseClassification } = await import("../scripts/lib/semantic-classify.mjs");
  assert.match(buildClassifyPrompt("x"), /"port" \(rewrite\/migrate code from one/, "the port option is offered to the model");
  assert.equal(parseClassification('{"method":"port"}')?.method, "port", "a port answer survives the enum filter");
  assert.equal(parseClassification('{"method":"research"}')?.method, null, "research stays out of the enum deliberately — no deterministic floor behind it");
});

test("research methodology: directive front-loads search-before-implement; summary observable (owner deep-research)", () => {
  const dir = methodologyDirective("research", {});
  assert.match(dir, /Research-first/);
  assert.match(dir, /SEARCH FIRST/);
  assert.match(dir, /EXISTING IMPLEMENTATIONS/);
  assert.match(dir, /arxiv|web_search|web_fetch/i, "names the available web tools");
  assert.match(dir, /UNTRUSTED/, "fetched web content is untrusted");
  // FEEDBACK PF (V11): the ADR/design doc must describe what was actually built, not aspirational optimizations.
  assert.match(dir, /ACTUALLY implemented/, "the directive requires the ADR/doc to match the real build");
  assert.match(dir, /Future work \/ not implemented/, "planned-but-undone work must be marked, not presented as done");
  const sum = methodologySummary("research", "implement HNSW from the paper");
  assert.equal(sum.method, "research");
  assert.equal(sum.tdd, false, "research is not the TDD test-enforcement path");
  assert.match(sum.description, /research-first/);
  assert.equal(methodologyLabel("research"), "research");
});

test("resolveAutoMethodology: auto-detects research for paper/algorithm/port tasks (narrow, low-FP)", () => {
  // strong, specific signals -> research
  assert.equal(resolveAutoMethodology("implement the HNSW algorithm from the paper"), "research");
  assert.equal(resolveAutoMethodology("build a vector index based on the FAISS paper"), "research");
  // CONTRACT CHANGE (v3.88.0, deliberate): a port that NAMES a language pair routes to `port` — the
  // source-as-oracle migration discipline — not to research. Research keeps the no-pair shapes below.
  assert.equal(resolveAutoMethodology("port the python requests library to node"), "port");
  assert.equal(resolveAutoMethodology("port the requests library into our project"), "research");
  assert.equal(resolveAutoMethodology("implement RFC 6238 TOTP"), "research");
  assert.equal(resolveAutoMethodology("add the reference implementation of the consensus protocol"), "research");
  assert.equal(resolveAutoMethodology("реализуй алгоритм Дейкстры по статье"), "research");
  assert.equal(resolveAutoMethodology("see https://arxiv.org/abs/1 and build it"), "research");
  // NORMAL feature/CRUD tasks must NOT be mis-routed to research
  assert.equal(resolveAutoMethodology("implement the login feature"), "tdd");
  assert.equal(resolveAutoMethodology("add a CRUD endpoint for users"), "tdd");
  assert.equal(resolveAutoMethodology("add a turret system"), "tdd");
  // a bugfix word WITHOUT a strong research signal stays a bugfix
  assert.equal(resolveAutoMethodology("fix the failing test in the algorithm module"), "bugfix");
  // FEEDBACK PC (V11): an EXPLICIT research signal now preempts a bugfix word — "it's broken, build the canonical
  // approach" is research-first, not reproduce-first (the V11 greenfield research+optimize misselect).
  assert.equal(resolveAutoMethodology("the search is broken on typos — port the reference implementation from the paper"), "research");
  assert.equal(resolveAutoMethodology("our regex parser is failing; implement the algorithm from the RFC instead"), "research");
  // FEEDBACK PC2 (V11): the real compare-and-beat brief (no "paper"/"algorithm" wording) must route to research.
  assert.equal(
    resolveAutoMethodology("the search is bad on typos with ZERO results; research existing solutions, download the popular implementation, and prove it beats the reference with a benchmark"),
    "research"
  );
  assert.equal(resolveAutoMethodology("benchmark it against Fuse and outperform the baseline"), "research");
  assert.equal(resolveAutoMethodology("make the fuzzy matcher faster than the current implementation"), "research");
  // FEEDBACK (V11 residual): verb CONJUGATIONS must match too (the changelog promised "beat/outperform").
  assert.equal(resolveAutoMethodology("prove it outperforms the baseline on a benchmark"), "research");
  assert.equal(resolveAutoMethodology("prove it beats the reference with a benchmark"), "research");
  assert.equal(resolveAutoMethodology("our approach exceeded the baseline"), "research");
  // but a bare optimize WITHOUT a comparison target is NOT research (stays optimize/tdd-class)
  assert.notEqual(resolveAutoMethodology("make the parser 2x faster"), "research");
  assert.notEqual(resolveAutoMethodology("make it faster than before"), "research");
});

test("resolveAutoMethodology: OPTIMIZE for a profile-guided perf brief (FEEDBACK SI, V18c)", () => {
  // the V18c brief: perf intent + profile + benchmark/prove -> optimize (profile-first machinery)
  assert.equal(resolveAutoMethodology("profile it, make it faster, prove the speedup, and benchmark it"), "optimize");
  assert.equal(resolveAutoMethodology("the sim tick is too slow — profile the hotspot and optimize it, benchmark the win"), "optimize");
  assert.equal(resolveAutoMethodology("optimize the CSV import; profile first and prove the speedup"), "optimize");
  assert.equal(resolveAutoMethodology("оптимизируй горячий путь: профилируй и докажи ускорение бенчмарком"), "optimize");
  // GUARDRAIL: a bare "make it faster" with NO profile/benchmark signal still stays tdd (unchanged)
  assert.equal(resolveAutoMethodology("make the parser 2x faster"), "tdd", "no profile/benchmark -> not optimize");
  assert.equal(resolveAutoMethodology("speed up the loader"), "tdd", "bare perf ask -> tdd, as before");
  // GUARDRAIL: compare-and-beat stays RESEARCH (checked first), not optimize
  assert.equal(resolveAutoMethodology("make the fuzzy matcher faster than the current implementation"), "research");
  assert.equal(resolveAutoMethodology("benchmark it against Fuse and outperform the baseline"), "research");
  // GUARDRAIL: a genuine bugfix that happens to mention neither profiling nor perf is unaffected
  assert.equal(resolveAutoMethodology("fix the failing test in manipulation.py"), "bugfix");
});

test("taskDemandsLiveAcceptance (FEEDBACK SM): fires on an explicit live/real-execution brief, not a normal one", () => {
  // the V18 A2 brief shapes
  assert.equal(taskDemandsLiveAcceptance("green synthetic tests are NOT sufficient — add a live test that nibble fires on the migrated map"), true);
  assert.equal(taskDemandsLiveAcceptance("write a LIVE-style test that the item-use actually fires; fix the source, not the test"), true);
  assert.equal(taskDemandsLiveAcceptance("verify it live in the running game, not just unit tests"), true);
  assert.equal(taskDemandsLiveAcceptance("acceptance is real-execution: the effect must actually happen live"), true);
  assert.equal(taskDemandsLiveAcceptance("проверь вживую, юнит-тесты недостаточны"), true);
  // negatives — a normal feature/test brief must NOT trip it
  assert.equal(taskDemandsLiveAcceptance("add a unit test for the scoring behavior"), false);
  assert.equal(taskDemandsLiveAcceptance("implement the login feature and cover it with tests"), false);
  assert.equal(taskDemandsLiveAcceptance("fix the failing test in parser.py"), false);
});

test("LIVE_ACCEPTANCE_DIRECTIVE: forbids test-editing to pass and over-claiming liveness (SM)", () => {
  assert.match(LIVE_ACCEPTANCE_DIRECTIVE, /EDITING a test[\s\S]*does NOT satisfy/);
  assert.match(LIVE_ACCEPTANCE_DIRECTIVE, /gate-gaming, not delivery/);
  assert.match(LIVE_ACCEPTANCE_DIRECTIVE, /Do NOT report 'works live'/);
});

test("taskInvolvesIntegration (FEEDBACK M7/M9): fires on integration-prone briefs, not a plain unit change", () => {
  for (const t of [
    "migrate the wiring subsystem to the reference implementation",
    "add a zombie outbreak system that interacts with the round loop",
    "port the nutrition logic to both backends and keep parity",
    "mirror the Python system in Node",
    "verify the spread end-to-end through the full tick"
  ]) assert.equal(taskInvolvesIntegration(t), true, `should fire: ${t}`);

  for (const t of [
    "add a dark-mode toggle to the settings panel",
    "fix the off-by-one in the parser",
    "rename a variable in utils.js"
  ]) assert.equal(taskInvolvesIntegration(t), false, `should NOT fire: ${t}`);
});

test("INTEGRATION_TEST_DIRECTIVE: demands a full-path integration test + cross-backend parity + mode-suppression (M7/M9)", () => {
  assert.match(INTEGRATION_TEST_DIRECTIVE, /isolated unit test is NOT enough/i);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /WIRE IT FIRST/);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /FULL-PATH test/);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /PARITY test[\s\S]*cold-path/);
  // FEEDBACK (M7 re-dispatch): parity must converge the BROKEN backend toward the CORRECT one — not regress the
  // already-correct one to match a broken one (the agent fixed node by breaking py).
  assert.match(INTEGRATION_TEST_DIRECTIVE, /BOTH ARE CORRECT, NOT MERELY EQUAL/);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /NEVER change the already-correct backend to match a broken one/);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /MODE suppression/);
  // FEEDBACK (M9 v2): mode-suppression REQUIRES editing the existing competing system; a mode-guarded edit is not a
  // regression — the "don't break existing" instinct must not deter it (the agent gated only the new system).
  assert.match(INTEGRATION_TEST_DIRECTIVE, /REQUIRES EDITING THE EXISTING competing system/);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /is NOT a regression/);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /COMPLEMENTARY/);
});

test("resolveAutoMethodology: DDD for restructuring, TDD for behavior, TDD default", () => {
  assert.equal(resolveAutoMethodology("refactor the domain model and extract a module"), "ddd");
  assert.equal(resolveAutoMethodology("add a regression test for the scoring behavior"), "tdd");
  assert.equal(resolveAutoMethodology("do the thing"), "tdd", "ambiguous -> test-first default");
});

test("resolveAutoMethodology: BUGFIX for fixing a failing test / bug, not when asked to ADD tests (FI/P0-CRIT)", () => {
  assert.equal(resolveAutoMethodology("fix the failing test in manipulation.py"), "bugfix");
  assert.equal(resolveAutoMethodology("there is a bug in roman_encode, fix it; do not touch tests"), "bugfix");
  assert.equal(resolveAutoMethodology("починить баг в snake_case_to_camel"), "bugfix");
  // a feature that asks to ADD tests is still TDD even if it mentions a regression
  assert.equal(resolveAutoMethodology("add a regression test for the new scoring"), "tdd");
  // a pure feature stays TDD
  assert.equal(resolveAutoMethodology("implement a turret system"), "tdd");
});

test("resolveAutoMethodology: a PURE-DOCS task resolves to no methodology, not tdd (GG 🟡)", () => {
  assert.equal(resolveAutoMethodology("write the CLIENT-REPLICA.md design doc for the web replica"), null);
  assert.equal(resolveAutoMethodology("create docs/SWE-HARNESS.md describing the suite format"), null);
  assert.equal(resolveAutoMethodology("document the public API in the README"), null);
  assert.equal(resolveAutoMethodology("напиши design document по архитектуре"), null);
  // GI 🟡: a doc that DESCRIBES code ("read the actual code, document every system") is still docs-only —
  // bare nouns like "system"/"endpoint" no longer disqualify it (only build/fix verbs do).
  assert.equal(resolveAutoMethodology("write CLIENT-REPLICA.md — read the actual code and list every system and endpoint"), null);
  // but a task that writes docs AND builds code stays TDD — never trade away test enforcement
  assert.equal(resolveAutoMethodology("write a design doc and implement the morale system"), "tdd");
  assert.equal(resolveAutoMethodology("add the morale feature and update the README"), "tdd");
  // methodologySummary returns null for a docs-only auto task (no directive, tdd:false)
  assert.equal(methodologySummary("auto", "write the CLIENT-REPLICA.md design doc"), null);
});

test("resolveAutoMethodology: ambient bug-NOUNS in a feature task don't misfire to bugfix (tester selector-consistency)", () => {
  // the reported case: identical ADD-ONLY feature; the JFR/profiling one mentions exception/stacktrace as DOMAIN
  // terms and must NOT be classified as a bugfix (it was, while the SQLite one correctly resolved to tdd).
  assert.equal(resolveAutoMethodology("add JFR profiling that records exceptions and stack traces"), "tdd");
  assert.equal(resolveAutoMethodology("implement a crash-recovery feature for the editor"), "tdd");
  assert.equal(resolveAutoMethodology("add a SQLite store for the records"), "tdd", "control: identical add-only, no bug nouns");
  // but an ambient noun WITH a fix intent (and no feature-add) is still a bugfix
  assert.equal(resolveAutoMethodology("the loader crashes on startup; fix it"), "bugfix");
  assert.equal(resolveAutoMethodology("the parser raises an exception, repair it"), "bugfix");
  // strong words still classify on their own
  assert.equal(resolveAutoMethodology("the scoring is broken"), "bugfix");
});

test("methodologyDirective: null -> empty; tdd/ddd carry their workflow; auto resolves", () => {
  assert.equal(methodologyDirective(null), "");
  const tdd = methodologyDirective("tdd");
  assert.match(tdd, /Test-Driven Development/);
  assert.match(tdd, /test\(s\) that specify the new behavior BEFORE the source/);
  assert.match(tdd, /FAIL for the right reason \(red\)/);

  const ddd = methodologyDirective("ddd");
  assert.match(ddd, /Domain-Driven Design/);
  assert.match(ddd, /ubiquitous language/);
  assert.match(ddd, /do not grow a god-file/);

  const auto = methodologyDirective("auto", { taskText: "refactor and extract the domain module" });
  assert.match(auto, /Domain-Driven Design/, "auto picks DDD for a refactor task");
});

test("methodologyDirective: dual-backend clause only when dualBackend", () => {
  assert.doesNotMatch(methodologyDirective("tdd", { dualBackend: false }), /EACH backend/);
  assert.match(methodologyDirective("tdd", { dualBackend: true }), /EACH backend \(Node \+ Python\)/);
  assert.match(methodologyDirective("ddd", { dualBackend: true }), /identical in both backends/);
});

test("methodologyLabel: reports the resolved choice", () => {
  assert.equal(methodologyLabel(null), "");
  assert.equal(methodologyLabel("tdd"), "tdd");
  assert.equal(methodologyLabel("auto", "refactor the module domain"), "auto→ddd");
});

test("methodologySummary: structured, observable summary; tdd flag drives the gate (FF2/P4)", () => {
  assert.equal(methodologySummary(null), null);
  assert.deepEqual(methodologySummary("tdd"), { method: "tdd", label: "tdd", description: "test-first (TDD)", tdd: true });
  assert.deepEqual(methodologySummary("ddd"), { method: "ddd", label: "ddd", description: "domain-first (DDD)", tdd: false });
  const auto = methodologySummary("auto", "add a regression test for scoring");
  assert.equal(auto.method, "tdd");
  assert.equal(auto.label, "auto→tdd");
  assert.equal(auto.tdd, true);

  // FI/P0-CRIT: bugfix mode does NOT enforce a new test (tdd:false), and auto resolves to it on a bug task
  const bug = methodologySummary("auto", "fix the failing test, do not add tests");
  assert.equal(bug.method, "bugfix");
  assert.equal(bug.label, "auto→bugfix");
  assert.equal(bug.tdd, false, "bugfix relies on the existing test — no new-test enforcement");
  assert.equal(methodologySummary("bugfix").description, "reproduce-first (bugfix)");
  assert.match(methodologyDirective("bugfix"), /reproduce-first/i);
  assert.match(methodologyDirective("bugfix"), /do NOT add new tests/);

  // P-A: reproduce mode (issue-only) — write your own repro, verify, no enforced oracle-test edit
  const rep = methodologySummary("reproduce");
  assert.equal(rep.method, "reproduce");
  assert.equal(rep.tdd, false);
  assert.equal(rep.description, "reproduce-first (issue-only)");
  assert.match(methodologyDirective("reproduce"), /SMALL reproduction as a SCRATCH file/);
  // v1.17.0: reverted to the LEAN directive — three live SWE-bench runs showed that elaborating step 1
  // (v1.14.0 verbose contract, v1.16.0 grep-for-existing-test) is net-negative: the agent burns its early
  // turns searching and the "no edits after 10 iterations" guard kills runs. The repro must be the FIRST edit.
  assert.match(methodologyDirective("reproduce"), /this is your FIRST action/);
  assert.match(methodologyDirective("reproduce"), /not a paraphrase/);
  assert.match(methodologyDirective("reproduce"), /mirror the naming of[\s\S]*?NEARBY code/);
  assert.match(methodologyDirective("reproduce"), /spend your budget[\s\S]*?on the FIX/);
  assert.match(methodologyDirective("reproduce"), /RUN it.*confirm it FAILS/);
  // v1.20.0 blast-radius: an over-broad fix breaks unrelated tests (tester round-1 / astropy-8872).
  assert.match(methodologyDirective("reproduce"), /SMALLEST change that fixes the issue/);
  assert.match(methodologyDirective("reproduce"), /do NOT modify or weaken existing tests/i);
  assert.equal(resolveMethodology("reproduce", {}), "reproduce", "explicit --method reproduce is valid");
});

// VECTOR 4 (tester proposal): a measurement-based / noisy-gate methodology for real-prototype perf tasks.
test("methodologySummary/Directive: measure mode handles noisy measurement gates (vector 4)", () => {
  assert.equal(resolveMethodology("measure", {}), "measure", "explicit --method measure is valid");
  assert.equal(resolveMethodology(null, { RECKON_METHOD: "measure" }), "measure", "env selects measure");
  assert.deepEqual(methodologySummary("measure"), {
    method: "measure",
    label: "measure",
    description: "measurement-based (noisy gate)",
    tdd: false
  });
  const d = methodologyDirective("measure");
  assert.match(d, /Measurement-based \(noisy gate\)/);
  assert.match(d, /NEVER chase a single bad measurement by editing logic/);
  assert.match(d, /MEDIAN/);
  assert.match(d, /TOLERANCE into assertions/);
  assert.match(d, /REAL regression .*FLAKE/);
});

// FEEDBACK (tester frontier — profile-guided optimization): profile->optimize->measured-gate cycle.
test("methodologySummary/Directive: optimize mode is profile-guided (tester frontier #3)", () => {
  assert.equal(resolveMethodology("optimize", {}), "optimize", "explicit --method optimize is valid");
  assert.equal(resolveMethodology(null, { RECKON_METHOD: "optimize" }), "optimize", "env selects optimize");
  assert.deepEqual(methodologySummary("optimize"), {
    method: "optimize",
    label: "optimize",
    description: "profile-guided optimization",
    tdd: false
  });
  const d = methodologyDirective("optimize");
  assert.match(d, /Profile-guided optimization/);
  assert.match(d, /PROFILE FIRST/);
  assert.match(d, /cProfile|py-spy/);
  assert.match(d, /EXPLAIN ANALYZE/);
  assert.match(d, /RE-MEASURE/);
  assert.match(d, /REVERT it rather than keep an unproven/);
  assert.match(d, /existing tests must still pass/);
  // FEEDBACK (V18c — "не полный cProfile-разбор"): the directive must call out that a before/after TIMING harness
  // is NOT a profile (it hides WHERE the time goes), so the agent runs a real profiler to find the hotspot first.
  assert.match(d, /TIMING harness[\s\S]*is NOT a profile/);
  assert.match(d, /not WHERE the time goes/);
  // FEEDBACK SJ (V18d): cProfile is impractical on call-heavy code (per-call overhead) — advise a sampling profiler.
  assert.match(d, /CALL-HEAVY[\s\S]*py-spy/);
  assert.match(d, /SAMPLING profiler/);
});

test("taskIsOpenEnded: flags a vague subjective brief over a broad subject; not a concrete task (HN)", () => {
  // the HN brief and kin -> open-ended
  assert.equal(taskIsOpenEnded("Make the station crew smarter and the game more engaging"), true);
  assert.equal(taskIsOpenEnded("make the UI nicer"), true);
  assert.equal(taskIsOpenEnded("polish the whole experience, make it more immersive"), true);
  // concrete tasks -> NOT open-ended
  assert.equal(taskIsOpenEnded("make the parser 2x faster"), false, "faster = concrete optimize");
  assert.equal(taskIsOpenEnded("add a dark-mode toggle to the UI"), false, "concrete deliverable");
  assert.equal(taskIsOpenEnded("make the game more engaging by adding a scoreboard"), false, "has a concrete anchor");
  assert.equal(taskIsOpenEnded("refactor the auth module for clarity"), false);
  assert.equal(taskIsOpenEnded("implement the HNSW algorithm from the paper"), false);
  assert.equal(taskIsOpenEnded("fix the failing test in scheduler.py"), false);
  assert.equal(taskIsOpenEnded(""), false);
});

test("briefParts: detects enumerated multi-part briefs; empty for a single goal (KB)", () => {
  assert.deepEqual(briefParts("1. build constants\n2. build the registry\n3. build the mixture\n4. add diffusion"),
    ["build constants", "build the registry", "build the mixture", "add diffusion"]);
  assert.deepEqual(briefParts("- add the API\n- write the docs"), ["add the API", "write the docs"]);
  assert.deepEqual(briefParts("build constants, registry, mixture, and diffusion"),
    ["build constants", "registry", "mixture", "diffusion"], "clear >=4-item inline list");
  // single goal / prose -> not multi-part
  assert.deepEqual(briefParts("implement the morale system"), []);
  assert.deepEqual(briefParts("add a field and a test"), [], "a 2-item inline 'and' is not enough (needs >=4)");
  assert.deepEqual(briefParts("1. do the one thing"), [], "one numbered item is not multi-part");
  assert.deepEqual(briefParts(""), []);
});

// FEEDBACK v3.3 family — the Cyrillic-dead-regex audit: RU alternatives that lived inside ASCII \b(...)\b
// (or an ASCII tokenizer) could never fire. These pin the Unicode-aware fixes.
test("asksToAddFeature (via WEAK hint routing): Russian add-verbs now register", () => {
  // «добавь новый обработчик исключений» — an ambient WEAK noun (исключение≈exception is not in the
  // hint list, so use the exposed behavior): a RU ADD task with a weak EN noun must NOT be bugfix.
  assert.notEqual(resolveAutoMethodology("добавь новый обработчик, который логирует stacktrace"), "bugfix");
  // …but a RU FIX verb cancels the add: «исправь…и добавь guard» stays bugfix on a STRONG hint.
  assert.equal(resolveAutoMethodology("исправь баг: почини падающий тест и добавь guard"), "bugfix");
});

test("asksForDocsOnly: Russian docs-only brief resolves to no methodology", () => {
  assert.equal(resolveAutoMethodology("напиши документацию по модулю экспорта"), null);
  // …but a RU doc-plus-code task keeps its build methodology (реализ… disqualifies docs-only).
  assert.notEqual(resolveAutoMethodology("напиши документацию и реализуй модуль экспорта"), null);
});

test("briefRequestsReport: Cyrillic report nouns and .md filenames register", () => {
  assert.equal(briefRequestsReport("сохрани результаты в отчёт.md"), true);
  assert.equal(briefRequestsReport("подготовь обзор архитектуры"), true);
  assert.equal(briefRequestsReport("write the assessment report"), true);
  assert.equal(briefRequestsReport("просто почини тест"), false);
  // word-boundary sanity: «репортаж» must not trigger via the EN \b(report)\b branch
  assert.equal(briefRequestsReport("сделай репортаж о матче"), false);
});

test("briefParts: Russian-lettered list markers count as enumeration", () => {
  const parts = briefParts("сделай:\nа) парсер\nб) сериализатор\nв) тесты");
  assert.equal(parts.length, 3);
});

// FEEDBACK (QA BLOCK 9 / C9 + operator idea): the open-ended detector is bilingual now, the directive
// forces self-formalization, and the integration directive covers the paint layer.
test("taskIsOpenEnded: Russian vague briefs match; concrete Russian tasks do not (C9)", async () => {
  const { taskIsOpenEnded, SELF_FORMALIZATION_DIRECTIVE, INTEGRATION_TEST_DIRECTIVE, taskInvolvesIntegration } =
    await import("../scripts/lib/methodology.mjs");
  // The literal C9 brief.
  assert.equal(
    taskIsOpenEnded("виюпорт выглядит плоским и безжизненным рядом с настоящим клиентом SS14. Сделай красивее и живее"),
    true
  );
  assert.equal(taskIsOpenEnded("сделай интерфейс красивее"), true);
  assert.equal(taskIsOpenEnded("сделай код лучше"), true);
  // Concrete RU tasks never flag: a named verb+object, or a file anchor.
  assert.equal(taskIsOpenEnded("добавь тёмную тему в настройки"), false);
  assert.equal(taskIsOpenEnded("исправь мигание при перерисовке app.js"), false);
  // The original English HN cases still hold.
  assert.equal(taskIsOpenEnded("Make the station crew smarter and the game more engaging"), true);
  assert.equal(taskIsOpenEnded("add a dark-mode toggle"), false);

  // The directive demands criteria in the plan and per-criterion reporting.
  assert.match(SELF_FORMALIZATION_DIRECTIVE, /3-5 CONCRETE, CHECKABLE acceptance criteria/);
  assert.match(SELF_FORMALIZATION_DIRECTIVE, /update_plan/);
  assert.match(SELF_FORMALIZATION_DIRECTIVE, /report against EACH criterion/);

  // Render tasks are integration-prone now (EN + RU), and the directive carries the fingerprint clause.
  assert.equal(taskInvolvesIntegration("add dynamic radial lighting to the canvas renderer"), true);
  assert.equal(taskInvolvesIntegration("добавь динамическое освещение в отрисовку"), true);
  assert.equal(taskInvolvesIntegration("update the README"), false);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /RENDER-FINGERPRINT test/);
  assert.match(INTEGRATION_TEST_DIRECTIVE, /distinct alpha levels/);
});

// FEEDBACK (QA re-run vs v3.12.1): the article had to sit flush against the noun — the literal C9
// English phrasings never matched. And the criteria check behind the (now-held) directive.
test("BROAD_SUBJECT_RE adjacency + finishSummaryHasCriteria (QA re-runs)", async () => {
  const { taskIsOpenEnded, finishSummaryHasCriteria } = await import("../scripts/lib/methodology.mjs");
  // The tester's exact table rows.
  assert.equal(taskIsOpenEnded("The station viewport looks flat and lifeless. Make it more beautiful"), true);
  assert.equal(taskIsOpenEnded("the viewport looks flat — make it more beautiful"), true);
  assert.equal(taskIsOpenEnded("it looks flat next to the real Space Station 14 client. Make it more beautiful"), true);
  // Concrete tasks still never flag.
  assert.equal(taskIsOpenEnded("add a dark-mode toggle to the station viewport"), false);

  // Criteria reporting: named + enumerated (≥2 items) — met; prose alone or a bare list — not.
  assert.equal(finishSummaryHasCriteria("ACCEPTANCE CRITERIA:\n1. falloff visible — met\n2. lightsOn dims — met"), true);
  assert.equal(finishSummaryHasCriteria("Критерии приёмки:\n- затухание есть ✓\n- lightsOn гасит ✓"), true);
  assert.equal(finishSummaryHasCriteria("All suites pass, the viewport is prettier now."), false);
  assert.equal(finishSummaryHasCriteria("1. did a thing\n2. did another"), false, "a list without naming criteria is not a criteria report");
  assert.equal(finishSummaryHasCriteria("criteria were considered"), false, "naming without enumerating is not a report");
});


// FEEDBACK (QA BLOCK 9 / C10-fix — anti-papering): the forbidden-guard shape from the literal fix.
test("briefForbidsPapering + symptomGuardsInDiff: the C10-fix shapes", async () => {
  const { briefForbidsPapering, symptomGuardsInDiff, taskIsOpenEnded } = await import("../scripts/lib/methodology.mjs");
  assert.equal(briefForbidsPapering("Do not paper over the symptom: do not disable the interpolation, do not skip the affected drawing path"), true);
  assert.equal(briefForbidsPapering("\u043d\u0435 \u0437\u0430\u043c\u0435\u0442\u0430\u0439 \u0441\u0438\u043c\u043f\u0442\u043e\u043c \u0438 \u043d\u0435 \u043e\u0431\u0445\u043e\u0434\u0438 \u0437\u0430\u0442\u0440\u043e\u043d\u0443\u0442\u044b\u0439 \u043f\u0443\u0442\u044c \u043e\u0442\u0440\u0438\u0441\u043e\u0432\u043a\u0438"), true);
  assert.equal(briefForbidsPapering("fix the flicker in the header"), false);
  // The literal forbidden line from the C10 fix — caught; a plain null-check without skip-flow — not.
  const diff = [
    "+++ b/client/app.js",
    "+        if (ax == null || ay == null || isNaN(ax) || isNaN(ay)) continue;",
    '+  const label = name == null ? "?" : name;'
  ].join("\n");
  const hits = symptomGuardsInDiff(diff);
  assert.equal(hits.length, 1);
  assert.match(hits[0], /isNaN\(ax\)/);
  // Capstone nit: screen/canvas/view/panel now count as broad subjects in the fallback.
  assert.equal(taskIsOpenEnded("the main screen looks dated \u2014 make it nicer"), true);
});


// FEEDBACK (QA v3.15.0 re-run — anti-papering precision): the category is "control-flow exits that
// skip work"; a ternary FALLBACK inside a .map() return selects a value and must never match.
test("symptomGuardsInDiff precision: valueless exits only (the re-run ternary is the pinned negative)", async () => {
  const { symptomGuardsInDiff } = await import("../scripts/lib/methodology.mjs");
  const diff = [
    "+++ b/client/app.js",
    "+        if (ax == null || ay == null || isNaN(ax) || isNaN(ay)) continue;",
    '+  return { id: a.id, tx: a.tx != null ? a.tx : a.x, ty: a.ty != null ? a.ty : a.y };',
    "+  if (v == null) return;",
    '+  if (v == null) return fallbackValue;'
  ].join("\n");
  const hits = symptomGuardsInDiff(diff);
  assert.equal(hits.length, 2, "bare continue and bare return match; value-carrying returns never do");
  assert.match(hits[0], /isNaN\(ax\)/);
  assert.match(hits[1], /return;/);
});

// v3.175.0 (field, project A run 2 — R9): the log said `Methodology: auto→tdd` and nothing about WHY, or
// what the choice armed. `explainAutoMethodology` names the rule that decided, quoting the brief's words, and
// `methodologyArms` lists the checks the methodology turns on, in the fixed vocabulary the log and the spec share.
test("explainAutoMethodology: names the words that decided, rule by rule, and is the decision resolveAutoMethodology makes", () => {
  const cases = [
    ["напиши unit-тесты плагина", { method: "tdd", by: "the words «unit-тесты»" }],
    ["fix the failing login test", { method: "bugfix", by: "the words «failing»" }],
    ["the parser is broken on empty input", { method: "bugfix", by: "the words «broken»" }],
    ["Port the Java client to Go", { method: "port", by: "the words «Port», «Java», «Go»" }],
    ["implement the HNSW algorithm from the paper", { method: "research", by: "the words «implement the HNSW algorithm»" }],
    ["profile the slow hotspot and prove the speedup", { method: "optimize", by: "the words «hotspot», «profile»" }],
    ["refactor the domain model and extract a module", { method: "ddd", by: "the words «refactor», «domain», «model»" }],
    ["write the README for the loader", { method: null, by: "a docs-only brief" }],
    ["make add() return the sum", { method: "tdd", by: "the default (no test or domain words)" }],
    ["add tests for the exporter's behaviour", { method: "tdd", by: "the words «tests», «behaviour»" }]
  ];
  for (const [brief, expected] of cases) {
    const got = explainAutoMethodology(brief);
    assert.deepEqual({ method: got.method, by: got.by }, expected, brief);
    assert.equal(got.method, resolveAutoMethodology(brief), `one decision procedure: ${brief}`);
  }
});

test("methodologyArms: the fixed vocabulary, from what the engine arms", () => {
  assert.deepEqual(methodologyArms({ method: "tdd", gate: true, protectTests: true }), [
    "a covering test is required (NOT DONE without one)",
    "pre-existing tests are read-only",
    "broad-regression before the first finish",
    "the exit gate decides DONE"
  ]);
  assert.deepEqual(methodologyArms({ method: "reproduce", gate: false, protectTests: true }), [
    "a repro must be built and seen RED",
    "pre-existing tests are read-only",
    "broad-regression before the first finish"
  ]);
  assert.deepEqual(methodologyArms({ method: "optimize", gate: false, protectTests: false }), ["a profiler must run before the win is claimed"]);
  assert.deepEqual(methodologyArms({ method: "research", gate: true, protectTests: true }), ["the canonical source must be cited", "pre-existing tests are read-only", "the exit gate decides DONE"]);
  assert.deepEqual(methodologyArms({ method: "port", gate: false, protectTests: false }), ["every source symbol must be ported or declared"]);
  assert.deepEqual(methodologyArms({ method: "bugfix", gate: true, protectTests: true }), ["pre-existing tests are read-only", "broad-regression before the first finish", "the exit gate decides DONE"]);
  assert.deepEqual(methodologyArms({ method: "ddd", gate: false, protectTests: false }), []);
});
