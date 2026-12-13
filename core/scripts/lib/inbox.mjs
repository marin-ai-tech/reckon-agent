// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM deepseek-harness (`packages/core` — the agent Inbox: `followup()` / `steer()` / `inject()`, claimed
// at the top of every loop iteration; and the turn-enclosure invariant note, which exists BECAUSE an injection
// appended between turns was once silently swallowed on reload).
//
// FIELD CASE (reckon-office §3.1, P1): during a 42-iteration background run the team lead learned what the
// customer actually wanted and wrote `CUSTOMER_SPEC.md` to disk. The job could not see it, finished on the old
// brief, and ~$0.14 of work landed with the wrong tray title, the wrong hotkeys and the wrong vision path. The
// only channel we had into a running job was `cancel` — i.e. kill it and pay for the whole run again.
//
// The inbox is that missing channel: `steer` appends, the loop claims at an iteration boundary, the claimed text
// enters the conversation as an operator message. Two writers that never touch the same file:
//   * the producer (the `steer` command) only ever APPENDS a line to `<job>.inbox.jsonl`;
//   * the consumer (the run) only ever writes the consumed count to `<job>.inbox.pos`.
// So there is no rewrite to race with an append, and a message can be delivered at most once. Undelivered lines
// survive a crash: the file is not truncated, so a `--resume` of the same job claims what the dead run never saw
// — the loss mode their invariant note describes cannot happen here.

import fs from "node:fs";
import { recordProactiveEvent } from "./proactive.mjs";

import { resolveInboxFile, resolveInboxPosFile, resolveQuestionFile } from "./state.mjs";

const MAX_TEXT = 8000; // an operator note, not a new brief; keeps one message from blowing the context

