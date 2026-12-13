// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-4 (worktree-setup; operator request, project A / Codex bridge section 2.4 - `docs/BACKLOG.md`): "A task worktree
// starts from `HEAD` without `node_modules`; `--worktree` does not run `npm ci`, so the gate fails at once." v3.176.0's
// `--worktree` gave a run a tree of its own, and that tree differed from the operator's in two ways: no dependencies and
// none of the uncommitted edits (the run only WARNED that they were omitted). This module closes both siblings:
//
//   * `--setup "<cmd>"` runs ONE operator-typed command in the fresh tree before anything that costs a provider request -
//     the entry classifier, the planner, the agent, the judges - and before the gate. Its output is redacted and bounded,
//     its duration logged, its timeout explicit and bounded, and its failure a NAMED failure that keeps the tree.
//     Nothing is ever implied: no `npm ci`, no download, no auto-detected command.
//   * `--carry` moves an EXACT snapshot of the caller's uncommitted work (tracked staged + unstaged, non-ignored new
//     files, binaries, deletions, renames) into the tree through a temporary patch FILE and temporary indexes, so the
//     caller's index, HEAD and working tree are never written - and that is verified, not assumed. What is skipped or
//     refused is listed by name; an incomplete or conflicting carry fails instead of being called a transfer.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { assessCommandRisk } from "./command-risk.mjs";
import { runCommand, runShellLineTreeKill, venvAugmentedEnv } from "./process.mjs";
import { redactSecrets } from "./redact.mjs";

export const SETUP_TIMEOUT_DEFAULT_MS = 600_000;
export const SETUP_TIMEOUT_MIN_MS = 1_000;
export const SETUP_TIMEOUT_MAX_MS = 3_600_000;
export const SETUP_OUTPUT_TAIL_CHARS = 4_000;
export const CARRY_MAX_FILES = 5_000;
export const CARRY_MAX_BYTES = 100 * 1024 * 1024;
export const CARRY_MAX_FILE_BYTES = 25 * 1024 * 1024;
const MANIFEST_LINES = 60;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/** A carry or setup failure: the run must stop before any model work, and the message is what the operator reads. */
export class WorktreeSetupError extends Error {
  constructor(message, { kind = "setup", manifest = null } = {}) {
    super(message);
    this.name = "WorktreeSetupError";
    this.kind = kind;
    this.manifest = manifest;
  }
}

