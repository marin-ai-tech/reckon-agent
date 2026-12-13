// SPDX-License-Identifier: AGPL-3.0-or-later
// CROSS-EXAMINATION of review findings whose evidence did not check out (ADOPTED FROM syabro/rejudge).
//
// rejudge keeps its reviewer sessions ALIVE so the judge can go back and press a disputed point: "re-query one
// or more analyses' authors for a second round (cross-examine a disagreement or pressure a disputed point). Pass
// every follow-up in one call." We had no such channel. Our pipeline already does more than theirs on the
// mechanical side — quote-integrity verifies every finding's file/lines/quote against the tree, and gap-fetch
// re-anchors a quote that exists at a DIFFERENT place — but when both fail, the finding shipped to the operator
// with a "Unverified anchor" note and NOBODY EVER ASKED THE AUTHOR. That is the last available step, and we
// were not taking it.
//
// Two rules keep this honest, and they are the whole reason this is a module and not just another prompt:
//
//   * A CORRECTION IS RE-VERIFIED, NEVER BELIEVED. The author's new location goes back through the same
//     integrity check. If it does not verify either, the finding stays flagged and says so. Swapping a check
//     for a promise would be a downgrade dressed as a feature.
//   * A WITHDRAWAL DEMOTES, IT DOES NOT DELETE. A model pressed on its own claim will sometimes retract a REAL
//     finding (agreeing is easier than defending). So a retraction sinks the finding to `low` at confidence 0
//     with the retraction recorded — the operator still sees it, at the bottom, labelled. This is the existing
//     "annotate, never drop" posture applied to a new kind of doubt.
//
// Pure module: the model call is injected by the companion, so every rule above is unit-testable offline.

// Only these actions mean anything; anything else is treated as "stand" (the conservative outcome).
export const CROSS_EXAM_ACTIONS = new Set(["relocate", "withdraw", "stand"]);

/**
 * The findings worth one follow-up: still flagged by integrity AFTER gap-fetch had its turn.
 * `authors[i]` (optional, from mergePanelReviews) routes each one back to the critic that wrote it.
 * Returns [{ index, file, title, reasons, author }] in original-finding order.
 */
export function crossExamTargets(integrity, review, authors = []) {
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const out = [];
  for (const flag of integrity?.flagged ?? []) {
    const finding = findings[flag?.index];
    if (!finding) continue;
    const lenses = Array.isArray(authors?.[flag.index]) ? authors[flag.index].filter((l) => typeof l === "string") : [];
    out.push({
      index: flag.index,
      file: String(finding.file ?? ""),
      title: String(finding.title ?? ""),
      reasons: Array.isArray(flag.reasons) ? flag.reasons.slice() : [],
      author: lenses[0] ?? null
    });
  }
  return out;
}

/** Group targets by the critic that must answer for them. Key "" = the single (lens-less) reviewer. */
export function groupByAuthor(targets) {
  const groups = new Map();
  for (const target of Array.isArray(targets) ? targets : []) {
    const key = target?.author ?? "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(target);
  }
  return groups;
}

/**
 * The challenge. Deliberately NOT leading: it states the mechanical result, offers all three outcomes as
 * equals, and forbids the one behaviour that would make things worse (inventing a location to satisfy us).
 */
export function buildCrossExamPrompt(targets) {
  const list = (Array.isArray(targets) ? targets : []).filter(Boolean);
  if (list.length === 0) return null;
  const items = list.map((t) => {
    const reasons = t.reasons.length ? t.reasons.join("; ") : "the citation could not be verified";
    return `- finding ${t.index} ("${t.title}", cited at ${t.file || "(no file)"}): ${reasons}`;
  });
  return [
    "CROSS-EXAMINATION. Your review has been checked against the actual repository. For the finding(s) below the",
    "citation does not hold: the quoted code is not at the cited place, or the file/line range does not exist. We",
    "also searched the quote across every changed file and found no single unambiguous match, so this is not a",
    "line-number drift we can repair for you.",
    "",
    ...items,
    "",
    "Answer for EACH finding listed, choosing whichever of the three is true — none of them is the expected answer:",
    '  "relocate" - the defect is real and you can say exactly where it is. Give file, line_start, line_end.',
    '  "withdraw" - you cannot ground it in the code; it was a mistake or a guess.',
    '  "stand"    - the finding is real and you stand by it even though the citation cannot be verified. Say why.',
    "",
    "Do NOT invent a location to make a citation check out: a relocation is re-verified against the tree, and a",
    "wrong one is worse than an honest withdrawal. Standing by a finding is a legitimate answer.",
    "",
    'Reply with ONLY this JSON object: {"answers":[{"index":<number>,"action":"relocate|withdraw|stand",',
    '"file":"<path, relocate only>","line_start":<int, relocate only>,"line_end":<int, relocate only>,',
    '"note":"<one sentence>"}]}'
  ].join("\n");
}

