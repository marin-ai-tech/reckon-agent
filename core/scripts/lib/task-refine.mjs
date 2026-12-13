// SPDX-License-Identifier: AGPL-3.0-or-later
import { withModelStage } from "./model-stage.mjs";
// v3.179.0 (task-refine, D1 / D2 / D5 / D8): the orchestrator of `refine`. One round is one normal model request
// (plus at most one bounded SCHEMA RECOVERY; see the recovery block below). The prompt carries the facts the
// engine gathered (refine-facts.mjs), the rough task and, in round 2, the operator's
// answers; the reply is a card as DATA plus the model's blocking doubts. Everything after the reply is the engine's:
// the card is normalised, rendered and linted by task-card.mjs, a question a fact already answers is dropped, the
// blocking findings become questions (round 1) or `Unresolved:` assumptions (round 2), the questions are capped, and
// the run flags come back with the card.
// Why the model call is INJECTED (`ask`): the rounds, the cap, the assumptions and the error path are the contract,
// and they must be testable without a model, a key or a network - the cross-exam / debate pattern. This module never
// calls a model itself, never spawns, never writes; its env input supplies refine knobs and secret redaction only.
// Why a failure is an error and never a card: a card the engine "repaired" from the rough task would look exactly
// like one the model wrote, and the operator would start a run on it. Historically "no repair, no retry" meant a
// silent second request was a hidden cost and broke "one request per round". That rule still holds for the normal
// path: a round makes exactly ONE ordinary `ask(prompt)`, carrying the original request, the language and the
// caller's budget/deadline. Today it is additionally allowed at most one explicitly-labelled, bounded SCHEMA RECOVERY
// ask; the recovery may only fix JSON/schema or authority faults and must return corrected data for the SAME original
// request and answers, preserving constraints, language and authority - the engine never invents a replacement card
// or broadens its own authority, and there is no third attempt.
// The facts are passed in, never gathered here: importing refine-facts.mjs at runtime would tie this pure module to
// the disk (and the command layer gathers them once for both the prompt and the lint).
import crypto from "node:crypto";

import { loadDirective } from "./directive-assets.mjs";
import { interpolateTemplate } from "./prompts.mjs";
import { normalizeCard, renderCard, lintCard, deriveFlags } from "./task-card.mjs";
import { buildSource, contractFromCard, languageAnswer, languageScript, CONFLICT_CODE } from "./task-result-contract.mjs";
import { modelLanguageInstruction, resolveModelLanguage } from "./model-language.mjs";
import { redactSecrets } from "./redact.mjs";
import { changesWork, clarificationScope, clarificationScopeProblem, knownCommandQuestion } from "./clarification-policy.mjs";

/** Round 1 may ask; round 2 always answers - the protocol terminates by construction (D5). */
export const REFINE_MAX_ROUNDS = 2;

const DEFAULT_MAX_QUESTIONS = 5;
const MIN_QUESTIONS = 1;
const MAX_QUESTIONS_CAP = 8;
const ANSWERS_ERROR = "--answers must be a JSON array of { id, question, answer }";
const CHOICE_OPTIONS = Object.freeze([
  Object.freeze({ value: "edit", label: "Edit it" }),
  Object.freeze({ value: "leave", label: "Leave it alone" }),
]);
// A contest and a render mismatch are a decision about one path (edit it or leave it); every other blocking finding
// asks for information the card lacks.
const CHOICE_CODES = new Set(["contested-path", "render-mismatch"]);

const asArray = (v) => (Array.isArray(v) ? v : []);
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

// v3.186.0 (question-suggestions, D1): every question carries `suggested` - the answer the asker would assume ("" when
// none). The page shows it dimmed and Tab accepts it; nothing sends it by itself.
const SUGGESTED_MAX = 200;

/**
 * A raw suggestion -> the kept text or "". Trimmed and cut at 200 characters; for a choice question it must equal one
 * of the normalised options' label or value (trimmed, case-insensitive) - anything else is dropped, because a
 * suggestion the operator cannot pick is not an answer to the question asked.
 */
