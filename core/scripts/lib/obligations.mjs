// SPDX-License-Identifier: AGPL-3.0-or-later
// The obligation ledger (v3.155.0) — the port machinery's shape, generalized.
//
// OPERATOR HYPOTHESIS, MEASURED (v3.154.0): "the agent validates the result but never checks the solution for
// completeness." Twenty-two of twenty-three finish holds took their evidence from an artefact the run produced;
// the one about the brief was a self-report. Hold #24 closed the addressable half. What the survey of the
// literature and of eleven other agents then added up to (docs/completeness-proposal.md, §1): every
// completeness oracle in this engine is a list of OBLIGATIONS derived mechanically from something the model did
// not write, closed only by evidence or by a declaration the engine can verify, and reported as a FRACTION.
//
// `.reckon/migration-map.json` has been that for one oracle since v3.88.0 — source symbols, PORT-MAP/PORT-SKIP,
// `ported`/`skipped`/`missing`. This module is the same record for all of them: brief parts, plan steps,
// acceptance criteria, port operations, port types and their fields, source test cases. One file, one status
// vocabulary, one footer line — so a run that delivered two of three parts and DECLARED the third is a different
// run, in the record, from one that delivered two and said DONE.
//
// The status vocabulary says WHO closed the obligation, which is the whole point of writing it down:
//   met        — evidence the ENGINE produced: a touched path, a diff hit, a matched symbol, a passing command
//   declared   — a declaration the engine VERIFIED: PORT-SKIP / PORT-MAP against the target index, SKIP against
//                the part's own named targets
//   claimed    — the MODEL's word and nothing else: a plan step it ticked. Reported as such, never as `met`
//   open       — neither evidence nor declaration
//   unjudged   — names nothing the engine can check. Undecidable evidence must abstain, never accuse
//   blocked    — (v3.170.0) the engine can PROVE it cannot be met from the tree: a domain type declared nowhere
//                in it and no `sources` in the port manifest. The model's PORT-SKIP is recorded on the row and
//                does not make it `declared` — the work is the operator's (the DTO source, the schema), and
//                strict completeness (completeness.mjs) says so in the verdict
//
// The ledger DECIDES nothing. Each hold keeps its own predicate and its own lift; the ledger is the record of
// what those predicates saw, written for the operator. A run that can rewrite the evidence about itself has
// none, so the file lives under `.reckon/`, which the write tools already refuse to the model.
import fs from "node:fs";
import path from "node:path";
import { forEachMatch } from "./regex-count.mjs";

// `judged` (v3.157.0) is the brief judge's checklist: a model's answers, anchored mechanically to the diff. Its
// rows say `via: judge`, and the vector prints them last — after everything the engine established itself.
// v3.169.0: `port-wire` — an operation's own wire literal (verb / path / header / key) against its counterpart's.
export const OBLIGATION_KINDS = Object.freeze(["brief-part", "plan-step", "criterion", "port-op", "port-type", "port-field", "contract", "port-wire", "dependency", "fixture", "test-case", "judged"]);
export const OBLIGATION_STATUSES = Object.freeze(["met", "declared", "claimed", "open", "unjudged", "blocked"]);

// The footer word for each kind, in the order the vector prints them: what the brief asked, what the model
// planned, what it said would prove it, then the port's layers, then the judge.
const KIND_LABEL = Object.freeze({
  "brief-part": "brief",
  "plan-step": "plan",
  criterion: "criteria",
  "port-op": "ops",
  "port-type": "types",
  "port-field": "fields",
  contract: "contract",
  "port-wire": "wire",
  dependency: "deps",
  fixture: "fixtures",
  "test-case": "tests",
  judged: "judged"
});

/** The footer word for a kind (`port-wire` → `wire`); the kind itself when unknown. */
export const kindLabel = (kind) => KIND_LABEL[kind] ?? String(kind ?? "");

export const obligationsPath = (workspaceRoot) => path.join(workspaceRoot, ".reckon", "obligations.json");