/** Parse the reply. Anything unreadable yields [] — an unanswerable follow-up leaves the review untouched. */
export function parseCrossExamReply(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return [];
  const stripped = text.startsWith("```") ? text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim() : text;
  let data;
  try {
    data = JSON.parse(stripped);
  } catch {
    return [];
  }
  const answers = Array.isArray(data) ? data : Array.isArray(data?.answers) ? data.answers : [];
  const out = [];
  for (const a of answers) {
    if (!a || typeof a !== "object") continue;
    const index = Number(a.index);
    if (!Number.isInteger(index) || index < 0) continue;
    const action = String(a.action ?? "").trim().toLowerCase();
    out.push({
      index,
      action: CROSS_EXAM_ACTIONS.has(action) ? action : "stand",
      file: typeof a.file === "string" ? a.file.trim() : "",
      line_start: Number.isInteger(Number(a.line_start)) ? Number(a.line_start) : null,
      line_end: Number.isInteger(Number(a.line_end)) ? Number(a.line_end) : null,
      note: String(a.note ?? "").trim().slice(0, 240)
    });
  }
  return out;
}

/**
 * Apply the answers. `verifyAnchor(patchedFinding) => boolean` is injected — in production it re-runs
 * quote-integrity on the single patched finding, in tests it is a stub. Returns the patched review plus a
 * per-outcome record for the payload/report.
 */
export function applyCrossExam(review, answers, verifyAnchor) {
  const findings = (Array.isArray(review?.findings) ? review.findings : []).map((f) => ({ ...f }));
  const relocated = [];
  const withdrawn = [];
  const stood = [];
  const rejected = [];
  const verify = typeof verifyAnchor === "function" ? verifyAnchor : () => false;

  for (const answer of Array.isArray(answers) ? answers : []) {
    // FEEDBACK (harness v3.48.0 §2): unreachable through parseCrossExamReply, which drops null entries — but
    // this function is exported, and a pure function should not depend on its callers for correctness. Same
    // call we made on steeringMessage in v3.42.1, so the same call here.
    if (!answer || typeof answer !== "object") continue;
    const finding = findings[answer.index];
    if (!finding) continue;
    const note = answer.note ? ` — ${answer.note}` : "";

    if (answer.action === "relocate" && answer.file && answer.line_start) {
      const from = `${finding.file}:${finding.line_start}-${finding.line_end}`;
      const candidate = {
        ...finding,
        file: answer.file,
        line_start: answer.line_start,
        line_end: answer.line_end ?? answer.line_start
      };
      let ok = false;
      try {
        ok = verify(candidate) === true;
      } catch {
        ok = false; // a verifier fault is not a confirmation
      }
      if (ok) {
        const to = `${candidate.file}:${candidate.line_start}-${candidate.line_end}`;
        findings[answer.index] = {
          ...candidate,
          body: `${candidate.body ?? ""}\n[cross-examination: the author was asked where this really is and answered ${to} (originally cited ${from}); the new anchor VERIFIED against the tree${note}]`
        };
        relocated.push({ index: answer.index, from, to });
        continue;
      }
      // The correction did not check out either. That is a WEAKER position than before, and it is recorded as
      // such rather than quietly reverted to the original unverified anchor.
      finding.body = `${finding.body ?? ""}\n[cross-examination: the author was asked to locate this and answered ${answer.file}:${answer.line_start ?? "?"}, which does NOT verify against the tree either${note}]`;
      findings[answer.index] = finding;
      rejected.push({ index: answer.index, claimed: `${answer.file}:${answer.line_start ?? "?"}` });
      continue;
    }

    if (answer.action === "withdraw") {
      // Demote, never delete — a pressed model retracts real findings too.
      findings[answer.index] = {
        ...finding,
        severity: "low",
        confidence: 0,
        body: `${finding.body ?? ""}\n[cross-examination: WITHDRAWN by its author when the citation could not be verified${note}. Kept at the bottom of the report rather than deleted — a model under challenge sometimes retracts a real finding.]`
      };
      withdrawn.push({ index: answer.index, severity: finding.severity ?? "low" });
      continue;
    }

    findings[answer.index] = {
      ...finding,
      body: `${finding.body ?? ""}\n[cross-examination: the author was asked about the unverifiable citation and stood by the finding${note}]`
    };
    stood.push({ index: answer.index });
  }

  return {
    review: { ...review, findings },
    outcome: { asked: (Array.isArray(answers) ? answers : []).length, relocated, withdrawn, stood, rejected }
  };
}

