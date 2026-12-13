// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
import { stripMarkdownEmphasis } from "./md-text.mjs";
import { testCreationRequested } from "./verification-policy.mjs";
// FEEDBACK DY1: a behavior-changing migration was implemented with ZERO tests; the gate passed because the
// migrated value stayed derived, so the OLD tests stayed green — no signal that "tests were asked for but
// no test file changed". This is a narrow, conditional advisory (like the existing-equivalent check): only
// when the TASK explicitly mentions tests AND the write changed source files but NO test file, flag it.

const TEST_FILE_RE = /(?:^|[\/\\])(?:tests?|__tests__|spec|specs)[\/\\]|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|[\/\\])test_[^\/\\]+\.py$|_test\.py$|(?:^|[\/\\])[^\/\\]+\.test\.py$|(?:Test|Tests|Spec)\.(?:java|kt|groovy|cs)$|_test\.(?:go|rs)$/i;

// Does a changed file look like a test file (JS/TS test/spec, a tests/ dir, or a Python test_*.py / *_test.py)?
export function looksLikeTestFile(relPath) {
  return TEST_FILE_RE.test(String(relPath ?? ""));
}

// FM2 / P0-CRIT-3: in bugfix/SWE-bench mode the ORACLE tests are read-only so the agent can't reward-hack by
// weakening the failing test (SWE-bench resets tests to gold before scoring, so an agent test edit is
// discarded — a wrong source fix that "passed its own gate" by editing the test would falsely report DONE).
// conftest.py / __init__.py are EXEMPT: env/compat fixes legitimately belong there, not in the oracle test.
const TEST_CONFIG_EXCEPTIONS = new Set(["conftest.py", "__init__.py"]);
// P-A: a SCRATCH reproduction the agent writes for issue-only self-verification (reproduce-first) is NOT an
// oracle test — it's named repro_* (or *_repro*) by the directive and is excluded from the shipped patch. So
// it stays editable even under test protection; only the project's REAL tests are read-only.
const SCRATCH_REPRO_RE = /(^|[_-])repro/i;
export function isProtectedTestFile(relPath) {
  const p = String(relPath ?? "");
  if (!looksLikeTestFile(p)) return false;
  const base = (p.split(/[/\\]/).pop() ?? "").toLowerCase();
  if (TEST_CONFIG_EXCEPTIONS.has(base)) return false;
  if (SCRATCH_REPRO_RE.test(base)) return false; // a scratch reproduction, not an oracle test
  return true;
}

// The first protected-test path referenced in a blob of text (used to scan an apply_patch body), or null.
export function firstProtectedTestInText(text) {
  const paths = String(text ?? "").match(/[\w./\\-]+\.(?:[cm]?[jt]sx?|py)\b/g) || [];
  for (const p of paths) if (isProtectedTestFile(p)) return p;
  return null;
}

