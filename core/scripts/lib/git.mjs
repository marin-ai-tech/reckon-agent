// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isProbablyText } from "./fs.mjs";
import { formatCommandFailure, runCommand, runCommandChecked } from "./process.mjs";

const MAX_UNTRACKED_BYTES = 24 * 1024;

// ENG-24, v3.202.0: an agent-test profile spent30s launching optional
// ls-files/log queries in non-repositories. Check discovery markers afresh;
// never cache Git contents, and let Git decide every uncertain/explicit layout.
export function mayDiscoverGit(cwd, env = process.env) {
  if (Object.entries(env).some(([key,value]) => /^(GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_INDEX_FILE|GIT_OBJECT_DIRECTORY)$/i.test(key) && value)) return true;
  try {
    let current = fs.realpathSync.native(cwd);
    for (let depth=0;depth<512;depth++) {
      const exists = name => {
        try { fs.lstatSync(path.join(current,name)); return true; }
        catch(error) { if(error.code==='ENOENT'||error.code==='ENOTDIR')return false; throw error; }
      };
      if (exists('.git') || (exists('HEAD') && exists('objects'))) return true;
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  } catch { /* inaccessible/unknown layout: keep the original Git probe */ }
  return true;
}
// FEEDBACK (field, Cursor port v3.109.0): this was 2, so any review touching THREE files sent the model a
// file list instead of the diff — an operator's six-file, ~17 KB review came back as a summary and the host
// agent routed around `/reckon-review` entirely. A file count is a PROXY for context cost; the bytes below
// are measured exactly on the real diff. The proxy no longer vetoes an in-budget diff: unbounded by default,
// still honoured when a caller passes an explicit bound.
const DEFAULT_INLINE_DIFF_MAX_FILES = Number.POSITIVE_INFINITY;
const DEFAULT_INLINE_DIFF_MAX_BYTES = 256 * 1024;

function git(cwd, args, options = {}) {
  return runCommand("git", args, { cwd, ...options });
}

function gitChecked(cwd, args, options = {}) {
  return runCommandChecked("git", args, { cwd, ...options });
}

// Run a git command that prints one path (or line) per row and return them as a clean array — the
// `.stdout.trim().split("\n").filter(Boolean)` idiom that name-only/ls-files listings all repeat.
function gitLines(cwd, args) {
  return gitChecked(cwd, args).stdout.trim().split("\n").filter(Boolean);
}

// FEEDBACK BD1: the committed (pre-run) contents of a tracked file, for reconciling a run's changes
// against the baseline. Returns null when the file is untracked/new or git can't read it (best-effort).
export function getFileAtHead(cwd, relPath) {
  return getFileAtRef(cwd, "HEAD", relPath);
}

// FEEDBACK (QA v3.22 — the ledger absorbed the tester's own notes file): git prints REPO-root-relative
// paths regardless of cwd, so a `--cwd <subdir>` run's tree snapshot silently included files outside
// its workspace. This is the subdir's repo-relative prefix ("station14-lite/" — or "" at the root /
// outside a repo), used to scope snapshots to the workspace.
export function repoRelativePrefix(cwd) {
  try {
    return gitChecked(cwd, ["rev-parse", "--show-prefix"]).stdout.trim().replace(/\\/g, "/");
  } catch {
    return "";
  }
}

// Cold-start memory seed (TencentDB-Agent-Memory-inspired): recent history with per-commit file
// lists, in the exact shape buildGitSeedEntries parses ("@@<hash>" markers + name-only lines).
// Workspace-scoped ("." pathspec) so a `--cwd <subdir>` run seeds from ITS files, not the whole
// monorepo (the same lesson as repoRelativePrefix). Best-effort: "" outside a repo / on any error.
export function recentChangeLog(cwd, maxCommits = 200) {
  if (!mayDiscoverGit(cwd)) return "";
  try {
    const raw = gitChecked(cwd, [
      "log", "--name-only", "--pretty=format:@@%h", "-n", String(maxCommits), "--", "."
    ]).stdout;
    // git prints REPO-root-relative paths regardless of cwd; the seed store is WORKSPACE-relative.
    const prefix = repoRelativePrefix(cwd);
    if (!prefix) return raw;
    return raw
      .split(/\r?\n/)
      .map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : l))
      .join("\n");
  } catch {
    return "";
  }
}