/** One entry, validated. Throws on an unknown kind or status — a ledger with an unreadable row is not a record. */
export function obligation({ kind, id, text, status, file = null, target = null, evidence = null, reason = null, via = null, note = null }) {
  if (!OBLIGATION_KINDS.includes(kind)) throw new TypeError(`obligation: unknown kind ${JSON.stringify(kind)}`);
  if (!OBLIGATION_STATUSES.includes(status)) throw new TypeError(`obligation: unknown status ${JSON.stringify(status)}`);
  const id2 = String(id ?? "").trim();
  if (!id2) throw new TypeError("obligation: an entry needs an id");
  return {
    kind,
    id: id2,
    text: String(text ?? id2),
    status,
    ...(file ? { file: String(file) } : {}),
    ...(target ? { target: String(target) } : {}),
    ...(evidence ? { evidence: String(evidence) } : {}),
    ...(reason ? { reason: String(reason) } : {}),
    ...(via ? { via: String(via) } : {}),
    ...(note ? { note: String(note) } : {})
  };
}

/** Per-kind tallies, `Map(kind -> { total, met, declared, claimed, open, unjudged, blocked })`, kinds absent when empty. */
export function countObligations(entries) {
  const out = new Map();
  for (const e of entries ?? []) {
    if (!e || !OBLIGATION_KINDS.includes(e.kind)) continue;
    const row = out.get(e.kind) ?? { total: 0, met: 0, declared: 0, claimed: 0, open: 0, unjudged: 0, blocked: 0 };
    row.total += 1;
    if (OBLIGATION_STATUSES.includes(e.status)) row[e.status] += 1;
    out.set(e.kind, row);
  }
  return out;
}

/**
 * The footer vector, or null when there is nothing to report. One cell per kind present, in a fixed order:
 * `<label> <closed>/<judged>` where closed = met + declared + claimed and judged = total − unjudged, followed by
 * what the closure rests on when it is not evidence — `claimed` when every closure is the model's word,
 * `N declared` when declarations closed some — `N unjudged` when the engine abstained on some, and (v3.170.0)
 * `N blocked` when some cannot be met from the tree: judged, not closed, whatever the model declared.
 *
 *   brief 2/3 (1 declared, 1 unjudged) · plan 5/5 (claimed) · ops 20/20 (3 declared) · types 1/35 (33 blocked) · tests 0/14
 */
export function completenessVector(entries) {
  const counts = countObligations(entries);
  if (counts.size === 0) return null;
  const cells = [];
  for (const kind of OBLIGATION_KINDS) {
    const c = counts.get(kind);
    if (!c) continue;
    const judged = c.total - c.unjudged;
    const closed = c.met + c.declared + c.claimed;
    const notes = [];
    if (c.claimed > 0) notes.push(c.claimed === closed ? "claimed" : `${c.claimed} claimed`);
    if (c.declared > 0) notes.push(`${c.declared} declared`);
    if (c.unjudged > 0) notes.push(`${c.unjudged} unjudged`);
    if (c.blocked > 0) notes.push(`${c.blocked} blocked`);
    // A port type is judged by its content, and the two content findings are named where they count.
    if (kind === "port-type") {
      const hollow = (entries ?? []).filter((e) => e?.kind === kind && e.note === "hollow").length;
      const thin = (entries ?? []).filter((e) => e?.kind === kind && e.note === "thin").length;
      if (hollow > 0) notes.push(`${hollow} hollow`);
      if (thin > 0) notes.push(`${thin} thin`);
    }
    // v3.167.0: a ported field the target never reads is open with the reason in its note; the cell says how
    // many of its open fields are of that kind, so `fields 41/52 (3 unread)` is read as behaviour, not shape.
    if (kind === "port-field") {
      const unread = (entries ?? []).filter((e) => e?.kind === kind && e.status === "open" && /^unread:/.test(String(e.note ?? ""))).length;
      if (unread > 0) notes.push(`${unread} unread`);
    }
    cells.push(`${KIND_LABEL[kind]} ${closed}/${judged}${notes.length ? ` (${notes.join(", ")})` : ""}`);
  }
  return cells.join(" · ");
}

// --- the generalized declaration ---------------------------------------------------------------------------------
// PORT-SKIP's shape for what the brief named: `SKIP: <path-or-symbol> — <reason>`. A structural slot, read from
// the finish summary only (the same channel as PORT-SKIP since v3.151.0: what the engine accepts is what the
// operator reads). It does not begin with `PORT-`, so a PORT-SKIP line is never read twice under two rules.
const SKIP_RE = /^[\t >*-]*SKIP\s*:\s*([\w$./\\-]+)\s*(?:[—–-]+\s*(.+?))?\s*$/gim;

