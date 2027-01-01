// SPDX-License-Identifier: AGPL-3.0-or-later
// board-intake: the git side of a board task. The service, never the model, claims the branch, builds the commit and
// pushes it. Everything a run left behind is treated as written by a stranger until it has passed the checks here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { redactSecrets, redactSecretsCounted } from "./redact.mjs";

const SHA = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const MAX_DIFF = 8 * 1024 * 1024;

/** A refusal with a stable code. `retry: false` ones end the attempt; anything else backs off and is tried again. */
export class BoardError extends Error {
  constructor(code, message = code, { retry = false } = {}) {
    super(message);
    this.code = code;
    this.retry = retry;
  }
}

/** One child process without a shell, without blocking the service. Output over the bound is an error, not a cut. */
export function runProcess(command, args, { cwd, env = process.env, input = null, timeoutMs = 120_000, maxBytes = MAX_DIFF } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const out = [], err = [];
    let size = 0, failure = null;
    const stop = (reason) => { failure ??= reason; child.kill("SIGKILL"); };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const take = (list) => (d) => { size += d.length; if (size > maxBytes) stop("output-too-large"); else list.push(d); };
    child.stdout.on("data", take(out));
    child.stderr.on("data", take(err));
    child.stdin.on("error", () => {});
    child.on("error", (e) => { failure ??= e.code ?? "spawn-failed"; });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status: failure ? null : status, failure, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    });
    child.stdin.end(input ?? "");
  });
}

const gitEnv = (env) => ({ ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", LC_ALL: "C" });
const lastLine = (text) => String(text).trim().split(/\r?\n/).at(-1) ?? "";

export async function git(cwd, args, { env = process.env, ...rest } = {}) {
  const r = await runProcess("git", args, { cwd, env: gitEnv(env), ...rest });
  if (r.status !== 0) throw new BoardError("git-failed", redactSecrets(`git ${args[0]}: ${r.failure ?? lastLine(r.stderr)}`, env), { retry: true });
  return r.stdout;
}

/** The environment of a board run: no GitHub credentials on the ordinary paths, and hard caps the run cannot raise. */
export function boardRunEnv(base, { dir, maxUsd, timeoutMs }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { ...base };
  const dropped = new Set(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "SSH_AUTH_SOCK", "GIT_ASKPASS", "SSH_ASKPASS", "RECKON_ALLOW_OUTBOUND"]);
  for (const key of Object.keys(env)) if (dropped.has(key.toUpperCase())) delete env[key];
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10) || 0;
  return {
    ...env,
    GH_CONFIG_DIR: dir,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_SSH_COMMAND: "false",
    // An empty helper clears every helper configured before it.
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: "credential.helper",
    [`GIT_CONFIG_VALUE_${count}`]: "",
    RECKON_MAX_USD: String(maxUsd),
    RECKON_RUN_TIMEOUT_MS: String(timeoutMs),
    // A person answers on the issue, so a question waits for half of the run instead of ten minutes.
    RECKON_ASK_TIMEOUT_MS: String(Math.floor(timeoutMs / 2)),
    RECKON_SAMPLES: "1",
    // The engine compares new tests with the host's prompt, but what the issue asks for is in an attachment. A test
    // that nobody wanted is for the reviewer of the pull request.
    RECKON_ALLOW_UNREQUESTED_TESTS: "1"
  };
}

/** The repository a remote's stored URL names ("owner/name"), or null when it is not on github.com. */
export async function remoteRepository(root, remote, env = process.env) {
  const url = (await git(root, ["config", "--get", `remote.${remote}.url`], { env })).trim();
  return /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1] ?? null;
}

/**
 * A fingerprint of what would run with the service's credentials: the effective git configuration and the hooks. The
 * `branch.*` keys are left out, because an ordinary checkout in the operator's working copy writes them.
 */
export async function sealRepository(root, env = process.env) {
  const hash = createHash("sha256");
  const config = (await git(root, ["config", "--list", "-z"], { env })).split("\0").filter((row) => row && !/^branch\./i.test(row));
  hash.update(config.join("\0"));
  for (const name of ["hooks", "info/attributes"]) {
    const at = path.resolve(root, (await git(root, ["rev-parse", "--git-path", name], { env })).trim());
    if (!fs.existsSync(at)) continue;
    const files = fs.statSync(at).isDirectory() ? fs.readdirSync(at).sort().map((f) => path.join(at, f)) : [at];
    for (const file of files) if (fs.statSync(file).isFile()) hash.update(`\0${path.basename(file)}\0`).update(fs.readFileSync(file));
  }
  return hash.digest("hex");
}

/** The remote branch's commit, or null when there is no such branch. An unanswered question throws. */
export async function remoteHead(root, remote, branch, env = process.env) {
  const out = (await git(root, ["ls-remote", remote, `refs/heads/${branch}`], { env })).trim();
  if (!out) return null;
  const sha = out.split(/\s/)[0];
  if (!SHA.test(sha)) throw new BoardError("git-failed", "git ls-remote: unexpected answer", { retry: true });
  return sha;
}

