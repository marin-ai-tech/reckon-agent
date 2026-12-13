// SPDX-License-Identifier: AGPL-3.0-or-later
// v-next (pet-insights, PET-1, `docs/BACKLOG.md`, operator request 2026-10-21): tips drawn from the project's own
// recorded history. The pet only ever reported the CURRENT run, while the gate ledger, the job records, the fix
// history and project memory already held evidence. This module turns that evidence into findings an operator can
// inspect - and nothing more: collection is keyless, makes no model or network request and writes nothing; a
// source without enough provenance is reported unavailable instead of being generalised; thin evidence produces no
// tip. Model wording (`--rewrite`) is a separate, explicit, single request that can never replace the evidence.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { looksLikeFixCommit } from "./fix-history.mjs";
import { resolveStateDir } from "./state.mjs";
import { resolveWorkspaceRoot } from "./workspace.mjs";
import { redactSecrets } from "./redact.mjs";
import { gitSpawnSync } from "./process.mjs";

export const INSIGHTS_VERSION = 1;

/** Collection limits (design.md "Collection and fact model"). */
export const INSIGHT_LIMITS = Object.freeze({
  recordBytes: 1024 * 1024, // one record / file
  records: 200, // recent job records read
  commits: 200, // recent git commits read
  aggregateBytes: 8 * 1024 * 1024, // all sources together
  gitTimeoutMs: 5000,
  maxFindingsPerKind: 3,
  maxCommitFilesForCochange: 50,
  staleDays: 90
});

/** Detector floors (design.md "Initial floors"); a detector below its floor emits nothing. */
export const INSIGHT_FLOORS = Object.freeze({
  stopHoldMin: 3, // the same stop/hold in at least 3 ...
  stopHoldWindow: 5, // ... of the last 5 completed jobs
  slowGateMs: 120_000,
  slowGateSamples: 3,
  fixedFileFixes: 3,
  fixedFileDays: 14,
  lessonHits: 3,
  cochangeCommits: 3,
  cochangeShare: 0.6,
  cochangeSample: 5,
  largeCommitFiles: 10
});

const DAY_MS = 24 * 60 * 60 * 1000;
const KIND_RANK = Object.freeze({
  "recurring-stop": 0,
  "slow-gate": 1,
  "fixed-file": 2,
  "memory-lesson": 3,
  "co-change": 4,
  "large-commit-no-tests": 5
});
const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const TEST_PATH_RE = /(?:^|\/)(?:tests?|__tests__|spec|specs)\/|[._-](?:test|spec)\.[A-Za-z0-9]+$|Test\.java$|_test\.(?:go|py)$/;

/** Stable finding id: kind + canonical target identity; never a timestamp, model prose or storage order. */
export function findingId(kind, target) {
  const hash = createHash("sha256").update(`${kind}\u0000${target}`).digest("hex").slice(0, 16);
  return `${kind}-${hash}`;
}

function isInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * A byte budget shared by every source of one collection: a record above `recordBytes`, a symlink, or a path whose
 * real location leaves its trusted root is never read. Pure reads - no mkdir, no healing loader, no writer.
 */
