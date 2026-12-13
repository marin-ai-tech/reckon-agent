// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.177.0 (OpenSpec change `review-debate`, part B — multi-agent debate). Quote-integrity proves a finding's QUOTE
// exists; cross-examination fires only when the citation failed. A real quote under a wrong conclusion shipped as
// written. For the most severe findings this stages a debate: the finding's author argues as CRITIC in numbered points,
// a fresh DEFENDER must answer BY ID, up to R exchanges, then ONE JUDGE — a model other than the critic's and the
// defender's — reads the exchange and the engine's own findings about it, and writes an outcome.
//
// The rules a debate usually states to the judge are CODE here, decided from the parsed turns: a reply that names no
// point, or repeats what it already said to the same point, is a NON-ANSWER; a point nobody answered is UNANSWERED; a
// defender's quote is checked against the tree. The judge is SHOWN those facts — a model told "ignore repetition" can
// still be moved by it, and the engine can simply count it.
//
// THE JUDGE ONLY ADDS LINES. `applyDebate` returns a copy of the review with a note appended to each debated finding's
// body; severity, confidence, `verdict` and the exit status are untouched. A `rejected` outcome is information the
// operator weighs, in the same "annotate, never drop" posture as cross-examination.
//
// Pure module: every model call and the tree lookups are injected by the companion, so everything is unit-testable.

import { loadDirective } from "./directive-assets.mjs";
import { interpolateTemplate } from "./prompts.mjs";
import { modelIdentity } from "./judge-context.mjs";

export const DEBATE_DEFAULT_ROUNDS = 2;
export const DEBATE_DEFAULT_MAX_FINDINGS = 3;
export const DEBATE_HARD_MAX_ROUNDS = 3;
export const DEBATE_HARD_MAX_FINDINGS = 5;
export const DEBATE_OUTCOMES = new Set(["upheld", "rejected", "unresolved"]);
const MAX_POINTS = 4;
const REPEAT_OVERLAP = 0.9;

const clampInt = (raw, lo, hi, dflt) => {
  const n = Number.parseInt(String(raw ?? "").trim(), 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const truthy = (v) => /^(?:1|true|yes|on)$/i.test(String(v ?? "").trim());

/**
 * What the operator asked for. Enabled by `RECKON_DEBATE=1`, `--debate` (`flag`) or the MCP `debate` argument (the
 * latter two arrive as `flag`). The judge model is separate: `RECKON_DEBATE_JUDGE_MODEL` (+ `_BASE_URL`, `_API_KEY`).
 */
export function resolveDebate(env = process.env, { flag = false } = {}) {
  const model = String(env?.RECKON_DEBATE_JUDGE_MODEL ?? "").trim();
  return {
    enabled: Boolean(flag) || truthy(env?.RECKON_DEBATE),
    rounds: clampInt(env?.RECKON_DEBATE_ROUNDS, 1, DEBATE_HARD_MAX_ROUNDS, DEBATE_DEFAULT_ROUNDS),
    maxFindings: clampInt(env?.RECKON_DEBATE_MAX_FINDINGS, 1, DEBATE_HARD_MAX_FINDINGS, DEBATE_DEFAULT_MAX_FINDINGS),
    judge: model
      ? {
          model,
          baseUrl: String(env?.RECKON_DEBATE_JUDGE_BASE_URL ?? "").trim() || null,
          apiKey: String(env?.RECKON_DEBATE_JUDGE_API_KEY ?? "").trim() || null
        }
      : null
  };
}

/**
 * Why a debate cannot run, as the report line — or null when it can. A judge that is the critic's or the defender's
 * model is not a second opinion; a missing judge model is a missing seat.
 */
export function debateSkipReason({ debate, criticModels = [], defenderModel = "" } = {}) {
  if (!debate?.judge) return "Debate skipped: RECKON_DEBATE_JUDGE_MODEL is not set";
  const judge = modelIdentity(debate.judge.model);
  const sameCritic = Boolean(judge) && (criticModels ?? []).some((m) => modelIdentity(m) === judge);
  const sameDefender = Boolean(judge) && modelIdentity(defenderModel) === judge;
  if (sameCritic || sameDefender) {
    const who = sameCritic && sameDefender ? "the critic and the defender" : sameCritic ? "the critic" : "the defender";
    return `Debate skipped: the judge model ${debate.judge.model} is the same model as ${who}`;
  }
  return null;
}

const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

/** The findings worth a debate: `critical` / `high`, most severe (then most confident) first, at most `max`. */
export function debateTargets(review, max = DEBATE_DEFAULT_MAX_FINDINGS) {
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  return findings
    .map((finding, index) => ({ index, finding }))
    .filter(({ finding }) => finding && (finding.severity === "critical" || finding.severity === "high"))
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] ||
        (Number(b.finding.confidence) || 0) - (Number(a.finding.confidence) || 0) ||
        a.index - b.index
    )
    .slice(0, Math.max(1, Math.min(max, DEBATE_HARD_MAX_FINDINGS)));
}

