// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-a2a (D1/D3): the workspaces a running `reckon serve` may start work in. The list comes from `--workspace`
// (repeatable) or RECKON_SERVE_WORKSPACES (path-delimiter separated), and every entry and every request is compared
// after realpath and git-toplevel resolution, so an alias, a symlink or a subdirectory of an allowed repository
// resolves to the same entry and a path outside the list never does.
import fs from "node:fs";
import path from "node:path";

import { resolveWorkspaceRoot } from "./workspace.mjs";

export const SERVE_WORKSPACES_ENV = "RECKON_SERVE_WORKSPACES";

const keyOf = (dir) => (process.platform === "win32" ? dir.toLowerCase() : dir);

/** The raw list: the flags when given, else the env (split on the OS path delimiter). */
export function readWorkspaceList(flags = [], env = process.env) {
  const given = (Array.isArray(flags) ? flags : [flags]).map((s) => String(s ?? "").trim()).filter(Boolean);
  if (given.length) return given;
  return String(env[SERVE_WORKSPACES_ENV] ?? "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Resolve one directory to its canonical workspace root, or null when it is not an existing directory. */
export function canonicalWorkspace(dir) {
  if (typeof dir !== "string" || !dir || !path.isAbsolute(dir)) return null;
  let real;
  try {
    real = fs.realpathSync.native(dir);
    if (!fs.statSync(real).isDirectory()) return null;
  } catch {
    return null;
  }
  let root = resolveWorkspaceRoot(real);
  try {
    root = fs.realpathSync.native(root);
  } catch {
    return null;
  }
  return { root, key: keyOf(root) };
}

/** Resolve the configured list once at start; a missing entry is refused by name instead of silently dropped. */
export function resolveAllowList(raw) {
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    const abs = path.resolve(entry);
    const resolved = canonicalWorkspace(abs);
    if (!resolved) throw new Error(`serve-workspace-missing: ${entry} is not an existing directory (from --workspace / ${SERVE_WORKSPACES_ENV})`);
    if (seen.has(resolved.key)) continue;
    seen.add(resolved.key);
    out.push(resolved);
  }
  return out;
}

/** The allowed entry a request's directory resolves into, or null. */
export function matchWorkspace(allow, dir) {
  const resolved = canonicalWorkspace(dir);
  if (!resolved) return null;
  return allow.find((entry) => entry.key === resolved.key) ?? null;
}

/** Is a job's recorded workspace root one of the allowed ones (for cancel / steer from the local API)? */
export function isAllowedRoot(allow, root) {
  if (typeof root !== "string" || !root) return false;
  let real = root;
  try {
    real = fs.realpathSync.native(root);
  } catch {
    return false;
  }
  return allow.some((entry) => entry.key === keyOf(real));
}

// ── serve-onboarding (D3): workspaces added from the dashboard ──────────────────────────────────────────────────
export const WORKSPACES_FILE = "workspaces.json";

/** Is `root` the top of a git work tree (a `.git` directory or file right there)? */
export function isGitWorkTree(root) {
  try {
    return fs.existsSync(path.join(root, ".git"));
  } catch {
    return false;
  }
}

/** The roots the dashboard added, as written (an unreadable or missing file is an empty list). */
export function readPersistedWorkspaces(serveDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(serveDir, WORKSPACES_FILE), "utf8"));
    return Array.isArray(parsed?.roots) ? parsed.roots.filter((r) => typeof r === "string" && r) : [];
  } catch {
    return [];
  }
}

export function writePersistedWorkspaces(serveDir, roots) {
  const file = path.join(serveDir, WORKSPACES_FILE);
  fs.writeFileSync(file, `${JSON.stringify({ v: 1, roots }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* not every OS honours modes */ }
}

/**
 * The service's allow-list: the fixed entries (--workspace / RECKON_SERVE_WORKSPACES, already resolved) and the
 * persisted ones that still resolve. Each entry says where it came from; a persisted root that no longer exists is
 * reported in `missing` instead of failing the start.
 */
export function mergeAllowList(fixed, persistedRaw) {
  const out = fixed.map((w) => ({ ...w, source: "fixed" }));
  const missing = [];
  for (const raw of persistedRaw) {
    const resolved = canonicalWorkspace(path.resolve(raw));
    if (!resolved) {
      missing.push(raw);
      continue;
    }
    if (out.some((w) => w.key === resolved.key)) continue;
    out.push({ ...resolved, source: "added" });
  }
  return { allow: out, missing };
}

/** Check a directory the operator wants to add: it must exist and be (inside) a git work tree. */
export function checkAddableWorkspace(dir) {
  if (typeof dir !== "string" || !dir.trim()) return { ok: false, reason: "a folder path is required" };
  if (!path.isAbsolute(dir.trim())) return { ok: false, reason: "the path must be absolute" };
  const resolved = canonicalWorkspace(path.resolve(dir.trim()));
  if (!resolved) return { ok: false, reason: `${dir.trim()} is not an existing folder` };
  if (!isGitWorkTree(resolved.root)) return { ok: false, reason: `${resolved.root} is not inside a git work tree; run \`git init\` there first` };
  return { ok: true, ...resolved };
}
