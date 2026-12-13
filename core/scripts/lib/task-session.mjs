// SPDX-License-Identifier: AGPL-3.0-or-later
// Task-run setup + resumable-thread resolution, lifted out of the companion. Given the current Claude session, work
// out which prior tracked task thread (if any) `--resume` should pick up — refusing while a genuinely-active task is
// still running, skipping cancelled jobs and dead-pid zombies — and build the job title/summary for a new task run.
// A leaf module: it only reaches down into the job/state/thread/workspace libs, so nothing imports it back.
import { SESSION_ID_ENV } from "./tracked-jobs.mjs";
import { resolveWorkspaceRoot } from "./workspace.mjs";
import { sortJobsNewestFirst } from "./job-control.mjs";
import { listJobs } from "./state.mjs";
import { readThread, findLatestThread } from "./threads.mjs";
import { stripLegacySelectedContext } from "./context-attachments.mjs";
import { stripLegacyVisionTranscription } from "./vision.mjs";

const STOP_REVIEW_TASK_MARKER = "Run a stop-gate review of the previous Claude turn.";
export const DEFAULT_CONTINUE_PROMPT =
  "Continue from the current thread state. Pick the next highest-value step and follow through until the task is resolved.";

/**
 * The text the ENGINE classifies a run by — as distinct from the text it sends the model.
 *
 * FEEDBACK (operator, ECM Java→Go field run): every brief classifier in the companion read `request.prompt`,
 * which on a resume is DEFAULT_CONTINUE_PROMPT above. A resumed PORT therefore resolved to no methodology at
 * all: no source-as-oracle directive, no coverage hold over the 140 Java symbols the first run had derived, no
 * block plan, and the iteration budget back to 30 from 251. That run returned DONE on a green `go test ./...`,
 * and a reviewer found four contract defects in it — one of them (`getFileInfos(UUID)` with no Go counterpart)
 * being exactly what the coverage hold refuses DONE for. The canonical ask was in hand and went to the MODEL
 * alone: the model was told what the task is, and the engine forgot.
 *
 * Both halves, never one: the canonical ask is what the task IS, and this turn can still add intent ("now also
 * port the CLI"). On a fresh run they are the same string, so nothing about a non-resumed task moves.
 */
export function classificationBrief({ resumeLast = false, canonicalTask = "", prompt = "" } = {}) {
  const canonical = String(canonicalTask ?? "").trim();
  const turn = String(prompt ?? "");
  return resumeLast && canonical ? `${canonical}\n\n${turn}` : turn;
}

// v3.188.0 (complete-suite continuity regression): entry/deferred/body classify the same saved human task.
export function canonicalTaskOf(thread) {
  const pinned = String(thread?.canonicalTask ?? "").trim();
  if (thread?.canonicalTaskSource === "human") return pinned;
  // Older pins and the original user turn may include reference data rendered into the model prompt.
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  const original = pinned || String(messages.find(m => m?.role === "user" && typeof m.content === "string")?.content ?? "").trim();
  return stripLegacyVisionTranscription(stripLegacySelectedContext(original)).trim();
}