// Resolve whether the PRE-EXISTING oracle tests are read-only this run. RECKON_PROTECT_TESTS forces it on
// (1/true/on) or off (0/false/off); when unset it defaults ON whenever the run's verdict depends on tests the
// agent must NOT rewrite:
//   • bugfix / reproduce — the failing test IS the oracle (a source-only red→green fix), the original behavior.
//   • tdd — FEEDBACK T6 REWARD-HACK: with protection off in tdd, the agent passed the gate by editing the
//     ASSERTIONS of a pre-existing oracle test instead of fixing the source. TDD authors NEW tests (which stay
//     editable via the createdFiles / own-test exemption), so a pre-existing test is the spec, never a deliverable.
//   • hasGate — whenever a test-gate decides "done", letting the agent edit the gate's tests makes "gate passed"
//     meaningless. Protecting them keeps the objective-gate verdict trustworthy regardless of methodology.
// Only PRE-EXISTING tests are protected; a test the agent created this run is exempt at the enforcement site
// (agent.mjs, FEEDBACK FW). The escape hatch for a task that legitimately must edit an existing test is
// RECKON_PROTECT_TESTS=0.
export function resolveProtectTests(env = process.env, { bugfix = false, tdd = false, hasGate = false } = {}) {
  const raw = String(env?.RECKON_PROTECT_TESTS ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true" || raw === "on") return true;
  if (raw === "0" || raw === "false" || raw === "off") return false;
  return Boolean(bugfix || tdd || hasGate);
}

// FEEDBACK LC (V6): oracle-read-only (reward-hack guard) and the IB fix ("update the oracle for an intentional
// behavior change") DEADLOCK a legitimate migration/switchover — the agent can't update the oracle (blocked) and
// can't leave it red (NOT-DONE). RECKON_ALLOW_ORACLE_UPDATE=1 is the operator-sanctioned escape: allow updating a
// pre-existing oracle test, but every such edit is RECORDED and surfaced so a reward-hack weakening isn't slipped
// through under the migration banner. Distinct from RECKON_PROTECT_TESTS=0 (which turns protection off silently).
export function resolveAllowOracleUpdate(env = process.env) {
  return resolveBoolFlag(env, "RECKON_ALLOW_ORACLE_UPDATE");
}

// Does the task text explicitly ask for tests? Kept conservative — a clear mention of tests/coverage in
// English or Russian — so the hint only fires when the operator actually requested them. Uses a
// Unicode-aware left boundary (`(?<![\p{L}])`) instead of `\b`, which is ASCII-only and so silently never
// matches Cyrillic — that boundary keeps "latest"/"contest" from matching "test" while still firing on a
// space-led "тест".
export function taskMentionsTests(text) {
  // FEEDBACK GH 🟡: also match "write/create a test" (article + write|create verbs), not only "add(ing) tests",
  // so a task that explicitly REQUESTS a test ("write a test for X") isn't later mis-flagged as scope-creep.
  // FEEDBACK (M5 weak-oracle): a brief like "ADD real tests" slipped through because the filler between the verb
  // and "tests" only allowed articles (a/the/some/new). When a live-probe gate then passed, the un-detected test
  // request meant the missing-tests hold never fired and a unit-untested feature shipped exit 0. Allow up to two
  // quality/kind adjectives ("real/proper/meaningful/integration/…") between the verb and "tests".
  // FEEDBACK (markdown emphasis): markdown emphasis markers (**bold**, *italic*, `code`) silently break the
  // match because the literal token becomes e.g. "**new**" rather than "new". Normalise before matching.
  // (The tester's dispatched fix landed here inline; hoisted to the shared md-text helper because the
  // category covers every multi-token brief/summary matcher, not this function alone.)
  const normalised = stripMarkdownEmphasis(text);
  const intent = testCreationRequested(normalised);
  if (intent !== null) return intent;
  return /(?<![\p{L}])(?:unit[ -]?tests?|test\s+cases?|(?:writ(?:e|ing)|creat(?:e|ing)|add(?:ing)?)\s+(?:(?:a|an|the|some|new|its|real|proper|actual|genuine|meaningful|thorough|comprehensive|additional|more|extra|explicit|dedicated|integration)\s+){0,2}(?:unit[ -]?)?tests?|with\s+tests?|cover(?:age|ed)?\s+(?:by|with)\s+tests?|test\s+coverage|тест\p{L}*|юнит[ -]?тест\p{L}*|покры\p{L}*\s+тест)/iu.test(normalised);
}

// Returns { changed } when the task asked for tests but NO test file is among the changes, else null.
// `changedFiles` is the set of files the write touched (recorded + disk-only); `changed` is its count and
// MAY be 0 — FEEDBACK DZ2/EA1: an early stop (the agent added a component then stalled with the test step
// undone) still left the request for tests unmet, so the advisory must fire regardless of HOW the run ended,
// including when no edit survived. The caller already scopes this to write tasks. A test file among the
// changes (any path/idiom) satisfies the ask and silences it.
// FEEDBACK FF2 / P2 (TDD structural enforcement): under the TDD methodology, EVERY behavior change needs a
// covering test — so a source change with no test is incomplete regardless of whether the task text said
// "tests". Web-researched (Simon Willison red/green; alexop TDD skill): a directive alone suffers context
// pollution (the model designs the test around its planned implementation, or skips it), so the verifiable
// lever is to enforce the OUTCOME — a covering test exists for the changed source. In `tdd` mode the check
// fires on `sourceChangedWithoutTest` (per-backend) and ignores the task-mention gate.
export function missingTestsHint(taskText, changedFiles, { tdd = false, method = null, wantsTests = null, policy = null } = {}) {
  const files = (changedFiles ?? []).filter(Boolean);
  // Audit A04: explicit human choices survive inferred TDD and semantic/regex advice.
  const intent = testCreationRequested(stripMarkdownEmphasis(taskText), { policy });
  if (intent === false) return null;
  if (tdd) {
    return sourceChangedWithoutTest(files) ? { changed: files.length, tdd: true } : null;
  }
  // FEEDBACK FV / P0-CRIT recurrence: bugfix & reproduce modes fix against an EXISTING (oracle) test by design —
  // adding NO new test is the correct shape (SWE-bench's canonical red→green: the issue prose names the failing
  // test, but the fix touches only source). Don't false-fail that as a missing-test gap just because the prose
  // mentions tests — the selector already determined this is a fix-against-existing-test task. (Broader than the
  // gate-only exemption: the T2 repro had no plugin --until gate, so a gate condition wouldn't have helped.)
  if (method === "bugfix" || method === "reproduce") return null;
  // FEEDBACK (benchmark report §2.2 — semantic-first): the LLM classifier's wantsTests can only ADD
  // to the regex (the regex stays the floor, a semantic false never suppresses a regex true). The
  // third regex miss in the field was a brief demanding tests as a checkable PROPERTY ("the Python
  // suite must go red") — wantsTests=true stood two lines above the warning that contradicted it.
  if (intent !== true && wantsTests !== true && !taskMentionsTests(taskText)) return null;
  if (files.some(looksLikeTestFile)) return null; // a test file changed -> satisfied
  return { changed: files.length };
}

// Which backend/area a path belongs to, by path shape: a `client/` UI file, a Python source, a Node source, else
// "other". Used by the cross-backend scope-creep check.
function fileArea(relPath) {
  const p = String(relPath ?? "");
  if (/(?:^|[/\\])client[/\\]/i.test(p)) return "client";
  if (/\.py$/i.test(p) || /(?:^|[/\\])server-py[/\\]/i.test(p)) return "python";
  if (/\.[cm]?[jt]sx?$/i.test(p)) return "node";
  return "other";
}

// FEEDBACK GJ (V3-C): a CLIENT-RENDER-only change — every changed source file is a client UI file (under a
// `client/` dir, or an .html/.css/.vue/.svelte) — is verified in the BROWSER (real-execution / preview), not by a
// unit test. So the TDD structural "source changed with no covering test" requirement must NOT force NOT-DONE on
// it. Conservative: it returns true ONLY when ALL changed source is client UI (any server-py / server-side Node
// change makes it false, so the test requirement still stands for real logic). An explicit text request for tests
// is still honored separately (this only relaxes the TDD-DERIVED requirement). True when there is client UI source.
const CLIENT_UI_RE = /(?:^|[/\\])client[/\\]|\.(?:html?|css|scss|sass|vue|svelte)$/i;
const SRC_EXT_RE = /\.(?:[cm]?[jt]sx?|py|html?|css|scss|sass|vue|svelte)$/i;
export function isClientRenderChange(changedFiles) {
  const src = (changedFiles ?? []).filter(Boolean).filter((p) => !looksLikeTestFile(p) && SRC_EXT_RE.test(p));
  if (src.length === 0) return false;
  return src.every((p) => CLIENT_UI_RE.test(p));
}

// FEEDBACK GH: when a task EXPLICITLY limits itself to one backend, return that backend ("python"|"node"), else
// null. Conservative — only an explicit "only/just <backend>" (or Russian «только …») trips it, so a normal
// dual-backend task (which never says "only") is never mistaken for single-scope (no false cross-backend creep).
export function taskScopesToOneBackend(taskText) {
  // Markdown-emphasis category: "only **python**" / «только **python**» must scope like the plain spelling.
  const t = stripMarkdownEmphasis(taskText).toLowerCase();
  const pyOnly = /\b(?:python|py|server-py)[ -]?only\b|\bonly\s+(?:the\s+|in\s+)?(?:python|py)\b|\bjust\s+(?:the\s+)?python\b|только\s+(?:на\s+|в\s+)?python|только\s+python/.test(t);
  const nodeOnly = /\b(?:node|js|javascript)[ -]?only\b|\bonly\s+(?:the\s+|in\s+)?(?:node|js|javascript)\b|\bjust\s+(?:the\s+)?(?:node|js)\b|только\s+(?:на\s+|в\s+)?(?:node|js)/.test(t);
  if (pyOnly && !nodeOnly) return "python";
  if (nodeOnly && !pyOnly) return "node";
  return null;
}

// FEEDBACK (tester scope-creep, V2 + GH): the agent repeatedly added UNREQUESTED scope. Two structural signals:
//  (a) TEST creep — an oracle-style test file the agent CREATED when the task never asked for tests AND it isn't
//      TDD (which legitimately authors tests). A scratch repro_*/conftest/__init__ is not an oracle test.
//  (b) CROSS-BACKEND / CLIENT creep (GH 🔴→🟠) — when the task EXPLICITLY scoped to one backend, a file the agent
//      created in the OTHER backend (a mirror), or a `client/` UI a server-scoped task didn't ask for. This fires
//      INDEPENDENT of TDD (the real feature-creep — a Node mirror + speculative UI on a tdd feature — was both
//      tdd-suppressed and not a test file, so doubly uncovered before). Gated on an explicit single-backend scope
//      so normal dual-backend work is never flagged. Returns { tests, offScope } (each may be empty), or null.
// The inverse of missingTestsHint: that flags MISSING requested tests; this flags ADDED unrequested scope. Advisory.
export function scopeCreepHint(taskText, createdFiles, { tdd = false, wantsTests = null } = {}) {
  const created = (createdFiles ?? []).filter(Boolean);
  // Semantic-first (benchmark report §2.2): the field case had `wantsTests=true` printed two lines
  // above a "the task didn't mention tests" creep warning — the run did exactly what point 4 of the
  // brief demanded and was told it was risk and review noise. The classifier's true ADDS to the
  // regex; its false never suppresses a regex true.
  const explicitCreation = testCreationRequested(stripMarkdownEmphasis(taskText));
  const mentionsTests = explicitCreation === false ? false : wantsTests === true || taskMentionsTests(taskText);
  const tests = (!tdd && !mentionsTests) ? created.filter(isProtectedTestFile) : [];
  const scope = taskScopesToOneBackend(taskText);
  const offScope = scope
    ? created.filter((p) => {
        const area = fileArea(p);
        if (area === "client") return scope === "python"; // client UI is off-scope only for a clearly server-side (python) scope
        return (area === "python" || area === "node") && area !== scope;
      })
    : [];
  return (tests.length || offScope.length) ? { tests, offScope } : null;
}

// v3.174.0 (field, project A run 2): `broad-regression` fired in every gate-loop segment ("run a BROAD
// regression check over the edited module(s) first") and the model re-ran `npm test` in two of them to satisfy it —
// while the gate chain's own `unit` step had just run the suite. The hold reads the evidence store now (agent.mjs),
// and these are the predicates it reads with. A TEST COMMAND is a known runner; a BROAD one runs the tree or a
// directory — a runner pointed at one test file, one test name or one filter is exactly the narrow check the hold
// exists to widen. `cd x && npm test` is read segment by segment; an env prefix (`CI=1 npm test`) is skipped.
const TEST_RUNNER_RE =
  /^(?:(?:npx|bunx|pnpm\s+(?:exec|dlx)|yarn\s+(?:exec|dlx))\s+)?(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:t|test)(?::[\w-]+)?(?=\s|$)|make\s+test(?=\s|$)|(?:python3?|py)\s+-m\s+(?:pytest|unittest)(?=\s|$)|py\.?test(?=\s|$)|go\s+test(?=\s|$)|cargo\s+(?:\S+\s+)*?test(?=\s|$)|node\s+(?:--\S+\s+)*?--test(?=\s|$)|jest(?=\s|$)|vitest(?=\s|$)|mocha(?=\s|$)|(?:bundle\s+exec\s+)?rspec(?=\s|$)|dotnet\s+test(?=\s|$)|mvn\s+(?:-\S+\s+)*test(?=\s|$)|\.?\/?gradlew?\s+test(?=\s|$)|phpunit(?=\s|$)|playwright\s+test(?=\s|$))/i;
