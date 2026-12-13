// SPDX-License-Identifier: AGPL-3.0-or-later
// COGNITIVE-ARCH Part 1 (increment 2): a lightweight built-in symbol/file index injected into the agent's
// cacheable prefix, so it can target an edit by jumping to a line + reading a NARROW window instead of paging
// through a 5k-line file piecemeal (the EV1 stall / EU3 token burn root). Bounded walk (shares the metrics
// IGNORE_DIRS + a file cap) so it stays cheap on a large repo; advisory only.
//
// This OVERLAPS the external CodeGraph (already integrated via code_search/code_recall when present and far
// richer — callers, call paths). So the map is the *no-CodeGraph fallback*: by default it builds only when
// there is no `.codegraph/` index. RECKON_PROJECT_MAP forces it on (1/on) or off (0/off) regardless.

import fs from "node:fs";
import path from "node:path";
import { CODE_FILE_RE as CODE_RE, IGNORE_DIRS } from "./scan-filters.mjs";

// Top-level definitions only (column 0 or an `export`/`default`/`async` prefix). Methods inside a class/object
// are intentionally skipped — the map points you AT the file+line; you read the narrow window for the rest.
const JS_PATTERNS = [
  [/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, "fn"],
  [/^(?:export\s+)?(?:default\s+)?class\s+([A-Za-z_$][\w$]*)/, "class"],
  [/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/, "const"],
];
const PY_PATTERNS = [
  [/^class\s+([A-Za-z_]\w*)/, "class"],
  [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, "def"],
];

function extractSymbols(content, isPython, perFileCap) {
  const patterns = isPython ? PY_PATTERNS : JS_PATTERNS;
  const lines = content.split(/\r?\n/);
  const out = [];
  let extra = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // cheap pre-filter: a top-level def never starts with whitespace
    if (line.length === 0 || line[0] === " " || line[0] === "\t") continue;
    for (const [re, kind] of patterns) {
      const m = re.exec(line);
      if (m) {
        if (out.length < perFileCap) out.push({ name: m[1], kind, line: i + 1 });
        else extra += 1;
        break;
      }
    }
  }
  return { symbols: out, extra };
}

// Walk the workspace and collect each code file's top-level symbols. Bounded (IGNORE_DIRS + maxFiles). Returns
// only files that actually have symbols. Pure-ish (reads disk, no writes).
export function buildProjectMap(workspaceRoot, { maxFiles = 8000, perFileCap = 60, maxFileBytes = 600_000 } = {}) {
  const files = [];
  let scanned = 0;
  let truncated = false;

  const walk = (absDir, rel) => {
    if (scanned > maxFiles) { truncated = true; return; }
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const name = e.name;
      const relPath = rel ? `${rel}/${name}` : name;
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(name) || name.startsWith(".")) continue;
        walk(path.join(absDir, name), relPath);
      } else if (e.isFile() && CODE_RE.test(name)) {
        scanned += 1;
        if (scanned > maxFiles) { truncated = true; return; }
        let content;
        try {
          if (fs.statSync(path.join(absDir, name)).size > maxFileBytes) continue;
          content = fs.readFileSync(path.join(absDir, name), "utf8");
        } catch {
          continue;
        }
        const { symbols, extra } = extractSymbols(content, /\.py$/i.test(name), perFileCap);
        if (symbols.length > 0) files.push({ path: relPath, symbols, extra });
      }
    }
  };
  walk(workspaceRoot, "");
  return { files, truncated };
}

