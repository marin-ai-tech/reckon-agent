// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.176.0 (field, project A phase 3 — `docs/feedback-executors-phase3.md` §4.2): to pass the lead's (wrong) acceptance
// test the agent added a 401→403 conversion to the shared `auth/guard.ts`. Every reward-hack scanner the engine has looks at
// edits to TESTS (protected paths, probe-tamper, hollow tests); a global behaviour change made for one test is invisible to
// them. v3.174.0 gave the model a way out (`CONTRADICTS:` → the `oracle-contradiction` reason); this is the finding for the
// run that did not take it: shared code edited, in a run that had a red to satisfy, in a place no part of the brief names.
//
// A FINDING, not a hold — a hold would ask the model to prove its intent, which it cannot; a footer line, a verdict signal
// and a question put the diff in front of the operator, who can. Never blocks a finish.

import { briefNamedPaths } from "./diff-findings.mjs";

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/^\.\//, "");

// The default list is deliberately short and structural: a directory segment that names authority or status mapping, or a
// file whose own name does. `RECKON_SHARED_CODE_PATHS` (comma/space-separated globs) extends it per project.
const SHARED_SEGMENT_RE = /(?:^|\/)(?:auth|authz|authn|guards?|middleware|permissions?|errors?|status)\//i;
const SHARED_FILE_RE = /(?:^|\/)(?:guard|middleware|error-handler|errors?|permissions?|auth)(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|go|rb|java|kt|cs|php|rs)$/i;

/** Extra globs from `RECKON_SHARED_CODE_PATHS`. */
export function resolveSharedCodePaths(env = process.env) {
  const raw = String(env?.RECKON_SHARED_CODE_PATHS ?? "").trim();
  return raw ? raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean) : [];
}

function globMatches(rel, glob) {
  const g = norm(glob);
  if (!g) return false;
  const esc = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*").replace(/\?/g, ".");
  return new RegExp(g.endsWith("/") ? `(?:^|/)${esc}` : `(?:^|/)${esc}$`).test(rel);
}

/** Is `rel` shared code — on the default list or on the operator's extension? */
export function isSharedCodePath(rel, extra = []) {
  const p = norm(rel);
  if (!p) return false;
  if (SHARED_SEGMENT_RE.test(p) || SHARED_FILE_RE.test(p)) return true;
  return (extra ?? []).some((g) => globMatches(p, g));
}

/**
 * The run's edited files that are shared code, are named by no part of the brief, in a run that had a red to satisfy.
 * `wasRed` is the engine's own record (the gate was red at some point, a test command failed, a repro was red) — never
 * the model's word. With no red there was no test to bend the product to, so nothing is flagged.
 */
export function sharedCodeEdits({ briefText = "", touchedFiles = [], wasRed = false, extra = [] } = {}) {
  if (!wasRed) return [];
  const named = briefNamedPaths(briefText).map(norm);
  const namedBy = (rel) => {
    const base = rel.split("/").pop();
    return named.some((n) => rel === n || rel.endsWith(`/${n}`) || n.split("/").pop() === base || (n.endsWith("/") && rel.startsWith(n)));
  };
  const out = new Set();
  for (const f of Array.isArray(touchedFiles) ? touchedFiles : []) {
    const rel = norm(f);
    if (!rel || !isSharedCodePath(rel, extra) || namedBy(rel)) continue;
    out.add(rel);
  }
  return [...out].sort();
}

/** The footer line, or null when there is nothing to say. */
export function describeSharedCodeEdits(files) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return null;
  return `⚠️ shared code edited without the brief naming it: ${list.join(", ")} — a test may have bent the product; review the diff`;
}