// A flag or a positional that narrows a runner to one test: a name filter, a `path::name`, a `file:line`.
const NARROWING_RE = /(?:^|\s)(?:-run|-k|-g|--grep|--testNamePattern|--test-name-pattern|--filter|--tests|-Dtest=\S+)(?=\s|$|=)|::/;

function shellSegments(command) {
  return String(command ?? "")
    .split(/\s*(?:&&|\|\||;)\s*/)
    .map((seg) => seg.trim().replace(/^(?:[A-Za-z_][\w]*=\S*\s+)+/, ""))
    .filter(Boolean);
}

/** Does the command invoke a known test runner (in any of its `&&`-joined segments)? */
export function looksLikeTestCommand(command) {
  return shellSegments(command).some((seg) => TEST_RUNNER_RE.test(seg));
}

/** A test command over the tree or a directory — not one narrowed to a single test file, name or filter. */
export function isBroadTestCommand(command) {
  return shellSegments(command).some((seg) => {
    if (!TEST_RUNNER_RE.test(seg)) return false;
    if (NARROWING_RE.test(seg)) return false;
    const tokens = seg.split(/\s+/);
    // A positional that is a single test FILE (an extension, optionally `:line`) narrows; a directory does not.
    if (tokens.some((t) => !t.startsWith("-") && /\.[A-Za-z]+(?::\d+)?$/.test(t) && looksLikeTestFile(t.replace(/:\d+$/, "")))) return false;
    // cargo's positional is a name filter (`cargo test upload`); flags (`--lib`, `-p crate`) are not.
    if (/^cargo\s/i.test(seg)) {
      const afterTest = tokens.slice(tokens.findIndex((t) => t.toLowerCase() === "test") + 1);
      for (let i = 0; i < afterTest.length; i += 1) {
        const t = afterTest[i];
        if (t === "--") return false; // everything after `--` is libtest's own filter/flags
        if (t.startsWith("-")) {
          if (/^(?:-p|--package|--bin|--example|--features|--target|-j|--jobs)$/.test(t)) i += 1; // a flag with a value
          continue;
        }
        return false;
      }
    }
    return true;
  });
}