export function createReader(limits = INSIGHT_LIMITS) {
  let used = 0;
  let truncated = false;
  return {
    get usedBytes() {
      return used;
    },
    get truncated() {
      return truncated;
    },
    /** What is left of the aggregate budget for every other channel (git stdout and stderr). */
    get remainingBytes() {
      return Math.max(0, limits.aggregateBytes - used);
    },
    /** Charge bytes another channel consumed against the SAME budget; false (and truncated) when they exceed it. */
    charge(bytes) {
      if (used + bytes > limits.aggregateBytes) {
        used = limits.aggregateBytes;
        truncated = true;
        return false;
      }
      used += bytes;
      return true;
    },
    markTruncated() {
      truncated = true;
    },
    read(root, filePath) {
      let realRoot;
      try {
        realRoot = fs.realpathSync.native(root);
      } catch {
        return { ok: false, reason: "missing" };
      }
      const abs = path.resolve(root, filePath);
      if (!isInside(path.resolve(root), abs)) return { ok: false, reason: "outside-root" };
      let st;
      try {
        st = fs.lstatSync(abs);
      } catch {
        return { ok: false, reason: "missing" };
      }
      if (st.isSymbolicLink()) return { ok: false, reason: "symlink" };
      if (!st.isFile()) return { ok: false, reason: "not-a-file" };
      let real;
      try {
        real = fs.realpathSync.native(abs);
      } catch {
        return { ok: false, reason: "missing" };
      }
      if (!isInside(realRoot, real)) return { ok: false, reason: "outside-root" };
      if (st.size > limits.recordBytes) return { ok: false, reason: "oversized" };
      if (used + st.size > limits.aggregateBytes) {
        truncated = true;
        return { ok: false, reason: "aggregate-limit" };
      }
      let text;
      try {
        text = fs.readFileSync(real, "utf8");
      } catch {
        return { ok: false, reason: "unreadable" };
      }
      used += Buffer.byteLength(text);
      return { ok: true, text };
    }
  };
}

function parseJson(result) {
  if (!result.ok) return { ok: false, reason: result.reason };
  try {
    return { ok: true, value: JSON.parse(result.text) };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}

// ---- source adapters -------------------------------------------------------------------------------------------

/**
 * Completed job records from the engine's own state (state.json index + jobs/<id>.json written by runTrackedJob).
 * The record is authoritative: `result.stopReason`, `result.reliability.holdCounts`, and the saved report (`rendered`,
 * `notDone`) come from it. A finished job whose record is unusable is returned in `fallback` so the events adapter
 * can supply its run.finished instead - one entry per job id, never both.
 */
export function collectJobs(stateDir, reader, limits = INSIGHT_LIMITS) {
  const index = parseJson(reader.read(stateDir, "state.json"));
  if (!index.ok) {
    return {
      source: { name: "jobs", status: "unavailable", reason: index.reason },
      reports: { name: "reports", status: "unavailable", reason: "no-job-index" },
      jobs: [],
      fallback: []
    };
  }
  const all = Array.isArray(index.value?.jobs) ? index.value.jobs : [];
  const finished = all
    .filter((j) => j && SAFE_ID_RE.test(String(j.id ?? "")) && (j.status === "completed" || j.status === "failed") && j.completedAt)
    .sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)) || String(a.id).localeCompare(String(b.id)))
    .slice(0, limits.records);
  const jobs = [];
  const problems = [];
  const fallback = [];
  let reports = 0;
  let notDone = 0;
  for (const j of finished) {
    // A jobs-directory junction must not redefine the selected project's trusted state root.
    const rec = parseJson(reader.read(stateDir, path.join("jobs", `${j.id}.json`)));
    if (!rec.ok) {
      problems.push(`${j.id}:${rec.reason}`);
      fallback.push({ id: j.id, completedAt: String(j.completedAt), status: j.status });
      continue;
    }
    const result = rec.value?.result && typeof rec.value.result === "object" ? rec.value.result : {};
    const holdCounts = result.reliability?.holdCounts && typeof result.reliability.holdCounts === "object" ? result.reliability.holdCounts : {};
    // the saved report is the record's own `rendered` text and `notDone` reason; it is counted, never parsed for code
    if (typeof rec.value?.rendered === "string" && rec.value.rendered) reports += 1;
    if (typeof rec.value?.notDone === "string" && rec.value.notDone) notDone += 1;
    jobs.push({
      id: j.id,
      completedAt: String(j.completedAt),
      status: j.status,
      provenance: "record",
      stopReason: typeof result.stopReason === "string" ? result.stopReason : null,
      holds: Object.keys(holdCounts).filter((k) => Number(holdCounts[k]) > 0).sort()
    });
  }
  const status = jobs.length === 0 ? (finished.length ? "partial" : "available") : problems.length ? "partial" : "available";
  return {
    source: { name: "jobs", status, records: jobs.length, ...(problems.length ? { skipped: problems.slice(0, 10) } : {}) },
    reports: jobs.length
      ? { name: "reports", status: "available", records: reports, notDone, provenance: "jobs/<id>.json rendered + notDone" }
      : { name: "reports", status: "unavailable", reason: finished.length ? "no-readable-record" : "no-finished-jobs" },
    jobs,
    fallback
  };
}

