// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-43: what a job was asked to do and, once it ends, what came of it — shaped once for the dashboard, the jobs
// list, the tray and the A2A verdict artifact. Nothing here is new data: the brief is the A2A message text or the
// stored task request (its prompt and checks), the outcome is the verdict, the gate, the changed files and the
// report the run already recorded. Every text goes through the secret redactor here, so no caller can forget it.
import { redactSecrets } from "./redact.mjs";

export const BRIEF_PREVIEW = 240;
export const BRIEF_FULL = 8000;
const REPORT_EXCERPT_LINES = 12;
const REPORT_EXCERPT_CHARS = 2000;
const FILES_SHOWN = 50;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);

const clip = (text, max) => {
  const s = String(text ?? "").replace(/\r\n/g, "\n").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
// The first line that says something, without its Markdown heading, quote or list marker and bold markers: a
// review report starts with "## Review: …", which reads badly after "Completed — ".
const firstLine = (text) => {
  const line = String(text ?? "").split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^[#=\-*_`>]+$/.test(l)) ?? "";
  return line.replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+)/, "").replace(/\*\*(.+?)\*\*/g, "$1").trim();
};

/** The checks a task must pass: `--until` / `--until-all` from the stored request, or the A2A arguments. */
function checksOf(job, rec) {
  const chain = Array.isArray(job?.request?.gateChain) ? job.request.gateChain : null;
  if (chain?.length) {
    return chain.map((s) => (typeof s === "string" ? { name: null, command: s } : { name: s?.name ?? null, command: String(s?.command ?? "") })).filter((c) => c.command);
  }
  const args = rec?.args ?? {};
  if (args.untilAll && typeof args.untilAll === "object") return Object.entries(args.untilAll).map(([name, command]) => ({ name, command: String(command) }));
  if (typeof args.until === "string" && args.until.trim()) return [{ name: null, command: args.until }];
  return [];
}

/**
 * What the job was asked: `{ text, source, checks, mode, skill }`. `source` says where the text came from —
 * `a2a` (the message), `request` (the stored task prompt), `summary` (the short line saved at creation, all an
 * older or a foreground job has) or `none`. `stored` says the job carries its stored record, not only the index row.
 */
export function describeTask(job, rec = null, { env = process.env, full = false, stored = false } = {}) {
  const max = full ? BRIEF_FULL : BRIEF_PREVIEW;
  let text = "";
  let source = "none";
  if (rec && String(rec.text ?? "").trim()) {
    text = rec.text;
    source = "a2a";
  } else if (typeof job?.request?.prompt === "string" && job.request.prompt.trim()) {
    text = job.request.prompt;
    source = "request";
  } else {
    // `brief` is the creation-time summary, kept apart from the result summary (ENG-43). Without it: the stored job
    // file keeps the creation summary for good, while the INDEX summary of a finished job is its result line — so
    // an index row of a finished job without `brief` has no brief to show.
    const fallback = job?.brief ?? (stored || !TERMINAL.has(job?.status) ? job?.summary : null);
    if (String(fallback ?? "").trim()) {
      text = fallback;
      source = "summary";
    }
  }
  const shown = full ? clip(redactSecrets(text, env), max) : clip(oneLine(redactSecrets(text, env)), max);
  const write = typeof job?.request?.write === "boolean" ? job.request.write : typeof job?.write === "boolean" ? job.write : null;
  return {
    text: shown || null,
    source: shown ? source : "none",
    truncated: shown.endsWith("…"),
    checks: checksOf(job, rec).map((c) => ({ name: c.name, command: clip(redactSecrets(c.command, env), 300) })),
    mode: job?.jobClass === "review" || rec?.skill === "review" || rec?.skill === "adversarial-review" ? "review" : write === true ? "write" : write === false ? "read-only" : null,
    skill: rec?.skill ?? null
  };
}

/** The changed files and the edit count a task result records (the same fields the MCP status line reads). */
export function resultChanges(payload) {
  const p = payload ?? {};
  const files = [...new Set([...(Array.isArray(p.touchedFiles) ? p.touchedFiles : []), ...(Array.isArray(p.diskChangedFiles) ? p.diskChangedFiles : [])])].filter((f) => typeof f === "string");
  const edits = [p.editsApplied, p.survivingEdits, p.edits].find((n) => Number.isFinite(n)) ?? null;
  return { files, edits };
}