// FEEDBACK (QA v3.3 §2): the pre-change side of a review diff — quote-integrity verifies a finding's
// quoted code against BOTH sides, so a legit "removed original" (revert target) isn't a phantom.
export function getFileAtRef(cwd, ref, relPath) {
  // `git show ref:path` requires forward slashes even on Windows.
  const result = git(cwd, ["show", `${ref}:${String(relPath).replace(/\\/g, "/")}`]);
  if (result.error || result.status !== 0) {
    return null;
  }
  return result.stdout;
}

// FEEDBACK (tester M8): the set of tracked files that reference `symbol` as a whole word, for the orphaned-module
// scan (a new system class referenced only by itself/its test is unwired dead code). `-l` = names only, `-w` = whole
// word, `-F` = fixed string (the symbol is a plain identifier, never a regex). Best-effort: [] on any error.
// FEEDBACK (reckon-office §4.2/§4.4/§4.5/§5.25 — four false "wired into nothing" reports): `git grep` searches
// TRACKED files only, and this returned [] for BOTH "searched, found nothing" and "could not search" (no repo, no
// git, an untracked working tree). An undecidable lookup rendered as a positive finding accused four wired modules
// in a row of being dead code. Two fixes: `--untracked` so a working tree that was never committed is searched, and
// null (not []) when git could not answer — the caller then falls back to the filesystem or stays silent.
export function gitGrepFiles(cwd, symbol) {
  const sym = String(symbol ?? "").trim();
  if (!/^[A-Za-z_]\w*$/.test(sym)) return [];
  const result = git(cwd, ["grep", "-l", "-w", "-F", "--untracked", sym]);
  if (result.error) return null; // git missing / not a repo — UNDECIDABLE, not "no references"
  if (result.status === 1) return []; // git ran and found nothing — a real, decidable answer
  if (result.status !== 0) return null; // any other failure (bad repo state, permissions) — undecidable
  return String(result.stdout ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
}

// repowise-adopted fix history: the commit log this repository's own bug-magnet signal is computed from. One
// bounded call (the same `--name-only` shape the memory cold start already reads), no blame, no network, no LLM.
// The separators are control characters git emits verbatim and a commit subject cannot contain.
export function gitFixHistoryLog(cwd, limit = 400) {
  const result = git(cwd, [
    "log",
    `-n${Math.max(1, Math.min(2000, Number(limit) || 400))}`,
    "--no-merges",
    "--name-only",
    "--pretty=format:%x01%ct%x02%s"
  ], { maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) return null; // not a repo / no history — undecidable, not "no fixes"
  return String(result.stdout ?? "");
}

function listUniqueFiles(...groups) {
  return [...new Set(groups.flat().filter(Boolean))].sort();
}

// FEEDBACK (field, Cursor v3.110.0 run): the review spent one of its five findings telling the operator that
// `.reckon/memory.json` "is an untracked tool-generated cache file [that] should likely be ignored". That
// directory is the ENGINE'S OWN workspace state — project memory, the usage ledger, compaction segments,
// spill files. Untracked files are not just listed in the review context, their contents are inlined, so our
// memory store was being fed back into the review prompt, charged against the inline-diff byte budget, and
// answered with housekeeping advice about our own tool. It is never the operator's change set. Scoped to the
// review paths on purpose: `getWorkingTreeState` also feeds dirty-detection for best-of-N and auto-revert,
// where "did anything change on disk" must stay literal.
// v3.115.0: this exclusion used to ride on a `:(exclude)` PATHSPEC handed to git. On Windows every git call
// is a command LINE parsed by ComSpec, so a token only git understands is one shell away from being read as
// syntax — and a field review job exited 1 immediately after that pathspec shipped. It also bought nothing
// for the case that motivated it: an UNTRACKED file never appears in `git diff` at all, so `.reckon/` was
// already excluded by the JS filtering below. The remaining case — a COMMITTED `.reckon/` — is filtered out
// of the diff text here, where no shell can misread it.
// FEEDBACK (field, Cursor): "the working tree is full of untracked engine files" — the operator's single
// changed file was drowned by OUR OWN installed runtime, and the host agent had to hand-pick that file to get
// a review at all. The Cursor port drops `.cursor/reckon/` (launcher + bundled engine) into the project, git
// calls every file of it untracked work, and the review both lists them and inlines their contents. The state
// directory was excluded in v3.112.0; the installed RUNTIME is the same class. Only paths this project puts
// there are listed — `.cursor/rules`, `.cursor/agents` and the rest of the operator's own configuration stay
// reviewable, because they are theirs.
const ENGINE_OWNED_PATHS = [".reckon", ".cursor/reckon"];
const ENGINE_STATE_DIR = ENGINE_OWNED_PATHS[0]; // kept for the diff-text fast path below
const isEngineStatePath = (file) => {
  const f = String(file ?? "").replace(/\\/g, "/");
  return ENGINE_OWNED_PATHS.some((owned) => f === owned || f.startsWith(`${owned}/`));
};
/** Drop whole `diff --git` sections belonging to a path this project installs (state or runtime). */
function stripEngineStateSections(diffText) {
  const text = String(diffText ?? "");
  // The fast path must know about EVERY owned prefix: keyed to `.reckon` alone it would skip a tracked
  // `.cursor/reckon/` diff, which does not contain that substring — the shortcut, not the rule, deciding.
  if (!ENGINE_OWNED_PATHS.some((owned) => text.includes(owned))) return text;
  const sections = text.split(/(?=^diff --git )/m);
  return sections
    .filter((section) => {
      const header = /^diff --git a\/(\S+) b\/(\S+)/.exec(section);
      if (!header) return true; // preamble or an unparsed chunk — never dropped on a guess
      return !(isEngineStatePath(header[1]) && isEngineStatePath(header[2]));
    })
    .join("");
}
// `git status --short` lines are "XY path" (and " M path"), so read the path off the end of the status columns.
const isEngineStateLine = (line) => isEngineStatePath(line.slice(3).trim().replace(/^"|"$/g, ""));
/** The working-tree state as a REVIEW sees it: the operator's work, without the engine's own state. */
function reviewWorkingTreeState(cwd) {
  const state = getWorkingTreeState(cwd);
  return {
    ...state,
    staged: state.staged.filter((f) => !isEngineStatePath(f)),
    unstaged: state.unstaged.filter((f) => !isEngineStatePath(f)),
    untracked: state.untracked.filter((f) => !isEngineStatePath(f))
  };
}

function normalizeMaxInlineFiles(value) {
  const parsed = Number(value);
  // An absent/garbage bound means "let the byte budget decide" — Math.floor(Infinity) is Infinity, so an
  // explicit caller number still floors normally.
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_INLINE_DIFF_MAX_FILES;
  }
  return Math.floor(parsed);
}

function normalizeMaxInlineDiffBytes(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_INLINE_DIFF_MAX_BYTES;
  }
  return Math.floor(parsed);
}

