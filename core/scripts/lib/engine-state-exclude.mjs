// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.175.0 (field, project A — R7, the 2026-09-23 field feedback): `.reckon/spill`,
// `.reckon/compaction` and the memory landed in the project tree as untracked files, and the lead added `.reckon/`
// to `.gitignore` by hand. The engine's state stays under `.reckon/` — it is where the model's workspace-bounded
// tools can read it — but it must never become the operator's untracked files. On a write run's first use in a git
// workspace the state paths go into `.git/info/exclude` as one managed block: per clone, never committed, added only
// for the paths git does not already ignore, idempotent, and said once. The operator's own configuration under
// `.reckon/` — `skills/`, `rules/`, `hooks/` — is never excluded: those are theirs to track.
import fs from "node:fs";
import path from "node:path";

import { runCommand } from "./process.mjs";

/** The engine's state paths under `.reckon/` — never `skills/`, `rules/` or `hooks/`. */
export const ENGINE_STATE_PATHS = Object.freeze([
  ".reckon/spill/",
  ".reckon/compaction/",
  ".reckon/scratch/",
  ".reckon/memory.json",
  ".reckon/obligations.json",
  ".reckon/brief-checklist.json",
  ".reckon/migration-map.json",
  ".reckon/metrics.json",
  ".reckon/routines/"
]);

export const ENGINE_STATE_MARKER = "# reckon engine state (managed; delete the block to track these)";

function git(cwd, args) {
  return runCommand("git", args, { cwd });
}

/** The clone's exclude file (`git rev-parse --git-path info/exclude` — a worktree's `.git` is a file), or null outside a repository. */
export function excludeFilePath(workspaceRoot) {
  const r = git(workspaceRoot, ["rev-parse", "--git-path", "info/exclude"]);
  if (r.status !== 0) return null;
  const printed = String(r.stdout ?? "").trim();
  return printed ? path.resolve(workspaceRoot, printed) : null;
}

function isIgnored(workspaceRoot, rel) {
  return git(workspaceRoot, ["check-ignore", "-q", "--no-index", rel]).status === 0;
}

/** The paths an earlier managed block lists, in order. */
export function managedPaths(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const at = lines.indexOf(ENGINE_STATE_MARKER);
  if (at === -1) return [];
  const out = [];
  for (let i = at + 1; i < lines.length && lines[i].startsWith(".reckon/"); i += 1) out.push(lines[i]);
  return out;
}

/** The exclude file without its managed block (the marker line and the `.reckon/` lines right under it). */
export function stripManagedBlock(text) {
  const source = String(text ?? "");
  const lines = source.split(/\r?\n/);
  const at = lines.indexOf(ENGINE_STATE_MARKER);
  if (at === -1) return source;
  let end = at + 1;
  while (end < lines.length && lines[end].startsWith(".reckon/")) end += 1;
  return [...lines.slice(0, at), ...lines.slice(end)].join("\n");
}

/**
 * Ensure the engine's state paths are excluded from the operator's index. Returns `{ added, file }` — `added` the
 * paths written this call (empty when every path was already ignored, in which case the file is not touched) —
 * or `{ skipped, added: [], file: null }` outside a git repository. Never throws: an unwritable exclude file is
 * reported as nothing added.
 */
export function ensureEngineStateExcluded(workspaceRoot) {
  const file = excludeFilePath(workspaceRoot);
  if (!file) return { skipped: "not a git repository", added: [], file: null };
  const candidates = [...ENGINE_STATE_PATHS];
  const missing = candidates.filter((p) => !isIgnored(workspaceRoot, p));
  if (missing.length === 0) return { added: [], file };
  let existing = "";
  try {
    existing = fs.readFileSync(file, "utf8");
  } catch {
    existing = "";
  }
  const without = stripManagedBlock(existing);
  const kept = managedPaths(existing);
  // The candidates the block must carry (the ones it already did plus the ones missing now), then any path an
  // earlier release's block managed that this list no longer names — dropping it would put that path back in the
  // operator's status.
  const block = [
    ENGINE_STATE_MARKER,
    ...candidates.filter((p) => kept.includes(p) || missing.includes(p)),
    ...kept.filter((p) => !candidates.includes(p))
  ];
  const body = without.replace(/\s+$/, "");
  const next = `${body ? `${body}\n` : ""}${block.join("\n")}\n`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next, "utf8");
  } catch {
    return { added: [], file };
  }
  return { added: missing, file };
}

/** The one log line, or null when nothing was added. */
export function describeEngineStateExclusion(result) {
  const n = Array.isArray(result?.added) ? result.added.length : 0;
  if (n === 0) return null;
  return `Engine state: ${n} path(s) under .reckon/ added to .git/info/exclude (not committed — delete the block to track them)`;
}