export function normalizeSuggested(raw, options = []) {
  if (typeof raw !== "string") return "";
  const text = raw.trim().slice(0, SUGGESTED_MAX).trim();
  if (!text) return "";
  const opts = asArray(options);
  if (opts.length === 0) return text;
  const key = text.toLowerCase();
  // v3.186.0: return the option's own label (the view marks the option by exact text), whatever case the model wrote
  const hit = opts.find((o) => isPlainObject(o) && [o.label, o.value].some((x) => typeof x === "string" && x.trim().toLowerCase() === key));
  return hit ? String(hit.label ?? hit.value).trim() : "";
}

/** The two refine knobs: `{ maxQuestions }` (..._MAX_QUESTIONS, 1..8, default 5) and `{ model }` (..._MODEL, or null). */
export function resolveRefine(env = process.env) {
  const e = env || {};
  const raw = String(e.RECKON_REFINE_MAX_QUESTIONS ?? "").trim();
  const n = /^[+-]?\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  const maxQuestions = Number.isFinite(n) ? Math.min(MAX_QUESTIONS_CAP, Math.max(MIN_QUESTIONS, n)) : DEFAULT_MAX_QUESTIONS;
  const model = typeof e.RECKON_REFINE_MODEL === "string" && e.RECKON_REFINE_MODEL.trim() ? e.RECKON_REFINE_MODEL.trim() : null;
  return { maxQuestions, model };
}

/** A stable id for the card of one rough task: "R" + the first 4 hex chars of sha1(trimmed task). */
export function cardId(task) {
  return `R${crypto.createHash("sha1").update(String(task ?? "").trim(), "utf8").digest("hex").slice(0, 4)}`;
}

const listOr = (items, indent = "  ") => (items.length ? items.map((i) => `${indent}${i}`) : [`${indent}(none)`]);
const oneLine = (s) => String(s ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();

/**
 * The fact block of the prompt - ONLY what `facts` holds (names, commands, tree entries, path existence, the task's
 * own directives). No environment value and no file content can reach it, because it reads nothing else.
 */
export function buildFactBlock(facts) {
  const f = isPlainObject(facts) ? facts : {};
  const lines = [];
  const gate = isPlainObject(f.gate) && nonEmptyString(f.gate.command) ? f.gate : null;
  lines.push(gate ? `gate: ${oneLine(gate.command)} (${oneLine(gate.why || "inferred")})` : "gate: none");
  const scripts = isPlainObject(f.scripts) ? Object.entries(f.scripts).filter(([, c]) => typeof c === "string") : [];
  lines.push("scripts:", ...listOr(scripts.map(([name, command]) => `${oneLine(name)}: ${oneLine(command)}`)));
  lines.push("tree:", ...listOr(asArray(f.tree).filter((t) => typeof t === "string").map(oneLine)));
  const paths = asArray(f.paths).filter((p) => isPlainObject(p) && nonEmptyString(p.path));
  lines.push("paths:", ...listOr(paths.map((p) => `${oneLine(p.path)} - ${p.exists ? "exists" : "missing"}`)));
  const d = isPlainObject(f.directives) ? f.directives : {};
  const names = (v) => asArray(v).filter((x) => typeof x === "string" && x).map(oneLine);
  const joined = (v) => (names(v).length ? names(v).join(", ") : "(none)");
  lines.push("directives:");
  lines.push(`  forbidden: ${joined(d.forbidden)}`);
  lines.push(`  allowed: ${joined(d.allowed)}`);
  lines.push(`  targeted: ${joined(d.targeted)}`);
  const contested = asArray(d.contested)
    .map((c) => (typeof c === "string" ? c : isPlainObject(c) && typeof c.path === "string" ? c.path : ""))
    .filter(Boolean)
    .map(oneLine);
  if (contested.length === 0) lines.push("  contested: (none)");
  else for (const p of contested) lines.push(`  contested: ${p} (both forbidden and targeted by the rough task)`);
  return lines.join("\n");
}

/** `--answers` (JSON text or an already parsed value) -> `{ answers }` or `{ error }`. */
export function parseAnswers(raw) {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { error: ANSWERS_ERROR };
    }
  }
  if (!Array.isArray(value)) return { error: ANSWERS_ERROR };
  const answers = [];
  for (const item of value) {
    if (!isPlainObject(item)) return { error: ANSWERS_ERROR };
    if (!nonEmptyString(item.answer) || typeof item.question !== "string") return { error: ANSWERS_ERROR };
    if (item.id !== undefined && typeof item.id !== "string") return { error: ANSWERS_ERROR };
    const entry = { question: item.question, answer: item.answer };
    if (item.id !== undefined) entry.id = item.id;
    answers.push(entry);
  }
  return { answers };
}