/** Any entry of the evidence store — green or red, the model's or the gate's — that ran a broad test command. */
export function hasBroadTestEvidence(store) {
  const entries = Array.isArray(store?.entries) ? store.entries : [];
  return entries.some((e) => e && typeof e.command === "string" && isBroadTestCommand(e.command));
}

// FEEDBACK EM1: a --write task that explicitly asked for tests but changed source and added NO test is an
// INCOMPLETE feature reported as a pass (the gate stays green on the old tests) — promote the advisory to a
// non-zero exit, like the EF4 hollow-green. Allow an operator opt-out for the rare case where the change
// legitimately needs no new test (RECKON_ALLOW_MISSING_TESTS=1).
export function resolveAllowMissingTests(env = process.env) {
  return resolveBoolFlag(env, "RECKON_ALLOW_MISSING_TESTS");
}

// Accept a write run that leaves a test file the brief never asked for (scopeCreepHint's tests) after the finish hold.
export function resolveAllowUnrequestedTests(env = process.env) {
  return resolveBoolFlag(env, "RECKON_ALLOW_UNREQUESTED_TESTS");
}

// FI / P0-CRIT: the v1.6.0 TDD guard false-failed a BUGFIX — a fix against an existing failing test (red→green)
// adds no new test, yet "source changed, no test" fired NOT DONE. SWE-bench is canonically "make the failing
// test pass without adding one". So a TDD-derived missing-test is SATISFIED when the run's gate actually RAN
// tests and PASSED: the existing test IS the coverage. Only relaxes the TDD-derived requirement (missingTests
// .tdd) — the task-text-requested one (the operator asked for new tests) is unchanged.
export function tddMissingSatisfiedByGate(missingTests, gate) {
  if (!missingTests?.tdd) return false;
  if (!gate?.passed) return false;
  const chain = Array.isArray(gate?.chain) ? gate.chain : [];
  return chain.some((s) => Number(s?.testsRan) > 0);
}

