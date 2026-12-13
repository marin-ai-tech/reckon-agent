// SPDX-License-Identifier: AGPL-3.0-or-later
// Adversarial review PANEL (hyperresearch-inspired critics stage): N parallel critics, each reviewing the
// SAME change through a DIFFERENT lens (correctness / security / regressions / tests), merged into one
// deduplicated report. Diversity catches what redundancy can't — one generalist reviewer reliably misses
// whole failure classes; N identical reviewers mostly agree with themselves. Pure module: the companion
// wires the actual API calls in, so everything here is unit-testable offline (plan-panel.mjs pattern).

// Ordered by value: a 2-critic panel gets correctness+security, 3 adds regressions, 4 adds tests.
export const REVIEW_LENSES = [
  {
    key: "correctness",
    directive:
      "PANEL LENS — CORRECTNESS ONLY: hunt logic errors — broken edge cases, inverted/off-by-one conditions, " +
      "null/undefined/empty-input handling, wrong results vs the code's evident intent, race/ordering bugs. " +
      "Ignore style, naming, tests, and hypothetical security issues; another critic owns those."
  },
  {
    key: "security",
    directive:
      "PANEL LENS — SECURITY ONLY: hunt injection (shell/SQL/path/eval), secrets in code or logs, path traversal, " +
      "missing authorization, unsafe deserialization, untrusted input reaching a dangerous sink, SSRF. " +
      "Ignore style and generic logic bugs unless they are exploitable; another critic owns those."
  },
  {
    key: "regressions",
    directive:
      "PANEL LENS — REGRESSIONS & COMPATIBILITY ONLY: hunt what this change BREAKS for existing behavior — " +
      "changed public APIs/contracts, removed checks or fallbacks, altered defaults, serialization/format drift, " +
      "callers and consumers not updated, performance cliffs on the hot path. Ignore new-code style and new-feature gaps."
  },
  {
    key: "tests",
    directive:
      "PANEL LENS — TESTS & VERIFICATION ONLY: hunt coverage gaps in THIS change — new branches with no test, " +
      "assertions weakened/removed to keep a suite green, hollow tests that can't fail, missing negative/edge cases, " +
      "test code that games the gate rather than proving behavior. Ignore source style; cite the untested code."
  },
  {
    // Classical-formal-logic lens (inspired by EvilFreelancer/logika — Chelpanov's fallacy catalog applied to code).
    key: "logic",
    directive:
      "PANEL LENS — FORMAL LOGIC ONLY: hunt reasoning defects encoded in the conditions themselves — negation that " +
      "violates De Morgan (`!(a && b)` rewritten as `!a && !b`), contradictory or tautological conditions (a guard " +
      "that can never fire, a check that is always true), quantifier confusion (some-vs-every: an any-match used " +
      "where an all-match is required, or vice versa), unreachable branches / dead else-arms in if-else and switch " +
      "chains, boundary disagreements between related checks (`<` here but `<=` there for the same limit), and " +
      "boolean 'simplifications' that changed semantics. Quote the exact condition and show the truth-table case " +
      "it gets wrong. Ignore style and everything another critic owns."
  }
];

// RECKON_REVIEW_PANEL: 0/unset = off; 2..4 = that many critics (clamped). 1 is treated as off — a
// one-critic "panel" is just the normal single adversarial review. "on" = 3 (the sweet spot).
export function resolveReviewPanel(env = process.env) {
  const raw = String(env?.RECKON_REVIEW_PANEL ?? "").trim().toLowerCase();
  if (!raw || raw === "0" || raw === "off" || raw === "false") return 0;
  if (raw === "on" || raw === "true") return 3;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 2) return 0; // 1 critic = the ordinary single review, not a panel
  return Math.min(n, REVIEW_LENSES.length);
}

