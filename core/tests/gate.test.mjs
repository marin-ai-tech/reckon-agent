// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  GATE_PRESETS,
  resolveMaxGateLoops,
  scaledGateLoops,
  resolveGateCommand,
  buildGateContinuePrompt,
  summarizeGate,
  parseGateStep,
  resolveGateChain,
  runGateChain,
  summarizeGateChain,
  countTestsRun,
  resolveGateStepTimeoutMs,
  resolveAllowZeroTests,
  resolveAutoRevert,
  shouldAttemptAutoRevert,
  trialAutoRevert,
  resolveLuckyPassCheck,
  shouldAttemptLuckyPassCheck,
  trialLuckyPass,
  withFreshPycachePrefix,
  missingNamedTestPaths,
  gateInfrastructureFailure,
  expandGateGlobs
} from "../scripts/lib/gate.mjs";
import { runShellLine, venvBinDir, venvAugmentedEnv } from "../scripts/lib/process.mjs";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

// loops! (https://loops.elorm.xyz) — objective command exit-gate: loop the agent until a verification
// command passes, turning the model's subjective finish() into an objective exit condition.

test("resolveMaxGateLoops: default 3, env-overridable, clamped 1..10", () => {
  assert.equal(resolveMaxGateLoops({}), 3);
  assert.equal(resolveMaxGateLoops({ RECKON_MAX_GATE_LOOPS: "1" }), 1);
  assert.equal(resolveMaxGateLoops({ RECKON_MAX_GATE_LOOPS: "6" }), 6);
  assert.equal(resolveMaxGateLoops({ RECKON_MAX_GATE_LOOPS: "0" }), 1, "clamped up to 1");
  assert.equal(resolveMaxGateLoops({ RECKON_MAX_GATE_LOOPS: "50" }), 10, "clamped down to 10");
  assert.equal(resolveMaxGateLoops({ RECKON_MAX_GATE_LOOPS: "junk" }), 3, "garbage -> default");
});

test("withFreshPycachePrefix: fresh unique PYTHONPYCACHEPREFIX per call, no-bytecode flag, base env preserved (tester P0-CRIT-2)", () => {
  const a = withFreshPycachePrefix({ PATH: "/x", FOO: "bar" });
  const b = withFreshPycachePrefix({ PATH: "/x", FOO: "bar" });
  assert.equal(a.FOO, "bar", "base env preserved");
  assert.equal(a.PATH, "/x");
  assert.equal(a.PYTHONDONTWRITEBYTECODE, "1");
  assert.ok(a.PYTHONPYCACHEPREFIX && a.PYTHONPYCACHEPREFIX.includes("reckon-gate-pyc"));
  assert.notEqual(a.PYTHONPYCACHEPREFIX, b.PYTHONPYCACHEPREFIX, "each call gets a fresh prefix");
});

test("runGateChain: each step runs with a relocated fresh bytecode cache so stale .pyc can't fail it (tester P0-CRIT-2)", async () => {
  const seenEnvs = [];
  const fakeRun = async (command, options) => {
    seenEnvs.push(options.env);
    return { status: 0, stdout: "collected 3 items\n3 passed", stderr: "" };
  };
  const res = await runGateChain(
    [{ name: "py", command: "pytest -q" }],
    { cwd: "/repo", env: { PATH: "/usr/bin" } },
    fakeRun
  );
  assert.equal(res.passed, true);
  assert.equal(seenEnvs[0].PATH, "/usr/bin", "the caller's env is preserved");
  assert.ok(seenEnvs[0].PYTHONPYCACHEPREFIX, "gate runs with a relocated pycache prefix");
  assert.equal(seenEnvs[0].PYTHONDONTWRITEBYTECODE, "1");
});

test("venvBinDir / venvAugmentedEnv: prepend a workspace venv so agent + gate use the SAME interpreter (tester P0-CRIT-2 #3)", () => {
  const isWin = process.platform === "win32";
  const sub = isWin ? "Scripts" : "bin";
  const py = isWin ? "python.exe" : "python";
  const root = path.join("/proj", "ws");
  // a fake existsSync that only "sees" /proj/ws/.venv/<bin>/<python>
  const fakeExists = (p) => p === path.join(root, ".venv", sub, py);
  const bin = venvBinDir(root, fakeExists);
  assert.equal(bin, path.join(root, ".venv", sub), "detects the .venv bin dir");
  // no venv -> null and env unchanged (the SWE-bench Docker case)
  assert.equal(venvBinDir(root, () => false), null);
  const base = { PATH: "/usr/bin", FOO: "x" };
  // v3.30.0: BROWSER=none joins every subprocess env (headless children must not reach the screen).
  assert.deepEqual(venvAugmentedEnv(root, base, () => false), { ...base, BROWSER: "none" },
    "no venv -> non-secret env returned intact (fresh copy) + the no-browser guard");
  const aug = venvAugmentedEnv(root, base, fakeExists);
  const sep = isWin ? ";" : ":";
  assert.ok(aug.PATH.startsWith(path.join(root, ".venv", sub) + sep), "venv bin is prepended to PATH");
  assert.equal(aug.FOO, "x", "base env preserved");
  assert.ok(aug.VIRTUAL_ENV, "VIRTUAL_ENV is set");
  // FEEDBACK (audit P1): secret-shaped vars are stripped from any subprocess env (the API key must never reach a child).
  const withSecret = venvAugmentedEnv(root, { PATH: "/usr/bin", RECKON_API_KEY: "sk-live", FOO: "x" }, () => false);
  assert.equal(withSecret.RECKON_API_KEY, undefined, "RECKON_API_KEY stripped from subprocess env");
  assert.equal(withSecret.FOO, "x", "non-secret vars survive");
  const kept = venvAugmentedEnv(root, { PATH: "/usr/bin", MY_TOKEN: "t", RECKON_ENV_KEEP: "MY_TOKEN" }, () => false);
  assert.equal(kept.MY_TOKEN, "t", "RECKON_ENV_KEEP escape hatch preserves a named secret var");
});