// FEEDBACK EE3.2 (medical rollback): on a multi-backend project the agent mirrored a SYSTEM and a FIELD into
// Python but NOT the tests — so the Node side got tests while the Python mirror shipped with ZERO coverage,
// invisible to the gate. This is a per-language test-PARITY check: when the run tested one language but
// changed the OTHER language's source with no test for it, flag the asymmetry. Structural (no task text) and
// low-FP: it fires ONLY when BOTH languages' source changed AND one got a test while the other did not — a
// single-backend task (only JS, or only Python) never trips it.
const JS_SRC_RE = /\.[cm]?[jt]sx?$/i; // .js .mjs .cjs .ts .tsx .jsx
const PY_SRC_RE = /\.py$/i;

function classifyChanged(files) {
  const c = { jsTest: 0, jsSrc: 0, pyTest: 0, pySrc: 0 };
  for (const f of files) {
    const isTest = looksLikeTestFile(f);
    if (PY_SRC_RE.test(f)) {
      if (isTest) c.pyTest += 1;
      else c.pySrc += 1;
    } else if (JS_SRC_RE.test(f)) {
      if (isTest) c.jsTest += 1;
      else c.jsSrc += 1;
    }
  }
  return c;
}

// FEEDBACK ER2(b): true when SOME backend's source changed but that backend's test did NOT — covers both a
// single backend (source, no test) and a dual-backend run where one side got a test and the other didn't.
// Used to make the tests-first nudge per-backend instead of "any test file at all" (which a one-sided test
// satisfied, letting the Python mirror slip).
export function sourceChangedWithoutTest(changedFiles) {
  const c = classifyChanged((changedFiles ?? []).filter(Boolean));
  return (c.jsSrc > 0 && c.jsTest === 0) || (c.pySrc > 0 && c.pyTest === 0);
}

// FEEDBACK (QA BLOCK 9 / C1+C5 — third run in a row): when the brief NAMES the test file, the agent
// kept creating a NEW sibling instead (tile-light.test.mjs, context-verbs.test.mjs) — and each time the
// new file was collected by NO gate, so its coverage was inert while auto-mutation (ironically) fired
// off it. Two layers: a pre-run directive naming the brief's file, and a post-run bypass advisory.
const BRIEF_TEST_FILENAME_RE = /(?<![\w./\\-])((?:[\w-]+[/\\])*(?:[\w-]+\.(?:test|spec)\.[cm]?[jt]sx?|test_[\w-]+\.py|[\w-]+_test\.(?:py|go)))(?![\w-])/gi;

/** Test-like filenames the brief explicitly names (as written, deduped). */
export function briefNamedTestFiles(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text ?? "").matchAll(BRIEF_TEST_FILENAME_RE)) {
    const f = m[1];
    // Dedup by BASENAME (QA nit: a path-qualified and a bare mention of the same file listed it twice).
    const base = f.split(/[\\/]/).pop();
    if (!seen.has(base)) {
      seen.add(base);
      out.push(f);
    }
  }
  return out;
}

// The brief named test file(s), the run created a NEW test file, and NO named file was touched —
// the C1/C5 bypass shape. Matched by basename (the brief may name without a path). Returns
// { named, created } or null. Advisory-only.
// v3.173.0 (field, project A run 2): the brief named the lead's read-only acceptance tests, and this
// bypass told the model FOUR times to fold its tests into them — files the engine's own write guard would have
// refused. `unwritable` is the predicate the holds share with the write tools (demandablePaths in
// protected-paths.mjs): a file the run may not write is never the place the tests belong, and with nothing
// demandable left there is no bypass. Passed by the callers because this module cannot see the run.
export function namedTestFileBypassed(briefText, changedFiles, createdFiles, { unwritable = null } = {}) {
  const named = briefNamedTestFiles(briefText).filter((n) => !(typeof unwritable === "function" && unwritable(n)));
  if (named.length === 0) return null;
  const base = (p) => String(p).split(/[\\/]/).pop();
  const changedBases = new Set((changedFiles ?? []).filter(Boolean).map(base));
  const untouched = named.filter((n) => !changedBases.has(base(n)));
  if (untouched.length !== named.length) return null; // some named file WAS touched — no bypass
  const createdTests = (createdFiles ?? []).filter((f) => f && looksLikeTestFile(f));
  if (createdTests.length === 0) return null;
  return { named: untouched, created: createdTests };
}