// CROSS-MODEL SEAT (ADOPTED FROM syabro/rejudge, v3.46.0). Their whole thesis: "a model rereading its own output
// tends to confirm its original decisions", so N DIFFERENT models review the same change and agreement between
// them is the evidence. Our panel is the weak configuration by that standard — every critic is the same model
// that wrote the code, and the lens directives explicitly tell each one to stay out of the others' territory, so
// agreement between them is structurally SUPPRESSED. A `[panel: flagged by 2/5 critics]` note is a finding that
// straddled a lens boundary, not an independent confirmation, and it has been reading as the latter.
//
// RECKON_REVIEW_MODEL adds ONE seat running a different model, deliberately WITHOUT a lens: a generalist
// reviewing the same change, the way rejudge's reviewers do. That is the only arrangement in which overlap can
// happen by construction, so it is the only one in which consensus means what the note says.
//
// Inert unless the model is named. Base URL and key fall back to the engine's own when the second model lives on
// the same OpenAI-compatible provider.
export function resolveCrossModelReviewer(env = process.env) {
  const model = String(env?.RECKON_REVIEW_MODEL ?? "").trim();
  if (!model) return null;
  const baseUrl = String(env?.RECKON_REVIEW_BASE_URL ?? "").trim();
  const apiKey = String(env?.RECKON_REVIEW_API_KEY ?? "").trim();
  return { model, baseUrl: baseUrl || null, apiKey: apiKey || null };
}

// WHY A CRITIC DROPPED (v3.48.0, the useful half of skales' "LLM profiles"). skales ships a static per-model
// table of tool-calling quirks; we do not need a table, we need the REASON. The panel filtered
// `settled.filter(s => s.status === "fulfilled")` and threw every rejection's `reason` away, so the operator got
// "1 critic dropped" and nothing else — and for the cross-model seat (v3.46.0) that meant a second model
// configured with a wrong key, a wrong URL, or a provider that rejects `response_format` failed SILENTLY and
// FOREVER. A dropped critic is now named, with its reason and the knob that fixes it.

// The request options our engine sends that another OpenAI-compatible provider may refuse outright. When a
// foreign seat fails on one of these, retrying once WITHOUT them is worth more than any profile table.
export function looksLikeRequestShapeRejection(reason) {
  return /\b400\b|response_format|json_object|unsupported|not supported|invalid.{0,20}(parameter|argument|request|field)/i.test(
    String(reason ?? "")
  );
}

// A one-line hint aimed at the knob that actually fixes it, or null when the reason says nothing recognisable.
export function dropHint(reason) {
  const s = String(reason ?? "");
  if (/\b401\b|\b403\b|unauthor|forbidden|api[_ -]?key|invalid.{0,12}key|authentication/i.test(s)) {
    return "the endpoint rejected the credentials — check RECKON_REVIEW_API_KEY (it falls back to the engine's own key, which another provider will not accept)";
  }
  if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|fetch failed|socket/i.test(s)) {
    return "the endpoint was unreachable — check RECKON_REVIEW_BASE_URL";
  }
  if (/\b404\b|no such model|model.{0,20}(not found|does not exist|unknown)/i.test(s)) {
    return "the endpoint does not know that model — check RECKON_REVIEW_MODEL against the provider's own model ids";
  }
  if (looksLikeRequestShapeRejection(s)) {
    return "the provider refused a request option we send (most often `response_format`); the seat is retried once without it";
  }
  return null;
}

const cleanReason = (reason, redact) => {
  const raw = String(reason?.message ?? reason ?? "").replace(/\s+/g, " ").trim();
  const safe = typeof redact === "function" ? String(redact(raw)) : raw;
  return safe.length > 220 ? `${safe.slice(0, 217)}...` : safe || "no reason reported";
};

/**
 * Pair each seat with what became of it. `seats` is [{ label, model }] parallel to `settled` (the Promise
 * .allSettled array). Returns only the DROPS: [{ critic, model, reason, hint }].
 * `redact` (optional) is applied to every reason before it is shown — an endpoint error can echo a key.
 */
export function describeCriticDrops(seats, settled, redact) {
  const out = [];
  (Array.isArray(settled) ? settled : []).forEach((entry, i) => {
    const seat = seats?.[i] ?? {};
    if (entry?.status === "rejected") {
      const reason = cleanReason(entry.reason, redact);
      out.push({ critic: seat.label ?? `critic ${i + 1}`, model: seat.model ?? null, reason, hint: dropHint(reason) });
      return;
    }
    const value = entry?.value;
    if (entry?.status === "fulfilled" && value && !value.parsed?.parsed) {
      const reason = cleanReason(value.parsed?.parseError ?? "the reply was not the JSON the schema asks for", redact);
      out.push({ critic: seat.label ?? `critic ${i + 1}`, model: seat.model ?? null, reason, hint: dropHint(reason) });
    }
  });
  return out;
}