/** The most model calls a debate of `findings` findings and `rounds` rounds can make: F × (2R + 1). */
export const debateCeiling = (findings, rounds) => findings * (2 * rounds + 1);
export const debateCeilingLine = (findings, rounds) =>
  `Debate: up to ${debateCeiling(findings, rounds)} model call(s) (${findings} finding(s) × (2 × ${rounds} + 1))`;

// ── parsing ────────────────────────────────────────────────────────────────────────────────────────────────

function parseJsonObject(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const stripped = text.startsWith("```") ? text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim() : text;
  try {
    const data = JSON.parse(stripped);
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}
const clip = (s, n) => String(s ?? "").trim().slice(0, n);

/** `{ withdraw, points: [text] }` or null when the reply is not the contract. */
export function parseCriticReply(raw) {
  const data = parseJsonObject(raw);
  if (!data) return null;
  const points = (Array.isArray(data.points) ? data.points : [])
    .map((p) => clip(typeof p === "string" ? p : p?.text, 600))
    .filter(Boolean)
    .slice(0, MAX_POINTS);
  const withdraw = data.withdraw === true;
  if (!withdraw && points.length === 0) return null;
  return { withdraw, points };
}

/** `{ concede, replies: [{ to, text, evidence|null }] }` or null. */
export function parseDefenderReply(raw) {
  const data = parseJsonObject(raw);
  if (!data) return null;
  const replies = (Array.isArray(data.replies) ? data.replies : [])
    .filter((r) => r && typeof r === "object")
    .map((r) => {
      const ev = r.evidence && typeof r.evidence === "object" ? r.evidence : null;
      return {
        to: clip(r.to, 16),
        text: clip(r.text, 800),
        evidence: ev && typeof ev.file === "string" && typeof ev.quote === "string" && ev.quote.trim()
          ? { file: ev.file.trim(), line_start: Number(ev.line_start) || 1, line_end: Number(ev.line_end) || Number(ev.line_start) || 1, quote: clip(ev.quote, 600) }
          : null
      };
    });
  const concede = data.concede === true;
  if (!concede && replies.length === 0) return null;
  return { concede, replies };
}

/** `{ outcome, critic_quality, defender_quality, rationale }` or null. */
export function parseJudgeReply(raw) {
  const data = parseJsonObject(raw);
  if (!data) return null;
  const outcome = String(data.outcome ?? "").trim().toLowerCase();
  if (!DEBATE_OUTCOMES.has(outcome)) return null;
  const score = (v) => Math.min(5, Math.max(0, Math.round(Number(v)))) || 0;
  const rationale = clip(String(data.rationale ?? "").replace(/\s+/g, " "), 240);
  return { outcome, critic_quality: score(data.critic_quality), defender_quality: score(data.defender_quality), rationale };
}

// ── the rules the engine enforces ──────────────────────────────────────────────────────────────────────────

const normText = (t) => String(t ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function tokenOverlap(a, b) {
  const A = new Set(normText(a).split(" ").filter(Boolean));
  const B = new Set(normText(b).split(" ").filter(Boolean));
  if (A.size === 0 || B.size === 0) return 0;
  let shared = 0;
  for (const t of A) if (B.has(t)) shared += 1;
  return shared / Math.max(A.size, B.size);
}
export function isRepeat(previous, current) {
  if (!previous) return false;
  return normText(previous) === normText(current) || tokenOverlap(previous, current) >= REPEAT_OVERLAP;
}

/**
 * The defender's reply, judged by the engine.
 * - `knownIds`: every point stated so far (a reply may revisit an old point); `latestIds`: the latest argument's points.
 * - `previousByPoint`: id → the defender's previous reply text to that id.
 * A NON-ANSWER names no known point, or repeats its previous reply to the same point, or says nothing. A point of the
 * latest argument that no true answer addresses is UNANSWERED. Returns { answers, nonAnswers, unanswered }.
 */
export function classifyReplies({ replies = [], knownIds = [], latestIds = [], previousByPoint = new Map() } = {}) {
  const known = new Set(knownIds);
  const answers = [];
  const nonAnswers = [];
  for (const r of replies) {
    if (!r.text) nonAnswers.push({ ...r, reason: "empty" });
    else if (!known.has(r.to)) nonAnswers.push({ ...r, reason: "unknown-point" });
    else if (isRepeat(previousByPoint.get(r.to), r.text)) nonAnswers.push({ ...r, reason: "repeat" });
    else answers.push(r);
  }
  const answered = new Set(answers.map((a) => a.to));
  return { answers, nonAnswers, unanswered: latestIds.filter((id) => !answered.has(id)) };
}

// ── prompts ────────────────────────────────────────────────────────────────────────────────────────────────

export function describeFinding(finding) {
  const f = finding ?? {};
  const range = f.line_start ? `:${f.line_start}${f.line_end && f.line_end !== f.line_start ? `-${f.line_end}` : ""}` : "";
  return [
    `[${f.severity ?? "?"}] ${f.title ?? "(untitled)"} (${f.file ?? "?"}${range})`,
    String(f.body ?? "").trim(),
    f.recommendation ? `Recommendation: ${f.recommendation}` : ""
  ].filter(Boolean).join("\n");
}
const pointsText = (points) => points.map((p) => `${p.id}: ${p.text}`).join("\n");

function historyText(rounds) {
  return rounds
    .map((r) => {
      const lines = [`— Round ${r.round}`, `Critic:\n${pointsText(r.points)}`];
      if (r.reply) {
        const rep = r.reply.items.map((i) => `${i.to || "(no id)"}${i.kind === "non-answer" ? ` [non-answer: ${i.reason}]` : ""}: ${i.text}${i.evidenceStatus ? ` [evidence ${i.evidenceStatus}]` : ""}`);
        lines.push(`Defender${r.reply.concede ? " (CONCEDES)" : ""}:\n${rep.join("\n") || "(no reply items)"}`);
        if (r.reply.unanswered.length) lines.push(`Left unanswered by the defender: ${r.reply.unanswered.join(", ")}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

export function buildCriticPrompt({ finding, rounds }) {
  const round = rounds.length + 1;
  const instruction =
    round === 1
      ? "ROUND 1: state your case for this finding."
      : `ROUND ${round}: the debate so far —\n${historyText(rounds)}\n\nAnswer what the defender actually said. Drop a point the defender refuted; do not restate a point it answered unless you add NEW evidence from the code. If the finding no longer stands, withdraw it.`;
  return interpolateTemplate(loadDirective("review-debate-critic"), { FINDING: describeFinding(finding), ROUND_INSTRUCTION: instruction });
}

export function buildDefenderPrompt({ finding, rounds, code }) {
  const latest = rounds[rounds.length - 1];
  const earlier = rounds.slice(0, -1);
  return interpolateTemplate(loadDirective("review-debate-defender"), {
    FINDING: describeFinding(finding),
    POINTS: pointsText(latest.points),
    HISTORY: earlier.length ? `EARLIER IN THE DEBATE\n${historyText(earlier)}` : "",
    CODE: String(code ?? "")
  });
}

export function judgeFacts(rounds) {
  const facts = [];
  for (const r of rounds) {
    if (!r.reply) continue;
    for (const i of r.reply.items) if (i.kind === "non-answer") facts.push(`Round ${r.round}: the defender's reply to "${i.to || "(no id)"}" is a NON-ANSWER (${i.reason}).`);
    for (const id of r.reply.unanswered) facts.push(`Round ${r.round}: point ${id} was left UNANSWERED.`);
    for (const i of r.reply.items) if (i.evidenceStatus === "unverified") facts.push(`Round ${r.round}: the defender's quoted evidence for ${i.to} does NOT appear at the cited location.`);
    if (r.reply.concede) facts.push(`Round ${r.round}: the defender CONCEDES.`);
  }
  return facts.length ? facts.map((f) => `- ${f}`).join("\n") : "- (none)";
}

export function buildJudgePrompt({ finding, rounds, excerpt }) {
  return interpolateTemplate(loadDirective("review-debate-judge"), {
    FINDING: describeFinding(finding),
    EXCERPT: String(excerpt ?? "(not available)"),
    TRANSCRIPT: historyText(rounds) || "(no exchange took place)",
    FACTS: judgeFacts(rounds)
  });
}

// ── the debate ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One finding's debate. `ask.critic(prompt, target)` (the target says whose session answers), `ask.defender(prompt)`, `ask.judge(prompt)` each return the raw reply text;
 * `verify(evidence) => boolean` checks a defender's quote against the tree; `excerpt(finding)` returns the cited code.
 * Never throws: a failing call ends THIS finding's debate as `unresolved` with the reason, and the review stays as it was.
 */
export async function runFindingDebate({ target, ask, verify, excerpt, code, rounds: maxRounds = DEBATE_DEFAULT_ROUNDS, onProgress } = {}) {
  const { index, finding } = target;
  const rounds = [];
  const record = {
    index,
    title: String(finding?.title ?? ""),
    severity: String(finding?.severity ?? ""),
    outcome: "unresolved",
    critic_quality: 0,
    defender_quality: 0,
    rationale: "",
    ended: "rounds",
    calls: 0,
    rounds: 0,
    nonAnswers: [],
    unanswered: [],
    unverifiedEvidence: 0,
    transcript: rounds // IDE-7: retain actual bounded rounds instead of asking the UI to infer them from prose.
  };
  const known = [];
  const previousByPoint = new Map();
  const fail = (what, error) => {
    record.outcome = "unresolved";
    record.ended = "failed";
    record.rationale = `${what} failed: ${clip(error?.message ?? error, 160)}`;
    return record;
  };

  for (let round = 1; round <= maxRounds; round += 1) {
    let criticRaw;
    try {
      record.calls += 1;
      criticRaw = await ask.critic(buildCriticPrompt({ finding, rounds }), target);
    } catch (error) {
      return fail("critic call", error);
    }
    const critic = parseCriticReply(criticRaw);
    if (!critic) {
      if (rounds.length === 0) {
        record.ended = "failed";
        record.rationale = "the critic's reply could not be read";
        return record;
      }
      break; // a garbled rebuttal: judge what was said so far
    }
    if (critic.withdraw) {
      record.ended = "withdraw";
      record.outcome = "withdrawn";
      record.rationale = "the critic withdrew the finding";
      record.rounds = rounds.length;
      return record;
    }
    const points = critic.points.map((text, i) => ({ id: `A${known.length + i + 1}`, text }));
    known.push(...points.map((p) => p.id));
    const entry = { round, points, reply: null };
    rounds.push(entry);

    let defenderRaw;
    try {
      record.calls += 1;
      defenderRaw = await ask.defender(buildDefenderPrompt({ finding, rounds, code }));
    } catch (error) {
      return fail("defender call", error);
    }
    const defender = parseDefenderReply(defenderRaw);
    if (!defender) {
      entry.reply = { concede: false, items: [], unanswered: points.map((p) => p.id) };
      record.unanswered.push(...entry.reply.unanswered);
      continue;
    }
    const verdicts = classifyReplies({ replies: defender.replies, knownIds: known, latestIds: points.map((p) => p.id), previousByPoint });
    const items = [
      ...verdicts.answers.map((a) => ({ ...a, kind: "answer" })),
      ...verdicts.nonAnswers.map((n) => ({ ...n, kind: "non-answer" }))
    ];
    for (const item of items) {
      if (item.kind === "answer") previousByPoint.set(item.to, item.text);
      if (item.evidence) {
        let ok = false;
        try {
          ok = Boolean(await verify?.(item.evidence));
        } catch {
          ok = false;
        }
        item.evidenceStatus = ok ? "verified" : "unverified";
        if (!ok) record.unverifiedEvidence += 1;
      }
    }
    entry.reply = { concede: defender.concede, items, unanswered: verdicts.unanswered };
    record.nonAnswers.push(...verdicts.nonAnswers.map((n) => ({ round, to: n.to, reason: n.reason })));
    record.unanswered.push(...verdicts.unanswered);
    onProgress?.(`Debate on "${record.title}": round ${round} — ${verdicts.answers.length} answered, ${verdicts.nonAnswers.length} non-answer(s), ${verdicts.unanswered.length} unanswered.`);
    if (defender.concede) {
      record.ended = "concede";
      break;
    }
  }
  record.rounds = rounds.length;
  if (rounds.length === 0) return record;

  let judgeRaw;
  try {
    record.calls += 1;
    judgeRaw = await ask.judge(buildJudgePrompt({ finding, rounds, excerpt: excerpt?.(finding) }));
  } catch (error) {
    return fail("judge call", error);
  }
  const judged = parseJudgeReply(judgeRaw);
  if (!judged) {
    record.rationale = "the judge's reply could not be read";
    return record;
  }
  Object.assign(record, judged);
  return record;
}

/** All debates, one finding at a time (bounded cost, bounded concurrency). Returns the payload's `debate` block. */
export async function runDebate({ review, targets, ask, verify, excerpt, code, rounds, onProgress } = {}) {
  const records = [];
  for (const target of targets ?? []) {
    records.push(await runFindingDebate({ target, ask, verify, excerpt, code, rounds, onProgress }));
  }
  return {
    enabled: true,
    skipped: null,
    rounds,
    ceiling: debateCeiling((targets ?? []).length, rounds),
    calls: records.reduce((n, r) => n + r.calls, 0),
    findings: records
  };
}

// ── what the operator reads ────────────────────────────────────────────────────────────────────────────────

const quality = (r) => `critic ${r.critic_quality}/5, defender ${r.defender_quality}/5`;
/** The one-line note on a debated finding. */
export function debateNote(record) {
  if (record.outcome === "withdrawn") return "Debate: the critic withdrew the finding (kept, as written — not removed)";
  const head = record.ended === "failed" || !record.critic_quality && !record.defender_quality && record.outcome === "unresolved"
    ? `Debate: unresolved — ${record.rationale || "no judgement"}`
    : `Debate: ${record.outcome} (${quality(record)}) — ${record.rationale || "no rationale given"}`;
  return head;
}

/** A copy of `review` with each debated finding's note appended to its body. Severity, confidence and verdict are untouched. */
export function applyDebate(review, debate) {
  if (!review || !Array.isArray(review.findings) || !debate?.findings?.length) return review;
  const notes = new Map(debate.findings.map((r) => [r.index, debateNote(r)]));
  return {
    ...review,
    findings: review.findings.map((f, i) => (notes.has(i) ? { ...f, body: `${f.body ?? ""}\n[${notes.get(i)}]` } : f))
  };
}

/** The report section: the skip line, or the block of outcomes. [] when there is nothing to say. */
export function renderDebateBlock(debate) {
  if (!debate) return [];
  if (debate.skipped) return [debate.skipped];
  const lines = [`Debate: ${debate.findings.length} finding(s), ${debate.calls} model call(s) of at most ${debate.ceiling}.`];
  for (const r of debate.findings) {
    lines.push(`- ${r.title || `finding ${r.index + 1}`}: ${debateNote(r).replace(/^Debate: /, "")}${r.nonAnswers.length ? ` [${r.nonAnswers.length} non-answer(s)]` : ""}${r.unanswered.length ? ` [${r.unanswered.length} point(s) unanswered]` : ""}${r.unverifiedEvidence ? ` [${r.unverifiedEvidence} unverified quote(s)]` : ""}`);
  }
  return lines;
}
