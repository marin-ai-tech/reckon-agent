// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveDiverseTests,
  detectRunner,
  selectDiverseTarget,
  diverseTestPath,
  diverseRunCommand,
  buildDiverseTestPrompt,
  sanitizeGeneratedTest,
  classifyDiverseResult
} from "../scripts/lib/diverse-tests.mjs";
import { runChangedFiles } from "../scripts/lib/skills-learn.mjs";
import { looksLikeTestFile } from "../scripts/lib/test-hint.mjs";

// FEEDBACK (tester — diverse test-gen): an INDEPENDENT model call writes acceptance tests from the TASK and runs
// them against the produced code, so the test author isn't the code author. Pure core below.

test("resolveDiverseTests: opt-in, off by default", () => {
  assert.equal(resolveDiverseTests({}), false);
  assert.equal(resolveDiverseTests({ RECKON_DIVERSE_TESTS: "1" }), true);
  assert.equal(resolveDiverseTests({ RECKON_DIVERSE_TESTS: "on" }), true);
  assert.equal(resolveDiverseTests({ RECKON_DIVERSE_TESTS: "0" }), false);
});

test("detectRunner: pytest / node --test from the gate chain; else null", () => {
  assert.equal(detectRunner([{ command: "python -m pytest -q" }]), "python");
  assert.equal(detectRunner([{ command: "pytest tests/" }]), "python");
  assert.equal(detectRunner([{ command: "node --test tests/" }]), "node");
  assert.equal(detectRunner([{ command: "python -m pytest" }, { command: "node --test" }]), "python", "first recognized wins (python)");
  assert.equal(detectRunner([{ command: "make check" }]), null, "unknown runner → null (skip)");
  assert.equal(detectRunner([]), null);
});

// FEEDBACK (tester v2.52 P1): both auto-mutation and diverse-tests sourced their changed-set from `git diff`, which
// OMITS untracked new files — so a greenfield module (the case they guard) silently no-op'd. The fix sources the set
// from the run's own accounting (`runChangedFiles`), which includes new files. This composes the two shipped pieces
// exactly as the companion now wires them, exercising the real greenfield path the unit tests previously skipped.
test("greenfield regression: a NEW untracked module is reachable via runChangedFiles (not git diff)", () => {
  // a greenfield run: the agent CREATED a source + a test, both untracked → `git diff` would list NEITHER.
  const agentResult = { touchedFiles: ["station14/server/stamina.mjs", "station14/server/stamina.test.mjs"], editedFiles: [] };
  const changed = runChangedFiles(agentResult, []);
  const headNull = () => null; // every file is brand-new this run (getFileAtHead == null)
  // diverse-tests: the new SOURCE is now selected (returned null before the fix — git diff omitted it)
  assert.equal(selectDiverseTarget(changed, { getFileAtHead: headNull, runner: "node" }), "station14/server/stamina.mjs");
  // auto-mutation: a brand-new UNTRACKED test file now counts as agent-authored this run
  const authoredNewTest = changed.some((rel) => looksLikeTestFile(rel) && headNull(rel) == null);
  assert.ok(authoredNewTest, "a new untracked test file is detected as self-authored (the escalation trigger)");
});

test("selectDiverseTarget: prefers a NEW non-test source in the runner's language", () => {
  const changed = ["src/util.test.mjs", "src/discount.mjs", "README.md", "src/legacy.mjs"];
  const head = (f) => (f === "src/discount.mjs" ? null : "old content"); // discount.mjs is new this run
  assert.equal(selectDiverseTarget(changed, { getFileAtHead: head, runner: "node" }), "src/discount.mjs", "new source preferred");
  // no new file → first changed source of the language
  assert.equal(selectDiverseTarget(["a.mjs", "b.mjs"], { getFileAtHead: () => "x", runner: "node" }), "a.mjs");
  // language filter + test-file exclusion
  assert.equal(selectDiverseTarget(["only.test.mjs", "data.json"], { getFileAtHead: () => null, runner: "node" }), null);
  assert.equal(selectDiverseTarget(["svc.py", "app.mjs"], { getFileAtHead: () => null, runner: "python" }), "svc.py", "python runner picks .py");
});