function formatAnswers(answers) {
  const list = asArray(answers);
  if (list.length === 0) return "(none)";
  return list.map((a) => `Q: ${oneLine(a.question)}\nA: ${String(a.answer).trim()}`).join("\n\n");
}

// v3.232.1 (field, the pet's meeting transcript): an analysis asked through the pet was delivered only as the final
// message, which the operator found in the job log. Where a person reads the result in a chat that scrolls away, a
// substantial written result belongs in a file; a short answer, or an explicit "no file", stays a response. This is the
// interface's preference, never the operator's words, so it is not part of the request the contract quotes.
export const REFINE_DELIVERABLES = Object.freeze(["file"]);
export const FILE_DELIVERY_NOTE = [
  "DELIVERY (set by the interface the operator uses, not written by the operator): the operator reads results in a chat panel where the final message is short-lived and the full text ends up in a job log.",
  "When the request asks for a substantial written result - an analysis, a summary, a report, a review, notes or minutes, a plan, a comparison, conclusions with their reasoning - deliver it as a file: `result_type: \"artifact\"`, one Markdown file in the workspace listed in `allowed_paths` with ` (create)`, named after its subject (for example `meeting-analysis.md`, or the source file's name with `-analysis`), at the workspace root or beside the files the request concerns, never an existing file; an `artifact` criterion names that path and what the file must contain. The final message then gives a short summary and the file's path.",
  "Keep `result_type: \"response\"` with no file when the operator asks for a short answer, a quick conclusion, a yes or no, an explanation in a few sentences, or says not to create a file (answer in the chat, no document). A code or behaviour change is decided as usual. Do not ask where to save the file; choose the name yourself and record it in `assumptions`."
].join(" ");

/** The one prompt of a round: the `task-refine` directive asset with its five placeholders filled. */
export function buildRefinePrompt({ task, facts, answers = null, round = 1, maxQuestions = DEFAULT_MAX_QUESTIONS, env = process.env, deliverable = null } = {}) {
  return interpolateTemplate(loadDirective("task-refine"), {
    ROUND: String(round),
    MAX_QUESTIONS: String(maxQuestions),
    FACTS: buildFactBlock(facts),
    TASK: String(task ?? "").trim(),
    ANSWERS: round >= 2 ? formatAnswers(answers) : "(none)",
  })+(deliverable === "file" ? "\n\n"+FILE_DELIVERY_NOTE : "")+"\n\n"+modelLanguageInstruction(env);
}

function normalizeOptions(raw) {
  const out = [];
  for (const o of asArray(raw)) {
    if (typeof o === "string") {
      if (o.trim()) out.push({ value: o.trim(), label: o.trim() });
    } else if (isPlainObject(o)) {
      const value = typeof o.value === "string" ? o.value.trim() : "";
      const label = typeof o.label === "string" ? o.label.trim() : "";
      if (value || label) out.push({ value: value || label, label: label || value });
    }
  }
  return out;
}

/**
 * The model's reply -> `{ card, questions }` or `{ error }`. Fences tolerated; the card is the RAW object (the
 * caller normalises it). No repair: anything that is not the contract is an error.
 */