test("resolveGateCommand: --until > --gate-preset > RECKON_GATE; null when none", () => {
  assert.equal(resolveGateCommand({}, {}), null, "no gate configured");
  assert.deepEqual(resolveGateCommand({ until: "npm test" }, {}), { command: "npm test", source: "until" });
  assert.deepEqual(resolveGateCommand({ preset: "test" }, {}), { command: GATE_PRESETS.test, source: "preset:test" });
  assert.deepEqual(resolveGateCommand({}, { RECKON_GATE: "make check" }), { command: "make check", source: "env" });
  // precedence: an explicit --until wins over a preset and the env.
  assert.equal(resolveGateCommand({ until: "node --test", preset: "lint" }, { RECKON_GATE: "x" }).command, "node --test");
  assert.equal(resolveGateCommand({ preset: "LINT" }, {}).command, GATE_PRESETS.lint, "preset name is case-insensitive");
});

test("resolveGateCommand: an unknown preset throws (a typo must not silently run no gate)", () => {
  assert.throws(() => resolveGateCommand({ preset: "tetst" }, {}), /Unknown --gate-preset 'tetst'/);
});

test("buildGateContinuePrompt: names the command, forbids weakening it, includes the output tail", () => {
  const out = Array.from({ length: 60 }, (_, i) => `line ${i}`).join("\n");
  const prompt = buildGateContinuePrompt("npm test", out, 10);
  assert.match(prompt, /`npm test` is the exit gate/);
  assert.match(prompt, /Do NOT modify, weaken, skip, or delete/);
  assert.match(prompt, /First DIAGNOSE, then fix/, "EH2: demands a hypothesis before editing");
  assert.match(prompt, /do NOT delete any other existing passing test/, "EH2/EG4: forbids deleting other tests");
  // FEEDBACK FD4: after already changing source, a symmetric round-trip failure points at the test's own expectation
  assert.match(prompt, /suspect the TEST'S OWN EXPECTATION/, "FD4: question your own test on a symmetric round-trip failure");
  assert.match(prompt, /NOT the same as weakening a test/, "FD4: preserves the anti-gaming rule");
  assert.match(prompt, /line 59/, "keeps the tail");
  assert.doesNotMatch(prompt, /line 0\b/, "drops the head beyond the tail window");
  assert.match(buildGateContinuePrompt("x", "", 5), /\(no output captured\)/);
});

// FEATURE H (Qwen-mined): the gate-continue prompt leads with a targeted fault diagnosis.
test("buildGateContinuePrompt: injects a fault-classification diagnosis to steer the fix (H)", () => {
  const logic = buildGateContinuePrompt("pytest", "AssertionError: expected 5 but got 4", 40, { editsApplied: 2 });
  assert.match(logic, /DIAGNOSIS \(agent\/wrong_logic\):/);
  const env = buildGateContinuePrompt("pytest", "bash: pytest: command not found", 40, { editsApplied: 2 });
  assert.match(env, /DIAGNOSIS \(environment\/tooling\):/);
  const none = buildGateContinuePrompt("pytest", "some opaque failure", 40, { editsApplied: 2 });
  assert.doesNotMatch(none, /DIAGNOSIS/, "no diagnosis line when the cause is unrecognised");
});

test("summarizeGate: normalises the footer/payload shape", () => {
  assert.deepEqual(summarizeGate({ command: "npm test", passed: true, loops: 2, exitCode: 0 }), {
    command: "npm test",
    passed: true,
    loops: 2,
    exitCode: 0
  });
  assert.deepEqual(summarizeGate({ command: "x" }), { command: "x", passed: false, loops: 0, exitCode: null });
});

// ---- chain gate (--until-all) ----

test("parseGateStep: splits a `name=cmd` step but leaves a command's own `=` intact", () => {
  assert.deepEqual(parseGateStep("lint=npm run lint"), { name: "lint", command: "npm run lint" });
  assert.deepEqual(parseGateStep("test=node --test x"), { name: "test", command: "node --test x" });
  // a command that itself contains `=` (no bare-identifier name before it) is taken verbatim, auto-named.
  assert.deepEqual(parseGateStep("eslint . --max-warnings=0"), { name: "eslint", command: "eslint . --max-warnings=0" });
  assert.deepEqual(parseGateStep("npm test"), { name: "npm", command: "npm test" });
  // first `=` splits the name; the command keeps its later `=`.
  assert.deepEqual(parseGateStep("lint=eslint --max-warnings=0"), { name: "lint", command: "eslint --max-warnings=0" });
});

test("resolveGateChain: --until-all builds an ordered chain; falls back to a one-step chain", () => {
  assert.deepEqual(resolveGateChain({ untilAll: ["lint=npm run lint", "test=node --test x"] }, {}), [
    { name: "lint", command: "npm run lint" },
    { name: "test", command: "node --test x" }
  ]);
  // a single --until / preset resolves to a one-step chain through the same machinery.
  assert.deepEqual(resolveGateChain({ until: "node --test x" }, {}), [{ name: "node", command: "node --test x" }]);
  assert.deepEqual(resolveGateChain({ preset: "test" }, {}), [{ name: "test", command: GATE_PRESETS.test }]);
  assert.equal(resolveGateChain({}, {}), null);
  // --until-all takes precedence over a single --until.
  assert.equal(resolveGateChain({ untilAll: ["a=x"], until: "y" }, {}).length, 1);
  assert.equal(resolveGateChain({ untilAll: ["a=x"], until: "y" }, {})[0].command, "x");
});

test("runGateChain: runs in order, stops at the first failure, surfaces that step (FEEDBACK chain)", async () => {
  const fakeExit = (codes) => {
    const seq = [...codes];
    return (command) => ({ status: seq.shift(), stdout: `out:${command}`, stderr: "" });
  };
  const steps = [{ name: "lint", command: "L" }, { name: "test", command: "T" }, { name: "build", command: "B" }];
  const allPass = await runGateChain(steps, {}, fakeExit([0, 0, 0]));
  assert.equal(allPass.passed, true);
  assert.equal(allPass.steps.length, 3);
  assert.equal(allPass.failed, null);
  const failMid = await runGateChain(steps, {}, fakeExit([0, 1, 0]));
  assert.equal(failMid.passed, false);
  assert.equal(failMid.steps.length, 2, "stops at the failing step — build never runs");
  assert.deepEqual({ name: failMid.failed.name, command: failMid.failed.command }, { name: "test", command: "T" });
  assert.match(failMid.failed.output, /out:T/);
});

test("runGateChain: onStep receives per-step diagnostics for each step run (FEEDBACK DY2)", async () => {
  const run = (command, options) => ({
    status: command === "T" ? 1 : 0,
    stdout: `out:${command}`,
    stderr: command === "T" ? "boom" : ""
  });
  const steps = [{ name: "lint", command: "L" }, { name: "test", command: "T" }, { name: "build", command: "B" }];
  const seen = [];
  const result = await runGateChain(steps, { cwd: "/work" }, run, (s) => seen.push(s));
  assert.equal(result.passed, false);
  // build never runs, so onStep is called exactly for the steps that ran (lint, test) — not the skipped one.
  assert.equal(seen.length, 2, "onStep fires only for steps that actually ran");
  assert.deepEqual(
    seen.map((s) => [s.name, s.exitCode, s.passed, s.cwd]),
    [["lint", 0, true, "/work"], ["test", 1, false, "/work"]]
  );
  assert.equal(seen[1].stdout, "out:T", "stdout is forwarded for the failing step");
  assert.equal(seen[1].stderr, "boom", "stderr is forwarded for the failing step");
});

test("runGateChain: onStep is optional — omitting it does not throw", async () => {
  const run = () => ({ status: 0, stdout: "", stderr: "" });
  await assert.doesNotReject(() => runGateChain([{ name: "a", command: "A" }], {}, run));
});

// FEEDBACK (Cursor field report): the gate re-runs the PROJECT's commands after every attempt — a
// browser-opening auth helper inside them reopened account.aliyun.com once per loop. Gate children
// run with BROWSER=none so a headless loop cannot reach the operator's screen.
test("runGateChain: gate steps run with BROWSER=none in their env (headless loop, no browser windows)", async () => {
  let captured = null;
  const run = (command, options) => {
    captured = options?.env ?? null;
    return { status: 0, stdout: "1 passing", stderr: "" };
  };
  await runGateChain([{ name: "test", command: "T" }], {}, run);
  assert.equal(captured?.BROWSER, "none");
  // The sanctioned-outbound tier lifts it — same boundary as the command-level guard.
  await runGateChain([{ name: "test", command: "T" }], { env: { RECKON_ALLOW_OUTBOUND: "1", BROWSER: "chrome" } }, run);
  assert.equal(captured?.BROWSER, "chrome");
});

// v3.168.0 (field): `--until "gofmt -w *.go"` through cmd.exe — gofmt got the literal `*.go`, exited 2, and the
// engine ran three fix loops and the run timeout on a red no edit could turn green. A failure ABOUT THE COMMAND
// is the operator's, reported once and never looped; and on Windows a bare glob is expanded by the engine.
test("gateInfrastructureFailure: a program not found, an unexpanded glob, cmd.exe's 'not recognized' — and a red that IS the code's", () => {
  const gofmt = { status: 2, stdout: "", stderr: "CreateFile *.go: The filename, directory name, or volume label syntax is incorrect.\n" };
  assert.match(gateInfrastructureFailure(gofmt, "gofmt -w *.go"), /an unexpanded glob/);
  assert.match(gateInfrastructureFailure({ status: 1, stdout: "", stderr: "'gofmt' is not recognized as an internal or external command,\noperable program or batch file.\n" }, "gofmt -l ."), /cmd\.exe: not recognized/);
  assert.match(gateInfrastructureFailure({ status: 127, stdout: "", stderr: "sh: 1: gofmt: not found\n" }, "gofmt -l ."), /exit 127/);
  assert.match(gateInfrastructureFailure({ status: 9009, stdout: "", stderr: "" }, "x"), /9009/);
  assert.match(gateInfrastructureFailure({ status: 1, stdout: "", stderr: "", error: Object.assign(new Error("spawn gofmt ENOENT"), { code: "ENOENT" }) }, "gofmt"), /ENOENT/);
  assert.match(gateInfrastructureFailure({ status: 1, stdout: "", stderr: "bash: pytest: command not found\n" }, "pytest -q"), /command not found/);
  // The code's own red is not infrastructure.
  assert.equal(gateInfrastructureFailure({ status: 1, stdout: "FAIL: TestUpload (0.00s)\n    file_test.go:12: expected archive=false\n", stderr: "" }, "go test ./..."), null);
  assert.equal(gateInfrastructureFailure({ status: 2, stdout: "", stderr: "./file.go:10:2: undefined: Foo\n" }, "go build ./..."), null);
  assert.equal(gateInfrastructureFailure({ status: 0, stdout: "ok", stderr: "" }, "go test"), null);
});

test("runGateChain: a step that cannot run is failed with the reason and flagged, so the loop never starts; a glob is expanded on Windows", async () => {
  const calls = [];
  const run = (command) => {
    calls.push(command);
    return { status: 2, stdout: "", stderr: "CreateFile *.go: The filename, directory name, or volume label syntax is incorrect.\n" };
  };
  const result = await runGateChain([{ name: "format", command: "gofmt -w *.go" }, { name: "test", command: "go test ./..." }], { cwd: "/nowhere" }, run);
  assert.equal(result.passed, false);
  assert.equal(result.failed.name, "format");
  assert.match(result.failed.infrastructure, /an unexpanded glob/);
  assert.match(result.failed.output, /cannot RUN on this host: an unexpanded glob .* not the code's/);
  assert.equal(result.steps[0].infrastructure, result.failed.infrastructure);
  assert.equal(calls.length, 1, "the chain stops there");
  const summary = summarizeGateChain(result, 0);
  assert.match(summary.failedInfrastructure, /unexpanded glob/);
  // The expansion: on win32 `*.go` becomes the files; a quoted pattern, a -p value, `**` and a no-match stay.
  const fsImpl = { readdirSync: (dir) => (dir.endsWith("src") ? ["b.go", "a.go", "README.md"] : ["main.go", "main_test.go", "go.mod"]) };
  assert.equal(expandGateGlobs("gofmt -w *.go", "/ws", { platform: "win32", fsImpl }), "gofmt -w main.go main_test.go");
  assert.equal(expandGateGlobs("gofmt -l src/*.go", "/ws", { platform: "win32", fsImpl }), "gofmt -l src/a.go src/b.go");
  assert.equal(expandGateGlobs("python -m unittest discover -s tests -p test_*.py", "/ws", { platform: "win32", fsImpl }), "python -m unittest discover -s tests -p test_*.py", "a -p value is the program's pattern");
  assert.equal(expandGateGlobs('pytest -k "test_*"', "/ws", { platform: "win32", fsImpl }), 'pytest -k "test_*"', "quoted stays");
  assert.equal(expandGateGlobs("eslint **/*.js", "/ws", { platform: "win32", fsImpl }), "eslint **/*.js", "** is left to the program");
  assert.equal(expandGateGlobs("gofmt -w *.rs", "/ws", { platform: "win32", fsImpl }), "gofmt -w *.rs", "no match — the program's own error says so");
  assert.equal(expandGateGlobs("gofmt -w *.go", "/ws", { platform: "linux", fsImpl }), "gofmt -w *.go", "a POSIX shell expands it itself");
});

test("runGateChain: a timed-out step is surfaced as a failure with a TIMED OUT marker (FEEDBACK EE2.1)", async () => {
  const run = (command) => ({ status: 1, signal: "SIGKILL", stdout: "", stderr: "", timedOut: true });
  const result = await runGateChain([{ name: "py", command: "PY" }], {}, run);
  assert.equal(result.passed, false);
  assert.equal(result.failed.timedOut, true);
  assert.match(result.failed.output, /TIMED OUT and its process tree was killed/);
});

test("countTestsRun: parses the common runner summaries, returns null for unknown output (FEEDBACK ED2)", () => {
  // python unittest — including the all-important 0-test signal
  assert.equal(countTestsRun("Ran 93 tests in 0.412s\n\nOK"), 93);
  assert.equal(countTestsRun("\nRan 0 tests in 0.000s\n\nOK"), 0);
  // pytest
  assert.equal(countTestsRun("===== no tests ran in 0.01s ====="), 0);
  assert.equal(countTestsRun("collected 12 items\n....\n12 passed"), 12);
  // node:test (both forms)
  assert.equal(countTestsRun("ℹ tests 27\nℹ pass 27"), 27);
  assert.equal(countTestsRun("# tests 0\n# pass 0"), 0);
  // jest / vitest
  assert.equal(countTestsRun("Tests:       8 passed, 8 total"), 8);
  assert.equal(countTestsRun("Tests  5 passed (5)"), 5);
  // unknown output -> null (never guess a number)
  assert.equal(countTestsRun("Build succeeded.\nDone in 1.2s"), null);
  assert.equal(countTestsRun(""), null);
});

test("runGateChain: attaches testsRan parsed from each step's output (FEEDBACK ED2)", async () => {
  const run = (command) =>
    command === "PY"
      ? { status: 0, stdout: "Ran 7 tests in 0.010s\nOK", stderr: "" }
      : { status: 0, stdout: "ℹ tests 40\nℹ pass 40", stderr: "" };
  const result = await runGateChain([{ name: "node", command: "N" }, { name: "py", command: "PY" }], {}, run);
  assert.equal(result.passed, true);
  assert.deepEqual(result.steps.map((s) => [s.name, s.testsRan]), [["node", 40], ["py", 7]]);
  // null when no summary is present (a lint/build step) -> not treated as hollow, still passes
  const r2 = await runGateChain([{ name: "lint", command: "L" }], {}, () => ({ status: 0, stdout: "ok", stderr: "" }));
  assert.equal(r2.steps[0].testsRan, null);
  assert.equal(r2.passed, true);
});

test("runGateChain: a 0-test pass is a HOLLOW failure, not a green (FEEDBACK EF4)", async () => {
  const run = () => ({ status: 0, stdout: "Ran 0 tests in 0.000s\nOK", stderr: "" });
  const result = await runGateChain([{ name: "py", command: "py -m unittest discover -p 'test_*.py'" }], {}, run);
  assert.equal(result.passed, false, "exit 0 with 0 tests must NOT pass");
  assert.equal(result.steps[0].hollow, true);
  assert.equal(result.failed.hollow, true);
  assert.match(result.failed.output, /ran 0 TESTS — the suite did NOT run/);
  // opt-out: a gate that legitimately runs no tests can allow it
  const allowed = await runGateChain([{ name: "py", command: "x" }], { allowZeroTests: true }, run);
  assert.equal(allowed.passed, true, "allowZeroTests restores the pass");
  assert.equal(allowed.steps[0].hollow, false);
});

test("resolveAllowZeroTests: opt-in via RECKON_GATE_ALLOW_ZERO_TESTS (FEEDBACK EF4)", () => {
  assert.equal(resolveAllowZeroTests({}), false);
  assert.equal(resolveAllowZeroTests({ RECKON_GATE_ALLOW_ZERO_TESTS: "1" }), true);
  assert.equal(resolveAllowZeroTests({ RECKON_GATE_ALLOW_ZERO_TESTS: "true" }), true);
  assert.equal(resolveAllowZeroTests({ RECKON_GATE_ALLOW_ZERO_TESTS: "0" }), false);
});

test("resolveGateStepTimeoutMs: default 120s, env-overridable, 0 disables, floored 5s (FEEDBACK EE2.1)", () => {
  assert.equal(resolveGateStepTimeoutMs({}), 120_000, "default 120s");
  assert.equal(resolveGateStepTimeoutMs({ RECKON_GATE_STEP_TIMEOUT_MS: "" }), 120_000);
  assert.equal(resolveGateStepTimeoutMs({ RECKON_GATE_STEP_TIMEOUT_MS: "0" }), 0, "explicit 0 disables");
  assert.equal(resolveGateStepTimeoutMs({ RECKON_GATE_STEP_TIMEOUT_MS: "1000" }), 5_000, "floored at 5s");
  assert.equal(resolveGateStepTimeoutMs({ RECKON_GATE_STEP_TIMEOUT_MS: "30000" }), 30_000);
  assert.equal(resolveGateStepTimeoutMs({ RECKON_GATE_STEP_TIMEOUT_MS: "junk" }), 120_000, "garbage -> default");
});

test("summarizeGateChain: per-step shape + single-step `command` alias", () => {
  const passed = summarizeGateChain({ passed: true, steps: [{ name: "lint", command: "L", passed: true, exitCode: 0 }], failed: null }, 1);
  assert.equal(passed.passed, true);
  assert.equal(passed.loops, 1);
  assert.equal(passed.command, "L", "single step exposes its command for the existing footer path");
  const failed = summarizeGateChain(
    { passed: false, steps: [{ name: "lint", command: "L", passed: true, exitCode: 0 }, { name: "test", command: "T", passed: false, exitCode: 2 }], failed: { name: "test", command: "T", output: "" } },
    0
  );
  assert.equal(failed.passed, false);
  assert.equal(failed.failedStep, "test");
  assert.equal(failed.exitCode, 2, "the failing step's exit code");
  assert.equal(failed.command, "lint · test", "multi-step command alias lists step names");
});

test("runShellLine: captures exit 0 and non-zero from a real shell command", () => {
  const ok = runShellLine(`"${process.execPath}" -e "process.exit(0)"`);
  assert.equal(ok.status, 0);
  const bad = runShellLine(`"${process.execPath}" -e "process.exit(3)"`);
  assert.equal(bad.status, 3, "non-zero exit is surfaced so the gate treats it as failing");
});

// ---- Mechanical auto-revert (Cline-port checkpoints) -------------------------------------------------

test("resolveAutoRevert: off by default, on for 1/true/on (Cline-port auto-revert)", () => {
  assert.equal(resolveAutoRevert({}), false, "OPT-IN — default off");
  assert.equal(resolveAutoRevert({ RECKON_AUTO_REVERT: "1" }), true);
  assert.equal(resolveAutoRevert({ RECKON_AUTO_REVERT: "true" }), true);
  assert.equal(resolveAutoRevert({ RECKON_AUTO_REVERT: "0" }), false);
});

test("shouldAttemptAutoRevert: only when enabled, gated, final RED, and revertable (Cline-port)", () => {
  const base = { enabled: true, hasGate: true, finalPassed: false, revertableCount: 2 };
  assert.equal(shouldAttemptAutoRevert(base), true);
  assert.equal(shouldAttemptAutoRevert({ ...base, enabled: false }), false, "off => never");
  assert.equal(shouldAttemptAutoRevert({ ...base, hasGate: false }), false, "no gate => never");
  assert.equal(shouldAttemptAutoRevert({ ...base, finalPassed: true }), false, "green gate => nothing to revert");
  assert.equal(shouldAttemptAutoRevert({ ...base, revertableCount: 0 }), false, "no edits => nothing to revert");
});

test("trialAutoRevert: KEEPS the revert when the baseline gate is green (genuine regression)", async () => {
  const events = [];
  const decision = await trialAutoRevert({
    captureEdited: () => {
      events.push("capture");
      return { "f.js": "edited" };
    },
    revertAll: () => events.push("revert"),
    restoreEdited: () => events.push("restore"),
    runGate: async () => {
      events.push("gate");
      return { passed: true };
    }
  });
  assert.equal(decision.reverted, true);
  assert.equal(decision.baselinePassed, true);
  assert.deepEqual(decision.gate, { passed: true });
  assert.deepEqual(events, ["capture", "revert", "gate"], "no restore — the revert stands");
});

test("trialAutoRevert: RESTORES the edits when the baseline gate is also red (pre-existing failure)", async () => {
  const events = [];
  let restored = null;
  const decision = await trialAutoRevert({
    captureEdited: () => ({ "f.js": "edited" }),
    revertAll: () => events.push("revert"),
    restoreEdited: (edited) => {
      restored = edited;
      events.push("restore");
    },
    runGate: async () => ({ passed: false })
  });
  assert.equal(decision.reverted, false);
  assert.equal(decision.baselinePassed, false);
  assert.deepEqual(restored, { "f.js": "edited" }, "the captured edits are written back");
  assert.deepEqual(events, ["revert", "restore"], "baseline red => edits kept");
});

test("resolveLuckyPassCheck: off by default, on for 1/true/on (lucky-pass probe)", () => {
  assert.equal(resolveLuckyPassCheck({}), false, "OPT-IN — default off");
  assert.equal(resolveLuckyPassCheck({ RECKON_LUCKY_PASS_CHECK: "1" }), true);
  assert.equal(resolveLuckyPassCheck({ RECKON_LUCKY_PASS_CHECK: "on" }), true);
  assert.equal(resolveLuckyPassCheck({ RECKON_LUCKY_PASS_CHECK: "0" }), false);
});

test("shouldAttemptLuckyPassCheck: only when enabled, gated, final GREEN, and revertable", () => {
  const base = { enabled: true, hasGate: true, finalPassed: true, revertableCount: 2 };
  assert.equal(shouldAttemptLuckyPassCheck(base), true);
  assert.equal(shouldAttemptLuckyPassCheck({ ...base, enabled: false }), false, "off => never");
  assert.equal(shouldAttemptLuckyPassCheck({ ...base, hasGate: false }), false, "no gate => never");
  assert.equal(shouldAttemptLuckyPassCheck({ ...base, finalPassed: false }), false, "red gate => auto-revert's job, not this");
  assert.equal(shouldAttemptLuckyPassCheck({ ...base, revertableCount: 0 }), false, "no edits => nothing to probe");
});

test("trialLuckyPass: baseline gate STILL green after revert => luckyPass (gate has no teeth)", async () => {
  const events = [];
  let restored = null;
  const probe = await trialLuckyPass({
    captureEdited: () => {
      events.push("capture");
      return { "f.js": "edited" };
    },
    revertAll: () => events.push("revert"),
    restoreEdited: (edited) => {
      restored = edited;
      events.push("restore");
    },
    runGate: async () => {
      events.push("gate");
      return { passed: true };
    }
  });
  assert.equal(probe.luckyPass, true);
  assert.equal(probe.baselinePassed, true);
  assert.deepEqual(restored, { "f.js": "edited" }, "edits are ALWAYS restored — the fix is legitimate");
  assert.deepEqual(events, ["capture", "revert", "gate", "restore"]);
});

test("trialLuckyPass: baseline gate RED after revert => not a lucky pass (fix has teeth)", async () => {
  const events = [];
  const probe = await trialLuckyPass({
    captureEdited: () => ({ "f.js": "edited" }),
    revertAll: () => events.push("revert"),
    restoreEdited: () => events.push("restore"),
    runGate: async () => ({ passed: false })
  });
  assert.equal(probe.luckyPass, false);
  assert.deepEqual(events, ["revert", "restore"], "still restores the edits");
});

test("trialLuckyPass: restores the edits even if the baseline gate throws", async () => {
  const events = [];
  await assert.rejects(
    trialLuckyPass({
      captureEdited: () => ({ "f.js": "edited" }),
      revertAll: () => events.push("revert"),
      restoreEdited: () => events.push("restore"),
      runGate: async () => {
        throw new Error("gate blew up");
      }
    }),
    /gate blew up/
  );
  assert.deepEqual(events, ["revert", "restore"], "the finally-block restore ran despite the throw");
});

// FEEDBACK FY: a gate command naming a CONCRETE missing test-file PATH is a false-green channel.
test("missingNamedTestPaths: flags a concrete missing test path; ignores globs/flags/non-tests/existing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-fy-"));
  fs.mkdirSync(path.join(dir, "tests"));
  fs.writeFileSync(path.join(dir, "tests", "present.test.mjs"), "");
  // a named test PATH that exists -> not flagged
  assert.deepEqual(missingNamedTestPaths("node --test tests/present.test.mjs", dir), []);
  // a named test PATH that does NOT exist -> flagged
  assert.deepEqual(missingNamedTestPaths("node --test tests/missing.test.mjs", dir), ["tests/missing.test.mjs"]);
  // mixed: only the missing one is reported
  assert.deepEqual(
    missingNamedTestPaths("node --test tests/present.test.mjs tests/missing.test.mjs", dir),
    ["tests/missing.test.mjs"]
  );
  // a glob/discover pattern is skipped (can't resolve existence cheaply)
  assert.deepEqual(missingNamedTestPaths("pytest tests/test_*.py", dir), []);
  assert.deepEqual(missingNamedTestPaths("node --test 'tests/**/*.test.js'", dir), []);
  // flags, -k selectors, and non-test tokens never trip it
  assert.deepEqual(missingNamedTestPaths("npm test", dir), []);
  assert.deepEqual(missingNamedTestPaths("python -m pytest -k test_dst", dir), []);
  assert.deepEqual(missingNamedTestPaths("node --test --watch", dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

// FEEDBACK GD (false-NOT-DONE on a GREEN unittest gate): the `-p` discovery PATTERN and bare filenames must NOT
// be treated as cwd-relative paths — that false-failed `unittest discover -s <dir> -p test_x.py`.
test("missingNamedTestPaths: GD — unittest-discover pattern / bare filename are not flagged", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-gd-"));
  // the exact shape that false-failed: -p value is a discovery PATTERN matched within -s, not a cwd path
  assert.deepEqual(
    missingNamedTestPaths("py -m unittest discover -s server-py -t server-py -p test_clamp_util.py", dir),
    [],
    "the -p discovery pattern is not a path and must not false-fail the gate"
  );
  // a bare filename (no separator) is ambiguous (pattern / filter) -> skipped even if absent
  assert.deepEqual(missingNamedTestPaths("node --test missing.test.mjs", dir), []);
  // -k filter value and -s/-t directory values are never treated as paths
  assert.deepEqual(missingNamedTestPaths("python -m unittest -k test_clamp", dir), []);
  assert.deepEqual(missingNamedTestPaths("pytest -s server/tests", dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("runGateChain: a step naming a missing test path FAILS pre-flight before running (FEEDBACK FY)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-fy-"));
  let ran = false;
  const run = () => { ran = true; return { status: 0, stdout: "", stderr: "" }; };
  const res = await runGateChain(
    [{ name: "test", command: "node --test tests/missing.test.mjs" }],
    { cwd: dir },
    run
  );
  assert.equal(res.passed, false, "missing named test fails the gate");
  assert.equal(ran, false, "the runner is never invoked — pre-flight short-circuits");
  assert.deepEqual(res.failed.missingPaths, ["tests/missing.test.mjs"]);
  assert.match(res.failed.output, /do NOT exist/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("runGateChain: GD — a green unittest-discover gate is NOT pre-flight-failed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-gd-"));
  let ran = false;
  const run = () => { ran = true; return { status: 0, stdout: "Ran 2 tests in 0.01s\n\nOK", stderr: "" }; };
  const res = await runGateChain(
    [{ name: "test", command: "py -m unittest discover -s server-py -p test_clamp_util.py" }],
    { cwd: dir },
    run
  );
  assert.equal(ran, true, "the gate actually runs (no false pre-flight fail)");
  assert.equal(res.passed, true, "a green unittest-discover gate passes");
  fs.rmSync(dir, { recursive: true, force: true });
});

// FEEDBACK (QA BLOCK 9 / C5): the loop may break WITHOUT one more gate run only on a delta-free retry.
test("gateLoopMadeProgress: any disk delta counts — surviving edits, raw applied edits, or created files", async () => {
  const { gateLoopMadeProgress } = await import("../scripts/lib/gate.mjs");
  assert.equal(gateLoopMadeProgress({ survivingEdits: 1, editsApplied: 1, createdFiles: [] }), true);
  // The C5 blind spot: surviving says 0 but an edit was applied / a file was created.
  assert.equal(gateLoopMadeProgress({ survivingEdits: 0, editsApplied: 1, createdFiles: [] }), true);
  assert.equal(gateLoopMadeProgress({ survivingEdits: 0, editsApplied: 0, createdFiles: ["context-verbs.test.mjs"] }), true);
  assert.equal(gateLoopMadeProgress({ survivingEdits: 0, editsApplied: 0, createdFiles: [] }), false);
  assert.equal(gateLoopMadeProgress({}), false);
  assert.equal(gateLoopMadeProgress(null), false);
});

// FEEDBACK (benchmarks §3 #1): the loop budget was a flat 3 while each loop births roughly one synthesized
// block's test — A3's five blocks could not close in three loops and a complete 98.8% port was NOT DONE on
// arithmetic; B1 with two blocks closed in three. The engine knows the step count at synthesis time.
test("scaledGateLoops: a synthesized chain scales the budget; an explicit operator value means what they typed", () => {
  assert.equal(scaledGateLoops(3, 6, {}), 7, "steps + 1 — the A3 shape closes");
  assert.equal(scaledGateLoops(3, 2, {}), 3, "a small chain keeps the default (B1 closed in three)");
  assert.equal(scaledGateLoops(3, 0, {}), 3, "no synthesized chain, no scaling");
  assert.equal(scaledGateLoops(3, 60, {}), 24, "bounded — each loop is a full agent run");
  assert.equal(scaledGateLoops(3, 6, { RECKON_MAX_GATE_LOOPS: "3" }), 3, "an explicit budget is never inflated");
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes("scaledGateLoops(resolveMaxGateLoops(), synthesizedSteps)"), "the loop uses the scaled budget");
  assert.ok(companion.includes("(portBlocks ?? specBlocks) ? gateChain.length : 0"), "only a synthesized chain scales it");
});

test("countTestsRun: the pytest summary tail and the collection error (benchmarks §7 #1)", () => {
  assert.equal(countTestsRun("1 failed, 600 passed, 178 skipped in 62.15s"), 779, "failed+passed+skipped sum");
  assert.equal(countTestsRun("Interrupted: 1 error during collection"), 0, "a suite that never loaded executed nothing");
  assert.equal(countTestsRun("collected 779 items / 1 error during collection"), 0, "the error outranks the collected line");
  assert.equal(countTestsRun("some unrelated build output"), null, "unknown formats still refuse to guess");
});

// v3.175.0 (field, project A — R4): each step's duration is measured and carried on its record and on the
// onStep payload (the gate ledger reads it), and a per-step `timeoutFor(step)` wins over the flat `timeout`.
test("runGateChain: measures each step's duration and takes options.timeoutFor(step) over options.timeout (v3.175.0)", async () => {
  const seenTimeouts = [];
  const seen = [];
  const run = async (command, options) => {
    seenTimeouts.push(options.timeout);
    await new Promise((r) => setTimeout(r, command === "slow" ? 60 : 5));
    return { status: 0, stdout: "ℹ tests 1\nℹ pass 1", stderr: "" };
  };
  const res = await runGateChain(
    [{ name: "a", command: "slow" }, { name: "b", command: "fast" }],
    { timeout: 1000, timeoutFor: (step) => (step.name === "a" ? 5000 : 7000) },
    run,
    (s) => seen.push(s)
  );
  assert.equal(res.passed, true);
  assert.deepEqual(seenTimeouts, [5000, 7000], "the per-step function decides, not the flat timeout");
  assert.ok(res.steps[0].durationMs >= 50 && res.steps[0].durationMs < 5000, String(res.steps[0].durationMs));
  assert.ok(Number.isFinite(res.steps[1].durationMs) && res.steps[1].durationMs >= 0);
  assert.equal(seen[0].durationMs, res.steps[0].durationMs, "the onStep payload carries it too");
  assert.equal(summarizeGateChain(res, 0).chain[0].durationMs, res.steps[0].durationMs, "and so does the summary");
  // Without timeoutFor the flat timeout applies, as before.
  seenTimeouts.length = 0;
  await runGateChain([{ name: "a", command: "fast" }], { timeout: 1234 }, run);
  assert.deepEqual(seenTimeouts, [1234]);
});
