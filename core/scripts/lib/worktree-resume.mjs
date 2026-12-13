// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-4 (worktree-setup), round 2 (lead review, actual resume): `task --write --worktree --resume` allocated a SECOND
// tree, ran setup again in it and then failed with "No previous DeepSeek task thread was found for this repository." -
// the thread lives in the first run's tree, and the resume looked for it in the new, empty one. The prior job, its
// thread and its tree are the CALLER's state (the job list lives under the caller's workspace), so they are resolved
// from there BEFORE anything is allocated, and the recorded tree is validated before it is touched: it must exist, be
// registered for this repository on the branch the job recorded, not be the caller's own tree, and lie under the
// task-worktree root. Anything else is refused by name - never an arbitrary tree, never a silent fresh start.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runCommand } from "./process.mjs";
import { listJobs, readJobFile, resolveJobFile } from "./state.mjs";
import { sortJobsNewestFirst } from "./job-control.mjs";
import { filterJobsForCurrentClaudeSession, findLatestResumableTaskJob, isResumeBlockingJob, formatAge, jobHeartbeatAgeMs } from "./task-session.mjs";
import { readThread } from "./threads.mjs";

function real(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

const samePath = (a, b) => {
  const x = real(a);
  const y = real(b);
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
};

function isInside(root, target) {
  const rel = path.relative(real(root), real(target));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** The registered worktrees of a repository: [{ path, branch, head }]. */
export function listRegisteredWorktrees(repoRoot) {
  const r = runCommand("git", ["--no-optional-locks", "worktree", "list", "--porcelain", "-z"], { cwd: repoRoot, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  if (r.error || r.status !== 0) return [];
  const out = [];
  let cur = null;
  for (const field of String(r.stdout ?? "").split("\0")) {
    if (field === "") {
      if (cur) out.push(cur);
      cur = null;
      continue;
    }
    if (field.startsWith("worktree ")) {
      if (cur) out.push(cur);
      cur = { path: field.slice(9), branch: null, head: null };
    } else if (cur && field.startsWith("branch ")) cur.branch = field.slice(7).replace(/^refs\/heads\//, "");
    else if (cur && field.startsWith("HEAD ")) cur.head = field.slice(5);
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Resolve the worktree a `--worktree --resume` continues. Returns { job, worktree: { path, branch, base }, thread }.
 * Throws an operator-facing Error when there is nothing valid to continue.
 */
export function resolveWorktreeResume({ callerRoot, repoRoot, excludeJobId = null, worktreeRoot = path.join(os.tmpdir(), "reckon-worktrees") } = {}) {
  const jobs = filterJobsForCurrentClaudeSession(sortJobsNewestFirst(listJobs(callerRoot)).filter((job) => job.id !== excludeJobId));
  const active = jobs.find((job) => isResumeBlockingJob(job));
  if (active) {
    throw new Error(
      `Task ${active.id} is still running (last activity ${formatAge(jobHeartbeatAgeMs(active))} ago); a worktree resume waits for it - ` +
        `check it with /reckon:status, or cancel it with \`reckon-companion cancel ${active.id}\`.`
    );
  }
  const job = findLatestResumableTaskJob(jobs);
  if (!job) throw new Error("--worktree --resume: no previous task in this repository has a thread to continue - start one without --resume.");
  let stored = null;
  try {
    stored = readJobFile(resolveJobFile(callerRoot, job.id));
  } catch {
    stored = null;
  }
  const wt = stored?.result?.worktree ?? null;
  const refuse = (why) => new Error(`--worktree --resume: the previous task ${job.id} ${why} - not resumed; start a fresh run with --fresh, or resume without --worktree.`);
  if (!wt || typeof wt.path !== "string" || !wt.path || typeof wt.branch !== "string" || !wt.branch) throw refuse("recorded no worktree");
  if (!fs.existsSync(wt.path) || !fs.statSync(wt.path).isDirectory()) throw refuse(`recorded the worktree ${wt.path}, which no longer exists`);
  if (samePath(wt.path, callerRoot) || samePath(wt.path, repoRoot)) throw refuse("recorded the caller's own working tree as its worktree");
  if (!isInside(worktreeRoot, wt.path)) throw refuse(`recorded the worktree ${wt.path}, which is outside the task-worktree root ${worktreeRoot}`);
  const registered = listRegisteredWorktrees(repoRoot).find((w) => samePath(w.path, wt.path));
  if (!registered) throw refuse(`recorded the worktree ${wt.path}, which is not registered for this repository`);
  if (registered.branch !== wt.branch) throw refuse(`recorded the branch ${wt.branch}, but its worktree is on ${registered.branch ?? "a detached HEAD"}`);
  const thread = readThread(wt.path, job.threadId);
  if (!thread) throw refuse(`has no thread ${job.threadId} in its worktree ${wt.path}`);
  return { job, worktree: { path: wt.path, branch: wt.branch, base: typeof wt.base === "string" ? wt.base : null }, thread };
}
