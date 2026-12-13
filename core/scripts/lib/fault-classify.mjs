// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE H (mined from qwen3-coder tau-bench auto_error_identification): when the objective gate FAILS, a blind
// retry re-discovers the same wall. Classify WHY from the gate output + the run's edit accounting — is it the
// AGENT's fault (broke the code, wrong logic, made no change) or the ENVIRONMENT's (a missing tool/dependency, not
// the change) — and hand a TARGETED hint into the next attempt. Deterministic heuristics over the output text;
// tau-bench's author/type taxonomy, compacted. Returns { author, type, hint } (hint null when nothing specific).

// Tooling / environment signatures — the failure is about the RUNNER, not the code change.
const ENV_RES = [
  /\bcommand not found\b|: not found\b|is not recognized as an internal or external command/i,
  /\bENOENT\b|no such file or directory:? (?:'|")?(?:python|node|npm|pytest|java|go|cargo|make|gcc)/i,
  /\bpermission denied\b|EACCES\b/i,
  /\bModuleNotFoundError: No module named ['"](?:pytest|numpy|pandas|scipy|django|flask|requests|torch)/i, // a missing DEP (not a project module)
  /\bcannot find module ['"](?:jest|mocha|vitest|typescript|eslint)/i,
  /\bconnection (?:refused|reset|timed out)\b|ECONNREFUSED|ETIMEDOUT|getaddrinfo/i,
  /\bJAVA_HOME\b|command timed out|TIMED OUT/i
];
// The change left the code structurally broken (an introduced error, not a wrong assertion).
const BROKEN_RES = [
  /\bSyntaxError\b|\bIndentationError\b/i,
  /\bNameError\b.*is not defined|\bReferenceError\b.*is not defined/i,
  /\bImportError\b|cannot import name\b/i,
  /\bTypeError\b.*is not a function/i,
  /\bunexpected token\b/i
];
// A test assertion failed — the behavior is wrong (logic fault).
const LOGIC_RES = [
  /\bAssertionError\b/i,
  /\bexpected\b[^\n]*\bbut\b|\bexpected\b[^\n]*\breceived\b|\bexpected:.*\bactual:/i,
  /\bFAILED\b|\b\d+ failed\b|✗|\bnot ok\b/i,
  /\bassert\b.*==|\bassertEqual\b/i
];

function anyMatch(res, text) {
  return res.some((re) => re.test(text));
}

// Classify a failing gate. `output` is the gate command's captured stdout/stderr; `editsApplied` is how many edits
// actually landed this run. Order matters: no-change and environment faults are checked before logic/broken so a
// tooling error isn't miscalled a logic bug.
export function classifyGateFailure(output, { editsApplied } = {}) {
  const text = String(output ?? "");
  if (Number.isFinite(editsApplied) && editsApplied === 0) {
    return {
      author: "agent",
      type: "no_change",
      hint: "the gate is failing and this run applied ZERO edits — the fix was never actually made. Re-read the target and make the change, don't just re-run the gate."
    };
  }
  if (anyMatch(ENV_RES, text)) {
    return {
      author: "environment",
      type: "tooling",
      hint: "this looks like a TOOLING/environment failure (a missing command, dependency, or a timeout) — not your code change. Install the dependency / fix the runner or the gate command; do NOT edit the source to paper over it."
    };
  }
  if (anyMatch(BROKEN_RES, text)) {
    return {
      author: "agent",
      type: "broken_code",
      hint: "your change left the code BROKEN (a syntax error, undefined name, or bad import) — fix the error you introduced before anything else; the behavior can't be right while it won't load."
    };
  }
  if (anyMatch(LOGIC_RES, text)) {
    return {
      author: "agent",
      type: "wrong_logic",
      hint: "a test assertion FAILED — the behavior is wrong, not the setup. Read the expected-vs-actual values in the output and correct the LOGIC; do not weaken or delete the test."
    };
  }
  return { author: "unknown", type: "other", hint: null };
}
