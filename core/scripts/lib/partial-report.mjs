// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.176.0 (field, project A phase 3 — `docs/feedback-executors-phase3.md` §4.4): a run cut short by the time or usage
// limit left a bare `stopReason` on its job — no account of what was done, what is unverified and what remains — and the
// operator switched Reckon off until the limit recovered. `--resume` and `result` existed; the record between them did not.
//
// The report is written by the ENGINE from its own records (the surviving edits, the gate, the ledger of what is left) —
// never by the model, whose last word at a limit stop is by definition missing. It is stored on the job, printed by `result`
// and the live footer as a `PARTIAL` block, and kept under `.reckon/` (engine state the model cannot write) so `--resume`
// can seed the continuation's first turn from it.

import fs from "node:fs";
import path from "node:path";

/** The stops that are a LIMIT — the run could have gone on, and a resume continues it. */
// v3.187.0 (cost-cap, ENG-1): the run's money budget is a limit too - the stopped run's account and its resume hint.
export const LIMIT_STOPS = new Set(["timeout", "max_iterations", "usage_limit"]);
// v3.187.0 (cost-cap, ENG-1): the run's money budget (RECKON_MAX_USD) stops a run the same way - it leaves the same
// account and resume hint - but it is kept apart from the LIMIT set above: raising the cap is the user's decision.
export const BUDGET_STOPS = new Set(["cost-limit", "cost-unknown"]);
/** A stop that leaves a partial report: a LIMIT stop or a cost-budget stop. */
export const isReportedStop = (stopReason) => LIMIT_STOPS.has(stopReason) || BUDGET_STOPS.has(stopReason);

/** A stop caused by the provider being unwilling or unable (an error, or an exhausted balance / usage limit). */
export function isProviderStop(stopReason) {
  // v3.193.0: a repeating provider interrupted before finish is incomplete even when partial prose exists.
  return stopReason === "error" || stopReason === "usage_limit" || stopReason === "repeated-output" || stopReason === "model-output-limit";
}

/** An exhausted account balance (HTTP 402) or an exhausted usage limit (429 after the retries): the stop is `usage_limit`. */
export function isUsageLimitError(error) {
  const status = Number(error?.status);
  return status === 402 || status === 429;
}

const REASON_TEXT = {
  timeout: "the wall-clock ceiling (RECKON_RUN_TIMEOUT_MS)",
  max_iterations: "the iteration budget",
  usage_limit: "the provider's usage limit or an exhausted account balance (HTTP 402 / 429)",
  "cost-limit": "the cost cap (RECKON_MAX_USD)",
  "cost-unknown": "a model call whose cost could not be priced under the cost cap (RECKON_MAX_USD)"
};

/**
 * The stored record. `editedFiles` / `remaining` / `unverified` / `questions` are lists of strings; `gate` is the summary the
 * footer already carries (or null); `resumeHint` is the command that continues the run.
 */
export function buildPartialReport({ stopReason, editedFiles = [], gate = null, remaining = [], unverified = [], questions = [], resumeHint = null } = {}) {
  if (!isReportedStop(stopReason)) return null;
  return {
    stopReason,
    editedFiles: [...new Set((editedFiles ?? []).map(String))],
    gate: gate ? { passed: Boolean(gate.passed), command: gate.command ?? null, failedStep: gate.failedStep ?? null } : null,
    unverified: [...new Set((unverified ?? []).map(String))],
    remaining: [...new Set((remaining ?? []).map(String))],
    questions: [...new Set((questions ?? []).map(String))],
    resumeHint: resumeHint ?? null
  };
}

/** What the run had NOT verified at the stop — from the gate record, never from the model. */
export function deriveUnverified({ gate, editedCount = 0 } = {}) {
  const out = [];
  if (gate && gate.passed === false) out.push(`the exit gate ${gate.failedStep ? `(\`${gate.failedStep}\`) ` : ""}was RED at the stop`);
  else if (!gate && editedCount > 0) out.push("no exit gate ran — the edits on disk are unverified");
  return out;
}

/** The `PARTIAL — stopped by <reason>` block, as lines; `[]` for no report. */
export function renderPartialReport(report) {
  if (!report || !isReportedStop(report.stopReason)) return [];
  const lines = [`PARTIAL — stopped by ${report.stopReason} (${REASON_TEXT[report.stopReason]}); the work below is on disk and not finished`];
  lines.push(report.editedFiles.length ? `  edited so far: ${report.editedFiles.join(", ")}` : "  edited so far: nothing survived");
  lines.push(
    report.gate
      ? `  gate: ${report.gate.passed ? "passed" : `RED${report.gate.failedStep ? ` at ${report.gate.failedStep}` : ""}`}${report.gate.command ? ` (\`${report.gate.command}\`)` : ""}`
      : "  gate: none configured"
  );
  for (const u of report.unverified) lines.push(`  unverified: ${u}`);
  for (const r of report.remaining) lines.push(`  remaining: ${r}`);
  for (const q of report.questions) lines.push(`  question: ${q}`);
  if (report.resumeHint) lines.push(`  resume: ${report.resumeHint}`);
  return lines;
}

const REPORT_FILE = path.join(".reckon", "partial-report.json");
export const partialReportPath = (workspaceRoot) => path.join(workspaceRoot, REPORT_FILE);

export function writePartialReport(workspaceRoot, report) {
  try {
    const file = partialReportPath(workspaceRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    return file;
  } catch {
    return null;
  }
}

export function readPartialReport(workspaceRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(partialReportPath(workspaceRoot), "utf8"));
    return isReportedStop(parsed?.stopReason) ? parsed : null;
  } catch {
    return null;
  }
}

export function clearPartialReport(workspaceRoot) {
  try {
    fs.rmSync(partialReportPath(workspaceRoot), { force: true });
  } catch {
    // best-effort: a stale report is superseded by the next stop's write
  }
}

/** The first-turn seed of a resumed run: what the previous run left on disk, unverified and undone. */
export function partialReportSeed(report) {
  if (!report) return null;
  const list = (xs) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- (none recorded)");
  return (
    `The previous run of this task stopped by ${report.stopReason} — it did not finish. The engine's record of where it stopped:\n` +
    `Edited so far (already on disk — do not redo them):\n${list(report.editedFiles)}\n` +
    `Unverified:\n${list(report.unverified)}\n` +
    `Remaining:\n${list(report.remaining)}\n` +
    "Continue from here; verify what is unverified before you finish."
  );
}
