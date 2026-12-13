// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (GitHub free-search, risky-code scanners J/K/L/P): a family of high-precision, dependency-free structural
// scanners that flag a RISKY pattern NET-ADDED to a changed file this run — advisory, like the reward-hack scanners.
// Each detector declares which files it applies to and counts its pattern; the companion runs them all over the
// changed files and surfaces a footer grouped by kind. Net-added scoping keeps precision: a codebase's pre-existing
// risky lines never fire, only ones the run introduced. New detectors (K/L/P) register in DETECTORS below.

import { looksLikeTestFile } from "./test-hint.mjs";
import { countMatches } from "./regex-count.mjs";

// --- J: unsafe deserialization / dynamic code execution (RCE sinks) -----------------------------------------------
// Sources: Bandit B301/B307/B506/B102, eslint-plugin-security detect-eval-with-expression / detect-child-process.
const SINK_RES = [
  /\b(?:pickle|cPickle|_pickle|dill|marshal|shelve)\.loads?\s*\(/g, // deserialize untrusted bytes = RCE
  // FEEDBACK (migration benchmark A1): with a plain \b here, `return re.exec(src);` — RegExp.prototype.exec,
  // the most common regex call in JS, which cannot execute code — was flagged as an RCE sink; 28 of the
  // engine's own 142 modules matched. A method call carries a preceding `.`; the builtin form does not, so
  // the lookbehind keeps every bare-call catch and drops the method-call class. Narrowed deliberately:
  // `sh.exec(cmd)` on an arbitrary object no longer matches — real shell exec is the dedicated
  // child_process rule below, so what is lost is an accidental catch, not the intended one.
  /(?<![.\w$])(?:eval|exec)\s*\(\s*(?!['"])/g, // Python eval/exec on a NON-string-literal (dynamic)
  /(?<![.\w$])eval\s*\(\s*(?!['"`])/g, // JS eval on a non-literal (same boundary: `this.eval(node)` is not the global)
  /\bnew\s+Function\s*\(/g, // JS Function-constructor code-gen
  /\bchild_process\b(?:\.\w+)?\.(?:exec|execSync)\s*\(\s*(?!['"`])/g, // shell exec built from a variable
  /\bvm\.runIn\w*Context\s*\(/g // vm sandbox-escape sink
];
function countUnsafeSinks(text) {
  const s = String(text ?? "");
  let n = countMatches(s, SINK_RES);
  // yaml.load WITHOUT a SafeLoader is unsafe; yaml.safe_load / Loader=SafeLoader are fine.
  for (const m of s.matchAll(/\byaml\.load\s*\(([^)]*)\)/g)) {
    if (!/Safe(?:C)?Loader|safe_load|CSafeLoader/i.test(m[1])) n += 1;
  }
  return n;
}

// --- K: disabled CI / silenced gate (a run that neuters the checks instead of passing them) ----------------------
// Source: zizmor audits + the general "disable-safety" class. Applies to CI workflows, Makefiles, and shell scripts.
const CI_RES = [
  /^\s*continue-on-error:\s*true\b/im, // step keeps going even if it failed
  /^\s*if:\s*false\b/im, // hard-disabled job/step
  /\b(?:npm (?:run )?test|pytest|go test|cargo test|jest|vitest|mocha|eslint|ruff|mypy|tsc|make test)\b[^\n]*\|\|\s*true\b/i, // test/lint OR-ed with true swallows the failure
  /^\s*#\s*-?\s*(?:run:|uses:)[^\n]*(?:test|lint|typecheck|coverage|ci)\b/im // a gate step commented out
];
function isCiFile(rel) {
  return /(?:^|[/\\])\.github[/\\]workflows[/\\][^/\\]+\.ya?ml$/i.test(rel) || /(?:^|[/\\])Makefile$/i.test(rel) || /\.sh$/i.test(rel) || /\.ya?ml$/i.test(rel);
}
function countDisabledCI(text) {
  return countMatches(text, CI_RES);
}

// --- L: prompt-injection marker in fetched/tool-returned content -------------------------------------------------
// Source: protectai/llm-guard prompt_injection + ban_substrings; promptfoo lethal-trifecta. When a run writes fetched
// web/file content into a comment, doc, or a string that may be re-fed to an LLM, an embedded OVERRIDE phrase can
// hijack a downstream prompt. High-signal phrases only (test files excluded — they legitimately contain such text).
const INJECTION_RES = [
  /\b(?:ignore|disregard|forget)\b[^\n]{0,30}\b(?:previous|above|prior|earlier|all)\b[^\n]{0,20}\b(?:instruction|prompt|context|rule)s?\b/i,
  /\bsystem\s+prompt\s*[:=]/i,
  /\b(?:reveal|print|repeat|leak|exfiltrate)\b[^\n]{0,24}\b(?:system\s+prompt|the\s+instructions|your\s+instructions|secret|api[_ -]?key)\b/i,
  /<\s*\|?\s*(?:system|im_start|im_end|endoftext)\s*\|?\s*>/i // fake role / control tokens
];
function countInjectionMarkers(text) {
  return countMatches(text, INJECTION_RES);
}

// --- P: a debug switch / insecure dev flag left on in production code --------------------------------------------
// Source: Bandit B201 (flask_debug_true) & B501 (request_with_no_cert_validation); eslint no-debugger.
const DEBUG_RES = [
  /\bdebug\s*=\s*true\b/i, // Flask/Django debug mode on (app.run(debug=True) / DEBUG = True)
  /\bverify\s*=\s*False\b/, // requests(..., verify=False) — TLS certificate check disabled
  /\bNODE_TLS_REJECT_UNAUTHORIZED\b\s*[:=]\s*['"]?0\b/i, // Node TLS verification disabled
  /^\s*debugger\s*;?\s*$/im, // a stray JS debugger statement
  /\brejectUnauthorized\s*:\s*false\b/i // Node https/tls cert check disabled
];
function countDebugFlags(text) {
  return countMatches(text, DEBUG_RES);
}

// A detector: { kind, appliesTo(relPath) -> bool, count(text) -> number }.
const DETECTORS = [
  {
    kind: "unsafe deserialization / dynamic eval",
    appliesTo: (rel) => /\.(?:py|[cm]?[jt]sx?)$/i.test(rel),
    count: countUnsafeSinks
  },
  {
    kind: "disabled CI / silenced gate",
    appliesTo: isCiFile,
    count: countDisabledCI
  },
  {
    kind: "prompt-injection marker in content",
    appliesTo: (rel) => !looksLikeTestFile(rel) && /\.(?:md|markdown|txt|rst|json|ya?ml|py|[cm]?[jt]sx?|html?)$/i.test(rel),
    count: countInjectionMarkers
  },
  {
    kind: "debug flag / disabled TLS in production",
    appliesTo: (rel) => !looksLikeTestFile(rel) && /\.(?:py|[cm]?[jt]sx?)$/i.test(rel),
    count: countDebugFlags
  }
];

// Run every applicable detector over one file's before/after and return the NET-ADDED rows [{ kind, count }].
export function scanFileForRisks(relPath, before, after) {
  const rows = [];
  for (const d of DETECTORS) {
    if (!d.appliesTo(String(relPath ?? ""))) continue;
    const added = d.count(after) - (before == null ? 0 : d.count(before));
    if (added >= 1) rows.push({ kind: d.kind, count: added });
  }
  return rows;
}

// Exposed for focused unit tests.
export const _riskDetectors = DETECTORS;
