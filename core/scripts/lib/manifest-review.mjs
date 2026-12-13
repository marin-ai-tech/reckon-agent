// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.170.0 — `review --manifest <file>` (docs/port-pipeline-proposal.md §4.4, Stage 4 of the port pipeline): the
// independent review of a port, given the MANIFEST as its oracle.
//
// The field's reviewer found the accepted port's five wire defects by reading the Java and the Go side by side
// — the one thing the readiness review, which sees the diff and the gate tail, was never given. `port-manifest`
// (v3.169.0) now derives that comparison table without a model: each operation's wire, each type's used
// fields, each test's calls, and how the counterpart compares. This module turns the manifest and the ledger
// into the block the plain review reads, and the system prompt that makes the manifest the oracle: compare
// code to manifest, operation by operation — never tests to themselves.
//
// Pure: strings in, strings out. The companion reads the files and calls the model.

import fs from "node:fs";
import path from "node:path";

const DEFAULT_CAP = 48_000; // characters of manifest block the prompt carries; the rest is counted, not sent

/** Read a manifest file; throws a message the operator can act on. */
export function readPortManifestFile(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`--manifest ${file}: ${err?.code === "ENOENT" ? "no such file" : `not readable JSON (${String(err?.message ?? err)})`}. Generate it with \`reckon-companion port-manifest --source <lang> --target <lang>\`.`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.operations) || !parsed.source?.lang || !parsed.target?.lang) {
    throw new Error(`--manifest ${file}: not a port manifest (expected schemaVersion, source.lang, target.lang and operations[]). Generate it with \`reckon-companion port-manifest\`.`);
  }
  return parsed;
}

const list = (xs, cap = 8) => {
  const arr = Array.isArray(xs) ? xs : [];
  if (arr.length === 0) return "—";
  return arr.length > cap ? `${arr.slice(0, cap).join(", ")} (+${arr.length - cap})` : arr.join(", ");
};

function operationLine(op) {
  const w = op.wire ?? {};
  const wire = [
    `${list(w.verbs, 3)} ${list(w.paths, 4)}`.trim(),
    `headers ${list(w.headers, 6)}`,
    `keys ${list(w.keys, 10)}`
  ].join(" · ");
  const head = `- ${op.id}${op.file ? ` (${op.file})` : ""}${op.target ? ` -> ${op.target}` : ""}`;
  if (op.status === "ported") {
    const p = op.wireParity ?? {};
    const open = Array.isArray(p.open) ? p.open : [];
    const parity =
      open.length > 0
        ? `OPEN — ${open.map((o) => (o.kind === "verb" ? `verb ${o.literal}` : `${o.kind} "${o.literal}"`) + (o.note ? ` (${o.note})` : "")).join("; ")}`
        : `met${p.declared ? ` (${p.declared} declared)` : ""}`;
    return `${head}: ${wire} · parity: ${parity}`;
  }
  if (op.status === "declared") return `${head}: ${op.via ?? "declared"}${op.reason ? ` — ${op.reason}` : ""} · ${wire}`;
  if (op.status === "informational") return `${head}: informational · ${wire}`;
  return `${head}: OPEN — no counterpart · ${wire}`;
}

function typeLine(t) {
  const origin = t.origin ? `${t.origin}${t.from ? `, from ${t.from}` : ""}` : "";
  const used = Array.isArray(t.usedFields) && t.usedFields.length ? ` · the source uses ${list(t.usedFields, 10)}` : "";
  const status = t.status === "met" ? `met -> ${t.target}` : t.status === "declared" ? `declared${t.via ? ` (${t.via})` : ""}${t.target ? ` -> ${t.target}` : ""}` : t.status;
  return `- ${t.name}${origin ? ` (${origin})` : ""}: ${status}${used}${t.note ? ` · ${t.note}` : ""}`;
}

function testLine(t) {
  return `- ${t.name}${t.file ? ` (${t.file})` : ""}: ${t.status}${t.target ? ` -> ${t.target}` : ""}${Array.isArray(t.calls) && t.calls.length ? ` · calls ${list(t.calls, 6)}` : ""}${t.note ? ` · ${t.note}` : ""}`;
}

