// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-a2a (D4/D5/D6): one record per A2A task under <stateRoot>/serve/tasks/<taskId>.json, a per-workspace FIFO,
// and the mapping from a Reckon job onto an A2A Task.
//
// Why the service starts work through the companion CLI and not by calling buildTaskJob in-process: `task
// --background` IS the path every other caller uses — entry validation, tier routing, the durable action row, the
// detached worker and the job record — and re-implementing its request building here would be a second copy that
// drifts. The service runs exactly that command (and `review --events` for reviews, `cancel` for cancels), so a
// job the service started is a job like any other: `status`, `watch`, `events` and `cancel` see it.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

import { readStoredJob, readJobProgressPreview } from "./job-control.mjs";
import { appendSteering, readPendingQuestion } from "./inbox.mjs";
import { appendLogLine } from "./tracked-jobs.mjs";
import { redactSecrets } from "./redact.mjs";
import { verdictLine } from "./verdict.mjs";
import { resultChanges } from "./serve-describe.mjs";
import { terminateProcessTree } from "./process.mjs";
import { ActionQueue } from "./action-queue.mjs";
import { boardRunEnv } from "./board-git.mjs";

const COMPANION_SCRIPT = fileURLToPath(new URL("../reckon-companion.mjs", import.meta.url));

export const TASK_STATE = Object.freeze({
  SUBMITTED: "TASK_STATE_SUBMITTED",
  WORKING: "TASK_STATE_WORKING",
  INPUT_REQUIRED: "TASK_STATE_INPUT_REQUIRED",
  COMPLETED: "TASK_STATE_COMPLETED",
  FAILED: "TASK_STATE_FAILED",
  CANCELED: "TASK_STATE_CANCELED"
});
const TERMINAL = new Set([TASK_STATE.COMPLETED, TASK_STATE.FAILED, TASK_STATE.CANCELED, "TASK_STATE_REJECTED"]);
export const isTerminal = (state) => TERMINAL.has(state);

const MAX_HISTORY = 200;
const MAX_REPORT = 1024 * 1024;
const CLI_TIMEOUT_MS = 5 * 60_000;
export const INTERRUPTED_TEXT = "Interrupted: the worker stopped without a result (the computer restarted or the process was killed). Nothing was repeated. Check the workspace, then start the task again.";

export class TaskError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function newTaskId() {
  return `a2a-${Date.now().toString(36)}-${randomBytes(4).toString("hex").slice(0, 6)}`;
}

