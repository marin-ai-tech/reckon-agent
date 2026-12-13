// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM opencode (formatters): "format files after they are written or edited using language-specific
// formatters" — their table is 27 tools deep; this one is deliberately four, chosen for zero scaffolding.
//
// The class it closes is one this engine has already met from the other side: the freshness watch's own
// comment records "a formatter the gate ran" rewriting files AFTER the model saw them — anchors drift, the
// diff fills with whitespace churn, and the gate's formatter and the model fight over the same bytes. Running
// the project's formatter engine-side, immediately after each edit, means the model's next read is already
// formatter-clean and the gate has nothing left to rewrite. Interplay worth naming: a formatted file can
// shift whitespace under an anchor the model still holds — that is exactly the drift the fuzzy edit matcher
// exists to absorb, so the two features compose instead of conflicting.
//
// Opt-in (RECKON_FORMAT=1), like upstream's "disabled by default": a formatter is a tool the OPERATOR's
// project must own. prettier runs only from the project's own node_modules (no npx, no network); the others
// only when already on PATH. A missing tool means silence, never an error.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const FORMAT_ENV = "RECKON_FORMAT";

export function formatEnabled(env = process.env) {
  return /^(1|true|on)$/i.test(String(env?.[FORMAT_ENV] ?? "").trim());
}

const MAX_FORMAT_BYTES = 512 * 1024;
const FORMAT_TIMEOUT_MS = 10_000;

// extension -> ordered candidates; first AVAILABLE wins. `$FILE` is replaced with the absolute path.
const TABLE = [
  { exts: [".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".json", ".css", ".scss", ".html"], candidates: [{ name: "prettier", local: true, argv: ["--write", "$FILE"] }] },
  { exts: [".py"], candidates: [{ name: "ruff", argv: ["format", "$FILE"] }, { name: "black", argv: ["-q", "$FILE"] }] },
  { exts: [".go"], candidates: [{ name: "gofmt", argv: ["-w", "$FILE"] }] },
  { exts: [".rs"], candidates: [{ name: "rustfmt", argv: ["$FILE"] }] }
];

function localPrettier(workspaceRoot) {
  const bin = process.platform === "win32" ? "prettier.cmd" : "prettier";
  const p = path.join(workspaceRoot, "node_modules", ".bin", bin);
  return fs.existsSync(p) ? p : null;
}

/**
 * Resolve the formatter for one file, or null. `probeCache` memoises availability per (root, tool) so a run
 * pays each PATH probe once. Injectable `run` for tests.
 */
export function resolveFormatter(rel, workspaceRoot, { probeCache = new Map(), run = spawnSync } = {}) {
  const ext = (String(rel).match(/\.[A-Za-z]+$/) ?? [""])[0].toLowerCase();
  const row = TABLE.find((r) => r.exts.includes(ext));
  if (!row) return null;
  for (const cand of row.candidates) {
    const key = `${workspaceRoot}|${cand.name}`;
    if (!probeCache.has(key)) {
      if (cand.local) {
        probeCache.set(key, localPrettier(workspaceRoot));
      } else {
        const probe = run(cand.name, ["--version"], { encoding: "utf8", timeout: 5000, shell: process.platform === "win32" });
        probeCache.set(key, probe?.status === 0 ? cand.name : null);
      }
    }
    const bin = probeCache.get(key);
    if (bin) return { name: cand.name, bin, argv: cand.argv };
  }
  return null;
}

/**
 * Format one just-edited file in place. Returns null (nothing applicable / tool missing / file too big),
 * or { name, changed, error? }. Never throws — a formatter must not be able to break an edit that already
 * landed.
 */
export function formatFileAfterEdit(workspaceRoot, rel, { probeCache, run = spawnSync } = {}) {
  const resolved = resolveFormatter(rel, workspaceRoot, { probeCache, run });
  if (!resolved) return null;
  const absolute = path.join(workspaceRoot, rel);
  let before;
  try {
    const stat = fs.statSync(absolute);
    if (!stat.isFile() || stat.size > MAX_FORMAT_BYTES) return null;
    before = fs.readFileSync(absolute, "utf8");
  } catch {
    return null;
  }
  const argv = resolved.argv.map((a) => (a === "$FILE" ? absolute : a));
  try {
    const res = run(resolved.bin, argv, { cwd: workspaceRoot, encoding: "utf8", timeout: FORMAT_TIMEOUT_MS, shell: process.platform === "win32" });
    if (res?.status !== 0) {
      return { name: resolved.name, changed: false, error: `exit ${res?.status ?? "?"}` };
    }
    const after = fs.readFileSync(absolute, "utf8");
    return { name: resolved.name, changed: after !== before };
  } catch (error) {
    return { name: resolved.name, changed: false, error: error instanceof Error ? error.message : String(error) };
  }
}