test("diverseTestPath: placed next to the target, distinctive, not auto-discovered", () => {
  assert.equal(diverseTestPath("src/discount.mjs", "node"), "src/__reckon_diverse_probe.mjs");
  assert.equal(diverseTestPath("pkg/svc.py", "python"), "pkg/_reckon_diverse_probe.py");
  assert.equal(diverseTestPath("top.mjs", "node"), "__reckon_diverse_probe.mjs", "no dir → repo root");
});

test("diverseRunCommand: quotes the path, right runner", () => {
  assert.match(diverseRunCommand("node", "src/__reckon_diverse_probe.mjs"), /^node --test "src\/__reckon_diverse_probe\.mjs"$/);
  assert.match(diverseRunCommand("python", "pkg/_reckon_diverse_probe.py"), /^python -m pytest -q "pkg\/_reckon_diverse_probe\.py"$/);
});

test("buildDiverseTestPrompt: independent framing, imports hint, spec-not-impl instruction", () => {
  const p = buildDiverseTestPrompt({ task: "10% off over $100", targetRel: "src/discount.mjs", targetSource: "export function discount(){}", runner: "node", targetBasename: "discount.mjs" });
  assert.match(p, /INDEPENDENT test author/);
  assert.match(p, /do NOT trust/i);
  assert.match(p, /follow the TASK/);
  assert.match(p, /\.\/discount\.mjs/, "relative import hint for node");
  assert.match(p, /10% off over \$100/);
  const py = buildDiverseTestPrompt({ task: "t", targetRel: "svc.py", targetSource: "def f(): ...", runner: "python", targetBasename: "svc.py" });
  assert.match(py, /from svc import/, "python import hint");
  assert.match(py, /test_\*/);
});

test("sanitizeGeneratedTest: strips fences, requires the target + a test form, else null", () => {
  const good = "import test from 'node:test';\nimport {discount} from './discount.mjs';\ntest('x',()=>{ assert.equal(discount(200),180); });";
  assert.equal(sanitizeGeneratedTest("```js\n" + good + "\n```", { runner: "node", targetBasename: "discount.mjs" }), good);
  // references target but has no test/assert form → null
  assert.equal(sanitizeGeneratedTest("import './discount.mjs'; const x=1;", { runner: "node", targetBasename: "discount.mjs" }), null);
  // doesn't reference the module under test → null
  assert.equal(sanitizeGeneratedTest("import test from 'node:test'; test('x',()=>assert.ok(true));", { runner: "node", targetBasename: "discount.mjs" }), null);
  // too short → null
  assert.equal(sanitizeGeneratedTest("assert", { runner: "node", targetBasename: "discount.mjs" }), null);
});

test("classifyDiverseResult: pass / clean-fail / inconclusive (broken test never alarms)", () => {
  assert.equal(classifyDiverseResult({ ran: true, exitCode: 0, output: "ok" }).verdict, "pass");
  assert.equal(classifyDiverseResult({ ran: false }).verdict, "inconclusive");
  // a genuine assertion failure → fail
  assert.equal(classifyDiverseResult({ ran: true, exitCode: 1, output: "AssertionError [ERR_ASSERTION]: 50 !== 45\n1 failed" }).verdict, "fail");
  // a BROKEN generated test (import error) → inconclusive, NOT fail
  assert.equal(classifyDiverseResult({ ran: true, exitCode: 1, output: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module './discount.mjs'" }).verdict, "inconclusive");
  assert.equal(classifyDiverseResult({ ran: true, exitCode: 2, output: "ModuleNotFoundError: No module named 'svc'" }).verdict, "inconclusive");
  assert.equal(classifyDiverseResult({ ran: true, exitCode: 5, output: "collected 0 items" }).verdict, "inconclusive");
});
