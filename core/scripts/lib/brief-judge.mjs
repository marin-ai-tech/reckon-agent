// SPDX-License-Identifier: AGPL-3.0-or-later
// The evidence-bound brief judge (v3.157.0, docs/completeness-proposal.md P2).
//
// Hold #24 judges the parts of a brief that NAME something — a path, a bare README, an identifier — against
// what the run touched, and abstains on the rest: "make it idiomatic", "preserve the contract's semantics",
// "make it faster" name nothing a file list can answer. Roughly half of real requirements are that shape. The
// literature's answer to the unaddressable half is a judge with ARTEFACTS: Agent-as-a-Judge (arXiv 2410.10934)
// reached ~90% alignment with humans when the judge inspected the workspace, against 60-70% for a judge reading
// a summary; InFoBench (2401.03601) and TICK (2410.03608) decompose the instruction into yes/no items first;
// RuVerBench (2606.29920) measured the noise that remains even then. And the readiness review one file over
// already has the discipline this needs: a concern carries a verbatim quote from the material or it is shown as
// discounted.
//
// So, two calls, both with the readiness review's rules:
//   1. BEFORE the run, from the brief ALONE: a checklist of <= 12 yes/no items. Derived before any work exists,
//      so it cannot be shaped by the work; written under `.reckon/` for the operator and for a resume; and NOT
//      shown to the model — the survey's third finding says a visible oracle gets built to, and this one is the
//      judge's, not the worker's.
//   2. AFTER the verdict: the judge reads the checklist, the diff, the touched files and the gate output — never
//      the summary — and returns per item `satisfied` | `unsatisfied` | `undecidable` with a VERBATIM quote.
//      A quote that does not resolve in the material downgrades the item to `undecidable`, mechanically. Only
//      an anchored `unsatisfied` is a finding; `undecidable` is printed and never accuses.
//
// ADVISORY. This ships as a judgment beside the verdict, never a hold and never a verdict reason, until the
// P4 corpus has measured its alignment — the proposal's own condition, and the reason the ledger rows it writes
// say `via: judge`. RECKON_BRIEF_JUDGE=1 turns it on; `--tier deep` / `campaign` set it like the readiness review.
import fs from "node:fs";
import path from "node:path";

const OFF_RE = /^(?:0|false|off|no)$/i;
const MAX_ITEMS = 12;
const VERDICTS = Object.freeze(["satisfied", "unsatisfied", "undecidable"]);

export function briefJudgeEnabled(env = process.env) {
  const raw = String(env?.RECKON_BRIEF_JUDGE ?? "").trim();
  if (!raw || OFF_RE.test(raw)) return false;
  return true;
}

export const checklistPath = (workspaceRoot) => path.join(workspaceRoot, ".reckon", "brief-checklist.json");

// --- the checklist ------------------------------------------------------------------------------------------------

export function buildChecklistPrompt({ brief }) {
  return [
    "You are deriving an EVALUATION CHECKLIST from a task brief, before any work on it exists. You are not doing",
    "the task and you will not see the work; a separate judge will use your checklist against the finished code.",
    "",
    "HARD RULES:",
    `1. At most ${MAX_ITEMS} items. Each item is ONE yes/no question a reviewer could answer by reading the code`,
    "   diff, the list of changed files and the test output — not by reading the author's summary.",
    "2. Keep to what the brief ASKS. Do not add best practices the brief does not mention; do not split one",
    "   demand into three. A brief with one requirement yields one item.",
    "3. Mark `checkable: false` for an item that no diff could settle (taste, performance without a number).",
    "4. Output ONLY a JSON object, no prose around it:",
    '   { "items": [ { "text": "<the yes/no question>", "checkable": true|false } ] }',
    "",
    "=== BRIEF ===",
    String(brief ?? "").slice(0, 4000)
  ].join("\n");
}

/** Tolerant extraction of the first balanced JSON object; null when there is none. */
function firstJsonObject(text) {
  const s = String(text ?? "");
  const start = s.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i];
    if (inStr) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** `{ items: [{ id, text, checkable }] }` or null. Capped, de-duplicated, ids assigned here so the judge cannot invent one. */