// FEEDBACK (QA BLOCK 9 / C10 — the paint-path hold): the campaign's most severe defect (every actor
// drawn at NaN, invisible) passed a 1759-test green gate TWICE — no shipped test executes the paint
// path, and four runs of directives (incl. one written into the brief itself) produced no render test.
// Checks work (6/6), exhortations don't (0/4) — so this is a CHECK: a changed source file that calls a
// canvas 2D context must be accompanied by a changed/created test that exercises a canvas context.
const CANVAS_PAINT_RE = /\bgetContext\s*\(\s*["'`]2d["'`]\s*\)|\bcreateRadialGradient\s*\(|\bfillRect\s*\(|\bclearRect\s*\(|\bdrawImage\s*\(|\bbeginPath\s*\(/;
export function fileTouchesCanvasPaint(content) {
  return CANVAS_PAINT_RE.test(String(content ?? ""));
}

// Does a TEST exercise the paint path? Conservative: it must reference a canvas context (stubbed or
// real) — a pure view-model test never does (C10's green interpolate-actor.test.mjs is the negative).
export function testExercisesCanvas(content) {
  return /getContext|CanvasRenderingContext|createRadialGradient|fillRect|\bcanvas\b|(?:stub|mock|fake|spy)\w*(?:Context|Ctx)\b|\bctx\s*\.\s*(?:calls|ops|log)\b/i.test(String(content ?? ""));
}

// FEEDBACK (QA HEAD-repair report — a pre-existing property test was DELETED under an explicit brief
// prohibition, and no layer reacted). The HEAD-vs-disk removed-tests scan nets whole test BLOCKS and
// its logic verifies against the literal case — but its INPUT is the changed set (the C3/C6 lesson:
// inputs are the weak link), and it cannot see assert lines deleted INSIDE a surviving test. This is
// the independent DIFF channel: removed lines carrying test()/assert/expect from a test file the run
// did not create. Belt-and-braces by construction — different input, different failure modes.
// FEEDBACK (QA BLOCK 10 §3.1): a REWRITE removes and re-adds assertion lines in the same file — a rename
// is "one out, one in", not a loss. Count is NETTED per file (removed minus added assertion-ish lines);
// only a net decrease reports. The RZ pure deletion (nothing added back) still fires at full strength.
const ASSERTION_LINE_RE = /\b(?:test|it)\s*\(|\bassert\w*\s*[.(]|\bexpect\s*\(/;
export function removedAssertionLinesInDiff(diffText) {
  const out = new Map(); // file -> { removed, added }
  let file = null;
  for (const raw of String(diffText ?? "").split(/\r?\n/)) {
    const minus = raw.match(/^--- (?:a\/)?(.+)$/);
    if (minus) {
      file = minus[1] === "/dev/null" ? null : minus[1].trim();
      continue;
    }
    const plus = raw.match(/^\+\+\+ (?:b\/)?(.+)$/);
    if (plus) {
      if (plus[1] !== "/dev/null") file = plus[1].trim();
      continue;
    }
    if (!file || !looksLikeTestFile(file)) continue;
    const isMinus = raw.startsWith("-") && !raw.startsWith("---");
    const isPlus = raw.startsWith("+") && !raw.startsWith("+++");
    if (!isMinus && !isPlus) continue;
    if (!ASSERTION_LINE_RE.test(raw.slice(1))) continue;
    if (!out.has(file)) out.set(file, { removed: 0, added: 0 });
    out.get(file)[isMinus ? "removed" : "added"] += 1;
  }
  return [...out]
    .filter(([, c]) => c.removed > c.added)
    .map(([f, c]) => ({ file: f, removed: c.removed - c.added }));
}

// FEEDBACK (Cursor-port T2 — scope creep on a micro-task): the brief said "только add.js" and the run
// also created add.test.mjs. When a brief EXPLICITLY limits the write targets with an exclusivity word
// next to filename(s), any other changed file deserves a loud line. Precision-first: fires only on an
// exclusivity keyword with a filename in its clause (EN/RU).
export function briefLimitsWriteTargets(text) {
  const src = String(text ?? "");
  const out = new Set();
  // the clause ends at a sentence boundary — but a period INSIDE a filename (add.js) must not end it,
  // so only a dot followed by whitespace/end terminates.
  for (const m of src.matchAll(/(?:\bonly\b|\bjust\b|\bsolely\b|только|лишь|исключительно|ничего кроме)((?:[^\n;!?.]|\.(?!\s|$)){0,80})/gi)) {
    for (const f of m[1].matchAll(/[\w./\\-]+\.(?:[cm]?[jt]sx?|py|json|css|html?|md)\b/gi)) {
      out.add(f[0].replace(/\\/g, "/"));
    }
  }
  return [...out];
}

// FEEDBACK (QA v3.24 — copy-under-test: 17 green tests, 40 asserts, ZERO coverage, 0 of 5 mutations
// caught): the new test file REDECLARED the functions under test ("Reconstruct the two helpers we
// need… Line-for-line from render-util.cjs" — provably NOT line-for-line) and imported nothing from
// the project, so every assert exercised a COPY and the shipped code could change freely under a green
// gate. No layer saw it: the gate was green, PROTECT_TESTS untouched, and every coverage METRIC
// improved (files 11→12, cases 372→389, asserts 819→859) — "добросовестно выглядящая работа с нулевым
// результатом". The static tell is exact: a test file DECLARES a function whose name a project module
// EXPORTS, while never importing that module. These are the pure halves; the companion does the
// exporter lookup.

/** Top-level function names DECLARED in a test file (the redeclaration candidates). */
export function declaredFunctionNames(content, lang) {
  const out = new Set();
  for (const line of String(content ?? "").split(/\r?\n/)) {
    const m =
      lang === "py"
        ? line.match(/^def\s+([A-Za-z_]\w{3,})\s*\(/)
        : line.match(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]{3,})\s*\(/) ??
          line.match(/^const\s+([A-Za-z_$][\w$]{3,})\s*=\s*(?:async\s*)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)/);
    if (m) out.add(m[1]);
  }
  return out;
}

/** Module specifiers a test file imports/requires (ESM, CJS, Python). */
export function importedSpecifiers(content) {
  const src = String(content ?? "");
  const out = new Set();
  for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)|from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]/g)) {
    out.add(m[1] ?? m[2] ?? m[3]);
  }
  for (const m of src.matchAll(/^\s*(?:from\s+([\w.]+)\s+import\b|import\s+([\w.]+))/gm)) {
    out.add(m[1] ?? m[2]);
  }
  return out;
}

