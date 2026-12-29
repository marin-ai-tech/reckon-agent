// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (grok-build port — its "Segments" compaction mode): our summary-compaction is LOSSY. When old turns are
// summarized into a digest, the raw content vanishes — file reads can be re-read from disk, but the EXACT tool outputs
// (command output, search results) and the text the MODEL itself generated (a half-composed report, a reasoning pass)
// are gone. After a compaction the model can only GUESS at those, which is the "resumed/degraded context degrades
// accuracy" failure the tester saw. grok-build writes each compacted segment to `compaction/segment_NNN.md` so the
// agent can read_file/grep it to RECOVER exact detail. We port that: a recoverable store under `.reckon/compaction/`
// plus a pointer injected into the digest. On-thesis with the v2.61 grounding directive (recover, don't fabricate).
//
// Verbatim by design (that is the whole point). Each segment is byte-capped so a runaway history can't write an
// unbounded file; the overflow turns get a truncation notice. Effects (fs) are injected so the renderers stay pure.

import fs from "node:fs";
import path from "node:path";

export const COMPACTION_DIR = ".reckon/compaction";
export const SEGMENT_CAP_BYTES = 512 * 1024; // matches grok-build's per-segment cap

export function segmentFileName(index) {
  return `segment_${String(index).padStart(3, "0")}.md`;
}

// The numeric index encoded in a segment filename, or null if it doesn't match the pattern.
export function parseSegmentIndex(name) {
  const m = /^segment_(\d{3})\.md$/.exec(String(name ?? ""));
  return m ? Number(m[1]) : null;
}

function byteLen(s) {
  return Buffer.byteLength(String(s ?? ""), "utf8");
}

// A tool result that looks like a failure — used for the segment's error count (advisory).
const TOOL_ERROR_RE = /^\s*(?:error\b|error:|traceback \(most recent call last\)|exception\b|fatal\b)|did not match|no such file|command failed/i;

function argPath(argsStr) {
  try {
    const a = JSON.parse(argsStr);
    return typeof a?.path === "string" ? a.path : typeof a?.file === "string" ? a.file : null;
  } catch {
    return null;
  }
}

// ── failure ledger (ADOPTED FROM Manus, "keep the wrong stuff in") ────────────────────────────────
//
// Manus: "Erasing failure removes evidence. And without evidence, the model can't adapt." Our compaction digest
// was built by a loop that skips every `tool` message (`if (m.role !== "assistant") continue;`), so it carried
// the files read, the search count and the model's last note — and NOTHING about what had failed. The per-segment
// `toolErrors` count above exists, but it is written to INDEX.md on DISK, not into the digest that stays in
// context. After a fold the model had no trace that anything went wrong, and could walk back into the same dead
// end. (The run-scoped loop/error-streak counters still catch an immediate repeat, so this was never an infinite
// loop — it cost iterations and left the finish summary unable to say what had been tried and rejected.)
//
// A FAILED ACTION here means a tool result carrying an `error` field: the tool refused or could not do the thing.
// A `run_command` that merely exited non-zero is deliberately NOT one — running a suite to see it fail is the
// job, and folding those in would drown the rows that matter.

// WHERE THE RECORDING HAS TO HAPPEN. The first draft of this read the failures out of the folded middle, and
// would have found almost nothing: `compactInFlightHistory` runs BEFORE `summarizeAndCompactHistory` (200 KB vs
// 300 KB) and replaces every failed result past the last THREE with a contentless marker. By fold time the
// evidence is already gone. So a failure is recorded at the moment it is stubbed, into a run-scoped log, and the
// digest renders from that log plus whatever is still live in the middle.
//
// This does NOT reverse the existing policy, which is deliberate and better-reasoned than Manus's blanket
// advice: re-feeding a verbatim error every turn "wastes tokens and can re-anchor it on the dead path", so old
// errors stay dropped. What comes back is the LESSON — one bounded, de-duplicated line per distinct failure —
// not the bulk.

const LEDGER_KEY_CHARS = 100;
const LEDGER_MAX_DISTINCT = 100; // a pathological run cannot grow the log without bound

/** The first line of an error, whitespace-collapsed and bounded — enough to recognise it, short enough to fold. */
function errorShape(content) {
  let text = null;
  try {
    const parsed = JSON.parse(String(content ?? ""));
    if (parsed && typeof parsed === "object" && typeof parsed.error === "string") text = parsed.error;
  } catch {
    /* not JSON: a raw tool payload, which our failing tools never are */
  }
  if (!text) return null;
  const line = text.split("\n")[0].replace(/\s+/g, " ").trim();
  if (!line) return null;
  return line.length > LEDGER_KEY_CHARS ? `${line.slice(0, LEDGER_KEY_CHARS - 1)}…` : line;
}

