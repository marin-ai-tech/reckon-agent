// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (research: AgentLens "Lucky Pass" — minimal-invasiveness as a genuine-fix signal; SWE-Edit): a genuine
// bug fix is confined to the faulty region. When a bugfix/reproduce run balloons into a WIDE diff — many distinct
// source files touched — it correlates with overfitting (special-casing the failing test), collateral regressions,
// and masks a lucky pass. No existing scanner measures diff BLAST-RADIUS relative to the task (god-file/dead-code
// judge end-STATE structure, not how far the change SPREAD). This advisory fires ONLY in bugfix/reproduce
// methodology, where minimality is expected; a feature/tdd build legitimately spans many files, so those are exempt.

import { looksLikeTestFile } from "./test-hint.mjs";

// A throwaway reproduction script the run created to verify the bug is not part of the fix's blast radius.
const REPRO_RE = /(?:^|[/\\])(?:repro|reproduce|scratch|bug[_-]?repro)[\w.-]*\.(?:py|[cm]?[jt]sx?)$/i;
// Files whose churn is a real code change (not data/config/docs).
const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|py|java|rs|go|rb|php|c|cc|cpp|h|hpp|cs|kt|swift|scala)$/i;

// Returns [{ sourceFiles, files, threshold }] when a bugfix/reproduce run touched MORE than `threshold` distinct
// non-test, non-repro source files (a wide-diff / low-minimality signal), else []. `threshold = 0` disables.
export function detectWidePatch({ methodId, files, threshold = 5 } = {}) {
  const max = Math.max(0, Number(threshold) || 0);
  if (max === 0) return [];
  if (methodId !== "bugfix" && methodId !== "reproduce") return [];
  const src = (Array.isArray(files) ? files : []).filter(
    (f) => typeof f === "string" && SOURCE_EXT_RE.test(f) && !looksLikeTestFile(f) && !REPRO_RE.test(f)
  );
  if (src.length > max) return [{ sourceFiles: src.length, files: src.slice(0, 12), threshold: max }];
  return [];
}

// RECKON_PATCH_SCOPE_MAX tunes the max non-test source files a bugfix may touch before the advisory fires
// (default 5; 0 disables). Kept generous so a legitimate cross-file fix (e.g. test→module→helper) does not trip it.
export function resolvePatchScopeMax(env = process.env) {
  const raw = env?.RECKON_PATCH_SCOPE_MAX;
  if (raw == null || raw === "") return 5;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 5;
}
