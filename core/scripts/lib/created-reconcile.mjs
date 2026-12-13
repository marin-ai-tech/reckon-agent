// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (benchmark sweep 3.75.0, T02): `strength 0/1` — the pipeline mutation went uncaught, and the
// self-wired hold never fired, while the companion's post-run audit found the very test at fault:
// `server/crew-distress.test.mjs constructs CrewMember, Damage directly and never goes through tickStation`.
//
// The same shape as v3.55.0 and v3.64.0, on a third input. Established before the fix, not assumed:
//
//   * the audit FIRES on the run's real tree when given the full sets (reproduced against the temp workspace);
//   * the final segment created nothing and did not exhaust its budget (19 of 30 iterations);
//   * `ctx.createdFiles` is written in exactly ONE place — `executeWriteFile`;
//   * the run made ONE `write_file` call and produced TWO new test files.
//
// So at least one file that came into existence during the run was invisible to the agent's own accounting.
// The companion sees it because it asks GIT what changed on disk; the agent only knew what it wrote through one
// tool. A file created by `run_command` — a shell redirect, a generator, a scaffold — never existed as far as
// every finish-time check was concerned.
//
// WHY THIS IS A SEPARATE SET AND NOT A WIDER `ctx.createdFiles`, for the same reason as v3.64.0: scratch
// cleanup ITERATES `ctx.createdFiles` and DELETES what it finds. Reconciling from disk into that set would hand
// the cleanup a list of files the run did not author through a tool — including anything a build step dropped —
// and it would delete them. The reconciled view is therefore read-only and used only by the checks that ask
// "what new files does this run have to answer for".
import { spawnSync } from "node:child_process";
import path from "node:path";
import { mayDiscoverGit } from "./git.mjs";

/**
 * New (untracked, not ignored) files under the workspace, from git's own view. Returns [] on any failure —
 * a repo-less workspace, no git binary, a timeout — because this is an ADDITIONAL input to a check, and a
 * check that cannot see more than before must behave exactly as before.
 */
export function gitUntrackedFiles(workspaceRoot, { run = spawnSync, maxFiles = 400 } = {}) {
  if (!workspaceRoot) return [];
  if (run === spawnSync && !mayDiscoverGit(workspaceRoot)) return [];
  let result;
  try {
    // `--others --exclude-standard` is precisely "new and not ignored": it excludes tracked files and anything
    // .gitignore covers, so node_modules and build output do not enter.
    result = run("git", ["ls-files", "--others", "--exclude-standard"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024
    });
  } catch {
    return [];
  }
  if (!result || result.status !== 0 || typeof result.stdout !== "string") return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter(isCandidateSource)
    .slice(0, maxFiles);
}

// Measured, not assumed: run against the sweep's own T02 workspace, an unfiltered reconciliation returned the
// file we were looking for AND 160+ `.pyc` files, because that substrate ships no `.gitignore` for
// `__pycache__`. `--exclude-standard` can only exclude what a project bothered to ignore.
//
// That is not a cosmetic problem. This set feeds the oracle-protection predicate ("did THIS run author that
// test?") and the broad-regression change list, so flooding it with build output would weaken a guard while
// appearing to strengthen an audit. The question being asked is "what SOURCE or TEST files did this run bring
// into existence", so that is what the filter admits.
const ARTIFACT_DIR_RE = /(?:^|\/)(?:__pycache__|node_modules|\.pytest_cache|\.mypy_cache|\.ruff_cache|dist|build|out|coverage|\.venv|venv|target|\.tox|\.next|\.cache|\.reckon)(?:\/|$)/i;
const SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|cs|php|scala|ex|exs|c|h|cc|cpp|hpp|sh|sql|md|json|ya?ml|toml)$/i;

export function isCandidateSource(relPath) {
  const p = String(relPath ?? "").replace(/\\/g, "/");
  if (!p || ARTIFACT_DIR_RE.test(p)) return false;
  return SOURCE_EXT_RE.test(p);
}

/**
 * What the RUN created, as far as anyone can tell: the files the agent wrote through a tool, plus the files
 * that exist on disk now and are new to git. Order-stable, de-duplicated, workspace-relative with forward
 * slashes so it matches what the tool-recorded paths look like.
 *
 * `authored` is passed in rather than read from ctx so this stays a pure function — the caller decides whether
 * that means this segment's set or the whole chain's.
 */
export function reconcileCreatedFiles(workspaceRoot, authored = [], { untracked = null, run = spawnSync } = {}) {
  const norm = (p) => String(p).replace(/\\/g, "/").replace(/^\.\//, "");
  const out = [];
  const seen = new Set();
  for (const f of authored ?? []) {
    const n = norm(f);
    if (n && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  const fromDisk = untracked ?? gitUntrackedFiles(workspaceRoot, { run });
  for (const f of fromDisk) {
    const n = norm(f);
    // A path that escapes the workspace is not this run's creation to answer for.
    if (!n || seen.has(n) || n.startsWith("..") || path.isAbsolute(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/** What reconciliation ADDED — the files the agent's own accounting never knew about. For the report. */
export function reconciledOnly(workspaceRoot, authored = [], opts = {}) {
  const norm = (p) => String(p).replace(/\\/g, "/").replace(/^\.\//, "");
  const known = new Set((authored ?? []).map(norm));
  return reconcileCreatedFiles(workspaceRoot, authored, opts).filter((f) => !known.has(f));
}