/**
 * The whole round, with every effect injected (plan-panel.mjs pattern — the companion supplies the API call
 * and the verifier, so the orchestration itself is testable offline rather than living untested in the CLI):
 *
 *   ask(session, prompt) => raw reply text     — one batched follow-up per critic, run in parallel
 *   verify(finding)      => boolean            — re-runs the integrity check on a single patched finding
 *
 * `sessions` is [{ key, messages }] — the critics' own turns, so each is challenged on its OWN words. The key
 * is `criticKey` from review-panel.mjs (lens, or the model when there is no lens): once a second model sits on
 * the panel the lens alone stops identifying a critic, and routing by it would ask one model to defend the
 * other's finding.
 * Returns null when there is nothing to ask or nothing came back; the caller then leaves the review alone.
 */
export async function runCrossExam({ integrity, review, authors = [], sessions = [], ask, verify, onProgress } = {}) {
  const targets = crossExamTargets(integrity, review, authors);
  if (targets.length === 0 || typeof ask !== "function") return null;
  const byKey = new Map((Array.isArray(sessions) ? sessions : []).map((s) => [s?.key ?? s?.lens ?? "", s]));
  const groups = [...groupByAuthor(targets).entries()];
  onProgress?.(`Cross-examining ${targets.length} finding(s) whose citation could not be verified.`);

  const rounds = await Promise.allSettled(
    groups.map(async ([authorKey, group]) => {
      const session = byKey.get(authorKey) ?? sessions[0] ?? null;
      const reply = await ask(session, buildCrossExamPrompt(group));
      return parseCrossExamReply(reply);
    })
  );
  // One critic failing to answer must not discard what the others said.
  const answers = rounds.filter((r) => r.status === "fulfilled").flatMap((r) => r.value);
  if (answers.length === 0) return null;

  const applied = applyCrossExam(review, answers, verify);
  onProgress?.(crossExamSummary(applied.outcome));
  return applied;
}

/** One line for the rendered report / progress, or null when nothing was asked. */
export function crossExamSummary(outcome) {
  if (!outcome || !outcome.asked) return null;
  const parts = [
    `${outcome.relocated.length} re-anchored and re-verified`,
    `${outcome.withdrawn.length} withdrawn (kept, demoted)`,
    `${outcome.stood.length} reaffirmed`,
    `${outcome.rejected.length} corrected to a location that did not verify either`
  ].filter((p) => !p.startsWith("0 "));
  return `Cross-examination: ${outcome.asked} finding(s) whose citation failed verification were put back to their author — ${parts.length ? parts.join(", ") : "no change"}.`;
}

// RECKON_CROSS_EXAM: ON by default, `0`/`off`/`false` disables. It costs at most one extra model call per critic,
// and ONLY when a finding's evidence already failed both the integrity check and gap-fetch — i.e. only when we
// would otherwise ship a claim we already know is unsupported. A flag defaulted to off would leave that case
// exactly where it was.
export function crossExamEnabled(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.RECKON_CROSS_EXAM ?? "").trim());
}