// FEEDBACK (tester M15/M18 — residual monolith recon-cost lever): when a `.codegraph/` index EXISTS the built-in
// map is skipped, so the agent got NO up-front pointer to the big files — and it still paged them (read/grep) instead
// of using code_search/code_recall, so recon in god-files stayed expensive even after the v2.38 localize-first nudge.
// This finds the repo's large source files (bounded walk, size-pruned before reading) so a lean preamble can point
// the agent at codegraph navigation for exactly those files, PROACTIVELY. Returns [{ path, lines }], biggest first.
const MONOLITH_LINES = 800; // mirrors agent.mjs MONOLITH_EDIT_LINES — the "large file" threshold
export function findMonolithFiles(workspaceRoot, { minLines = MONOLITH_LINES, max = 8, maxFiles = 8000 } = {}) {
  const out = [];
  let scanned = 0;
  const walk = (absDir, rel) => {
    if (scanned > maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const name = e.name;
      const relPath = rel ? `${rel}/${name}` : name;
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(name) || name.startsWith(".")) continue;
        walk(path.join(absDir, name), relPath);
        continue;
      }
      if (!e.isFile() || !CODE_RE.test(name)) continue;
      scanned += 1;
      if (scanned > maxFiles) return;
      try {
        const abs = path.join(absDir, name);
        // Cheap SAFE prune: an N-line file needs at least N-1 newline bytes, so anything under minLines bytes
        // cannot possibly reach minLines lines. Deliberately conservative (not bytes-per-line heuristic) so a
        // real monolith with short lines is never false-dropped.
        if (fs.statSync(abs).size < minLines) continue;
        const lines = fs.readFileSync(abs, "utf8").split(/\r?\n/).length;
        if (lines >= minLines) out.push({ path: relPath, lines });
      } catch {
        /* unreadable — skip */
      }
    }
  };
  walk(workspaceRoot, "");
  return out.sort((a, b) => b.lines - a.lines).slice(0, max);
}

// A lean codegraph-first preamble for a repo that has BOTH a codegraph index and large files. Empty when there are
// no large files (so a normal repo gets nothing — no behavior change).
export function buildCodegraphMonolithPreamble(monoliths) {
  if (!(monoliths?.length)) return "";
  const list = monoliths.map((m) => `\`${m.path}\` (~${m.lines} lines)`).join(", ");
  return (
    "This repo has a codegraph index AND large files. LOCALIZE edits with `code_search` / `code_recall` FIRST — they " +
    "return a symbol's definition line AND its callers in ONE call. Do NOT read these large files whole to find a " +
    "symbol; that burns budget and drowns your context. Read only the narrow range code_search points you to, then " +
    `edit_in_symbol / edit_range there. Large files here: ${list}.`
  );
}

// A compact preamble. Files richest in symbols come first so the char cap keeps the most structural files.
// Each symbol renders as `name:line` (the line is what you jump to); classes get a `*` marker.
export function renderProjectMapPreamble(map, { maxChars = 6000 } = {}) {
  if (!map || !Array.isArray(map.files) || map.files.length === 0) return "";
  const ranked = [...map.files].sort(
    (a, b) => b.symbols.length - a.symbols.length || a.path.localeCompare(b.path)
  );
  const header =
    "Project map — where top-level symbols are defined (built-in fallback index). LOCATE an edit by this: jump " +
    "to the line and read a NARROW window around it instead of paging the whole file. The index can lag the " +
    "live file by a few lines — confirm against the file before editing.";
  const out = [header];
  let used = header.length;
  let shown = 0;
  for (const f of ranked) {
    const syms = f.symbols
      .map((s) => `${s.kind === "class" ? "*" : ""}${s.name}:${s.line}`)
      .join(", ");
    const tail = f.extra > 0 ? `, +${f.extra} more` : "";
    const line = `- ${f.path}: ${syms}${tail}`;
    if (used + line.length + 1 > maxChars) break;
    out.push(line);
    used += line.length + 1;
    shown += 1;
  }
  if (shown < ranked.length || map.truncated) {
    out.push(`(map truncated — ${shown} of ${ranked.length} files shown${map.truncated ? "; walk capped" : ""})`);
  }
  return out.join("\n");
}

function rawMode(env) {
  return String(env?.RECKON_PROJECT_MAP ?? "").trim().toLowerCase();
}

// A `.codegraph/` index means the richer external map is available via code_search/code_recall — skip the
// built-in fallback to avoid redundant prefix bloat.
export function codegraphPresent(workspaceRoot) {
  try {
    return fs.existsSync(path.join(workspaceRoot, ".codegraph"));
  } catch {
    return false;
  }
}

// Decide whether to build the built-in map. Default (unset/"auto"): only when CodeGraph is absent. Explicit
// on (1/true/on/force) builds regardless; off (0/false/off) disables entirely.
export function shouldBuildProjectMap({ env = process.env, hasCodegraph = false } = {}) {
  const v = rawMode(env);
  if (/^(0|false|off|no)$/.test(v)) return false;
  if (/^(1|true|on|yes|force)$/.test(v)) return true;
  return !hasCodegraph;
}
