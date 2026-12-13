// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import process from "node:process";

import { readJobFile, resolveJobFile, resolveJobLogFile, upsertJob, writeJobFile } from "./state.mjs";
import { createEventWriter, classifyProgress } from "./agent-events.mjs";
import { verdictSummary } from "./verdict.mjs";
import { buildTerminalDiagnostics } from "./terminal-diagnostics.mjs";
import { registerRunOwner } from "./run-owner.mjs";
import { withWorkspaceResolution } from "./workspace.mjs";
import { recordProactiveEvent } from "./proactive.mjs";

export const SESSION_ID_ENV = "RECKON_COMPANION_SESSION_ID";

export function nowIso() {
  return new Date().toISOString();
}

// v3.175.0 (field, project A — R5): the orchestrator's poll had to grep the job log for the iteration, the
// edits, the gate's state and the cost, because the record carried only `phase`. Two more fields ride the same
// stream: `counters` (a plain object — the agent's `{ iteration, budget, edits, files, cost_usd, elapsed_ms }` and
// the companion's `{ gate: { step, status, loop } }`, merged shallowly on the record) and `method` (the label).
function normalizeProgressEvent(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return {
      message: String(value.message ?? "").trim(),
      phase: typeof value.phase === "string" && value.phase.trim() ? value.phase.trim() : null,
      threadId: typeof value.threadId === "string" && value.threadId.trim() ? value.threadId.trim() : null,
      turnId: typeof value.turnId === "string" && value.turnId.trim() ? value.turnId.trim() : null,
      stderrMessage: value.stderrMessage == null ? null : String(value.stderrMessage).trim(),
      logTitle: typeof value.logTitle === "string" && value.logTitle.trim() ? value.logTitle.trim() : null,
      logBody: value.logBody == null ? null : String(value.logBody).trimEnd(),
      counters: value.counters && typeof value.counters === "object" && !Array.isArray(value.counters) ? value.counters : null,
      method: typeof value.method === "string" && value.method.trim() ? value.method.trim() : null,
      // v3.178.0 (agent-event-stream): explicit typed payload when the producer knows the fact.
      event: value.event && typeof value.event === "object" && typeof value.event.type === "string" ? value.event : null
    };
  }

  return {
    message: String(value ?? "").trim(),
    phase: null,
    threadId: null,
    turnId: null,
    stderrMessage: String(value ?? "").trim(),
    logTitle: null,
    logBody: null,
    counters: null,
    method: null,
    event: null
  };
}

export function appendLogLine(logFile, message) {
  const normalized = String(message ?? "").trim();
  if (!logFile || !normalized) {
    return;
  }
  fs.appendFileSync(logFile, `[${nowIso()}] ${normalized}\n`, "utf8");
}

export function appendLogBlock(logFile, title, body) {
  if (!logFile || !body) {
    return;
  }
  fs.appendFileSync(logFile, `\n[${nowIso()}] ${title}\n${String(body).trimEnd()}\n`, "utf8");
}

export function createJobLogFile(workspaceRoot, jobId, title) {
  const logFile = resolveJobLogFile(workspaceRoot, jobId);
  fs.writeFileSync(logFile, "", "utf8");
  if (title) {
    appendLogLine(logFile, `Starting ${title}.`);
  }
  return logFile;
}

export function createJobRecord(base, options = {}) {
  const env = options.env ?? process.env;
  const sessionId = env[options.sessionIdEnv ?? SESSION_ID_ENV];
  return {
    ...base,
    createdAt: nowIso(),
    ...(sessionId ? { sessionId } : {})
  };
}

export function createJobProgressUpdater(workspaceRoot, jobId) {
  let lastPhase = null;
  let lastThreadId = null;
  let lastTurnId = null;
  let lastMethod = null;
  // v3.175.0 (R5): the counters so far — the agent's and the companion's compose (a shallow merge, so the gate
  // object survives an agent heartbeat and the agent's numbers survive a gate run). `done` is null until the
  // completion record says what the verdict was.
  let counters = null;

  return (event) => {
    const normalized = normalizeProgressEvent(event);
    const patch = { id: jobId };
    let changed = false;

    if (normalized.phase && normalized.phase !== lastPhase) {
      lastPhase = normalized.phase;
      patch.phase = normalized.phase;
      changed = true;
    }

    if (normalized.method && normalized.method !== lastMethod) {
      lastMethod = normalized.method;
      patch.method = normalized.method;
      changed = true;
    }

    if (normalized.counters) {
      counters = { done: null, ...(counters ?? {}), ...normalized.counters };
      patch.counters = counters;
      changed = true;
    }

    if (normalized.threadId && normalized.threadId !== lastThreadId) {
      lastThreadId = normalized.threadId;
      patch.threadId = normalized.threadId;
      changed = true;
    }

    if (normalized.turnId && normalized.turnId !== lastTurnId) {
      lastTurnId = normalized.turnId;
      patch.turnId = normalized.turnId;
      changed = true;
    }

    if (!changed) {
      return;
    }

    upsertJob(workspaceRoot, patch);

    const jobFile = resolveJobFile(workspaceRoot, jobId);
    if (!fs.existsSync(jobFile)) {
      return;
    }

    const storedJob = readJobFile(jobFile);
    writeJobFile(workspaceRoot, jobId, {
      ...storedJob,
      ...patch
    });
  };
}