export function parseRefineReply(raw) {
  if (typeof raw !== "string") return { error: "the reply is not text" };
  let body = raw.trim();
  if (!body) return { error: "the reply is empty" };
  const fenced = body.match(/^```[A-Za-z]*[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/);
  if (fenced) body = fenced[1].trim();
  let value;
  try {
    value = JSON.parse(body);
  } catch (err) {
    return { error: `the reply is not JSON: ${err?.message ?? err}` };
  }
  if (!isPlainObject(value)) return { error: "the reply is not a JSON object" };
  if (!isPlainObject(value.card)) return { error: "the reply has no card object" };
  const questions = [];
  for (const q of asArray(value.questions)) {
    if (!isPlainObject(q) || !nonEmptyString(q.question)) continue;
    const options = normalizeOptions(q.options);
    questions.push({
      question: q.question.trim(),
      kind: options.length ? "choice" : "text",
      options,
      why: typeof q.why === "string" ? q.why : "",
      suggested: normalizeSuggested(q.suggested, options),
      ...(["material", "minor"].includes(q.impact) ? { impact: q.impact } : {}),
    });
  }
  return { card: value.card, questions };
}

// The FACTS backstop: two deliberate rules, nothing more (design, "Risks"). JS `\b` is ASCII, so the Russian stems
// are matched without it.
const GATE_EN_A = /\b(test|tests|gate|build)\b/i;
const GATE_EN_B = /\b(command|run|script|which)\b/i;
const GATE_RU_A = /(\u043a\u043e\u043c\u0430\u043d\u0434|\u0437\u0430\u043f\u0443\u0441\u043a|\u0441\u043a\u0440\u0438\u043f\u0442)/i; // команд|запуск|скрипт
const GATE_RU_B = /(\u0442\u0435\u0441\u0442|\u0433\u0435\u0439\u0442|\u0441\u0431\u043e\u0440\u043a)/i; // тест|гейт|сборк
const EXISTS_RE = /\b(exist|exists|present)\b|\u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443|\u0435\u0441\u0442\u044c \u043b\u0438/i; // существу|есть ли

const slashLower = (s) => String(s).replace(/\\/g, "/").toLowerCase();

// FEEDBACK (IDE field retest, 2026-10-22): an overview was asked whether to execute mvn -q test. A workspace gate
// is not authority to run it for content. Filter execution-permission/command-selection questions BEFORE factAnswer,
// otherwise the same unsolicited gate returns as a Known assumption. A discussion ABOUT tests is still content;
// actual command criteria and legacy/change/mixed cards retain their verification questions.
function contentVerificationQuestion(card, question, facts) {
  if (!["response", "artifact"].includes(card.result_type) || card.acceptance.some((a) => a.verification === "command")) return false;
  const text = String(question).trim();
  if (/(?:\b(?:explain|describe|cover|include|mention|compare)\b.{0,60}\b(?:how|why|which)\b)|(?:(?:объясн|опис|рассказ|освет|упомян|включ).{0,60}(?:как|почему|какие))/iu.test(text)) return false;
  const gate = typeof facts?.gate?.command === "string" ? facts.gate.command.trim() : "";
  const verification = GATE_EN_A.test(text) || GATE_RU_B.test(text) || (gate.length > 0 && text.toLowerCase().includes(gate.toLowerCase()));
  if (!verification) return false;
  const execution = /\b(?:run|execute|launch|command|script)\b|запуск|запуст|выполн|прогон|команд/iu.test(text);
  const permission = /\b(?:(?:should|must|shall|can|may)\s+(?:I|we)|do\s+(?:I|we)\s+need|(?:do|would)\s+you\s+(?:want|need|like))\b|(?:нужно|надо|следует|требуется|необходимо|обязательно|можно|запускать|выполнять|прогонять)\s+ли/iu.test(text);
  const selection = /\b(?:which|what)\s+(?:test\s+)?(?:command|script)\b|как(?:ой|ую|им)\s+(?:тестов\S*\s+)?(?:команд|скрипт)/iu.test(text);
  if (selection && /\b(?:describe|explain|document|cover|include|mention|compare|show)\b|опис|объясн|рассказ|показа|упомян|включ/iu.test(text)) return false;
  return execution && (permission || selection);
}

const SAFE_TRANSPORT_CAUSES = new Set([
  "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "EPIPE",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_ABORTED",
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_SSL_WRONG_VERSION_NUMBER", "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", "AbortError", "TimeoutError"
]);

const safeErrorField = (error, field) => { try { return error?.[field]; } catch { return undefined; } };

// FEEDBACK (same field retest): Setup's GET succeeded while model POST failed. Keep the real safe cause code rather
// than reducing every transport failure to "fetch failed"; never turn arbitrary nested provider text into diagnostics.
function refineCallFailure(error, env) {
  const raw = typeof error === "string" ? error : safeErrorField(error, "message");
  const message = typeof raw === "string" && raw.length <= 8192 ? raw : "provider request failed";
  const clean = redactSecrets(message, env).replace(/\b(?:https?|socks5h?):\/\/[^\s<>"']+/giu, "[endpoint]")
    .replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 512);
  const codes = new Set(), seen = new Set(), queue = [{ error, depth: 0 }];
  for (let n = 0; queue.length && n < 16 && codes.size < 5; n++) {
    const item = queue.shift(), value = item.error;
    if (!value || typeof value !== "object" || seen.has(value) || item.depth > 5) continue;
    seen.add(value);
    for (const field of ["code", "name"]) {
      const code = safeErrorField(value, field);
      if (SAFE_TRANSPORT_CAUSES.has(code) && codes.size < 5) codes.add(code);
    }
    queue.push({ error: safeErrorField(value, "cause"), depth: item.depth + 1 });
    const errors = safeErrorField(value, "errors");
    if (Array.isArray(errors)) for (const child of errors.slice(0, 8)) queue.push({ error: child, depth: item.depth + 1 });
  }
  return `model call failed: ${clean || "provider request failed"}${codes.size ? ` (${[...codes].join(", ")})` : ""}`;
}

/** The fact that answers `question`, as its `Known:` assumption, or null. */
function factAnswer(question, facts) {
  const f = isPlainObject(facts) ? facts : {};
  // v3.194.0 (ENG-12 facts-filter probe): answer only the narrow PRESENT build-tool question, not a choice
  // about future architecture. One manifest family is evidence; mixed Maven/Gradle stays ambiguous.
  if (/^(?:(?:which|what) (?:build tool|build system) (?:does (?:this|the) project use|is used(?: in (?:this|the) project)?)|(?:какая система сборки|какой инструмент сборки) используется(?: в (?:этом )?проекте)?)\s*\??$/iu.test(question.trim())) {
    const tree=asArray(f.tree);const tools=[];
    if(tree.includes("pom.xml"))tools.push("Maven");
    if(tree.includes("build.gradle")||tree.includes("build.gradle.kts"))tools.push("Gradle");
    if(tools.length===1)return `Known: the project build tool is ${tools[0]}`;
  }
  if (isPlainObject(f.gate) && nonEmptyString(f.gate.command)) {
    if (knownCommandQuestion(question) && (GATE_EN_A.test(question) || GATE_RU_B.test(question))) {
      return `Known: the gate is \`${f.gate.command}\``;
    }
  }
  if (EXISTS_RE.test(question)) {
    const q = slashLower(question);
    const hit = asArray(f.paths).find((p) => isPlainObject(p) && nonEmptyString(p.path) && q.includes(slashLower(p.path)));
    if (hit) return hit.exists ? `Known: ${hit.path} exists` : `Known: ${hit.path} does not exist`;
  }
  return null;
}

