// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM jcode (its swarm layer notifies agent B when agent A modifies a file B has read): a run holds a copy
// of every file it read, and that copy silently goes stale when ANYTHING else writes the file.
//
// We caught this only at the moment of an edit — "the file changed since you read it. Re-read and retry" — which is
// late in two ways. The model has already reasoned, planned and drafted against a stale copy by then, and a whole
// class of staleness never reaches an edit at all: a REPORT written from a file that has since changed, or a "the
// code does X" claim in the final summary that stopped being true mid-run. The realistic writers are not exotic:
// the operator editing in their IDE while a background job runs, a second job in the same repo (the field campaign
// ran several), and — most often — the gate command itself, since formatters (`black`, `prettier --write`,
// `cargo fmt`, `ruff --fix`) rewrite the very files the run is working on.
//
// Detection is two-stage on purpose: mtime+size is the cheap gate, and only a file that trips it gets re-hashed.
// So the common case costs one `stat` per tracked file, and a formatter that rewrites a file to IDENTICAL bytes
// (the classic mtime false positive) is never reported.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_TRACKED = 64; // a bounded working set; the oldest stamp is dropped, not the newest
const MAX_HASH_BYTES = 2 * 1024 * 1024;

function hashOf(text) {
  return crypto.createHash("sha1").update(String(text ?? "")).digest("hex").slice(0, 16);
}

/**
 * Remember the state of a file at the moment the run READ it. `content` is what the reader got, so the hash is of
 * the same bytes the model saw.
 */
export function stampRead(stamps, workspaceRoot, relPath, content) {
  if (!(stamps instanceof Map) || !relPath) return;
  let stat = null;
  try {
    stat = fs.statSync(path.join(workspaceRoot, relPath));
  } catch {
    return; // unreadable now -> nothing to compare against later
  }
  stamps.delete(relPath); // re-insert so Map iteration order is least-recently-stamped first
  stamps.set(relPath, { mtimeMs: stat.mtimeMs, size: stat.size, hash: hashOf(content) });
  while (stamps.size > MAX_TRACKED) {
    const oldest = stamps.keys().next().value;
    stamps.delete(oldest);
  }
}

/** Our own write landed — re-stamp from disk so the run never reports itself as an external writer. */
export function restampAfterWrite(stamps, workspaceRoot, relPath) {
  if (!(stamps instanceof Map) || !stamps.has(relPath)) return;
  try {
    const abs = path.join(workspaceRoot, relPath);
    const stat = fs.statSync(abs);
    const content = stat.size <= MAX_HASH_BYTES ? fs.readFileSync(abs, "utf8") : "";
    stamps.set(relPath, { mtimeMs: stat.mtimeMs, size: stat.size, hash: hashOf(content) });
  } catch {
    stamps.delete(relPath); // gone (a delete/rename) — stop tracking rather than report it forever
  }
}

/**
 * Files whose CONTENT changed since the run read them. Re-stamps what it reports, so each change is announced once.
 * Returns [{ path, kind: "changed" | "deleted" }].
 */
export function detectStaleReads(stamps, workspaceRoot) {
  const out = [];
  if (!(stamps instanceof Map) || stamps.size === 0) return out;
  for (const [rel, stamp] of [...stamps]) {
    const abs = path.join(workspaceRoot, rel);
    let stat = null;
    try {
      stat = fs.statSync(abs);
    } catch {
      stamps.delete(rel);
      out.push({ path: rel, kind: "deleted" });
      continue;
    }
    if (stat.mtimeMs === stamp.mtimeMs && stat.size === stamp.size) continue; // cheap gate: untouched
    let content = "";
    try {
      content = stat.size <= MAX_HASH_BYTES ? fs.readFileSync(abs, "utf8") : "";
    } catch {
      continue;
    }
    const hash = hashOf(content);
    // Re-stamp either way: a touch-only change (identical bytes) must not be re-checked every iteration.
    stamps.set(rel, { mtimeMs: stat.mtimeMs, size: stat.size, hash });
    if (hash !== stamp.hash) out.push({ path: rel, kind: "changed" });
  }
  return out;
}

/** The conversation message a batch of stale reads becomes, or null. */
export function staleReadsMessage(stale) {
  const list = Array.isArray(stale) ? stale.filter((s) => s?.path) : [];
  if (list.length === 0) return null;
  const changed = list.filter((s) => s.kind === "changed").map((s) => s.path);
  const deleted = list.filter((s) => s.kind === "deleted").map((s) => s.path);
  const parts = [];
  if (changed.length > 0) {
    parts.push(
      `CHANGED ON DISK since you read ${changed.length === 1 ? "it" : "them"}: ${changed.map((p) => `\`${p}\``).join(", ")}`
    );
  }
  if (deleted.length > 0) {
    parts.push(`DELETED since you read ${deleted.length === 1 ? "it" : "them"}: ${deleted.map((p) => `\`${p}\``).join(", ")}`);
  }
  return {
    role: "user",
    content:
      `FILE STATE CHANGED — ${parts.join("; ")}. Something outside this run wrote ${changed.length + deleted.length === 1 ? "it" : "them"} ` +
      "(the operator, another job, or a formatter your own gate command ran). The copy in your context is STALE: " +
      "re-read before you edit, quote or describe any of these, and re-check any conclusion you drew from the old " +
      "content. An edit anchored to the old text will not match."
  };
}
