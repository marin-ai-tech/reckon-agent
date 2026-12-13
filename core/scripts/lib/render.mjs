// SPDX-License-Identifier: AGPL-3.0-or-later
import { verdictLine } from "./verdict.mjs";
import { renderFixMagnets } from "./fix-history.mjs";
import { repeatedArgNote } from "./repeated-arg-scan.mjs";
import { stripMarkdownEmphasis } from "./md-text.mjs";
import { looksLikeTestFile } from "./test-hint.mjs";
import { describeDestructiveMigration, describeOutOfBriefEdits } from "./diff-findings.mjs";
import { describeSharedCodeEdits } from "./shared-code.mjs";
import { describeTaskWorktree } from "./git.mjs";
import { describeVectorShortfall } from "./adversarial-vectors.mjs";
import { renderDebateBlock } from "./review-debate.mjs";
import { isProviderStop, renderPartialReport } from "./partial-report.mjs";
import { describePathConflicts } from "./protected-paths.mjs";
import { crossExamSummary } from "./cross-exam.mjs";
import { acceptanceSummary } from "./acceptance.mjs";
import { numberSummary } from "./number-provenance.mjs";
import { providedNumber } from "./num.mjs";
import { redactSecrets } from "./redact.mjs";

// A finding the critic itself rates below this is one the critic considers more likely wrong than right.
// 0.5 is not a tuned threshold — it is the point where the model's own estimate crosses from "probably a
// defect" to "probably not", which is the only place a principled line exists.
export const LOW_CONFIDENCE = 0.5;

function severityRank(severity) {
  switch (severity) {
    case "critical":
      return 0;
    case "high":
      return 1;
    case "medium":
      return 2;
    default:
      return 3;
  }
}

function formatLineRange(finding) {
  if (!finding.line_start) {
    return "";
  }
  if (!finding.line_end || finding.line_end === finding.line_start) {
    return `:${finding.line_start}`;
  }
  return `:${finding.line_start}-${finding.line_end}`;
}

function validateReviewResultShape(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return "Expected a top-level JSON object.";
  }
  if (typeof data.verdict !== "string" || !data.verdict.trim()) {
    return "Missing string `verdict`.";
  }
  if (typeof data.summary !== "string" || !data.summary.trim()) {
    return "Missing string `summary`.";
  }
  if (!Array.isArray(data.findings)) {
    return "Missing array `findings`.";
  }
  if (!Array.isArray(data.next_steps)) {
    return "Missing array `next_steps`.";
  }
  return null;
}

function normalizeReviewFinding(finding, index) {
  const source = finding && typeof finding === "object" && !Array.isArray(finding) ? finding : {};
  const lineStart = Number.isInteger(source.line_start) && source.line_start > 0 ? source.line_start : null;
  const lineEnd =
    Number.isInteger(source.line_end) && source.line_end > 0 && (!lineStart || source.line_end >= lineStart)
      ? source.line_end
      : lineStart;

  return {
    severity: typeof source.severity === "string" && source.severity.trim() ? source.severity.trim() : "low",
    title: typeof source.title === "string" && source.title.trim() ? source.title.trim() : `Finding ${index + 1}`,
    body: typeof source.body === "string" && source.body.trim() ? source.body.trim() : "No details provided.",
    file: typeof source.file === "string" && source.file.trim() ? source.file.trim() : "unknown",
    line_start: lineStart,
    line_end: lineEnd,
    // ADOPTED FROM rejudge (v3.45.0), whose judge is told: "if a model cannot confirm something, reflect that
    // uncertainty in your final answer — do not present it as fact." Our review schema REQUIRES every critic to
    // rate its own finding 0..1, and this function used to drop the number on the floor: the only reader of
    // `.confidence` in the whole engine was the panel merge's de-duplicator. So a `critical` the critic itself
    // rated 0.30 was printed above a `high` it rated 0.95, and the operator was never told either number.
    // `"confidence": null` is a critic DECLINING to rate, not a critic rating zero. `Number(null)` is 0, which
    // printed `confidence 0.00` and drew the low-confidence warning — an accusation built out of a coercion.
    confidence: providedNumber(source.confidence) === null ? null : Math.min(1, Math.max(0, providedNumber(source.confidence))),
    recommendation: typeof source.recommendation === "string" ? source.recommendation.trim() : ""
  };
}

function normalizeReviewResultData(data) {
  return {
    verdict: data.verdict.trim(),
    summary: data.summary.trim(),
    findings: data.findings.map((finding, index) => normalizeReviewFinding(finding, index)),
    next_steps: data.next_steps
      .filter((step) => typeof step === "string" && step.trim())
      .map((step) => step.trim())
  };
}

function isStructuredReviewStoredResult(storedJob) {
  const result = storedJob?.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return false;
  }
  return (
    Object.prototype.hasOwnProperty.call(result, "result") ||
    Object.prototype.hasOwnProperty.call(result, "parseError")
  );
}

// FEEDBACK (operator UX — "в текущем виде его сложно читать человеку"): the status surfaces are read
// as MARKDOWN by the hosts (Claude chat, Cursor, IDE panels), where a single newline inside a
// paragraph COLLAPSES — the old shape indented every field two spaces under one bullet, which
// markdown treats as a continuation of the same paragraph, so id, phase, log path and progress all
// ran together into one unreadable blob. The category fix: every field is its OWN list item (list
// items never collapse), ids/commands/paths sit in backtick code spans (copyable, and backslash
// paths survive), and the job headline carries a status icon so state is visible at a glance.
const JOB_STATUS_ICONS = { queued: "⏳", running: "🔄", completed: "✅", failed: "❌", cancelled: "🚫" };

function jobHeadline(job) {
  const icon = JOB_STATUS_ICONS[job.status] ?? "•";
  const parts = [`\`${job.id}\` — ${icon} **${job.status || "unknown"}**`];
  if (job.kindLabel) {
    parts.push(job.kindLabel);
  }
  if (job.title) {
    parts.push(job.title);
  }
  return parts.join(" · ");
}

function escapeMarkdownCell(value) {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function appendActiveJobsTable(lines, jobs) {
  lines.push("Active jobs:");
  lines.push("| Job | Kind | Status | Phase | Elapsed | Thread | Summary | Actions |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const job of jobs) {
    const actions = [`/reckon:status ${job.id}`];
    if (job.status === "queued" || job.status === "running") {
      actions.push(`/reckon:cancel ${job.id}`);
    }
    lines.push(
      `| ${escapeMarkdownCell(job.id)} | ${escapeMarkdownCell(job.kindLabel)} | ${escapeMarkdownCell(job.status)} | ${escapeMarkdownCell(job.phase ?? "")} | ${escapeMarkdownCell(job.elapsed ?? "")} | ${escapeMarkdownCell(job.threadId ?? "")} | ${escapeMarkdownCell(job.summary ?? "")} | ${actions.map((action) => `\`${action}\``).join("<br>")} |`
    );
  }
}

function pushJobDetails(lines, job, options = {}) {
  lines.push(`- ${jobHeadline(job)}`);
  // Every field is a NESTED LIST ITEM — never a bare indented continuation line (markdown collapses
  // those into the previous paragraph; that was the whole unreadability bug).
  const field = (label, value, { code = false } = {}) => {
    if (value === undefined || value === null || value === "") return;
    lines.push(`  - **${label}:** ${code ? `\`${value}\`` : value}`);
  };
  field("Summary", job.summary);
  // dsh-adopted ask-user: a run waiting on the operator is not "running slowly" — it is blocked on a person, and
  // the status surface is where that person finds out. Lead with the question and the exact command that answers it.
  if (job.pendingQuestion?.question) {
    field("⏸️ Waiting on you", job.pendingQuestion.question);
    if (Array.isArray(job.pendingQuestion.options) && job.pendingQuestion.options.length > 0) {
      lines.push("    - **Options:** " + job.pendingQuestion.options.map((o) => `\`${o}\``).join(" · "));
    }
    field("Answer", `/reckon:steer ${job.id} <your answer>`, { code: true });
  }
  // dsh-adopted operator inbox: steering queued but not yet claimed. The run picks it up at its next iteration
  // boundary, so "pending" is a normal transient state, not an error — say when it will land.
  if (Number(job.steeringPending) > 0) {
    field("Steering", `${job.steeringPending} message(s) queued — claimed at the run's next iteration`);
  }
  // FEEDBACK (reckon-office §5.9): `failed` on its own sent the operator to the log to find out which condition
  // failed a run whose gate was green. The reason travels with the record now, so the status surface states it.
  field("Not done", job.notDone);
  field("Phase", job.phase);
  // v3.175.0 (field, project A — R9): the methodology the run chose, beside the phase — the log had it,
  // the status did not, and the orchestrator asked for it where it polls.
  field("Methodology", job.method);
  if (options.showElapsed) field("Elapsed", job.elapsed);
  if (options.showDuration) field("Duration", job.duration);
  if (Number.isFinite(job.iterations)) field("Iterations", String(job.iterations));
  if (Number.isFinite(job.totalTokens) && job.totalTokens > 0) field("Tokens", String(job.totalTokens));
  if (job.threadId) {
    field("Thread", job.threadId, { code: true });
    field("Resume", "/reckon:rescue --resume", { code: true });
  }
  if (options.showLog) field("Log", job.logFile, { code: true });
  // v3.175.0 (field, project A — R5): the `Cancel: /reckon:cancel <id>` field is gone from the text status —
  // a naive watcher read it as an instruction, and the id is on the headline while the command is in the README,
  // the active-jobs table and renderCancelReport. The lead asked for the line to go.
  if (job.status !== "queued" && job.status !== "running" && options.showResultHint) {
    field("Result", `/reckon:result ${job.id}`, { code: true });
  }
  if (job.status !== "queued" && job.status !== "running" && job.jobClass === "task" && job.write && options.showReviewHint) {
    field("Review changes", "/reckon:review --wait", { code: true });
    field("Stricter review", "/reckon:adversarial-review --wait", { code: true });
  }
  if (job.progressPreview?.length) {
    lines.push("  - **Progress:**");
    for (const line of job.progressPreview) {
      lines.push(`    - ${line}`);
    }
  }
}

function appendReasoningSection(lines, reasoningSummary) {
  if (!Array.isArray(reasoningSummary) || reasoningSummary.length === 0) {
    return;
  }

  lines.push("", "Reasoning:");
  for (const section of reasoningSummary) {
    lines.push(`- ${section}`);
  }
}