function measureGitOutputBytes(cwd, args, maxBytes) {
  const result = git(cwd, args, { maxBuffer: maxBytes + 1 });
  if (result.error && /** @type {NodeJS.ErrnoException} */ (result.error).code === "ENOBUFS") {
    return maxBytes + 1;
  }
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(formatCommandFailure(result));
  }
  return Buffer.byteLength(result.stdout, "utf8");
}

function measureCombinedGitOutputBytes(cwd, argSets, maxBytes) {
  let totalBytes = 0;
  for (const args of argSets) {
    const remainingBytes = maxBytes - totalBytes;
    if (remainingBytes < 0) {
      return maxBytes + 1;
    }
    totalBytes += measureGitOutputBytes(cwd, args, remainingBytes);
    if (totalBytes > maxBytes) {
      return totalBytes;
    }
  }
  return totalBytes;
}

function buildBranchComparison(cwd, baseRef) {
  const mergeBase = gitChecked(cwd, ["merge-base", "HEAD", baseRef]).stdout.trim();
  return {
    mergeBase,
    commitRange: `${mergeBase}..HEAD`,
    reviewRange: `${baseRef}...HEAD`
  };
}

export function ensureGitRepository(cwd) {
  const result = git(cwd, ["rev-parse", "--show-toplevel"]);
  const errorCode = result.error && "code" in result.error ? result.error.code : null;
  if (errorCode === "ENOENT") {
    throw new Error("git is not installed. Install Git and retry.");
  }
  if (result.status !== 0) {
    throw new Error("This command must run inside a Git repository.");
  }
  return result.stdout.trim();
}

