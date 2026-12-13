// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-a2a (D8): the local read API of `reckon serve` — status, jobs across workspaces, log slices, the events
// stream and metrics — plus cancel and steer through the same doors A2A uses. Every body leaves through the
// server's redacting writer; this module only shapes data.
import fs from "node:fs";
import path from "node:path";

import { resolveStateRoot } from "./state.mjs";
import { enrichJob, readStoredJob, sortJobsNewestFirst } from "./job-control.mjs";
import { appendSteering, readPendingQuestion } from "./inbox.mjs";
import { appendLogLine } from "./tracked-jobs.mjs";
import { readCostLedgerView } from "./cost.mjs";
import { redactSecrets } from "./redact.mjs";
import { describeOutcome, describeTask } from "./serve-describe.mjs";
import { isAllowedRoot } from "./serve-workspaces.mjs";
import { isTerminal, runCompanionCli } from "./serve-tasks.mjs";

const LOG_SLICE = 256 * 1024;
const JOB_ID_RE = /^(?:task|review|job)-[A-Za-z0-9-]{1,80}$/;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Every workspace state directory under the state root: its jobs index and the workspace root its jobs name. */
export function listStateDirs(stateRoot = resolveStateRoot()) {
  let names = [];
  try {
    names = fs.readdirSync(stateRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== "serve").map((d) => d.name);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const file = path.join(stateRoot, name, "state.json");
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const jobs = Array.isArray(parsed?.jobs) ? parsed.jobs : [];
      const root = jobs.find((j) => typeof j?.workspaceRoot === "string")?.workspaceRoot ?? null;
      out.push({ dir: name, workspaceRoot: root, jobs });
    } catch {
      /* no index, or a torn one: nothing to list */
    }
  }
  return out;
}

function findJob(ctx, jobId) {
  if (typeof jobId !== "string" || !JOB_ID_RE.test(jobId)) throw new ApiError(404, "No such job");
  for (const entry of listStateDirs(ctx.stateRoot)) {
    const indexed = entry.jobs.find((j) => j?.id === jobId);
    if (!indexed) continue;
    const root = indexed.workspaceRoot ?? entry.workspaceRoot;
    let stored = null;
    try {
      stored = root ? readStoredJob(root, jobId) : null;
    } catch {
      stored = null;
    }
    return { workspaceRoot: root, job: { ...indexed, ...(stored ?? {}) } };
  }
  throw new ApiError(404, "No such job");
}

function publicJob(job, workspaceRoot, ctx, { full = false } = {}) {
  // A full job carries its stored record (findJob merges it over the index row); a list row is the index row alone.
  const enriched = enrichJob(job, { workspaceRoot });
  const rec = ctx.store.byJobId(job.id);
  const base = {
    id: enriched.id,
    kind: enriched.kind ?? null,
    kindLabel: enriched.kindLabel ?? null,
    title: enriched.title ?? null,
    summary: enriched.summary ?? null,
    status: enriched.status ?? null,
    phase: enriched.phase ?? null,
    workspaceRoot,
    allowed: isAllowedRoot(ctx.allow, workspaceRoot),
    origin: rec ? "a2a" : "local",
    client: rec?.client?.name ?? null,
    taskId: rec?.taskId ?? null,
    createdAt: enriched.createdAt ?? null,
    startedAt: enriched.startedAt ?? null,
    completedAt: enriched.completedAt ?? null,
    updatedAt: enriched.updatedAt ?? null,
    elapsed: enriched.elapsed ?? null,
    duration: enriched.duration ?? null,
    notDone: enriched.notDone ?? null,
    counters: enriched.counters ?? null,
    totalTokens: enriched.totalTokens ?? null,
    pendingQuestion: enriched.pendingQuestion ?? null,
    steeringPending: enriched.steeringPending ?? 0,
    progressPreview: enriched.progressPreview ?? [],
    // ENG-43: what the job was asked and, once it ended, what came of it — for the list, the job page and the tray.
    brief: describeTask(job, rec, { env: ctx.env, full, stored: full }),
    outcome: describeOutcome(job, { env: ctx.env, full, stored: full })
  };
  if (!full) return base;
  return {
    ...base,
    verdict: job.result?.verdict ?? null,
    stopReason: job.result?.stopReason ?? null,
    iterations: job.iterations ?? null,
    errorMessage: job.errorMessage ?? null,
    rendered: typeof job.rendered === "string" ? job.rendered : null,
    task: rec ? ctx.store.view(rec, { historyLength: 20 }) : null
  };
}