class CarryFailure extends Error {
  constructor(message, manifest = null) {
    super(message);
    this.manifest = manifest;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Options. `setup` and `setup-timeout-ms` are LIST options at the parser so a repeat is visible here (a value option
// would silently keep the last one); `carry` is a boolean, and repeating a boolean means the boolean.

/**
 * Resolve and validate `--setup` / `--setup-timeout-ms` / `--carry` from parsed options. Throws the operator-facing
 * refusal; returns { setup: string|null, setupTimeoutMs: number|null, carry: boolean }.
 */
export function resolveWorktreeSetupOptions(options = {}, { write = false, worktree = false } = {}) {
  const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const setupList = asList(options.setup);
  const timeoutList = asList(options["setup-timeout-ms"]);
  const carry = options.carry === true;
  if (setupList.length === 0 && timeoutList.length === 0 && !carry) return { setup: null, setupTimeoutMs: null, carry: false };
  if (!(write && worktree)) throw new Error("--setup and --carry only apply to a write run in a worktree (add --write --worktree).");
  if (setupList.length > 1) throw new Error("--setup was given more than once - pass one command (chain steps inside it).");
  if (timeoutList.length > 1) throw new Error("--setup-timeout-ms was given more than once.");
  let setup = null;
  if (setupList.length === 1) {
    setup = String(setupList[0] ?? "").trim();
    if (!setup) throw new Error("--setup needs a non-empty command.");
    if (/^--?[A-Za-z]/.test(setup)) throw new Error(`--setup needs a command, not the flag "${setup.split(/\s+/)[0]}".`);
  }
  let setupTimeoutMs = null;
  if (timeoutList.length === 1) {
    if (setup == null) throw new Error("--setup-timeout-ms only applies with --setup.");
    const raw = String(timeoutList[0] ?? "").trim();
    const n = /^\d{1,10}$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isSafeInteger(n) || n < SETUP_TIMEOUT_MIN_MS || n > SETUP_TIMEOUT_MAX_MS) {
      throw new Error(`--setup-timeout-ms must be a whole number of milliseconds from ${SETUP_TIMEOUT_MIN_MS} to ${SETUP_TIMEOUT_MAX_MS} (got "${raw}").`);
    }
    setupTimeoutMs = n;
  }
  if (setup != null && setupTimeoutMs == null) setupTimeoutMs = SETUP_TIMEOUT_DEFAULT_MS;
  return { setup, setupTimeoutMs, carry };
}

/**
 * The whole-task deadline (FEEDBACK SL: computed once). When carry/setup ran, the clock is anchored where the
 * preparation STARTED, so setup is spent from the run's budget instead of being added in front of it.
 */
export function anchoredRunDeadline(runClockMs, anchorMs, nowMs = Date.now()) {
  if (!(runClockMs > 0)) return null;
  const anchor = Number.isFinite(anchorMs) && anchorMs <= nowMs ? anchorMs : nowMs;
  return anchor + runClockMs;
}

// ---------------------------------------------------------------------------------------------------------------
// Carry.

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function gitIn(cwd, args, { env = process.env, indexFile = null, input = undefined } = {}) {
  const runEnv = { ...env, GIT_OPTIONAL_LOCKS: "0" };
  if (indexFile) runEnv.GIT_INDEX_FILE = indexFile;
  else delete runEnv.GIT_INDEX_FILE;
  return runCommand("git", ["--no-optional-locks", "-c", "core.quotepath=false", ...args], { cwd, env: runEnv, input, maxBuffer: GIT_MAX_BUFFER });
}

function gitOk(cwd, args, opts) {
  const r = gitIn(cwd, args, opts);
  if (r.error || r.status !== 0) {
    const detail = String(r.stderr || r.stdout || r.error?.message || "").trim().split(/\r?\n/)[0] || `exit ${r.status}`;
    throw new CarryFailure(`git ${args[0]} failed: ${detail}`);
  }
  return r.stdout;
}

const nulList = (text) => String(text ?? "").split("\0").filter(Boolean);

function realOrResolved(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** The caller-side facts the carry must leave exactly as they were. */
function callerState(callerRoot, env) {
  const head = gitOk(callerRoot, ["rev-parse", "HEAD"], { env }).trim();
  const indexPath = path.resolve(callerRoot, gitOk(callerRoot, ["rev-parse", "--git-path", "index"], { env }).trim());
  const indexSha = fs.existsSync(indexPath) ? sha256(fs.readFileSync(indexPath)) : "absent";
  const status = gitOk(callerRoot, ["status", "--porcelain=v2", "-z", "--untracked-files=all"], { env });
  return { head, indexPath, indexSha, statusSha: sha256(Buffer.from(status, "utf8")) };
}

const SECRET_NAME_RE = /^(?:\.env(?:\..+)?|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|key|p12|pfx))$/i;
const SECRET_ALLOW_RE = /^\.env\.(?:example|sample|template|dist)$/i;
const DEPENDENCY_SEGMENTS = new Set(["node_modules", ".venv", "venv", "__pycache__"]);

function classifyCarryPath(rel, { root, engineDirs, maxFileBytes }) {
  if (/[\r\n]/.test(rel)) return { action: "refused", why: "a path with a line break" };
  const segs = rel.replace(/\/+$/, "").split("/");
  if (path.isAbsolute(rel) || segs.some((s) => s === ".." || s === "")) return { action: "refused", why: "a path outside the workspace" };
  // A link anywhere on the path (the entry itself or a parent directory - a Windows junction lists its CONTENTS as
  // untracked files) must resolve inside the workspace; otherwise carrying it would copy something the operator did
  // not put in this repository.
  for (let i = 1; i <= segs.length; i += 1) {
    const abs = path.join(root, ...segs.slice(0, i));
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      break;
    }
    if (st.isSymbolicLink()) {
      let target;
      try {
        target = fs.realpathSync.native(abs);
      } catch {
        try {
          target = path.resolve(path.dirname(abs), fs.readlinkSync(abs));
        } catch {
          target = null;
        }
      }
      if (!target || !isInside(root, target)) return { action: "refused", why: "a symlink or junction pointing outside the workspace" };
    }
  }
  if (rel.endsWith("/")) return { action: "skipped", why: "another repository root" };
  const abs = path.join(root, ...segs);
  if (segs[0] === ".reckon" || engineDirs.some((d) => isInside(d, abs))) return { action: "skipped", why: "engine state" };
  if (segs.some((s) => DEPENDENCY_SEGMENTS.has(s))) return { action: "skipped", why: "a dependency or generated directory" };
  const base = segs[segs.length - 1];
  if (SECRET_NAME_RE.test(base) && !SECRET_ALLOW_RE.test(base)) return { action: "skipped", why: "a secret-shaped file" };
  let st = null;
  try {
    st = fs.lstatSync(abs);
  } catch {
    st = null;
  }
  if (st && st.isFile() && st.size > maxFileBytes) return { action: "refused", why: `larger than ${maxFileBytes} bytes` };
  return { action: "carried", why: null, deleted: !st, bytes: st && st.isFile() ? st.size : 0, link: Boolean(st?.isSymbolicLink()) };
}

function fileDigest(abs) {
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) return `link:${fs.readlinkSync(abs)}`;
    if (st.isFile()) return sha256(fs.readFileSync(abs));
    return `other:${st.mode}`;
  } catch {
    return "absent";
  }
}

