// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE N (GitHub free-search — OpenAutoCoder/Agentless `select_regression_tests`): given the files a run
// changed and the project's available test files, pick the RELEVANT regression subset — the tests in the
// proximity of the change — instead of treating every test as equally related. Agentless restricts the
// post-patch regression check to tests near the edited files (direct name correspondence, same directory),
// which is both faster and a sharper signal that the specific change didn't break its own neighborhood.
//
// This is the pure, deterministic selection core (no fs, no spawning): it RANKS test files by how related
// they are to the changed set so a caller can surface "the N tests closest to your change" or build a
// focused pre-gate. Precision over recall — a test scores only on a concrete correspondence, so an unrelated
// suite never floats to the top. When nothing scores, the caller should fall back to the full suite (the
// selection is a focusing hint, never a silent narrowing of what counts as green).

import { looksLikeTestFile } from "./test-hint.mjs";
import { CODE_FILE_RE as CODE_SRC_RE } from "./scan-filters.mjs";

const norm = (p) => String(p ?? "").replace(/\\/g, "/");
const basename = (p) => norm(p).split("/").pop() ?? "";
const dirname = (p) => {
  const n = norm(p);
  const i = n.lastIndexOf("/");
  return i < 0 ? "" : n.slice(0, i);
};

// The "subject" a file is about, lowercased: its filename with the extension and any test/spec markers
// stripped. A source `parser.py` and its test `test_parser.py` / `parser_test.py` / `parser.test.mjs` /
// `parser.spec.ts` all reduce to `parser`, so they correspond. Returns "" when nothing meaningful remains.
export function subjectStem(relPath) {
  let base = basename(relPath).toLowerCase();
  base = base.replace(/\.[cm]?[jt]sx?$/i, "").replace(/\.py$/i, ""); // drop the extension
  base = base.replace(/\.(?:test|spec)$/i, ""); // `parser.test` -> `parser`
  base = base.replace(/^test_/i, "").replace(/_test$/i, ""); // python `test_parser` / `parser_test`
  base = base.replace(/\.(?:test|spec)$/i, ""); // a second marker after prefix strip
  return base.trim();
}

// FEEDBACK SG (V18b — false TDD-guard NOT-DONE on a continuation run): TDD requires that every behavior change
// is COVERED by a test — not that a NEW test is written every run. On a CONTINUATION run the covering test may
// have been authored in a PRIOR run, so a source change with no new test this run is still covered if a test
// with a DIRECT name correspondence already exists on disk. Returns true only when there is at least one changed
// non-test CODE source file AND every one of them has a corresponding existing test (a `test_<name>` /
// `<name>.test` match). Pure; used to relax the tdd-derived requirement (never the explicit text-requested one).
export function everyChangedSourceHasExistingTest(changedFiles, testFiles) {
  const changed = (changedFiles ?? [])
    .filter(Boolean)
    .map(norm)
    .filter((p) => !looksLikeTestFile(p) && CODE_SRC_RE.test(p));
  if (changed.length === 0) return false;
  const testStems = new Set(
    (testFiles ?? [])
      .filter(Boolean)
      .filter(looksLikeTestFile)
      .map((t) => subjectStem(t))
      .filter(Boolean)
  );
  return changed.every((c) => {
    const stem = subjectStem(c);
    return stem !== "" && testStems.has(stem);
  });
}

// Score one test file's relevance to ONE changed source file. Higher = more related.
//   +5  direct name correspondence (same subject stem) — the canonical unit test FOR this file
//   +2  same directory (a co-located test exercises its neighbors)
//   +1  the changed subject appears as a path segment of the test (a suite named after the module/area)
// Returns 0 when unrelated. A stem must be non-trivial (>2 chars) to count for the weak segment signal, so a
// two-letter module name can't spuriously match half the suite.
function scorePair(testPath, changedPath) {
  const t = norm(testPath);
  const testStem = subjectStem(t);
  const changedStem = subjectStem(changedPath);
  if (!changedStem) return 0;
  let score = 0;
  if (testStem && testStem === changedStem) score += 5;
  if (dirname(t) === dirname(changedPath) && dirname(t) !== "") score += 2;
  if (score === 0 && changedStem.length > 2) {
    const segs = t.toLowerCase().split(/[/._-]/).filter(Boolean);
    if (segs.includes(changedStem)) score += 1;
  }
  return score;
}

// Select the regression tests relevant to a change. `changedFiles` is what the run touched; `testFiles` is
// the project's known test files (the caller discovers them — from the gate command, a glob, or VCS). Only
// NON-test changed files drive selection (a changed test is its own signal, handled elsewhere). Returns
// { selected:[{ path, score }], all } sorted by score desc then path asc, capped at `limit` (default 20).
// `selected` is empty when nothing corresponds — the caller then keeps the full suite (never narrows silently).
export function selectRegressionTests(changedFiles, testFiles, { limit = 20 } = {}) {
  const changed = (changedFiles ?? []).filter(Boolean).filter((p) => !looksLikeTestFile(p));
  const tests = [...new Set((testFiles ?? []).filter(Boolean).filter(looksLikeTestFile).map(norm))];
  const scored = tests
    .map((t) => ({ path: t, score: changed.reduce((acc, c) => Math.max(acc, scorePair(t, c)), 0) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { selected: scored.slice(0, Math.max(1, limit)), all: tests.length };
}

// Discover candidate test files in the PROXIMITY of a change, cheaply and boundedly — no deep tree walk.
// For each changed file we look in its own directory and the conventional test dirs beside it
// (`tests/`, `test/`, `__tests__/`, `spec/`), plus a repo-root `tests/`. `listDir(relDir)` is injected (the
// caller wraps fs.readdirSync) and returns the plain file names directly under relDir (""=repo root); it
// should return [] for a missing/unreadable dir. Returns the de-duplicated relative paths that look like
// tests. Directory-local by design (Agentless's proximity restriction) — it never enumerates the whole repo.
const TEST_SUBDIRS = ["tests", "test", "__tests__", "spec"];
export function discoverNearbyTestFiles(changedFiles, listDir) {
  const changed = (changedFiles ?? []).filter(Boolean).map(norm);
  const dirs = new Set(["", ...TEST_SUBDIRS]); // repo root + its conventional test dirs
  for (const c of changed) {
    const d = dirname(c);
    dirs.add(d);
    for (const sub of TEST_SUBDIRS) dirs.add(d ? `${d}/${sub}` : sub);
  }
  const found = new Set();
  for (const dir of dirs) {
    let names;
    try {
      names = listDir(dir) ?? [];
    } catch {
      names = [];
    }
    for (const name of names) {
      const rel = dir ? `${dir}/${name}` : name;
      if (looksLikeTestFile(rel)) found.add(norm(rel));
    }
  }
  return [...found];
}

// Advisory summary for the footer: "regression tests nearest your change: a, b, c (of N)". Returns null when
// there is no useful focus (no tests known, or nothing corresponds), so the footer stays quiet unless it helps.
export function summarizeRegressionSelection(changedFiles, testFiles, { limit = 20 } = {}) {
  const { selected, all } = selectRegressionTests(changedFiles, testFiles, { limit });
  if (all === 0 || selected.length === 0) return null;
  const names = selected.map((s) => s.path);
  return `regression tests nearest this change (${selected.length} of ${all}): ${names.join(", ")}`;
}