/** Parse one `jobs/<id>.events.ndjson` (createEventWriter: `{ v, seq, at, job, type, ... }`); lines of other jobs are ignored. */
export function parseJobEvents(text, jobId) {
  let events = 0;
  let finished = null;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== "object" || typeof ev.type !== "string" || String(ev.job ?? "") !== jobId) continue;
    events += 1;
    if (ev.type === "run.finished") finished = ev;
  }
  return { events, finished };
}

/**
 * The typed event stream of each finished job (`jobs/<id>.events.ndjson`, written by createEventWriter; run.finished
 * carries `status`, `exit_status`, `stop_reason`, `verdict { done, reasons }`, `coverage { events, log_events }`).
 * Read after every other source, inside the same budget and containment; only the job ids from the state index are
 * opened, never a path named inside a record. A job whose record was read keeps the record's facts (no double count);
 * a job whose record was unusable is filled from its run.finished (`provenance: "events"`, no hold data).
 */
export function collectJobEvents(stateDir, reader, finishedIds, fallback = []) {
  const fallbackById = new Map(fallback.map((f) => [f.id, f]));
  const jobs = [];
  const skipped = [];
  let withEvents = 0;
  let runFinished = 0;
  let notDone = 0;
  const coverage = { events: 0, log_events: 0 };
  for (const id of finishedIds) {
    const res = reader.read(stateDir, path.join("jobs", `${id}.events.ndjson`));
    if (!res.ok) {
      if (res.reason !== "missing") skipped.push(`${id}:${res.reason}`);
      continue;
    }
    const parsed = parseJobEvents(res.text, id);
    if (parsed.events === 0) continue;
    withEvents += 1;
    const fin = parsed.finished;
    if (!fin) continue;
    runFinished += 1;
    if (Number.isFinite(fin.coverage?.events)) coverage.events += fin.coverage.events;
    if (Number.isFinite(fin.coverage?.log_events)) coverage.log_events += fin.coverage.log_events;
    if (fin.verdict && fin.verdict.done === false) notDone += 1;
    const fb = fallbackById.get(id);
    if (fb) {
      jobs.push({ ...fb, provenance: "events", stopReason: typeof fin.stop_reason === "string" ? fin.stop_reason : null, holds: [] });
    }
  }
  if (withEvents === 0) {
    return {
      source: { name: "events", status: "unavailable", reason: skipped.length ? "unreadable" : "missing", ...(skipped.length ? { skipped: skipped.slice(0, 10) } : {}) },
      jobs
    };
  }
  return {
    source: {
      name: "events",
      status: skipped.length || reader.truncated ? "partial" : "available",
      records: withEvents,
      runFinished,
      notDone,
      coverage,
      fallbackJobs: jobs.length,
      ...(skipped.length ? { skipped: skipped.slice(0, 10) } : {})
    },
    jobs
  };
}

/** The gate ledger `recordGateSteps` writes: `{ steps: { [command]: { lastMs, lastPassed, lastGreenMs, samples, updatedAt } } }`. */
export function collectGateLedger(stateDir, reader) {
  const led = parseJson(reader.read(stateDir, "gate-ledger.json"));
  if (!led.ok) return { source: { name: "gate-ledger", status: "unavailable", reason: led.reason }, steps: {} };
  const steps = led.value && typeof led.value.steps === "object" && led.value.steps ? led.value.steps : null;
  if (!steps) return { source: { name: "gate-ledger", status: "unavailable", reason: "malformed" }, steps: {} };
  return { source: { name: "gate-ledger", status: "available", records: Object.keys(steps).length }, steps };
}