/**
 * Snapshot the caller's uncommitted work into `<tmpDir>/carry.patch` without writing the caller's index or tree.
 * Returns { head, indexPath, indexSha, statusSha, patchFile, entries, carried, bytes, callerRoot }.
 * Throws CarryFailure (wrapped by prepareTaskWorktree) on refusal, bounds or a concurrent change.
 */
export function snapshotCarry({ callerRoot, tmpDir, env = process.env, maxFiles = CARRY_MAX_FILES, maxBytes = CARRY_MAX_BYTES, maxFileBytes = CARRY_MAX_FILE_BYTES } = {}) {
  const root = realOrResolved(callerRoot);
  const before = callerState(root, env);
  const tracked = nulList(gitOk(root, ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "HEAD"], { env }));
  const untracked = nulList(gitOk(root, ["ls-files", "--others", "--exclude-standard", "-z"], { env }));
  const pluginData = env?.CLAUDE_PLUGIN_DATA ? [realOrResolved(env.CLAUDE_PLUGIN_DATA)] : [];
  const entries = [];
  const seen = new Set();
  for (const rel of [...tracked, ...untracked]) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    entries.push({ path: rel, ...classifyCarryPath(rel, { root, engineDirs: pluginData, maxFileBytes }) });
  }
  const carriedEntries = entries.filter((e) => e.action === "carried");
  const manifest = { head: before.head, entries };
  const refused = entries.filter((e) => e.action === "refused");
  if (refused.length) throw new CarryFailure(`refused ${refused.map((e) => `${e.path} (${e.why})`).join(", ")}`, manifest);
  if (carriedEntries.length > maxFiles) throw new CarryFailure(`the snapshot has ${carriedEntries.length} files, over the bound of ${maxFiles}`, manifest);
  const bytes = carriedEntries.reduce((s, e) => s + (e.bytes || 0), 0);
  if (bytes > maxBytes) throw new CarryFailure(`the snapshot has ${bytes} bytes, over the bound of ${maxBytes}`, manifest);

  fs.mkdirSync(tmpDir, { recursive: true });
  const patchFile = path.join(tmpDir, "carry.patch");
  const indexFile = path.join(tmpDir, "carry.index");
  const digests = new Map(carriedEntries.map((e) => [e.path, fileDigest(path.join(root, e.path))]));
  let carried = [];
  if (carriedEntries.length > 0) {
    // A FRESH index at HEAD, never the caller's: staging here writes blobs to the object store (additive) and
    // nothing else, and the patch goes to a file - no diff text is ever built into a shell line.
    gitOk(root, ["read-tree", "HEAD"], { env, indexFile });
    const specFile = path.join(tmpDir, "carry.pathspec");
    fs.writeFileSync(specFile, carriedEntries.map((e) => e.path).join("\0") + "\0");
    gitOk(root, ["--literal-pathspecs", "add", "-A", "-f", `--pathspec-from-file=${specFile}`, "--pathspec-file-nul"], { env, indexFile });
    gitOk(root, ["diff", "--cached", "--binary", "--full-index", "-M", "--no-color", "--no-ext-diff", "--no-textconv", `--output=${patchFile}`, "HEAD"], { env, indexFile });
    const staged = new Map();
    for (const rec of nulList(gitOk(root, ["ls-files", "-s", "-z"], { env, indexFile }))) {
      const m = rec.match(/^(\d{6}) ([0-9a-f]+) \d\t([\s\S]+)$/);
      if (m) staged.set(m[3], { mode: m[1], oid: m[2] });
    }
    // Round 2 (lead review, stale source content): each carried entry keeps the RAW evidence of what was staged - the
    // digest of its bytes (a link's target text, or absence) - beside the blob git staged for it, so the application
    // can prove the caller still holds exactly those bytes. HEAD, index and porcelain status cannot: an edit from
    // `snapshot` to `newer edits` leaves all three as they were.
    carried = carriedEntries.map((e) => ({ path: e.path, deleted: e.deleted, link: e.link, raw: digests.get(e.path), ...(staged.get(e.path) ?? {}) }));
    const lost = carried.filter((c) => !c.deleted && !c.oid);
    if (lost.length) throw new CarryFailure(`incomplete: ${lost.map((c) => c.path).join(", ")} could not be staged into the snapshot`, manifest);
  } else {
    fs.writeFileSync(patchFile, "");
  }
  // The snapshot is only exact if nothing moved while it was taken.
  for (const [rel, digest] of digests) {
    if (fileDigest(path.join(root, rel)) !== digest) throw new CarryFailure(`the working copy changed while the snapshot was taken (${rel})`, manifest);
  }
  const snapshot = { callerRoot: root, ...before, patchFile, tmpDir, entries, carried, bytes, env };
  verifyCallerUnchanged(snapshot);
  return snapshot;
}