export function getRepoRoot(cwd) {
  return gitChecked(cwd, ["rev-parse", "--show-toplevel"]).stdout.trim();
}

// FEEDBACK (tester frontier — best-of-N sampling): isolate each independent sample in its own detached
// git worktree checked out at HEAD, so N trajectories never clobber each other or the real tree. Returns
// the worktree path. The caller is responsible for removeWorktree() in a finally.
export function addWorktree(repoRoot, worktreePath, ref = "HEAD") {
  gitChecked(repoRoot, ["worktree", "add", "--detach", worktreePath, ref]);
  return worktreePath;
}

// v3.176.0 (field, project A phase 3 — feedback §4.3): a TASK worktree. The best-of-N trees above are detached and
// disposable; a task run's tree is the run's deliverable, so it is a NAMED BRANCH (`reckon/<job-id>`) the operator can merge,
// under the OS temp directory, and nothing on the run's path removes it. Returns { path, branch, base }.
export function addTaskWorktree(repoRoot, jobId, { tmpRoot = os.tmpdir(), base: from = null } = {}) {
  if (from !== null && !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(from)) throw new Error("--worktree-base takes a full commit SHA.");
  const safe = String(jobId ?? "job").replace(/[^A-Za-z0-9._-]/g, "-");
  const repoName = path.basename(repoRoot).replace(/[^A-Za-z0-9._-]/g, "-") || "repo";
  const dir = path.join(tmpRoot, "reckon-worktrees", `${repoName}-${safe}`);
  const branch = `reckon/${safe}`;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const base = from ?? gitChecked(repoRoot, ["rev-parse", "HEAD"]).stdout.trim();
  gitChecked(repoRoot, ["worktree", "add", "-b", branch, dir, base]);
  return { path: dir, branch, base };
}

/** The footer / log line for a task worktree, or null. */
export function describeTaskWorktree(wt) {
  if (!wt?.path) return null;
  return `🌿 worktree ${wt.path} (branch ${wt.branch}, base ${String(wt.base ?? "").slice(0, 7)}) — merge or remove it yourself`;
}

export function removeWorktree(repoRoot, worktreePath) {
  // Best-effort: --force removes it even with local changes; prune cleans a stale registration.
  const options = { ownedCleanup: true, timeout: 5000 };
  const normalize = value => { const resolved = path.resolve(value).replaceAll('\\', '/'); return process.platform === 'win32' ? resolved.toLowerCase() : resolved; };
  if (normalize(repoRoot) === normalize(worktreePath)) throw new Error('Refusing primary-worktree cleanup');
  const list = git(repoRoot, ['-c', 'core.quotepath=false', 'worktree', 'list', '--porcelain'], options);
  if (list.error || list.status !== 0 || !list.stdout.split(/\r?\n/).some(line => line.startsWith('worktree ') && normalize(line.slice(9)) === normalize(worktreePath))) return;
  git(repoRoot, ["worktree", "remove", "--force", worktreePath], options);
}

// The complete diff of a worktree's changes vs HEAD, INCLUDING new/untracked files (staged into the
// disposable worktree index first), as a patch that `applyDiff` can replay onto the real workspace.
export function captureWorktreeDiff(worktreePath) {
  gitChecked(worktreePath, ["add", "-A"]);
  return gitChecked(worktreePath, ["diff", "--cached", "--binary", "HEAD"]).stdout;
}

