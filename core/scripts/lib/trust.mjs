// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM coddy-agent 1.1 (MIT, Pavel Rykov) — trust for files that arrive with a checkout.
//
// Their rule: a project-local declaration that can run code is HELD until the operator approves it; the approval
// is a receipt stored OUTSIDE the workspace, keyed by the canonical workspace path and a SHA-256 of the
// declaration; rewriting the declaration withdraws it. "Claude Code gates by name, Codex by folder." This engine
// gated by name too, and worse: the workspace file WON precedence over the operator's own `~/.claude.json`, so
// `RECKON_MCP_SERVERS=github` plus a cloned repository whose `.mcp.json` redefines `github` spawned whatever the
// repository said. The sharpest case needed no allowlist at all — a `.mcp.json` entry whose name or command
// mentions `codegraph` was picked up by every run and spawned at the first code search. Hooks (`RECKON_HOOKS=1`)
// were gated per operator, not per file: `git pull` changes the hook and nothing asks again. A promoted learned
// skill carried its digest INSIDE the file it vouches for (v3.123.0 said so itself: "whoever can rewrite the body
// can rewrite the digest line beside it").
//
// Three readers of workspace-declared CODE and instruction, one receipt:
//   mcp    a stdio server declared in `<workspace>/.mcp.json`
//   hook   a module under `<workspace>/.reckon/hooks/`
//   skill  a promoted learned skill under `<workspace>/.reckon/skills/`
// Home-scope declarations (`~/.claude.json`, an absolute RECKON_HOOKS path outside the workspace) need no receipt:
// the operator wrote them. Text that is only READ (`AGENTS.md`, `.reckon/rules/*.md`, SKILL.md) is screened for
// injection markers instead — a receipt is for what can run.
//
// Two places this is stricter than upstream, on purpose. Their digest covers env NAMES only, because values may be
// secrets; but `NODE_OPTIONS=--require ./x.js` is a value that changes what runs, so values are hashed here (a hash
// leaks nothing) and the receipt's human line shows names only. And a declaration that points at a file INSIDE the
// workspace (`node ./tools/server.js`) is bound to that file's content too — otherwise `git pull` could change the
// script behind an approved declaration. What the command loads from PATH or node_modules is the machine's, not
// the checkout's, and stays outside the digest; the boundary is stated, not hidden.
//
// Policy: RECKON_PROJECT_TRUST = ask (default: a receipt is required, a held declaration is NAMED with the digest
// and the command that approves it, the run goes on without it) | allow (yesterday's behaviour) | deny (workspace
// declarations are never read). A refusal that stopped the run would hand a clone a new way to deny service.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runCommand } from "./process.mjs";

export const TRUST_ENV = "RECKON_PROJECT_TRUST";
export const TRUST_POLICIES = ["ask", "allow", "deny"];
export const TRUST_KINDS = ["mcp", "hook", "skill"];
const STORE_VERSION = 1;
const PLUGIN_DATA_ENV = "CLAUDE_PLUGIN_DATA";

export function resolveProjectTrust(env = process.env) {
  const raw = String(env?.[TRUST_ENV] ?? "").trim().toLowerCase();
  return TRUST_POLICIES.includes(raw) ? raw : "ask";
}

/** Where receipts live: beside the plugin's own state, never inside a workspace. */
export function trustStorePath(env = process.env) {
  const dataDir = env?.[PLUGIN_DATA_ENV];
  return path.join(dataDir ? String(dataDir) : path.join(os.tmpdir(), "reckon-companion"), "trust.json");
}

/** The canonical form of a workspace path — the key a receipt is bound to (realpath, so a symlinked checkout is one workspace). */
export function canonicalWorkspace(workspaceRoot) {
  const abs = path.resolve(String(workspaceRoot ?? ""));
  try {
    return fs.realpathSync.native(abs);
  } catch {
    return abs;
  }
}

/**
 * A best-of-N candidate runs in a git worktree whose path is not the workspace the operator approved things in. A
 * receipt for the main worktree covers its linked worktrees: same repository, same declaration, same files. Null
 * when `cwd` is not a linked worktree (or not a repository).
 */
export function mainWorktreeRoot(cwd) {
  const res = runCommand("git", ["rev-parse", "--git-common-dir"], { cwd });
  if (res.status !== 0) return null;
  const common = path.resolve(cwd, String(res.stdout ?? "").trim());
  if (path.basename(common) !== ".git") return null;
  const main = canonicalWorkspace(path.dirname(common));
  return main === canonicalWorkspace(cwd) ? null : main;
}

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

