// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet-refine: the pet's Quick Chat turns what the operator wrote (or the action they picked for dropped files) into
// a task card the way the IntelliJ chat did: the engine's own `refine` (at most two rounds, writes nothing) asks its
// clarifying questions, the operator answers, and the card - text, checks, read or write, the result contract - is shown
// before anything starts. The service only runs `refine --json` with temporary files and hands the result on.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { runCompanionCli } from "./serve-tasks.mjs";

export class RefineError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Answers as `refine` takes them: [{ id, question, answer }], at most 8, each text bounded. */
export function normalizeAnswers(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) throw new RefineError(400, "answers is a list of 1 to 8 { id, question, answer }");
  return raw.map((a) => {
    if (!a || typeof a !== "object" || typeof a.id !== "string" || typeof a.question !== "string" || typeof a.answer !== "string") throw new RefineError(400, "each answer is { id, question, answer }");
    if (a.id.length > 40 || a.question.length > 2000 || a.answer.length > 2000) throw new RefineError(400, "an answer is too long");
    return { id: a.id, question: a.question, answer: a.answer };
  });
}

/** Runs `refine --json` in the workspace; resolves to its one JSON object, or a `status: "error"` one. */
export async function runRefine({ serveDir, env, workspace, text, answers = null, contextFiles = [], run = runCompanionCli }) {
  const dir = path.join(serveDir, "tmp");
  fs.mkdirSync(dir, { recursive: true });
  const id = randomBytes(6).toString("hex");
  const taskFile = path.join(dir, `refine-${id}.task.txt`);
  const answersFile = path.join(dir, `refine-${id}.answers.json`);
  fs.writeFileSync(taskFile, text, { encoding: "utf8", mode: 0o600 });
  // The pet's operator reads the result in a short-lived chat: a substantial written result is delivered as a file
  // (`--deliverable file`), a short answer or an explicit "no file" stays in the chat.
  const argv = ["refine", "--json", "--cwd", workspace, "--task-file", taskFile, "--deliverable", "file"];
  for (const f of contextFiles) argv.push("--context-file", f);
  if (answers) {
    fs.writeFileSync(answersFile, JSON.stringify(answers), { encoding: "utf8", mode: 0o600 });
    argv.push("--answers-file", answersFile);
  }
  try {
    const r = await run(argv, { cwd: workspace, env });
    const line = String(r.stdout ?? "").trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
    try {
      return JSON.parse(line);
    } catch {
      return { v: 1, status: "error", reason: String(r.stderr ?? "").trim().split(/\r?\n/).at(-1) || `refine exited ${r.status}`, questions: [], card: null, text: null };
    }
  } finally {
    for (const f of [taskFile, answersFile]) fs.rmSync(f, { force: true });
  }
}

/** What the page shows of a refine result: the questions, or the card's text and settings; never the facts. */
export function publicRefine(r) {
  const questions = (r.questions ?? []).map((q) => ({ id: q.id, question: q.question, why: q.why ?? "", suggested: q.suggested ?? "", options: (q.options ?? []).map((o) => (typeof o === "string" ? o : o?.label)).filter(Boolean) }));
  const flags = r.flags ?? null;
  return {
    status: r.status,
    reason: r.reason ?? null,
    round: r.round ?? null,
    questions,
    text: r.text ?? null,
    write: flags ? flags.write === true : null,
    until: flags?.until ?? null,
    method: flags?.method ?? null,
    forbidden: Array.isArray(flags?.forbidden) ? flags.forbidden : [],
    contract: r.contract ?? null,
    assumptions: r.assumptions ?? [],
    summary: cardSummary(r.card)
  };
}

/**
 * serve-pet-chat-v2: what the card view shows in plain words - the title, the steps, the paths the task may create or
 * change, the paths it must leave alone and the checks. Null when there is no card yet. The paths are the card's own;
 * nothing here is a promise beyond what the engine's contract enforces.
 */
export function cardSummary(card) {
  if (!card || typeof card !== "object") return null;
  const list = (xs, n) => (Array.isArray(xs) ? xs.filter((x) => typeof x === "string" && x.trim()).slice(0, n) : []);
  const changes = list(card.allowed_paths, 20).map((p) => {
    const create = /\s*\(create\)\s*$/i.test(p);
    return { path: p.replace(/\s*\(create\)\s*$/i, "").trim(), create };
  });
  return {
    title: typeof card.title === "string" ? card.title : "",
    steps: list(card.what_to_do, 8),
    changes,
    keeps: list(card.forbidden_paths, 12),
    checks: list(card.checks, 6),
    risk: typeof card.risk === "string" ? card.risk : null
  };
}

/**
 * A task's arguments from a reviewed card the page hands back (the operator's own session): the brief is the card's
 * text; read or write, the check, the method, the forbidden paths and the result contract go to `task` as flags, where
 * the engine validates the contract against them before any model call.
 */
export function taskArgsFromCard(card) {
  if (!card || typeof card !== "object") throw new RefineError(400, "card is an object");
  const text = typeof card.text === "string" ? card.text.trim() : "";
  if (!text || text.length > 20_000) throw new RefineError(400, "card.text is required (at most 20000 characters)");
  const args = { skill: "rescue", readOnly: card.write !== true };
  if (typeof card.until === "string" && card.until.trim()) args.until = card.until.trim().slice(0, 2000);
  if (typeof card.method === "string" && /^[a-z-]{1,40}$/.test(card.method)) args.method = card.method;
  if (Array.isArray(card.forbidden)) args.forbidden = card.forbidden.filter((p) => typeof p === "string" && p && !p.startsWith("-")).slice(0, 32);
  if (card.contract && typeof card.contract === "object") args.contract = JSON.stringify(card.contract).slice(0, 100_000);
  return { text, args };
}