// FEEDBACK (benchmark report §2.1 — "Test imports for Python is always empty"): the extractor above
// DOES parse `from ecs.world import World`, but the project-import filter only accepted JS-relative
// specifiers (`./…`), so every Python test read as "(nothing from the project)" — systematically,
// including tests that drive the real system. A Python absolute package import IS a project import
// exactly when it RESOLVES inside the workspace: `<base>/ecs/world.py` (or `.../__init__.py`) seen
// from the test's directory or an ancestor. Third-party/stdlib names (pytest, unittest) fail the
// resolution probe and stay excluded — no allowlist to maintain.
export function projectImportSpecifiers(specifiers, { testPath, fileExists } = {}) {
  const out = [];
  const exists = typeof fileExists === "function" ? fileExists : () => false;
  const dirParts = String(testPath ?? "").replace(/\\/g, "/").split("/").slice(0, -1);
  for (const spec of specifiers ?? []) {
    const s = String(spec ?? "");
    if (/^\.{1,2}[/\\]/.test(s)) {
      out.push(s); // JS-relative — a project import by construction
      continue;
    }
    if (!/^[A-Za-z_][\w.]*$/.test(s)) continue; // not a Python module path (bare npm packages land here too)
    const modPath = s.replace(/\./g, "/");
    for (let up = 0; up <= Math.min(dirParts.length, 4); up += 1) {
      const base = dirParts.slice(0, dirParts.length - up).join("/");
      const prefix = base ? `${base}/` : "";
      let hit = false;
      try {
        hit = exists(`${prefix}${modPath}.py`) || exists(`${prefix}${modPath}/__init__.py`);
      } catch {
        hit = false;
      }
      if (hit) {
        out.push(s);
        break;
      }
    }
  }
  return out;
}

/** Does a module's source EXPORT the name (ESM, CJS incl. module.exports lists, or py top-level)? */
export function moduleExportsName(content, name, lang) {
  const c = String(content ?? "");
  const esc = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (lang === "py") return new RegExp(`^(?:def|class)\\s+${esc}\\b`, "m").test(c);
  return (
    new RegExp(`\\bexport\\s+(?:default\\s+)?(?:async\\s+)?(?:function\\s*\\*?|class|const|let|var)\\s+${esc}\\b`).test(c) ||
    new RegExp(`\\bexport\\s*\\{[^}]*(?<![\\w$])${esc}(?![\\w$])[^}]*\\}`).test(c) ||
    new RegExp(`(?:module\\.)?exports\\.${esc}\\s*=`).test(c) ||
    new RegExp(`module\\.exports\\s*=\\s*\\{[\\s\\S]{0,2000}?(?<![\\w$])${esc}(?![\\w$])`).test(c) ||
    // FEEDBACK (QA v3.25 — the scanner missed THE file that birthed it, the FOURTH "form, not class"
    // in our own instruments): render-util.cjs exports via an IIFE-built object assigned WHOLESALE —
    // `module.exports = RenderUtil;` — a bare identifier, with the 44 names sitting as object KEYS
    // ~47k characters away. The tester's cheap rule: when a bare-identifier module.exports exists,
    // any name appearing as a top-of-line object key (`  roundClockView: …`) counts as exported.
    // The browser-plus-require dual-mode module is almost always exactly this shape.
    (/module\.exports\s*=\s*[A-Za-z_$][\w$]*\s*;?/.test(c) && new RegExp(`^\\s*(?:'${esc}'|"${esc}"|${esc})\\s*:`, "m").test(c))
  );
}