/** Per-kind status tallies of a ledger's rows, `{ kind: { status: n } }`. */
function ledgerTallies(ledger) {
  const out = {};
  for (const e of ledger?.entries ?? []) {
    if (!e?.kind || !e?.status) continue;
    out[e.kind] ??= {};
    out[e.kind][e.status] = (out[e.kind][e.status] ?? 0) + 1;
  }
  return out;
}

/**
 * The block the review reads. `{ text, stats }` — stats is what the report and the payload print: the pair, the
 * operation tallies, the wire summary, the ledger's short-of-evidence rows, and how much of the block was cut.
 */
export function buildManifestReviewBlock(manifest, { ledger = null, file = null, cap = DEFAULT_CAP } = {}) {
  const ops = Array.isArray(manifest.operations) ? manifest.operations : [];
  const types = Array.isArray(manifest.types) ? manifest.types : [];
  const tests = Array.isArray(manifest.tests) ? manifest.tests : [];
  const s = manifest.summary ?? {};
  const tally = (rows, key = "status") => {
    const t = {};
    for (const r of rows) t[r[key]] = (t[r[key]] ?? 0) + 1;
    return t;
  };
  const opTally = tally(ops);
  const typeTally = tally(types);
  const testTally = tally(tests);
  const offWire = ops.filter((o) => o.status === "ported" && (o.wireParity?.open?.length ?? 0) > 0);
  const lines = [];
  lines.push(
    `PORT MANIFEST${file ? ` (${file}` : " ("}${manifest.generatedAt ? `, generated ${manifest.generatedAt}` : ""}${manifest.generatedBy ? ` by ${manifest.generatedBy}` : ""}): ` +
      `${manifest.source.lang} → ${manifest.target.lang} · ${ops.length} operation(s) (${opTally.ported ?? 0} ported, ${opTally.declared ?? 0} declared, ${opTally.open ?? 0} open) · ` +
      `wire ${s.wire ? `${s.wire.met + (s.wire.declared ?? 0)}/${s.wire.total}` : "n/a"} · ${offWire.length} operation(s) off the source's wire · ` +
      `signature types ${types.length} (${typeTally.met ?? 0} met, ${typeTally.declared ?? 0} declared, ${typeTally.open ?? 0} open, ${typeTally.unjudged ?? 0} not judged) · ` +
      `source tests ${tests.length} (${testTally.met ?? 0} met, ${testTally.open ?? 0} open)`
  );
  if (manifest.coverageLine) lines.push(`Coverage line: ${manifest.coverageLine}`);
  const src = manifest.sources ?? {};
  lines.push(`Operator sources: schema ${src.schema ?? "none"} · DTO source ${src.dtoSource ?? "none"} · fixtures ${Array.isArray(src.fixtures) && src.fixtures.length ? src.fixtures.join(", ") : "none"}`);
  lines.push("");
  lines.push("OPERATIONS — the wire the SOURCE sends (verb, paths, header names, query keys) and how the counterpart compares. Off-wire operations first.");
  const ordered = [...offWire, ...ops.filter((o) => !offWire.includes(o))];
  for (const op of ordered) lines.push(operationLine(op));
  if (types.length) {
    lines.push("");
    lines.push("TYPES named by the source's public signatures — origin, counterpart, and the fields the source reads or writes on them.");
    for (const t of types) lines.push(typeLine(t));
  }
  if (tests.length) {
    lines.push("");
    lines.push("SOURCE TESTS — each with the operations it exercises; a counterpart must call their ported forms.");
    for (const t of tests) lines.push(testLine(t));
  }
  const tallies = ledgerTallies(ledger);
  if (ledger) {
    lines.push("");
    const cells = Object.entries(tallies).map(([kind, t]) => `${kind} ${Object.entries(t).map(([st, n]) => `${n} ${st}`).join(", ")}`);
    lines.push(`LEDGER (.reckon/obligations.json${ledger.updated ? `, updated ${ledger.updated}` : ""}): ${cells.join(" · ") || "empty"}`);
    const short = (ledger.entries ?? []).filter((e) => ["blocked", "open", "declared", "claimed"].includes(e.status));
    for (const e of short.slice(0, 60)) lines.push(`- ${e.kind} ${e.id}: ${e.status}${e.via ? ` (${e.via})` : ""}${e.reason ? ` — ${e.reason}` : ""}${e.note ? ` · ${e.note}` : ""}`);
    if (short.length > 60) lines.push(`… and ${short.length - 60} more row(s) short of evidence, in the ledger`);
  }
  let text = lines.join("\n");
  let cut = 0;
  if (text.length > cap) {
    cut = text.length - cap;
    text = `${text.slice(0, cap)}\n… [manifest block cut at ${cap} characters; ${cut} more not sent — the operations come first, so what is cut is types, tests and the ledger]`;
  }
  return {
    text,
    stats: {
      file: file ?? null,
      pair: `${manifest.source.lang} → ${manifest.target.lang}`,
      generatedAt: manifest.generatedAt ?? null,
      operations: { total: ops.length, ported: opTally.ported ?? 0, declared: opTally.declared ?? 0, open: opTally.open ?? 0, offWire: offWire.length },
      types: { total: types.length, met: typeTally.met ?? 0, declared: typeTally.declared ?? 0, open: typeTally.open ?? 0, unjudged: typeTally.unjudged ?? 0 },
      tests: { total: tests.length, met: testTally.met ?? 0, open: testTally.open ?? 0 },
      wire: s.wire ?? null,
      ledger: ledger ? tallies : null,
      cut
    }
  };
}

/** The system prompt for a review against the manifest: the manifest is the oracle, the tests are not. */
export function buildManifestReviewSystemPrompt(target, stats) {
  return [
    "You are a senior reviewer of a PORT — a client rewritten from one language into another.",
    `Your oracle is the PORT MANIFEST in the context: the engine's derivation of what the ${stats.pair} source sends and uses, operation by operation. The target's own tests are NOT evidence of parity; the manifest is.`,
    "For EACH operation the manifest lists as ported, find its counterpart in the repository context and compare what it sends with what the manifest says the source sends: the HTTP verb, the path, the query keys, the header names — and, for the types the manifest lists with used fields, whether the counterpart carries and reads them.",
    "Report every mismatch as one finding: the operation id, what the manifest says, what the counterpart does, and the file and line. Include behaviour that is not a literal when the diff shows it — a nullable value ported as a boolean, a `contains` ported as a prefix check, an error status swallowed, a body dropped.",
    "Operations, types and tests the manifest lists as OPEN, DECLARED or BLOCKED are unfinished work: list them under a heading of their own, say what each needs, and never count a declaration as a port.",
    "Do not review style. Do not praise. If the context does not contain a counterpart's code, say that it was not in the review context rather than guessing.",
    "Cite file paths and line numbers. Be brief but specific.",
    `Target: ${target.label}.`
  ].join(" ");
}

/** The line the report prints under the review, so the operator knows what the model was given. */
export function manifestReviewNote(stats) {
  const o = stats.operations;
  const t = stats.types;
  const ledger = stats.ledger
    ? Object.entries(stats.ledger)
        .map(([kind, tally]) => {
          const short = ["blocked", "open", "declared", "claimed"].filter((s) => tally[s] > 0).map((s) => `${tally[s]} ${s}`);
          return short.length ? `${kind} ${short.join(", ")}` : null;
        })
        .filter(Boolean)
        .join(" · ")
    : "";
  return (
    `Manifest: ${stats.file ?? "(in memory)"} — ${stats.pair}, ${o.total} operation(s) (${o.ported} ported, ${o.open} open, ${o.offWire} off the source's wire), ` +
    `${t.total} signature type(s) (${t.met} met, ${t.open} open), ${stats.tests.total} source test(s) (${stats.tests.met} met)` +
    `${stats.wire ? ` · wire ${stats.wire.met + (stats.wire.declared ?? 0)}/${stats.wire.total}` : ""}` +
    `${ledger ? ` · ledger short of evidence: ${ledger}` : stats.ledger ? " · ledger: nothing short of evidence" : " · no ledger in the workspace"}` +
    `${stats.cut ? ` · the manifest block was cut by ${stats.cut} characters (operations first)` : ""}`
  );
}

/** Resolve the manifest path the operator gave against the cwd; a bare `--manifest` means the default name. */
export function resolveManifestPath(cwd, given) {
  const name = typeof given === "string" && given.trim() && given !== "true" ? given.trim() : "reckon-port-manifest.json";
  return path.resolve(cwd, name);
}