/** Project memory lessons (`<workspace>/.reckon/memory.json`), read raw - never through the healing loader. */
export function collectMemory(workspaceRoot, reader) {
  const mem = parseJson(reader.read(workspaceRoot, path.join(".reckon", "memory.json")));
  if (!mem.ok) return { source: { name: "memory", status: "unavailable", reason: mem.reason }, lessons: [] };
  const lessons = Array.isArray(mem.value?.lessons) ? mem.value.lessons.filter((l) => l && typeof l.text === "string") : [];
  return { source: { name: "memory", status: "available", records: lessons.length }, lessons };
}

function asBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  return Buffer.from(value == null ? "" : String(value), "utf8");
}

/**
 * Recent git history of the workspace, bounded by commits, a 5 s timeout and the SAME aggregate budget as every file
 * source: git's stdout AND stderr are charged against what the reader has left (the process gets only that much
 * buffer), each commit record is held to `recordBytes`, and at most `commits` records are kept. A truncated output
 * keeps only its complete records and says `partial`.
 */
export function collectGit(workspaceRoot, limits = INSIGHT_LIMITS, { spawn = (_git, args, options) => gitSpawnSync(args, options), reader = createReader(limits) } = {}) {
  const budget = reader.remainingBytes;
  if (budget <= 0) {
    reader.markTruncated();
    return { source: { name: "git", status: "unavailable", reason: "aggregate-limit" }, commits: [] };
  }
  const res = spawn(
    "git",
    ["log", `-n${limits.commits}`, "--no-merges", "--name-only", "--pretty=format:%x01%H%x02%ct%x02%s", "--", "."],
    { cwd: workspaceRoot, encoding: "buffer", timeout: limits.gitTimeoutMs, maxBuffer: budget, windowsHide: true }
  );
  const stdout = asBuffer(res.stdout);
  const stderr = asBuffer(res.stderr);
  const overflow = res.error?.code === "ENOBUFS" || stdout.length + stderr.length > budget;
  if (overflow) {
    reader.charge(budget + 1); // the whole remainder is spent; marks the collection truncated
  } else {
    reader.charge(stdout.length + stderr.length);
  }
  if (res.error && res.error.code !== "ENOBUFS") {
    const reason = res.error.code === "ETIMEDOUT" ? "timeout" : "no-history";
    return { source: { name: "git", status: "unavailable", reason }, commits: [] };
  }
  if (!overflow && res.status !== 0) {
    return { source: { name: "git", status: "unavailable", reason: "no-history" }, commits: [] };
  }
  // only the stdout bytes the budget still covers after stderr; a cut record (the last one) is dropped
  const usable = overflow ? stdout.subarray(0, Math.max(0, budget - stderr.length)) : stdout;
  const blocks = usable.toString("utf8").split("\u0001");
  if (overflow) blocks.pop();
  const commits = [];
  let oversized = 0;
  let capped = false;
  for (const block of blocks) {
    if (!block.trim()) continue;
    if (commits.length >= limits.commits) {
      capped = true;
      break;
    }
    if (Buffer.byteLength(block) > limits.recordBytes) {
      oversized += 1;
      continue;
    }
    const [header, ...rest] = block.split("\n");
    const [sha, tsRaw, subject = ""] = header.split("\u0002");
    const ts = Number.parseInt(tsRaw, 10);
    if (!/^[0-9a-f]{7,64}$/.test(String(sha)) || !Number.isFinite(ts)) continue;
    const files = [...new Set(rest.map((l) => l.trim().replace(/\\/g, "/")).filter(Boolean))].sort();
    commits.push({ sha, at: ts * 1000, subject, fix: looksLikeFixCommit(subject), files });
  }
  if (overflow && commits.length === 0) {
    return { source: { name: "git", status: "unavailable", reason: "aggregate-limit" }, commits: [] };
  }
  const partial = overflow || oversized > 0 || capped;
  return {
    source: {
      name: "git",
      status: partial ? "partial" : "available",
      records: commits.length,
      ...(overflow ? { reason: "aggregate-limit" } : {}),
      ...(oversized ? { oversized } : {}),
      ...(capped ? { capped: limits.commits } : {})
    },
    commits
  };
}