/** Throws CarryFailure when the caller's HEAD, index bytes or status differ from the snapshot's. */
export function verifyCallerUnchanged(snapshot) {
  const now = callerState(snapshot.callerRoot, snapshot.env ?? process.env);
  if (now.head !== snapshot.head) throw new CarryFailure(`HEAD moved from ${snapshot.head.slice(0, 7)} to ${now.head.slice(0, 7)} since the snapshot - not applied onto a newer HEAD`);
  if (now.indexSha !== snapshot.indexSha) throw new CarryFailure("the caller's index changed during the carry");
  if (now.statusSha !== snapshot.statusSha) throw new CarryFailure("the working copy changed while the snapshot was taken (git status differs)");
  return true;
}

/**
 * Round 2 (lead review, stale source content): the caller must still hold, for every carried entry, the bytes the
 * snapshot staged. The raw digest catches a same-status edit; `hash-object --stdin-paths` run in the CALLER (its own
 * attributes and clean conversion) must give the staged blob id, so CRLF and binary files are compared the way git
 * staged them, never as decoded strings. Reads only: nothing in the caller is written.
 */
export function recheckCarrySource(snapshot) {
  const env = snapshot.env ?? process.env;
  const root = snapshot.callerRoot;
  for (const c of snapshot.carried ?? []) {
    if (!c.raw || fileDigest(path.join(root, c.path)) !== c.raw) throw new CarryFailure(`the working copy changed after the snapshot (${c.path})`);
  }
  const files = (snapshot.carried ?? []).filter((c) => !c.deleted && c.mode !== "120000");
  if (files.length) {
    const oids = gitOk(root, ["hash-object", "--stdin-paths"], { env, input: files.map((c) => c.path).join("\n") + "\n" }).trim().split(/\r?\n/);
    files.forEach((c, i) => {
      if (oids[i] !== c.oid) throw new CarryFailure(`the working copy changed after the snapshot (${c.path})`);
    });
  }
  return true;
}

function gitCommonDir(cwd, env) {
  return realOrResolved(path.resolve(cwd, gitOk(cwd, ["rev-parse", "--git-common-dir"], { env }).trim()));
}

/**
 * Round 2 (lead review, real destination conflict): `checkout-index -f` overwrote a destination edit. Before any
 * destructive step the destination must be a worktree of the SAME repository (common git dir), its own top level,
 * not the caller's tree, at the snapshot base, and every carried path in it must still hold its base content (or be
 * absent where the base has none). Otherwise nothing is written and the destination keeps its bytes.
 */
