// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.170.0 — strict completeness (docs/port-pipeline-proposal.md §4.3, Stage 3 of the port pipeline).
//
// The ledger (obligations.mjs) has said since v3.155.0 WHO closed each obligation: the engine (`met`), the
// engine verifying the model's declaration (`declared`), the model alone (`claimed`), nobody (`open`), or nobody
// could (`unjudged`). The verdict read none of it. The second field campaign's accepted port said DONE with
// `types 1/35`: thirty-three domain DTOs declared away with one PORT-SKIP each — every one honest, every one a
// hole in the delivered client — and the reviewer found the wire defects by reading. The operator's rule
// (v3.147.0): analysis saying not-ready over a green gate is the signal to continue. Strict completeness is
// that rule applied to the engine's own record.
//
// Under `strict`, any obligation in a GATED kind — a kind a finish hold judges on evidence — that is not `met`
// is a NOT DONE reason, listed: `declared` (the model's word, verified in form, not in substance), `claimed`,
// `open`, and the new `blocked`. `unjudged` rows never are: nobody can close them. The lift is the flag itself
// (`RECKON_COMPLETENESS=default`), and the footer says `completeness: strict`, so a DONE under the default is
// never mistaken for one under strict.
//
// `blocked` (obligations.mjs) is the status for an obligation the engine can PROVE cannot be met from the tree:
// a domain type with no declaration anywhere in it and no `sources` entry in the port manifest. The model's
// PORT-SKIP does not turn it into `declared` — the reason is recorded on the row, the status says the work is
// the operator's (the DTO source, the schema), not the model's.
//
// `auto` — what `--tier campaign` fills (tiers.mjs) — is strict for a port and default otherwise: the field's
// campaign was a port at campaign tier, and that is the run the proposal asked to make strict by default. An
// explicit value always wins, the tier being non-destructive as ever.

import { OBLIGATION_KINDS, kindLabel } from "./obligations.mjs";

export const COMPLETENESS_MODES = Object.freeze(["default", "strict", "auto"]);

// The kinds a finish hold gates on evidence. A plan step is the model's own checklist (its only closure is the
// model's tick, so strictness has nothing to read); criteria, dependencies, fixtures and the judge's rows are
// reported and never held — a reason under strict would be a hold that never existed.
export const STRICT_KINDS = Object.freeze(["brief-part", "port-op", "port-type", "port-field", "contract", "port-wire", "test-case"]);
export const STRICT_STATUSES = Object.freeze(["blocked", "open", "claimed", "declared"]);

/** `{ mode: "default"|"strict", source }` — the env's word, `auto` resolved by the method. Throws on an unknown value. */
export function resolveCompletenessMode(env = process.env, { method = null } = {}) {
  const raw = String(env?.RECKON_COMPLETENESS ?? "").trim().toLowerCase();
  if (!raw) return { mode: "default", source: "unset" };
  if (raw === "default" || raw === "0" || raw === "off" || raw === "false") return { mode: "default", source: "env" };
  if (raw === "strict" || raw === "1" || raw === "on" || raw === "true") return { mode: "strict", source: "env" };
  if (raw === "auto") {
    return String(method ?? "").toLowerCase() === "port"
      ? { mode: "strict", source: "auto: a port" }
      : { mode: "default", source: "auto: not a port" };
  }
  throw new Error(`Unknown RECKON_COMPLETENESS '${raw}'. Use: ${COMPLETENESS_MODES.join(", ")}, or unset it.`);
}

/** The rows strict completeness holds against: gated kinds, statuses short of evidence. Blocked first, then open, claimed, declared. */
export function strictFindings(entries) {
  const rows = (entries ?? []).filter((e) => e && STRICT_KINDS.includes(e.kind) && STRICT_STATUSES.includes(e.status));
  const order = (r) => STRICT_STATUSES.indexOf(r.status) * OBLIGATION_KINDS.length + OBLIGATION_KINDS.indexOf(r.kind);
  rows.sort((a, b) => order(a) - order(b) || String(a.id).localeCompare(String(b.id)));
  const byKind = new Map();
  for (const r of rows) {
    const c = byKind.get(r.kind) ?? { total: 0, blocked: 0, open: 0, claimed: 0, declared: 0 };
    c.total += 1;
    c[r.status] += 1;
    byKind.set(r.kind, c);
  }
  return { rows, byKind, count: rows.length };
}

/** `types 34 blocked, 2 declared · tests 6 open · wire 5 open` — in the vector's kind order. */
export function strictSummary(findings) {
  const cells = [];
  for (const kind of OBLIGATION_KINDS) {
    const c = findings?.byKind?.get(kind);
    if (!c) continue;
    const parts = STRICT_STATUSES.filter((s) => c[s] > 0).map((s) => `${c[s]} ${s}`);
    cells.push(`${kindLabel(kind)} ${parts.join(", ")}`);
  }
  return cells.join(" · ");
}

/** One row, as the reason names it: `FolderDTO (blocked: …)`, `shouldUploadZip (open)`, `getListZip (declared: PORT-SKIP — …)`. */
export function describeStrictRow(r) {
  const why =
    r.status === "declared"
      ? `declared${r.via ? `: ${r.via}` : ""}${r.reason ? ` — ${String(r.reason).slice(0, 80)}` : ""}`
      : r.status === "blocked"
        ? `blocked${r.note ? `: ${String(r.note).replace(/^blocked:\s*/i, "").slice(0, 120)}` : ""}`
        : r.status;
  return `${r.id} (${why})`;
}

/**
 * The verdict signal, or null when the mode is default (or the ledger is empty — a run with no obligations has
 * nothing to be strict about). `{ mode, source, count, summary, byKind, rows }`; rows carry what the reason and
 * the report print, capped.
 */
export function completenessSignal({ env = process.env, method = null, ledger = null, cap = 40 } = {}) {
  const { mode, source } = resolveCompletenessMode(env, { method });
  if (mode !== "strict") return null;
  const findings = strictFindings(ledger?.entries ?? []);
  return {
    mode,
    source,
    count: findings.count,
    summary: strictSummary(findings),
    byKind: Object.fromEntries(findings.byKind),
    rows: findings.rows.slice(0, cap).map((r) => ({ kind: r.kind, id: r.id, status: r.status, ...(r.target ? { target: r.target } : {}), ...(r.via ? { via: r.via } : {}), ...(r.reason ? { reason: r.reason } : {}), ...(r.note ? { note: r.note } : {}) })),
    truncated: Math.max(0, findings.count - cap)
  };
}