/** Fetch a remote branch and return its commit; the operator's own branches and FETCH_HEAD users are not involved. */
export async function fetchBranch(root, remote, branch, env = process.env) {
  const ref = `refs/reckon/board/${branch}`;
  await git(root, ["fetch", "--no-tags", "--no-write-fetch-head", remote, `+refs/heads/${branch}:${ref}`], { env });
  return (await git(root, ["rev-parse", "--verify", `${ref}^{commit}`], { env })).trim();
}

/** A commit with the base's own tree: its SHA is this claim's identity on the remote. */
export async function claimCommit(root, base, text, env = process.env) {
  return (await git(root, ["commit-tree", `${base}^{tree}`, "-p", base, "-F", "-"], { env, input: `${text}\n\nClaim ${randomUUID()}\n` })).trim();
}

/**
 * Move a remote branch from `expect` (null: it must not exist) to `sha` (null: delete it). The answer is read back from
 * the remote, so a lost response is no different from a received one. Returns the branch's commit now.
 */
export async function moveBranch(root, { remote, branch, expect, sha, env = process.env }) {
  const before = await remoteHead(root, remote, branch, env);
  if (before === sha || before !== expect) return before;
  const r = await runProcess("git", ["push", "--porcelain", `--force-with-lease=refs/heads/${branch}:${expect ?? ""}`, remote, `${sha ?? ""}:refs/heads/${branch}`], { cwd: root, env: gitEnv(env), timeoutMs: 600_000 });
  const after = await remoteHead(root, remote, branch, env);
  if (after === before) throw new BoardError("push-failed", redactSecrets(`git push: ${r.failure ?? lastLine(r.stderr)}`, env), { retry: true });
  return after;
}

const normal = (p) => p.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "").toLowerCase();
/** `dir/` covers everything under it; a plain path covers itself and, if it is a folder, what is in it. */
export function underPath(file, rule) {
  const f = normal(file), r = normal(rule).replace(/\/+$/, "");
  return f === r || f.startsWith(`${r}/`);
}

/** Run `fn` with a temporary git index, so the worktree's own index plays no part. */
export async function withIndex(env, fn) {
  const index = path.join(os.tmpdir(), `reckon-board-${randomUUID()}.index`);
  try {
    return await fn({ ...env, GIT_INDEX_FILE: index });
  } finally {
    fs.rmSync(index, { force: true });
    fs.rmSync(`${index}.lock`, { force: true });
  }
}

/**
 * One commit on `parent` with the worktree's files. A temporary index is used, so neither the model's own commits nor
 * its index decide what goes in; `.reckon/` and the run's findings in `reckon-board/` stay out. `check` may refuse it.
 * Returns { sha, files } or { sha: null, files: [] }.
 */
export async function buildCommit({ worktree, parent, message, forbidden = [], check = null, env = process.env }) {
  if (!SHA.test(parent)) throw new BoardError("bad-parent");
  const gitDir = (await git(worktree, ["rev-parse", "--absolute-git-dir"], { env })).trim();
  if (fs.existsSync(path.join(gitDir, "config.worktree"))) throw new BoardError("git-config-changed", "the worktree has a git configuration of its own");
  return withIndex(env, async (e) => {
    await git(worktree, ["read-tree", parent], { env: e });
    await git(worktree, ["add", "-A"], { env: e });
    await git(worktree, ["reset", "-q", parent, "--", ".reckon", "reckon-board"], { env: e });
    const tree = (await git(worktree, ["write-tree"], { env: e })).trim();
    const raw = (await git(worktree, ["diff-tree", "-r", "-z", "--no-renames", "--raw", parent, tree], { env })).split("\0");
    const files = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const mode = raw[i].split(" ")[1];
      const file = raw[i + 1];
      if (forbidden.some((rule) => underPath(file, rule))) throw new BoardError("forbidden-path", `the run changed ${file}`);
      if (mode === "120000" || mode === "160000") throw new BoardError("link-in-change", `the run added a link or a submodule: ${file}`);
      files.push(file);
    }
    if (!files.length) return { sha: null, files };
    await check?.({ tree, files });
    const diff = await runProcess("git", ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", parent, tree], { cwd: worktree, env: gitEnv(env) });
    if (diff.failure === "output-too-large") throw new BoardError("change-too-large", "the change is larger than 8 MB");
    if (diff.status !== 0) throw new BoardError("git-failed", `git diff: ${diff.failure ?? lastLine(diff.stderr)}`, { retry: true });
    const added = diff.stdout.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)).join("\n");
    if (redactSecretsCounted(added, env).count > 0) throw new BoardError("secret-in-change", "an added line looks like a credential");
    const sha = (await git(worktree, ["commit-tree", tree, "-p", parent, "-F", "-"], { env, input: message })).trim();
    return { sha, files };
  });
}