export function createProgressReporter({
  stderr = false,
  logFile = null,
  onEvent = null,
  eventsFile = null,
  tee = null,
  jobId = null,
  workspaceRoot = null
} = {}) {
  if (!stderr && !logFile && !onEvent && !eventsFile) {
    return null;
  }

  // FEEDBACK AH4: collapse consecutive identical plain progress lines (the repeated
  // "Generating response..." / "Reasoning..." emitted once per stream poll) so they don't
  // bloat the job log file or stderr. Titled blocks (logTitle/logBody) always pass through
  // and reset the dedup. onEvent still fires on every event so live consumers keep ticking.
  // v3.178.0 (agent-event-stream): a second sink — eventsFile — is independent of the log
  // dedup (every normalized event is classified, including ones the log swallows).
  let lastMessage = null;
  const writer = eventsFile ? createEventWriter(eventsFile, jobId, { tee }) : null;
  const classifyCtx = {
    lastPhase: null,
    callSeq: 0,
    openCalls: [],
    workspaceRoot: workspaceRoot ?? null
  };

  const report = (eventOrMessage) => {
    const event = normalizeProgressEvent(eventOrMessage);

    if (writer) {
      try {
        const typed = classifyProgress(event, classifyCtx);
        for (const payload of typed) {
          writer.emit(payload);
        }
      } catch {
        // A classifier/writer failure must never break a run.
      }
    }

    const isBlock = Boolean(event.logTitle || event.logBody);
    // v3.178.0 (agent-event-stream, part C): a typed-only event (empty message, no block) writes nothing to the log
    // and must not reset the dedup either — otherwise the text log would change shape because an event was emitted.
    if (!isBlock && !event.message && !event.stderrMessage && event.event) {
      onEvent?.(event);
      return;
    }
    if (!isBlock && event.message && event.message === lastMessage) {
      onEvent?.(event);
      return;
    }
    lastMessage = isBlock ? null : event.message || null;

    const stderrMessage = event.stderrMessage ?? event.message;
    if (stderr && stderrMessage) {
      process.stderr.write(`[deepseek] ${stderrMessage}\n`);
    }
    appendLogLine(logFile, event.message);
    appendLogBlock(logFile, event.logTitle, event.logBody);
    onEvent?.(event);
  };

  if (writer) {
    report.events = writer;
  }
  return report;
}

function readStoredJobOrNull(workspaceRoot, jobId) {
  const jobFile = resolveJobFile(workspaceRoot, jobId);
  if (!fs.existsSync(jobFile)) {
    return null;
  }
  return readJobFile(jobFile);
}

// v3.178.0 (agent-event-stream, part C): the run's end — ONE run.finished, the last event, built from the execution the
// run already has (the verdict as the run built it, never recomputed). Emitted BEFORE the record flips to completed, so
// `watch --events` (which drains after it sees the flip) always has it. A writer failure never breaks the run.
function reduceVerdict(verdict) {
  if (!verdict || typeof verdict !== "object" || typeof verdict.done !== "boolean") return null;
  const reasons = Array.isArray(verdict.reasons)
    ? verdict.reasons.map((r) => (r && typeof r === "object" ? String(r.text ?? r.code ?? "") : String(r ?? "")))
    : [];
  return { done: verdict.done, reasons };
}

const CRITERION_OUTCOMES = ["checked", "assessed", "failed", "not-verified"];
function reduceCriteria(assessment) {
  if (!assessment || typeof assessment !== "object" || !Array.isArray(assessment.criteria)) return null;
  const rows = assessment.criteria
    .filter((c) => c && typeof c.id === "string" && CRITERION_OUTCOMES.includes(c.outcome))
    .slice(0, 20)
    .map((c) => ({ id: c.id.slice(0, 20), outcome: c.outcome, method: String(c.method ?? c.verification ?? "").slice(0, 20), reason: String(c.reason ?? "").slice(0, 300) }));
  return rows.length ? rows : null;
}

function emitRunFinished(writer, fields) {
  if (!writer || typeof writer.emit !== "function") return;
  try {
    const counts = writer.counts();
    writer.emit({ type: "run.finished", ...fields, coverage: { events: counts.events + 1, log_events: counts.log_events } });
  } catch {
    // the events file is a side channel; the run's record and log stay authoritative
  }
}

