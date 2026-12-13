// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
// FEEDBACK (loops! — https://loops.elorm.xyz): an OBJECTIVE command exit-gate. loops! packages "agentic
// loops" as trigger + feedback gate + exit condition + iteration cap; the idea worth taking is the
// feedback gate being an EXTERNAL command (tests / build / lint) rather than the model's own "I'm done".
// After the agent run we run a verification command; if it fails we resume the SAME thread with the
// command's output and try again, until it passes (exit condition) or a bounded number of gate loops.
// This turns the model's subjective finish() — which our whole feedback series shows is unreliable (work
// left half-done, undo gaps, dead features) — into an objective exit condition. It is built directly on
// the partial-at-cap resume chain (compactResumeHistory + stitchResumeRetryMessages + mergeRetryAccounting).

import os from "node:os";
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import { classifyGateFailure } from "./fault-classify.mjs";
import { runShellLineTreeKill, noBrowserEnv } from "./process.mjs";
import { looksLikeTestFile } from "./test-hint.mjs";
import {verifySourcePublication} from './source-publication.mjs';
import { failingTests, matchAllowFail, shortRedName } from "./runner-output.mjs";

// FEEDBACK (tester P0-CRIT-2): a gate re-run RIGHT AFTER an edit spuriously FAILED — Python imported STALE
// bytecode. When an edit lands within the source file's mtime granularity (~1s), the existing
// `__pycache__/*.pyc` still looks "fresh" (its embedded source-mtime matches), so the interpreter loads the
// OLD compiled module and the test fails against code that is already fixed → a false NOT-DONE on a resolved
// task. The robust fix is to relocate the gate's bytecode cache to a FRESH per-run temp dir (PYTHONPYCACHEPREFIX,
// Python 3.8+, redirects BOTH read and write of __pycache__) so the interpreter never consults the stale .pyc
// next to the source and recompiles from the current .py; PYTHONDONTWRITEBYTECODE belt-and-suspenders so nothing
// is cached back. This touches NO user files (unlike deleting __pycache__) and is inert for non-Python gates.
let pycacheRunCounter = 0;
export function withFreshPycachePrefix(baseEnv = process.env) {
  const prefix = path.join(os.tmpdir(), `reckon-gate-pyc-${process.pid}-${pycacheRunCounter++}`);
  return { ...baseEnv, PYTHONPYCACHEPREFIX: prefix, PYTHONDONTWRITEBYTECODE: "1" };
}

// The default step runner for runGateChain (injectable so the chain logic is unit-testable without spawning).
// FEEDBACK EE2: gate commands run agent-authored tests that can hang (an infinite loop, a wedged server), so
// the runner kills the whole process tree on timeout instead of leaking zombies and blocking the cycle.
const defaultRun = (command, options) => runShellLineTreeKill(command, options);

// The whole-gate fallback ceiling (5 min) used when the per-step timeout is disabled. Shared by the companion's
// gate loop and the task engines so the constant lives in one place.
export const GATE_TIMEOUT_MS = 5 * 60 * 1000;

// FEEDBACK EE2.1: a per-gate-step wall-clock timeout. A runaway test must FAIL the step ("timed out"), not
// hang the whole `--until-all` cycle. Default 120s (the tester's suggestion); tune with
// RECKON_GATE_STEP_TIMEOUT_MS, set 0 to disable. Clamped to a 5s floor so a tiny value can't kill a real
// suite mid-run.
export function resolveGateStepTimeoutMs(env = process.env) {
  const raw = String(env?.RECKON_GATE_STEP_TIMEOUT_MS ?? "").trim();
  if (raw === "") return 120_000;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 120_000; // garbage -> default
  if (n <= 0) return 0; // explicit 0 -> disabled
  return Math.max(5_000, n);
}

import { inferGateCommand } from "./gate-infer.mjs";

// Named presets so a user can say `--gate-preset test` instead of spelling the command. Kept tiny and
// obvious; the project's own scripts are the source of truth, so these are conventional npm entry points.
export const GATE_PRESETS = {
  test: "npm test",
  tests: "npm test",
  lint: "npm run lint",
  build: "npm run build",
  typecheck: "npm run typecheck"
};

// How many times a failing gate may resume-and-retry before deferring to a manual --resume / fix. Each
// loop is a full agent run, so this is bounded (and the caller also stops early on a no-progress loop).
// Default 3; RECKON_MAX_GATE_LOOPS overrides (clamped 1..10).
export function resolveMaxGateLoops(env = process.env) {
  const raw = Number.parseInt(String(env?.RECKON_MAX_GATE_LOOPS ?? "").trim(), 10);
  if (Number.isFinite(raw)) return Math.min(10, Math.max(1, raw));
  return 3;
}

// WHY (OpenResearch / field): alphaXiv/OpenResearch stops its auto-research loop after consecutive
// failed or regressed runs; Reckon's exit-gate fix loop already stopped on no-disk-delta and on
// infrastructural red (v3.168.0) but NOT when loops were making the gate WORSE (more failing tests).
// parseTestCounts already extracts the failing count; this streak turns that gradient into a stop rule.
export function regressionStreak(counts) {
  if (!Array.isArray(counts) || counts.length < 2) return 0;
  let streak = 0;
  for (let i = counts.length - 1; i >= 1; i--) {
    const curr = counts[i];
    const prev = counts[i - 1];
    // An unmatched entry breaks the streak (runner format not recognised — no gradient to trust).
    if (!curr?.matched || !prev?.matched) break;
    const currFailed = Number(curr.failed) || 0;
    const prevFailed = Number(prev.failed) || 0;
    // STRICT increase only — equal is not worse, a drop resets.
    if (currFailed > prevFailed) streak += 1;
    else break;
  }
  return streak;
}

// Streak length that stops the gate fix loop. Default 2 (OpenResearch-style); 0 disables; a positive
// value is floored at 1; garbage → default.
export function resolveGateRegressionStop(env = process.env) {
  const raw = String(env?.RECKON_GATE_REGRESSION_STOP ?? "").trim();
  if (raw === "") return 2;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 2;
  if (n === 0) return 0;
  if (n < 0) return 2;
  return Math.max(1, n);
}