const normText = (s) => String(s).toLowerCase().replace(/\s+/g, " ").trim();

const namedBy = (finding, assumptions) => {
  const subject = String(finding.subject ?? "").toLowerCase();
  if (!subject) return false;
  return assumptions.some((a) => String(a).toLowerCase().includes(subject));
};

// v3.186.0 (question-suggestions, D1): the engine's own questions suggest a SAFE default where one exists - a contested
// path or a render mismatch is left alone unless the operator says otherwise; how something is verified has no safe
// guess, so the text question suggests nothing.
const LEAVE_LABEL = CHOICE_OPTIONS.find((o) => o.value === "leave").label;

function findingQuestion(finding, russian = false) {
  if (CHOICE_CODES.has(finding.code)) {
    return {
      question: `${finding.detail}: edit it or leave it alone?`,
      kind: "choice",
      options: CHOICE_OPTIONS.map((o) => ({ ...o })),
      why: finding.detail,
      suggested: LEAVE_LABEL,
    };
  }
  return { question: `${russian ? `Как проверить ${finding.subject} в этом окружении?` : `How is ${finding.subject} verified here?`} ${finding.detail}`, kind: "text", options: [], why: finding.detail, suggested: "" };
}

function countByCode(findings) {
  const out = {};
  for (const f of findings) out[f.code] = (out[f.code] ?? 0) + 1;
  return out;
}

