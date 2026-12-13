// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (tester — "diverse test-gen"): the structural answer to the self-judging gate (author of code == author of
// test == the judge). An INDEPENDENT test author — a separate model call that sees the TASK (and the module's API,
// but is told NOT to trust the implementation) — writes acceptance tests from the SPEC; we run them against the
// produced code with the operator's own runner and report DISAGREEMENT. Distinct from metamorphic (relations /
// oracle-free divergence): here the independent tests are concrete acceptance tests run on the real code.
//
// Honest by construction: a CLEAN assertion failure = the impl disagrees with an independent reading of the spec
// (advisory — the generated test could also be wrong, so we say "review both", never a hard fail). A broken/
// uncompilable generated test (import/collection error) is classified INCONCLUSIVE, so a flaky generation never
// alarms. Opt-in (a model call + running generated code); the pure core here is testable, the effects are injected.

import { resolveBoolFlag } from "./env.mjs";
import { looksLikeTestFile } from "./test-hint.mjs";

export function resolveDiverseTests(env = process.env) {
  return resolveBoolFlag(env, "RECKON_DIVERSE_TESTS");
}

// Run the independent test the SAME way the operator's gate does (right interpreter/env). Only the two runners the
// plugin's gate typically uses are supported; anything else → null (skip, rather than guess an invocation).
export function detectRunner(gateChain) {
  const text = (gateChain ?? []).map((s) => String(s?.command ?? s ?? "")).join(" \n ").toLowerCase();
  if (/(?:^|\s)(?:python[\d.]*\s+-m\s+)?pytest\b|\bpy\.test\b/.test(text)) return "python";
  if (/node\s+--test\b/.test(text)) return "node";
  return null;
}

// The primary NON-test source module to independently test — the "system under test". Prefer a file the agent
// CREATED this run (getFileAtHead == null, i.e. new) in the runner's language; else the first changed source of it.
export function selectDiverseTarget(changedFiles, { getFileAtHead, runner } = {}) {
  const langRe = runner === "python" ? /\.py$/i : /\.[cm]?[jt]sx?$/i;
  const src = (changedFiles ?? []).filter((f) => langRe.test(f) && !looksLikeTestFile(f));
  if (src.length === 0) return null;
  const isNew = (f) => {
    try {
      return typeof getFileAtHead === "function" ? getFileAtHead(f) == null : false;
    } catch {
      return false;
    }
  };
  return src.find(isNew) ?? src[0];
}

// Place the generated test NEXT TO its target so imports are trivial (same dir). A distinctive name that (a) is never
// auto-discovered by a bare `node --test` / `pytest` run and (b) we always delete afterwards.
export function diverseTestPath(targetRel, runner) {
  const slash = targetRel.lastIndexOf("/");
  const dir = slash >= 0 ? targetRel.slice(0, slash + 1) : "";
  return runner === "python" ? `${dir}_reckon_diverse_probe.py` : `${dir}__reckon_diverse_probe.mjs`;
}

export function diverseRunCommand(runner, testRelPath) {
  return runner === "python" ? `python -m pytest -q "${testRelPath}"` : `node --test "${testRelPath}"`;
}

export function buildDiverseTestPrompt({ task, targetRel, targetSource, runner, targetBasename } = {}) {
  const base = String(targetBasename ?? "");
  const modName = base.replace(/\.py$/i, "");
  const lang = runner === "python" ? "Python (pytest)" : "JavaScript (node:test + node:assert/strict)";
  const importHint = runner === "python"
    ? `The test lives in the SAME directory as \`${base}\`; import the module directly, e.g. \`from ${modName} import ...\`. Name your test functions \`test_*\`.`
    : `The test lives in the SAME directory as \`${base}\`; import it relatively: \`import { ... } from "./${base}"\`. Use \`import test from "node:test"\` and \`import assert from "node:assert/strict"\`.`;
  return [
    "You are an INDEPENDENT test author. Another engineer implemented the task below; you did NOT write their code and you do NOT trust it. Write acceptance tests that verify the TASK is implemented correctly — from the SPEC, not from the implementation.",
    "",
    `TASK:\n${task ?? ""}`,
    "",
    `MODULE UNDER TEST (\`${targetRel}\`) — read it ONLY to learn the real API to call (exported names, signatures). Do NOT mirror its logic or assume it is correct; if the code appears to CONTRADICT the TASK, your test must follow the TASK:`,
    "```",
    String(targetSource ?? "").slice(0, 12000),
    "```",
    "",
    `Write ONE self-contained ${lang} test file. ${importHint}`,
    "Rules:",
    "- Test the SPEC: the normal case AND the edge/boundary cases a subtly-wrong implementation would get wrong (empty / zero / negative / off-by-one / the specific branch the brief calls out).",
    "- Assert ONLY behavior the TASK actually specifies. If the exact expected value is NOT authoritative from the task, assert a PROPERTY/relation instead of a guessed literal — never invent expected values.",
    "- Call the real imported module; do NOT mock the module under test.",
    "- Output ONLY the test file content — no prose, no markdown fences."
  ].join("\n");
}

export function sanitizeGeneratedTest(text, { runner, targetBasename } = {}) {
  let t = String(text ?? "").replace(/\r/g, "").trim();
  // strip a wrapping markdown fence if the model added one despite instructions
  const fence = t.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
  if (fence) t = fence[1].trim();
  else t = t.replace(/^```[\w-]*\n?/, "").replace(/\n?```$/, "").trim();
  if (t.length < 40) return null;
  // it must actually reference the module under test, else it tests nothing real
  const base = String(targetBasename ?? "").replace(/\.(py|[cm]?[jt]sx?)$/i, "");
  if (base && !t.includes(base)) return null;
  // and it must contain a runnable test/assertion form for the runner
  const hasTest = runner === "python"
    ? /\bdef\s+test_\w+/.test(t) || /\bassert\b/.test(t)
    : /\bassert\b/.test(t) || /node:test/.test(t) || /\btest\s*\(/.test(t);
  return hasTest ? t : null;
}

// A CLEAN assertion failure ⇒ the impl disagrees with an independent spec reading (advisory: review both). A broken
// generated test (import/collection/syntax error, or zero tests collected) ⇒ INCONCLUSIVE — the test is at fault, not
// the code, so it must NOT alarm.
export function classifyDiverseResult({ ran, exitCode, output } = {}) {
  if (!ran) return { verdict: "inconclusive", reason: "the independent test did not run" };
  const out = String(output ?? "");
  if (exitCode === 0) return { verdict: "pass", reason: "independent acceptance test passed" };
  if (/ERR_MODULE_NOT_FOUND|Cannot find module|Cannot find package|SyntaxError|ReferenceError|ImportError|ModuleNotFoundError|error[s]? during collection|collected 0 items|no tests? (?:ran|found)|Cannot import/i.test(out)) {
    return { verdict: "inconclusive", reason: "the generated test failed to import/compile — not a behavioral signal" };
  }
  if (/AssertionError|assert(?:ion)?\b|\bFAILED\b|failing tests|^not ok|✖|× |tests? failed|[1-9]\d* failed/im.test(out)) {
    return { verdict: "fail", reason: "an independently-authored test disagrees with the implementation" };
  }
  return { verdict: "inconclusive", reason: "non-zero exit without a recognizable assertion failure" };
}