export function parseChecklist(text) {
  const parsed = firstJsonObject(text);
  if (!parsed || !Array.isArray(parsed.items)) return null;
  const seen = new Set();
  const items = [];
  for (const raw of parsed.items) {
    const t = String(raw?.text ?? "").replace(/\s+/g, " ").trim();
    if (t.length < 8 || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    items.push({ id: `c${items.length + 1}`, text: t.slice(0, 240), checkable: raw?.checkable !== false });
    if (items.length >= MAX_ITEMS) break;
  }
  return items.length > 0 ? { items } : null;
}

export async function deriveBriefChecklist({ brief, ask }) {
  let raw;
  try {
    raw = await ask(buildChecklistPrompt({ brief }));
  } catch (err) {
    return { errored: `model call failed: ${err?.message ?? err}` };
  }
  const parsed = parseChecklist(raw);
  if (!parsed) return { errored: "the checklist did not return the required JSON shape" };
  return { items: parsed.items, brief: String(brief ?? "").slice(0, 400), derived: new Date().toISOString() };
}

export function writeChecklist(workspaceRoot, checklist) {
  try {
    const file = checklistPath(workspaceRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(checklist, null, 2)}\n`, "utf8");
    return file;
  } catch {
    return null;
  }
}

export function readChecklist(workspaceRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(checklistPath(workspaceRoot), "utf8"));
    return parsed && Array.isArray(parsed.items) && parsed.items.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

// --- the judgment -------------------------------------------------------------------------------------------------

export function buildJudgePrompt({ brief, items, diffExcerpt, touchedFiles, gateTail, portCoverage }) {
  return [
    "You are JUDGING whether a finished agent run satisfied each item of a checklist. You are NOT the verdict: an",
    "objective verdict has already been computed and stands regardless of what you say. You never see the",
    "author's summary — only the work.",
    "",
    "HARD RULES:",
    "1. For each item answer `satisfied`, `unsatisfied` or `undecidable`. A `satisfied` or `unsatisfied` answer",
    "   MUST carry an `evidence` field quoting VERBATIM from ONE piece of the MATERIAL below — a line of the diff,",
    "   a line of the gate output (>= 12 characters), or a file path from the changed list, quoted whole. Do not",
    "   paraphrase; quote. An item you cannot anchor is `undecidable`, and that is a legitimate answer — never",
    "   guess to fill it.",
    "2. Judge the WORK against the ITEM, not the item's importance. A trivial item satisfied is satisfied.",
    "3. Output ONLY a JSON object, no prose around it:",
    '   { "items": [ { "id": "c1", "verdict": "satisfied"|"unsatisfied"|"undecidable", "evidence": "<verbatim quote or empty>", "note": "<one short sentence>" } ] }',
    "",
    "=== CHECKLIST ===",
    ...items.map((it) => `${it.id}: ${it.text}${it.checkable === false ? " (marked not checkable by code)" : ""}`),
    "",
    "=== MATERIAL ===",
    `BRIEF:\n${String(brief ?? "").slice(0, 2000)}`,
    "",
    `CHANGED FILES:\n${(touchedFiles ?? []).slice(0, 80).map((f) => `  ${f}`).join("\n") || "  (none)"}`,
    portCoverage ? `PORT COVERAGE: ${portCoverage}` : "",
    gateTail ? `GATE OUTPUT (tail):\n${gateTail}` : "GATE OUTPUT: (no gate ran)",
    "",
    `DIFF (bounded excerpt):\n${String(diffExcerpt ?? "").slice(0, 14_000)}`
  ].filter(Boolean).join("\n");
}

export function parseJudgeOutput(text) {
  const parsed = firstJsonObject(text);
  if (!parsed || !Array.isArray(parsed.items)) return null;
  const items = parsed.items
    .map((r) => ({
      id: String(r?.id ?? "").trim(),
      verdict: VERDICTS.includes(r?.verdict) ? r.verdict : "undecidable",
      evidence: String(r?.evidence ?? ""),
      note: String(r?.note ?? "").slice(0, 200)
    }))
    .filter((r) => r.id);
  return { items };
}

const squash = (t) => String(t ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Does `quote` (squashed) appear verbatim in ONE field of the material? v3.159.2 (harness, `CJ4`): the first
 * spelling joined the fields with a newline and searched the join, and `squash()` turns that newline into a
 * space — so the brief's last words followed by the first touched file, "with a test. README.md client.go",
 * was a verbatim substring of the haystack that never appeared together in any artefact. The one way a quote
 * could be verbatim and fabricated at once. Per field, a quote that spans a newline INSIDE the diff still
 * anchors (that is one artefact); one that spans two artefacts never does.
 */
export function quoteInMaterial(quote, fields) {
  const q = squash(quote);
  if (!q) return false;
  return (Array.isArray(fields) ? fields : [fields]).some((f) => squash(f).includes(q));
}

/**
 * Anchor the judge's answers mechanically: a `satisfied` / `unsatisfied` whose quote is not in the material is
 * downgraded to `undecidable` (with the reason kept). An id the checklist never issued is dropped — the judge
 * does not get to add items. Items the judge did not answer come back `undecidable`.
 *
 * `material` is the list of artefacts the judge was shown (a string is one artefact). `exactNames` (v3.159.2,
 * harness `CJ5`) are the touched files: a quote under the 12-character floor anchors only when it IS one of
 * them — the whole path or the whole basename, never a substring — because "README.md" in the changed list is
 * exact, true evidence for "is the README updated?", and the floor alone forced it to `undecidable`. Short
 * evidence has to be a whole name; it can never be a fragment.
 */
export function verifyJudgeAnchors(parsed, material, items, { exactNames = [] } = {}) {
  const fields = Array.isArray(material) ? material : [material];
  const names = new Set((exactNames ?? []).flatMap((f) => {
    const p = squash(f).replace(/\\/g, "/");
    return [p, p.split("/").pop()];
  }).filter(Boolean));
  const byId = new Map((parsed?.items ?? []).map((r) => [r.id, r]));
  const out = [];
  for (const it of items ?? []) {
    const r = byId.get(it.id);
    if (!r) {
      out.push({ id: it.id, text: it.text, verdict: "undecidable", evidence: "", anchored: false, note: "not answered" });
      continue;
    }
    if (r.verdict === "undecidable") {
      out.push({ id: it.id, text: it.text, verdict: "undecidable", evidence: "", anchored: false, note: r.note });
      continue;
    }
    const quote = squash(r.evidence);
    const anchored = quote.length >= 12 ? quoteInMaterial(quote, fields) : names.has(quote.replace(/\\/g, "/"));
    out.push(
      anchored
        ? { id: it.id, text: it.text, verdict: r.verdict, evidence: String(r.evidence).slice(0, 300), anchored: true, note: r.note }
        : { id: it.id, text: it.text, verdict: "undecidable", evidence: "", anchored: false, note: `claimed ${r.verdict} without a quote that resolves in the material` }
    );
  }
  return out;
}

export async function judgeBrief({ brief, items, diffExcerpt, touchedFiles, gateTail, portCoverage, ask }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  // The artefacts as SEPARATE fields — a quote has to sit inside one of them (v3.159.2). Each touched file is
  // its own field too, so a quote cannot stitch two file names together either.
  const material = [brief, ...(touchedFiles ?? []), gateTail, diffExcerpt, portCoverage].filter(Boolean);
  let raw;
  try {
    raw = await ask(buildJudgePrompt({ brief, items, diffExcerpt, touchedFiles, gateTail, portCoverage }));
  } catch (err) {
    return { errored: `model call failed: ${err?.message ?? err}` };
  }
  const parsed = parseJudgeOutput(raw);
  if (!parsed) return { errored: "the judgment did not return the required JSON shape" };
  const judged = verifyJudgeAnchors(parsed, material, items, { exactNames: touchedFiles ?? [] });
  const count = (v) => judged.filter((j) => j.verdict === v).length;
  return {
    items: judged,
    counts: { satisfied: count("satisfied"), unsatisfied: count("unsatisfied"), undecidable: count("undecidable") },
    downgraded: judged.filter((j) => /without a quote/.test(j.note ?? "")).length
  };
}

// --- the ledger rows and the footer -------------------------------------------------------------------------------

/** Ledger rows, kind `judged`, `via: judge` — the record says who closed these, and it was not the engine. */
export function judgeObligationRows(result, obligation) {
  if (!result || result.errored) return [];
  return result.items.map((j) =>
    obligation({
      kind: "judged",
      id: j.id,
      text: j.text,
      status: j.verdict === "satisfied" ? "met" : j.verdict === "unsatisfied" ? "open" : "unjudged",
      via: "judge",
      evidence: j.anchored ? j.evidence : null,
      note: j.note || null
    })
  );
}

export function renderBriefJudgeLines(result) {
  if (!result) return [];
  if (result.errored) return [`🧾 Brief judge errored (${result.errored}) — skipped; the verdict above is unaffected.`];
  const c = result.counts;
  const lines = [
    `🧾 Brief coverage (judgment, not proof — the verdict above is authoritative): ${c.satisfied} satisfied, ${c.unsatisfied} unsatisfied, ` +
      `${c.undecidable} undecidable of ${result.items.length}` +
      (result.downgraded ? ` (${result.downgraded} answer(s) downgraded: no quote resolved in the material)` : "") +
      "."
  ];
  for (const j of result.items.filter((x) => x.verdict === "unsatisfied").slice(0, 4)) {
    lines.push(`   · unsatisfied: ${j.text.slice(0, 120)} — "${String(j.evidence).slice(0, 100)}"`);
  }
  return lines;
}