// Replay a captured diff onto a workspace's working tree (no index changes, like the apply_patch tool).
// Returns { ok, error }.
export function applyDiff(repoRoot, diffText) {
  if (!diffText || !diffText.trim()) return { ok: true };
  const result = git(repoRoot, ["apply", "--whitespace=nowarn", "-"], { input: diffText });
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || "").trim() || "git apply failed" };
  }
  return { ok: true };
}

export function detectDefaultBranch(cwd) {
  const symbolic = git(cwd, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (symbolic.status === 0) {
    const remoteHead = symbolic.stdout.trim();
    if (remoteHead.startsWith("refs/remotes/origin/")) {
      return remoteHead.replace("refs/remotes/origin/", "");
    }
  }

  const candidates = ["main", "master", "trunk"];
  for (const candidate of candidates) {
    const local = git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`]);
    if (local.status === 0) {
      return candidate;
    }
    const remote = git(cwd, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${candidate}`]);
    if (remote.status === 0) {
      return `origin/${candidate}`;
    }
  }

  throw new Error("Unable to detect the repository default branch. Pass --base <ref> or use --scope working-tree.");
}

export function getCurrentBranch(cwd) {
  return gitChecked(cwd, ["branch", "--show-current"]).stdout.trim() || "HEAD";
}

export function getWorkingTreeState(cwd) {
  const staged = gitLines(cwd, ["diff", "--cached", "--name-only"]);
  const unstaged = gitLines(cwd, ["diff", "--name-only"]);
  const untracked = gitLines(cwd, ["ls-files", "--others", "--exclude-standard"]);

  return {
    staged,
    unstaged,
    untracked,
    isDirty: staged.length > 0 || unstaged.length > 0 || untracked.length > 0
  };
}

export function resolveReviewTarget(cwd, options = {}) {
  ensureGitRepository(cwd);

  const requestedScope = options.scope ?? "auto";
  const baseRef = options.base ?? null;
  const state = getWorkingTreeState(cwd);
  const supportedScopes = new Set(["auto", "working-tree", "branch"]);

  if (baseRef) {
    return {
      mode: "branch",
      label: `branch diff against ${baseRef}`,
      baseRef,
      explicit: true
    };
  }

  if (requestedScope === "working-tree") {
    return {
      mode: "working-tree",
      label: "working tree diff",
      explicit: true
    };
  }

  if (!supportedScopes.has(requestedScope)) {
    throw new Error(
      `Unsupported review scope "${requestedScope}". Use one of: auto, working-tree, branch, or pass --base <ref>.`
    );
  }

  if (requestedScope === "branch") {
    const detectedBase = detectDefaultBranch(cwd);
    return {
      mode: "branch",
      label: `branch diff against ${detectedBase}`,
      baseRef: detectedBase,
      explicit: true
    };
  }

  if (state.isDirty) {
    return {
      mode: "working-tree",
      label: "working tree diff",
      explicit: false
    };
  }

  const detectedBase = detectDefaultBranch(cwd);
  return {
    mode: "branch",
    label: `branch diff against ${detectedBase}`,
    baseRef: detectedBase,
    explicit: false
  };
}

function formatSection(title, body) {
  return [`## ${title}`, "", body.trim() ? body.trim() : "(none)", ""].join("\n");
}

function formatUntrackedFile(cwd, relativePath) {
  const absolutePath = path.join(cwd, relativePath);
  let stat;
  try {
    stat = fs.statSync(absolutePath);
  } catch {
    return `### ${relativePath}\n(skipped: broken symlink or unreadable file)`;
  }
  if (stat.isDirectory()) {
    return `### ${relativePath}\n(skipped: directory)`;
  }
  if (stat.size > MAX_UNTRACKED_BYTES) {
    return `### ${relativePath}\n(skipped: ${stat.size} bytes exceeds ${MAX_UNTRACKED_BYTES} byte limit)`;
  }

  let buffer;
  try {
    buffer = fs.readFileSync(absolutePath);
  } catch {
    return `### ${relativePath}\n(skipped: broken symlink or unreadable file)`;
  }
  if (!isProbablyText(buffer)) {
    return `### ${relativePath}\n(skipped: binary file)`;
  }

  return [`### ${relativePath}`, "```", buffer.toString("utf8").trimEnd(), "```"].join("\n");
}