// WHY (OpenResearch repair cap / field): alphaXiv/OpenResearch treats the same failure hitting a second
// node as ONE setup problem — ask then, do not keep paying. Reckon's Best-of-N footer used to say only
// "no sample passed the gate" when every sample failed identically, and the fix loop spent remaining
// budget on a red that never moved. A signature of the failing step + normalised tail lets us name that
// sameness across samples, loops, and port blocks.
export function normalizeFailureTail(text) {
  let t = String(text ?? "");
  // ISO timestamps first (before bare hex / path eating).
  t = t.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, "<ts>");
  // UUIDs.
  t = t.replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, "<id>");
  // v3.173.0 (field, project A run 2): the field's Playwright gate failed identically three times and the
  // repeat stop never fired — the tail ends `103 passed (5.0m)`, and the next cycle's `(5.2m)` moved the hash. The
  // three rules below knew ONE dialect of clock (`12.3s`, `340 ms`, `1m2s`); node:test prints `duration_ms 1234.5`,
  // Jest `Time: 5.2 s`, RSpec `Finished in 1.5 seconds`, vitest `Start at 10:42:13`, and pytest centres its
  // summary in a bar of `=` whose padding follows the number's width. ≈46 minutes and 76 iterations of loops after
  // the operator had said the red spec was another change's. Every clock form the common runners print is
  // normalised BY UNIT — a digit without a unit (a line number, `103 passed`, `1 failed`, an exit code) is
  // identity and stays. Pinned per runner by core/tests/fixtures/runner-tails.jsonl — real output, not a fixture
  // written in the dialect the author happened to know, which is how v3.172.0 shipped one dialect.
  // A time of day — three colon-separated parts, so a `file:13:26` line:column is not one (vitest `Start at`).
  t = t.replace(/\b\d{1,2}:\d{2}:\d{2}\b/g, "<ts>");
  // A decorative rule (pytest's centred banner, vitest's `⎯⎯⎯[1/1]⎯`, Playwright's `────`) carries no identity.
  t = t.replace(/[=\-─⎯_]{3,}/g, "<rule>");
  // node:test: `duration_ms: 1.23` in the TAP YAML block, `ℹ duration_ms 123.4` in the spec summary.
  t = t.replace(/\bduration_ms[:\s]+\d+(?:\.\d+)?/gi, "duration_ms <t>");
  // A word unit: RSpec `Finished in 1.52 seconds`, `0.4 minutes`.
  t = t.replace(/\b\d+(?:\.\d+)?\s*(?:hours?|minutes?|seconds?|milliseconds?)\b/gi, "<t>");
  // Durations: 1m2s, 340 ms, 12.3s (order matters — longer forms first). Jest's `5.2 s`, vitest's `1.23s`,
  // pytest's `in 0.42s`, go's `(0.01s)` and mocha's `(2s)` all end here — calibration removed a parenthesised-
  // clock rule and a `Time:`/`Finished in` rule the first draft carried, because deleting either changed nothing.
  t = t.replace(/\b\d+m\d+(?:\.\d+)?s\b/gi, "<t>");
  t = t.replace(/\b\d+(?:\.\d+)?\s*ms\b/gi, "<t>");
  t = t.replace(/\b\d+(?:\.\d+)?\s*s\b/gi, "<t>");
  // Minutes and hours on their own (Playwright's `(5.0m)`, `(1.1h)`), after the `1m2s` form has been consumed.
  t = t.replace(/\b\d+(?:\.\d+)?\s?[mh]\b/gi, "<t>");
  // Absolute Windows paths (X:\...) and POSIX absolute paths (/...).
  t = t.replace(/\b[A-Za-z]:\\(?:[^\s"':\\]+\\)*[^\s"':\\]+/g, "<path>");
  t = t.replace(/(^|[\s"'(=])(\/[^\s"':)]+)/g, (m, pre) => pre + "<path>");
  // Hex ids of 8+ chars (worktree pid suffixes, commit-ish) after paths so drive letters are not eaten.
  t = t.replace(/\b[0-9a-fA-F]{8,}\b/g, "<id>");
  return t
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trimEnd();
}

export function hashFailureParts(step, tail) {
  return createHash("sha256").update(String(step ?? "") + "\n" + String(tail ?? "")).digest("hex");
}

/** Signature of a RED gate-chain result: null when passed or there is no failing step. */
export function failureSignature(result) {
  if (!result || result.passed || !result.failed) return null;
  const step = String(result.failed.name ?? result.failed.command ?? "");
  const raw = String(result.failed.output ?? "");
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .filter((line) => line.trim() !== "");
  const tail = normalizeFailureTail(lines.slice(-15).join("\n"));
  const hash = hashFailureParts(step, tail);
  return { step, hash, tail };
}

// How many consecutive identical gate signatures stop the fix loop. Default 2 (OpenResearch-style
// repair cap); 0 disables; garbage → default. Distinct from RECKON_GATE_REGRESSION_STOP (worse vs same).
export function resolveGateRepeatStop(env = process.env) {
  const raw = String(env?.RECKON_GATE_REPEAT_STOP ?? "").trim();
  if (raw === "") return 2;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 2;
  if (n === 0) return 0;
  if (n < 0) return 2;
  return Math.max(1, n);
}
// FEEDBACK (benchmarks §3 open-defect #1): the loop budget was a flat 3 while each loop forces roughly ONE
// synthesized block's test into existence — A3's five blocks could not close in three loops, and a complete
// 98.8% port was reported NOT DONE on arithmetic (B1 with two blocks closed in three). The engine KNOWS the
// step count when it synthesizes the chain, so the default scales with it: steps + 1, bounded — while an
// operator's explicit RECKON_MAX_GATE_LOOPS keeps meaning exactly what they typed.
export function scaledGateLoops(resolved, synthesizedSteps, env = process.env) {
  const explicit = String(env?.RECKON_MAX_GATE_LOOPS ?? "").trim() !== "";
  if (explicit || !(synthesizedSteps > 0)) return resolved;
  return Math.max(resolved, Math.min(24, synthesizedSteps + 1));
}

// Resolve the exit-gate command from `--until <cmd>`, `--gate-preset <name>`, or RECKON_GATE (in that
// order of precedence). Returns { command, source } or null when no gate is configured. An UNKNOWN preset
// throws — a typo must fail loudly, never silently run no gate.
export function resolveGateCommand({ until, preset, workspaceRoot } = {}, env = process.env) {
  const direct = String(until ?? "").trim();
  if (direct) return { command: direct, source: "until" };

  const presetName = String(preset ?? "").trim().toLowerCase();
  if (presetName) {
    // ADOPTED FROM BuilderIO/micro-agent (`get-test-command.ts` — do not make the operator spell the command,
    // read the project). `auto` resolves from what is on disk; an undecidable project throws, exactly like an
    // unknown preset, because a silent no-gate run is the failure this preset exists to prevent.
    if (presetName === "auto") {
      const inferred = inferGateCommand(workspaceRoot ?? env?.PWD ?? process.cwd());
      if (!inferred) {
        throw new Error(
          "--gate-preset auto found no gateable project here (no usable npm test script, pytest config, tests/ " +
            "directory, Cargo.toml, go.mod, Gemfile+spec, pom.xml, Gradle build, mix.exs, Package.swift, " +
            "composer test script, .NET project, or a Makefile with a `test` target). Pass --until \"<command>\"."
        );
      }
      // The third state (v3.57.0): a build system we RECOGNISE and will not guess a command for. Telling a Bazel
      // workspace "no gateable project here" was simply false; inventing `bazel test //...` for it would be worse,
      // because the caller RUNS what this returns. Name the shape and hand the decision back.
      if (!inferred.command) {
        throw new Error(`--gate-preset auto: ${inferred.why} — ${inferred.undecidable}`);
      }
      return { command: inferred.command, source: "preset:auto", why: inferred.why };
    }
    const command = GATE_PRESETS[presetName];
    if (!command) {
      throw new Error(
        `Unknown --gate-preset '${presetName}'. Known presets: auto, ${Object.keys(GATE_PRESETS).join(", ")}.`
      );
    }
    return { command, source: `preset:${presetName}` };
  }

  const fromEnv = String(env?.RECKON_GATE ?? "").trim();
  if (fromEnv) return { command: fromEnv, source: "env" };

  return null;
}

// The continuation prompt fed back to the agent when the gate command fails. It names the command as the
// exit condition, forbids weakening it (the obvious cheat is to delete the failing test), and includes the
// tail of the command output so the agent fixes the real cause.
export function buildGateContinuePrompt(command, output, tailLines = 40, { editsApplied } = {}) {
  const tail = String(output ?? "")
    .split(/\r?\n/)
    .filter((line, idx, all) => idx >= all.length - tailLines)
    .join("\n")
    .trim();
  // FEATURE H: classify WHY the gate failed and lead with a targeted hint, so the fix loop attacks the right cause
  // (a tooling/env failure vs a broken build vs a wrong assertion) instead of blindly re-editing the source.
  const fault = classifyGateFailure(output, { editsApplied });
  return [
    `The verification command \`${command}\` is the exit gate for this task, and it is currently FAILING.`,
    ...(fault.hint ? [`DIAGNOSIS (${fault.author}/${fault.type}): ${fault.hint}`] : []),
    // FEEDBACK EH2: replan-before-fix. The failure is a signal to DIAGNOSE (reasoning is most valuable here),
    // not to blindly re-edit. Make the agent state a hypothesis from the actual output before touching code.
    "First DIAGNOSE, then fix — do not guess-edit:",
    "1. Read the command output below and name the SPECIFIC failing test/assertion and the most likely cause",
    "   (cite the file/line or symbol). State it in one sentence.",
    "2. If you need to confirm, read the relevant code/output FIRST.",
    "3. Then fix the underlying cause in the CODE. Do NOT modify, weaken, skip, or delete the command, the",
    "   failing test, or its assertions to make it pass — and do NOT delete any other existing passing test.",
    // FEEDBACK FD4: a real autonomy gap — when its OWN test had a wrong EXPECTATION (it looked an entity up by
    // a field serialize never writes), the agent spent 4 fix loops editing correct SOURCE, never questioning
    // the test. The safe discriminator: an IDENTICAL failure in BOTH backends means the source already agrees
    // across backends, so the mismatch is between the test's expectation and the real serialization contract.
    "4. BUT before editing source again: if you have ALREADY changed the source for this failure and it still",
    "   fails the SAME way (especially a round-trip/serialization test failing IDENTICALLY in both backends),",
    "   suspect the TEST'S OWN EXPECTATION, not the source. Check what serialize/the code actually produces and",
    "   how NEIGHBORING round-trip tests read it (e.g. by index `[0]`, not by a `id === '…'` field the",
    "   component doesn't carry). Correcting a provably-wrong test expectation to match the real contract is",
    "   legitimate — that is NOT the same as weakening a test to get green, which remains forbidden.",
    // v3.176.0 (field, project A phase 3 — feedback §4.2): the agent bent the shared auth guard (401 → 403) to pass a
    // test that contradicted the spec. A red test that disagrees with the brief's behaviour or an invariant
    // (immutability, permissions, exit codes, unique constraints) is a QUESTION, never a reason to change the product.
    "5. If the failing test contradicts the brief or an invariant (immutability, permissions, exit codes, a unique",
    "   constraint), do NOT change the product — and above all not shared code such as auth, guards or middleware —",
    "   to satisfy it: finish with `CONTRADICTS: <test> — <reason>` and no product change made for that test.",
    "When the real cause is fixed and the command passes, call finish.",
    "",
    "Command output (tail):",
    tail || "(no output captured)"
  ].join("\n");
}

// Summarise a gate run for the footer/payload.
export function summarizeGate({ command, passed, loops, exitCode }) {
  return { command, passed: Boolean(passed), loops: loops ?? 0, exitCode: exitCode ?? null };
}

// ---- Multi-step chain gate (`--until-all`) -------------------------------------------------------
// A structured, ordered chain of named verification steps. Steps run in order and the chain STOPS at the
// first failure (the exit condition is ALL steps passing) — the agent then resumes against just that
// failing step, and the footer shows per-step ✅/⚠️. This is the richer form of `--until "a && b"`: same
// "all must pass" semantics, but each step is named and reported individually.

// Parse a `name=command` step. The name is optional and only recognised when it is a bare identifier, so a
// command that itself contains `=` (e.g. `eslint . --max-warnings=0`) is taken verbatim with an auto-name
// derived from its first token.
export function parseGateStep(raw) {
  const s = String(raw ?? "").trim();
  const eq = s.indexOf("=");
  if (eq > 0) {
    const name = s.slice(0, eq).trim();
    if (/^[A-Za-z][\w-]*$/.test(name)) {
      return { name, command: s.slice(eq + 1).trim() };
    }
  }
  const command = s;
  const autoName = command.split(/\s+/)[0] || "gate";
  return { name: autoName, command };
}

// Resolve the unified gate chain from all sources. `--until-all` (one or more `name=cmd` steps) takes
// precedence; otherwise a single `--until` / `--gate-preset` / RECKON_GATE resolves to a one-step chain
// (so the whole gate runs through ONE machinery). Returns an array of {name, command} or null.
export function resolveGateChain({ untilAll, until, preset, workspaceRoot } = {}, env = process.env) {
  const multi = Array.isArray(untilAll) ? untilAll : untilAll != null && untilAll !== "" ? [untilAll] : [];
  if (multi.length > 0) {
    const steps = multi.map(parseGateStep).filter((step) => step.command);
    return steps.length > 0 ? steps : null;
  }
  const single = resolveGateCommand({ until, preset, workspaceRoot }, env);
  if (!single) return null;
  const presetName = single.source.startsWith("preset:") ? single.source.slice("preset:".length) : null;
  return [parseGateStep(presetName ? `${presetName}=${single.command}` : single.command)];
}

// FEEDBACK ED2/EB2: the last persistent py false-green channel — a gate step that EXITS 0 while the on-disk
// suite fails deterministically. The most common cause is a HOLLOW green: the test command runs but
// discovers 0 tests (wrong cwd / discover path / stale layout), and a runner that finds nothing still
// exits 0. Parsing the test count from a step's output lets the footer show `ran N` and flag `ran 0` as a
// likely-hollow green. Conservative: only recognised runner summaries count; an unknown format returns null
// (we never guess a number). Returns an integer test count, or null when the output has no known summary.
export function countTestsRun(output) {
  const text = String(output ?? "");
  // v3.192.0 (Maven field77e412bb): use aggregate summaries when present; otherwise sum class rows.
  // Never sum class rows AND their aggregate, which would invent twice as many tests.
  const maven = [...text.matchAll(/^(?:\[(?:INFO|WARNING|ERROR)\]\s*)?Tests run:\s*(\d+),\s*Failures:\s*\d+,\s*Errors:\s*\d+,\s*Skipped:\s*\d+([^\r\n]*)/gm)];
  if (maven.length) {
    const totals = maven.filter(m => !/--\s+in\s/.test(m[2]));
    return (totals.length ? totals : maven).reduce((n, m) => n + Number(m[1]), 0);
  }
  // python unittest: "Ran 12 tests in 0.5s" / "Ran 0 tests in 0.000s" (the strongest 0-test signal).
  let m = text.match(/^Ran (\d+) tests? in /m);
  if (m) return Number.parseInt(m[1], 10);
  // pytest: an explicit "no tests ran", or a "collected N items" line.
  if (/\bno tests ran\b/i.test(text)) return 0;
  // Benchmarks §7 #1 (G3): a COLLECTION error executes zero tests, whatever was collected — "Interrupted:
  // 1 error during collection" is pytest saying the suite never loaded. Checked before "collected N", since
  // a partial collection line can precede the error.
  if (/\berrors? during collection\b/i.test(text)) return 0;
  m = text.match(/\bcollected (\d+) items?\b/i);
  if (m) return Number.parseInt(m[1], 10);
  // pytest's short summary tail: "1 failed, 600 passed, 178 skipped in 62.15s" — sum what pytest itself
  // counted (skipped included: they were collected and dispositioned; the G3 baseline is 779 this way).
  m = text.match(/^.*\b\d+ passed\b.*$/m);
  if (m) {
    let total = 0;
    let found = false;
    for (const seg of m[0].matchAll(/(\d+) (failed|passed|skipped|xfailed|xpassed|errors?)\b/g)) {
      total += Number.parseInt(seg[1], 10);
      found = true;
    }
    if (found) return total;
  }
  // node:test summary, both the `ℹ tests N` and TAP `# tests N` forms.
  m = text.match(/^(?:ℹ |# )tests (\d+)\b/m);
  if (m) return Number.parseInt(m[1], 10);
  // jest / vitest: "Tests: 12 passed, 12 total" / "Tests  12 passed".
  m = text.match(/^Tests:?\s+(?:.*?(\d+) total|(\d+) passed)/m);
  if (m) return Number.parseInt(m[1] ?? m[2], 10);
  return null;
}

// FEEDBACK FY: a gate whose command names a CONCRETE test-file path that is not on disk is a false-green
// channel. Some runners, handed a missing/empty target, still exit 0 (or an EARLIER passing step in the chain
// satisfies it), so a never-run test reads as green — and a green gate then suppresses the tdd-missing-test
// guard (tddMissingSatisfiedByGate), reporting DONE on a task whose own named test never existed. We pre-flight
// each step: if it references a test file that isn't present, FAIL the step with a precise diagnostic. Only
// CONCRETE paths are checked — a glob/discover pattern (containing * ? [ ] { }) is skipped (existence can't be
// resolved cheaply), as are flags and non-test tokens — so this stays low false-positive.
// FEEDBACK GD (false-NOT-DONE on a GREEN unittest gate): `py -m unittest discover -s <dir> -p test_x.py` was
// false-failed because the `-p` PATTERN (`test_x.py`, matched WITHIN `-s <dir>`) was read as a cwd-relative path
// that "doesn't exist". Two conservativeness rules close it without losing the real FY case (a named test PATH):
//   1. the value of a pattern/filter/dir flag (-p/--pattern, -k/--keyword, -s/--start-directory, -t) is NOT a
//      cwd-relative path — skip it;
//   2. only treat a token as a concrete path when it actually contains a path SEPARATOR — a bare filename is
//      ambiguous (a discovery pattern, a -k filter, a module-ish arg) and resolving it against cwd false-fails a
//      green gate whose real file lives under the discovery directory.
const GLOB_META_RE = /[*?[\]{}]/;
const PATH_SEP_RE = /[\\/]/;
const PATTERN_VALUE_FLAGS = new Set([
  "-p", "--pattern", "-k", "--keyword", "-s", "--start-directory", "-t", "--top-level-directory"
]);
export function missingNamedTestPaths(command, cwd = process.cwd()) {
  const tokens = String(command ?? "").split(/\s+/).filter(Boolean);
  const missing = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.startsWith("-")) continue; // a flag, not a path
    if (GLOB_META_RE.test(tok)) continue; // a glob / discover pattern — can't cheaply resolve existence
    if (PATTERN_VALUE_FLAGS.has(tokens[i - 1])) continue; // GD: the value of -p/-k/-s/-t is a pattern/dir, not a path
    const cleaned = tok.replace(/^['"]+|['"]+$/g, ""); // strip surrounding quotes
    if (!cleaned || cleaned.includes("=")) continue; // env assignment / option=value, not a path
    if (!PATH_SEP_RE.test(cleaned)) continue; // GD: bare filename is ambiguous (discover pattern / filter) — skip
    if (!looksLikeTestFile(cleaned)) continue; // only guard concrete test-file paths
    const abs = path.isAbsolute(cleaned) ? cleaned : path.join(cwd, cleaned);
    if (!fs.existsSync(abs)) missing.push(cleaned);
  }
  return missing;
}

// --- a gate step that cannot run on this host (v3.168.0) ---------------------------------------------------------
// The field's port run was given `--until "gofmt -w *.go"`. Through cmd.exe, which does not expand globs, gofmt
// received the literal `*.go` and exited 2 — and the engine ran three fix loops (each re-entering planning and
// self-critique) and then the run timeout, on a red no edit to the tree can turn green; the model said so in
// the first iteration of loop 2. A failure ABOUT THE COMMAND — a program not found, a glob the shell did not
// expand, a "not recognized" — is the operator's to fix, and it is reported once, never looped.
const INFRA_PATTERNS = [
  [/is not recognized as an internal or external command/i, "the shell does not know the command (cmd.exe: not recognized)"],
  [/(?:^|\n)[^\n]*:\s*command not found/i, "the shell does not know the command (command not found)"],
  [/The system cannot find the (?:path|file) specified/i, "the program or a path it was given does not exist"],
  [/CreateFile\s+([^:\n]*[*?][^:\n]*):\s*The filename, directory name, or volume label syntax is incorrect/i, "an unexpanded glob — the shell handed the program the literal pattern"],
  [/(?:^|\n)[^\n]*[*?][^\n]*:\s*(?:no such file or directory|The filename, directory name, or volume label syntax is incorrect)/i, "an unexpanded glob — the shell handed the program the literal pattern"]
];

/** Why a gate step could not RUN — a reason string — or null when the failure is the code's. */
export function gateInfrastructureFailure(result, command = "") {
  if (!result) return null;
  const out = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const code = result.status;
  if (result.error && /ENOENT|EACCES/.test(String(result.error?.code ?? result.error))) return "the program could not be started (ENOENT)";
  if (code === 127) return "the shell does not know the command (exit 127)";
  if (code === 9009) return "the shell does not know the command (cmd.exe exit 9009)";
  for (const [re, why] of INFRA_PATTERNS) {
    if (re.test(out)) return why;
  }
  // The program name itself, absent from PATH, on a host whose shell says it differently.
  const program = String(command ?? "").trim().split(/\s+/)[0];
  if (program && new RegExp(`\\b${program.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b[^\\n]*(?:not found|cannot find)`, "i").test(out)) return `${program} was not found`;
  return null;
}

// v3.168.0: on Windows the engine expands a bare glob in a gate command itself, so a POSIX-shaped gate (`gofmt
// -w *.go`, `eslint src/*.js`) runs as written. Only unquoted tokens with `*` / `?` in the LAST segment and no
// `**`; a discover/filter pattern (the value of -p / -k / -s / -t) is the program's and is left alone; a pattern
// that matches nothing is left alone too, so the program's own error says so.
export function expandGateGlobs(command, cwd, { platform = process.platform, fsImpl = fs } = {}) {
  if (platform !== "win32") return command;
  const tokens = String(command ?? "").match(/(?:"[^"]*"|'[^']*'|\S+)/g) ?? [];
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const quoted = /^["']/.test(tok);
    const prevIsPatternFlag = i > 0 && PATTERN_VALUE_FLAGS.has(tokens[i - 1]);
    if (quoted || prevIsPatternFlag || !/[*?]/.test(tok) || tok.includes("**") || tok.startsWith("-")) {
      out.push(tok);
      continue;
    }
    const norm = tok.replace(/\\/g, "/");
    const slash = norm.lastIndexOf("/");
    const dir = slash >= 0 ? norm.slice(0, slash) : "";
    const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
    if (/[*?]/.test(dir)) {
      out.push(tok); // a glob in a directory segment is not expanded here
      continue;
    }
    const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
    let names = [];
    try {
      names = fsImpl.readdirSync(path.join(cwd, dir)).filter((n) => re.test(n)).sort();
    } catch {
      names = [];
    }
    if (names.length === 0) {
      out.push(tok);
      continue;
    }
    out.push(...names.map((n) => {
      const rel = dir ? `${dir}/${n}` : n;
      return /\s/.test(rel) ? `"${rel}"` : rel;
    }));
  }
  return out.join(" ");
}

// Run a chain in order, stopping at the first failing step. `run` is injectable for tests; it defaults to
// runShellLine. `onStep` (optional) is called with each step's full result for diagnostics (FEEDBACK DY2:
// a py-gate false-green that persisted past a cache clean — the per-step exit code + output tail lets the
// next round tell a real exit-capture bug from an environment/coverage difference). Each step also carries
// `testsRan` (FEEDBACK ED2: a 0-test pass is a hollow green). Returns
// { passed, steps:[{name,command,exitCode,passed,testsRan}], failed:{name,command,output}|null }.
export async function runGateChain(steps, options = {}, run = defaultRun, onStep) {
  const ran = [];
  // v3.192.0: typed independent criteria all get measured; legacy chains retain fail-fast semantics.
  let firstFailure = null;
  const allowZeroTests = Boolean(options.allowZeroTests);
  // v3.174.0 (field, project A run 2 — R8): the operator's steer said the e2e red belonged to another
  // change — "if only zz-runtime-install is red (103 passed, 1 failed), treat e2e as satisfied in substance" — and
  // this function judged the step by its exit code for two more cycles, ≈46 minutes, to NOT DONE. `allowFail` is
  // the operator's list of patterns (--gate-allow-fail, RECKON_GATE_ALLOW_FAIL, MCP gate_allow_fail, a claimed steer
  // line `ALLOW-FAIL: <pattern>`). A red step is judged by its FAILING TESTS, read out of the runner's output
  // (runner-output.mjs, pinned per runner by the corpus): every one matching a pattern → the step passes, with the
  // allowed tests on its record and on every surface; any one matching none → the step stays red and the model is
  // told which reds were allowed and which were not; no parsable failing test → red, unchanged, because an
  // allowance the engine cannot tie to a named test is not an allowance. A pattern that named nothing is reported
  // once. Never subtracted: the raw exit code, the counts and the trails keep the runner's numbers.
  const allowFail = Array.isArray(options.allowFail)
    ? [...new Set(options.allowFail.map((p) => String(p ?? "").trim()).filter(Boolean))]
    : [];
  const usedPatterns = new Set();
  let sawParsedReds = false;
  const allowFailReport = () =>
    allowFail.length > 0 ? { patterns: allowFail, unused: sawParsedReds ? allowFail.filter((p) => !usedPatterns.has(p)) : [] } : null;
  // FEEDBACK (tester P0-CRIT-2): run every gate step against a FRESH bytecode cache so a just-edited Python
  // module can't import stale .pyc and fail spuriously (a false NOT-DONE). One fresh prefix per chain run; a
  // resume-and-retry gate loop calls runGateChain afresh, so each loop gets its own fresh cache too.
  // FEEDBACK (Cursor field report): the gate re-runs the PROJECT's commands after every attempt — a
  // browser-opening auth helper buried inside them reopened a login page on the operator's screen once
  // per loop. BROWSER=none (honored by python webbrowser, CRA/Vite, the `open` ecosystem) keeps the
  // headless loop off the operator's screen; RECKON_ALLOW_OUTBOUND=1 lifts it with the same tier
  // boundary as the command-level outbound guard.
  const gateCwd = options.cwd ?? process.cwd();
  // ENG-36: a gate step is always project code; a caller that names no isolation gets the gate's own directory.
  const isolation = options.isolation ?? { root: gateCwd, write: true, env: options.env ?? process.env };
  const runOptions = { ...options, env: withFreshPycachePrefix(noBrowserEnv(options.env ?? process.env)), isolation };
  for (const step of steps) {
    const publication = verifySourcePublication(gateCwd, options.verificationPolicy, {env: runOptions.env, timeout: options.timeout});
    if (!publication.ok) {
      const row = {name:step.name, command:step.command, executed:false, exitCode:null, passed:false, testsRan:null, timedOut:false, hollow:false, infrastructure:publication.error};
      ran.push(row);
      onStep?.({...row, stdout:'', stderr:publication.error, cwd:gateCwd});
      const failed = {...row, output:publication.error};
      // The same prerequisite owns the entire chain; do not repeat Git/network probes for each criterion.
      return {passed:false, steps:ran, failed};
    }
    // FEEDBACK FY: pre-flight — fail fast if the step names a test file that doesn't exist (a runner would
    // skip it silently and the chain could false-green, suppressing the tdd-missing-test guard).
    const missingPaths = missingNamedTestPaths(step.command, gateCwd);
    if (missingPaths.length > 0) {
      const note =
        `[gate step '${step.name}' names test file(s) that do NOT exist: ${missingPaths.join(", ")}. ` +
        "A test runner skips a missing path silently (or an earlier passing step masks it), so the gate would " +
        "FALSE-green on a test that never ran. Create the test at that exact path, or fix the gate command.]\n";
      ran.push({ name: step.name, command: step.command, exitCode: 1, passed: false, testsRan: null, timedOut: false, hollow: false, missingPaths });
      onStep?.({ name: step.name, command: step.command, exitCode: 1, passed: false, testsRan: null, timedOut: false, hollow: false, missingPaths, stdout: "", stderr: note, cwd: options.cwd });
      const failed = { name: step.name, command: step.command, timedOut: false, hollow: false, missingPaths, output: note };
      if (options.collectAll) { firstFailure ??= failed; continue; }
      return { passed: false, steps: ran, failed };
    }
    // v3.168.0: a glob the host's shell would not expand is expanded here, so the step runs as the operator wrote it.
    const commandToRun = expandGateGlobs(step.command, gateCwd);
    // v3.175.0 (field, project A — R4): the step's own limit when the caller measures them (the gate ledger:
    // three times what the step last took, never under the floor), else the flat one; and the step's duration is
    // measured here, on its record and on the onStep payload, so the ledger can be kept from what actually ran.
    const stepTimeout = typeof options.timeoutFor === "function" ? options.timeoutFor(step) : undefined;
    const stepOptions = Number.isFinite(stepTimeout) && stepTimeout > 0 ? { ...runOptions, timeout: stepTimeout } : runOptions;
    const startedAt = Date.now();
    const result = await run(commandToRun, stepOptions);
    const durationMs = Date.now() - startedAt;
    const exitCode = Number.isInteger(result.status) ? result.status : (result.error ? 1 : null);
    const timedOut = Boolean(result.timedOut);
    const infrastructure = result.runtimeBlocked ? result.stderr : exitCode === 0 ? null : gateInfrastructureFailure(result, commandToRun);
    const testsRan = countTestsRun(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
    // FEEDBACK EF4: a test runner that EXITS 0 having discovered 0 tests is a HOLLOW green — the suite never
    // actually ran (e.g. Windows cmd.exe didn't strip the quotes in `-p 'test_*.py'` so the pattern matched
    // no files; or a wrong cwd / bad discover pattern). v0.86.0 only WARNED while still reporting pass; the
    // tester showed that let a never-run Python suite read as green. Now it FAILS the step, so the fix-loop
    // is forced to make the gate actually run tests before the task can complete. Opt out with
    // RECKON_GATE_ALLOW_ZERO_TESTS=1 (options.allowZeroTests) for a gate that legitimately runs no tests.
    const hollow = exitCode === 0 && testsRan === 0 && !allowZeroTests;
    let passed = exitCode === 0 && !hollow && !timedOut && !result.signal;
    // The operator's allowance (v3.174.0, see the top of this function): decided on the failing tests, never on the exit code.
    let allowed = null; // { tests, names } when every failing test of a red step matched a pattern
    let allowNote = "";
    if (!passed && Number.isInteger(exitCode) && exitCode !== 0 && !timedOut && !result.signal && !infrastructure && allowFail.length > 0) {
      const reds = failingTests(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
      if (reds.length > 0) {
        sawParsedReds = true;
        const split = matchAllowFail(reds, allowFail);
        for (const p of allowFail) if (!split.unused.includes(p)) usedPatterns.add(p);
        const names = (list) => [...new Set(list.map(shortRedName))];
        if (split.notAllowed.length === 0) {
          passed = true;
          allowed = { tests: split.allowed, names: names(split.allowed) };
          allowNote = `[${split.allowed.length} red(s) allowed by the operator: ${names(split.allowed).join(", ")}]\n`;
        } else {
          allowNote =
            `[${split.allowed.length} red(s) allowed by the operator (${split.allowed.join("; ") || "none"}); ` +
            `${split.notAllowed.length} not allowed: ${split.notAllowed.join("; ")}]\n`;
        }
      }
    }
    // v3.193.0: an actual diagnostic attempt is distinct from a preflight rejection and from command success.
    const allowedFields = { ...(result.runtimeReceipt ? {runtimeReceipt:result.runtimeReceipt} : {}), ...(options.recordAttempts ? { executed: !result.runtimeBlocked } : {}), ...(allowed ? { allowedReds: allowed.names, allowedTests: allowed.tests } : {}), executedCommand: result.commandLine ?? commandToRun, ...(Array.isArray(step.criterionIds) ? { criterionIds: [...step.criterionIds] } : {}) };
    ran.push({ name: step.name, command: step.command, exitCode, passed, testsRan, timedOut, hollow, durationMs, ...(infrastructure ? { infrastructure } : {}), ...allowedFields });
    onStep?.({ name: step.name, command: step.command, exitCode, passed, testsRan, timedOut, hollow, durationMs, infrastructure, ...allowedFields, stdout: `${allowNote}${result.stdout ?? ""}`, stderr: result.stderr ?? "", cwd: options.cwd });
    if (!passed) {
      // FEEDBACK EE2.1/EF4: make a timeout or a hollow (0-test) pass an explicit, diagnosable failure.
      const note = timedOut
        ? `[gate step '${step.name}' TIMED OUT and its process tree was killed]\n`
        : hollow
          ? `[gate step '${step.name}' reported exit 0 but ran 0 TESTS — the suite did NOT run. Likely the shell ` +
            `did not strip the quotes in a discover pattern (e.g. cmd.exe keeps '*.py' literal), a wrong working ` +
            `directory, or a bad discover/-k pattern. Make the command actually find and run the tests.]\n`
          : infrastructure
            ? `[gate step '${step.name}' cannot RUN on this host: ${infrastructure}. This is the gate command's problem, ` +
              "not the code's — no edit to the tree turns it green. Fix the command (name the files, use a shell that " +
              "expands the pattern, put the program on PATH).]\n"
            : "";
      const failed = { name: step.name, command: step.command, timedOut, hollow, ...(result.signal ? { signal: String(result.signal).slice(0, 64) } : {}), ...(infrastructure ? { infrastructure } : {}), output: `${note}${allowNote}${result.stdout ?? ""}\n${result.stderr ?? ""}` };
      if (options.collectAll) { firstFailure ??= failed; continue; }
      return { passed: false, steps: ran, failed, ...(allowFail.length > 0 ? { allowFailReport: allowFailReport() } : {}) };
    }
  }
  return { passed: !firstFailure, steps: ran, failed: firstFailure, ...(allowFail.length > 0 ? { allowFailReport: allowFailReport() } : {}) };
}

// FEEDBACK EF4: a gate that legitimately runs no tests (a pure lint/build chain) can opt out of the
// hollow-green failure with RECKON_GATE_ALLOW_ZERO_TESTS=1.
export function resolveAllowZeroTests(env = process.env) {
  return resolveBoolFlag(env, "RECKON_GATE_ALLOW_ZERO_TESTS");
}

// FEEDBACK (Cline-port checkpoints): mechanical auto-revert. OPT-IN (default OFF) because whether reverting
// is the right call can only be proven on live runs — a unit test can't show it never throws away good work.
// When on AND the exit gate ends RED, the change is trial-reverted to the run-start baseline; if the baseline
// gate is GREEN the change introduced a regression and the revert stands (ship a clean no-op, strictly better
// than shipping a regression); otherwise the gate was already failing, so the edits are restored.
export function resolveAutoRevert(env = process.env) {
  return resolveBoolFlag(env, "RECKON_AUTO_REVERT");
}

// Whether to even ATTEMPT the trial revert: only when enabled, a gate is configured, the FINAL gate failed,
// and there are checkpointed edits to revert. Pure — the actual baseline test happens in trialAutoRevert.
export function shouldAttemptAutoRevert({ enabled, hasGate, finalPassed, revertableCount } = {}) {
  return Boolean(enabled) && Boolean(hasGate) && finalPassed === false && Number(revertableCount) > 0;
}

// Trial auto-revert (pure orchestration; effects are injected so it is unit-testable without fs/gate):
//   1. snapshot the current (edited) content        -> captureEdited()
//   2. revert all checkpointed files to baseline     -> revertAll()
//   3. re-run the gate on that baseline state         -> runGate() => { passed }
//   4a. baseline GREEN  => the change broke a gate that passed before => KEEP the revert (it was a regression)
//   4b. baseline RED    => the gate was already failing => RESTORE the edits (not a regression we introduced)
// Returns { reverted, baselinePassed, gate } — `gate` is the baseline gate result when the revert stands.
export async function trialAutoRevert({ captureEdited, revertAll, restoreEdited, runGate }) {
  const edited = captureEdited();
  revertAll();
  const baseline = await runGate();
  if (baseline?.passed) {
    return { reverted: true, baselinePassed: true, gate: baseline };
  }
  restoreEdited(edited);
  return { reverted: false, baselinePassed: false, gate: null };
}

// LUCKY-PASS PROBE (OPT-IN — RECKON_LUCKY_PASS_CHECK=1). The mirror of auto-revert for a GREEN gate: a passing
// gate only PROVES the fix if it would FAIL without it. If reverting the whole change and re-running the gate STILL
// passes, the gate never exercised the fix — a "lucky pass" (AgentLens): the tests pass for the wrong reason (or
// were already passing), so DONE is not actually proven. Runs an extra baseline gate on a PASSING gate, hence opt-in.
export function resolveLuckyPassCheck(env = process.env) {
  return resolveBoolFlag(env, "RECKON_LUCKY_PASS_CHECK");
}

// Whether to attempt the lucky-pass probe: enabled, a gate is configured, the FINAL gate PASSED, and there are
// checkpointed edits to revert (a no-op change can't be "proven" by any gate anyway). Pure.
export function shouldAttemptLuckyPassCheck({ enabled, hasGate, finalPassed, revertableCount } = {}) {
  return Boolean(enabled) && Boolean(hasGate) && finalPassed === true && Number(revertableCount) > 0;
}

// Trial lucky-pass probe (pure orchestration; effects injected, like trialAutoRevert). Unlike auto-revert it ALWAYS
// restores the edits — the fix is green and legitimate; we only want to learn whether the gate has teeth:
//   1. snapshot edited      -> captureEdited()
//   2. revert to baseline   -> revertAll()
//   3. re-run gate baseline -> runGate() => { passed }
//   4. restore edited       -> restoreEdited(edited)   (ALWAYS — even if runGate throws)
// Returns { luckyPass, baselinePassed, gate } — luckyPass=true means the baseline (no-fix) gate ALSO passed.
export async function trialLuckyPass({ captureEdited, revertAll, restoreEdited, runGate }) {
  const edited = captureEdited();
  revertAll();
  let baseline = null;
  try {
    baseline = await runGate();
  } finally {
    restoreEdited(edited);
  }
  const passed = Boolean(baseline?.passed);
  return { luckyPass: passed, baselinePassed: passed, gate: baseline ?? null };
}

// Summarise a chain run for the footer/payload. Carries the per-step results plus a `command` alias so the
// single-step footer path keeps working unchanged.
// FEEDBACK (QA BLOCK 9 / C5): the gate loop broke on `survivingEdits === 0` BEFORE re-running the gate,
// so a write that landed on the loop's last legs but missed that one counter (created-then-pruned,
// scratch-cleaned, any accounting edge) escaped gating and the final verdict stayed stale. Progress is
// now ANY disk delta — surviving edits, raw applied edits, or created files — belt-and-braces across
// the counters; only a genuinely delta-free retry may break without one more gate run.
export function gateLoopMadeProgress(retry) {
  return (
    (Number(retry?.survivingEdits) || 0) > 0 ||
    (Number(retry?.editsApplied) || 0) > 0 ||
    (Array.isArray(retry?.createdFiles) ? retry.createdFiles.length : 0) > 0
  );
}

export function summarizeGateChain(result, loops = 0) {
  const chain = (result.steps ?? []).map((s) => ({
    name: s.name,
    command: s.command,
    ...(s.executedCommand ? { executedCommand: s.executedCommand } : {}),
    ...(s.runtimeReceipt ? { runtimeReceipt:s.runtimeReceipt } : {}),
    ...(Array.isArray(s.criterionIds) ? { criterionIds: [...s.criterionIds] } : {}),
    passed: s.passed,
    ...(typeof s.executed === 'boolean' ? { executed: s.executed } : {}),
    exitCode: s.exitCode,
    testsRan: s.testsRan ?? null,
    timedOut: Boolean(s.timedOut),
    hollow: Boolean(s.hollow),
    // v3.175.0 (R4): what the step took, for the footer and the record; absent on a step no runner measured.
    ...(Number.isFinite(s.durationMs) ? { durationMs: s.durationMs } : {}),
    // v3.174.0: a step that passed on the operator's allowance says so — the names on every surface, the tests
    // themselves for the record; a step that passed on its own carries neither.
    ...(Array.isArray(s.allowedReds) && s.allowedReds.length > 0 ? { allowedReds: [...s.allowedReds], allowedTests: [...(s.allowedTests ?? [])] } : {})
  }));
  const allowedReds = [...new Set(chain.flatMap((s) => s.allowedReds ?? []))];
  const allowedTests = chain.flatMap((s) => s.allowedTests ?? []);
  return {
    passed: Boolean(result.passed),
    loops: loops ?? 0,
    chain,
    ...(allowedReds.length > 0 ? { allowedReds, allowedTests } : {}),
    ...(result.allowFailReport ? { allowFailReport: result.allowFailReport } : {}),
    failedStep: result.failed ? result.failed.name : null,
    failedTimedOut: Boolean(result.failed?.timedOut),
    ...(result.failed?.signal ? { failedSignal: result.failed.signal } : {}),
    failedHollow: Boolean(result.failed?.hollow),
    // v3.168.0: the step could not run on this host — the gate command's red, reported once, never looped.
    failedInfrastructure: result.failed?.infrastructure ?? null,
    // single-step compatibility for the existing footer/payload shape:
    command: chain.length === 1 ? chain[0].command : chain.map((s) => s.name).join(" · "),
    exitCode: result.passed ? 0 : (chain.find((s) => !s.passed)?.exitCode ?? null)
  };
}