export function validateCarryDestination(snapshot, worktree) {
  const env = snapshot.env ?? process.env;
  const wt = realOrResolved(worktree?.path ?? "");
  let st = null;
  try {
    st = fs.statSync(wt);
  } catch {
    st = null;
  }
  if (!worktree?.path || !st?.isDirectory()) throw new CarryFailure("the destination worktree does not exist");
  const top = realOrResolved(gitOk(wt, ["rev-parse", "--show-toplevel"], { env }).trim());
  if (path.relative(top, wt) !== "") throw new CarryFailure("the destination is not the top level of a worktree");
  if (path.relative(realOrResolved(snapshot.callerRoot), wt) === "") throw new CarryFailure("the destination is the caller's own working tree");
  if (gitCommonDir(wt, env) !== gitCommonDir(snapshot.callerRoot, env)) throw new CarryFailure("the destination is a worktree of another repository");
  const wtHead = gitOk(wt, ["rev-parse", "HEAD"], { env }).trim();
  if (wtHead !== snapshot.head) throw new CarryFailure(`the destination is at ${wtHead.slice(0, 7)}, not at the snapshot base ${snapshot.head.slice(0, 7)}`);
  const base = new Map();
  for (const rec of nulList(gitOk(wt, ["ls-tree", "-r", "-z", "--full-tree", snapshot.head], { env }))) {
    const m = rec.match(/^(\d{6}) \w+ ([0-9a-f]+)\t([\s\S]+)$/);
    if (m) base.set(m[3], { mode: m[1], oid: m[2] });
  }
  const clobbered = (p) => new CarryFailure(`the worktree has its own changes at ${p} - not overwritten`);
  const files = [];
  for (const c of snapshot.carried ?? []) {
    const abs = path.join(wt, c.path);
    if (!isInside(wt, abs)) throw new CarryFailure(`${c.path} is outside the destination`);
    // Lead audit: matching base bytes through an existing destination junction still do not authorize writing
    // through it. Validate every ancestor, including when the new carried file does not exist yet.
    const segments = c.path.replace(/\\/g, "/").split("/");
    for (let i = 1; i <= segments.length; i++) {
      const ancestor = path.join(wt, ...segments.slice(0, i));
      try {
        if (fs.lstatSync(ancestor).isSymbolicLink() && !isInside(wt, realOrResolved(ancestor))) {
          throw new CarryFailure(`${c.path} crosses a destination symlink or junction outside the worktree`);
        }
      } catch (error) { if (error instanceof CarryFailure) throw error; if (error.code !== "ENOENT") throw error; }
    }
    let lst = null;
    try {
      lst = fs.lstatSync(abs);
    } catch {
      lst = null;
    }
    const inBase = base.get(c.path);
    if (!inBase) {
      if (lst) throw clobbered(c.path);
      continue;
    }
    if (!lst) throw clobbered(c.path);
    if (inBase.mode === "120000" || lst.isSymbolicLink()) {
      const want = inBase.mode === "120000" ? gitOk(wt, ["cat-file", "blob", inBase.oid], { env }) : null;
      if (!lst.isSymbolicLink() || want == null || fs.readlinkSync(abs) !== want) throw clobbered(c.path);
      continue;
    }
    if (!lst.isFile()) throw clobbered(c.path);
    files.push({ path: c.path, oid: inBase.oid });
  }
  if (files.length) {
    const oids = gitOk(wt, ["hash-object", "--stdin-paths"], { env, input: files.map((f) => f.path).join("\n") + "\n" }).trim().split(/\r?\n/);
    files.forEach((f, i) => {
      if (oids[i] !== f.oid) throw clobbered(f.path);
    });
  }
  return true;
}