/** The gate as the result recorded it: `{ passed, command, loops }`, or null when the run had none. */
export function resultGate(payload) {
  const g = payload?.gate;
  if (g && typeof g === "object" && typeof g.passed === "boolean") return { passed: g.passed, command: g.command ?? null, loops: Number.isFinite(g.loops) ? g.loops : 0 };
  const v = payload?.verdict?.gate;
  return v === "passed" || v === "failed" ? { passed: v === "passed", command: null, loops: 0 } : null;
}

/**
 * What came of a finished job, or null while it runs: `{ status, done, headline, reasons, gate, changedFiles,
 * filesChanged, edits, costUsdEst, iterations, report }`. `headline` is one line a list or a notification can show;
 * `report` (full only) is the first lines of the rendered result.
 */
export function describeOutcome(job, { env = process.env, full = false, stored = false } = {}) {
  if (!TERMINAL.has(job?.status)) return null;
  const payload = job.result ?? {};
  const verdict = payload.verdict && typeof payload.verdict.done === "boolean" ? payload.verdict : null;
  // An index row carries no result payload, but it does carry the verdict's boolean (counters.done) and its reasons
  // as one line (notDone), written when the run ended.
  const done = verdict ? verdict.done : typeof job.counters?.done === "boolean" ? job.counters.done : null;
  let reasons = (Array.isArray(verdict?.reasons) ? verdict.reasons : []).map((r) => ({ code: String(r?.code ?? ""), text: redactSecrets(String(r?.text ?? ""), env) }));
  if (!reasons.length && done === false && String(job.notDone ?? "").trim()) reasons = [{ code: "", text: redactSecrets(String(job.notDone), env) }];
  const gate = resultGate(payload);
  const { files, edits } = resultChanges(payload);
  const cost = Number.isFinite(payload.costUsdEst) ? payload.costUsdEst : null;
  const rendered = typeof job.rendered === "string" ? job.rendered : "";
  const verdictWord = job.status === "cancelled" ? "Cancelled" : done === true ? "DONE" : done === false ? "NOT DONE" : job.status === "completed" ? "Completed" : "Failed";
  const bits = [verdictWord];
  const codes = reasons.map((r) => r.code).filter(Boolean);
  if (done === false && codes.length) bits[0] += ` (${codes.join(", ")})`;
  if (gate) bits.push(`gate ${gate.passed ? "green" : "red"}`);
  if (files.length) bits.push(`${files.length} file${files.length === 1 ? "" : "s"} changed`);
  if (cost !== null) bits.push(`≈$${cost.toFixed(2)}`);
  // The one line after the verdict. NOT DONE: the first reason, because that is what the operator must act on.
  // Otherwise what the run said it did: the model's final message (rawOutput), then on an index row the summary the
  // run ended with (a stored record's summary is the creation brief, never the result), then the rendered report,
  // whose first line can be a banner, then the failure's own words.
  const said = (done === false ? reasons[0]?.text : "") || firstLine(payload.rawOutput) || (!stored ? firstLine(job.summary) : "") || firstLine(rendered) || job.errorMessage || "";
  const out = {
    status: job.status,
    done,
    headline: clip(redactSecrets(`${bits.join(" · ")}${said && !bits.join(" ").includes(said) ? ` — ${oneLine(said)}` : ""}`, env), BRIEF_PREVIEW),
    reasons,
    gate: gate ? { ...gate, command: gate.command ? clip(redactSecrets(gate.command, env), 300) : null } : null,
    filesChanged: files.length,
    changedFiles: files.slice(0, full ? 500 : FILES_SHOWN),
    edits,
    costUsdEst: cost,
    iterations: Number.isFinite(job.iterations) ? job.iterations : null
  };
  if (full) {
    const lines = redactSecrets(rendered, env).split(/\r?\n/);
    const head = lines.slice(0, REPORT_EXCERPT_LINES).join("\n");
    out.report = head ? clip(head, REPORT_EXCERPT_CHARS) : null;
    out.reportTruncated = lines.length > REPORT_EXCERPT_LINES || head.length > REPORT_EXCERPT_CHARS;
  }
  return out;
}