/** One operator-facing line per drop, or null when every critic came back. */
export function dropsMessage(drops) {
  const list = Array.isArray(drops) ? drops : [];
  if (list.length === 0) return null;
  return [
    `${list.length} critic(s) dropped from the panel:`,
    ...list.map((d) => `  - ${d.critic}${d.model ? ` (${d.model})` : ""}: ${d.reason}${d.hint ? ` — ${d.hint}` : ""}`)
  ].join("\n");
}

// A critic's stable identity for routing a follow-up back to it. The lens alone is NOT enough once a second
// model sits on the panel: our generalist and the cross-model generalist are both lens-less, and keying by lens
// would send DeepSeek's findings to the foreign model to defend — the exact confusion the cross-model seat is
// meant to remove. Falls back to the lens (or "") when no model is recorded, so single-model panels are unchanged.
export function criticKey(critic) {
  return critic?.key ?? critic?.lens ?? critic?.model ?? "";
}

import { providedNumber } from "./num.mjs";
import { modelIdentity } from "./judge-context.mjs";

// Preserve existing unique addresses; disambiguate collisions before both merging and retaining author sessions.
export function identifyCritics(critics) {
  const counts = new Map();
  for (const c of critics) counts.set(criticKey(c), (counts.get(criticKey(c)) ?? 0) + 1);
  const used = new Set();
  return critics.map((c, i) => {
    const original = criticKey(c);
    let key = counts.get(original) > 1 ? `${original || "generalist"}@${modelIdentity(c.model) || "unknown"}#${i + 1}` : original;
    while (used.has(key)) key += `#${i + 1}`;
    used.add(key);
    return { ...c, key };
  });
}

const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const rank = (s) => SEVERITY_RANK[s] ?? 3;

const normTitle = (t) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

function rangesOverlap(a, b) {
  const aStart = Number(a.line_start) || 0;
  const aEnd = Number(a.line_end) || aStart;
  const bStart = Number(b.line_start) || 0;
  const bEnd = Number(b.line_end) || bStart;
  if (!aStart || !bStart) return false;
  return aStart <= bEnd && bStart <= aEnd;
}

// Two critics reporting the same file with overlapping lines (or an equal title) are seeing the SAME
// issue through different lenses — merge them, keeping the worst severity and both bodies' best parts.
function sameFinding(a, b) {
  if (String(a.file ?? "") !== String(b.file ?? "")) return false;
  return rangesOverlap(a, b) || (normTitle(a.title) !== "" && normTitle(a.title) === normTitle(b.title));
}

/**
 * Merge per-critic parsed reviews ([{ lens, review }]) into ONE review object of the same shape
 * (schemas/review-output.schema.json), plus panel stats. Findings flagged by 2+ critics carry a
 * consensus note in the body — cross-lens agreement is the strongest "this is real" signal.
 */