/**
 * The shared IDE host log (`~/.reckon/logs/ide-host.log`, HostLog: `time LEVEL source: text`) carries no workspace
 * identity, so no line can be attributed to the selected project; it is reported unavailable and never read.
 */
export function describeHostLog(home = os.homedir()) {
  const file = path.join(home, ".reckon", "logs", "ide-host.log");
  const exists = fs.existsSync(file);
  return { name: "host-log", status: "unavailable", reason: exists ? "no-workspace-attribution" : "missing" };
}

/** Budget: the usage ledger records tokens and estimated prices, never a balance; no balance API is queried. */
export function describeBudget() {
  return { name: "budget", status: "unavailable", reason: "no-local-balance" };
}

// ---- detectors -------------------------------------------------------------------------------------------------

export function detectRecurringStops(jobs, floors = INSIGHT_FLOORS) {
  const window = [...jobs].sort((a, b) => b.completedAt.localeCompare(a.completedAt)).slice(0, floors.stopHoldWindow);
  if (window.length < floors.stopHoldMin) return [];
  const byReason = new Map();
  for (const job of window) {
    const reasons = new Set(job.holds.map((h) => `hold:${h}`));
    if (job.stopReason && job.stopReason !== "finished") reasons.add(`stop:${job.stopReason}`);
    for (const r of reasons) byReason.set(r, [...(byReason.get(r) ?? []), job.id]);
  }
  const out = [];
  const fromEvents = new Set(window.filter((j) => j.provenance === "events").map((j) => j.id));
  for (const [reason, ids] of byReason) {
    if (ids.length < floors.stopHoldMin) continue;
    const viaEvents = ids.filter((id) => fromEvents.has(id));
    const label = reason.replace(/^hold:/, "finish hold ").replace(/^stop:/, "stop reason ");
    out.push({
      id: findingId("recurring-stop", reason),
      kind: "recurring-stop",
      strength: ids.length,
      text: `${label} occurred in ${ids.length} of the last ${window.length} completed jobs.`,
      task: `Review why ${label} keeps recurring and address its cause in the task brief or gate.`,
      evidence: { source: "jobs", reason, count: ids.length, window: window.length, jobs: ids, ...(viaEvents.length ? { fromRunFinished: viaEvents } : {}) }
    });
  }
  return out;
}

export function detectSlowGates(steps, { now, floors = INSIGHT_FLOORS, limits = INSIGHT_LIMITS } = {}) {
  const out = [];
  const warnings = [];
  for (const command of Object.keys(steps).sort()) {
    const s = steps[command] ?? {};
    const lastMs = Number(s.lastMs);
    const samples = Number(s.samples);
    if (!Number.isFinite(lastMs) || !Number.isFinite(samples)) continue;
    if (lastMs < floors.slowGateMs || samples < floors.slowGateSamples) continue;
    const updated = Date.parse(String(s.updatedAt ?? ""));
    if (Number.isFinite(updated) && now - updated > limits.staleDays * DAY_MS) {
      warnings.push(`gate-ledger: stale entry skipped (${command.slice(0, 60)})`);
      continue;
    }
    out.push({
      id: findingId("slow-gate", command),
      kind: "slow-gate",
      strength: lastMs,
      text: `Gate step "${command}" took ${lastMs} ms on its last recorded run (${samples} recorded samples; last duration, not an average).`,
      task: `Consider splitting or narrowing the slow gate step "${command}" so the fix loop gets feedback sooner.`,
      evidence: { source: "gate-ledger", command, lastMs, samples, lastPassed: Boolean(s.lastPassed), updatedAt: s.updatedAt ?? null }
    });
  }
  return { findings: out, warnings };
}

