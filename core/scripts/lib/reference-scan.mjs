// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (reckon-office field campaign §4.2 / §4.4 / §4.5 / §5.25 — FOUR false "WIRED INTO NOTHING" reports in one
// project: `SearchIndex`, `OrphanEntry`, `App`, `ResearchWorker`, each demonstrably imported and called from
// `ui_thread.py` / `kb_deep_research.py` / `main.py`): the orphan scanner's reference lookup was `git grep`, which
// searches TRACKED files only — and returns status 1 (no matches) for an untracked working tree exactly as it does
// for a symbol nobody references. In a project whose sources were never committed (the field case: a package the
// agent itself created), EVERY new module therefore read as orphaned. Not-a-git-repo produced the same empty answer.
//
// The bug is not the grep; it is that an UNDECIDABLE lookup was rendered as a positive finding. This module is the
// decidable half: a bounded filesystem walk that sees the working tree as it actually is — tracked or not, git or no
// git — and returns null only when it truly could not look (unreadable root), so the caller can stay silent instead
// of accusing.

import fs from "node:fs";
import path from "node:path";

import { CODE_FILE_RE, IGNORE_DIRS } from "./scan-filters.mjs";

/**
 * Workspace-relative files whose text contains `symbol` as a WHOLE WORD. Bounded like the project-map walk
 * (shared IGNORE_DIRS, a file cap, a size cap) so it stays cheap on a large repo.
 * Returns null when the walk could not run at all (an unreadable root) — undecidable, never "nobody references it".
 */
export function workspaceGrepFiles(workspaceRoot, symbol, { maxFiles = 4000, maxFileBytes = 600_000 } = {}) {
  const sym = String(symbol ?? "").trim();
  if (!/^[A-Za-z_]\w*$/.test(sym)) return [];
  const re = new RegExp(`(?<![\\w$])${sym}(?![\\w$])`);
  const out = [];
  let scanned = 0;
  let walked = false;

  const walk = (absDir, rel) => {
    if (scanned > maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    walked = true;
    for (const entry of entries) {
      const name = entry.name;
      const relPath = rel ? `${rel}/${name}` : name;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(name) || name.startsWith(".")) continue;
        walk(path.join(absDir, name), relPath);
        continue;
      }
      if (!entry.isFile() || !CODE_FILE_RE.test(name)) continue;
      scanned += 1;
      if (scanned > maxFiles) return;
      try {
        const abs = path.join(absDir, name);
        if (fs.statSync(abs).size > maxFileBytes) continue;
        if (re.test(fs.readFileSync(abs, "utf8"))) out.push(relPath);
      } catch {
        /* unreadable file — not a reference either way */
      }
    }
  };
  walk(workspaceRoot, "");
  return walked ? out : null;
}

/**
 * The reference lookup the orphan scanner uses: git first (fast, respects .gitignore), the filesystem walk when git
 * cannot answer — untracked working tree, no repo, no git binary. Returns null when NEITHER could look, so the
 * caller reports nothing rather than guessing.
 *
 * `gitLookup` returns an array (git ran) or null (git could not run); injected for testability.
 */
export function referencingFiles(workspaceRoot, symbol, { gitLookup, fsLookup = workspaceGrepFiles } = {}) {
  let viaGit = null;
  try {
    viaGit = typeof gitLookup === "function" ? gitLookup(workspaceRoot, symbol) : null;
  } catch {
    viaGit = null;
  }
  // A git answer that found the module's OWN file is trustworthy: the tree is tracked and the grep really searched
  // it. An EMPTY git answer is the ambiguous one (untracked tree vs genuinely unreferenced), so confirm it against
  // the filesystem before anyone calls a module orphaned.
  if (Array.isArray(viaGit) && viaGit.length > 0) return viaGit;
  let viaFs = null;
  try {
    viaFs = fsLookup(workspaceRoot, symbol);
  } catch {
    viaFs = null;
  }
  if (Array.isArray(viaFs)) return viaFs;
  return Array.isArray(viaGit) ? viaGit : null;
}