export function apiStatus(ctx) {
  const recs = ctx.store.all().filter((r) => !isTerminal(r.state));
  return {
    v: 1,
    version: ctx.version,
    pid: process.pid,
    port: ctx.port,
    startedAt: ctx.startedAt,
    workspaces: ctx.allow.map((w) => w.root),
    bind: ctx.bind ?? [],
    paused: ctx.store.paused,
    queue: { submitted: recs.filter((r) => !r.started).length, running: recs.filter((r) => r.started).length }
  };
}

export function apiJobs(ctx, query) {
  const limit = Math.min(Math.max(Number.parseInt(query.get("limit") ?? "100", 10) || 100, 1), 500);
  const want = query.get("workspace");
  const rows = [];
  for (const entry of listStateDirs(ctx.stateRoot)) {
    for (const job of entry.jobs) {
      if (!job || typeof job.id !== "string") continue;
      const root = job.workspaceRoot ?? entry.workspaceRoot;
      if (want && root !== want) continue;
      rows.push(publicJob(job, root, ctx));
    }
  }
  return { jobs: sortJobsNewestFirst(rows).slice(0, limit) };
}

export function apiJob(ctx, jobId) {
  const { workspaceRoot, job } = findJob(ctx, jobId);
  return publicJob(job, workspaceRoot, ctx, { full: true });
}

/** A byte slice of the job log; `next` is where the following slice starts (never inside a line it returned). */
export function apiJobLog(ctx, jobId, query) {
  const { job } = findJob(ctx, jobId);
  const from = Number.parseInt(query.get("from") ?? "0", 10);
  if (!Number.isInteger(from) || from < 0) throw new ApiError(400, "from must be a non-negative byte offset");
  const file = job.logFile;
  if (!file || !fs.existsSync(file)) return { from, next: from, size: 0, text: "" };
  const size = fs.statSync(file).size;
  if (from >= size) return { from, next: from, size, text: "" };
  const length = Math.min(LOG_SLICE, size - from);
  const buf = Buffer.alloc(length);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buf, 0, length, from);
  } finally {
    fs.closeSync(fd);
  }
  // A full slice ends at its last newline, so the next one starts on a line (and never inside a UTF-8 sequence).
  let used = length;
  if (from + length < size) {
    const nl = buf.lastIndexOf(0x0a);
    if (nl >= 0) used = nl + 1;
  }
  return { from, next: from + used, size, text: redactSecrets(buf.subarray(0, used).toString("utf8"), ctx.env) };
}

/** The job's events file, from seq `from`, as an async iterable of lines; ends after run.finished. */
export async function* jobEventLines(ctx, jobId, { from = 0, signal, pollMs = 300 } = {}) {
  const { workspaceRoot, job } = findJob(ctx, jobId);
  const file = typeof job.logFile === "string" ? job.logFile.replace(/\.log$/, ".events.ndjson") : null;
  let offset = 0;
  let pending = "";
  const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); signal?.addEventListener?.("abort", () => { clearTimeout(t); resolve(); }, { once: true }); });
  while (!signal?.aborted) {
    let chunk = "";
    if (file && fs.existsSync(file)) {
      const size = fs.statSync(file).size;
      if (size > offset) {
        const buf = Buffer.alloc(size - offset);
        const fd = fs.openSync(file, "r");
        try { fs.readSync(fd, buf, 0, buf.length, offset); } finally { fs.closeSync(fd); }
        offset = size;
        chunk = buf.toString("utf8");
      }
    }
    pending += chunk;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!Number.isInteger(event?.seq) || event.seq < from) continue;
      yield line;
      if (event.type === "run.finished") return;
    }
    // A job that ended without a run.finished line (events off, or an old record) ends the stream too.
    let current = null;
    try { current = readStoredJob(workspaceRoot, jobId); } catch { current = null; }
    if (current && !["queued", "running"].includes(current.status) && !chunk) return;
    await sleep(pollMs);
  }
}