export function mergePanelReviews(perCritic) {
  const critics = identifyCritics((Array.isArray(perCritic) ? perCritic : []).filter((c) => c && c.review && typeof c.review === "object"));
  const total = critics.length;
  const merged = [];
  for (const critic of critics) {
    for (const raw of Array.isArray(critic.review.findings) ? critic.review.findings : []) {
      if (!raw || typeof raw !== "object") continue;
      const finding = { ...raw };
      const existing = merged.find((m) => sameFinding(m, finding));
      const claimed = providedNumber(finding.confidence); // null = declined to rate, never 0.00
      const model = modelIdentity(critic.model);
      if (!existing) {
        merged.push({
          ...finding,
          lenses: [critic.lens],
          keys: [criticKey(critic)],
          models: model ? [model] : [],
          claimedConfidence: claimed == null ? [] : [claimed]
        });
        continue;
      }
      if (!existing.keys.includes(criticKey(critic))) existing.keys.push(criticKey(critic));
      if (!existing.lenses.includes(critic.lens)) existing.lenses.push(critic.lens);
      if (model && !existing.models.includes(model)) existing.models.push(model);
      if (claimed != null) existing.claimedConfidence.push(claimed);
      if (rank(finding.severity) < rank(existing.severity)) existing.severity = finding.severity;
      if (Number(finding.confidence) > Number(existing.confidence)) existing.confidence = finding.confidence;
      if (String(finding.body ?? "").length > String(existing.body ?? "").length) existing.body = finding.body;
      if (!existing.recommendation && finding.recommendation) existing.recommendation = finding.recommendation;
      existing.line_start = Math.min(Number(existing.line_start) || 1, Number(finding.line_start) || 1);
      existing.line_end = Math.max(Number(existing.line_end) || 1, Number(finding.line_end) || 1);
    }
  }
  const panelModels = [...new Set(critics.map((c) => modelIdentity(c.model)).filter(Boolean))];
  const crossModel = panelModels.length > 1;
  // v3.190.0 (unchanged external QA _block6_scanner_battery:56): consensus is a legacy raw-lens
  // overlap diagnostic. Keep its public meaning; only crossModelConsensus proves independent models.
  let consensus = 0;
  let crossModelConsensus = 0;
  let crossLensOverlaps = 0;
  const authors = [];
  const findings = merged.map(({ lenses, keys, models, claimedConfidence, ...finding }) => {
    if (lenses.length > 1) consensus += 1;
    if (lenses.filter(Boolean).length > 1) crossLensOverlaps += 1;
    // The distinction that makes a consensus number worth printing: two lenses of ONE model agreeing is one
    // model agreeing with itself, and only a second MODEL flagging the same thing is independent confirmation.
    const confirmed = models.length > 1;
    if (confirmed) crossModelConsensus += 1;
    authors.push(keys.slice());
    // The merged headline confidence is the HIGHEST any critic claimed. When they disagreed materially about
    // their own certainty, the spread rides along instead of being flattened into the winner — the same reason
    // the number is now rendered at all: the model's doubt is evidence, and hiding it is the defect.
    const spread =
      claimedConfidence.length > 1 && Math.max(...claimedConfidence) - Math.min(...claimedConfidence) >= 0.25
        ? `; self-rated ${claimedConfidence.map((c) => c.toFixed(2)).join(" / ")}`
        : "";
    const corroboration = confirmed
      ? `; CONFIRMED INDEPENDENTLY by a second model (${models.join(", ")})`
      : crossModel && models.length === 1
        ? `; seen by ${models[0]} only`
        : "";
    const note =
      total > 1
        ? `\n[panel: flagged by ${keys.length}/${total} critics — ${lenses.map((l) => l ?? "generalist").join(", ")}${corroboration}${spread}]`
        : "";
    return { ...finding, body: `${finding.body ?? ""}${note}` };
  });
  const verdict = critics.some((c) => c.review.verdict === "needs-attention") ? "needs-attention" : "approve";
  const summaryParts = critics
    .map((c) => {
      const s = String(c.review.summary ?? "").trim().replace(/\s+/g, " ");
      return s ? `[${c.lens ?? "generalist"}] ${s.length > 200 ? `${s.slice(0, 197)}...` : s}` : "";
    })
    .filter(Boolean);
  // What the consensus number is worth is stated, not left for the reader to assume. Same-model agreement is
  // one model agreeing with itself, and with disjoint lens directives it is barely even that.
  const provenance = crossModel
    ? ` ${panelModels.length} models (${panelModels.join(", ")}); ${crossModelConsensus} finding(s) confirmed independently by a second model.`
    : panelModels.length === 1
      ? ` All critics are ${panelModels[0]} — agreement between lenses is not independent confirmation.`
      : ""; // no model recorded: we were not told, and guessing would be the very thing this note exists against
  const summary = [
    `Critic panel (${total} critics: ${critics.map((c) => c.lens ?? "generalist").join(", ")}) — ${findings.length} unique finding(s), ${crossLensOverlaps} cross-lens overlap(s), ${crossModelConsensus} with independent model consensus.${provenance}`,
    ...summaryParts
  ].join("\n");
  const nextSteps = [];
  const seenSteps = new Set();
  for (const critic of critics) {
    for (const step of Array.isArray(critic.review.next_steps) ? critic.review.next_steps : []) {
      const key = String(step ?? "").toLowerCase().replace(/\s+/g, " ").trim();
      if (!key || seenSteps.has(key)) continue;
      seenSteps.add(key);
      nextSteps.push(step);
    }
  }
  return {
    review: { verdict, summary, findings, next_steps: nextSteps },
    stats: {
      critics: total,
      lenses: critics.map((c) => c.lens),
      findings: findings.length,
      consensus,
      crossLensOverlaps,
      models: panelModels,
      crossModel,
      crossModelConsensus
    },
    // Parallel to `findings`: which critic(s) wrote each one. The merge used to fold authorship into a prose
    // note and forget it, so a finding whose citation failed verification had no address to be sent back to.
    // Cross-examination needs exactly this (cross-exam.mjs).
    authors
  };
}