/** Apply a snapshot into a task worktree through the worktree's own temporary index, then verify blob-for-blob. */
export function applyCarry(snapshot, worktree) {
  const env = snapshot.env ?? process.env;
  verifyCallerUnchanged(snapshot);
  if (worktree.base && worktree.base !== snapshot.head) {
    throw new CarryFailure(`HEAD moved from ${snapshot.head.slice(0, 7)} to ${String(worktree.base).slice(0, 7)} since the snapshot - not applied onto a newer HEAD`);
  }
  recheckCarrySource(snapshot);
  if (snapshot.carried.length === 0) return { applied: 0 };
  validateCarryDestination(snapshot, worktree);
  const wt = worktree.path;
  const indexFile = path.join(snapshot.tmpDir, "apply.index");
  gitOk(wt, ["read-tree", snapshot.head], { env, indexFile });
  const check = gitIn(wt, ["apply", "--cached", "--binary", "--check", snapshot.patchFile], { env, indexFile });
  if (check.error || check.status !== 0) {
    const line = String(check.stderr || check.stdout || check.error?.message || "").trim().split(/\r?\n/)[0] || `exit ${check.status}`;
    throw new CarryFailure(`conflict applying the snapshot: ${line}`);
  }
  gitOk(wt, ["apply", "--cached", "--binary", snapshot.patchFile], { env, indexFile });
  // Rechecked right before the only destructive steps (checkout-index -f, deletions): both sides still as proven.
  recheckCarrySource(snapshot);
  validateCarryDestination(snapshot, worktree);
  const present = snapshot.carried.filter((c) => !c.deleted);
  if (present.length) gitOk(wt, ["checkout-index", "-f", "-z", "--stdin"], { env, indexFile, input: present.map((c) => c.path).join("\0") + "\0" });
  for (const c of snapshot.carried.filter((x) => x.deleted)) fs.rmSync(path.join(wt, c.path), { force: true });
  // Completeness, blob for blob: what the tree now holds hashes to what the snapshot staged.
  const files = present.filter((c) => c.mode !== "120000");
  if (files.length) {
    const oids = gitOk(wt, ["hash-object", "--stdin-paths"], { env, input: files.map((c) => c.path).join("\n") + "\n" }).trim().split(/\r?\n/);
    files.forEach((c, i) => {
      if (oids[i] !== c.oid) throw new CarryFailure(`incomplete: ${c.path} differs in the worktree after apply`);
    });
  }
  for (const c of present.filter((x) => x.mode === "120000")) {
    try {
      fs.lstatSync(path.join(wt, c.path));
    } catch {
      throw new CarryFailure(`incomplete: ${c.path} is missing in the worktree after apply`);
    }
  }
  for (const c of snapshot.carried.filter((x) => x.deleted)) {
    if (fs.existsSync(path.join(wt, c.path))) throw new CarryFailure(`incomplete: ${c.path} still exists in the worktree after apply`);
  }
  verifyCallerUnchanged(snapshot);
  recheckCarrySource(snapshot);
  return { applied: snapshot.carried.length };
}

/** The manifest lines a carry prints: the summary first, then one line per entry (bounded). */
export function describeCarryManifest(manifest) {
  const entries = manifest?.entries ?? [];
  const count = (a) => entries.filter((e) => e.action === a).length;
  const lines = [`carry: ${count("carried")} carried, ${count("skipped")} skipped, ${count("refused")} refused (base ${String(manifest?.head ?? "").slice(0, 7)})`];
  for (const e of entries.slice(0, MANIFEST_LINES)) {
    lines.push(`  ${e.action} ${e.path}${e.action === "carried" ? (e.deleted ? " (deleted)" : "") : ` (${e.why})`}`);
  }
  if (entries.length > MANIFEST_LINES) lines.push(`  ... ${entries.length - MANIFEST_LINES} more entries not listed`);
  return lines;
}

// ---------------------------------------------------------------------------------------------------------------
// Setup.

/**
 * Run the operator's setup command once. Returns { ok, kind: "ok"|"exit"|"timeout"|"cancelled"|"refused", status,
 * durationMs, output, reason }. Never throws for a failing command.
 */
export async function runWorktreeSetup({ command, cwd, workspaceRoot = cwd, timeoutMs = SETUP_TIMEOUT_DEFAULT_MS, env = process.env, signal = undefined, run = runShellLineTreeKill } = {}) {
  const risk = assessCommandRisk(command, { workspaceRoot, home: os.homedir() });
  if (risk.blocked) return { ok: false, kind: "refused", status: null, durationMs: 0, output: "", reason: risk.reason };
  const startedAt = Date.now();
  // ENG-36: the setup command is project code (npm ci runs install scripts); it gets the run's isolation.
  const res = await run(command, { cwd, env: venvAugmentedEnv(cwd, env), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, signal, isolation: { root: cwd, write: true, env } });
  const durationMs = Date.now() - startedAt;
  const raw = [res.stdout, res.stderr, res.error?.message].filter(Boolean).join("\n").trim();
  const redacted = redactSecrets(raw, env) ?? "";
  const output = redacted.length > SETUP_OUTPUT_TAIL_CHARS ? `...${redacted.slice(-SETUP_OUTPUT_TAIL_CHARS)}` : redacted;
  const kind = res.aborted ? "cancelled" : res.timedOut ? "timeout" : res.status === 0 && !res.error ? "ok" : "exit";
  return { ok: kind === "ok", kind, status: res.status, durationMs, output, reason: null };
}

