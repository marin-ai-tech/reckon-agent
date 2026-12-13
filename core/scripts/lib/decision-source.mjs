// SPDX-License-Identifier: AGPL-3.0-or-later
// WHICH VOTER DECIDED — instrumentation for a question this project could not answer.
//
// The brief-level decisions (open-ended? live acceptance? integration-prone? tests wanted?) are each an OR of
// two independent voters:
//
//     semantics?.openEnded === true || taskIsOpenEnded(prompt)
//
// The first is a cheap LLM classification, deliberately conservative — its own prompt says "use null when
// unsure, never guess" — and the second is a bilingual regex that the config catalogue calls "the fallback and
// the enforcement floor": a hold a regex fires can be added to by the model, never dropped by it.
//
// The open question was whether the regex floor still decides anything. If the classifier answers every time,
// the floor is dead weight and its Cyrillic half is maintenance for nothing; if the floor decides regularly —
// especially on Russian briefs, where an English-only pattern would silently not fire — then removing it would
// quietly narrow enforcement for exactly the operator who writes in Russian. That is not an architectural
// argument to be won by reasoning. It is a measurement, and this records it.
//
// The recorded fact also has to include whether the brief was Cyrillic at all, or the numbers cannot answer the
// question that prompted them.

const CYRILLIC_RE = /[Ѐ-ӿ]/;

export function briefHasCyrillic(text) {
  return CYRILLIC_RE.test(String(text ?? ""));
}

export function createDecisionLog(taskText = "") {
  return { cyrillic: briefHasCyrillic(taskText), decisions: Object.create(null) };
}

/**
 * Record one two-voter decision and RETURN the value the caller would have computed anyway. Behaviour is
 * unchanged by construction — this is `semantic || regex`, the same OR, with the outcome written down.
 *
 * `source` distinguishes the four cases that matter:
 *   both        — the voters agree; the floor is redundant here
 *   semantic    — only the classifier saw it; the regex missed it
 *   regex-floor — only the regex saw it; THIS is the case that justifies keeping the floor
 *   neither     — nothing fired
 */
export function recordDecision(log, name, { semantic = false, regex = false } = {}) {
  const value = Boolean(semantic) || Boolean(regex);
  if (log && name) {
    log.decisions[name] = semantic && regex ? "both" : semantic ? "semantic" : regex ? "regex-floor" : "neither";
  }
  return value;
}

/** Counts by source, for the run report and for a sweep to aggregate across many runs. */
export function decisionSourceSummary(log) {
  const counts = { both: 0, semantic: 0, "regex-floor": 0, neither: 0 };
  for (const source of Object.values(log?.decisions ?? {})) {
    if (source in counts) counts[source] += 1;
  }
  return { cyrillic: Boolean(log?.cyrillic), counts, decisions: { ...(log?.decisions ?? {}) } };
}

/**
 * The line the operator sees. Printed only when a decision actually fired, and it NAMES the ones the regex
 * floor decided alone — those are the evidence for or against keeping it, so burying them in a total would
 * defeat the purpose of measuring.
 */
export function decisionSourceNote(log) {
  const summary = decisionSourceSummary(log);
  const fired = Object.entries(summary.decisions).filter(([, source]) => source !== "neither");
  if (fired.length === 0) return "";
  const floorOnly = fired.filter(([, source]) => source === "regex-floor").map(([name]) => name);
  const parts = [
    `Brief signals (${summary.cyrillic ? "Cyrillic" : "Latin"} brief): ` +
      fired.map(([name, source]) => `${name}=${source}`).join(", ") + "."
  ];
  if (floorOnly.length > 0) {
    parts.push(`The regex floor decided ${floorOnly.length === 1 ? "this alone" : "these alone"}: ${floorOnly.join(", ")}.`);
  }
  return parts.join(" ");
}