export function newContextId() {
  return `ctx-${Date.now().toString(36)}-${randomBytes(4).toString("hex").slice(0, 6)}`;
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (error) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(error?.code)) break;
      const until = Date.now() + 10 * (attempt + 1);
      while (Date.now() < until) { /* a reader holds the file on Windows */ }
    }
  }
  try { fs.unlinkSync(tmp); } catch { /* best effort */ }
  fs.writeFileSync(file, text, { encoding: "utf8", mode: 0o600 });
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** Run the companion once and collect its output (never through a shell; argv is passed as-is). */
export function runCompanionCli(argv, { cwd, env, spawnImpl = spawn, timeoutMs = CLI_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(process.execPath, [COMPANION_SCRIPT, ...argv], { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ status: null, stdout: "", stderr: String(error?.message ?? error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { if (stdout.length < 4 * MAX_REPORT) stdout += d; });
    child.stderr.on("data", (d) => { if (stderr.length < MAX_REPORT) stderr += d; });
    const timer = setTimeout(() => { try { terminateProcessTree(child.pid); } catch { child.kill("SIGKILL"); } }, timeoutMs);
    timer.unref?.();
    child.on("error", (error) => { stderr += String(error?.message ?? error); });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function lastLine(text) {
  return String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1) ?? "";
}

function parseJobId(stdout) {
  try {
    const parsed = JSON.parse(stdout);
    if (typeof parsed?.jobId === "string") return parsed.jobId;
  } catch {
    /* fall through to the line scan */
  }
  const m = /"jobId"\s*:\s*"((?:task|review)-[A-Za-z0-9-]+)"/.exec(stdout);
  return m ? m[1] : null;
}

function textPart(text) {
  return { text: String(text ?? ""), mediaType: "text/plain" };
}

function questionText(q) {
  const lines = [`Question: ${q.question}`];
  for (const o of q.options ?? []) lines.push(`- ${o}`);
  if (q.suggested) lines.push(`Suggested: ${q.suggested}`);
  lines.push("Answer with SendMessage on this taskId.");
  return lines.join("\n");
}

export class TaskStore {
  constructor({ serveDir, env = process.env, spawnImpl = spawn, now = () => new Date(), onChange = null } = {}) {
    this.dir = path.join(serveDir, "tasks");
    fs.mkdirSync(this.dir, { recursive: true });
    this.env = env;
    this.spawnImpl = spawnImpl;
    this.now = now;
    this.onChange = onChange;
    this.records = new Map();
    this.launching = new Set();
    this.ownerChecks = new Map();
    // serve-dashboard-tray: a paused service takes no new work; running jobs carry on.
    this.paused = false;
  }

  nowIso() {
    return this.now().toISOString();
  }

  fileOf(taskId) {
    return path.join(this.dir, `${taskId}.json`);
  }

  save(rec) {
    rec.updatedAt = this.nowIso();
    writeAtomic(this.fileOf(rec.taskId), `${JSON.stringify(rec, null, 2)}\n`);
  }

  /** Rebuild the records (and so the FIFO) from disk — a restart keeps every task id and its place in line. */
  load() {
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^a2a-[a-z0-9]+-[a-f0-9]{6}\.json$/.test(name)) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8"));
        if (rec?.v === 1 && typeof rec.taskId === "string" && `${rec.taskId}.json` === name) this.records.set(rec.taskId, rec);
      } catch {
        /* a torn or foreign file is not a task */
      }
    }
    for (const rec of this.records.values()) {
      if (isTerminal(rec.state) || !rec.started || rec.jobId) continue;
      // Started but no job id known: a review whose events file names it, or a launch that died with the service.
      if (rec.skill !== "rescue") this.discoverReviewJob(rec);
      if (!rec.jobId && !(rec.skill !== "rescue" && pidAlive(rec.pid))) {
        this.setState(rec, TASK_STATE.FAILED, "The launch was interrupted when the service stopped; no job id was recorded. Check `status` in the workspace.");
      }
    }
  }

  get(taskId) {
    return typeof taskId === "string" ? this.records.get(taskId) ?? null : null;
  }

  all() {
    return [...this.records.values()];
  }

  byJobId(jobId) {
    return this.all().find((rec) => rec.jobId === jobId) ?? null;
  }

  create({ workspaceRoot, skill, args, text, message, contextId, client = null }) {
    const at = this.nowIso();
    const taskId = newTaskId();
    const rec = {
      v: 1,
      taskId,
      contextId,
      jobId: null,
      workspaceRoot,
      skill,
      args,
      text,
      createdAt: at,
      updatedAt: at,
      started: false,
      pid: null,
      state: TASK_STATE.SUBMITTED,
      statusText: this.paused ? "Paused: the service takes no new tasks until it is resumed" : `Queued: waiting for ${path.basename(workspaceRoot)}`,
      statusAt: at,
      statusSeq: 0,
      questionId: null,
      artifacts: null,
      // serve-onboarding (D5): the agent client that sent it (null for the owner token)
      client: client ? { id: String(client.id), name: String(client.name) } : null,
      history: [{ ...message, taskId, contextId }]
    };
    this.records.set(taskId, rec);
    this.save(rec);
    return rec;
  }

  addHistory(rec, message) {
    rec.history.push(message);
    if (rec.history.length > MAX_HISTORY) rec.history.splice(0, rec.history.length - MAX_HISTORY);
  }

  statusMessage(rec, text, extraParts = []) {
    rec.statusSeq = (rec.statusSeq ?? 0) + 1;
    return { messageId: `${rec.taskId}-s${rec.statusSeq}`, role: "ROLE_AGENT", taskId: rec.taskId, contextId: rec.contextId, parts: [textPart(redactSecrets(text, this.env)), ...extraParts] };
  }

  setState(rec, state, text, extraParts = []) {
    const changed = rec.state !== state;
    rec.state = state;
    rec.statusText = redactSecrets(String(text ?? ""), this.env);
    rec.statusAt = this.nowIso();
    if (changed) {
      rec.statusMessage = this.statusMessage(rec, rec.statusText, extraParts);
      this.addHistory(rec, rec.statusMessage);
    }
    this.save(rec);
    if (changed) this.onChange?.(rec);
  }

  busy(workspaceRoot) {
    return this.all().some((rec) => rec.workspaceRoot === workspaceRoot && rec.started && !isTerminal(rec.state));
  }

  /** Start the oldest waiting task of every workspace that has no active service job. */
  pump() {
    if (this.paused) return;
    const waiting = this.all()
      .filter((rec) => !rec.started && rec.state === TASK_STATE.SUBMITTED)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.taskId.localeCompare(b.taskId));
    const claimed = new Set();
    for (const rec of waiting) {
      if (claimed.has(rec.workspaceRoot) || this.busy(rec.workspaceRoot)) continue;
      claimed.add(rec.workspaceRoot);
      rec.started = true;
      this.save(rec);
      const launch = rec.skill === "rescue" ? this.launchRescue(rec) : this.launchReview(rec);
      Promise.resolve(launch).catch((error) => this.setState(rec, TASK_STATE.FAILED, `The job could not start: ${error?.message ?? error}`));
    }
  }

  async launchRescue(rec) {
    const a = rec.args ?? {};
    const promptFile = path.join(this.dir, `${rec.taskId}.prompt.txt`);
    fs.writeFileSync(promptFile, rec.text, { encoding: "utf8", mode: 0o600 });
    const argv = ["task", "--background", "--json", "--cwd", rec.workspaceRoot, "--prompt-file", promptFile];
    argv.push(a.readOnly ? "--read-only" : "--write");
    if (a.until) argv.push("--until", a.until);
    for (const [name, command] of Object.entries(a.untilAll ?? {})) argv.push("--until-all", `${name}=${command}`);
    for (const key of ["method", "tier", "model", "effort"]) if (a[key]) argv.push(`--${key}`, a[key]);
    // serve-pet-drop / serve-pet-refine: what the pet's Quick Chat adds (the service's own files and the operator's
    // reviewed card; none of it can come from an A2A message): dropped images, dropped text files as selected
    // context, the forbidden paths and the result contract the engine validates before it starts.
    for (const image of Array.isArray(a.images) ? a.images : []) if (typeof image === "string" && image) argv.push("--image", image);
    for (const file of Array.isArray(a.contextFiles) ? a.contextFiles : []) if (typeof file === "string" && file) argv.push("--context-file", file);
    for (const p of Array.isArray(a.forbidden) ? a.forbidden : []) if (typeof p === "string" && p && !p.startsWith("-")) argv.push("--forbidden", p);
    if (typeof a.contract === "string" && a.contract) argv.push("--result-contract", a.contract);
    // board-intake: set only by the board runner. A2A refuses `board` as an unknown argument.
    let env = this.env;
    if (a.board) {
      argv.push("--worktree", "--worktree-base", a.board.base);
      if (a.board.setup) argv.push("--setup", a.board.setup);
      env = boardRunEnv(this.env, { dir: path.join(this.dir, "..", "board-no-credentials"), maxUsd: a.board.maxUsd, timeoutMs: a.board.timeoutMs });
    }
    this.launching.add(rec.taskId);
    let result;
    try {
      // A2A has a first-class INPUT_REQUIRED state, so a service-started rescue may ask its operator.
      result = await runCompanionCli(argv, { cwd: rec.workspaceRoot, env: { ...env, RECKON_ASK_USER: "1" }, spawnImpl: this.spawnImpl });
    } finally {
      this.launching.delete(rec.taskId);
      try { fs.rmSync(promptFile, { force: true }); } catch { /* best effort */ }
    }
    const jobId = result.status === 0 ? parseJobId(result.stdout) : null;
    if (!jobId) {
      this.setState(rec, TASK_STATE.FAILED, `The job did not start: ${lastLine(result.stderr) || `exit ${result.status}`}`);
      return;
    }
    rec.jobId = jobId;
    this.save(rec);
    if (rec.cancelRequested) await this.cancelJob(rec);
    this.refresh(rec);
  }

  launchReview(rec) {
    const a = rec.args ?? {};
    const out = path.join(this.dir, `${rec.taskId}.review.ndjson`);
    const errFile = path.join(this.dir, `${rec.taskId}.review.stderr.log`);
    const argv = [rec.skill === "adversarial-review" ? "adversarial-review" : "review", "--events", "--cwd", rec.workspaceRoot];
    for (const key of ["base", "model", "effort"]) if (a[key]) argv.push(`--${key}`, a[key]);
    const focus = [rec.text, a.focus].filter((s) => String(s ?? "").trim()).join("\n\n").trim();
    // After "--" every token is a positional: a focus text holding "--cwd …" or "--base …" (which the argument
    // normaliser would split into flags) can never retarget the review.
    if (focus) argv.push("--", focus);
    const outFd = fs.openSync(out, "w", 0o600);
    const errFd = fs.openSync(errFile, "w", 0o600);
    let child;
    try {
      // Detached with its stdout in a file: the review outlives a service restart, and its first event names the job.
      child = this.spawnImpl(process.execPath, [COMPANION_SCRIPT, ...argv], { cwd: rec.workspaceRoot, env: this.env, detached: true, stdio: ["ignore", outFd, errFd], windowsHide: true });
    } finally {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }
    rec.pid = child.pid ?? null;
    rec.reviewOut = out;
    this.save(rec);
    child.on("error", () => {});
    child.on("exit", () => {
      this.discoverReviewJob(rec);
      if (!rec.jobId && !isTerminal(rec.state)) {
        let tail = "";
        try { tail = lastLine(fs.readFileSync(errFile, "utf8")); } catch { /* none */ }
        this.setState(rec, TASK_STATE.FAILED, `The review did not start: ${tail || "the process exited before its first event"}`);
      } else {
        this.refresh(rec);
      }
    });
    child.unref();
  }

  discoverReviewJob(rec) {
    if (rec.jobId || !rec.reviewOut) return;
    try {
      const first = fs.readFileSync(rec.reviewOut, "utf8").split(/\r?\n/).find((l) => l.trim());
      const job = first ? JSON.parse(first).job : null;
      if (typeof job === "string" && /^review-[A-Za-z0-9-]+$/.test(job)) {
        rec.jobId = job;
        this.save(rec);
      }
    } catch {
      /* not written yet */
    }
  }

  /**
   * ENG-19: a worker that died (a reboot, a kill) leaves its job `running` for ever. Its action says whether it is gone.
   * The first look after a start also compares the process's birth time; later looks are cheap and 3 s apart.
   */
  interrupted(rec) {
    const last = this.ownerChecks.get(rec.taskId);
    if (last !== undefined && Date.now() - last < 3_000) return false;
    this.ownerChecks.set(rec.taskId, Date.now());
    try {
      return new ActionQueue(rec.workspaceRoot).interrupted(rec.jobId, { probe: last === undefined });
    } catch {
      return false; // busy or unreadable: unknown is not interrupted
    }
  }

  readJob(rec) {
    if (!rec.jobId) return null;
    try {
      return readStoredJob(rec.workspaceRoot, rec.jobId);
    } catch {
      return null;
    }
  }

  /** Bring a record up to date with its job. Cheap (two small file reads); called by the service tick and on reads. */
  refresh(rec) {
    if (!rec || isTerminal(rec.state)) return rec;
    if (!rec.jobId && rec.started && rec.skill !== "rescue") this.discoverReviewJob(rec);
    if (rec.jobId && rec.cancelRequested && !rec.cancelSent) {
      this.cancelJob(rec).catch(() => {});
      return rec;
    }
    const job = this.readJob(rec);
    if (!job) return rec;
    const status = job.status;
    if (status === "running" && this.interrupted(rec)) {
      this.setState(rec, TASK_STATE.FAILED, INTERRUPTED_TEXT);
      return rec;
    }
    if (status === "queued") {
      if (rec.state !== TASK_STATE.SUBMITTED) this.setState(rec, TASK_STATE.SUBMITTED, "Queued");
      return rec;
    }
    if (status === "running") {
      rec.startedAt = job.startedAt ?? rec.startedAt ?? null;
      const question = readPendingQuestion(rec.workspaceRoot, rec.jobId);
      if (question) {
        const qid = question.id ?? question.at ?? question.question;
        if (rec.state !== TASK_STATE.INPUT_REQUIRED || rec.questionId !== qid) {
          rec.questionId = qid;
          rec.state = TASK_STATE.WORKING; // a new question is a new transition, even right after another
          this.setState(rec, TASK_STATE.INPUT_REQUIRED, questionText(question), [
            { data: { question: question.question, options: question.options ?? [], suggested: question.suggested ?? null, questionId: question.id ?? null }, mediaType: "application/json" }
          ]);
        }
        return rec;
      }
      const preview = readJobProgressPreview(job.logFile, 1).at(-1) ?? "";
      const text = [job.phase, preview].filter(Boolean).join(": ") || "Working";
      if (rec.state !== TASK_STATE.WORKING) this.setState(rec, TASK_STATE.WORKING, text);
      else rec.statusText = redactSecrets(text, this.env);
      return rec;
    }
    if (status === "completed" || status === "failed" || status === "cancelled") {
      rec.startedAt = job.startedAt ?? rec.startedAt ?? null;
      rec.artifacts = this.buildArtifacts(rec, job);
      const verdict = job.result?.verdict;
      const line = verdict && typeof verdict.done === "boolean" ? verdictLine(verdict) : "";
      if (status === "cancelled") this.setState(rec, TASK_STATE.CANCELED, "Cancelled");
      else if (status === "completed") this.setState(rec, TASK_STATE.COMPLETED, line || job.summary || "Completed");
      else this.setState(rec, TASK_STATE.FAILED, line || job.notDone || job.errorMessage || "Failed");
      return rec;
    }
    return rec;
  }

  buildArtifacts(rec, job) {
    const out = [];
    const rendered = typeof job.rendered === "string" ? job.rendered : "";
    if (rendered) {
      out.push({ artifactId: `${rec.taskId}-report`, name: "report", description: "The run's rendered result", parts: [textPart(redactSecrets(rendered, this.env).slice(0, MAX_REPORT))] });
    }
    const payload = job.result ?? {};
    const verdict = payload.verdict;
    if (verdict && typeof verdict.done === "boolean") {
      const changes = resultChanges(payload);
      const data = {
        done: verdict.done,
        reasons: (Array.isArray(verdict.reasons) ? verdict.reasons : []).map((r) => ({ code: String(r?.code ?? ""), text: redactSecrets(String(r?.text ?? ""), this.env) })),
        gate: verdict.gate ?? null,
        // ENG-43: the result records touchedFiles / diskChangedFiles and editsApplied; `changedFiles` and `edits` were
        // never fields of it, so 3.220.0 always sent null here.
        changedFiles: changes.files.slice(0, 500),
        edits: changes.edits,
        iterations: Number.isFinite(job.iterations) ? job.iterations : null,
        costUsdEst: Number.isFinite(payload.costUsdEst) ? payload.costUsdEst : null
      };
      out.push({ artifactId: `${rec.taskId}-verdict`, name: "verdict", description: "DONE / NOT DONE and the named reasons", parts: [{ data, mediaType: "application/json" }] });
    }
    return out;
  }

  /** A follow-up message: the answer to a pending question, steering for a running job, or more brief before start. */
  followUp(rec, message, text) {
    this.refresh(rec);
    if (isTerminal(rec.state)) throw new TaskError(-32004, `Task ${rec.taskId} is ${rec.state}; a terminal task takes no more messages.`);
    if (!String(text ?? "").trim()) throw new TaskError(-32602, "The message has no text to deliver.");
    this.addHistory(rec, { ...message, taskId: rec.taskId, contextId: rec.contextId });
    if (!rec.jobId) {
      // Not started yet: the message joins the brief the job will start with.
      rec.text = `${rec.text}\n\n${text}`;
      this.save(rec);
      return { delivered: "brief" };
    }
    const job = this.readJob(rec);
    if (!job || (job.status !== "queued" && job.status !== "running")) throw new TaskError(-32004, `Task ${rec.taskId}'s job is not running.`);
    const answering = rec.state === TASK_STATE.INPUT_REQUIRED;
    appendSteering(rec.workspaceRoot, rec.jobId, text);
    const shown = redactSecrets(text, this.env);
    appendLogLine(job.logFile, `${answering ? "Operator answer" : "Operator steering"} queued (A2A): ${shown.length > 300 ? `${shown.slice(0, 300)}…` : shown}`);
    this.save(rec);
    return { delivered: answering ? "answer" : "steering", questionId: answering ? rec.questionId : null };
  }

  async cancel(rec) {
    this.refresh(rec);
    if (isTerminal(rec.state)) throw new TaskError(-32002, `Task ${rec.taskId} is ${rec.state} and cannot be cancelled.`);
    if (!rec.started) {
      this.setState(rec, TASK_STATE.CANCELED, "Cancelled before it started");
      return rec;
    }
    if (!rec.jobId) {
      rec.cancelRequested = true;
      if (rec.skill !== "rescue" && pidAlive(rec.pid)) {
        try { terminateProcessTree(rec.pid); } catch { /* gone */ }
        this.setState(rec, TASK_STATE.CANCELED, "Cancelled while starting");
      } else {
        this.save(rec);
      }
      return rec;
    }
    await this.cancelJob(rec);
    return this.refresh(rec);
  }

  /** The existing verified cancel: the `cancel` command terminates the worker and writes the cancelled record. */
  async cancelJob(rec) {
    rec.cancelSent = true;
    this.save(rec);
    return runCompanionCli(["cancel", rec.jobId, "--cwd", rec.workspaceRoot, "--json"], { cwd: rec.workspaceRoot, env: this.env, spawnImpl: this.spawnImpl });
  }

  /** The A2A Task object (ProtoJSON: camelCase fields, enum strings, parts without `kind`). */
  view(rec, { historyLength, includeArtifacts = true } = {}) {
    const task = {
      id: rec.taskId,
      contextId: rec.contextId,
      status: {
        state: rec.state,
        ...(rec.statusMessage && rec.statusMessage.parts?.[0]?.text === rec.statusText
          ? { message: rec.statusMessage }
          : { message: { messageId: `${rec.taskId}-live`, role: "ROLE_AGENT", taskId: rec.taskId, contextId: rec.contextId, parts: [textPart(rec.statusText)] } }),
        timestamp: rec.statusAt
      },
      metadata: { reckon: { skill: rec.skill, jobId: rec.jobId, workspaceRoot: rec.workspaceRoot } }
    };
    if (includeArtifacts && Array.isArray(rec.artifacts) && rec.artifacts.length) task.artifacts = rec.artifacts;
    if (historyLength === undefined || historyLength === null) task.history = rec.history;
    else if (historyLength > 0) task.history = rec.history.slice(-historyLength);
    return task;
  }
}

export { pidAlive, COMPANION_SCRIPT };
