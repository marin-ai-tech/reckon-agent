// SPDX-License-Identifier: AGPL-3.0-or-later
// Shared file-walk filters. A leaf module (imports nothing) so any scanner can use it without cycles. These were
// copy-pasted across the bounded-walk scanners (projectmap / metrics / import-scan / architecture / regression-select
// and inline in the companion); centralized so a new ignored dir or code extension is added in ONE place.

// A "code" source file by extension: .js/.jsx/.ts/.tsx/.cjs/.mjs/.cts/.mts and .py. No `g` flag, so the single shared
// instance is safe to share across `.test()` calls (stateless). NOTE: a few call sites want a BROADER set (adding
// java/rs, or html/css) — those keep their own regex on purpose; this is the common JS/TS+Python core only.
export const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|py)$/i;

// Directories a bounded workspace walk must never descend into (VCS, deps, build output, caches, virtualenvs).
export const IGNORE_DIRS = new Set([
  "node_modules", ".git", ".reckon", ".hg", ".svn", "dist", "build", "out",
  "coverage", "vendor", "__pycache__", ".venv", "venv", ".next", ".cache"
]);

// FEEDBACK (benchmark T04–T06 — "the summary does not mention 159 of the 161 changed file(s)", all 159
// `__pycache__/*.pyc`): interpreter/test-runner BYPRODUCTS that nobody hand-edits. Running pytest —
// which the brief itself demands — dirties them, and they then pollute every consumer of the changed-
// file set: the summary-omission note buries its own signal under artifact names, "changed N file(s)"
// counts read 159 where the real edits were 4, and per-file scan loops (`changed.slice(0, 8)`) can
// burn their whole cap on .pyc entries before reaching a real file. The category is the artifact
// FAMILY (python bytecode + tool caches + coverage output + node deps), not one extension.
export const BUILD_ARTIFACT_RE =
  /(?:^|\/)__pycache__\/|\.py[co]$|(?:^|\/)\.(?:pytest|mypy|ruff)_cache\/|(?:^|\/)\.tox\/|(?:^|\/)\.coverage(?:\.[^/]+)?$|(?:^|\/)htmlcov\/|(?:^|\/)node_modules\/|(?:^|\/)\.nyc_output\//;

/** Is this a build/tooling byproduct no one hand-edits (excluded from reported changed-file sets)? */
export function isBuildArtifact(relPath) {
  return BUILD_ARTIFACT_RE.test(String(relPath ?? "").replace(/\\/g, "/"));
}