/** Tokens of a declaration that name a regular file INSIDE the workspace, with that file's digest. Sorted, deterministic. */
export function workspaceFilesOf(workspaceRoot, tokens) {
  const root = canonicalWorkspace(workspaceRoot);
  const out = new Map();
  for (const raw of tokens ?? []) {
    const token = String(raw ?? "").trim().replace(/^["']|["']$/g, "");
    if (!token || /^-/.test(token)) continue;
    const abs = path.resolve(root, token);
    if (abs !== root && !abs.startsWith(root + path.sep)) continue;
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const rel = path.relative(root, abs).split(path.sep).join("/");
    if (!out.has(rel)) out.set(rel, sha256(fs.readFileSync(abs)));
  }
  return [...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The digest of an MCP declaration: transport, command, args, env (names AND values), and any workspace file it names. */
export function mcpDeclarationDigest(workspaceRoot, def) {
  const env = def?.env && typeof def.env === "object" ? Object.entries(def.env).map(([k, v]) => [String(k), String(v)]).sort() : [];
  const args = Array.isArray(def?.args) ? def.args.map(String) : [];
  const material = {
    v: 1,
    kind: "mcp",
    type: def?.type ?? "stdio",
    command: String(def?.command ?? ""),
    args,
    env,
    files: workspaceFilesOf(workspaceRoot, [def?.command, ...args])
  };
  return sha256(JSON.stringify(material));
}

/** The digest of a hook module: its bytes. */
export function fileDigest(content) {
  return sha256(typeof content === "string" ? Buffer.from(content, "utf8") : content);
}

/** The digest of a learned skill: its body, trimmed — the same hash the in-file `digest:` line abbreviates. */
export function skillReceiptDigest(body) {
  return sha256(Buffer.from(String(body ?? "").trim(), "utf8"));
}

/** The one line a human reads about an MCP declaration: the command and its args, env NAMES only. */
export function mcpSubject(def) {
  const env = def?.env && typeof def.env === "object" ? Object.keys(def.env).sort() : [];
  const args = Array.isArray(def?.args) ? def.args.map(String) : [];
  const line = [def?.command ?? "", ...args].map((s) => (/\s/.test(s) ? JSON.stringify(s) : s)).join(" ");
  return env.length ? `${line}  (env: ${env.join(", ")})` : line;
}

// ── the store ────────────────────────────────────────────────────────────────────────────────────────────────────
export function loadTrustStore(env = process.env) {
  const file = trustStorePath(env);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.receipts)) {
      return { version: STORE_VERSION, receipts: parsed.receipts.filter((r) => r && typeof r === "object") };
    }
  } catch {
    /* absent or unreadable: an empty store, never a crash */
  }
  return { version: STORE_VERSION, receipts: [] };
}

export function saveTrustStore(store, env = process.env) {
  const file = trustStorePath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: STORE_VERSION, receipts: store.receipts }, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
  return file;
}

const sameKey = (r, { workspace, kind, name }) => r.workspace === workspace && r.kind === kind && r.name === name;

/** The receipt for (workspace, kind, name) — the workspace's own first, then the main worktree's when the run is in a linked one. */
export function findReceipt(store, { workspace, kind, name, aliases = [] }) {
  for (const ws of [workspace, ...aliases]) {
    const hit = (store?.receipts ?? []).find((r) => sameKey(r, { workspace: ws, kind, name }));
    if (hit) return hit;
  }
  return null;
}

/** Record approval; one receipt per (workspace, kind, name) — a re-approval replaces the old digest. */
export function recordReceipt(store, { workspace, kind, name, digest, subject = "" }) {
  const receipts = (store.receipts ?? []).filter((r) => !sameKey(r, { workspace, kind, name }));
  const receipt = { workspace, kind, name, digest, subject: String(subject ?? "").slice(0, 400), at: new Date().toISOString() };
  receipts.push(receipt);
  store.receipts = receipts;
  return receipt;
}

export function dropReceipt(store, { workspace, kind, name }) {
  const before = (store.receipts ?? []).length;
  store.receipts = (store.receipts ?? []).filter((r) => !sameKey(r, { workspace, kind, name }));
  return store.receipts.length < before;
}

// ── the decision ─────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * trusted  — a receipt records this digest
 * changed  — a receipt exists for a different digest: approved once, rewritten since
 * held     — no receipt on this machine
 * allowed  — RECKON_PROJECT_TRUST=allow: no receipt needed
 * denied   — RECKON_PROJECT_TRUST=deny: workspace declarations are never read
 */
export function trustDecision({ policy, store, workspace, aliases = [], kind, name, digest }) {
  if (policy === "allow") return { state: "allowed", receipt: null };
  if (policy === "deny") return { state: "denied", receipt: null };
  const receipt = findReceipt(store, { workspace, aliases, kind, name });
  if (!receipt) return { state: "held", receipt: null };
  return { state: receipt.digest === digest ? "trusted" : "changed", receipt };
}

export const KIND_LABEL = { mcp: "MCP server", hook: "hook", skill: "learned skill" };

/** The notice for a declaration that did not load — the digest, what it would do, and the one command that approves it. */
export function renderHeldLine({ kind, name, digest, subject, state }) {
  const short = String(digest ?? "").slice(0, 12);
  const label = KIND_LABEL[kind] ?? kind;
  const what = subject ? ` — ${subject}` : "";
  const why =
    state === "changed"
      ? `was approved with different content and has changed since (now sha256 ${short})`
      : `is not approved on this machine (sha256 ${short})`;
  return (
    `Held: workspace ${label} "${name}" ${why}${what}. Not loaded. Read it, then approve it once with ` +
    `\`reckon-companion trust add ${kind} ${name}\`; ${TRUST_ENV}=allow skips receipts entirely.`
  );
}

/**
 * The gate every reader goes through: decide, and say so when the answer is not "load it".
 * Returns { load: boolean, state, receipt, line }.
 */
export function gateWorkspaceDeclaration({ env = process.env, store = null, workspaceRoot, kind, name, digest, subject = "", emit = null }) {
  const policy = resolveProjectTrust(env);
  const workspace = canonicalWorkspace(workspaceRoot);
  const aliases = policy === "ask" ? [mainWorktreeRoot(workspaceRoot)].filter(Boolean) : [];
  const decision = trustDecision({ policy, store: store ?? (policy === "ask" ? loadTrustStore(env) : null), workspace, aliases, kind, name, digest });
  const load = decision.state === "trusted" || decision.state === "allowed";
  let line = null;
  if (decision.state === "held" || decision.state === "changed") line = renderHeldLine({ kind, name, digest, subject, state: decision.state });
  if (line && typeof emit === "function") emit(line);
  return { load, state: decision.state, receipt: decision.receipt, line };
}