/**
 * Record one failed tool result into `log` (a Map, insertion-ordered - which is the "first seen" order the
 * renderer breaks count ties by). Returns true when something was recorded. Safe to call on every tool result:
 * a success, a non-JSON payload or a blank error is a non-event.
 */
export function recordFailure(log, tool, content) {
  if (!(log instanceof Map)) return false;
  const shape = errorShape(content);
  if (!shape) return false;
  const name = typeof tool === "string" && tool ? tool : "tool";
  const key = `${name} ${shape}`;
  const existing = log.get(key);
  if (existing) {
    existing.count += 1;
    return true;
  }
  if (log.size >= LEDGER_MAX_DISTINCT) return false;
  log.set(key, { tool: name, shape, count: 1 });
  return true;
}

/** Roll a log up for rendering: most-repeated first, ties in first-seen order, bounded by `maxRows`. */
export function ledgerFromLog(log, { maxRows = 6 } = {}) {
  const all = log instanceof Map ? [...log.values()] : [];
  // Array.prototype.sort is stable, so equal counts keep the Map's insertion (first-seen) order.
  const ranked = [...all].sort((a, b) => b.count - a.count);
  return {
    rows: ranked.slice(0, maxRows).map((r) => ({ ...r })),
    distinct: all.length,
    total: all.reduce((n, r) => n + r.count, 0)
  };
}

/** Convenience for turns still live in the history: build a fresh log and roll it up in one call. */
export function failureLedger(turns = [], toolNameById, options = {}) {
  const log = new Map();
  for (const m of Array.isArray(turns) ? turns : []) {
    if (m?.role !== "tool") continue;
    recordFailure(log, toolNameById?.get?.(m.tool_call_id), m.content);
  }
  return ledgerFromLog(log, options);
}

/** The digest block, or null when nothing failed. */
export function renderFailureLedger(ledger) {
  const rows = ledger?.rows ?? [];
  if (rows.length === 0) return null;
  const lines = rows.map((r) => `- ${r.tool}${r.count > 1 ? ` ×${r.count}` : ""} — ${r.shape}`);
  const hidden = (ledger.distinct ?? rows.length) - rows.length;
  return [
    `Approaches that already FAILED earlier in this run (${ledger.total} failed call(s), ${ledger.distinct} distinct).`,
    "Do not repeat one of these unchanged — change the approach, or say why it cannot be done:",
    ...lines,
    ...(hidden > 0 ? [`(+${hidden} more distinct failure(s); the archived segments hold all of them verbatim.)`] : [])
  ].join("\n");
}

// Structured "what happened in this segment": role counts, tool-use counts, the unique files touched, and how many
// tool results were errors. grok-build renders the same block so the model can scan a segment's shape before reading it.
export function computeSegmentStats(turns = [], toolNameById) {
  const roles = {};
  const tools = {};
  const files = new Set();
  let toolErrors = 0;
  for (const m of turns) {
    const role = m?.role ?? "unknown";
    roles[role] = (roles[role] ?? 0) + 1;
    if (role === "tool") {
      const content = typeof m?.content === "string" ? m.content : "";
      if (TOOL_ERROR_RE.test(content)) toolErrors += 1;
      continue;
    }
    for (const c of m?.tool_calls ?? []) {
      const name = c?.function?.name ?? "?";
      tools[name] = (tools[name] ?? 0) + 1;
      const p = argPath(c?.function?.arguments);
      if (p) files.add(p);
    }
  }
  return { roles, tools, files: [...files], toolErrors };
}

function renderStatsBlock(stats) {
  const roles = Object.entries(stats.roles).map(([r, n]) => `${r}×${n}`).join(", ");
  const tools = Object.entries(stats.tools).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}×${n}`).join(", ");
  return [
    "## Segment stats",
    `- roles: ${roles || "—"}`,
    `- tools: ${tools || "—"}`,
    `- files: ${stats.files.length ? stats.files.join(", ") : "—"}`,
    `- tool errors: ${stats.toolErrors}`,
    ""
  ].join("\n");
}

// A single machine-parseable digest line embedded in each segment so INDEX.md can be rebuilt from the files on disk
// (survives a clear/restart) without re-reading whole segments. Compact key=value, comma-joined lists.
function digestComment({ index, turnCount, at, stats }) {
  const tools = Object.entries(stats.tools).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}:${n}`).join(",") || "-";
  const files = stats.files.join(",") || "-";
  return `<!-- digest: seg=${String(index).padStart(3, "0")} turns=${turnCount} errors=${stats.toolErrors} at=${at ?? "-"} tools=${tools} files=${files} -->`;
}