/** `Map(lowerName -> reason)` of the SKIP lines in a text. */
export function parseSkipDeclarations(text) {
  const skips = new Map();
  forEachMatch(String(text ?? ""), SKIP_RE, (m) => skips.set(m[1].toLowerCase(), (m[2] ?? "").trim() || "(no reason given)"));
  return skips;
}

// v3.174.0 (field, project A run 1, iteration 89 — the 2026-09-23 field feedback R1): the lead's
// acceptance test expected a second publish with the same digest to succeed; the registry rejects a duplicate digest
// by design. The model reasoned "this is the test's own data" — and then rewrote `findRootDir`, removed the
// `digest_exists` conflict and wrote a migration that dropped a column: the product bent to a defective oracle,
// because the oracle rule refused a test edit and NOTHING gave the honest answer a shape. `SKIP:` covers a part the
// run left alone; this covers a test the run could not make pass without bending the product:
// `CONTRADICTS: <test-path> — <reason>`. Verified at the finish (the path must be a file in the tree), recorded as a
// `blocked` criterion row, and a NOT DONE reason with the test named — the honest result, which is what a stop is.
const CONTRADICTS_RE = /^[\t >*-]*CONTRADICTS\s*:\s*([\w$./\\-]+)\s*(?:[—–-]+\s*(.+?))?\s*$/gim;

/** `Map(path -> reason)` of the CONTRADICTS lines in a text — one test per line, backslashes normalised. */
export function parseContradictions(text) {
  const out = new Map();
  forEachMatch(String(text ?? ""), CONTRADICTS_RE, (m) => out.set(m[1].replace(/\\/g, "/"), (m[2] ?? "").trim() || "(no reason given)"));
  return out;
}

/**
 * The SKIP that covers a target the part named, or null. Exact, by basename, or by path suffix — a declaration
 * has to name the thing; "SKIP: docs" does not cover `docs/guide.md`, because a reason attached to a directory
 * is a reason for nothing in particular.
 */
export function skipCovering(name, skips) {
  if (!skips || skips.size === 0) return null;
  const needle = String(name ?? "").replace(/\\/g, "/").toLowerCase();
  if (!needle) return null;
  const base = needle.split("/").pop();
  for (const [declared, reason] of skips) {
    const d = declared.replace(/\\/g, "/");
    if (d === needle || d === base || needle.endsWith(`/${d}`)) return { name: declared, reason };
  }
  return null;
}

// --- the file -----------------------------------------------------------------------------------------------------