export async function runTrackedJob(job, runner, options = {}) {
  return withWorkspaceResolution(job.workspaceRoot,()=>runTrackedOwned(job,runner,options));
}
async function runTrackedOwned(job,runner,options) {
  const registration=registerRunOwner(job.workspaceRoot,job.id);
  try {
  const runningRecord = {
    ...job,
    status: "running",
    startedAt: nowIso(),
    phase: "starting",
    pid: process.pid,
    processOwner: registration.owner,
    logFile: options.logFile ?? job.logFile ?? null
  };
  writeJobFile(job.workspaceRoot, job.id, runningRecord);
  const {processOwner,...indexRecord}=runningRecord;
  upsertJob(job.workspaceRoot, indexRecord);

  try {
    const execution = await runner();
    execution.payload={...(execution.payload??{}),terminal:buildTerminalDiagnostics({payload:execution.payload,exitStatus:execution.exitStatus,kind:job.kind,env:options.env??process.env})};
    const completionStatus = execution.exitStatus === 0 ? "completed" : "failed";
    const completedAt = nowIso();
    const totalTokens = execution.usage?.total_tokens ?? null;
    // FEEDBACK (reckon-office §5.9): a bare "failed" beside a green gate is unreadable — the operator had to open
    // the log to learn WHICH condition failed the run (Z30/Z33/Z34/Z37). Carry the verdict's reason onto the job
    // record so /reckon:status and /reckon:result state it without a re-derivation.
    const notDone = verdictSummary(execution.payload?.verdict) ?? null;
    // v3.175.0 (R5): the counters and the method the progress stream put on the record are kept, and `done` is the
    // verdict's boolean — read from the verdict the run already built, never re-derived here.
    const progressed = readStoredJobOrNull(job.workspaceRoot, job.id) ?? {};
    const doneVerdict = execution.payload?.verdict?.done;
    const counters = { ...(progressed.counters ?? {}), done: typeof doneVerdict === "boolean" ? doneVerdict : null };
    const method = typeof progressed.method === "string" ? progressed.method : null;
    // v3.175.0 (R5): the log's final block lands BEFORE the record says completed, so a `watch` that reads the log
    // once more when it sees the status change has every line the run wrote — nothing is written after the flip.
    appendLogBlock(options.logFile ?? job.logFile ?? null, "Final output", execution.rendered);
    const finishedVerdict = reduceVerdict(execution.payload?.verdict);
    // task-result-contract: the per-criterion outcomes ride run.finished (bounded), so the chat shows which criterion was
    // checked, assessed, failed or not verified - never one unqualified green for a partly checked task.
    const criteria = reduceCriteria(execution.payload?.resultAssessment);
    const stopReason = execution.payload?.stopReason;
    emitRunFinished(options.events, {
      status: completionStatus,
      exit_status: Number.isInteger(execution.exitStatus) ? execution.exitStatus : 1,
      ...(typeof stopReason === "string" && stopReason ? { stop_reason: stopReason } : {}),
      ...(finishedVerdict ? { verdict: finishedVerdict } : {}),
      ...(criteria ? { criteria } : {}),
      terminal:execution.payload.terminal,
      summary: String(execution.summary ?? ""),
      report: String(execution.rendered ?? "")
    });
    writeJobFile(job.workspaceRoot, job.id, {
      ...runningRecord,
      ...(method ? { method } : {}),
      counters,
      status: completionStatus,
      ...(criteria ? { criteria } : {}),
      notDone,
      threadId: execution.threadId ?? null,
      turnId: execution.turnId ?? null,
      pid: null,
      phase: completionStatus === "completed" ? "done" : "failed",
      completedAt,
      iterations: execution.iterations ?? null,
      totalTokens,
      result: execution.payload,
      rendered: execution.rendered
    });
    upsertJob(job.workspaceRoot, {
      id: job.id,
      status: completionStatus,
      notDone,
      counters,
      ...(criteria ? { criteria } : {}),
      threadId: execution.threadId ?? null,
      turnId: execution.turnId ?? null,
      summary: execution.summary,
      phase: completionStatus === "completed" ? "done" : "failed",
      pid: null,
      completedAt,
      iterations: execution.iterations ?? null,
      totalTokens
    });
    // ENG-21: a local attention receipt is separate from agreed acceptance.
    recordProactiveEvent(job.workspaceRoot, { rule: completionStatus === "failed" || doneVerdict === false ? "run-failed" : "result-ready", job: job.id, key: "terminal" });
    return execution;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const terminal=buildTerminalDiagnostics({exitStatus:1,error,env:options.env??process.env});
    emitRunFinished(options.events, { status: "failed", exit_status: 1, terminal, summary: errorMessage, report: "" });
    const existing = readStoredJobOrNull(job.workspaceRoot, job.id) ?? runningRecord;
    const completedAt = nowIso();
    writeJobFile(job.workspaceRoot, job.id, {
      ...existing,
      status: "failed",
      phase: "failed",
      errorMessage,
      result:{...(existing.result??{}),terminal},
      pid: null,
      completedAt,
      logFile: options.logFile ?? job.logFile ?? existing.logFile ?? null
    });
    upsertJob(job.workspaceRoot, {
      id: job.id,
      status: "failed",
      phase: "failed",
      pid: null,
      errorMessage,
      completedAt
    });
    recordProactiveEvent(job.workspaceRoot, { rule: "run-failed", job: job.id, key: "terminal" });
    throw error;
  }
  } finally { registration.release(); }
}