function setupMarkerPath(worktreePath, env) {
  const out = gitIn(worktreePath, ["rev-parse", "--git-path", "reckon-setup.json"], { env });
  if (out.status !== 0) return null;
  return path.resolve(worktreePath, out.stdout.trim());
}

const MARKER_VERSION = 2;
const commandSha = (command) => sha256(Buffer.from(String(command), "utf8"));

/**
 * Round 2 (lead review, invalid success marker): a marker is evidence only when it records a SUCCESSFUL setup of THIS
 * command in THIS tree at THIS base. Returns { ok: true } or { ok: false, reason } - the reason never carries the
 * command text (a command may hold a secret).
 */
export function evaluateSetupMarker(markerPath, { command, worktreePath, base }) {
  let raw;
  try {
    raw = fs.readFileSync(markerPath, "utf8");
  } catch {
    return { ok: false, reason: "the marker cannot be read" };
  }
  let rec;
  try {
    rec = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "the marker is not valid JSON" };
  }
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return { ok: false, reason: "the marker is not a setup record" };
  if (rec.exit !== 0) return { ok: false, reason: `the marker records a failed setup (exit ${Number.isInteger(rec.exit) ? rec.exit : "unknown"})` };
  if (rec.version !== MARKER_VERSION || typeof rec.commandSha !== "string") return { ok: false, reason: "the marker has no verifiable command, tree and base" };
  if (rec.worktree !== realOrResolved(worktreePath)) return { ok: false, reason: "the marker was written for another worktree" };
  if (base && rec.base !== base) return { ok: false, reason: "the marker was written for another base commit" };
  if (rec.commandSha !== commandSha(command)) return { ok: false, reason: "a different setup command was requested than the one recorded" };
  return { ok: true };
}

/** The worktree directory that corresponds to the caller's cwd (a monorepo package), or the worktree root. */
export function worktreeCwdFor(worktreePath, callerRoot, cwd) {
  if (!cwd) return worktreePath;
  const rel = path.relative(realOrResolved(callerRoot), realOrResolved(cwd));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return worktreePath;
  return path.join(worktreePath, rel);
}

/**
 * Carry (when asked), then setup (when asked), in a fresh task worktree. Returns null when neither was asked for,
 * else { startedAt, manifest, setup }. Throws WorktreeSetupError on any failure - before a single provider request.
 */