const DIGEST_RE = /<!-- digest: (.+?) -->/;

function parseDigest(text) {
  const m = DIGEST_RE.exec(String(text ?? ""));
  if (!m) return null;
  const out = {};
  for (const pair of m[1].split(/ (?=\w+=)/)) {
    const eq = pair.indexOf("=");
    if (eq > 0) out[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return out;
}

// Render ONE conversation message verbatim as markdown. Assistant tool_calls and tool results are labelled so the
// recovered text reads as a transcript. Arguments/outputs are kept in full — the segment byte-cap bounds total size.
function renderTurn(msg, n, toolNameById) {
  const role = msg?.role ?? "unknown";
  const content = typeof msg?.content === "string" ? msg.content : "";
  const out = [`### Turn ${n} — ${role}`, ""];
  if (role === "tool") {
    const tn = toolNameById?.get?.(msg?.tool_call_id) ?? "tool";
    out.push(`_result of \`${tn}\` (call ${msg?.tool_call_id ?? "?"})_`, "", "```", content || "(empty)", "```");
  } else {
    if (content.trim()) out.push(content);
    for (const c of msg?.tool_calls ?? []) {
      const fn = c?.function ?? {};
      out.push("", `→ call \`${fn.name ?? "?"}\``, "```json", String(fn.arguments ?? ""), "```");
    }
  }
  return out.join("\n");
}

// Render a full segment file: a HISTORICAL banner + metadata + the verbatim turns, byte-capped with a truncation
// notice for any overflow. `summary` is the pre-compaction "latest notes" (already curated by the caller).
export function renderSegment({ index, turns = [], at, summary = "", toolNameById, capBytes = SEGMENT_CAP_BYTES } = {}) {
  const label = String(index ?? 0).padStart(3, "0");
  const stats = computeSegmentStats(turns, toolNameById);
  const header =
    [
      "# HISTORICAL — DO NOT EDIT",
      `# Compaction segment ${label}: verbatim pre-compaction turns, saved so the agent can recover exact detail.`,
      digestComment({ index: index ?? 0, turnCount: turns.length, at, stats }),
      "",
      `- segment: ${label}`,
      `- turns: ${turns.length}`,
      at ? `- saved-at: ${at}` : null,
      summary ? `- latest-notes: ${String(summary).replace(/\s+/g, " ").slice(0, 400)}` : null,
      "",
      renderStatsBlock(stats),
      "---",
      ""
    ]
      .filter((l) => l !== null)
      .join("\n") + "\n";

  const blocks = [];
  let used = byteLen(header);
  let omitted = 0;
  for (let i = 0; i < turns.length; i += 1) {
    const block = renderTurn(turns[i], i + 1, toolNameById) + "\n\n";
    const bytes = byteLen(block);
    if (used + bytes > capBytes && blocks.length > 0) {
      omitted = turns.length - i;
      break;
    }
    blocks.push(block);
    used += bytes;
  }
  if (omitted > 0) blocks.push(`> [... TRUNCATED at ${capBytes} bytes, ${omitted} turn(s) omitted ...]\n`);
  return header + blocks.join("");
}

// Rewrite INDEX.md listing every segment present. Best-effort; a write failure never propagates.
export function updateCompactionIndex(dir, fsImpl = fs) {
  let segs = [];
  try {
    segs = fsImpl
      .readdirSync(dir)
      .filter((n) => parseSegmentIndex(n) !== null)
      .sort();
  } catch {
    return;
  }
  // Rebuild from the files on disk (so a clear/restart is reflected). Each row is the segment's own digest comment,
  // parsed back — turns, errors, tools, files — so the model can pick the right segment WITHOUT opening each one.
  const rows = segs.map((s) => {
    let d = null;
    try {
      d = parseDigest(fsImpl.readFileSync(path.join(dir, s), "utf8"));
    } catch {
      /* fall back to the bare filename */
    }
    if (!d) return `- \`${s}\``;
    const tools = d.tools && d.tools !== "-" ? ` · tools: ${d.tools.replace(/,/g, ", ")}` : "";
    const files = d.files && d.files !== "-" ? ` · files: ${d.files.replace(/,/g, ", ")}` : "";
    const errs = Number(d.errors) > 0 ? ` · ${d.errors} tool-error(s)` : "";
    return `- \`${s}\` — ${d.turns ?? "?"} turns${errs}${tools}${files}`;
  });
  const lines = [
    "# Compaction index",
    "",
    "Verbatim pre-compaction turns, written when the agent compacted its history to save context.",
    "Read a segment file, or grep this folder, to recover an exact tool output / snippet / generated passage",
    "instead of reconstructing it from memory. Each row below summarises that segment's turns, tools, and files.",
    "",
    ...rows
  ];
  try {
    fsImpl.writeFileSync(path.join(dir, "INDEX.md"), lines.join("\n") + "\n", "utf8");
  } catch {
    /* best-effort */
  }
}

// Persist one compaction under `<workspaceRoot>/.reckon/compaction/`. Returns { rel, rels, index, file } for the
// recovery pointer (`rel`/`index`/`file` name the first segment), or null if nothing was written (no workspace, no
// turns, or a write error). Never throws.
// 2026-12-29 (compaction recall test): a compaction larger than one segment is split across consecutive segments
// instead of being cut at the cap. The trigger counts characters and the cap counts bytes, and the store keeps the
// original (unstubbed) turns, so a two-byte language or a few big tool outputs overflowed one segment and the newest
// turns of the compaction were never written anywhere. A single turn over the cap still gets a segment of its own.
const SEGMENT_HEADER_RESERVE = 64 * 1024;
function splitTurns(turns, toolNameById, capBytes) {
  const budget = Math.max(1, capBytes - SEGMENT_HEADER_RESERVE);
  const chunks = [];
  let current = [];
  let used = 0;
  for (let i = 0; i < turns.length; i += 1) {
    const bytes = byteLen(renderTurn(turns[i], i + 1, toolNameById)) + 2;
    if (current.length > 0 && used + bytes > budget) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(turns[i]);
    used += bytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export function writeCompactionSegment({ workspaceRoot, turns, at, summary, toolNameById, fsImpl = fs, capBytes = SEGMENT_CAP_BYTES } = {}) {
  if (!workspaceRoot || !Array.isArray(turns) || turns.length === 0) return null;
  const dir = path.join(workspaceRoot, COMPACTION_DIR);
  try {
    fsImpl.mkdirSync(dir, { recursive: true });
    let next = 0;
    try {
      const existing = fsImpl
        .readdirSync(dir)
        .map(parseSegmentIndex)
        .filter((x) => x !== null);
      if (existing.length) next = Math.max(...existing) + 1;
    } catch {
      /* empty dir */
    }
    const first = next;
    const files = [];
    for (const chunk of splitTurns(turns, toolNameById, capBytes)) {
      const file = segmentFileName(next);
      // A chunk is sized to fit; the cap stays as the bound for a single turn larger than a whole segment.
      const md = renderSegment({ index: next, turns: chunk, at, summary, toolNameById, capBytes: Math.max(capBytes, byteLen(renderTurn(chunk[0], 1, toolNameById)) + SEGMENT_HEADER_RESERVE) });
      fsImpl.writeFileSync(path.join(dir, file), md, "utf8");
      files.push(file);
      next += 1;
    }
    updateCompactionIndex(dir, fsImpl);
    const rels = files.map((file) => `${COMPACTION_DIR}/${file}`);
    return { rel: rels[0], rels, index: first, file: files[0] };
  } catch {
    return null; // a compaction must never fail because the recovery store couldn't be written
  }
}

// The digest line pointing the model at the saved segment(s).
export function recoveryPointer(rel, turnCount) {
  const rels = (Array.isArray(rel) ? rel : [rel]).map((r) => `\`${r}\``).join(", ");
  return (
    `Full pre-compaction detail (exact tool outputs and the text you generated across these ${turnCount} turns) was ` +
    `saved to ${rels}. Use read_file or grep on \`${COMPACTION_DIR}/\` to recover a specific output or snippet ` +
    `VERBATIM if you need it — do not reconstruct it from memory.`
  );
}

// Remove a stale store at run start so segment indices restart per run (a prior run's segments would otherwise be
// mistaken for this run's history). Best-effort; never throws.
export function clearCompactionStore(workspaceRoot, fsImpl = fs) {
  if (!workspaceRoot) return;
  try {
    fsImpl.rmSync(path.join(workspaceRoot, COMPACTION_DIR), { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
}

// Default-ON, disabled with RECKON_COMPACTION_RECOVER=0 (mirrors RECKON_METRICS).
export function compactionRecoverEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(String(env?.RECKON_COMPACTION_RECOVER ?? "").trim());
}