const pushOnce = (list, seen, item) => {
  if (seen.has(item)) return;
  seen.add(item);
  list.push(item);
};

function errorResult({ reason, round, task, facts, source = null }) {
  return {
    v: 1,
    status: "error",
    reason,
    round,
    task,
    questions: [],
    card: null,
    text: null,
    flags: null,
    facts,
    findings: [],
    assumptions: [],
    stats: null,
    usage: null,
    // task-result-contract: the human's words survive even a failed round
    source,
    contract: null,
  };
}

// task-result-contract (field report 2026-10-21): the operator answered the language question and the card came back
// in English. The answer is the operator's, not the model's: a typed card's language follows it, and a contradiction
// is said as `task-contract-conflict`, never silently resolved either way.
function reconcileLanguage(card, source, env) {
  const answer = languageAnswer(source);
  if (typeof card.result_type !== "string") return { card, findings: [] };
  if (!answer) return { card: card.output_language?card:{...card,output_language:resolveModelLanguage(env).language}, findings: [] };
  const wanted = String(answer).trim().slice(0, 32);
  const have = card.output_language;
  if (!have) return { card: { ...card, output_language: wanted }, findings: [] };
  const a = languageScript(have);
  const b = languageScript(wanted);
  if (a && b && a !== b) {
    return {
      card: { ...card, output_language: wanted },
      findings: [{ code: CONFLICT_CODE, severity: "warning", subject: "output_language", detail: `the card said ${have} but the operator answered "${wanted}" - the operator's answer is kept` }],
    };
  }
  return { card, findings: [] };
}

// A response-only card that also asks to write paths contradicts itself: the human asked for an answer.
function authorityFindings(card) {
  if (card.result_type !== "response") return [];
  if (!Array.isArray(card.allowed_paths) || card.allowed_paths.length === 0) return [];
  return [{ code: CONFLICT_CODE, severity: "blocking", subject: "ALLOWED PATHS", detail: `a response-only card names write paths (${card.allowed_paths.join(", ")}); make it a change or drop the paths` }];
}

/**
 * One round of `refine`: one normal `ask(prompt)`, then at most one bounded SCHEMA RECOVERY `ask` when the reply
 * fails to parse/normalise or carries an authority fault; the recovery may only repair the contract of the SAME
 * original request and answers (constraints, language and authority preserved), and the model asker supplies the
 * same caller's budget/deadline limit. Resolves to
 * `{ v: 1, status, round, task, questions, card, text, flags, facts, findings, assumptions, stats, usage }`.
 */
