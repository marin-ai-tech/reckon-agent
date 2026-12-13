// SPDX-License-Identifier: AGPL-3.0-or-later
// Job / background-execution orchestration lifted out of the companion: build a tracked job record, attach a
// progress reporter + log file, run a command in the FOREGROUND (tracked), or QUEUE it to a detached worker
// process. Extracted verbatim (behavior-preserving). Leaf-ish: depends only on the job/state/fs libs and the
// shared cli-output helper — nothing imports this back, so no cycle with the companion it spawns.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createJobRecord, createJobLogFile, createProgressReporter, createJobProgressUpdater, appendLogLine, runTrackedJob } from "./tracked-jobs.mjs";
import { generateJobId, writeJobFile, upsertJob, resolveJobEventsFile } from "./state.mjs";
import { readStdinIfPiped } from "./fs.mjs";
import { outputResult } from "./cli-output.mjs";
import { ActionQueue } from "./action-queue.mjs";

// The companion script a background task re-invokes (`task-worker`). Resolved relative to THIS module (scripts/lib/)
// so it doesn't depend on the companion's ROOT_DIR.
const COMPANION_SCRIPT = fileURLToPath(new URL("../reckon-companion.mjs", import.meta.url));

export function buildReviewJobMetadata(reviewName, target) {
  return {
    kind: reviewName === "Adversarial Review" ? "adversarial-review" : "review",
    title: reviewName === "Review" ? "Reckon Review" : `Reckon ${reviewName}`,
    summary: `${reviewName} ${target.label}`
  };
}

function getJobKindLabel(kind, jobClass) {
  if (kind === "adversarial-review") {
    return "adversarial-review";
  }
  return jobClass === "review" ? "review" : "rescue";
}

export function createCompanionJob({ prefix, kind, title, workspaceRoot, jobClass, summary, write = false }) {
  return createJobRecord({
    id: generateJobId(prefix),
    kind,
    kindLabel: getJobKindLabel(kind, jobClass),
    title,
    workspaceRoot,
    jobClass,
    summary,
    // ENG-43: the summary is replaced by the result line when the run ends; `brief` keeps what was asked.
    brief: summary,
    write
  });
}

// RECKON_EVENTS (default ON; catalogued in config-catalog.mjs): `0` / `false` / `off` stops the events file.
function eventsEnabled(env = process.env) {
  const raw = String(env.RECKON_EVENTS ?? "1").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off");
}

export function createTrackedProgress(job, options = {}) {
  const logFile = options.logFile ?? createJobLogFile(job.workspaceRoot, job.id, job.title);
  // v3.178.0 (agent-event-stream): events file beside the log unless the events flag is 0/false/off.
  const wantEvents = eventsEnabled(options.env ?? process.env);
  const eventsFile = wantEvents ? resolveJobEventsFile(job.workspaceRoot, job.id) : null;
  if (eventsFile && !fs.existsSync(eventsFile)) {
    fs.writeFileSync(eventsFile, "", "utf8");
  }
  const progress = createProgressReporter({
    stderr: Boolean(options.stderr),
    logFile,
    onEvent: createJobProgressUpdater(job.workspaceRoot, job.id),
    eventsFile,
    // v3.178.0 (agent-event-stream, part C): `--events` tees every event line to stdout as it is written.
    tee: typeof options.eventsTee === "function" ? options.eventsTee : null,
    jobId: job.id,
    workspaceRoot: job.workspaceRoot
  });
  return {
    logFile,
    progress,
    events: progress?.events
  };
}

export function buildTaskJob(workspaceRoot, taskMetadata, write) {
  return createCompanionJob({
    prefix: "task",
    kind: "task",
    title: taskMetadata.title,
    workspaceRoot,
    jobClass: "task",
    summary: taskMetadata.summary,
    write
  });
}