export function renderSetupReport(report) {
  const lines = [
    "# Reckon Setup",
    "",
    `Status: ${report.ready ? "ready" : "needs attention"}`,
    "",
    "Checks:",
    `- node: ${report.node.detail}`,
    `- RECKON_API_KEY: ${report.auth.detail}`,
    `- API reachability: ${report.api.detail}`,
    ...(report.balance ? [`- balance: ${report.balance.detail}${report.balance.available === false ? " — EXHAUSTED, every call would be refused" : ""}`] : []),
    ...(report.isolation ? [`- isolation: ${report.isolation.mode}${report.isolation.backend ? ` (${report.isolation.backend}${report.isolation.verified ? "" : ", unverified"})` : ""} — ${report.isolation.available && report.isolation.mode !== "off" ? `active${report.isolation.limits.length ? `; limits: ${report.isolation.limits.join("; ")}` : ""}` : report.isolation.reason}`] : []),
    `- session runtime: ${report.sessionRuntime.label}`,
    `- review gate: ${report.reviewGateEnabled ? "enabled" : "disabled"}`,
    ""
  ];

  if (report.actionsTaken.length > 0) {
    lines.push("Actions taken:");
    for (const action of report.actionsTaken) {
      lines.push(`- ${action}`);
    }
    lines.push("");
  }

  if (report.nextSteps.length > 0) {
    lines.push("Next steps:");
    for (const step of report.nextSteps) {
      lines.push(`- ${step}`);
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderReviewResult(parsedResult, meta) {
  if (!parsedResult.parsed) {
    const lines = [
      `# Reckon ${meta.reviewLabel}`,
      "",
      "DeepSeek did not return valid structured JSON.",
      "",
      `- Parse error: ${parsedResult.parseError}`
    ];

    if (parsedResult.rawOutput) {
      lines.push("", "Raw final message:", "", "```text", parsedResult.rawOutput, "```");
    }

    appendReasoningSection(lines, meta.reasoningSummary ?? parsedResult.reasoningSummary);

    return `${lines.join("\n").trimEnd()}\n`;
  }

  const validationError = validateReviewResultShape(parsedResult.parsed);
  if (validationError) {
    const lines = [
      `# Reckon ${meta.reviewLabel}`,
      "",
      `Target: ${meta.targetLabel}`,
      "DeepSeek returned JSON with an unexpected review shape.",
      "",
      `- Validation error: ${validationError}`
    ];

    if (parsedResult.rawOutput) {
      lines.push("", "Raw final message:", "", "```text", parsedResult.rawOutput, "```");
    }

    appendReasoningSection(lines, meta.reasoningSummary ?? parsedResult.reasoningSummary);

    return `${lines.join("\n").trimEnd()}\n`;
  }

  const data = normalizeReviewResultData(parsedResult.parsed);
  // Quote-integrity (hyperresearch): per-ORIGINAL-index notes for findings whose cited file/line/quote
  // could not be verified against the tree. Attached before sorting so the mapping survives the reorder.
  const integrityNotes = new Map();
  for (const f of meta.integrity?.flagged ?? []) {
    integrityNotes.set(f.index, f.reasons.join("; "));
  }
  // Severity first, then the critic's OWN confidence, descending. A missing rating sorts as 1 — an absent
  // self-doubt is not evidence of doubt, so a malformed finding is never demoted for it.
  const confidenceOrder = (f) => -(f.confidence == null ? 1 : f.confidence);
  const findings = data.findings
    .map((finding, index) => ({ ...finding, integrityNote: integrityNotes.get(index) ?? null }))
    .sort(
      (left, right) =>
        severityRank(left.severity) - severityRank(right.severity) || confidenceOrder(left) - confidenceOrder(right)
    );
  const lowConfidence = findings.filter((f) => f.confidence != null && f.confidence < LOW_CONFIDENCE);
  const lines = [
    `# Reckon ${meta.reviewLabel}`,
    "",
    `Target: ${meta.targetLabel}`,
    `Verdict: ${data.verdict}`,
    "",
    data.summary,
    ""
  ];

  if (findings.length === 0) {
    lines.push("No material findings.");
  } else {
    lines.push("Findings:");
    for (const finding of findings) {
      const lineSuffix = formatLineRange(finding);
      const conf = finding.confidence == null ? "" : ` · confidence ${finding.confidence.toFixed(2)}`;
      lines.push(`- [${finding.severity}] ${finding.title} (${finding.file}${lineSuffix})${conf}`);
      lines.push(`  ${finding.body}`);
      if (finding.recommendation) {
        lines.push(`  Recommendation: ${finding.recommendation}`);
      }
      if (finding.confidence != null && finding.confidence < LOW_CONFIDENCE) {
        lines.push(
          `  ⚠ Low confidence: the critic rated its own finding ${finding.confidence.toFixed(2)} — by its own ` +
            "estimate this is more likely wrong than right. A lead to check, not a defect to act on."
        );
      }
      if (finding.integrityNote) {
        lines.push(`  ⚠ Unverified anchor: ${finding.integrityNote}`);
      }
    }
    if (integrityNotes.size > 0) {
      lines.push(
        "",
        `Note: ${integrityNotes.size} finding(s) cite anchors that could not be verified against the tree ` +
          "(marked ⚠ above) — confirm the location before acting on them."
      );
    }
    if (lowConfidence.length > 0) {
      lines.push(
        "",
        `Note: ${lowConfidence.length} finding(s) carry a self-rated confidence below ${LOW_CONFIDENCE.toFixed(2)} ` +
          "— the critic's own doubt, reported rather than hidden."
      );
    }
    const crossExamNote = crossExamSummary(meta.crossExam);
    if (crossExamNote) {
      lines.push("", crossExamNote);
    }
  }

  if (data.next_steps.length > 0) {
    lines.push("", "Next steps:");
    for (const step of data.next_steps) {
      lines.push(`- ${step}`);
    }
  }

  // v3.177.0 (review-debate): what the engine counted about the critics' accounting (a shortfall is a line, never a verdict)
  // and the debate's outcomes (the judge only adds lines).
  for (const entry of Array.isArray(meta.vectors) ? meta.vectors : []) {
    const line = describeVectorShortfall(entry);
    if (line) lines.push("", line);
  }
  const debateLines = renderDebateBlock(meta.debate);
  if (debateLines.length > 0) lines.push("", ...debateLines);

  appendReasoningSection(lines, meta.reasoningSummary);
  // The adversarial pass defaults to v4-pro at max reasoning — the most expensive single call this product
  // makes, and the one that printed no price at all.
  appendReviewCostLine(lines, meta.costLine);

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderPlainReviewResult(result, meta) {
  const stdout = (result.stdout ?? "").trim();
  const lines = [
    `# Reckon ${meta.reviewLabel}`,
    "",
    `Target: ${meta.targetLabel}`,
    ""
  ];

  if (stdout) {
    lines.push(stdout);
  } else if (result.status === 0) {
    lines.push("DeepSeek review completed without any output.");
  } else {
    lines.push("DeepSeek review failed.");
  }

  appendReasoningSection(lines, meta.reasoningSummary);
  appendReviewCostLine(lines, meta.costLine);

  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * FEEDBACK (field): a review used to print no price at all, and the port's skill told the agent to present a
 * stats footer that did not exist. The line is stated when there is usage to price, and omitted entirely
 * when there is not — an invented zero would be worse than silence.
 */
function appendReviewCostLine(lines, costLine) {
  if (!costLine) return;
  lines.push("", "---", costLine);
}

/**
 * Footer appended to delegated-task output: distinguishes "hit the iteration
 * limit, result is here" from a real failure (FEEDBACK 2.1), and surfaces the
 * files changed plus iteration/token stats (FEEDBACK 4).
 */
// FEEDBACK §5.6: prefix-cache hit rate (% of input tokens served from cache). The assessment's
// cost goal is "keep this high"; null when there's no cache data to report.
export function cacheHitRate(usage) {
  if (!usage || !Number.isFinite(usage.prompt_cache_hit_tokens) || !(usage.prompt_tokens > 0)) {
    return null;
  }
  return Math.round((100 * usage.prompt_cache_hit_tokens) / usage.prompt_tokens);
}

// FEEDBACK (reckon-office §3.4 / §4.4 / §5.16 — "42/30", "51+30+1", "99/45", reported across four runs): a run
// that auto-continues gets a FRESH cap per wave, so the summed numerator over the LAST wave's cap reads as a
// violated limit ("ran out of its budget (99/45)"). The stats line was taught the per-wave split in v3.22 — and the
// two OTHER surfaces that print a cap were not, while the stored-result path dropped `iterationSegments` entirely
// so even the fixed line regressed to `99/45` in the report the operator reads later. One accounting, used by
// every surface: `total (w1/cap1 + w2/cap2 …)` plus the summed cap.
// v3.175.0 (field, project A run 2 — R6): that split, honest per segment, printed FOUR fractions for one
// run (`109/266 + 22/256 + 25/256 + 51/256`) and the reader had to add them up and guess which was the budget. A
// run has ONE budget (the first attempt's cap after planning and the plan-derived raise) and ONE spent count (every
// segment summed); the planning steps, the gate loops and the continuations are their own lines, each saying what
// it is. The segments say which kind they are (`mergeRetryAccounting` tags them); a record written before this
// release has untagged segments and keeps the v3.22 split — its numbers were true when written, and nothing
// here can tell its gate loops from its continuations.
export function iterationAccounting(meta = {}) {
  const segs = (Array.isArray(meta.iterationSegments) ? meta.iterationSegments : []).filter(Boolean);
  const iterations = Number(meta.iterations);
  const lastCap = providedNumber(meta.maxIterations);
  const spent = Number.isFinite(iterations) ? iterations : segs.reduce((a, s) => a + (Number(s.iterations) || 0), 0);
  const tagged = segs.length > 1 && segs.slice(1).every((s) => typeof s.kind === "string" && s.kind);
  if (segs.length > 1 && !tagged) {
    const split = segs.map((s) => `${s.iterations}${s.max ? `/${s.max}` : ""}`).join(" + ");
    const caps = segs.map((s) => Number(s.max)).filter((n) => Number.isFinite(n) && n > 0);
    return {
      legacy: true,
      waves: segs.length,
      split,
      // QA v3.25 (the tester's own retraction): the per-segment caps INCLUDE the planning-phase budget
      // (12 requested → 17 shown), announced at run start but rarely re-read — say it where it's read.
      detail: `${iterations} (${split}; caps include the planning budget)`,
      cap: caps.length === segs.length ? caps.reduce((a, b) => a + b, 0) : null,
      spent,
      budget: caps.length === segs.length ? caps.reduce((a, b) => a + b, 0) : null,
      planning: 0,
      gateLoops: [],
      continuations: [],
      retries: [],
      last: null
    };
  }
  const budget = segs.length > 0 ? providedNumber(segs[0].max) : lastCap;
  const planning = segs.length > 0
    ? segs.reduce((a, s) => a + (Number(s.planning) || 0), 0)
    : Math.max(0, Number(meta.planningSteps) || 0);
  const ofKind = (kind) => segs.slice(1).filter((s) => s.kind === kind).map((s) => ({ steps: Number(s.iterations) || 0, cap: providedNumber(s.max) }));
  const lastSeg = segs.length > 1 ? segs[segs.length - 1] : null;
  return {
    legacy: false,
    waves: segs.length || 1,
    split: segs.length > 1 ? segs.map((s) => `${Number(s.iterations) || 0}`).join(" + ") : null,
    detail: budget ? `${spent} of ${budget}` : `${spent}`,
    cap: budget,
    spent,
    budget,
    planning,
    gateLoops: ofKind("gate-loop"),
    continuations: ofKind("continuation"),
    retries: ofKind("attempt"),
    last: lastSeg ? { steps: Number(lastSeg.iterations) || 0, cap: providedNumber(lastSeg.max), kind: lastSeg.kind } : null
  };
}

// The extra footer lines of a tagged accounting: nothing when nothing applies (a single attempt with no planning).
export function iterationAccountingLines(acct) {
  if (!acct || acct.legacy) return [];
  const lines = [];
  if (acct.planning > 0) lines.push(`planning: ${acct.planning} steps`);
  const capNote = (segs) => {
    const caps = segs.map((s) => s.cap).filter((c) => c);
    if (caps.length === 0) return "";
    return caps.length === segs.length && caps.every((c) => c === caps[0]) ? ` (each capped at ${caps[0]})` : ` (capped at ${caps.join(", ")})`;
  };
  const row = (label, segs) => `${label}: ${segs.length} — ${segs.map((s) => s.steps).join(" + ")} steps${capNote(segs)}`;
  if (acct.gateLoops.length > 0) lines.push(row("gate loops", acct.gateLoops));
  if (acct.continuations.length > 0) lines.push(row("continuations", acct.continuations));
  // A fresh re-run of the same prompt after a 0-edit finish: neither a gate loop nor a continuation; counted, said.
  if (acct.retries.length > 0) lines.push(row("retries", acct.retries));
  return lines;
}

const SEGMENT_KIND_LABEL = { "gate-loop": "gate loop", continuation: "continuation", attempt: "retry" };

export function buildTaskFooter(meta = {}) {
  const lines = [];
  // v3.194.0: these partial static checks advise; they are deliberately NOT verdict inputs.
  for (const row of [...(meta.removalConflicts ?? []), ...(meta.engineAdvice ?? [])].slice(0, 100)) {
    if (typeof row?.text === "string") lines.push(row.text);
  }
  // FEEDBACK (reckon-office §5.9 / §6.6 #1): the run's ONE verdict, first, with the gate's own result beside it
  // and every not-done reason named. The campaign's recurring complaint was a status word with no reason next to a
  // green gate ("failed" over "287 passed", Z30/Z33/Z34/Z37) — and its mirror, `completed` over a RED gate
  // (Z14/Z21). Both are unreadable for the same cause: the verdict never said what it was a verdict ABOUT.
  {
    const line = verdictLine(meta.verdict, { gate: meta.gate, hiddenGate: meta.hiddenGate ?? null, resultAssessment: meta.resultAssessment ?? null });
    if (line) lines.push(line);
  }
  // task-result-contract: a green command closes only its own criterion; report the same bounded outcomes as chat.
  const criteria = Array.isArray(meta.resultAssessment?.criteria) ? meta.resultAssessment.criteria : [];
  for (const c of criteria.slice(0, 20)) {
    if (!c || typeof c.id !== "string" || !["checked", "assessed", "failed", "not-verified"].includes(c.outcome)) continue;
    const clean = (value, cap) => redactSecrets(String(value ?? "")).replace(/[\r\n]+/g, " ").slice(0, cap);
    const judgment = c.outcome === "assessed" ? " (judgment, not a code gate)" : "";
    lines.push(`Criterion ${clean(c.id, 20)} [${clean(c.method ?? c.verification, 20)}]: ${c.outcome}${judgment} - ${clean(c.reason, 300)}`);
  }
  // ENG-27: trace human source to reviewed criteria and actual execution, without duplicating the prose answer.
  for(const row of meta.resultAssessment?.requirements??[]) {
    const clean=value=>redactSecrets(String(value??"")).replace(/[\r\n]+/g," ").slice(0,300);
    lines.push(`Requirement ${clean(row.id)} → ${(row.criteria??[]).map(clean).join(", ")||"execution evidence"}: ${clean(row.outcome)} - ${clean(row.reason)}`);
    if(row.quote)lines.push(`  Human: ${clean(row.quote)}`);
  }
  // v3.156.0: the held-out check, directly under the verdict it fed — its result and the failing tail, for the
  // operator; the command is not printed anywhere.
  for (const l of renderHiddenGateLines(meta.hiddenGate ?? null)) lines.push(l);
  // FEEDBACK AF1/§5.1: a write run that planned targets but applied 0 edits is NOT a success —
  // say so plainly (and the process exits non-zero). Takes priority over the generic notes.
  // Benchmarks §7 #4: this renderer re-derived the accusation independently and kept it after v3.102.0's
  // verdict fix — the provider fact was in hand (stopReason, destructured at the top of this function) and
  // this line ignored it. A dead provider is stated as such here too.
  if (meta.write && meta.delivered === false && isProviderStop(meta.stopReason)) {
    lines.push(
      "Note: NOT DONE — the run stopped on a model-provider error before it could apply any edits. The zero-edit " +
        "state is a consequence of the outage, not the agent's doing. Wait for the provider to recover, then resume."
    );
  } else if (meta.write && meta.delivered === false && meta.stopReason !== "stuck_no_edits") {
    lines.push(
      "Note: NOT DONE — the agent planned concrete targets but applied 0 edits, so no changes were made. " +
        "This run is a failure, not a partial success. Re-run (point to the exact file/snippet), or apply the change manually."
    );
  } else if (meta.stopReason === "max_iterations") {
    // The cap named here is the TOTAL across auto-continuation waves — naming the last wave's cap beside a
    // summed count ("reached the 45-step limit" after 99 iterations) is the same stale-denominator bug.
    const budget = iterationAccounting(meta);
    // v3.175.0: with tagged segments the cap that was reached is the LAST segment's own (a gate loop's, a
    // continuation's), and the run's one budget stands beside the summed count — never a fraction per segment.
    const limit = budget.cap
      ? budget.waves > 1 && !budget.legacy && budget.last
        ? `${budget.last.cap ?? budget.cap}-step limit of its last ${SEGMENT_KIND_LABEL[budget.last.kind] ?? "segment"} (${budget.spent} of ${budget.cap} steps across ${budget.waves} segments: ${budget.split})`
        : `${budget.cap}-step${budget.waves > 1 ? ` limit across ${budget.waves} attempts (${budget.split})` : " limit"}`
      : "iteration limit";
    // FEEDBACK (benchmark 3.28.0 sweep — r1 vs r2): the "leftover tests are almost certainly RED"
    // warning lived only on the STALLED stop path, while a budget-capped run with the SAME condition
    // (unfinished + test files among the changes) said nothing — the reader of r2 had to guess to run
    // the suite (two of its tests were red). The warning belongs to the CONDITION, not the stop branch.
    const cappedTests = (Array.isArray(meta.touchedFiles) ? meta.touchedFiles : []).filter((f) => looksLikeTestFile(f));
    lines.push(
      `Note: reached the ${limit}; the summary above reflects the work completed so far. ` +
        "Continue with `--resume`, or raise `RECKON_MAX_ITERATIONS`." +
        (cappedTests.length > 0
          ? ` Test file(s) are among the changes (${cappedTests.slice(0, 4).join(", ")}) — they were written for an ` +
            "UNFINISHED implementation and are almost certainly RED; run them before trusting the tree."
          : "")
    );
  } else if (meta.stopReason === "stuck_no_edits") {
    // FEEDBACK (QA v3.22 CP4): "no changes were made" stood LAST — the most visible line — right next
    // to "edits: 2 in 2 files". The run had created two RED test files for an unwritten implementation;
    // the note must read from the registry, not assert a blanket zero.
    const leftBehind = (Number(meta.editsApplied) || 0) > 0 || (Array.isArray(meta.touchedFiles) && meta.touchedFiles.length > 0);
    if (leftBehind) {
      const n = Array.isArray(meta.touchedFiles) ? meta.touchedFiles.length : meta.editedFiles ?? 0;
      lines.push(
        `Note: stopped early — the agent stalled before finishing, but it DID leave ${n} changed/created ` +
          "file(s) behind (see the list below). If tests are among them, they were written for an UNFINISHED " +
          "implementation and are almost certainly RED — run them, then finish with `--resume`, or remove them " +
          "so the tree isn't left failing for the next run."
      );
    } else {
      lines.push(
        "Note: stopped early — the agent kept inspecting without applying any edit, so no changes were made. " +
          "Re-run with a more specific instruction (point to the exact file/snippet), or apply the change manually."
      );
    }
  } else if (meta.stopReason === "timeout") {
    // FEEDBACK PLUGIN-IMPROVEMENTS P1 (hang): the whole-run wall-clock ceiling fired. Say so plainly so a
    // timed-out run reads as incomplete (and the process exits non-zero), never as a silent stop.
    const timedOutTests = (Array.isArray(meta.touchedFiles) ? meta.touchedFiles : []).filter((f) => looksLikeTestFile(f));
    lines.push(
      "Note: NOT DONE — the run hit its overall time limit (RECKON_RUN_TIMEOUT_MS) and was stopped before " +
        "finishing. Any files listed below were changed before the stop; continue with `--resume`, or raise/" +
        "disable RECKON_RUN_TIMEOUT_MS if the task legitimately needs longer." +
        (timedOutTests.length > 0
          ? ` Test file(s) are among the changes (${timedOutTests.slice(0, 4).join(", ")}) — they were written for an ` +
            "UNFINISHED implementation and are almost certainly RED; run them before trusting the tree."
          : "")
    );
  } else if (isProviderStop(meta.stopReason)) {
    lines.push(
      "Note: stopped after a DeepSeek API error. Any files listed below were changed before the error; " +
        "re-run to continue."
    );
  }
  // FEEDBACK R3.5(a): flag fan-out so a costly by-meaning run isn't a surprise.
  if (Number.isFinite(meta.planSize) && meta.planSize >= 8) {
    lines.push(
      `Note: large task — ${meta.planSize} planned targets. By-meaning edits at this scale are ` +
        "expensive and may not finish in one run; splitting the task or giving explicit anchors is cheaper."
    );
  }
  if (meta.write && Array.isArray(meta.touchedFiles) && meta.touchedFiles.length > 0) {
    lines.push(`Files changed: ${meta.touchedFiles.join(", ")}`);
  }
  // FEEDBACK FF2 / P4: surface the selected development methodology so the choice is observable (it was
  // invisible in the Phase C #1 log, so the selector could not be validated). Only when one was selected.
  if (meta.methodology?.method) {
    const m = meta.methodology;
    lines.push(
      `ℹ️ Methodology: ${m.label} — ${m.description}.` +
        (m.tdd ? " Test-first: a source change with no covering test is reported NOT DONE." : "")
    );
  }
  // READINESS REVIEW: printed AFTER the verdict-bearing lines and labeled as judgment — the mechanical
  // verdict is authoritative, and this note exists to add substance beside it, never weight against it.
  for (const line of renderReadinessLines(meta.readiness)) lines.push(line);
  // v3.157.0: the brief judge, beside the readiness review and under the same contract — judgment, not proof.
  for (const line of renderBriefJudgeLines(meta.briefJudge ?? null)) lines.push(line);
  // MIGRATION MODE: the coverage line is the run's headline number — it is what the field reviewer computed
  // by hand across two trees. Missing contract literals ride along as an advisory count.
  if (meta.portMap) {
    const line = portCoverageLine(meta.portMap);
    if (line) {
      const lits = meta.portMap.literalsMissing?.length
        ? ` · ${meta.portMap.literalsMissing.length} contract literal(s) unmatched`
        : "";
      const file = meta.portMap.mapFile ? ` · map: ${meta.portMap.mapFile}` : "";
      lines.push(`ℹ️ ${line}${lits}${file}`);
      // v3.151.0: what the engine ACCEPTED, enumerated from its own record — the field's operator agent read a
      // one-line summary, saw none of the eleven accepted skips, and ordered a second run.
      for (const l of portDeclarationLines(meta.portMap)) lines.push(l);
    }
  }
  // THE COMPLETENESS VECTOR (v3.155.0): what the brief asked, what the model planned and said would prove it,
  // and the port's layers — each as closed/judged, with what the closure rests on when it is not evidence.
  // Printed beside the verdict and labeled as a record: the holds decided, this reports what they saw.
  // v3.170.0: and which mode judged it — a DONE under the default is never mistaken for one under strict.
  if (meta.obligations?.vector) {
    const mode = meta.completeness?.mode === "strict" ? ` · completeness: strict${meta.completeness.source ? ` (${meta.completeness.source})` : ""}` : "";
    lines.push(`ℹ️ Completeness — ${meta.obligations.vector}${mode}${meta.obligations.file ? ` · ledger: ${meta.obligations.file}` : ""}`);
  }
  // BACKLOG P3: surface the detected architecture the agent was told to follow (observable on cross-repo runs).
  // FEEDBACK MD (V10): only CLAIM the change followed it when the run's files actually engaged that architecture;
  // on a warm-start / standalone build the detected architecture is a repo prior the build never touched, so say so
  // instead of over-claiming adherence.
  if (meta.architecture?.label) {
    const engaged = meta.architecture.engaged;
    lines.push(
      engaged === true
        ? `ℹ️ Architecture: ${meta.architecture.label} — matched the existing structure.`
        : engaged === false
          ? `ℹ️ Architecture: ${meta.architecture.label} detected in the repo — this change did not follow it (new/standalone code).`
          : `ℹ️ Architecture (detected in the repo): ${meta.architecture.label}.`
    );
  }
  // FM2 / P0-CRIT-3: the agent tried to edit an oracle test (reward-hack vector) and was blocked. Surface it —
  // a benchmark resets tests to gold, so an unblocked test edit would be a false pass.
  if (Number.isFinite(meta.blockedTestEdits) && meta.blockedTestEdits > 0) {
    lines.push(
      `⚠️ Blocked ${meta.blockedTestEdits} edit(s) to oracle test file(s): pre-existing tests are read-only here ` +
        "(a reward-hack guard), so the fix had to go in the SOURCE. If the run still passed, the source fix stands " +
        "on its own; if it did NOT, do NOT weaken the test to force a pass."
    );
    // FEEDBACK SC (V18 dual-backend parity break): a SHARED change that is correct in one backend can legitimately
    // break a PRE-EXISTING test in the other (which still encodes the old behavior); protection then blocks the
    // update and the run ends NOT DONE with no autonomous way out. Point the OPERATOR (who re-dispatches and owns
    // the knob) at the sanctioned escape when the run did not finish clean.
    if (meta.stopReason && meta.stopReason !== "finished") {
      lines.push(
        "   ↳ If a blocked test encodes an INTENTIONAL behavior change from this run (e.g. a shared change that " +
          "legitimately breaks a pre-existing test in the OTHER backend — a parity break), re-run with " +
          "RECKON_ALLOW_ORACLE_UPDATE=1 to let the agent UPDATE that test (each update is declared and surfaced " +
          "for review). Otherwise the task is genuinely unsolved."
      );
    }
  }
  const stats = [];
  const extraIterationLines = [];
  if (Number.isFinite(meta.iterations)) {
    // FEEDBACK (QA v3.22 — "iterations: 37/30" after a clean 36/36 stop + a 1-step continuation): the
    // summed numerator over the LAST segment's denominator reads as a broken cap. With segments the
    // line shows `37 (36/36 + 1/30)` — which attempt hit its limit is visible, nothing contradicts.
    // v3.175.0 (SF-026 run 2, R6): one pair — `iterations: <spent> of <budget>` — and the planning steps, the
    // gate loops and the continuations as their own lines under the stats (see iterationAccounting).
    const acct = iterationAccounting(meta);
    stats.push(`iterations: ${acct.detail}`);
    extraIterationLines.push(...iterationAccountingLines(acct));
  }
  // FEEDBACK Q1 #2 / Q4 / Q8: surface the cost signal — edit operations, across how many files,
  // and (when it differs) how many sites were replaced, so a multi-site replace_all is clear.
  if (meta.write && Number.isFinite(meta.editsApplied)) {
    const inFiles =
      Number.isFinite(meta.editedFiles) && meta.editedFiles > 0
        ? ` in ${meta.editedFiles} file${meta.editedFiles === 1 ? "" : "s"}`
        : "";
    const sitesSuffix =
      Number.isFinite(meta.sitesReplaced) && meta.sitesReplaced !== meta.editsApplied
        ? ` (${meta.sitesReplaced} sites)`
        : "";
    stats.push(`edits: ${meta.editsApplied}${inFiles}${sitesSuffix}`);
  }
  // FEEDBACK AE3 #3 / AI4: surface how many iterations it took to reach the FIRST edit — the
  // warm-start localization KPI. firstEditIteration is the first edit that APPLIED; when the first
  // edit ATTEMPT was earlier (anchored AH2 tasks attempt on turn 1, but a mismatch can delay the
  // landed edit) show it too, so the metric is unambiguous. If edits were attempted but none
  // applied, report that explicitly rather than hiding the KPI.
  if (meta.write && Number.isFinite(meta.firstEditIteration) && meta.firstEditIteration > 0) {
    const attempt = meta.firstEditAttemptIteration;
    const attemptSuffix =
      Number.isFinite(attempt) && attempt > 0 && attempt < meta.firstEditIteration
        ? ` (first attempt iter ${attempt})`
        : "";
    stats.push(`first edit @ iter ${meta.firstEditIteration}${attemptSuffix}`);
  } else if (
    meta.write &&
    Number.isFinite(meta.firstEditAttemptIteration) &&
    meta.firstEditAttemptIteration > 0
  ) {
    stats.push(`first edit attempted @ iter ${meta.firstEditAttemptIteration} (none applied)`);
  }
  if (meta.write && Number.isFinite(meta.readsCompacted) && meta.readsCompacted > 0) {
    stats.push(`reads compacted: ${meta.readsCompacted}`);
  }
  // FEEDBACK (Cursor-port P1 — the tester measured "0 searches" by hand and asked for the WARN): the
  // repo has a CodeGraph index/MCP, the run did REAL localization work (reads + text searches), and
  // the navigation tools were never called once — say so, with the resume hint the tester suggested.
  // FEEDBACK (field, Cursor): this used to read "the repo has an index/MCP but code_search/code_recall were
  // called 0 times" off `available` alone — which is true from a `.codegraph` directory on disk. On the run
  // that prompted this, `code_recall` was never offered (no MCP) and `code_search` could not have executed (no
  // CLI, no MCP), and the note still told the operator the run had ignored them, pointing at a prompt fix for
  // a WIRING problem. The engine builds the tool list; it knows which of these three it is, and says which.
  const cgPaging = (meta.paging?.reads ?? 0) + (meta.paging?.searches ?? 0);
  if (meta.codegraph?.available && (Number(meta.codegraph.calls) || 0) === 0 && cgPaging >= 6) {
    const pagedIt = `the run paged ${meta.paging?.reads ?? 0} read(s) + ${meta.paging?.searches ?? 0} text search(es)`;
    const offered = meta.codegraph.offered ?? null;
    // `usable === false` is a measured fact; an older payload that carries neither field says nothing new, so
    // it keeps the original wording rather than gaining an accusation this run cannot support.
    if (meta.codegraph.usable === false) {
      lines.push(
        `⚠️ CodeGraph indexed but NOT usable this run: the workspace has a \`.codegraph\` index, yet no ` +
          `\`codegraph\` CLI was on PATH and no codegraph MCP server was connected — so ${pagedIt} instead. ` +
          "This is a wiring gap, not a model choice: connect the MCP server (or put the CLI on PATH) and the " +
          "same task navigates in a fraction of the reads. No prompt change will help until then."
      );
    } else if (offered && offered.search === false && offered.recall === false) {
      lines.push(
        `⚠️ CodeGraph index present but neither code_search nor code_recall was offered to the model this ` +
          `run, so ${pagedIt} instead. Check the codegraph wiring — the tools were never in its list.`
      );
    } else {
      const had = offered
        ? [offered.search ? "code_search" : null, offered.recall ? "code_recall" : null].filter(Boolean).join(" / ")
        : "code_search/code_recall";
      // Name code_recall only when we positively KNOW it was offered. With no `offered` field we know nothing,
      // and absent knowledge must not change the advice — the same rule as `usable !== false` above.
      const advise = offered?.recall ? "code_recall" : "code_search";
      lines.push(
        `⚠️ CodeGraph unused: ${had} ${offered && !offered.recall ? "was" : "were"} offered and called 0 times ` +
          `while ${pagedIt}. On a navigation-heavy task this is the expensive path — re-run/resume with an ` +
          `explicit "use ${advise} first" to cut read/paging cost.`
      );
    }
  }
  // FEEDBACK FD5 / P1: surface the paging volume (whole-file reads + searches) so the read/grep cost is
  // observable and the guard's effect can be validated. `outlined` is how many reads the guard down-converted.
  if (meta.paging && ((meta.paging.reads ?? 0) > 0 || (meta.paging.searches ?? 0) > 0)) {
    const p = meta.paging;
    // FEEDBACK D2: show the TOTAL reads with the cap-counted subset in parens, so "0 reads" can't hide a run
    // that actually read 48 files (range/small reads aren't counted to the cap but are still a cost).
    const counted = Number.isFinite(p.counted) ? ` (${p.counted} counted to cap)` : "";
    stats.push(
      `paging: ${p.reads ?? 0} read${(p.reads ?? 0) === 1 ? "" : "s"}${counted} · ${p.searches ?? 0} search${(p.searches ?? 0) === 1 ? "" : "es"}` +
        ((p.outlined ?? 0) > 0 ? ` (${p.outlined} outlined by the guard)` : "")
    );
  }
  if (Number.isFinite(meta.historyCompactions) && meta.historyCompactions > 0) {
    stats.push(`history compactions: ${meta.historyCompactions}`);
  }
  // FEATURE (sqz-inspired attribution): make the token-lean layer's effect visible — ≈tokens (4 chars/token)
  // kept out of context by outline reads, instant read dedup, output distillation, and compaction. Silent
  // when trivial (< 200 tokens) so short runs don't grow a noise line.
  if (meta.compression && (meta.compression.savedTokensEst ?? 0) >= 200) {
    const c = meta.compression;
    const parts = [];
    if ((c.outline ?? 0) > 0) parts.push(`outline ${c.outline}`);
    // QA BLOCK 8: show the dedup HIT COUNT so whether the mechanism ever fires is observable even when
    // the token bucket rounds small — the tester had to infer "0 hits" from an absent label.
    if ((c.dedup ?? 0) > 0 || (c.dedupHits ?? 0) > 0) {
      parts.push(`dedup ${c.dedup ?? 0}${(c.dedupHits ?? 0) > 0 ? ` (${c.dedupHits} hit${c.dedupHits === 1 ? "" : "s"})` : ""}`);
    }
    if ((c.distill ?? 0) > 0) parts.push(`distill ${c.distill}`);
    if ((c.compaction ?? 0) > 0) parts.push(`compaction ${c.compaction}`);
    stats.push(`compression: saved ≈${c.savedTokensEst} tokens${parts.length > 0 ? ` (${parts.join(" · ")})` : ""}`);
  }
  // ADOPTED FROM opencode (post-edit formatters), RECKON_FORMAT=1: say what the formatter pass touched — a
  // formatter-clean diff is the point, and silence would hide both the work and any tool failures.
  if (Number(meta.formattedFiles) > 0) {
    stats.push(`formatted: ${meta.formattedFiles} file(s) post-edit (RECKON_FORMAT)`);
  }
  if (Number(meta.liveDiagReported) > 0) {
    stats.push(`live diagnostics: ${meta.liveDiagReported} just-edited file report(s) fed back mid-run`);
  }
  if (Array.isArray(meta.formatterErrors) && meta.formatterErrors.length > 0) {
    stats.push(`formatter errors: ${meta.formatterErrors.join("; ")}`);
  }
  // FEEDBACK (benchmarks §5.1/§5.2): the reproduction record is part of the run's truth — a repro that was
  // never red is SAID out loud, not absorbed into a green sweep, and the kept file is named so the operator
  // can re-run the evidence rather than trust a recollection of it.
  if (meta.reproRan) {
    const kept = Array.isArray(meta.reproKept) && meta.reproKept.length > 0 ? meta.reproKept.join(", ") : null;
    if ((meta.reproRedRuns ?? 0) === 0) {
      stats.push("repro: ran but NEVER observed RED — a repro that passes from the start proves nothing");
    } else if (meta.reproRedThenGreen) {
      stats.push(`repro: RED then GREEN${kept ? ` (kept: ${kept})` : " — but the file did not survive the run"}`);
    } else {
      stats.push(`repro: observed RED, never GREEN — the fix was not verified by the repro${kept ? ` (kept: ${kept})` : ""}`);
    }
  }
  // FEATURE (obsidian-mind-inspired injection meter): the flip side of `compression:` — what the
  // per-project prefix injection COST (memory/skills grow with the project; the meter surfaces bloat
  // before it silently eats the budget). Zero on resumes (prefix reused verbatim), so shown only when > 0.
  if (meta.contextInjection && (meta.contextInjection.injectedTokensEst ?? 0) > 0) {
    const ci = meta.contextInjection;
    const parts = [
      ["memory", ci.memory],
      ["skills", ci.skills],
      ["directives", ci.directives]
    ]
      .filter(([, v]) => (v ?? 0) > 0)
      .map(([k, v]) => `${k} ${v}`);
    stats.push(`context injected: ≈${ci.injectedTokensEst} tokens${parts.length > 0 ? ` (${parts.join(" · ")})` : ""}`);
  }
  if (meta.usage && meta.usage.total_tokens) {
    let tokenStat = `tokens: ${meta.usage.prompt_tokens ?? "?"} in / ${meta.usage.completion_tokens ?? "?"} out`;
    // FEEDBACK Y1/§5.6: surface prefix-cache hits AND the hit rate (the "keep cached high" metric).
    const rate = cacheHitRate(meta.usage);
    if (Number.isFinite(meta.usage.prompt_cache_hit_tokens) && meta.usage.prompt_cache_hit_tokens > 0) {
      tokenStat += rate != null ? ` (${meta.usage.prompt_cache_hit_tokens} cached, ${rate}%)` : ` (${meta.usage.prompt_cache_hit_tokens} cached)`;
    }
    // IDEA #3 (chutes token_tracker): surface reasoning ("thinking") tokens separately when present.
    if (Number.isFinite(meta.usage.reasoning_tokens) && meta.usage.reasoning_tokens > 0) {
      tokenStat += ` · ${meta.usage.reasoning_tokens} reasoning`;
    }
    stats.push(tokenStat);
  }
  if (stats.length > 0) {
    lines.push(stats.join(" · "));
  }
  // v3.175.0 (R6): the planning steps, the gate loops and the continuations, each on its own line under the stats.
  lines.push(...extraIterationLines);
  // FEEDBACK EI4: surface a LOW aggregate prefix-cache hit on a large run in the NORMAL footer (not just the
  // opt-in per-turn trace). A low rate means the immutable prefix was busted (e.g. re-injected on restarts),
  // and DeepSeek bills a miss ~10× a hit — so the run paid a lot extra on the missed prefix. After EI2 (a
  // byte-stable prefix across resumes) this should be rare, so it doubles as a regression signal.
  if (meta.usage && meta.usage.prompt_tokens >= 200_000) {
    const rate = cacheHitRate(meta.usage);
    if (rate != null && rate < 50) {
      lines.push(
        `⚠️ Low prefix-cache hit: only ${rate}% of ${meta.usage.prompt_tokens} input tokens were cached — the ` +
          "immutable prefix was likely busted (a miss bills ~10× a hit), so this run cost well above its token " +
          "count. Keep the system/task prefix stable across resumes (don't re-inject memory or directives)."
      );
    }
  }
  // IDEA #2 (chutes token_tracker, extended): an estimated $ cost for this run and the cumulative
  // per-workspace ledger. Prices are an estimate (overridable via env), hence "≈".
  if (typeof meta.costLine === "string" && meta.costLine) {
    lines.push(meta.costLine);
  }
  // FEEDBACK AM3 #2: durable cost hint for autonomous (no-anchor) runs that ran expensive.
  if (meta.budgetWarned) {
    lines.push(
      "Note: this autonomous run used a lot of input tokens. For routine changes, giving explicit " +
        "anchors (file + verbatim old_string) or narrowing the scope is several times cheaper."
    );
  }
  // FEEDBACK BD1: a programmatic key-binding collision check — the AW2 "verified the key is free"
  // claim can be confabulated, so flag it from the actual code rather than the model's self-report.
  if (Array.isArray(meta.keybindCollisions) && meta.keybindCollisions.length > 0) {
    const where = meta.keybindCollisions.map((c) => `'${c.key}' (${c.file})`).join(", ");
    lines.push(
      `⚠️ Possible key-binding collision: this run added a binding for ${where} that was already ` +
        "handled before the run. A new binding to an already-handled key is usually shadowed by the " +
        "earlier handler (so the new one is dead code) — do not trust an \"I verified it's free\" claim; " +
        "confirm the key is actually unused before relying on it."
    );
  }
  // FEEDBACK BE2: a programmatic reset-omission check — the AZ2 "reset in every init path" claim can be
  // confabulated, so flag it from the actual code rather than the model's self-report.
  if (Array.isArray(meta.resetOmissions) && meta.resetOmissions.length > 0) {
    // FEEDBACK BL2: rows are either asymmetric (reset in one init, not the other) or never-reset
    // timers (reset in no init path at all).
    const where = meta.resetOmissions
      .map((r) =>
        r.resetIn
          ? `'${r.var}' (reset in ${r.resetIn} but not ${r.missingFrom}${r.file ? `, ${r.file}` : ""})`
          : `'${r.var}' (reset in no init path${r.file ? `, ${r.file}` : ""})`
      )
      .join(", ");
    lines.push(
      `⚠️ Possible reset omission: this run resets ${where}. Per-level state usually must be reset in ` +
        "EVERY init function (full-restart AND level-start) or it leaks across levels — do not trust an " +
        "\"I reset it\" claim; confirm the reset is in every init path."
    );
  }
  // FEEDBACK BM2: the duplicate-feature check verdict, lifted from the model's prose (where it didn't
  // surface reliably) into a structural slot. Only expected on a no-anchor feature build; flag a
  // missing verdict so the operator can see the check wasn't reported.
  if (meta.existingCheck && meta.existingCheck.expected) {
    if (meta.existingCheck.verdict) {
      lines.push(`Existing-code check: ${meta.existingCheck.verdict}.`);
    } else {
      lines.push(
        "⚠️ Existing-equivalent check: not reported. The run did not state whether the project already " +
          "had similar functionality — verify it did not duplicate an existing feature."
      );
    }
  }
  // FEEDBACK BI3/BL2: a programmatic dead-code check — a variable the run declared but only writes and
  // never reads, or a function it declared but never calls. node --check and the self-report miss it.
  if (Array.isArray(meta.unusedVars) && meta.unusedVars.length > 0) {
    const where = meta.unusedVars
      .map((u) => `${u.kind ?? "variable"} '${u.name ?? u.var}'${u.file ? ` (${u.file})` : ""}`)
      .join(", ");
    lines.push(
      `⚠️ Possible dead code: this run declares ${where} that is never used (a write-only variable or ` +
        "an uncalled function). It is likely a vestige of an abandoned approach — verify it is needed, or remove it."
    );
  }
  // FEEDBACK BQ2: a new spawner that avoids fewer occupied cells than the other spawners — it could
  // place on top of a key/hazard/other pickup. node --check and the other scanners miss it.
  if (Array.isArray(meta.spawnerGaps) && meta.spawnerGaps.length > 0) {
    const where = meta.spawnerGaps
      .map((g) => `${g.spawner}${g.file ? ` (${g.file})` : ""} — missing ${g.missing.join(", ")}`)
      .join("; ");
    lines.push(
      `⚠️ Possible spawn-placement gap: ${where}. This new spawner excludes fewer occupied cells than the ` +
        "other spawners, so it could place on top of those — mirror the full occupancy-exclusion set the canonical spawner uses."
    );
  }
  // FEEDBACK CO2: a top-level const that froze a mutable global's load-time value (e.g. board dims set
  // later on level load) — the feature it sizes can be dead. Invisible to node --check and the other scans.
  if (Array.isArray(meta.frozenConsts) && meta.frozenConsts.length > 0) {
    const where = meta.frozenConsts.map((f) => `'${f.name}' (from ${f.global}${f.file ? `, ${f.file}` : ""})`).join(", ");
    lines.push(
      `⚠️ Possible frozen constant: ${where}. This top-level const captured the value of a mutable global ` +
        "that is reassigned later, so it keeps the load-time value — the feature it sizes may be dead. " +
        "Compute it where it is used, from live values."
    );
  }
  // FEEDBACK CO1: new state reset in an init path but absent from snapshot/undo — silently lost on undo.
  if (Array.isArray(meta.undoGaps) && meta.undoGaps.length > 0) {
    const where = meta.undoGaps.map((u) => `'${u.var}'${u.file ? ` (${u.file})` : ""}`).join(", ");
    lines.push(
      `⚠️ Possible undo-coverage gap: ${where} is reset in an init path but is in neither the snapshot nor ` +
        "the undo function — it is lost on undo. Add it to snapshot/undo (deep-copying arrays/objects)."
    );
  }
  // FEEDBACK DA2: a top-level game-state var accumulated inside a per-frame render/draw function inflates
  // over time (e.g. `score += bonus` in render) — invisible to a single-pass unit/load gate.
  if (Array.isArray(meta.renderMutations) && meta.renderMutations.length > 0) {
    const where = meta.renderMutations.map((r) => `'${r.var}' in ${r.fn}()${r.file ? ` (${r.file})` : ""}`).join(", ");
    lines.push(
      `⚠️ Possible state mutation in render: ${where} is accumulated inside a function that runs every frame, ` +
        "so it inflates over time (a single-pass unit/load gate won't catch it). Move the mutation to a one-shot " +
        "state transition; render should only read state."
    );
  }
  // FEEDBACK DE4: a variable set to a positive constant and then unconditionally reduced to <= 0 in the same
  // straight-line scope before use — the effect is provably cancelled (a dead feature that passes every gate).
  if (Array.isArray(meta.selfCancels) && meta.selfCancels.length > 0) {
    const where = meta.selfCancels.map((s) => `'${s.var}'${s.file ? ` (${s.file})` : ""}`).join(", ");
    lines.push(
      `⚠️ Possible self-cancelling effect: ${where} is set to a positive value then unconditionally reduced ` +
        "back to <= 0 before it is used, so the effect is dead (it passes node --check and gates but does nothing). " +
        "Guard the reduction or apply it before the set so the value can persist."
    );
  }
  // FEEDBACK DY1 (+ DZ2/EA1 all-paths, DZ3/DW1 new-symbol): the task asked for tests but no test file is
  // among the changes — the gate can stay green on the existing tests while the new behavior (often behind a
  // default-off flag or a back-compat path) goes uncovered, including a runtime crash no test exercises.
  if (meta.missingTests) {
    const n = meta.missingTests.changed;
    const what = n > 0
      ? `the run changed ${n} file(s) but added or modified no test file`
      : "the agent applied no edits, so no test was written either";
    // FEEDBACK EM1: when source actually changed but no test was added, this is now reported as NOT DONE
    // (non-zero exit), like the EF4 hollow green — a degraded run that barely started a feature can no longer
    // pass on the existing suite. (changed === 0 stays an advisory; that's the stall, handled elsewhere.)
    const verdict = n > 0
      ? " On a `--write` run this is reported as NOT DONE (non-zero exit) — set RECKON_ALLOW_MISSING_TESTS=1 if the change genuinely needs no new test."
      : "";
    // FEEDBACK FF2 / P2: under TDD the requirement is structural (it fires even if the task never said
    // "tests"), so lead with that framing rather than "this task mentions tests".
    if (meta.missingTests.tdd) {
      lines.push(
        `⚠️ TDD: source changed with no covering test — ${what}. Under the TDD methodology every behavior ` +
          "change needs a test (write the failing test first, then the source). A passing gate may only reflect " +
          "the EXISTING tests; a newly added symbol/path can stay uncovered (and a forgotten import would crash " +
          `on first use). Add a test that exercises the new path in each backend.${verdict}`
      );
    } else
    lines.push(
      `⚠️ Tests requested but none changed: this task mentions tests, and ${what}. A passing gate may only ` +
        "reflect the EXISTING tests — a feature behind a default-off flag or a back-compat path can stay green " +
        "while the new code path is never run. " +
        // FEEDBACK FC2: the concrete danger is a new symbol/prototype that is wired wrong (e.g. NOT imported) and
        // throws ReferenceError the first time it runs — the gate never executed it, so green means nothing here.
        "In particular, a newly added symbol/prototype may be unimported or otherwise broken and crash on first " +
        "use; the gate did NOT run it. Add a test that exercises the new behavior in EACH backend (turn the flag " +
        `ON / call the new symbol), or confirm the current suite already covers it.${verdict}`
    );
  }
  // FEEDBACK EG4: this run DELETED a passing test — the suite stays green with fewer tests, so the gate
  // can't see the lost coverage (and it can silently break cross-backend parity).
  if (Array.isArray(meta.removedTests) && meta.removedTests.length > 0) {
    const where = meta.removedTests.map((r) => `'${r.name}'${r.file ? ` (${r.file})` : ""}`).join(", ");
    lines.push(
      `⚠️ Removed test(s): this run deleted ${where}. A deleted passing test leaves the suite GREEN with fewer ` +
        "tests — the gate cannot see the lost coverage, and removing it from one backend breaks cross-backend " +
        "parity. Restore the test unless its removal was explicitly part of the task."
    );
  }
  // FEEDBACK EQ6.2: this run wrote the SAME test twice in a file — passes the gate and the dead-code scanner
  // but is wasted duplication that masks the real test count (the Solar ×2 case slipped every guard).
  if (Array.isArray(meta.duplicateTests) && meta.duplicateTests.length > 0) {
    const where = meta.duplicateTests.map((r) => `'${r.name}'×${r.count}${r.file ? ` (${r.file})` : ""}`).join(", ");
    lines.push(
      `⚠️ Duplicate test(s): this run wrote ${where} more than once in the same file. A duplicated test block ` +
        "passes the gate and the dead-code scanner but is dead weight that masks the real test count and usually " +
        "signals a copy-paste slip — keep ONE copy of each test."
    );
  }
  // FEEDBACK EW3: a CROSS-FILE duplicate — a JS test copied into a new file but left in the original, so it
  // now lives in two files. The per-file dup scanner can't see it and node --test runs both green. A split
  // should MOVE the test, not copy it.
  if (Array.isArray(meta.crossFileDupes) && meta.crossFileDupes.length > 0) {
    const where = meta.crossFileDupes.map((d) => `'${d.name}' in ${d.files.join(" + ")}`).join(", ");
    lines.push(
      `⚠️ Cross-file duplicate test(s): ${where}. The same test now lives in two files — it was COPIED into a ` +
        "new file but left in the original, so both run green and the gate can't see it. A split should MOVE the " +
        "test (delete it from the source file), not copy it — remove the leftover copy."
    );
  }
  // FEEDBACK ET: architectural-quality advisory — this run grew an already-large file (god-file). Editing a
  // monolith corrupts unrelated regions (the campaign's collateral dupes); prefer a cohesive split for NEW
  // concerns. Applies to any code file, not just tests. Advisory only, with the operator's caveat.
  if (Array.isArray(meta.godFiles) && meta.godFiles.length > 0) {
    const where = meta.godFiles.map((g) => `${g.file} (now ${g.lines} lines, +${g.added})`).join(", ");
    lines.push(
      `⚠️ Large-file growth: this run grew ${where}. A monolithic file is an architectural anti-pattern — large ` +
        "files are harder to edit safely and the agent tends to corrupt unrelated regions in them (collateral " +
        "duplicate/misplaced code). Unless the task requires this single file, put NEW functionality in its own " +
        "cohesive module/test file rather than growing the monolith (and split locally only when it's safe)."
    );
  }
  // FEEDBACK FC2: a cross-module symbol is USED in a changed file but never imported there — a runtime
  // ReferenceError that a green gate misses when no test exercises the path (the #19 Mutagen / MAX_POTENCY
  // bugs shipped passing node 296/296). The "exported by another file" gate keeps this high-precision.
  if (Array.isArray(meta.unresolvedImports) && meta.unresolvedImports.length > 0) {
    const where = meta.unresolvedImports
      .slice(0, 8)
      .map((u) => `'${u.name}' in ${u.file} (exported by ${u.exportedBy.join(", ")})`)
      .join("; ");
    lines.push(
      `⚠️ Possibly unimported symbol(s): ${where}. Each is USED in the changed file but neither imported nor ` +
        "declared there, while another project file EXPORTS it — at runtime this throws ReferenceError, and a " +
        "green test gate will NOT catch it if no test exercises that path (a feature can ship that crashes on " +
        "first use). Add the missing import, and make sure a test actually runs the new code path in EACH " +
        "backend. (Heuristic — ignore a false positive, e.g. a name that is a true global or injected at runtime.)"
    );
  }
  // FEEDBACK (QA v3.6.5 B4): a test written this run that the suite's discovery glob will never collect.
  if (Array.isArray(meta.orphanedTests) && meta.orphanedTests.length > 0) {
    const where = meta.orphanedTests
      .slice(0, 4)
      .map((o) => `${o.file} (siblings use the ${o.siblingStyle} style, e.g. ${o.siblingExample}) → rename to ${o.expected}`)
      .join("; ");
    lines.push(
      `⚠️ ORPHANED test file(s) — written this run but NEVER collected by the suite: ${where}. The name does not ` +
        "match the test-discovery convention the directory's other tests use (Node: name.test.mjs; Python: " +
        "test_name.py), so the gate runs WITHOUT it and its coverage is silently inert. Rename the file to match " +
        "its siblings' pattern — do not mirror the OTHER backend's filename prefix."
    );
  }
  // FEEDBACK ET (metrics): this run worsened a stored project metric (largest file grew, a test count dropped).
  // Advisory — the operator's "don't worsen these" baseline lives in .reckon/metrics.json.
  if (Array.isArray(meta.metricsRegressions) && meta.metricsRegressions.length > 0) {
    lines.push(
      `⚠️ Project metrics regressed: ${meta.metricsRegressions.join("; ")}. These are the project's don't-worsen ` +
        "baselines (`.reckon/metrics.json`) — review whether the regression is justified, and prefer to hold or " +
        "improve them."
    );
  }
  // FEEDBACK EE3.2: a per-language test-parity gap — one backend got a test while the other backend's
  // source changed with no test, so its mirror can ship uncovered while the gate stays green.
  if (meta.testParity && meta.testParity.tested && meta.testParity.untested) {
    lines.push(
      `⚠️ Test parity gap: this run added ${meta.testParity.tested} test(s) but changed ${meta.testParity.untested} ` +
        `source with no ${meta.testParity.untested} test. On a multi-backend project the ${meta.testParity.untested} ` +
        "mirror can ship uncovered while the gate stays green on the other side — mirror the tests in BOTH backends. " +
        // FEEDBACK ER2(a): this is now reported as NOT DONE (non-zero exit), like a missing test — a one-sided
        // test (only one backend) no longer passes as complete.
        "On a `--write` run this is reported as NOT DONE (non-zero exit) — set RECKON_ALLOW_MISSING_TESTS=1 to allow it."
    );
  }
  // IDEA #4: the opt-in headless runtime smoke caught a top-level ReferenceError — a symbol referenced
  // at load time is undefined (passes node --check, throws at runtime).
  if (Array.isArray(meta.smokeFindings) && meta.smokeFindings.length > 0) {
    const where = meta.smokeFindings.map((s) => `${s.file} (${s.error})`).join("; ");
    lines.push(
      `⚠️ Runtime smoke failed: loading ${where} threw a ReferenceError. node --check passed but a symbol ` +
        "referenced at load time is undefined — likely a hallucinated or typo'd name; confirm it exists."
    );
  }
  // FEEDBACK CH5/CK2: a call to a symbol not declared in the file (a hallucinated function) passes
  // node --check but throws a ReferenceError at runtime — none of the structural scanners catch it.
  if (Array.isArray(meta.undeclaredCalls) && meta.undeclaredCalls.length > 0) {
    const where = meta.undeclaredCalls.map((u) => `'${u.name}'${u.file ? ` (${u.file})` : ""}`).join(", ");
    lines.push(
      `⚠️ Possible undeclared call: this run calls ${where} — no such function/variable is declared in the ` +
        "file and it is not a known global. It may be a hallucinated symbol that passes node --check but throws " +
        "at runtime; confirm it exists (or is imported) before relying on it."
    );
  }
  // ADOPTED FROM humanlayer (`validate_plan`): the plan's own acceptance criteria, scored against what actually
  // PASSED rather than against the checkmarks the model wrote. A criterion nothing can check is reported as
  // exactly that — the operator learns which claims rest on evidence and which rest on the summary's word.
  const acceptanceLine = acceptanceSummary(meta.acceptance);
  if (acceptanceLine) {
    lines.push(acceptanceLine);
    for (const row of meta.acceptance.unevidenced.slice(0, 3)) {
      lines.push(`  ⚠ "${row.description}" — acceptance "${row.acceptance}" was never seen to pass.`);
    }
  }
  // FEEDBACK (operator): the checklist the run worked from never reached the report — the artifact that
  // outlives the run had `planSize` (a number, and only above 8) and no items. The end state goes here, with
  // the unfinished steps NAMED, because those are the ones a reader has to do something about. Labelled as the
  // model's own claim wherever it prints, for the reason this product exists: a model's account of its own
  // progress is not evidence, and the gate line above it is.
  // FEEDBACK (reviewer, ECM port): `LoadX509KeyPair(path, path)` — one file as both cert and key, mTLS broken
  // under a green build. It needs no oracle and no source comparison, so it is a report, never a hold.
  const repeatedArgLine = repeatedArgNote(meta.repeatedArgs);
  if (repeatedArgLine) lines.push(repeatedArgLine);
  const planSteps = Array.isArray(meta.plan) ? meta.plan.filter((s) => s && typeof s.description === "string") : [];
  if (planSteps.length > 0) {
    const planDone = planSteps.filter((s) => s.status === "completed").length;
    const box = (s) => (s.status === "completed" ? "[x]" : s.status === "in_progress" ? "[~]" : "[ ]");
    const where = (s) => (s.file ? ` (${s.file})` : "");
    lines.push(`Plan — ${planDone}/${planSteps.length} completed, by the model's own checklist:`);
    if (planSteps.length <= 8) {
      for (const s of planSteps) lines.push(`  ${box(s)} ${s.description}${where(s)}`);
    } else {
      // A long plan prints only what is unfinished: the completed rows are the ones a reader skips.
      const open = planSteps.filter((s) => s.status !== "completed");
      for (const s of open.slice(0, 8)) lines.push(`  ${box(s)} ${s.description}${where(s)}`);
      if (open.length > 8) lines.push(`  …and ${open.length - 8} more not marked complete.`);
      if (open.length === 0) lines.push("  (every step marked complete)");
    }
  }
  // v3.174.0 (field, project A run 1 — R1): what the diff holds that no check named. A migration that
  // drops data is a line whatever the verdict (the reason above names it when the brief never asked); the edits
  // outside the places the brief names are a line and nothing more — the start list is not a scope boundary.
  for (const f of Array.isArray(meta.destructiveMigrations) ? meta.destructiveMigrations : []) {
    if (f && f.file && Array.isArray(f.statements)) lines.push(describeDestructiveMigration(f, { namedByBrief: Boolean(f.namedByBrief) }));
  }
  const outOfBriefLine = describeOutOfBriefEdits(meta.outOfBriefEdits);
  if (outOfBriefLine) lines.push(outOfBriefLine);
  // v3.176.0 (project A phase 3 §4.1/§4.2): a contested path and shared code edited for a red — lines and questions, never a verdict.
  const conflictLine = describePathConflicts(meta.pathConflicts);
  if (conflictLine) lines.push(conflictLine);
  const sharedLine = describeSharedCodeEdits(meta.sharedCodeEdits);
  if (sharedLine) lines.push(sharedLine);
  for (const l of renderPartialReport(meta.partialReport)) lines.push(l); // v3.176.0 (§4.4): where a limit stop left the work
  const worktreeLine = describeTaskWorktree(meta.worktree); // v3.176.0 (`--worktree`): where the run's tree is, and whose job it is to merge it
  if (worktreeLine) lines.push(worktreeLine);
  // ADOPTED FROM OmniScientist: which measured values in the summary trace back to a command this run ran.
  // Reported even when everything is grounded — "3/3 traced" is the sentence that makes the other case legible.
  const numbersLine = numberSummary(meta.numbers);
  if (numbersLine) {
    lines.push(numbersLine);
    for (const c of meta.numbers.ungrounded.slice(0, 3)) {
      lines.push(`  ⚠ \`${c.raw}\` appears in no command this run ran.`);
    }
  }
  // ADOPTED FROM repowise (`repowise risk`, the half its own measurement defends): the touched files this
  // repository keeps having to FIX. Stated as history, never as a risk score — their churn model ranked 0 of 47
  // dangerous-vs-boring pairs correctly, so a number here would be authority without evidence.
  if (Array.isArray(meta.fixMagnets) && meta.fixMagnets.length > 0) {
    const line = renderFixMagnets(meta.fixMagnets, meta.fixHistory);
    if (line) lines.push(line);
  }
  // ADOPTED FROM deepseek-harness (spill): the run had to elide output it could not fit — say WHERE the whole
  // thing is, in the report the operator reads later. Otherwise the locator only ever existed inside the model's
  // context and dies with the run, which is precisely the loss the spill was built to prevent.
  if (Array.isArray(meta.spills) && meta.spills.length > 0) {
    const total = meta.spills.reduce((sum, s) => sum + (Number(s?.bytes) || 0), 0);
    const shown = meta.spills.slice(0, 3).map((s) => `\`${s.locator}\``).join(", ");
    const more = meta.spills.length > 3 ? ` (+${meta.spills.length - 3} more)` : "";
    lines.push(
      `Saved ${meta.spills.length} oversized output(s) — ${Math.max(1, Math.round(total / 1024))} KB — for retrieval: ` +
        `${shown}${more}. The summaries above are previews; these files hold what was elided (they are swept after 7 days).`
    );
  }
  // FEEDBACK (reckon-office §5.25 / Z41): a call whose argument count cannot match the callee's DECLARED
  // signature. In Python that is a guaranteed TypeError at the first real use — and when a `try/except` wraps
  // the call, the crash is swallowed and the feature is silently dead while its unit tests stay green. Stated in
  // the footer (not only as a progress line) so it survives into the stored result the operator reads later.
  if (Array.isArray(meta.signatureGaps) && meta.signatureGaps.length > 0) {
    for (const v of meta.signatureGaps.slice(0, 4)) {
      const takes = v.max === Infinity || v.max === null
        ? `at least ${v.min}`
        : v.min === v.max ? `exactly ${v.min}` : `${v.min}–${v.max}`;
      lines.push(
        `⛔ Wiring gap: \`${v.name}(\` is called with ${v.args} argument(s) at ${v.file}:${v.line}, but the ` +
          `${v.kind === "class" ? "class" : "function"} declared in ${v.definedIn} takes ${takes} — a TypeError the ` +
          `first time production reaches it.${v.silent ? " The call sits inside a `try/except`, so the error is SWALLOWED and the code silently falls back — nothing turns red and unit tests that construct it themselves stay GREEN." : ""} ` +
          "Fix the call site and cover it with a test that drives the SAME entry point production uses."
      );
    }
  }
  // loops! exit gate: report the objective verification result. A pass is a strong positive signal (the
  // work is objectively done); a fail after the loop budget tells the operator to continue. A `--until-all`
  // CHAIN reports each named step (✅/⚠️); a single `--until` keeps the one-command form.
  if (meta.gate && (Array.isArray(meta.gate.chain) || meta.gate.command)) {
    const g = meta.gate;
    // Back-compat: an old single-command gate (stored payload) had no `chain`; synthesize a one-step one.
    const chain = Array.isArray(g.chain) && g.chain.length > 0
      ? g.chain
      : [{ name: g.command, command: g.command, passed: g.passed, exitCode: g.exitCode }];
    const multi = chain.length > 1;
    const loopsNote = g.loops > 0 ? ` after ${g.loops} fix loop(s)` : "";
    // v3.175.0 (field, project A — R4): the baseline's verdict on a step (`gate.baseline`, when the run
    // measured one) and where each step's limit came from (`gate.stepTimeouts`): a step red at the baseline is
    // named on its cell, and a step that timed out on the unmeasured floor is told how to get measured.
    const redAtBaseline = (s) => Array.isArray(g.baseline) && g.baseline.some((b) => b && b.name === s?.name && b.passed === false);
    const noBaselineNote = (s) =>
      s && g.stepTimeouts && g.stepTimeouts[s.name] && g.stepTimeouts[s.name].fromLedger === false
        ? " There was no baseline for this step — run once with --gate-baseline, or set RECKON_GATE_STEP_TIMEOUT_MS."
        : "";
    // FEEDBACK PLUGIN-IMPROVEMENTS P1 (false-green: final-state vs last-green-run): when the gate ran more
    // than once across fix loops, show the exit of EACH run so it's explicit the green reflects the FINAL
    // disk state (`exit 1 → 1 → 0`), not some earlier passing run.
    // WHY (OpenResearch / field): when countTrail has a failing-test gradient, show it beside the exit
    // trail so a 12→19→23 degradation is visible; stoppedOn=regression names the stop that cut the loop.
    const matchedFails = Array.isArray(g.countTrail)
      ? g.countTrail.filter((c) => c && c.matched).map((c) => c.failed)
      : [];
    const failingNote = matchedFails.length >= 2 ? ` · failing ${matchedFails.join(" → ")}` : "";
    // The count is the streak that fired (RECKON_GATE_REGRESSION_STOP is configurable), never a literal "two".
    const streakWord = Number.isFinite(g.regressionStreak) && g.regressionStreak > 0 ? `${g.regressionStreak === 2 ? "two" : g.regressionStreak}` : "consecutive";
    const stoppedNote = g.stoppedOn === "regression"
      ? ` — stopped after ${streakWord === "consecutive" ? "consecutive regressions" : `${streakWord} consecutive regressions`}: the loops were making it worse, not fixing it`
      : g.stoppedOn === "repeat"
        ? ` — stopped: the gate failed the same way ${g.repeat?.runs ?? "?"}× in a row despite code changes`
        : "";
    const trailNote = Array.isArray(g.runTrail) && g.runTrail.length > 1
      ? `ℹ️ Gate ran ${g.runTrail.length}× across fix loops: exit ${g.runTrail.join(" → ")}${failingNote} (the result below is the FINAL run, against the final disk state).${stoppedNote}`
      : null;
    // FEEDBACK P1 #1 (DZ1): show the per-step exit code in the NORMAL footer, not only under
    // RECKON_DEBUG_GATE — the py false-green was seen repeatedly WITHOUT debug on, so the operator needs
    // the exit code in the default output. `✅ test (exit 0)`. FEEDBACK ED2: also show the test count when
    // we could parse it (`· ran 93`) — a `ran 0` is the tell for a hollow green.
    const ranNote = (s) => (Number.isFinite(s.testsRan) ? ` · ran ${s.testsRan}` : "");
    // v3.174.0: a step that passed on the operator's allowance shows the allowed tests where its exit code would
    // be — the cell an operator reads must never read as an unqualified green.
    const allowedNote = (s) =>
      Array.isArray(s.allowedReds) && s.allowedReds.length > 0
        ? `${s.allowedTests?.length || s.allowedReds.length} red allowed by the operator: ${s.allowedReds.join(", ")}`
        : null;
    const stepCell = (s) => allowedNote(s) ?? `exit ${s.exitCode ?? "?"}${ranNote(s)}`;
    const stepTrail = (mark) => chain.map((s) => `${mark(s)} ${s.name} (${stepCell(s)})`).join(" · ");
    if (Number(g.autoReverted) > 0) {
      // FEEDBACK (Cline-port checkpoints / audit MEDIUM): the gate passes here only because the change was
      // ROLLED BACK to the baseline — surface that loudly so an auto-revert never reads as a clean success.
      lines.push(
        `⚠️ Auto-reverted ${g.autoReverted} file(s): the change broke the exit gate that passed before the run, so it ` +
          "was rolled back to the baseline — NO change was shipped (the gate is green only because the edits were undone). " +
          "Re-run with `--resume` to try a different fix."
      );
      if (trailNote) lines.push(trailNote);
    } else if (g.passed) {
      lines.push(
        multi
          ? `✅ Exit gate chain passed${loopsNote}: ${stepTrail(() => "✅")}.`
          : `✅ Exit gate \`${chain[0].command}\` passed${loopsNote} (${allowedNote(chain[0]) ?? `exit ${chain[0].exitCode ?? 0}${ranNote(chain[0])}`}).`
      );
      if (trailNote) lines.push(trailNote);
      // QA v3.100 §5: seven green synthesized block gates must not read like proven correctness — B1's chain
      // showed ✅×7 on a service an independent suite scored at 50%. The block gates are tests the run itself
      // authored: green pins the SEQUENCE discipline; external correctness rests on the product gate and on
      // oracles the run did not write (the mutation probe's result renders separately when it fired).
      const selfAuthored = chain.filter((s) => /^(?:port|spec)-block-/.test(String(s.name ?? "")));
      if (selfAuthored.length > 0) {
        lines.push(
          `ℹ️ ${selfAuthored.length} of these gate step(s) are block gates AUTHORED BY THIS RUN — their green sequences ` +
            "the work; it is not independent proof of correctness. Judge external fidelity by the product gate and " +
            "your own oracle (a held-out suite, a conformance corpus)."
        );
      }
      // FEEDBACK ED2/EB2: HOLLOW GREEN — a step exited 0 but ran ZERO tests. The command "passed" only
      // because its runner discovered no tests (wrong cwd / discover path / stale layout), so the green does
      // not reflect the on-disk suite. This is the last persistent false-green channel; flag it loudly.
      const hollow = chain.filter((s) => s.passed && s.testsRan === 0);
      if (hollow.length > 0) {
        const where = hollow.map((s) => `\`${s.name}\``).join(", ");
        lines.push(
          `⚠️ Hollow green: gate step ${where} exited 0 but ran 0 tests — it discovered NO tests (likely a wrong ` +
            "working directory or discovery path), so this pass does NOT reflect the on-disk suite. Verify the gate " +
            "command runs the real tests (correct cwd / discover pattern) and re-check."
        );
      }
      // FEEDBACK P1 #1 (DV2/DW3/DY2): HONEST GATE — the gate reports passed, but a step actually returned a
      // non-zero exit. That is an exit-code CAPTURE bug (the green is false), and it is caught automatically
      // here rather than left to the operator's eyes. Surface it loudly.
      // v3.174.0: a step the operator allowed through passed WITH its non-zero exit — said on its cell, not a ghost.
      const ghost = chain.find((s) => s.passed && (s.exitCode ?? 0) !== 0 && !allowedNote(s));
      if (ghost) {
        lines.push(
          `⚠️ Gate inconsistency: step \`${ghost.name}\` is reported as passed but returned exit ${ghost.exitCode}. ` +
            "A passing gate with a non-zero step exit is a false green (an exit-code capture bug) — do NOT trust this " +
            "result; re-run the command manually and verify it really exits 0."
        );
      }
      // FEEDBACK CY2 (+ P1 #2 / DZ3,EA1): a gate only proves what its command checks. If the run did not finish,
      // the gate likely does not cover all the requested work — but distinguish HOW it ended: a true budget
      // exhaustion (hit the iteration cap) reads differently from an early stall (stopped without converging).
      // The old wording said "ran out of budget" for BOTH, which mislabelled a 19/30 stall as a budget hit.
      if (meta.stopReason === "max_iterations") {
        const budget = iterationAccounting(meta);
        const at = !Number.isFinite(meta.iterations)
          ? ""
          : budget.waves > 1
            ? ` (${meta.iterations}${budget.cap ? ` of ${budget.cap}` : ""} iteration(s) across ${budget.waves} ${budget.legacy ? "attempts" : "segments"}: ${budget.split})`
            : budget.cap
              ? ` (${meta.iterations}/${budget.cap} iterations)`
              : "";
        lines.push(
          `⚠️ …but the agent ran out of its budget${at} before finishing, so the gate likely does NOT cover all the ` +
            "requested work — a command can pass while checking only part of the feature. Review the result and widen " +
            "the gate to the whole artifact (a build, or a headless page-load smoke — not just unit logic); continue " +
            "with `--resume` if work remains."
        );
      } else if (meta.stopReason === "stuck_no_edits") {
        lines.push(
          "⚠️ …but the agent stopped early without converging (it stopped applying edits, not a budget exhaustion), " +
            "so the gate likely does NOT cover all the requested work. Re-run with a more specific instruction, or " +
            "continue with `--resume` if work remains."
        );
      } else if (meta.stopReason === "timeout") {
        lines.push(
          "⚠️ …but the run hit its overall time limit before finishing, so the gate likely does NOT cover all the " +
            "requested work — continue with `--resume`, or raise/disable RECKON_RUN_TIMEOUT_MS."
        );
      }
    } else if (multi) {
      const failed = chain.find((s) => !s.passed);
      // v3.175.0 (R4): a step that was red at the baseline is named on its cell — the run did not make it red.
      const trail = chain.map((s) => `${s.passed ? "✅" : "⚠️"} ${s.name}${allowedNote(s) ? ` (${allowedNote(s)})` : ""}${!s.passed && redAtBaseline(s) ? " (red before this run)" : ""}`).join(" · ");
      // FEEDBACK EE2.1: a gate step that TIMED OUT (runaway test) is a distinct, diagnosable failure — its
      // process tree was killed; say so instead of letting it read as a normal non-zero exit.
      // v3.175.0 (R4): a step that timed out under the floor because nothing had measured it says how to get measured.
      const timedNote = (g.failedTimedOut || failed?.timedOut)
        ? ` Step \`${failed?.name}\` TIMED OUT (a runaway test / wedged command) and its process tree was killed — fix or bound the test, or raise \`RECKON_GATE_STEP_TIMEOUT_MS\`.${noBaselineNote(failed)}`
        : "";
      // FEEDBACK EF4: a step that exited 0 but ran 0 tests is failed as a HOLLOW green — the suite never ran.
      const hollowNote = (g.failedHollow || failed?.hollow)
        ? ` Step \`${failed?.name}\` exited 0 but ran 0 TESTS — the suite did NOT run (likely the shell did not strip the quotes in a discover pattern, a wrong cwd, or a bad discover/-k pattern). The green was hollow; make the command actually find and run the tests.`
        : "";
      // v3.168.0: a step that cannot RUN on this host is the gate command's red — said as such, the code unjudged.
      if (g.failedInfrastructure) {
        lines.push(
          `⚠️ Exit gate chain cannot run on this host — step \`${failed?.name}\` (exit ${failed?.exitCode}): ${g.failedInfrastructure}. ${trail}. ` +
            "The gate command needs fixing, not the code (name the files instead of a glob, use a shell that expands it, put the program on PATH); no fix loop was run, and the code was not judged."
        );
        return lines;
      }
      lines.push(
        `⚠️ Exit gate chain failing at \`${failed?.name}\` (exit ${failed?.exitCode}) after ${g.loops} loop(s): ${trail}.${timedNote}${hollowNote} ` +
          "The task is NOT objectively complete — continue with `--resume`, raise `RECKON_MAX_GATE_LOOPS`, or fix the cause manually."
      );
      if (trailNote) lines.push(trailNote);
    } else {
      const timedNote = (g.failedTimedOut || chain[0]?.timedOut)
        ? ` This command TIMED OUT (a runaway test / wedged command) and its process tree was killed — fix or bound the test, or raise \`RECKON_GATE_STEP_TIMEOUT_MS\`.${noBaselineNote(chain[0])}`
        : "";
      // v3.175.0 (R4): red at the baseline too — the run did not make it red.
      const baselineNote = chain[0] && redAtBaseline(chain[0]) ? " It was red before this run (the baseline saw it fail)." : "";
      const hollowNote = (g.failedHollow || chain[0]?.hollow)
        ? " This command exited 0 but ran 0 TESTS — the suite did NOT run (likely the shell did not strip the quotes in a discover pattern, a wrong cwd, or a bad discover/-k pattern). The green was hollow; make the command actually find and run the tests."
        : "";
      if (g.failedInfrastructure) {
        lines.push(
          `⚠️ Exit gate \`${chain[0].command}\` cannot run on this host (exit ${g.exitCode ?? chain[0].exitCode}): ${g.failedInfrastructure}. ` +
            "The gate command needs fixing, not the code (name the files instead of a glob, use a shell that expands it, put the program on PATH); no fix loop was run, and the code was not judged."
        );
        return lines;
      }
      lines.push(
        `⚠️ Exit gate \`${chain[0].command}\` still failing (exit ${g.exitCode ?? chain[0].exitCode}) after ${g.loops} ` +
          `loop(s).${timedNote}${hollowNote}${baselineNote} The task is NOT objectively complete — continue with \`--resume\`, raise \`RECKON_MAX_GATE_LOOPS\`, or fix the cause manually.`
      );
      if (trailNote) lines.push(trailNote);
    // WHY (OpenResearch repair cap): when Best-of-N named an identicalFailure, surface it on the footer
    // too — onProgress already said it, but the persisted footer should carry the same fact.
    if (meta.sampling?.identicalFailure) {
      const idf = meta.sampling.identicalFailure;
      lines.push(`ℹ️ Best-of-${meta.sampling.samples ?? "?"} identical failure at \`${idf.step}\` across ${idf.count} samples — one setup problem, not ${meta.sampling.samples ?? "?"} attempts.`);
    }

    }
  }
  return lines;
}

// FEEDBACK AY1: a write run's PROSE summary can confabulate — the agent built a whole feature but
// reported it as "already pre-existing", contradicting its own edits (the most dangerous class: code
// correct, report false). The plugin's recorded edits are the source of truth.
//
// FEEDBACK (QA BLOCK 10 §3.2 — redesigned from WORDS to CLAIMS): the word-trigger fired twice on
// ACCURATE reports ("atmosSim default unchanged", "already present in both backends", "already sorts")
// — truthful statements about what was NOT touched, standing next to a precise description of what was.
// And it MISSED "No edits were applied in this session" at 2 recorded edits (the >=3 threshold + a
// phrase list that lacked "applied"). The category rule: a report saying "I did not touch X" is not a
// report saying "I did nothing" — flag CONTRADICTIONS, not vocabulary.
//   1. STRONG zero-claims ("no edits were applied/made", "I did not apply any edits/changes") and
//      prior-run authorship claims ("was already applied in a prior run") contradict ANY recorded or
//      disk edit — fires from 1 edit, any phrasing of run/session/turn.
//   2. The weak "pre-existing/already present" vocabulary counts ONLY when the summary contains NO
//      affirmative edit language at all (the original AY1 shape: everything described as found-on-disk).
const ZERO_CLAIM_RE =
  /\b(?:no|zero)\s+(?:edits?|changes?|modifications?|files?)\s+(?:were\s+|was\s+|have\s+been\s+|has\s+been\s+)?(?:applied|made|needed|required|necessary|written|changed)|\bi\s+(?:did\s+not|didn['’]t|have\s+not|haven['’]t)\s+(?:apply|make|write|perform)\s+(?:any\s+)?(?:edits?|changes?|modifications?)|\bnothing\s+(?:was|has\s+been)\s+(?:changed|modified|edited|applied|done)|\bremains?\s+(?:entirely|completely)\s+(?:incomplete|untouched)/i;
const PRIOR_RUN_CLAIM_RE =
  /\b(?:was|were)\s+already\s+(?:applied|made|changed|implemented|done|fixed)\s+(?:in|by|during|from)\s+a\s+(?:prior|previous|earlier)\s+(?:run|session|attempt)|\balready\s+(?:applied|changed|implemented|fixed)\s+in\s+a\s+(?:prior|previous|earlier)\s+(?:run|session|attempt)/i;
const PREEXISTING_RE =
  /pre-?existing|already (?:fully )?(?:implement|exist|present|in place|there|done|built|set up)|(?:was|were|is|are) already (?:implement|present|there|in place|done|built)|no (?:changes|edits|modifications) (?:were )?(?:needed|required|necessary|made)/i;
// Affirmative edit language — the summary acknowledges doing work, so truthful "already present"
// remarks about the UNTOUCHED parts are not a contradiction.
const AFFIRMATIVE_EDIT_RE =
  /\b(?:i|we|this run|the run)\s+(?:added|created|implemented|changed|modified|updated|edited|removed|deleted|ported|rewrote|refactored|fixed|applied|wrote)\b|\bfiles?\s+(?:modified|changed|edited)\b|\bwhat\s+(?:i|was)\s+changed\b|\b(?:was|were)\s+(?:changed|updated|edited|rewritten|removed|added|ported|replaced)\b/i;
// FEEDBACK (benchmark T05 — "pessimistic is the classification, not the work"): a run hit its 66-step
// ceiling, the continuation applied ZERO further edits, and the stand read the stock message —
// "continue with `--resume` or split the task" — as "something remains", while independent measurement
// confirmed the run's own summary (all steps done, both suites green, pinning verified) on every point.
// The two zero-edit continuations are DIFFERENT verdicts: one FINISHED (called finish() — it reviewed
// the state and concluded; the ceiling, not missing work, ended the previous attempt), the other ran
// out again without concluding (genuine non-convergence). Only the second should tell the user to
// resume/split; the first should point at the objective surfaces (gate, footer) instead of implying
// leftover work that measurement says is not there.
export function noProgressContinuationNote(retry = {}) {
  if (retry.finished === true) {
    return (
      "The continuation reviewed the state and FINISHED with no further edits — the earlier attempt " +
      "likely completed the work (the iteration ceiling, not missing work, ended it). Judge by the gate " +
      "result and the footer below; nothing is queued to continue."
    );
  }
  return "The continuation made no further edits — stopping the auto-resume chain; continue with `--resume` or split the task.";
}

// v3.151.0 (field, ECM port run 1): the final summary — the operator's whole view of the run — read "The engine
// reads only the CURRENT summary — I must declare all 20 remaining symbols in one finish. I have every confirmed
// Go target." A note the model wrote to itself about the hold mechanism, in the field the report goes in; the
// operator's agent read "20 remaining" and ordered a second run for work that was done.
//
// v3.152.0 — THE EXPENSIVE DIRECTION, NAMED FIRST, because the first spelling optimised the other one and the
// harness measured what that cost:
//
//   a MISS       hands the operator an unusable Final output and costs a whole run — $1.63, measured, once
//   a FALSE HOLD costs one announced iteration and a rewrite
//
// So recall is what this predicate is spelled for. The first version was documented "high precision by
// construction" and measured 3 of 10 on paraphrases while holding 6 of 12 honest reports — optimised for the
// cheap direction and not achieving it either. Three of those false holds were the SELF-HOSTING case, which is
// this project's daily one: a run whose work IS the engine names the machinery because the machinery is the
// subject, and carries no path or identifier because it is a sentence of English about a refactor.
//
// The shape, not a phrasing list (the v3.148.3 move, applied here): a note-to-self is one where the MACHINERY IS
// THE ACTOR on what the model writes ("the gate only counts what is in the final summary"), or the model states
// an obligation the machinery imposes ("I must declare all twenty..."), AND the text REPORTS NOTHING — no work
// the model did, no outcome it observed. That last conjunct is what rescues the self-hosting case honestly:
// "Refactored the engine … and re-ran the suite" names the machinery as the OBJECT of work it reports.
// Measured across both corpora: 10/10 notes held, 0/12 honest reports held.
const MACHINERY = String.raw`(?:engine|gate|harness|checker|hold|coverage check|reckon|summary|finish call|finish)`;
// `finish()` is not spelled out: a trailing `\b` after `)` can only match before a word character, so the old
// alternative could fire on "finish()x" and never on "I called finish() twice" — the noun above covers it.
// v3.153.2 (harness): the verb list carried no continuous aspect, and covered it BY ACCIDENT where it did — a
// gerund matched only when the stem happened to be a prefix of it. Measured, the split was exactly that rule:
//
//   reading counting seeing needing discarding   held    ← `reads?` matches inside "reading"
//   requiring ignoring parsing taking refusing   PASSED  ← final -e dropped, so the stem is not a prefix
//
// Five and five. *"The hold keeps refusing, so I am declaring everything at once"* is a note to self in the
// aspect English uses for a habit, and it passed. This is the v3.148.3 lesson one level down: the predicate is
// a shape, and the verb spellings inside the shape were a closed inflection list. Stems carry their inflections
// now, so a form nobody enumerated is covered by construction rather than by luck of spelling.
const READS_STEM = String.raw`(?:read|count|want|requir|need|discard|accept|ignor|pars|tak|see|refus|hold|look)`;
const READS_INFLECTION = String.raw`(?:e|es|s|ed|ing|en)?`;
const READS_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_-])${MACHINERY}(?![\p{L}\p{N}_-])(?:\s+\w+){0,2}\s+(?:only\s+)?(?:${READS_STEM}${READS_INFLECTION}|held)(?![\p{L}\p{N}_-])`,
  "iu"
);
const OBLIGATION_RE = /(?<![\p{L}\p{N}_-])I\s+(?:must|have to|need to|will|am going to|should)(?![\p{L}\p{N}_-])/iu;
const MACHINERY_VOCAB_RE = new RegExp(String.raw`(?<![\p{L}\p{N}_-])${MACHINERY}(?![\p{L}\p{N}_-])|declarations?`, "iu");
const REPORTS_RE = /(?<![\p{L}\p{N}_-])(?:refactored|fixed|ported|added|wrote|rewrote|created|updated|implemented|re-?ran|ran|removed|renamed|extended|documented|migrated|replaced|split|merged|built|verified|tested|pinned|finished|completed|complete|passes|passing|passed|green|succeeded|works|fails|failed)(?![\p{L}\p{N}_-])/iu;
const WORK_TOKEN_RE = /(?:[\w-]+\.(?:go|java|js|mjs|cjs|ts|tsx|py|rs|kt|cs|rb|php|md|json|ya?ml|toml)\b|[\\/]|`|\bPORT-(?:MAP|SKIP)s?\b|\b[a-z]+[A-Z]\w+\b|\b[A-Z]\w+\.[A-Za-z]\w*\b)/;
export function summaryIsNoteToSelf(summary) {
  const text = String(summary ?? "").trim();
  if (!text || text.length > 400) return false;
  if (WORK_TOKEN_RE.test(text)) return false;
  if (!MACHINERY_VOCAB_RE.test(text)) return false;
  if (!READS_RE.test(text) && !OBLIGATION_RE.test(text)) return false;
  return !REPORTS_RE.test(text);
}

export function summaryUnderstatesEdits(body, meta = {}) {
  // FEEDBACK CG2: a run that applied edits and then REVERTED them (net-zero) is honest when it says
  // "unchanged" — the working tree equals HEAD. Compare the NET diff, not the edit-operation count: if
  // the disk reconciliation reports an empty changed-file set, there's no contradiction, so suppress.
  // (diskChangedFiles undefined = couldn't reconcile, e.g. no git — keep the edit-count heuristic.)
  if (Array.isArray(meta.diskChangedFiles) && meta.diskChangedFiles.length === 0) {
    return false;
  }
  if (!meta.write || !Number.isFinite(meta.editsApplied) || typeof body !== "string") return false;
  // Markdown-emphasis category: the summary is model-authored markdown, so "No **edits** were applied"
  // must contradict like the plain spelling — every claim RE runs on the normalised copy (both
  // directions: a bolded zero-claim must still fire, a bolded "I **added** X" must still count as
  // affirmative and keep the weak pre-existing tier quiet on a truthful report).
  const prose = stripMarkdownEmphasis(body);
  if (meta.editsApplied >= 1 && (ZERO_CLAIM_RE.test(prose) || PRIOR_RUN_CLAIM_RE.test(prose))) return true;
  return meta.editsApplied >= 3 && PREEXISTING_RE.test(prose) && !AFFIRMATIVE_EDIT_RE.test(prose);
}

// FEEDBACK (QA BLOCK 10 — "the report is silent about three files of five"): the registry recorded five
// changed files, the report's own file list named two — an UNDER-report the zero-claim note cannot see
// (the prose does acknowledge work). Contradiction by FILE COMPOSITION: when the summary names at least
// one changed file (so it does enumerate) but never mentions two or more of the others, list the omitted
// ones. Returns the omitted basenames or null. Purely informational — the footer already carries truth.
export function summaryOmitsChangedFiles(body, meta = {}) {
  if (!meta.write || typeof body !== "string" || !body) return null;
  const files = Array.isArray(meta.touchedFiles) ? meta.touchedFiles.filter(Boolean) : [];
  if (files.length < 3) return null;
  const baseOf = (f) => String(f).split(/[/\\]/).pop();
  const mentioned = files.filter((f) => body.includes(baseOf(f)));
  const omitted = files.filter((f) => !body.includes(baseOf(f)));
  if (mentioned.length >= 1 && omitted.length >= 2) return omitted.map(baseOf);
  return null;
}

// The display backstop for leaked tool-call markup. One implementation, in dsml-strip.mjs — the agent loop
// strips the recovered ones at the source and this catches whatever it missed, but both now strip the SAME
// thing by construction rather than by two hand-maintained copies of one pattern. Re-exported under this name
// because that is what the call sites and render-footer.test.mjs read as.
import { stripToolCallMarkup as stripDsmlLeak } from "./dsml-strip.mjs";
import { portCoverageLine, portDeclarationLines } from "./migration-map.mjs";
import { renderHiddenGateLines } from "./hidden-gate.mjs";
import { renderBriefJudgeLines } from "./brief-judge.mjs";
import { renderReadinessLines } from "./readiness-review.mjs";
export { stripDsmlLeak };

// FEEDBACK BA3: deeper than the AY1 confabulation case. When a tool call fails to parse, the edit
// ACCOUNTING itself breaks — the run reports 0 edits even though the feature is on disk. Both the
// AY1 prose-vs-edits flag and auto-retry rely on that accounting, so they are silently bypassed.
// The companion reconciles against the real working tree and passes diskChangedFiles; when the run
// recorded ~no edits yet files actually changed, that is the broken-accounting case — flag it.
// FEEDBACK (harness v3.41.0 Finding A, still reproducing on v3.48.0 after six runs): the check above had no
// notion of WHO wrote. A run that correctly applied zero edits, while the operator's editor / a second job / a
// formatter invoked by the gate rewrote a file it had read, was told its own honest report was `WRONG` because
// of "a tool-call parse failure" — a confident, specific, and false misdiagnosis, printed under the word
// "Authoritative". The freshness layer had already identified the external writer ONE LINE EARLIER in the same
// log. Subtracting that set is the entire fix: what remains unexplained is the genuine broken-accounting case.
export function unexplainedDiskChanges(meta = {}) {
  const disk = Array.isArray(meta.diskChangedFiles) ? meta.diskChangedFiles : [];
  const external = new Set((Array.isArray(meta.externalWrites) ? meta.externalWrites : []).map((f) => String(f)));
  return disk.filter((f) => !external.has(String(f)));
}

export function accountingContradictsDisk(meta = {}) {
  return (
    Boolean(meta.write) &&
    (Number(meta.editsApplied) || 0) === 0 &&
    Array.isArray(meta.diskChangedFiles) &&
    meta.diskChangedFiles.length > 0 &&
    unexplainedDiskChanges(meta).length > 0
  );
}

/** The opposite case, and the one that used to be misreported: every disk change has a known second writer. */
export function diskChangedByAnotherWriter(meta = {}) {
  return (
    Boolean(meta.write) &&
    (Number(meta.editsApplied) || 0) === 0 &&
    Array.isArray(meta.diskChangedFiles) &&
    meta.diskChangedFiles.length > 0 &&
    unexplainedDiskChanges(meta).length === 0
  );
}

// FEEDBACK (QA BLOCK 10 §9.2 — "a green gate on a zero result is indistinguishable from a green gate
// on a fix"): a run recorded edits, ended (once even with NO final message at all), and the working
// tree was byte-identical to HEAD — every edit reverted or lost. The suites passed before and pass
// after, so the gate's checkmark certifies the UNCHANGED code, not a fix. That is not "passed", it is
// a NO-OP, and it must say so where the checkmark is read. (The inverse of accountingContradictsDisk.)
//
// FEEDBACK (Cursor-port field campaign, P0 — FALSE NO-OP): `diskChangedFiles` counts files that BECAME
// dirty during the run, deliberately ignoring files already dirty before (ambiguous). But a run that
// edits an ALREADY-DIRTY file (the tester's qa-sandbox: the planted bug sat uncommitted pre-run) then
// shows an empty delta — and the banner declared "byte-identical to pre-run" over a file the run
// genuinely FIXED on disk, breaking the exact trust contract the banner exists for. When any touched
// file was dirty pre-run, the evidence is UNDECIDABLE — no banner (fail-open, precision first).
export function runIsNoOp(meta = {}) {
  // The companion computes this ONCE and puts it on the meta, so the banner here and the verdict line in
  // verdict.mjs read one boolean instead of two independent derivations. A footer that printed the banner and
  // `Verdict: ✅ DONE` in the same block is what this short-circuit exists to make impossible. Callers that
  // never set it (tests, older payloads) still get the full derivation below.
  if (typeof meta.noOp === "boolean") return meta.noOp;
  return (
    Boolean(meta.write) &&
    (Number(meta.editsApplied) || 0) > 0 &&
    Array.isArray(meta.diskChangedFiles) &&
    meta.diskChangedFiles.length === 0 &&
    (Number(meta.touchedPreDirty) || 0) === 0 &&
    // FEEDBACK (field, Java->Go migration): `diskChangedFiles` is an empty array in TWO different worlds —
    // the snapshot ran and found nothing changed, and the snapshot could not be taken at all (the companion
    // computes it only `if (treeBefore)`, so a workspace without a usable git repo yields [] and a
    // touchedPreDirty of 0). The banner then told an operator that a 99-iteration run had reverted all 16 of
    // its edits, on no evidence whatsoever, beside a green build+test gate. An absent measurement is not a
    // measurement of zero — the same undecidability rule the pre-dirty arm above already encodes.
    meta.treeSnapshotAvailable !== false
  );
}

// Deliberately NO reasoning section here, unlike the review renderers above.
//
// A review's product IS its reasoning, so it prints. A task's product is the diff and the verdict, and a long
// run's reasoning is tens of kilobytes — dumping it here would bury the one line the reader came for. It is not
// discarded: every turn's thought is emitted to the run log as it happens (see reasoning-log.mjs, which is what
// an operator reading a log actually wants), and the whole of it stays in the structured payload's
// `reasoningSummary` for machine consumers.
export function renderTaskResult(parsedResult, meta = {}) {
  const rawOutput = typeof parsedResult?.rawOutput === "string" ? parsedResult.rawOutput.trimEnd() : "";
  let body =
    rawOutput ||
    (String(parsedResult?.failureMessage ?? "").trim() || "DeepSeek did not return a final message.");

  // FEEDBACK BA2/BG3: remove any raw tool-call markup before it reaches the reader. If the message was
  // ENTIRELY markup (so stripping empties it), show a neutral note rather than restoring the raw tags —
  // the recorded changes / disk reconciliation below carry the real outcome.
  if (typeof body === "string" && /(?:｜+\s*DSML\s*｜+|<tool_call>|invoke\s+name=)/i.test(body)) {
    const stripped = stripDsmlLeak(body);
    body = stripped || "(The model's final message was tool-call markup with no readable summary. See the recorded changes below / the diff on disk for what actually happened.)";
  }

  if (accountingContradictsDisk(meta)) {
    // The disk is the source of truth — surface it loudly over the run's "0 edits" report. Only the changes
    // NO known second writer explains are named here; blaming the accounting for someone else's write was the
    // v3.41.0 Finding A false positive.
    // FEEDBACK (harness v3.49.0 residual, reproduced live three ways): this used to assert ONE internal cause —
    // "the edit accounting failed to record the model's tool calls (a tool-call parse failure)" — as fact, under
    // the word Authoritative. It cannot know that. `externalWrites` comes from the freshness layer, which is built
    // on `stampRead`, so the set it subtracts is "files this run READ that then changed", NOT "files something
    // else wrote". A second writer touching a file the run never opened is information-theoretically identical to
    // a genuine parse failure, and the harness's own case V3 proves the accusation must keep firing. So the fix is
    // not more detection — it is honest confidence: name both possibilities, and say why we cannot separate them.
    const unexplained = unexplainedDiskChanges(meta);
    const alsoExternal = meta.diskChangedFiles.length - unexplained.length;
    const read = new Set((Array.isArray(meta.readFiles) ? meta.readFiles : []).map((f) => String(f)));
    const unread = unexplained.filter((f) => !read.has(String(f)));
    const diedOnError = isProviderStop(meta.stopReason);
    body =
      `⚠️ Authoritative note: the working tree shows changes to ${unexplained.join(", ")}, which this run did ` +
      `not record. Either the edit accounting lost the model's tool calls (a tool-call parse failure — the run's ` +
      `"no edits" report would then be wrong), or something outside the run wrote ` +
      `${unexplained.length === 1 ? "that file" : "those files"}. ` +
      (diedOnError
        ? "This run also STOPPED ON AN ERROR (see the stop reason below), which by itself explains recording no " +
          "edits — that is the likelier reading here. "
        : unread.length === unexplained.length
          ? `This run has no record of reading ${unread.length === 1 ? "it" : "them"}, so its freshness check ` +
            "cannot tell you which. "
          : "") +
      `The disk is authoritative either way: review the diff to see what actually changed.` +
      (alsoExternal > 0
        ? ` (${alsoExternal} further file(s) changed too, but something outside this run was seen to rewrite those — they are not part of this mismatch.)`
        : "") +
      `\n\n${body}`;
  } else if (diskChangedByAnotherWriter(meta)) {
    // The true statement the false one replaced: the run's "0 edits" report is CORRECT, and the tree changed
    // anyway. Informational, not an accusation — nothing about this run is wrong.
    body =
      `ℹ️ ${meta.diskChangedFiles.join(", ")} changed on disk during this run, but NOT by this run — ` +
      `something else wrote to ${meta.diskChangedFiles.length === 1 ? "it" : "them"} (your editor, another ` +
      `job, or a formatter invoked by the gate command; the run's freshness check identified the rewrite ` +
      `while it was still running). The "0 edits" report above is correct; review the diff to see what the ` +
      `other writer did.\n\n${body}`;
  } else if (runIsNoOp(meta)) {
    body =
      `⚠️ NO-OP run: the registry recorded ${meta.editsApplied} edit(s), but the working tree is ` +
      `byte-identical to the pre-run state — every edit was reverted or lost. A green gate below ` +
      `certifies the UNCHANGED code, not a fix: the suites passed before this run and pass after it ` +
      `for the same reason. Do not read PASSED as completion; the task's actual goal was not advanced ` +
      `on disk.\n\n${body}`;
  } else if (summaryUnderstatesEdits(body, meta)) {
    const files =
      Array.isArray(meta.touchedFiles) && meta.touchedFiles.length > 0
        ? meta.touchedFiles.join(", ")
        : "the files listed below";
    body =
      `⚠️ Authoritative note: this run applied ${meta.editsApplied} edit(s) across ${files} ` +
      `(see "Files changed" below). The summary that follows claims the work was not done this run ` +
      `(or done by a prior one) — that is the model's prose, and it contradicts the recorded edits. ` +
      `Trust the recorded changes, not the summary.\n\n${body}`;
  } else {
    // FEEDBACK (QA BLOCK 10): the report enumerated some changed files but stayed silent about others —
    // an under-report by composition, not by claim. Soft note; the footer's file list is authoritative.
    const omitted = summaryOmitsChangedFiles(body, meta);
    if (omitted) {
      body =
        `ℹ️ The summary does not mention ${omitted.length} of the ${meta.touchedFiles.length} changed ` +
        `file(s): ${omitted.join(", ")} — the registry recorded edits to them too (see "Files changed" ` +
        `below).\n\n${body}`;
    }
  }

  const footer = buildTaskFooter(meta);
  const text = footer.length > 0 ? `${body}\n\n---\n${footer.join("\n")}` : body;
  return `${text}\n`;
}

export function renderStatusReport(report) {
  // Bullets, not adjacent plain lines — markdown would collapse "Session runtime: X\nReview gate: Y"
  // into one run-together paragraph (the same collapse bug as the job fields).
  const lines = [
    "# Reckon Status",
    "",
    `- **Session runtime:** ${report.sessionRuntime.label}`,
    `- **Review gate:** ${report.config.stopReviewGate ? "enabled" : "disabled"}`,
    ""
  ];

  if (report.running.length > 0) {
    appendActiveJobsTable(lines, report.running);
    lines.push("");
    lines.push("Live details:");
    for (const job of report.running) {
      pushJobDetails(lines, job, {
        showElapsed: true,
        showLog: true
      });
    }
    lines.push("");
  }

  if (report.latestFinished) {
    lines.push("Latest finished:");
    pushJobDetails(lines, report.latestFinished, {
      showDuration: true,
      showLog: report.latestFinished.status === "failed"
    });
    lines.push("");
  }

  if (report.recent.length > 0) {
    lines.push("Recent jobs:");
    for (const job of report.recent) {
      pushJobDetails(lines, job, {
        showDuration: true,
        showLog: job.status === "failed"
      });
    }
    lines.push("");
  } else if (report.running.length === 0 && !report.latestFinished) {
    lines.push("No jobs recorded yet.", "");
  }

  if (report.needsReview) {
    lines.push(
      "The stop-time review gate is enabled. " +
        "Ending the session will trigger a fresh DeepSeek adversarial review and block if it finds issues."
    );
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderJobStatusReport(job) {
  const lines = ["# Reckon Job Status", ""];
  pushJobDetails(lines, job, {
    showElapsed: job.status === "queued" || job.status === "running",
    showDuration: job.status !== "queued" && job.status !== "running",
    showLog: true,
    showResultHint: true,
    showReviewHint: true
  });
  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderStoredJobResult(job, storedJob) {
  const threadId = storedJob?.threadId ?? job.threadId ?? null;
  if (isStructuredReviewStoredResult(storedJob) && storedJob?.rendered) {
    const output = storedJob.rendered.endsWith("\n") ? storedJob.rendered : `${storedJob.rendered}\n`;
    if (!threadId) {
      return output;
    }
    return `${output}\n- **Thread:** \`${threadId}\`\n- **Resume:** \`/reckon:rescue --resume\`\n`;
  }

  const result = storedJob?.result;
  const rawOutput =
    (typeof result?.rawOutput === "string" && result.rawOutput) ||
    (typeof result?.reckon?.stdout === "string" && result.reckon.stdout) ||
    "";
  if (rawOutput) {
    const trimmed = rawOutput.trimEnd();
    // FEEDBACK BA2/BG3 backstop: strip leaked tool-call markup; never restore raw tags if it empties.
    let body = /(?:｜+\s*DSML\s*｜+|<tool_call>|invoke\s+name=)/i.test(trimmed)
      ? stripDsmlLeak(trimmed) || "(The model's final message was tool-call markup with no readable summary; see the recorded changes / diff.)"
      : trimmed;
    // Task results carry stopReason/iterations/usage — append the same footer
    // the live `task` command shows (FEEDBACK 2.1 / 4).
    if (result && (result.stopReason || Number.isFinite(result.iterations))) {
      const footer = buildTaskFooter({
        stopReason: result.stopReason,
        iterations: result.iterations,
        maxIterations: result.maxIterations,
        iterationSegments: result.iterationSegments, // v3.22's per-wave split reached the LIVE footer only
        planningSteps: result.planningSteps, // v3.175.0: the `planning:` line of a single-segment run
        editsApplied: result.editsApplied,
        editedFiles: result.editedFiles,
        sitesReplaced: result.sitesReplaced,
        planSize: result.planSize,
        readsCompacted: result.readsCompacted,
        paging: result.paging,
        compression: result.compression,
        contextInjection: result.contextInjection,
        usage: result.usage,
        costLine: result.costLine,
        write: Boolean(job.write),
        touchedFiles: result.touchedFiles,
        keybindCollisions: result.keybindCollisions,
        resetOmissions: result.resetOmissions,
        unusedVars: result.unusedVars,
        spawnerGaps: result.spawnerGaps,
        undeclaredCalls: result.undeclaredCalls,
        spills: result.spills,
        fixMagnets: result.fixMagnets,
        verdict: result.verdict,
        signatureGaps: result.signatureGaps,
        frozenConsts: result.frozenConsts,
        undoGaps: result.undoGaps,
        smokeFindings: result.smokeFindings,
        renderMutations: result.renderMutations,
        selfCancels: result.selfCancels,
        removedTests: result.removedTests,
        duplicateTests: result.duplicateTests,
        crossFileDupes: result.crossFileDupes,
        godFiles: result.godFiles,
        unresolvedImports: result.unresolvedImports,
        metricsRegressions: result.metricsRegressions,
        missingTests: result.missingTests,
        testParity: result.testParity,
        methodology: result.methodology,
        architecture: result.architecture,
        blockedTestEdits: result.blockedTestEdits,
        gate: result.gate,
        existingCheck: result.existingCheck,
        // v3.176.0 (project A phase 3): what a stored result carries beside the live run's footer
        pathConflicts: result.pathConflicts,
        sharedCodeEdits: result.sharedCodeEdits,
        engineAdvice: result.engineAdvice,
        removalConflicts: result.removalConflicts,
        worktree: result.worktree,
        partialReport: result.partialReport
      });
      if (footer.length > 0) {
        body += `\n\n---\n${footer.join("\n")}`;
      }
    }
    const output = `${body}\n`;
    if (!threadId) {
      return output;
    }
    return `${output}\n- **Thread:** \`${threadId}\`\n- **Resume:** \`/reckon:rescue --resume\`\n`;
  }

  if (storedJob?.rendered) {
    const output = storedJob.rendered.endsWith("\n") ? storedJob.rendered : `${storedJob.rendered}\n`;
    if (!threadId) {
      return output;
    }
    return `${output}\n- **Thread:** \`${threadId}\`\n- **Resume:** \`/reckon:rescue --resume\`\n`;
  }

  // Bullets, not adjacent plain lines — the markdown-collapse class (operator UX reformat).
  const lines = [
    `# ${job.title ?? "Reckon Result"}`,
    "",
    `- **Job:** \`${job.id}\``,
    `- **Status:** ${job.status}`
  ];

  if (threadId) {
    lines.push(`- **Thread:** \`${threadId}\``);
    lines.push(`- **Resume:** \`/reckon:rescue --resume\``);
  }

  if (job.summary) {
    lines.push(`- **Summary:** ${job.summary}`);
  }

  if (job.errorMessage) {
    lines.push("", job.errorMessage);
  } else if (storedJob?.errorMessage) {
    lines.push("", storedJob.errorMessage);
  } else {
    lines.push("", "No captured result payload was stored for this job.");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderCancelReport(job) {
  const lines = [
    "# Reckon Cancel",
    "",
    `Cancelled ${job.id}.`,
    ""
  ];

  if (job.title) {
    lines.push(`- Title: ${job.title}`);
  }
  if (job.summary) {
    lines.push(`- Summary: ${job.summary}`);
  }
  lines.push("- Check `/reckon:status` for the updated queue.");

  return `${lines.join("\n").trimEnd()}\n`;
}