export function detectFixedFiles(commits, { now, floors = INSIGHT_FLOORS } = {}) {
  const since = now - floors.fixedFileDays * DAY_MS;
  const byFile = new Map();
  for (const c of commits) {
    if (!c.fix || c.at < since || c.at > now) continue;
    for (const f of c.files) byFile.set(f, [...(byFile.get(f) ?? []), c.sha]);
  }
  const out = [];
  for (const [file, shas] of byFile) {
    if (shas.length < floors.fixedFileFixes) continue;
    out.push({
      id: findingId("fixed-file", file),
      kind: "fixed-file",
      strength: shas.length,
      text: `${file} was changed by ${shas.length} fix commits in the last ${floors.fixedFileDays} days.`,
      task: `Add a focused regression test or gate coverage for ${file}, which keeps needing fixes.`,
      evidence: { source: "git", file, fixes: shas.length, days: floors.fixedFileDays, commits: shas.map((s) => s.slice(0, 12)) }
    });
  }
  return out;
}

export function detectMemoryLessons(lessons, floors = INSIGHT_FLOORS) {
  const out = [];
  for (const l of lessons) {
    const hits = Number(l.hits);
    if (!Number.isFinite(hits) || hits < floors.lessonHits) continue;
    const key = typeof l.kind === "string" && l.kind.trim() ? l.kind.trim() : String(l.text).trim().toLowerCase().replace(/\s+/g, " ");
    const text = String(l.text).replace(/\s+/g, " ").trim().slice(0, 200);
    out.push({
      id: findingId("memory-lesson", key),
      kind: "memory-lesson",
      strength: hits,
      text: `Project memory recorded this lesson ${hits} times: ${text}`,
      task: `Turn the recurring lesson into a check or a project rule so it stops recurring: ${text}`,
      evidence: { source: "memory", lesson: key, hits, at: typeof l.at === "string" ? l.at : null }
    });
  }
  return out;
}

/**
 * Co-change: two files that keep changing together. The denominator ("sample") is the number of commits that touched
 * the less-changed file of the pair - EVERY valid commit with 1..maxCommitFilesForCochange files counts, a single-file
 * commit included; only commits with two or more files add to `together`. So 5 pair commits beside 20 a-only and 20
 * b-only commits are 5 of 25 (20%), not 5 of 5.
 */