export function readTaskPrompt(cwd, options, positionals) {
  if (options["prompt-file"]) {
    return fs.readFileSync(path.resolve(cwd, options["prompt-file"]), "utf8");
  }
  const positionalPrompt = positionals.join(" ");
  return positionalPrompt || readStdinIfPiped();
}

export async function runForegroundCommand(job, runner, options = {}) {
  // v3.178.0 (agent-event-stream, part C): with `events` stdout carries ONLY the event lines; the rendered report
  // travels as run.finished.report. stderr progress is unchanged. Without it, nothing here changes.
  const { logFile, progress, events } = createTrackedProgress(job, {
    logFile: options.logFile,
    env: options.env,
    stderr: !options.json,
    ...(options.events ? { eventsTee: (line) => process.stdout.write(line) } : {})
  });
  const execution = await runTrackedJob(job, () => runner(progress), { logFile, events, env: options.env });
  if (!options.events) {
    outputResult(options.json ? execution.payload : execution.rendered, options.json);
  }
  if (execution.exitStatus !== 0) {
    process.exitCode = execution.exitStatus;
  }
  return execution;
}

function spawnDetachedTaskWorker(cwd, jobId) {
  const child = spawn(process.execPath, [COMPANION_SCRIPT, "task-worker", "--cwd", cwd, "--job-id", jobId], {
    cwd,
    env: process.env,
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();
  return child;
}

export function enqueueBackgroundTask(cwd, job, request, { spawnWorker = spawnDetachedTaskWorker } = {}) {
  const { logFile } = createTrackedProgress(job);
  appendLogLine(logFile, "Queued for background execution.");

  const queuedRecord = {
    ...job,
    status: "queued",
    phase: "queued",
    pid: null,
    logFile,
    request
  };
  // v3.201.0: the journal is the durable intent; recovery can reconstruct a
  // job record if the host dies between these writes. Never write over a
  // worker's running/terminal record after spawn returned.
  const { request: storedRequest, ...metadata } = queuedRecord;
  const action = new ActionQueue(job.workspaceRoot).enqueue(job.id, storedRequest, metadata);
  if (action.status !== "pending") throw new Error("action-already-claimed");
  writeJobFile(job.workspaceRoot, job.id, queuedRecord);
  upsertJob(job.workspaceRoot, queuedRecord);
  try {
    const child = spawnWorker(cwd, job.id);
    child?.on?.("error", () => appendLogLine(logFile, "Background launch unavailable; use recover --dispatch."));
  } catch {
    appendLogLine(logFile, "Background launch unavailable; use recover --dispatch.");
  }

  return {
    payload: {
      jobId: job.id,
      status: "queued",
      title: job.title,
      summary: job.summary,
      logFile
    },
    logFile
  };
}

/** Explicit recovery dispatches only never-claimed launches; uncertain work
 * stays visible for reconciliation instead of repeating paid calls/edits. */
export function recoverBackgroundTasks(cwd, { dispatch = false, spawnWorker = spawnDetachedTaskWorker } = {}) {
  const queue = new ActionQueue(cwd);
  const receipts = queue.recover();
  let dispatched = receipts.some(receipt => receipt.status === "running");
  return receipts.map(receipt => {
    if (!dispatch || dispatched || receipt.status !== "pending") return receipt;
    const row = queue.read(receipt.id);
    queue.validate(row);
    let sameWorkspace = false;
    try { sameWorkspace = fs.realpathSync(row.job?.workspaceRoot) === queue.workspace; } catch { /* unavailable root */ }
    if (!row.job || row.job.id !== row.id || !sameWorkspace) return { ...receipt, status: "recovery-required" };
    try { const child = spawnWorker(cwd, row.id); child?.on?.("error", () => {}); dispatched = true; return { ...receipt, dispatched: true }; }
    catch { return { ...receipt, dispatched: false }; }
  });
}

export function renderQueuedTaskLaunch(payload) {
  return `${payload.title} queued in the background as ${payload.jobId}. Check /reckon:status ${payload.jobId} for progress; recover --dispatch can retry a never-claimed launch.\n`;
}