export async function runRefine({ task, answers = null, assume = false, facts, ask, env = process.env, exists = null, workspaceRoot = null, deliverable = null } = {}) {
  const round = answers ? 2 : 1;
  const { maxQuestions } = resolveRefine(env);
  // task-result-contract round 2: an over-limit request is refused by name, never clipped and never a crash.
  let source;
  try {
    source = buildSource({ task, answers });
  } catch (err) {
    return errorResult({ reason: `${CONFLICT_CODE}: ${err?.message ?? err}`, round, task, facts, source: null });
  }
  const scope = clarificationScope(source);
  const prompt = buildRefinePrompt({ task, facts, answers, round, maxQuestions, env, deliverable });

  let reply;
  try {
    reply = await withModelStage("preparation", () => ask(prompt));
  } catch (err) {
    return errorResult({ reason: refineCallFailure(err, env), round, task, facts, source });
  }
  let replyText = typeof reply === "string" ? reply : isPlainObject(reply) ? reply.text : undefined;
  let usage = isPlainObject(reply) && reply.usage !== undefined ? reply.usage : null;
  let parsed=parseRefineReply(replyText), normalized=parsed.error?{error:parsed.error}:normalizeCard(parsed.card);
  let recoveryAttempts=0;
  // ENG-30: field JSON/schema failures may recover once through the same caller's budget/deadline.
  // The engine never invents a replacement card or accepts a broader authority to make it valid.
  // Field Arcade: valid JSON may still contain an invalid typed artifact path or
  // contradictory rendered authority. Recover that schema once before offering it.
  const authorityError=normalized.error?null:clarificationScopeProblem(normalized.card, scope) ?? (authorityFindings(normalized.card).length?
    "a response-only card must have no write paths":contractFromCard(normalized.card,{task,answers}).error??
    lintCard(normalized.card,renderCard(normalized.card),facts,{env,exists,workspaceRoot}).find(f=>f.code==="render-mismatch")?.detail);
  if(normalized.error||authorityError) {
    recoveryAttempts++;
    try {
      const fixed=await withModelStage("schema-recovery", () => ask(prompt+"\n\nSCHEMA RECOVERY (one attempt): "+String(normalized.error||authorityError).slice(0,500)+
        "\nReturn corrected JSON/card data for the SAME original request and answers. Preserve all constraints, language and authority; do not change a response into a code change or add tests. Normal review remains required."));
      replyText=typeof fixed==="string"?fixed:fixed?.text;
      if(fixed?.usage) {const combined={...(usage??{})};for(const [key,value] of Object.entries(fixed.usage))if(typeof value==="number")combined[key]=(typeof combined[key]==="number"?combined[key]:0)+value;usage=combined;}
      parsed=parseRefineReply(replyText);normalized=parsed.error?{error:parsed.error}:normalizeCard(parsed.card);
    } catch(error) {return {...errorResult({reason:refineCallFailure(error,env),round,task,facts,source}),recoveryAttempts};}
  }
  if(normalized.error)return {...errorResult({reason:parsed.error??`the model's card was rejected: ${normalized.error}`,round,task,facts,source}),recoveryAttempts};
  const scopeProblem = clarificationScopeProblem(normalized.card, scope);
  if (scopeProblem) return {...errorResult({reason: `${CONFLICT_CODE}: ${scopeProblem}`, round, task, facts, source}), recoveryAttempts};

  const reconciled = reconcileLanguage(normalized.card, source, env);
  const card = reconciled.card;
  const id = cardId(task);
  const firstText = renderCard(card, { id });
  // `exists` (the command layer's real workspace check) is what makes a path the MODEL wrote checkable: the facts never saw it.
  const firstFindings = [...lintCard(card, firstText, facts, { env, exists, workspaceRoot }), ...reconciled.findings, ...authorityFindings(card)];

  // The model's questions, minus what a fact answers.
  const known = [];
  const knownSeen = new Set();
  let droppedByFacts = 0;
  const modelQuestions = [];
  for (const q of parsed.questions) {
    if (source.answers.some(a => normText(a.question) === normText(q.question))) continue;
    if (contentVerificationQuestion(card, q.question, facts)) continue;
    const fact = factAnswer(q.question, facts);
    if (fact) {
      droppedByFacts += 1;
      pushOnce(known, knownSeen, fact);
      continue;
    }
    if (changesWork(q, scope)) modelQuestions.push(q);
  }

  // The blocking findings no card assumption already names.
  const openFindings = firstFindings.filter((f) => f.severity === "blocking" && !namedBy(f, card.assumptions));

  // Merge (model first), de-duplicate on normalised text, number, cap.
  const merged = [];
  const textSeen = new Set();
  for (const q of [...modelQuestions.map((q) => ({ ...q, from: "model" })), ...openFindings.map((f) => ({ ...findingQuestion(f, languageScript(card.output_language) === "cyrillic"), from: "finding" }))]) {
    const key = normText(q.question);
    if (textSeen.has(key)) continue;
    textSeen.add(key);
    merged.push(q);
  }
  const numbered = merged.map((q, i) => ({ id: `q${i + 1}`, question: q.question, kind: q.kind, options: q.options, why: q.why, suggested: q.suggested ?? "", from: q.from }));
  // The cap: the first maxQuestions are asked; the rest are listed as `Open:` once the run is ready (below).
  const kept = numbered.slice(0, maxQuestions);

  // v3.186.0 (question-suggestions): `suggestions_offered` counts the RETURNED questions that carry a suggestion (0 when ready).
  const stats = (questionsAsked, assumptionCount, finalFindings, suggestionsOffered = 0) => ({
    recovery_attempts: recoveryAttempts,
    questions_asked: questionsAsked,
    questions_dropped_by_facts: droppedByFacts,
    findings_by_code: countByCode(firstFindings),
    assumptions: assumptionCount,
    lint_passed: !finalFindings.some((f) => f.severity === "blocking"),
    suggestions_offered: suggestionsOffered,
  });
  const shape = ({ id: qid, question, kind, options, why, suggested }) => ({ id: qid, question, kind, options, why, suggested: typeof suggested === "string" ? suggested : "" });

  if (round === 1 && !assume && kept.length > 0) {
    const questions = kept.map(shape);
    return {
      v: 1,
      status: "questions",
      round,
      task,
      questions,
      card: null,
      text: null,
      flags: null,
      facts,
      findings: firstFindings,
      assumptions: [],
      stats: stats(questions.length, 0, firstFindings, questions.filter((q) => q.suggested !== "").length),
      usage,
      source,
      contract: null,
    };
  }

  // READY. Nothing is asked: every doubt becomes a listed assumption, each once, in the contract's order. A model
  // question becomes `Open:` (whether or not it fitted the cap - nobody is asked it now); a finding becomes
  // `Unresolved:` - its question is not repeated as `Open:`, so one doubt is listed once.
  const assumptions = [];
  const seen = new Set();
  for (const a of card.assumptions) pushOnce(assumptions, seen, a);
  for (const k of known) pushOnce(assumptions, seen, k);
  for (const q of numbered) if (q.from === "model") pushOnce(assumptions, seen, `Open: ${q.question}`);
  for (const f of openFindings) pushOnce(assumptions, seen, `Unresolved: ${f.detail}`);
  for (const f of firstFindings) if (f.severity === "warning") pushOnce(assumptions, seen, `Warning: ${f.detail}`);

  // v3.179.0 (task-refine): a path in BOTH lists is never rendered in both (the v3.176.0 contradiction). The card keeps it ALLOWED (it is the
  // task's target), drops it from FORBIDDEN, and the assumption above says so; it also leaves `flags.forbidden`, which prose could not lift anyway.
  // FEEDBACK (Arcade field): a second round/assume must not silently lift a ban
  // or turn invalid acceptance into a ready card. Keep the conflict for correction.
  const finalCard = { ...card, assumptions };
  const text = renderCard(finalCard, { id });
  const findings = [...lintCard(finalCard, text, facts, { env, exists, workspaceRoot }), ...reconciled.findings, ...authorityFindings(finalCard)];
  // task-result-contract: the reviewed card plus the human source as ONE validated contract (null for a legacy card).
  const built = contractFromCard(finalCard, { task, answers });
  if (built.error) findings.push({ code: CONFLICT_CODE, severity: "blocking", subject: "result contract", detail: built.error });
  if (findings.some(f => f.severity === "blocking")) {
    const russian=languageScript(finalCard.output_language)==="cyrillic";
    const reason=(russian?"Карточка требует исправления: ":"Task card needs correction: ")+findings.filter(f=>f.severity==="blocking").map(f=>f.detail).join("; ");
    return {...errorResult({reason,round,task,facts,source}),findings,assumptions,stats:stats(0,assumptions.length,findings),usage};
  }
  return {
    v: 1,
    status: "ready",
    round,
    task,
    questions: [],
    card: finalCard,
    text,
    flags: deriveFlags(finalCard, facts),
    facts,
    findings,
    assumptions,
    stats: stats(0, assumptions.length, findings),
    usage,
    source,
    contract: built.contract ?? null,
  };
}