export function detectCochange(commits, { floors = INSIGHT_FLOORS, limits = INSIGHT_LIMITS } = {}) {
  const usable = commits.filter((c) => c.files.length >= 1 && c.files.length <= limits.maxCommitFilesForCochange);
  const perFile = new Map();
  const pairs = new Map();
  for (const c of usable) {
    for (const f of c.files) perFile.set(f, (perFile.get(f) ?? 0) + 1);
    if (c.files.length < 2) continue;
    for (let i = 0; i < c.files.length; i += 1) {
      for (let j = i + 1; j < c.files.length; j += 1) {
        const key = `${c.files[i]}\u0000${c.files[j]}`;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
    }
  }
  const out = [];
  for (const [key, together] of pairs) {
    if (together < floors.cochangeCommits) continue;
    const [a, b] = key.split("\u0000");
    const sample = Math.min(perFile.get(a), perFile.get(b));
    if (sample < floors.cochangeSample) continue;
    const share = together / sample;
    if (share < floors.cochangeShare) continue;
    out.push({
      id: findingId("co-change", key),
      kind: "co-change",
      strength: together,
      text: `${a} and ${b} changed together in ${together} of ${sample} commits (${Math.round(share * 100)}%).`,
      task: `When editing ${a}, check whether ${b} needs the matching change (or extract the shared part).`,
      evidence: {
        source: "git",
        files: [a, b],
        together,
        sample,
        share: Math.round(share * 1000) / 1000,
        denominator: "commits touching the less-changed file, single-file commits included"
      }
    });
  }
  return out;
}

export function detectLargeCommitsWithoutTests(commits, floors = INSIGHT_FLOORS) {
  const out = [];
  for (const c of commits) {
    if (c.files.length < floors.largeCommitFiles) continue;
    if (c.files.some((f) => TEST_PATH_RE.test(f))) continue;
    out.push({
      id: findingId("large-commit-no-tests", c.sha),
      kind: "large-commit-no-tests",
      strength: c.files.length,
      text: `Commit ${c.sha.slice(0, 12)} changed ${c.files.length} files and none of them has a recognised test path (filename classification only, not proof of missing coverage).`,
      task: `Check whether the ${c.files.length}-file change in ${c.sha.slice(0, 12)} is covered by tests.`,
      evidence: { source: "git", commit: c.sha.slice(0, 12), files: c.files.length, at: new Date(c.at).toISOString() }
    });
  }
  return out;
}

/** Deterministic ranking: kind priority, then strength, then id; at most `maxFindingsPerKind` per kind; unique ids. */
export function rankFindings(findings, limits = INSIGHT_LIMITS) {
  const sorted = [...findings].sort(
    (a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || b.strength - a.strength || a.id.localeCompare(b.id)
  );
  const perKind = new Map();
  const seen = new Set();
  const out = [];
  for (const f of sorted) {
    if (seen.has(f.id)) continue;
    const n = perKind.get(f.kind) ?? 0;
    if (n >= limits.maxFindingsPerKind) continue;
    perKind.set(f.kind, n + 1);
    seen.add(f.id);
    const { strength, ...rest } = f;
    out.push(rest);
  }
  return out;
}

/**
 * Collect and rank local evidence for `cwd`. Read-only: resolves the state directory without creating it (never
 * `resolveJobFile`, which mkdirs), reads memory raw (never `loadProjectMemoryHealed`), and calls no model.
 */
export function collectInsights(cwd, { now = Date.now(), limits = INSIGHT_LIMITS, floors = INSIGHT_FLOORS, home = os.homedir(), spawn } = {}) {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const stateDir = resolveStateDir(workspaceRoot);
  const reader = createReader(limits);
  const warnings = [];
  const jobs = collectJobs(stateDir, reader, limits);
  const ledger = collectGateLedger(stateDir, reader);
  const memory = collectMemory(workspaceRoot, reader);
  const git = collectGit(workspaceRoot, limits, spawn ? { spawn, reader } : { reader });
  // the typed event streams come last: they only add a fallback for jobs whose record was unusable, and coverage
  const events = collectJobEvents(stateDir, reader, [...jobs.jobs.map((j) => j.id), ...jobs.fallback.map((f) => f.id)], jobs.fallback);
  const allJobs = [...jobs.jobs, ...events.jobs].sort(
    (a, b) => String(b.completedAt).localeCompare(String(a.completedAt)) || String(a.id).localeCompare(String(b.id))
  );
  const slow = detectSlowGates(ledger.steps, { now, floors, limits });
  warnings.push(...slow.warnings);
  const findings = rankFindings(
    [
      ...detectRecurringStops(allJobs, floors),
      ...slow.findings,
      ...detectFixedFiles(git.commits, { now, floors }),
      ...detectMemoryLessons(memory.lessons, floors),
      ...detectCochange(git.commits, { floors, limits }),
      ...detectLargeCommitsWithoutTests(git.commits, floors)
    ],
    limits
  );
  if (reader.truncated) warnings.push(`aggregate input limit of ${limits.aggregateBytes} bytes reached; collection is partial`);
  return {
    version: INSIGHTS_VERSION,
    workspace: workspaceRoot,
    generatedAt: new Date(now).toISOString(),
    findings,
    sources: [jobs.source, events.source, jobs.reports, ledger.source, git.source, memory.source, describeHostLog(home), describeBudget()],
    warnings,
    limits: { ...limits },
    floors: { ...floors }
  };
}

// ---- optional model wording ------------------------------------------------------------------------------------

export const REWRITE_MAX_FACTS = 2;

/** The redacted facts a rewrite may send: id, kind and the deterministic text of at most two top findings. */
export function rewriteFacts(result, env = process.env) {
  return result.findings.slice(0, REWRITE_MAX_FACTS).map((f) => ({ id: f.id, kind: f.kind, text: redactSecrets(f.text, env) }));
}

/** Validate a model reply: `{ rewrites: [{ id, text }] }`, ids only from the sent facts, non-empty short text. */
export function parseRewriteReply(content, facts) {
  let parsed;
  try {
    parsed = JSON.parse(String(content ?? "").replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""));
  } catch {
    return { ok: false, reason: "malformed reply" };
  }
  const list = Array.isArray(parsed?.rewrites) ? parsed.rewrites : null;
  if (!list) return { ok: false, reason: "malformed reply" };
  const allowed = new Set(facts.map((f) => f.id));
  const map = new Map();
  for (const r of list) {
    if (!r || typeof r.id !== "string" || typeof r.text !== "string" || !r.text.trim()) return { ok: false, reason: "malformed reply" };
    if (!allowed.has(r.id)) return { ok: false, reason: `unknown finding id ${r.id.slice(0, 40)}` };
    map.set(r.id, r.text.trim().slice(0, 400));
  }
  return { ok: true, map };
}

/**
 * Explicit `--rewrite`: one request at most, over the redacted top facts; evidence, ids and order are copied from
 * the deterministic result and only an `aiText` label is added. Any failure keeps the deterministic text.
 */
export async function rewriteInsights(result, { complete, log = null, env = process.env } = {}) {
  const facts = rewriteFacts(result, env);
  const out = { ...result, findings: result.findings.map((f) => ({ ...f })), warnings: [...result.warnings], rewrite: { requested: true, requests: 0 } };
  if (facts.length === 0) return out;
  if (typeof complete !== "function") {
    out.warnings.push("rewrite skipped: no model provider is configured (RECKON_API_KEY is not set)");
    return out;
  }
  const messages = [
    { role: "system", content: "Rephrase each fact as one short, friendly tip. Do not add facts. Reply with JSON only: {\"rewrites\":[{\"id\":\"<id>\",\"text\":\"<tip>\"}]}." },
    { role: "user", content: JSON.stringify({ facts }) }
  ];
  // fail closed: the explicit request is sent only after its redacted audit record was written; without a log, or
  // when writing it fails, nothing is sent and the deterministic wording stays (the warning names no path or secret)
  if (typeof log !== "function") {
    out.warnings.push("rewrite skipped: the audit log is unavailable; nothing was sent");
    return out;
  }
  try {
    log({ at: new Date().toISOString(), kind: "insights.rewrite.request", messages: messages.map((m) => ({ role: m.role, content: redactSecrets(m.content, env) })) });
  } catch {
    out.warnings.push("rewrite skipped: the audit log could not be written; nothing was sent");
    return out;
  }
  out.rewrite.requests = 1;
  let content;
  try {
    content = await complete(messages);
  } catch (error) {
    out.warnings.push(`rewrite failed, deterministic wording kept: ${redactSecrets(String(error?.message ?? error), env).slice(0, 200)}`);
    return out;
  }
  const parsed = parseRewriteReply(content, facts);
  if (!parsed.ok) {
    out.warnings.push(`rewrite rejected, deterministic wording kept: ${parsed.reason}`);
    return out;
  }
  for (const f of out.findings) {
    if (parsed.map.has(f.id)) {
      f.aiText = parsed.map.get(f.id);
      f.wording = "ai";
    }
  }
  return out;
}

/** Path of the protected rewrite audit log: in the engine state directory, outside the workspace source tree. */
export function rewriteLogPath(cwd) {
  return path.join(resolveStateDir(resolveWorkspaceRoot(cwd)), "insights-rewrite.log.jsonl");
}

/**
 * Append one redacted audit record (created owner-only). Only the explicit rewrite path calls this. The state
 * directory and the log must be real (a symlink or junction in their place is refused, the record is not written and
 * the caller sends nothing); errors carry no path.
 */
export function appendRewriteLog(file, record) {
  const dir = path.dirname(file);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    throw new Error("audit directory unavailable");
  }
  const dirStat = fs.lstatSync(dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new Error("audit directory is not a private directory");
  let fileStat = null;
  try {
    fileStat = fs.lstatSync(file);
  } catch {
    fileStat = null;
  }
  if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile())) throw new Error("audit log is not a regular file");
  try {
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    throw new Error("audit log not writable");
  }
}