/** A comparison key for a workspace path: resolved, real where it exists, case-folded on Windows. */
export function workspaceKey(root) {
  let resolved = path.resolve(String(root ?? ""));
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    /* a removed workspace keeps its lexical key */
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function median(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Metrics for the last `days` UTC days (D8). Cost comes from the ledger's per-day view and is "known" only when every
 * day in the window is fully priced; an unpriced or partly priced day makes it "partial" (with the known amount) or
 * "unknown" — an unpriced run is never added as $0.
 */
export function apiMetrics(ctx, query, { now = new Date() } = {}) {
  const days = Number.parseInt(query.get("days") ?? "7", 10);
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new ApiError(400, "days must be 1 to 90");
  const cutoffMs = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`) - (days - 1) * 86_400_000;
  // One row per workspace however its path is spelled: the allow-list holds the realpath, while a job records git's
  // toplevel (forward slashes on Windows). Keyed by string, one ledger was counted twice and the total doubled.
  const groups = new Map();
  const group = (root) => {
    const key = workspaceKey(root);
    if (!groups.has(key)) groups.set(key, { root, jobs: [] });
    return groups.get(key);
  };
  for (const w of ctx.allow) group(w.root);
  for (const entry of listStateDirs(ctx.stateRoot)) {
    for (const job of entry.jobs) {
      const root = job?.workspaceRoot ?? entry.workspaceRoot;
      if (!root) continue;
      group(root).jobs.push(job);
    }
  }
  const perWorkspace = [];
  for (const { root, jobs } of groups.values()) {
    const inWindow = jobs.filter((j) => Date.parse(j.completedAt ?? j.updatedAt ?? j.createdAt ?? "") >= cutoffMs);
    const verdicts = { done: 0, notDone: 0, partial: 0, cancelled: 0, running: 0 };
    let tokens = 0;
    let tokensKnown = 0;
    let cacheHit = 0;
    let cachePrompt = 0;
    const durations = [];
    for (const j of inWindow) {
      if (j.status === "completed") verdicts.done += 1;
      else if (j.status === "cancelled") verdicts.cancelled += 1;
      else if (j.status === "failed") {
        if (/partial/i.test(String(j.notDone ?? ""))) verdicts.partial += 1;
        else verdicts.notDone += 1;
      } else verdicts.running += 1;
      if (Number.isFinite(j.totalTokens)) { tokens += j.totalTokens; tokensKnown += 1; }
      const started = Date.parse(j.startedAt ?? "");
      const ended = Date.parse(j.completedAt ?? "");
      if (Number.isFinite(started) && Number.isFinite(ended) && ended >= started) durations.push(ended - started);
      let usage = null;
      try { usage = readStoredJob(root, j.id)?.result?.usage ?? null; } catch { usage = null; }
      if (usage && Number.isFinite(usage.prompt_cache_hit_tokens) && Number.isFinite(usage.prompt_tokens)) {
        cacheHit += usage.prompt_cache_hit_tokens;
        cachePrompt += usage.prompt_tokens;
      }
    }
    const finished = inWindow.filter((j) => ["completed", "failed", "cancelled"].includes(j.status)).length;
    const cost = workspaceCost(root, cutoffMs, finished, now);
    perWorkspace.push({
      workspaceRoot: root,
      allowed: isAllowedRoot(ctx.allow, root),
      runs: inWindow.length,
      verdicts,
      tokens: tokensKnown ? tokens : null,
      cacheHitTokens: cachePrompt ? cacheHit : null,
      cacheHitRatio: cachePrompt ? cacheHit / cachePrompt : null,
      medianRunMs: median(durations),
      cost
    });
  }
  return { days, from: new Date(cutoffMs).toISOString().slice(0, 10), workspaces: perWorkspace, total: totalOf(perWorkspace) };
}

function workspaceCost(root, cutoffMs, finishedRuns, now) {
  let view;
  try {
    view = readCostLedgerView(root, { now });
  } catch {
    view = { status: "unavailable", reason: "unreadable", days: [] };
  }
  if (view.status !== "available") {
    // No ledger and no finished runs is an empty period; a ledger we cannot read beside finished runs is unknown.
    if (view.reason === "missing" && finishedRuns === 0) return { status: "known", knownUsd: 0, unpricedRuns: 0, note: "no runs" };
    return { status: "unknown", knownUsd: null, unpricedRuns: null, note: `ledger ${view.reason ?? "unavailable"}` };
  }
  const rows = view.days.filter((d) => Date.parse(`${d.date}T00:00:00Z`) >= cutoffMs);
  let known = 0;
  let unpriced = 0;
  let incomplete = false;
  for (const d of rows) {
    if (d.status !== "known") incomplete = true;
    if (Number.isFinite(d.known_cost_usd)) known += d.known_cost_usd;
    else incomplete = true;
    if (Number.isFinite(d.unpriced_runs)) unpriced += d.unpriced_runs;
  }
  if (!incomplete) return { status: "known", knownUsd: known, unpricedRuns: 0 };
  return known > 0 ? { status: "partial", knownUsd: known, unpricedRuns: unpriced } : { status: "unknown", knownUsd: null, unpricedRuns: unpriced };
}

function totalOf(rows) {
  const verdicts = { done: 0, notDone: 0, partial: 0, cancelled: 0, running: 0 };
  let runs = 0;
  let known = 0;
  let unpriced = 0;
  let status = "known";
  for (const r of rows) {
    runs += r.runs;
    for (const k of Object.keys(verdicts)) verdicts[k] += r.verdicts[k];
    if (r.cost.status !== "known") status = "incomplete";
    if (Number.isFinite(r.cost.knownUsd)) known += r.cost.knownUsd;
    if (Number.isFinite(r.cost.unpricedRuns)) unpriced += r.cost.unpricedRuns;
  }
  const cost = status === "known" ? { status: "known", knownUsd: known, unpricedRuns: 0 } : known > 0 ? { status: "partial", knownUsd: known, unpricedRuns: unpriced } : { status: "unknown", knownUsd: null, unpricedRuns: unpriced };
  return { runs, verdicts, cost };
}

function actionable(ctx, jobId) {
  const { workspaceRoot, job } = findJob(ctx, jobId);
  if (!isAllowedRoot(ctx.allow, workspaceRoot)) throw new ApiError(403, "This job's workspace is not in the service's allow-list");
  return { workspaceRoot, job };
}

export async function apiCancel(ctx, jobId) {
  const { workspaceRoot, job } = actionable(ctx, jobId);
  const rec = ctx.store.byJobId(jobId);
  if (rec) {
    if (isTerminal(ctx.store.refresh(rec).state)) throw new ApiError(409, "The job is not running");
    await ctx.store.cancel(rec);
    return { jobId, status: "cancelled", taskId: rec.taskId };
  }
  if (job.status !== "queued" && job.status !== "running") throw new ApiError(409, "The job is not running");
  const r = await runCompanionCli(["cancel", jobId, "--cwd", workspaceRoot, "--json"], { cwd: workspaceRoot, env: ctx.env });
  if (r.status !== 0) throw new ApiError(409, redactSecrets(r.stderr.trim().split(/\r?\n/).at(-1) ?? "cancel failed", ctx.env));
  return { jobId, status: "cancelled" };
}

export function apiSteer(ctx, jobId, body) {
  const { workspaceRoot, job } = actionable(ctx, jobId);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) throw new ApiError(400, "text is required");
  if (text.length > 8000) throw new ApiError(400, "text is longer than 8000 characters");
  if (job.status !== "queued" && job.status !== "running") throw new ApiError(409, "The job is not running");
  const { pending } = appendSteering(workspaceRoot, jobId, text);
  const shown = redactSecrets(text, ctx.env);
  appendLogLine(job.logFile, `Operator steering queued (dashboard): ${shown.length > 300 ? `${shown.slice(0, 300)}…` : shown}`);
  return { jobId, pending };
}

const DAY_MS = 86_400_000;

/**
 * What needs the operator (serve-dashboard-tray): questions runs are waiting on, failures of the last 24 hours, and
 * the runs that ended in that window (the tray announces each of those once). Cheap enough to poll every 5 s.
 */
export function apiAttention(ctx, { now = Date.now() } = {}) {
  const questions = [];
  const failures = [];
  const recent = [];
  for (const entry of listStateDirs(ctx.stateRoot)) {
    for (const job of entry.jobs) {
      if (!job || typeof job.id !== "string") continue;
      const root = job.workspaceRoot ?? entry.workspaceRoot;
      const rec = ctx.store.byJobId(job.id);
      const base = { jobId: job.id, taskId: rec?.taskId ?? null, title: job.title ?? null, brief: describeTask(job, rec, { env: ctx.env }).text, workspaceRoot: root, allowed: isAllowedRoot(ctx.allow, root) };
      if (job.status === "running" && root) {
        let q = null;
        try { q = readPendingQuestion(root, job.id); } catch { q = null; }
        if (q) questions.push({ ...base, question: q.question, options: q.options ?? [], suggested: q.suggested ?? null, questionId: q.id ?? null, at: q.at ?? null });
      }
      const ended = Date.parse(job.completedAt ?? "");
      if (["completed", "failed", "cancelled"].includes(job.status) && Number.isFinite(ended) && now - ended <= DAY_MS) {
        const row = { ...base, status: job.status, completedAt: job.completedAt, notDone: job.notDone ?? null, outcome: describeOutcome(job, { env: ctx.env })?.headline ?? null };
        recent.push(row);
        if (job.status === "failed") failures.push(row);
      }
    }
  }
  const newest = (a, b) => String(b.completedAt ?? b.at ?? "").localeCompare(String(a.completedAt ?? a.at ?? ""));
  return {
    paused: ctx.store.paused,
    running: ctx.store.all().filter((r) => r.started && !isTerminal(r.state)).length,
    questions: questions.sort(newest),
    failures: failures.sort(newest).slice(0, 50),
    recent: recent.sort(newest).slice(0, 50)
  };
}

/** Runs grouped by A2A context (the service's tasks) and by Reckon thread (resume chains of local and service jobs). */
export function apiSessions(ctx) {
  const contexts = new Map();
  for (const rec of ctx.store.all()) {
    const row = contexts.get(rec.contextId) ?? { contextId: rec.contextId, tasks: [] };
    row.tasks.push({ taskId: rec.taskId, state: rec.state, skill: rec.skill, jobId: rec.jobId, workspaceRoot: rec.workspaceRoot, createdAt: rec.createdAt, statusAt: rec.statusAt });
    contexts.set(rec.contextId, row);
  }
  const threads = new Map();
  for (const entry of listStateDirs(ctx.stateRoot)) {
    for (const job of entry.jobs) {
      if (!job || typeof job.threadId !== "string" || !job.threadId) continue;
      const root = job.workspaceRoot ?? entry.workspaceRoot;
      const key = `${root}|${job.threadId}`;
      const row = threads.get(key) ?? { threadId: job.threadId, workspaceRoot: root, jobs: [] };
      row.jobs.push({ id: job.id, status: job.status, title: job.title ?? null, createdAt: job.createdAt ?? null, completedAt: job.completedAt ?? null, origin: ctx.store.byJobId(job.id) ? "a2a" : "local" });
      threads.set(key, row);
    }
  }
  const order = (list, at) => list.sort((a, b) => String(a[at] ?? "").localeCompare(String(b[at] ?? "")));
  const contextRows = [...contexts.values()].map((c) => {
    order(c.tasks, "createdAt");
    const last = c.tasks.at(-1);
    return { ...c, latestState: last?.state ?? null, updatedAt: c.tasks.map((t) => t.statusAt).sort().at(-1) ?? null };
  });
  const threadRows = [...threads.values()].map((t) => {
    order(t.jobs, "createdAt");
    const last = t.jobs.at(-1);
    return { ...t, latestStatus: last?.status ?? null, updatedAt: last?.completedAt ?? last?.createdAt ?? null };
  });
  const newest = (a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""));
  return { contexts: contextRows.sort(newest), threads: threadRows.sort(newest) };
}