export async function prepareTaskWorktree({ worktree, callerRoot, cwd = callerRoot, carry = false, setup = null, setupTimeoutMs = SETUP_TIMEOUT_DEFAULT_MS, env = process.env, onProgress = null, signal = undefined, tmpDir = null, carryBounds = {}, deadlineAt = null } = {}) {
  if (!carry && !setup) return null;
  const startedAt = Date.now();
  const say = (message) => onProgress?.({ message, phase: null });
  const where = `worktree ${worktree.path} (branch ${worktree.branch})`;
  // Round 2 (lead review, whole-chain deadline): the run's ONE deadline is armed before preparation and setup is
  // spent from it - a setup longer than the time left is stopped at the limit, and a spent clock starts nothing.
  const hasDeadline = Number.isFinite(deadlineAt) && deadlineAt > 0;
  const expired = (what) =>
    new WorktreeSetupError(`whole-run time limit reached before ${what} in ${where} - the model was not started; the worktree is kept.`, { kind: "deadline", manifest: null });
  if (hasDeadline && Date.now() >= deadlineAt) throw expired(carry ? "the carry" : "setup");
  let manifest = null;
  if (carry) {
    const scratch = tmpDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "reckon-carry-"));
    const ownedScratch = !tmpDir ? { real: fs.realpathSync.native(scratch), stat: fs.lstatSync(scratch, { bigint: true }) } : null;
    try {
      const snapshot = snapshotCarry({ callerRoot, tmpDir: scratch, env, ...carryBounds });
      manifest = { head: snapshot.head, entries: snapshot.entries };
      applyCarry(snapshot, worktree);
      for (const line of describeCarryManifest(manifest)) say(line);
    } catch (error) {
      if (!(error instanceof CarryFailure)) throw error;
      if (error.manifest) for (const line of describeCarryManifest(error.manifest)) say(line);
      throw new WorktreeSetupError(`carry failed: ${error.message} - setup and the model were not started; the ${where} is kept.`, { kind: "carry", manifest: error.manifest });
    } finally {
      if (ownedScratch) {
        const actual = fs.lstatSync(scratch, { bigint: true });
        const same = actual.dev === ownedScratch.stat.dev && actual.ino === ownedScratch.stat.ino;
        const parent = fs.realpathSync.native(path.dirname(scratch));
        if (!same || actual.isSymbolicLink() || fs.realpathSync.native(scratch) !== ownedScratch.real ||
            parent !== fs.realpathSync.native(os.tmpdir()) || !/^reckon-carry-[A-Za-z0-9]{6}$/.test(path.basename(scratch))) {
          throw new CarryFailure("the carry scratch directory changed identity; cleanup refused");
        }
        fs.rmSync(scratch, { recursive: true, force: false });
      }
    }
  }
  let setupResult = null;
  if (setup) {
    const marker = setupMarkerPath(worktree.path, env);
    const base = worktree.base || gitIn(worktree.path, ["rev-parse", "HEAD"], { env }).stdout?.trim() || null;
    const verdict = marker && fs.existsSync(marker) ? evaluateSetupMarker(marker, { command: setup, worktreePath: worktree.path, base }) : null;
    if (verdict && !verdict.ok) say(`setup: the recorded setup is not evidence of a successful setup here (${verdict.reason}) - running setup`);
    if (verdict?.ok) {
      say("setup: already ran in this worktree (exit 0) - not rerun");
      setupResult = { ok: true, kind: "skipped" };
    } else {
      if (hasDeadline && Date.now() >= deadlineAt) throw expired("setup");
      const remaining = hasDeadline ? Math.max(1, deadlineAt - Date.now()) : Infinity;
      const cappedByClock = remaining < setupTimeoutMs;
      const effectiveTimeoutMs = cappedByClock ? remaining : setupTimeoutMs;
      const dir = worktreeCwdFor(worktree.path, callerRoot, cwd);
      say(`setup: running "${redactSecrets(setup, env)}" in ${dir} (timeout ${setupTimeoutMs} ms)`);
      if (cappedByClock) say(`setup: capped at ${effectiveTimeoutMs} ms - the time left on the whole-run clock`);
      // Cancellation reaches the setup's OWN tree only: a signal aborts this child (tree-killed by its pid) and the
      // listeners exist for exactly as long as the setup runs.
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener("abort", abort, { once: true });
      }
      const signals = process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGBREAK"] : ["SIGINT", "SIGTERM"];
      for (const s of signals) process.on(s, abort);
      try {
        setupResult = await runWorktreeSetup({ command: setup, cwd: dir, workspaceRoot: worktree.path, timeoutMs: effectiveTimeoutMs, env, signal: controller.signal });
      } finally {
        for (const s of signals) process.removeListener(s, abort);
        signal?.removeEventListener?.("abort", abort);
      }
      if (!setupResult.ok) {
        const head =
          setupResult.kind === "timeout" && cappedByClock ? `setup stopped at the whole-run time limit after ${setupResult.durationMs} ms`
            : setupResult.kind === "timeout" ? `setup timed out after ${setupTimeoutMs} ms`
            : setupResult.kind === "cancelled" ? `setup cancelled after ${setupResult.durationMs} ms`
              : setupResult.kind === "refused" ? `setup refused by the command policy (${setupResult.reason})`
                : `setup failed (exit ${setupResult.status}) after ${setupResult.durationMs} ms`;
        throw new WorktreeSetupError(`${head} in ${where} - the model was not started; the worktree is kept.${setupResult.output ? `\n${setupResult.output}` : ""}`, { kind: "setup", manifest });
      }
      if (marker) {
        try {
          fs.writeFileSync(marker, `${JSON.stringify({ version: MARKER_VERSION, exit: 0, commandSha: commandSha(setup), worktree: realOrResolved(worktree.path), base, durationMs: setupResult.durationMs, at: new Date().toISOString() })}\n`, "utf8");
        } catch {
          /* the marker is a guard against a silent rerun; failing to write it never fails a good setup */
        }
      }
      say(`setup: ok (exit 0, ${setupResult.durationMs} ms)`);
    }
  }
  return { startedAt, manifest, setup: setupResult };
}