function readPos(posFile) {
  try {
    const n = Number.parseInt(fs.readFileSync(posFile, "utf8").trim(), 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

function readLines(inboxFile) {
  try {
    return fs
      .readFileSync(inboxFile, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim());
  } catch {
    return [];
  }
}

function parseLine(line) {
  try {
    const record = JSON.parse(line);
    const text = typeof record?.text === "string" ? record.text : "";
    // ENG-20: context/bot text cannot acquire operator authority by entering
    // the same file. Legacy records without an origin remain local operator.
    return text && (record.from == null || record.from === "operator") ? { at: record.at ?? null, text, from: "operator" } : null;
  } catch {
    return null;
  }
}

/** Queue an operator message for a running job. Returns { queued, pending }. */
export function appendSteering(cwd, jobId, text, { from = "operator", now = () => new Date().toISOString() } = {}) {
  if (from !== "operator") throw new Error("steering-authority-required");
  const body = String(text ?? "").trim();
  if (!jobId) throw new Error("A job id is required to steer a run.");
  if (!body) throw new Error("Steering text is empty — say what the run should do differently.");
  const inboxFile = resolveInboxFile(cwd, jobId);
  fs.appendFileSync(inboxFile, `${JSON.stringify({ at: now(), from, text: body.slice(0, MAX_TEXT) })}\n`, "utf8");
  return { queued: 1, pending: pendingSteering(cwd, jobId) };
}

/** How many queued messages this job has NOT yet claimed. Read-only — safe to call from a status surface. */
export function pendingSteering(cwd, jobId) {
  if (!jobId) return 0;
  return Math.max(0, readLines(resolveInboxFile(cwd, jobId)).length - readPos(resolveInboxPosFile(cwd, jobId)));
}

/**
 * Claim every message queued since the last claim. Marks them consumed BEFORE the caller uses them: a message
 * delivered twice would silently re-steer a run that already acted on it, which is worse than one lost to a crash
 * in the same instant (and the caller logs what it claimed, so an operator can see the delivery either way).
 */
export function claimSteering(cwd, jobId) {
  if (!jobId) return [];
  const inboxFile = resolveInboxFile(cwd, jobId);
  const lines = readLines(inboxFile);
  const posFile = resolveInboxPosFile(cwd, jobId);
  const consumed = readPos(posFile);
  if (lines.length <= consumed) return [];
  const claimed = lines.slice(consumed).map(parseLine).filter(Boolean);
  try {
    fs.writeFileSync(posFile, String(lines.length), "utf8");
  } catch {
    return []; // cannot record the claim -> do not deliver; the next iteration retries
  }
  return claimed;
}

// ── the other direction: the run asks, the operator answers through the same queue ────────────────
// ADOPTED FROM deepseek-harness (`packages/interaction`, the ask-user-question note): "a tool call already has the
// right async shape" — the loop knows how to await a tool result, so asking a human needs no new loop machinery,
// only a provider. Ours is the operator inbox: the question is published beside the queue, the operator answers
// with `/reckon:steer`, and the pending marker is what `/reckon:status` shows so the run is not silently waiting.

/** Publish the question the run is blocked on (so a status surface can show it and say how to answer). */
export function setPendingQuestion(cwd, jobId, question, { options = [], suggested = "", questionId = "", now = () => new Date().toISOString() } = {}) {
  if (!jobId) return null;
  const record = { question: String(question ?? "").slice(0, 2000), options: options.slice(0, 8), at: now() };
  // v3.186.0 (question-suggestions, D1): the asker's proposed answer, an OPTIONAL field - absent when there is none, so
  // a record without it reads exactly as before.
  const proposal = typeof suggested === "string" ? suggested.trim().slice(0, 200) : "";
  if (proposal) record.suggested = proposal;
  // v3.187.0 (chat-polish, IDE-4): the question's opaque id as `id`, OPTIONAL - a record without it reads as before.
  if (typeof questionId === "string" && questionId !== "") record.id = questionId.slice(0, 64);
  try {
    fs.writeFileSync(resolveQuestionFile(cwd, jobId), JSON.stringify(record), "utf8");
  } catch {
    return null;
  }
  // ENG-21: observe only a question that was actually persisted, never model prose.
  recordProactiveEvent(cwd, { rule: "question-waiting", job: jobId, key: record.id || record.question });
  return record;
}

/** The question a run is currently blocked on, or null. */
export function readPendingQuestion(cwd, jobId) {
  if (!jobId) return null;
  try {
    const record = JSON.parse(fs.readFileSync(resolveQuestionFile(cwd, jobId), "utf8"));
    return record?.question ? record : null;
  } catch {
    return null;
  }
}

/** Clear it — the run got its answer, or gave up waiting. */
export function clearPendingQuestion(cwd, jobId) {
  if (!jobId) return;
  try {
    fs.rmSync(resolveQuestionFile(cwd, jobId), { force: true });
  } catch {
    /* best-effort */
  }
}

/**
 * The conversation message a claimed batch becomes. Marked unmistakably as the HUMAN OPERATOR's, mid-run: the
 * model must weigh it above its own plan (it is newer information about what the customer wants) and must not
 * mistake it for tool output.
 */
export function steeringMessage(claimed) {
  // FEEDBACK (harness v3.41.0 §4): a whitespace-only `text` passed this filter and produced an OPERATOR
  // STEERING turn with an empty body. Unreachable in the field — `appendSteering` refuses blank text at the
  // queue and `parseLine` drops any record without it — but a function that is correct only because of its
  // callers is one refactor away from being wrong.
  const list = Array.isArray(claimed) ? claimed.filter((c) => (c?.from == null || c.from === "operator") && String(c?.text ?? "").trim()) : [];
  if (list.length === 0) return null;
  const body = list.map((c) => c.text.trim()).join("\n\n");
  return {
    role: "user",
    content:
      "OPERATOR STEERING (sent by the human operator WHILE this run is in progress — newer than your brief and " +
      "your plan, and it takes precedence over both where they disagree):\n\n" +
      `${body}\n\n` +
      "Fold this into the work now: adjust the plan, redo what it invalidates, and say in your final summary what " +
      "you changed because of it. If it contradicts the original brief, the steering wins — the operator is watching " +
      "this run and knows something you do not."
  };
}