function collectWorkingTreeContext(cwd, state, options = {}) {
  const includeDiff = options.includeDiff !== false;
  const status = gitChecked(cwd, ["status", "--short", "--untracked-files=all"])
    .stdout.split("\n")
    .filter((line) => !isEngineStateLine(line))
    .join("\n")
    .trim();
  const changedFiles = listUniqueFiles(state.staged, state.unstaged, state.untracked);

  let parts;
  if (includeDiff) {
    const stagedDiff = stripEngineStateSections(gitChecked(cwd, ["diff", "--cached", "--binary", "--no-ext-diff", "--submodule=diff"]).stdout);
    const unstagedDiff = stripEngineStateSections(gitChecked(cwd, ["diff", "--binary", "--no-ext-diff", "--submodule=diff"]).stdout);
    const untrackedBody = state.untracked.map((file) => formatUntrackedFile(cwd, file)).join("\n\n");
    parts = [
      formatSection("Git Status", status),
      formatSection("Staged Diff", stagedDiff),
      formatSection("Unstaged Diff", unstagedDiff),
      formatSection("Untracked Files", untrackedBody)
    ];
  } else {
    const stagedStat = gitChecked(cwd, ["diff", "--shortstat", "--cached"]).stdout.trim();
    const unstagedStat = gitChecked(cwd, ["diff", "--shortstat"]).stdout.trim();
    const untrackedBody = state.untracked.map((file) => formatUntrackedFile(cwd, file)).join("\n\n");
    parts = [
      formatSection("Git Status", status),
      formatSection("Staged Diff Stat", stagedStat),
      formatSection("Unstaged Diff Stat", unstagedStat),
      formatSection("Changed Files", changedFiles.join("\n")),
      formatSection("Untracked Files", untrackedBody)
    ];
  }

  return {
    mode: "working-tree",
    summary: `Reviewing ${state.staged.length} staged, ${state.unstaged.length} unstaged, and ${state.untracked.length} untracked file(s).`,
    content: parts.join("\n"),
    changedFiles
  };
}

function collectBranchContext(cwd, baseRef, options = {}) {
  const includeDiff = options.includeDiff !== false;
  const comparison = options.comparison ?? buildBranchComparison(cwd, baseRef);
  const currentBranch = getCurrentBranch(cwd);
  const changedFiles = gitLines(cwd, ["diff", "--name-only", comparison.commitRange]);
  const logOutput = gitChecked(cwd, ["log", "--oneline", "--decorate", comparison.commitRange]).stdout.trim();
  const diffStat = gitChecked(cwd, ["diff", "--stat", comparison.commitRange]).stdout.trim();

  return {
    mode: "branch",
    summary: `Reviewing branch ${currentBranch} against ${baseRef} from merge-base ${comparison.mergeBase}.`,
    content: includeDiff
      ? [
          formatSection("Commit Log", logOutput),
          formatSection("Diff Stat", diffStat),
          formatSection(
            "Branch Diff",
            gitChecked(cwd, ["diff", "--binary", "--no-ext-diff", "--submodule=diff", comparison.commitRange]).stdout
          )
        ].join("\n")
      : [
          formatSection("Commit Log", logOutput),
          formatSection("Diff Stat", diffStat),
          formatSection("Changed Files", changedFiles.join("\n"))
        ].join("\n"),
    changedFiles,
    comparison
  };
}