// Collapse whitespace and truncate to a single tidy line of ≤ limit chars (for a job summary).
function shorten(text, limit = 96) {
  const normalized = String(text ?? "").trim().replace(/\s+/g, " ");
  if (!normalized) {
    return "";
  }
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, limit - 3)}...`;
}

// Hyperresearch-inspired "canonical query as gospel": the user's VERBATIM original ask is pinned on the
// thread (thread.canonicalTask) and re-surfaced to every continuation, so a long resume/compaction chain
// serves the actual task — not the paraphrase it has drifted into. Complete accepted source, never rewritten.
// ENG-32: a binding tail is still the task; preserve the accepted source on every continuation.
export function canonicalTaskReminder(text) {
  const t = String(text ?? "").trim();
  if (!t) {
    return "";
  }
  return [
    "CANONICAL TASK (verbatim — the user's original ask; every continuation serves THIS, not a drifted paraphrase):",
    t
  ].join("\n");
}

// One-line clip of the canonical task for periodic in-run reminders (the focus chain).
export function canonicalTaskLine(text, limit = 200) {
  return shorten(text, limit);
}

export function getCurrentClaudeSessionId() {
  return process.env[SESSION_ID_ENV] ?? null;
}

export function filterJobsForCurrentClaudeSession(jobs) {
  const sessionId = getCurrentClaudeSessionId();
  if (!sessionId) {
    return jobs;
  }
  return jobs.filter((job) => job.sessionId === sessionId);
}

// FEEDBACK CC2: a cancelled task must not be a --resume candidate. `cancel` bumps the job's
// completedAt, so a cancelled zombie became the NEWEST resumable and --resume picked its (cancelled)
// thread over the real last run. The user cancelled it on purpose — exclude it. A failed task is kept
// (resuming to continue the work is legitimate).
// FEEDBACK (QA BLOCK 10 §3.4): a running/queued job that is NOT resume-blocking (a stale orphan of a
// hard-killed run) is itself the thing worth resuming — its thread holds the partial work. Excluding
// every `running` record made the orphan both unresumable AND blocking; now it is neither.
export function findLatestResumableTaskJob(jobs, isAlive = undefined, now = undefined) {
  return (
    (jobs ?? []).find(
      (job) =>
        job.jobClass === "task" &&
        job.threadId &&
        job.status !== "cancelled" &&
        ((job.status !== "queued" && job.status !== "running") || !isResumeBlockingJob(job, isAlive, now))
    ) ?? null
  );
}

// FEEDBACK CC1: liveness probe for a job's stored pid. A job left in `running` after a hard-kill — or a
// background run whose worker exited without writing a terminal status — is a ZOMBIE whose pid is dead.
function isProcessAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM"; // exists but not ours; ESRCH => dead
  }
}

// FEEDBACK (QA BLOCK 10 §3.4 — a 24-hour "running" record with ZERO live processes blocked the exact
// operation the plugin recommends after a failure): pid liveness alone is not enough. Windows recycles
// pids aggressively, so a day-old orphan can look "alive" through an unrelated process that now holds
// its pid (and EPERM reads as alive too). The heartbeat is the arbiter: every real run bumps the job
// record (phase/iteration updates), so a record silent for longer than this window is an orphan of a
// hard-killed run — and the worse a run ended, the likelier the orphan and the more --resume is needed.
export const STALE_RUNNING_MS = 30 * 60 * 1000;
export function jobHeartbeatAgeMs(job, now = Date.now()) {
  const ts = Date.parse(job?.updatedAt ?? job?.startedAt ?? job?.createdAt ?? "");
  return Number.isFinite(ts) ? Math.max(0, now - ts) : null;
}

// A task job blocks --resume only if it is genuinely active: queued (pending pickup) or running, with a
// FRESH heartbeat — and, for running, a live pid. A record whose heartbeat is stale is an orphan and
// never blocks, whatever the pid probe says. `isAlive`/`now` are injectable for tests.
export function isResumeBlockingJob(job, isAlive = isProcessAlive, now = Date.now()) {
  if (!job || job.jobClass !== "task") return false;
  if (job.status !== "queued" && job.status !== "running") return false;
  const age = jobHeartbeatAgeMs(job, now);
  if (age !== null && age > STALE_RUNNING_MS) return false; // silent past the window => orphan, not "running"
  if (job.status === "queued") return true;
  return isAlive(job.pid);
}

// Human label for the refusal message ("7m", "2h 14m", "24h").
export function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "unknown";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 || h >= 24 ? `${h}h` : `${h}h ${m % 60}m`;
}

export function buildTaskRunMetadata({ prompt, resumeLast = false }) {
  if (!resumeLast && String(prompt ?? "").includes(STOP_REVIEW_TASK_MARKER)) {
    return {
      title: "Reckon Stop Gate Review",
      summary: "Stop-gate review of previous Claude turn"
    };
  }

  const title = resumeLast ? "Reckon Resume" : "Reckon Task";
  const fallbackSummary = resumeLast ? DEFAULT_CONTINUE_PROMPT : "Task";
  return {
    title,
    summary: shorten(prompt || fallbackSummary)
  };
}

export async function resolveLatestTrackedTaskThread(cwd, options = {}) {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const sessionId = getCurrentClaudeSessionId();
  const jobs = sortJobsNewestFirst(listJobs(workspaceRoot)).filter((job) => job.id !== options.excludeJobId);
  const visibleJobs = filterJobsForCurrentClaudeSession(jobs);
  // FEEDBACK CC1: only a GENUINELY active task blocks resume — a running job whose pid is dead is a
  // stale zombie (hard-kill / worker died without a terminal status) and must not block forever.
  const activeTask = visibleJobs.find((job) => isResumeBlockingJob(job));
  if (activeTask) {
    // FEEDBACK (QA BLOCK 10 §3.4): the refusal used to send the user to /reckon:status to dig out the id
    // themselves. Say how fresh the record is and hand over the ready-made cancel command — the place the
    // user is stuck is exactly where the command belongs.
    const age = formatAge(jobHeartbeatAgeMs(activeTask));
    throw new Error(
      `Task ${activeTask.id} is still running (last activity ${age} ago). Use /reckon:status to check it; ` +
      `if it is actually dead, cancel it with \`reckon-companion cancel ${activeTask.id}\` and re-run --resume. ` +
      `(A record silent for over ${Math.round(STALE_RUNNING_MS / 60_000)} minutes stops blocking automatically.)`
    );
  }

  const trackedTask = findLatestResumableTaskJob(visibleJobs);
  if (trackedTask) {
    const thread = readThread(workspaceRoot, trackedTask.threadId);
    if (thread) {
      return thread;
    }
  }

  if (sessionId) {
    return null;
  }

  // Legacy prefix: threads recorded before the 3.x rebrand are still resumable.
  return findLatestThread(
    workspaceRoot,
    (thread) => thread.name?.startsWith("Reckon Task") || thread.name?.startsWith("DeepSeek Task")
  );
}
