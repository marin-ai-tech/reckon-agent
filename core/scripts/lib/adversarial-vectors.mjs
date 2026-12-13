// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.177.0 (OpenSpec change `review-debate`, part A — adversarial verification). A panel critic that returns
// `findings: []` has said nothing anyone can check: it may have examined five hypotheses and cleared them, or skimmed.
// With `RECKON_ADVERSARIAL_VECTORS=N` each critic is told it must ACCOUNT for at least N distinct failure hypotheses —
// each a finding or an `examined` entry — and the ENGINE counts what it can verify: a finding by the quote-integrity
// check, an examined entry by its anchor (the file exists in the reviewed tree or on its pre-change side, and the
// cited lines are inside it). Prose without an anchor does not count.
//
// N is a number of ATTEMPTS, never a quota of findings: reporting none is correct when the code is sound, and the
// directive says so — a critic that is paid per finding invents them. The figure is a report line and a payload block,
// never a gate: an anchor proves where a critic looked, not how well.
//
// Pure module: the line-count lookup is injected (production passes `fileLineCountFs`), so every rule is unit-testable.

const MAX_N = 10;

/** `RECKON_ADVERSARIAL_VECTORS`: an integer 1..10, else 0 (off — every byte of v3.176.0 behaviour). */
export function resolveAdversarialVectors(env = process.env) {
  const n = Number.parseInt(String(env?.RECKON_ADVERSARIAL_VECTORS ?? "").trim(), 10);
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.min(n, MAX_N);
}

/** The paragraph appended to every critic's focus when the flag is on. */
export function adversarialVectorsDirective(n) {
  if (!Number.isInteger(n) || n < 1) return "";
  return [
    `ACCOUNTING — you must account for at least ${n} distinct failure hypotheses about this change. Each is EITHER a finding OR an entry in a top-level "examined" array of this shape:`,
    '{"hypothesis": "what could go wrong", "file": "path", "line_start": 1, "line_end": 1, "why_it_does_not_hold": "what in the code rules it out"}.',
    `${n} counts ATTEMPTS, not findings: if the code is sound, return an empty "findings" array and ${n} "examined" entries — that is a correct and complete answer. Never invent a finding to reach ${n}.`,
    "An examined entry counts only when its file exists and its line range lies inside the file; an entry without a real anchor is discarded."
  ].join("\n");
}

const norm = (t) => String(t ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * One critic's accounting.
 * - `review`: the critic's own parsed output (before the panel merge).
 * - `flagged`: the finding indexes the quote-integrity check flagged for THIS review.
 * - `lineCount(file) => number|null`: injected anchor lookup.
 * Returns { required, accounted, findingsOk, examinedOk, rejected: [{ index, reason }], shortfall }.
 */
export function countAccounted({ review, flagged = [], lineCount, required = 0 } = {}) {
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const flaggedSet = new Set((flagged ?? []).map((f) => (typeof f === "number" ? f : f?.index)));
  const findingsOk = findings.filter((f, i) => f && typeof f === "object" && !flaggedSet.has(i)).length;
  const examined = Array.isArray(review?.examined) ? review.examined : [];
  const rejected = [];
  const seen = new Set();
  let examinedOk = 0;
  examined.forEach((e, index) => {
    if (!e || typeof e !== "object") return void rejected.push({ index, reason: "not-an-object" });
    const hypothesis = norm(e.hypothesis);
    if (!hypothesis) return void rejected.push({ index, reason: "no-hypothesis" });
    const file = typeof e.file === "string" ? e.file.trim() : "";
    const start = Number(e.line_start);
    const end = e.line_end == null ? start : Number(e.line_end);
    if (!file || !Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      return void rejected.push({ index, reason: "no-anchor" });
    }
    const lines = typeof lineCount === "function" ? lineCount(file) : null;
    if (lines == null) return void rejected.push({ index, reason: "file-missing" });
    if (end > lines) return void rejected.push({ index, reason: "out-of-range" });
    if (seen.has(hypothesis)) return void rejected.push({ index, reason: "duplicate" });
    seen.add(hypothesis);
    examinedOk += 1;
  });
  const accounted = findingsOk + examinedOk;
  return { required, accounted, findingsOk, examinedOk, rejected, shortfall: required > 0 && accounted < required };
}

/** The report line for a critic that fell short, or null. */
export function describeVectorShortfall(entry) {
  if (!entry?.shortfall) return null;
  const bad = entry.rejected?.length ?? 0;
  return `Critic ${entry.key} accounted for ${entry.accounted} of ${entry.required} required failure hypotheses${bad > 0 ? ` (${bad} unanchored, out of range or repeated)` : ""}.`;
}