/** Write the ledger; returns the file path, or null. Best-effort: no hold's decision ever depends on the write. */
export function writeObligations(workspaceRoot, { entries, brief = null } = {}) {
  try {
    const file = obligationsPath(workspaceRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const counts = Object.fromEntries(countObligations(entries));
    const payload = {
      updated: new Date().toISOString(),
      ...(brief ? { brief: String(brief).slice(0, 400) } : {}),
      vector: completenessVector(entries),
      counts,
      entries: (entries ?? []).filter((e) => e && OBLIGATION_KINDS.includes(e.kind))
    };
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    return file;
  } catch {
    return null;
  }
}

/**
 * Add rows of one kind to the ledger on disk, replacing that kind's earlier rows — the brief judge writes after
 * the agent has already written everything else. Returns `{ file, vector, counts }` for the report, or null.
 */
export function appendObligations(workspaceRoot, rows, { replaceKind = null } = {}) {
  const prior = readObligations(workspaceRoot);
  const kept = (prior?.entries ?? []).filter((e) => !replaceKind || e.kind !== replaceKind);
  const entries = [...kept, ...(rows ?? []).filter((e) => e && OBLIGATION_KINDS.includes(e.kind))];
  if (entries.length === 0) return null;
  const file = writeObligations(workspaceRoot, { entries, brief: prior?.brief ?? null });
  return {
    file: file ? path.relative(workspaceRoot, file).replace(/\\/g, "/") : null,
    vector: completenessVector(entries),
    counts: Object.fromEntries(countObligations(entries))
  };
}

/** The ledger on disk, or null. Never throws. */
export function readObligations(workspaceRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(obligationsPath(workspaceRoot), "utf8"));
    return parsed && typeof parsed === "object" && Array.isArray(parsed.entries) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The SKIP declarations an earlier finish already accepted — v3.151.0's rule, one file over: a declaration is a
 * fact about the work, not about one finish attempt, so a resume reads it from the record rather than making
 * the model restate it.
 */
export function recordedSkips(ledger) {
  const skips = new Map();
  for (const e of ledger?.entries ?? []) {
    if (e?.kind !== "brief-part" || e.status !== "declared" || e.via !== "SKIP") continue;
    const name = String(e.target ?? "").toLowerCase();
    if (name) skips.set(name, String(e.reason ?? "(no reason given)"));
  }
  return skips;
}

/** Recorded under current — the current attempt wins where both speak. */
export function mergeSkips(recorded, current) {
  return new Map([...(recorded ?? new Map()), ...(current ?? new Map())]);
}

// --- writers for what the engine already knows -------------------------------------------------------------------
// Each takes the artefact a hold already computes and returns ledger rows. They ADD nothing to the predicate: the
// row says what the predicate saw.

/** Plan steps. A tick is the model's word: `claimed`, never `met`. */
export function planObligations(plan) {
  const steps = Array.isArray(plan) ? plan.filter((s) => s && typeof s === "object") : [];
  return steps.map((s, i) =>
    obligation({
      kind: "plan-step",
      id: `step-${i + 1}`,
      text: String(s.description ?? s.title ?? `step ${i + 1}`).slice(0, 200),
      status: s.status === "completed" ? "claimed" : "open",
      note: s.status === "completed" ? "ticked by the model" : String(s.status ?? "pending")
    })
  );
}

/** Acceptance criteria, from the audit: backed by a passing command → met; named a check never seen → open; prose → unjudged. */
export function criterionObligations(audit) {
  const rows = [];
  const push = (list, status, extra) => {
    for (const r of list ?? []) {
      rows.push(
        obligation({
          kind: "criterion",
          id: `criterion:${String(r.description ?? r.acceptance ?? rows.length).slice(0, 80)}`,
          text: String(r.acceptance ?? "").slice(0, 200),
          status,
          ...extra(r)
        })
      );
    }
  };
  push(audit?.evidenced, "met", (r) => ({ evidence: r.where ? `${r.token} seen to pass (${r.where})` : `${r.token ?? "check"} seen to pass` }));
  push(audit?.unevidenced, "open", (r) => ({ note: r.token ? `nothing matching \`${r.token}\` was seen to pass` : "never seen to pass" }));
  push(audit?.prose, "unjudged", () => ({ note: "stated as behaviour, not a command" }));
  return rows;
}

/** Port operations and types, from the reconciled migration map. */
export function portObligations(reconciled) {
  const rows = [];
  for (const e of reconciled?.entries ?? []) {
    if (!e?.name) continue;
    if (e.kind === "type") {
      const status = e.status === "skipped" ? "declared" : e.status === "ported" ? (e.hollow || e.thin ? "open" : "met") : "unjudged";
      rows.push(
        obligation({
          kind: "port-type",
          id: e.name,
          text: e.name,
          status,
          file: e.file,
          target: e.target,
          reason: e.reason,
          via: e.via,
          evidence: status === "met" ? `counterpart ${e.target}` : null,
          note: e.hollow ? "hollow" : e.thin ? "thin" : status === "unjudged" ? "renamed wholesale — not gated" : null
        })
      );
      continue;
    }
    const status = e.status === "ported" ? "met" : e.status === "skipped" ? "declared" : "open";
    rows.push(
      obligation({
        kind: "port-op",
        id: e.name,
        text: e.name,
        status,
        file: e.file,
        target: e.target,
        reason: e.reason,
        via: e.via,
        evidence: status === "met" ? `counterpart ${e.target}${e.delegatesTo ? ` (delegates to ${e.delegatesTo})` : ""}` : null,
        note: e.note ?? null
      })
    );
  }
  return rows;
}