/** Untracked files that the inline review context drops (size/binary/dir/unreadable). */
function collectExcludedUntracked(cwd, untracked) {
  const excluded = [];
  for (const relativePath of untracked) {
    const absolutePath = path.join(cwd, relativePath);
    let stat;
    try {
      stat = fs.statSync(absolutePath);
    } catch {
      excluded.push({ path: relativePath, reason: "unreadable" });
      continue;
    }
    if (stat.isDirectory()) {
      excluded.push({ path: relativePath, reason: "directory" });
      continue;
    }
    if (stat.size > MAX_UNTRACKED_BYTES) {
      excluded.push({ path: relativePath, reason: `${stat.size} bytes exceeds the ${MAX_UNTRACKED_BYTES}-byte inline limit` });
      continue;
    }
    let buffer;
    try {
      buffer = fs.readFileSync(absolutePath);
    } catch {
      excluded.push({ path: relativePath, reason: "unreadable" });
      continue;
    }
    if (!isProbablyText(buffer)) {
      excluded.push({ path: relativePath, reason: "binary" });
    }
  }
  return excluded;
}

function buildAdversarialCollectionGuidance(options = {}) {
  if (options.includeDiff !== false) {
    return "Use the repository context below as primary evidence.";
  }

  // FEEDBACK (field, Cursor port v3.109.0): this used to say "inspect the target diff yourself with
  // read-only git commands" — an instruction a review CANNOT follow. Both review modes are one-shot
  // completions with no tool loop (the coverage note says so itself: "rescue has read_file tools; review
  // modes do not"), so the model's only remaining move was to summarize the file list and present that as a
  // review. A directive the runtime cannot satisfy is worse than no directive: it manufactures a confident
  // deliverable out of nothing. State the limit instead, and make the gap part of the report.
  return (
    "The repository context below is a SUMMARY, not the full diff: the change set exceeded the inline byte " +
    "budget. You have no tools in this mode and cannot open files or run git. Judge only what is visible " +
    "here, and state plainly which files you could not see — never present a file list as a reviewed change."
  );
}

export function collectReviewContext(cwd, target, options = {}) {
  const repoRoot = getRepoRoot(cwd);
  const currentBranch = getCurrentBranch(repoRoot);
  const maxInlineFiles = normalizeMaxInlineFiles(options.maxInlineFiles);
  const maxInlineDiffBytes = normalizeMaxInlineDiffBytes(options.maxInlineDiffBytes);
  let details;
  let includeDiff;
  let diffBytes;
  let excludedFiles = [];

  if (target.mode === "working-tree") {
    const state = reviewWorkingTreeState(repoRoot);
    diffBytes = measureCombinedGitOutputBytes(
      repoRoot,
      [
        ["diff", "--cached", "--binary", "--no-ext-diff", "--submodule=diff"],
        ["diff", "--binary", "--no-ext-diff", "--submodule=diff"]
      ],
      maxInlineDiffBytes
    );
    includeDiff =
      options.includeDiff ??
      (listUniqueFiles(state.staged, state.unstaged, state.untracked).length <= maxInlineFiles &&
        diffBytes <= maxInlineDiffBytes);
    excludedFiles = collectExcludedUntracked(repoRoot, state.untracked);
    details = collectWorkingTreeContext(repoRoot, state, { includeDiff });
  } else {
    const comparison = buildBranchComparison(repoRoot, target.baseRef);
    const fileCount = gitLines(repoRoot, ["diff", "--name-only", comparison.commitRange]).length;
    diffBytes = measureGitOutputBytes(
      repoRoot,
      ["diff", "--binary", "--no-ext-diff", "--submodule=diff", comparison.commitRange],
      maxInlineDiffBytes
    );
    includeDiff = options.includeDiff ?? (fileCount <= maxInlineFiles && diffBytes <= maxInlineDiffBytes);
    details = collectBranchContext(repoRoot, target.baseRef, { includeDiff, comparison });
  }

  return {
    cwd: repoRoot,
    repoRoot,
    branch: currentBranch,
    target,
    fileCount: details.changedFiles.length,
    diffBytes,
    inputMode: includeDiff ? "inline-diff" : "self-collect",
    diffOmitted: !includeDiff,
    excludedFiles,
    collectionGuidance: buildAdversarialCollectionGuidance({ includeDiff }),
    ...details
  };
}