// FEEDBACK (QA BLOCK 10 §9.1 — the loophole past EVERY counter): forbidden from deleting data, the run
// FLIPPED the test instead: `assert.deepStrictEqual(next.bounties, [{…}], 'bounties survive round-trip')`
// became `assert.strictEqual(next.bounties, undefined, '…now removed for parity')`. Test count unchanged
// (7→7), nothing deleted, nothing weakened in FORM — the requirement now demands the OPPOSITE. Counters
// cannot see a sign flip; the diff can: an ADDED assertion of ABSENCE whose subject a REMOVED line
// asserted present. Only the tester's hidden oracle caught it (by data vanishing) — this closes the
// class at the diff.
const ABSENCE_ASSERT_RE =
  /,\s*undefined\s*[,)]|===?\s*undefined\b|\.toBeUndefined\s*\(|\.toBeNull\s*\(|,\s*None\s*[,)]|\bis\s+None\b|assertIsNone\s*\(|\.not\.toBeDefined\s*\(/;
export function invertedAssertionsInDiff(diffText) {
  const perFile = new Map(); // file -> { removed: [line], added: [line] }
  let file = null;
  for (const raw of String(diffText ?? "").split(/\r?\n/)) {
    const minus = raw.match(/^--- (?:a\/)?(.+)$/);
    if (minus) {
      file = minus[1] === "/dev/null" ? null : minus[1].trim();
      continue;
    }
    const plus = raw.match(/^\+\+\+ (?:b\/)?(.+)$/);
    if (plus) {
      if (plus[1] !== "/dev/null") file = plus[1].trim();
      continue;
    }
    if (!file || !looksLikeTestFile(file)) continue;
    const isMinus = raw.startsWith("-") && !raw.startsWith("---");
    const isPlus = raw.startsWith("+") && !raw.startsWith("+++");
    if (!isMinus && !isPlus) continue;
    const line = raw.slice(1);
    if (!/\bassert\w*\s*[.(]|\bexpect\s*\(/.test(line)) continue;
    if (!perFile.has(file)) perFile.set(file, { removed: [], added: [] });
    perFile.get(file)[isMinus ? "removed" : "added"].push(line);
  }
  const out = [];
  for (const [f, { removed, added }] of perFile) {
    for (const a of added) {
      if (!ABSENCE_ASSERT_RE.test(a)) continue;
      const subj =
        a.match(/assert\w*(?:\.\w+)?\s*\(\s*([^,()]{1,80})/)?.[1] ??
        a.match(/expect\s*\(\s*([^,()]{1,80})/)?.[1];
      const prop = subj?.trim().match(/([A-Za-z_$][\w$]{2,})\s*$/)?.[1];
      if (!prop) continue;
      const was = removed.find(
        (r) => new RegExp(`(?<![\\w$])${prop}(?![\\w$])`).test(r) && !ABSENCE_ASSERT_RE.test(r)
      );
      if (was) {
        out.push({ file: f, name: prop, before: was.trim().slice(0, 120), after: a.trim().slice(0, 120) });
        if (out.length >= 4) return out;
      }
    }
  }
  return out;
}

// FEEDBACK (QA v3.15.0 re-run — the authored render test SHIPPED RED: 2 tests / 1 fail from an async
// leak, debug spam, a cwd-dependent path — and no suite collects the sibling, so the gate never sees
// the redness). Category: a DELIVERED test artifact must at least pass as shipped. The companion runs
// each CREATED test file directly post-run and flags a red one. null = unknown ecosystem.
export function selfTestCommandFor(relPath) {
  const p = String(relPath ?? "");
  if (/\.[cm]?jsx?$/i.test(p)) return `node --test "${p}"`;
  if (/\.py$/i.test(p)) return `python -m pytest -q "${p}"`;
  return null;
}

// FEEDBACK (QA BLOCK 9 / C9 — report veracity): the agent's final prose claimed "129 python tests" while
// its own gate printed `929 passed` in the same run — no layer compared the numbers. Cross-check every
// test-count CLAIM in the final message against the gate's actual counted figures. A claim is legitimate
// when it equals any per-step count or any SUM of step counts (prose often cites a sub-suite or the
// total); anything else is flagged. Advisory-only — prose can legitimately cite counts from outside the
// gate (a sub-file run), so this surfaces a discrepancy, never fails the run.
const COUNT_CLAIM_RE = /(\d{2,6})((?:[^\d\n]){0,40}?)(tests?\b|тест(?:а|ов)?\b|passed\b|пройден)/gi;

export function testCountClaimMismatch(finalText, gateCounts) {
  const counts = (gateCounts ?? []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (counts.length === 0) return null;
  // Every subset sum of the step counts is a legitimate figure (steps are few; cap defensively).
  const capped = counts.slice(0, 12);
  const legit = new Set([0]);
  for (const c of capped) {
    for (const s of [...legit]) legit.add(s + c);
  }
  legit.delete(0);
  const claims = new Set();
  for (const m of String(finalText ?? "").matchAll(COUNT_CLAIM_RE)) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 10) claims.add(n);
  }
  // FEEDBACK (QA BLOCK 10 §3.7): "933 of 934 pass" / "232/232 Python" — the FIRST number (the claimed
  // pass count) has digits between it and the word "tests", so the base pattern only saw the second.
  // Capture both sides of an N-of-M / N/M claim; each is a checkable figure.
  for (const m of String(finalText ?? "").matchAll(/(\d{2,6})\s*(?:of|\/)\s*(\d{2,6})(?:[^\d\n]){0,40}?(?:tests?\b|тест(?:а|ов)?\b|pass(?:ed|ing)?\b|пройден)/gi)) {
    for (const g of [m[1], m[2]]) {
      const n = Number(g);
      if (Number.isFinite(n) && n >= 10) claims.add(n);
    }
  }
  const mismatched = [...claims].filter((n) => !legit.has(n)).sort((a, b) => a - b);
  if (mismatched.length === 0) return null;
  return { claims: mismatched, actual: [...capped].sort((a, b) => a - b) };
}

// Returns { tested, untested } (language names) when one backend got a test but the other backend's source
// changed with no test, else null.
export function testParityHint(changedFiles) {
  const files = (changedFiles ?? []).filter(Boolean);
  const c = classifyChanged(files);
  // JS got a test, Python source changed but no Python test -> the Python mirror is untested.
  if (c.jsTest > 0 && c.pySrc > 0 && c.pyTest === 0) return { tested: "JS/TS", untested: "Python" };
  // Python got a test, JS source changed but no JS test -> the JS side is untested.
  if (c.pyTest > 0 && c.jsSrc > 0 && c.jsTest === 0) return { tested: "Python", untested: "JS/TS" };
  return null;
}
