// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-4 (worktree-setup; operator request, project A / Codex bridge section 2.4 - `docs/BACKLOG.md`): a `--worktree` tree
// starts from HEAD without dependencies and without the caller's uncommitted edits, so its gate failed at once. Pinned
// here against REAL temporary git repositories and a local model server: `--setup` runs once, before any provider
// request, with a named failure that spends nothing and keeps the tree; `--carry` moves the caller's uncommitted work
// exactly (staged, unstaged, new, binary, deleted, renamed) through temporary indexes and a patch file, leaves the
// caller's index bytes / HEAD / status untouched, and refuses links out of the workspace, conflicts and a moved HEAD.
// No test runs npm, a network installer or a real provider.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { addTaskWorktree } from "../scripts/lib/git.mjs";
import {
  resolveWorktreeSetupOptions,
  anchoredRunDeadline,
  prepareTaskWorktree,
  snapshotCarry,
  applyCarry,
  WorktreeSetupError,
  SETUP_TIMEOUT_DEFAULT_MS
} from "../scripts/lib/worktree-setup.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const NO_GIT = !gitAvailable();
const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const indexPath = (cwd) => path.resolve(cwd, git(cwd, "rev-parse", "--git-path", "index").stdout.trim());
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
const ENV = {
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off"
};

const TOOLS = {
  "tools/setup-ok.js": [
    'const fs = require("fs");',
    'fs.mkdirSync("deps", { recursive: true });',
    'fs.writeFileSync("deps/marker.txt", "ok\\n");',
    'fs.appendFileSync("setup-count.txt", Date.now() + "\\n");',
    'console.log("token=" + (process.env.FOO_TOKEN ?? "unset"));',
    ""
  ].join("\n"),
  "tools/check.js": 'process.exit(require("fs").existsSync("deps/marker.txt") ? 0 : 1);\n',
  "tools/fail.js": 'console.log("setup output " + (process.argv[2] ?? "")); process.exit(3);\n',
  "tools/sleep.js": [
    'const { spawn } = require("child_process");',
    'const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600000)"], { stdio: "ignore", windowsHide: true });',
    'require("fs").writeFileSync("sleeper.pid", String(c.pid));',
    "setTimeout(() => {}, 600000);",
    ""
  ].join("\n")
};

function seedRepo(cwd, extra = {}) {
  fs.mkdirSync(cwd, { recursive: true });
  const files = { "README.md": "fixture\n", ".gitignore": "ignored.log\n", ...TOOLS, ...extra };
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), body);
  }
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "config", "core.autocrlf", "false");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function cleanupTree(repo, wt) {
  if (!wt) return;
  git(repo, "worktree", "remove", "--force", wt.path);
  git(repo, "branch", "-D", wt.branch);
}

/** Every model request the server saw (a failed setup/carry must leave this at zero). */
const agentRequests = (seen) => seen.filter((s) => /chat\/completions/.test(s.url ?? ""));

// ---- options ----------------------------------------------------------------------------------------------------

test("resolveWorktreeSetupOptions: refusals for every blank / repeated / flag-shaped / out-of-range value; defaults", () => {
  const ok = { write: true, worktree: true };
  assert.deepEqual(resolveWorktreeSetupOptions({}, ok), { setup: null, setupTimeoutMs: null, carry: false });
  assert.deepEqual(resolveWorktreeSetupOptions({ setup: ["npm ci"] }, ok), { setup: "npm ci", setupTimeoutMs: SETUP_TIMEOUT_DEFAULT_MS, carry: false });
  assert.equal(SETUP_TIMEOUT_DEFAULT_MS, 600000);
  assert.deepEqual(resolveWorktreeSetupOptions({ setup: ["x"], "setup-timeout-ms": ["1000"], carry: true }, ok), { setup: "x", setupTimeoutMs: 1000, carry: true });
  assert.deepEqual(resolveWorktreeSetupOptions({ carry: true }, ok), { setup: null, setupTimeoutMs: null, carry: true }, "a repeated --carry is still --carry");
  assert.deepEqual(resolveWorktreeSetupOptions({ carry: false }, { write: false, worktree: false }), { setup: null, setupTimeoutMs: null, carry: false }, "--carry=false asks for nothing");
  const refuse = (opts, ctx, re) => assert.throws(() => resolveWorktreeSetupOptions(opts, ctx), re);
  refuse({ setup: ["x"] }, { write: true, worktree: false }, /^Error: --setup and --carry only apply to a write run in a worktree \(add --write --worktree\)\.$/);
  refuse({ carry: true }, { write: false, worktree: true }, /only apply to a write run in a worktree/);
  refuse({ "setup-timeout-ms": ["5000"] }, { write: false, worktree: false }, /only apply to a write run in a worktree/);
  refuse({ setup: ["a", "b"] }, ok, /--setup was given more than once - pass one command/);
  refuse({ setup: ["   "] }, ok, /--setup needs a non-empty command\./);
  refuse({ setup: [""] }, ok, /--setup needs a non-empty command\./);
  refuse({ setup: ["--carry"] }, ok, /--setup needs a command, not the flag "--carry"\./);
  refuse({ "setup-timeout-ms": ["5000"] }, ok, /--setup-timeout-ms only applies with --setup\./);
  refuse({ setup: ["x"], "setup-timeout-ms": ["5000", "6000"] }, ok, /--setup-timeout-ms was given more than once\./);
  for (const bad of ["-5", "0", "999", "3600001", "99999999999", "1e4", "12.5", "", "abc"]) {
    refuse({ setup: ["x"], "setup-timeout-ms": [bad] }, ok, new RegExp(`--setup-timeout-ms must be a whole number of milliseconds from 1000 to 3600000 \\(got "${bad.replace(/[.]/g, "\\.")}"\\)`));
  }
  assert.equal(resolveWorktreeSetupOptions({ setup: ["x"], "setup-timeout-ms": ["3600000"] }, ok).setupTimeoutMs, 3600000);
});

test("anchoredRunDeadline: the clock is anchored where setup started; unchanged without setup; null without a clock", () => {
  assert.equal(anchoredRunDeadline(60_000, 1_000_000, 1_005_000), 1_060_000, "setup start + clock, not arming time + clock");
  assert.equal(anchoredRunDeadline(60_000, null, 1_005_000), 1_065_000);
  assert.equal(anchoredRunDeadline(0, 1_000_000, 1_005_000), null);
  assert.equal(anchoredRunDeadline(60_000, 2_000_000, 1_005_000), 1_065_000, "an anchor in the future is not trusted");
  const src = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(/const anchoredDeadline = anchoredRunDeadline\(runClock\.ms, preparedWorktree\?\.startedAt \?\? null, Date\.now\(\)\);/.test(src), "the run clock remains anchored at preparation start");
  // Round 2: and capped by the chain deadline armed before preparation.
  assert.ok(/const runDeadline = \(preparedWorktree \|\| request\.forkLease\) && chainDeadline != null \? Math\.min\(anchoredDeadline \?\? chainDeadline, chainDeadline\) : anchoredDeadline;/.test(src), "worktree and fork runs remain capped by the original chain deadline");
  const start = src.indexOf("async function executeTaskRun(request)");
  const wrapper = src.slice(start, src.indexOf("\nasync function ", start + 10));
  const scopedStart=src.indexOf("async function executeTaskRunScoped(request)");
  assert.ok(scopedStart>start,"workspace scope delegates to the budget wrapper");
  const scoped=src.slice(scopedStart,src.indexOf("\nasync function ",scopedStart+10));
  assert.match(wrapper,/withWorkspaceResolution\(request\?\.cwd\?\?process\.cwd\(\),\(\)=>executeTaskRunScoped\(request\)\)/);
  const bodyStart = src.indexOf("async function executeTaskRunBody(request)");
  assert.ok(bodyStart > scopedStart, "the budget wrapper delegates to the actual execution body");
  assert.match(scoped, /executeTaskRunBody\(request\)/);
  const runtimeScope=src.slice(bodyStart,src.indexOf("\nasync function ",bodyStart+10));
  assert.match(runtimeScope,/withCommandRuntimes\(\(\)=>executeTaskRunBoundBody\(request\)\)/);
  const boundStart=src.indexOf("async function executeTaskRunBoundBody(request)");
  assert.ok(boundStart>bodyStart,"runtime scope delegates to the bound execution body");
  const body = wrapper + scoped + runtimeScope + src.slice(boundStart, src.indexOf("\nasync function ", boundStart + 10));
  const prep = body.indexOf("await prepareTaskWorktree(");
  assert.ok(prep > body.indexOf("addTaskWorktree("), "preparation follows the tree");
  // A lazy transport definition does not dispatch. Exclude only that exact single definition;
  // retain offsets and inspect every real call, including invocations of the wrapper itself.
  const lazy = "const taskChat = options => roleJudgeContext ? judgeChatCompletion(roleJudgeContext, options) : streamChatCompletion(options);";
  assert.equal(body.split(lazy).length - 1, 1, "one recognized lazy transport definition");
  const dispatches = body.replace(lazy, " ".repeat(lazy.length));
  for (const later of ["streamChatCompletion(", "judgeChatCompletion(", "taskChat(", "runAgent(", "runGateChain(", "classifyTask(", "classifyTaskForTier("]) {
    let at = dispatches.indexOf(later);
    while (at !== -1) {
      assert.ok(at > prep, `${later} must come after the worktree preparation`);
      at = dispatches.indexOf(later, at + later.length);
    }
  }
  assert.doesNotMatch(body, /removeWorktree\(/, "a failed setup keeps the tree");
});

test("CLI: every refusal happens before a job and before any model request", async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    await withModelServer(() => textEvents("unused"), async (base, seen) => {
      const env = childEnv(ws, base, ENV);
      const cases = [
        [["task", "--write", "--setup", "node tools/setup-ok.js", "--cwd", cwd, "x"], /--setup and --carry only apply to a write run in a worktree/],
        [["task", "--worktree", "--carry", "--cwd", cwd, "x"], /--setup and --carry only apply to a write run in a worktree/],
        [["task", "--write", "--worktree", "--setup", " ", "--cwd", cwd, "x"], /--setup needs a non-empty command\./],
        [["task", "--write", "--worktree", "--setup", "a", "--setup", "b", "--cwd", cwd, "x"], /--setup was given more than once/],
        [["task", "--write", "--worktree", "--setup", "x", "--setup-timeout-ms", "-5", "--cwd", cwd, "x"], /--setup-timeout-ms must be a whole number of milliseconds from 1000 to 3600000 \(got "-5"\)/],
        [["task", "--write", "--worktree", "--setup", "x", "--setup-timeout-ms", "99999999999", "--cwd", cwd, "x"], /--setup-timeout-ms must be a whole number/],
        [["task", "--write", "--worktree", "--setup-timeout-ms", "5000", "--cwd", cwd, "x"], /--setup-timeout-ms only applies with --setup\./]
      ];
      const results = await Promise.all(cases.map(([args]) => runCompanion(args, { cwd, env, timeout: 120_000 })));
      results.forEach((r, i) => {
        assert.equal(r.timedOut, false);
        assert.notEqual(r.status, 0, `case ${i} must fail`);
        assert.match(`${r.stdout}\n${r.stderr}`, cases[i][1], `case ${i}`);
      });
      assert.equal(agentRequests(seen).length, 0, "no provider request for a refused argument");
      assert.equal(git(cwd, "worktree", "list", "--porcelain").stdout.split("\n").filter((l) => l.startsWith("worktree ")).length, 1, "no worktree was created");
    });
  });
});

// ---- carry ------------------------------------------------------------------------------------------------------

test("carry: staged + unstaged + new (spaced name) + binary + deletion + rename arrive exactly; engine state, node_modules and secrets are skipped; the caller is byte-for-byte unchanged", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd, { "a.txt": "a1\n", "b.txt": "b1\n", "del.txt": "gone\n", "ren-old.txt": "rename me\n".repeat(20), "bin.dat": Buffer.from([0, 1, 2, 3, 255]) });
    fs.writeFileSync(path.join(cwd, "a.txt"), "a2 staged\n");
    git(cwd, "add", "a.txt");
    fs.writeFileSync(path.join(cwd, "a.txt"), "a3 staged then edited\n");
    fs.writeFileSync(path.join(cwd, "b.txt"), "b2 unstaged\n");
    fs.writeFileSync(path.join(cwd, "new file.txt"), "brand new\n");
    fs.writeFileSync(path.join(cwd, "new.bin"), crypto.randomBytes(4096));
    fs.writeFileSync(path.join(cwd, "bin.dat"), Buffer.from([9, 8, 7, 0, 0, 1]));
    fs.rmSync(path.join(cwd, "del.txt"));
    git(cwd, "mv", "ren-old.txt", "ren-new.txt");
    fs.mkdirSync(path.join(cwd, "node_modules", "dep"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
    fs.mkdirSync(path.join(cwd, ".reckon"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".reckon", "state.json"), "{}\n");
    fs.writeFileSync(path.join(cwd, ".env"), "API_TOKEN=xyz\n");
    fs.writeFileSync(path.join(cwd, "ignored.log"), "ignored\n");
    const before = { index: sha(indexPath(cwd)), head: git(cwd, "rev-parse", "HEAD").stdout, status: git(cwd, "status", "--porcelain=v2", "--untracked-files=all").stdout, diffCached: git(cwd, "diff", "--cached", "--binary").stdout };
    const callerFiles = ["a.txt", "b.txt", "new file.txt", "new.bin", "bin.dat", "ren-new.txt"].map((f) => [f, sha(path.join(cwd, f))]);
    const wt = addTaskWorktree(cwd, "carry-exact", { tmpRoot: path.join(ws, "tmp dir") });
    const lines = [];
    try {
      const prepared = await prepareTaskWorktree({ worktree: wt, callerRoot: cwd, carry: true, onProgress: (p) => lines.push(p.message) });
      for (const [f, digest] of callerFiles) assert.equal(sha(path.join(wt.path, f)), digest, `${f} arrived byte-exact`);
      assert.equal(fs.existsSync(path.join(wt.path, "del.txt")), false, "the deletion is carried");
      assert.equal(fs.existsSync(path.join(wt.path, "ren-old.txt")), false, "the rename's source is gone");
      for (const skipped of ["node_modules", ".reckon", ".env", "ignored.log"]) assert.equal(fs.existsSync(path.join(wt.path, skipped)), false, `${skipped} not carried`);
      const out = lines.join("\n");
      assert.match(out, /^carry: 8 carried, 3 skipped, 0 refused \(base [0-9a-f]{7}\)$/m, out);
      assert.match(out, /^ {2}skipped node_modules\/dep\/index\.js \(a dependency or generated directory\)$/m);
      assert.match(out, /^ {2}skipped \.reckon\/state\.json \(engine state\)$/m);
      assert.match(out, /^ {2}skipped \.env \(a secret-shaped file\)$/m);
      assert.match(out, /^ {2}carried del\.txt \(deleted\)$/m);
      assert.match(out, /^ {2}carried new file\.txt$/m);
      assert.match(out, /^ {2}carried ren-old\.txt \(deleted\)$/m, "a rename is its deletion plus its addition");
      assert.equal(prepared.manifest.entries.filter((e) => e.action === "carried").length, 8);
      // The caller: index BYTES, HEAD, status and staged diff exactly as before; its files untouched.
      assert.equal(sha(indexPath(cwd)), before.index, "the caller's index file is byte-identical");
      assert.equal(git(cwd, "rev-parse", "HEAD").stdout, before.head);
      assert.equal(git(cwd, "status", "--porcelain=v2", "--untracked-files=all").stdout, before.status);
      assert.equal(git(cwd, "diff", "--cached", "--binary").stdout, before.diffCached, "the staged part is still staged, nothing more");
      for (const [f, digest] of callerFiles) assert.equal(sha(path.join(cwd, f)), digest);
      // The worktree's own index stays at its base: the carried work is uncommitted there too.
      assert.equal(git(wt.path, "diff", "--cached", "--name-only").stdout.trim(), "");
    } finally {
      cleanupTree(cwd, wt);
    }
  });
});

test("carry: a junction / symlink pointing outside the workspace is refused by name and no setup runs", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const outside = path.join(ws, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.txt"), "outside the workspace\n");
    fs.symlinkSync(outside, path.join(cwd, "linkdir"), process.platform === "win32" ? "junction" : "dir");
    const wt = addTaskWorktree(cwd, "carry-junction", { tmpRoot: path.join(ws, "tmp") });
    try {
      await assert.rejects(
        prepareTaskWorktree({ worktree: wt, callerRoot: cwd, carry: true, setup: "node tools/setup-ok.js" }),
        (e) => e instanceof WorktreeSetupError && /^carry failed: refused linkdir\S* \(a symlink or junction pointing outside the workspace\) - setup and the model were not started; the worktree .+ \(branch reckon\/carry-junction\) is kept\.$/.test(e.message) || assert.fail(e.message)
      );
      assert.equal(fs.existsSync(path.join(wt.path, "deps", "marker.txt")), false, "a failed carry starts no setup");
      assert.equal(fs.existsSync(path.join(wt.path, "linkdir")), false);
      assert.equal(fs.existsSync(wt.path), true, "the tree is kept");
    } finally {
      cleanupTree(cwd, wt);
    }
  });
});

test("carry: a moved HEAD and a conflicting patch fail by name; nothing is reported as carried", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd, { "a.txt": "a1\n" });
    const wt = addTaskWorktree(cwd, "carry-moved", { tmpRoot: path.join(ws, "tmp") });
    const lines = [];
    try {
      fs.writeFileSync(path.join(cwd, "b.txt"), "b\n");
      git(cwd, "add", "b.txt");
      git(cwd, "commit", "-m", "moved");
      fs.writeFileSync(path.join(cwd, "a.txt"), "a2\n");
      await assert.rejects(
        prepareTaskWorktree({ worktree: wt, callerRoot: cwd, carry: true, onProgress: (p) => lines.push(p.message) }),
        /^WorktreeSetupError: carry failed: HEAD moved from [0-9a-f]{7} to [0-9a-f]{7} since the snapshot - not applied onto a newer HEAD - setup and the model were not started/
      );
      assert.equal(fs.readFileSync(path.join(wt.path, "a.txt"), "utf8"), "a1\n", "nothing was applied");
      assert.doesNotMatch(lines.join("\n"), /^carry: /m, "no manifest claims a transfer");
    } finally {
      cleanupTree(cwd, wt);
    }
    // A conflicting patch: the snapshot is real, the patch file is then replaced by one whose context does not match.
    const scratch = path.join(ws, "scratch");
    const wt2 = addTaskWorktree(cwd, "carry-conflict", { tmpRoot: path.join(ws, "tmp") });
    try {
      const snap = snapshotCarry({ callerRoot: cwd, tmpDir: scratch });
      fs.writeFileSync(snap.patchFile, "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-not the content\n+x\n");
      assert.throws(() => applyCarry(snap, wt2), /^Error: conflict applying the snapshot: /);
      assert.equal(fs.readFileSync(path.join(wt2.path, "a.txt"), "utf8"), "a1\n");
    } finally {
      cleanupTree(cwd, wt2);
    }
  });
});

test("carry: over the file / byte bounds fails instead of truncating; an oversized file is refused by name", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    fs.writeFileSync(path.join(cwd, "one.txt"), "1\n");
    fs.writeFileSync(path.join(cwd, "two.txt"), "2\n".repeat(50));
    const before = sha(indexPath(cwd));
    assert.throws(() => snapshotCarry({ callerRoot: cwd, tmpDir: path.join(ws, "s1"), maxFiles: 1 }), /^Error: the snapshot has 2 files, over the bound of 1$/);
    assert.throws(() => snapshotCarry({ callerRoot: cwd, tmpDir: path.join(ws, "s2"), maxBytes: 10 }), /^Error: the snapshot has \d+ bytes, over the bound of 10$/);
    assert.throws(() => snapshotCarry({ callerRoot: cwd, tmpDir: path.join(ws, "s3"), maxFileBytes: 20 }), /^Error: refused two\.txt \(larger than 20 bytes\)$/);
    assert.equal(sha(indexPath(cwd)), before, "a refused snapshot leaves the caller's index as it was");
  });
});

// ---- setup ------------------------------------------------------------------------------------------------------

test("setup: runs once in the tree with a stripped env; a second preparation of the same tree does not rerun it", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const wt = addTaskWorktree(cwd, "setup-once", { tmpRoot: path.join(ws, "tmp dir") });
    const lines = [];
    try {
      const env = { ...process.env, FOO_TOKEN: "abcdefghijklmnop12345" };
      const first = await prepareTaskWorktree({ worktree: wt, callerRoot: cwd, setup: "node tools/setup-ok.js", setupTimeoutMs: 60_000, env, onProgress: (p) => lines.push(p.message) });
      assert.equal(first.setup.ok, true);
      assert.match(lines.join("\n"), /^setup: running "node tools\/setup-ok\.js" in .+ \(timeout 60000 ms\)$/m);
      assert.match(lines.join("\n"), /^setup: ok \(exit 0, \d+ ms\)$/m);
      assert.match(first.setup.output, /token=unset/, "secret-shaped variables never reach the setup");
      assert.equal(fs.existsSync(path.join(wt.path, "deps", "marker.txt")), true);
      assert.equal(fs.existsSync(path.join(cwd, "deps")), false, "the caller's tree is not the setup's");
      const second = await prepareTaskWorktree({ worktree: wt, callerRoot: cwd, setup: "node tools/setup-ok.js", env, onProgress: (p) => lines.push(p.message) });
      assert.equal(second.setup.kind, "skipped");
      assert.match(lines.join("\n"), /^setup: already ran in this worktree \(exit 0\) - not rerun$/m);
      assert.equal(fs.readFileSync(path.join(wt.path, "setup-count.txt"), "utf8").trim().split("\n").length, 1, "setup ran exactly once");
      assert.equal(git(wt.path, "status", "--porcelain").stdout.includes("reckon-setup"), false, "the marker is not in the working tree");
    } finally {
      cleanupTree(cwd, wt);
    }
  });
});

test("setup: non-zero exit, policy refusal, timeout and cancellation are named failures; output redacted; the tree is kept; the child tree is killed; no listener is left", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const trees = [];
    const tree = (id) => {
      const wt = addTaskWorktree(cwd, id, { tmpRoot: path.join(ws, "tmp") });
      trees.push(wt);
      return wt;
    };
    const listeners = () => ["SIGINT", "SIGTERM"].map((s) => process.listenerCount(s)).join(",");
    const baseline = listeners();
    try {
      const secret = "abcdefghijklmnop12345";
      const env = { ...process.env, FOO_TOKEN: secret };
      const a = tree("setup-exit");
      await assert.rejects(prepareTaskWorktree({ worktree: a, callerRoot: cwd, setup: `node tools/fail.js ${secret}`, env }), (e) => {
        assert.ok(e instanceof WorktreeSetupError);
        assert.match(e.message, /^setup failed \(exit 3\) after \d+ ms in worktree .+ \(branch reckon\/setup-exit\) - the model was not started; the worktree is kept\.\n/);
        assert.match(e.message, /setup output \*{3}REDACTED\*{3}/, "the setup's output is redacted");
        assert.doesNotMatch(e.message, new RegExp(secret));
        return true;
      });
      assert.equal(fs.existsSync(a.path), true);
      const b = tree("setup-policy");
      // /tmp is explicitly an allowed scratch target. Use an absent root-level
      // path so this is outside the workspace on both POSIX and Windows.
      const outside = path.join(path.parse(cwd).root, "reckon-blocked-eng4-" + path.basename(ws));
      assert.equal(fs.existsSync(outside), false, "the refusal fixture must never name existing data");
      await assert.rejects(prepareTaskWorktree({ worktree: b, callerRoot: cwd, setup: `rm -rf "${outside.replaceAll("\\", "/")}"`, env }), /^WorktreeSetupError: setup refused by the command policy \(.+\) in worktree .+ - the model was not started; the worktree is kept\./s);
      const c = tree("setup-timeout");
      await assert.rejects(prepareTaskWorktree({ worktree: c, callerRoot: cwd, setup: "node tools/sleep.js", setupTimeoutMs: 1500, env }), /^WorktreeSetupError: setup timed out after 1500 ms in worktree .+ \(branch reckon\/setup-timeout\) - the model was not started; the worktree is kept\./);
      const pid1 = Number(fs.readFileSync(path.join(c.path, "sleeper.pid"), "utf8"));
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(alive(pid1), false, "the setup's own grandchild was killed with its tree");
      const d = tree("setup-cancel");
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 1500);
      await assert.rejects(prepareTaskWorktree({ worktree: d, callerRoot: cwd, setup: "node tools/sleep.js", setupTimeoutMs: 120_000, env, signal: controller.signal }), /^WorktreeSetupError: setup cancelled after \d+ ms in worktree .+ - the model was not started; the worktree is kept\./);
      const pid2 = Number(fs.readFileSync(path.join(d.path, "sleeper.pid"), "utf8"));
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(alive(pid2), false, "cancellation killed the setup's tree");
      assert.equal(listeners(), baseline, "no SIGINT/SIGTERM listener outlives the setup");
    } finally {
      for (const wt of trees) cleanupTree(cwd, wt);
    }
  });
});

// ---- end to end (local model server) ----------------------------------------------------------------------------

function finishAfterWrite() {
  let calls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    calls += 1;
    if (calls === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "feature.js", content: "export const f = 1;\n" }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Wrote feature.js." }) }]);
  };
}

const treeFrom = (out) => {
  const m = out.match(/in worktree (.+?) \(branch (reckon\/[^)]+)\)/) ?? out.match(/worktree (.+?) \(branch (reckon\/[^,]+), base/);
  return m ? { path: m[1], branch: m[2] } : null;
};

test("e2e: --setup creates the dependency the gate needs, runs once and before the first model request (path with spaces)", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const tmp = path.join(ws, "tmp dir");
    fs.mkdirSync(tmp, { recursive: true });
    let firstRequestAt = null;
    const answer = finishAfterWrite();
    let wt = null;
    try {
      await withModelServer((body) => {
        firstRequestAt ??= Date.now();
        return answer(body);
      }, async (base, seen) => {
        const r = await runCompanion(["task", "--write", "--worktree", "--setup", "node tools/setup-ok.js", "--until", "node tools/check.js", "--max-iterations", "6", "--cwd", cwd, "add feature.js"], { cwd, env: childEnv(ws, base, { ...ENV, TEMP: tmp, TMP: tmp, TMPDIR: tmp }), timeout: 300_000 });
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(r.timedOut, false);
        wt = treeFrom(out);
        assert.ok(wt, out);
        assert.ok(wt.path.startsWith(tmp), "the tree lives under the spaced temp directory");
        assert.match(out, /setup: ok \(exit 0, \d+ ms\)/);
        const count = fs.readFileSync(path.join(wt.path, "setup-count.txt"), "utf8").trim().split("\n");
        assert.equal(count.length, 1, "setup counted once");
        assert.ok(agentRequests(seen).length > 0);
        assert.ok(Number(count[0]) <= firstRequestAt, "setup finished before the first provider request");
        assert.equal(r.status, 0, out);
        assert.equal(fs.existsSync(path.join(wt.path, "deps", "marker.txt")), true);
        assert.equal(fs.existsSync(path.join(cwd, "deps")), false);
      });
    } finally {
      if (wt) cleanupTree(cwd, wt);
    }
  });
});

test("e2e: a failing setup (with --tier auto and the meaning classifier on) spends zero requests, exits non-zero and keeps the named tree; a timeout likewise", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const kept = [];
    try {
      await withModelServer(() => textEvents("{}"), async (base, seen) => {
        const env = childEnv(ws, base, { ...ENV, RECKON_SEMANTIC_CLASSIFY: "1" });
        const r = await runCompanion(["task", "--write", "--worktree", "--tier", "auto", "--setup", "node tools/fail.js", "--cwd", cwd, "fix the bug"], { cwd, env, timeout: 300_000 });
        const out = `${r.stdout}\n${r.stderr}`;
        assert.notEqual(r.status, 0, out);
        assert.match(out, /setup failed \(exit 3\) after \d+ ms in worktree .+ \(branch reckon\/[^)]+\) - the model was not started; the worktree is kept\./);
        const wt = treeFrom(out);
        kept.push(wt);
        assert.equal(fs.existsSync(wt.path), true, "the deliverable tree is kept");
        assert.match(git(cwd, "branch", "--list", wt.branch).stdout, /reckon\//);
        assert.equal(agentRequests(seen).length, 0, `no classifier, planner or agent request; saw ${seen.length}`);
        const t = await runCompanion(["task", "--write", "--worktree", "--setup", "node tools/sleep.js", "--setup-timeout-ms", "1500", "--cwd", cwd, "fix the bug"], { cwd, env, timeout: 300_000 });
        const tout = `${t.stdout}\n${t.stderr}`;
        assert.notEqual(t.status, 0, tout);
        assert.match(tout, /setup timed out after 1500 ms in worktree/);
        const wt2 = treeFrom(tout);
        kept.push(wt2);
        await new Promise((res) => setTimeout(res, 500));
        assert.equal(alive(Number(fs.readFileSync(path.join(wt2.path, "sleeper.pid"), "utf8"))), false, "the timed-out setup's tree is gone");
        assert.equal(agentRequests(seen).length, 0);
      });
    } finally {
      for (const wt of kept) if (wt) cleanupTree(cwd, wt);
    }
  });
});

test("e2e: --carry + --setup from a monorepo package: the edit is carried, setup runs in the package's directory and sees it; background run too", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    // The setup proves it SEES the carried edit: it copies src.js into its marker.
    seedRepo(cwd, { "packages/app/src.js": "export const v = 1;\n", "tools/setup-sees.js": 'const fs = require("fs"); fs.mkdirSync("deps", { recursive: true }); fs.writeFileSync("deps/marker.txt", fs.readFileSync("src.js", "utf8"));\n' });
    const pkg = path.join(cwd, "packages", "app");
    fs.writeFileSync(path.join(pkg, "src.js"), "export const v = 2;\n");
    fs.writeFileSync(path.join(pkg, "added.js"), "export const added = true;\n");
    const tmp = path.join(ws, "tmp dir");
    fs.mkdirSync(tmp, { recursive: true });
    const before = sha(indexPath(cwd));
    const kept = [];
    try {
      await withModelServer(() => toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "nothing to do" }) }]), async (base) => {
        const env = childEnv(ws, base, { ...ENV, TEMP: tmp, TMP: tmp, TMPDIR: tmp });
        const r = await runCompanion(["task", "--write", "--worktree", "--carry", "--setup", "node ../../tools/setup-sees.js", "--max-iterations", "3", "--cwd", pkg, "check"], { cwd: pkg, env, timeout: 300_000 });
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(r.timedOut, false);
        assert.match(out, /carry: 2 carried, 0 skipped, 0 refused \(base [0-9a-f]{7}\)/, out);
        assert.doesNotMatch(out, /does not carry them/, "with --carry the omission warning would be false");
        const wt = treeFrom(out);
        kept.push(wt);
        assert.equal(fs.readFileSync(path.join(wt.path, "packages", "app", "deps", "marker.txt"), "utf8"), "export const v = 2;\n", "setup ran in the package dir and saw the carried edit");
        assert.equal(fs.existsSync(path.join(wt.path, "packages", "app", "added.js")), true);
        assert.equal(sha(indexPath(cwd)), before, "the caller's index is unchanged");
        // Background: the stored request carries the typed fields into the worker.
        const launch = await runCompanion(["task", "--write", "--worktree", "--background", "--json", "--carry", "--setup", "node ../../tools/setup-sees.js", "--max-iterations", "3", "--cwd", pkg, "check again"], { cwd: pkg, env, timeout: 120_000 });
        assert.equal(launch.status, 0, launch.stderr);
        const payload = JSON.parse(launch.stdout);
        const id = payload.jobId ?? payload.job?.id ?? payload.id;
        assert.ok(id, launch.stdout);
        const w = await runCompanion(["status", id, "--wait", "--timeout-ms", "240000", "--json", "--cwd", pkg], { cwd: pkg, env, timeout: 300_000 });
        const log = `${w.stdout}\n${w.stderr}`;
        const job = JSON.parse(w.stdout).job ?? {};
        const logText = job.logFile && fs.existsSync(job.logFile) ? fs.readFileSync(job.logFile, "utf8") : log;
        assert.match(logText, /carry: 2 carried/, logText);
        assert.match(logText, /setup: ok \(exit 0, \d+ ms\)/);
        const wtb = treeFrom(logText);
        kept.push(wtb);
        assert.equal(fs.readFileSync(path.join(wtb.path, "packages", "app", "deps", "marker.txt"), "utf8"), "export const v = 2;\n");
      });
    } finally {
      for (const wt of kept) if (wt) cleanupTree(cwd, wt);
    }
  });
});
// ---- round 2 (lead review): stale source, destination conflict, success marker, chain deadline, resume, deferred tier ----

import { recheckCarrySource, validateCarryDestination, evaluateSetupMarker } from "../scripts/lib/worktree-setup.mjs";
import { chooseTierDetailed, TIERS } from "../scripts/lib/tiers.mjs";

function detachedTree(repo, dir) {
  const head = git(repo, "rev-parse", "HEAD").stdout.trim();
  assert.equal(git(repo, "worktree", "add", "--detach", dir, head).status, 0);
  return { path: dir, branch: "fixture", base: head };
}

test("round 2 carry: same porcelain status with newer bytes is refused at application; CRLF (autocrlf) and binary edits still carry", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd, { "a.txt": "base\n", "crlf.txt": "one\n", "bin.dat": Buffer.from([0, 1, 2, 3]) });
    const wt = detachedTree(cwd, path.join(ws, "tree"));
    fs.writeFileSync(path.join(cwd, "a.txt"), "snapshot\n");
    const idx = sha(indexPath(cwd));
    const snap = snapshotCarry({ callerRoot: cwd, tmpDir: path.join(ws, "snap1") });
    fs.writeFileSync(path.join(cwd, "a.txt"), "newer edits\n");
    assert.throws(() => applyCarry(snap, wt), /the working copy changed after the snapshot \(a\.txt\)/);
    assert.equal(fs.readFileSync(path.join(wt.path, "a.txt"), "utf8"), "base\n", "nothing was applied");
    assert.equal(sha(indexPath(cwd)), idx, "the caller's index bytes are unchanged");
    assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8"), "newer edits\n", "the caller's bytes are unchanged");
    // Opposite control: CRLF content under core.autocrlf=true and a binary edit are compared the way git stages them.
    git(cwd, "checkout", "--", "a.txt");
    git(cwd, "config", "core.autocrlf", "true");
    fs.writeFileSync(path.join(cwd, "crlf.txt"), "one\r\ntwo\r\n");
    fs.writeFileSync(path.join(cwd, "bin.dat"), Buffer.from([0, 255, 0, 254, 13, 10]));
    const snap2 = snapshotCarry({ callerRoot: cwd, tmpDir: path.join(ws, "snap2") });
    assert.equal(recheckCarrySource(snap2), true);
    assert.deepEqual(applyCarry(snap2, wt), { applied: 2 });
    assert.deepEqual(fs.readFileSync(path.join(wt.path, "bin.dat")), Buffer.from([0, 255, 0, 254, 13, 10]));
  });
});

test("round 2 carry: a destination edit is refused and preserved; another repository's tree and the caller's own tree are refused", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd, { "a.txt": "base\n" });
    const wt = detachedTree(cwd, path.join(ws, "tree"));
    fs.writeFileSync(path.join(cwd, "a.txt"), "carried edit\n");
    const snap = snapshotCarry({ callerRoot: cwd, tmpDir: path.join(ws, "snap") });
    fs.writeFileSync(path.join(wt.path, "a.txt"), "destination concurrent edit\n");
    assert.throws(() => applyCarry(snap, wt), /the worktree has its own changes at a\.txt - not overwritten/);
    assert.equal(fs.readFileSync(path.join(wt.path, "a.txt"), "utf8"), "destination concurrent edit\n");
    assert.throws(() => validateCarryDestination(snap, { path: cwd, base: wt.base }), /the caller's own working tree/);
    const other = path.join(ws, "other");
    seedRepo(other, { "a.txt": "base\n" });
    assert.throws(() => validateCarryDestination(snap, { path: other, base: wt.base }), /another repository|not at the snapshot base/);
    // Opposite control: once the destination is back at its base content the same snapshot applies.
    fs.writeFileSync(path.join(wt.path, "a.txt"), "base\n");
    assert.deepEqual(applyCarry(snap, wt), { applied: 1 });
    assert.equal(fs.readFileSync(path.join(wt.path, "a.txt"), "utf8"), "carried edit\n");
  });
});

test("round 2 setup marker: failed, corrupt, foreign, other-base and other-command markers never count as success; a matching one skips", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const wt = detachedTree(cwd, path.join(ws, "tree"));
    const marker = path.resolve(wt.path, git(wt.path, "rev-parse", "--git-path", "reckon-setup.json").stdout.trim());
    const secretCmd = "node tools/setup-ok.js SECRET_TOKEN_VALUE";
    const run = async (command = secretCmd) => {
      const lines = [];
      await prepareTaskWorktree({ worktree: wt, callerRoot: cwd, setup: command, setupTimeoutMs: 30_000, onProgress: (p) => lines.push(p.message) });
      return lines.join("\n");
    };
    const count = () => (fs.existsSync(path.join(wt.path, "setup-count.txt")) ? fs.readFileSync(path.join(wt.path, "setup-count.txt"), "utf8").trim().split("\n").length : 0);
    fs.writeFileSync(marker, JSON.stringify({ exit: 3, command: "failed setup" }));
    let out = await run();
    assert.match(out, /not evidence of a successful setup here \(the marker records a failed setup \(exit 3\)\) - running setup/);
    assert.equal(count(), 1);
    assert.match(await run(), /already ran in this worktree \(exit 0\) - not rerun/, "the marker this setup wrote authorizes the skip");
    assert.equal(count(), 1, "same tree, same command: once");
    out = await run("node tools/setup-ok.js OTHER");
    assert.match(out, /a different setup command was requested than the one recorded/);
    assert.equal(count(), 2, "a different command is run, not silently skipped");
    for (const [bad, why] of [["{not json", /not valid JSON/], [JSON.stringify({ version: 2, exit: 0, commandSha: "x", worktree: path.join(ws, "elsewhere"), base: wt.base }), /another worktree/]]) {
      fs.writeFileSync(marker, bad);
      out = await run();
      assert.match(out, why);
      assert.doesNotMatch(out.split("\n").filter((l) => /not evidence/.test(l)).join("\n"), /SECRET_TOKEN_VALUE/, "the reason never carries the command");
    }
    const good = JSON.parse(fs.readFileSync(marker, "utf8"));
    assert.equal(evaluateSetupMarker(marker, { command: secretCmd, worktreePath: wt.path, base: wt.base }).ok, true);
    assert.match(evaluateSetupMarker(marker, { command: secretCmd, worktreePath: wt.path, base: "0".repeat(40) }).reason, /another base commit/);
    assert.equal(JSON.stringify(good).includes("SECRET_TOKEN_VALUE"), false, "the marker stores a digest, not the command");
  });
});

test("round 2 deadline: setup is capped by the time left on the chain clock; a spent clock starts nothing; an explicit shorter timeout stays; no clock keeps the explicit one", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const wt = detachedTree(cwd, path.join(ws, "tree"));
    const started = Date.now();
    await assert.rejects(
      prepareTaskWorktree({ worktree: wt, callerRoot: cwd, setup: "node tools/sleep.js", setupTimeoutMs: 120_000, deadlineAt: Date.now() + 2_000 }),
      /setup stopped at the whole-run time limit after \d+ ms in worktree .+ - the model was not started; the worktree is kept\./
    );
    assert.ok(Date.now() - started < 15_000, "bounded by the chain clock, not the 120 s setup timeout");
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(alive(Number(fs.readFileSync(path.join(wt.path, "sleeper.pid"), "utf8"))), false, "only the setup's own tree, killed");
    fs.rmSync(path.join(wt.path, "sleeper.pid"));
    await assert.rejects(prepareTaskWorktree({ worktree: wt, callerRoot: cwd, setup: "node tools/setup-ok.js", deadlineAt: Date.now() - 1 }), /whole-run time limit reached before setup/);
    assert.equal(fs.existsSync(path.join(wt.path, "setup-count.txt")), false, "a spent clock runs no setup");
    await assert.rejects(prepareTaskWorktree({ worktree: wt, callerRoot: cwd, setup: "node tools/sleep.js", setupTimeoutMs: 1_500, deadlineAt: Date.now() + 60_000 }), /setup timed out after 1500 ms/);
    await assert.rejects(prepareTaskWorktree({ worktree: wt, callerRoot: cwd, setup: "node tools/sleep.js", setupTimeoutMs: 1_500, deadlineAt: null }), /setup timed out after 1500 ms/);
    await new Promise((r) => setTimeout(r, 500));
  });
});

test("round 2 e2e: --worktree --resume with no previous worktree task is refused by name; no tree, no request", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    await withModelServer(() => textEvents("ok"), async (base, seen) => {
      const r = await runCompanion(["task", "--write", "--worktree", "--resume", "--setup", "node tools/setup-ok.js", "--cwd", cwd, "continue"], { cwd, env: childEnv(ws, base, ENV), timeout: 120_000 });
      const out = `${r.stdout}\n${r.stderr}`;
      assert.notEqual(r.status, 0, out);
      assert.match(out, /--worktree --resume: no previous task in this repository has a thread to continue/);
      assert.equal(agentRequests(seen).length, 0);
      assert.equal(git(cwd, "worktree", "list", "--porcelain").stdout.split("\n").filter((l) => l.startsWith("worktree ")).length, 1, "no tree allocated");
      const c = await runCompanion(["task", "--write", "--worktree", "--resume", "--carry", "--cwd", cwd, "continue"], { cwd, env: childEnv(ws, base, ENV), timeout: 120_000 });
      assert.match(`${c.stdout}\n${c.stderr}`, /--carry applies to a fresh worktree/);
    });
  });
});

test("round 2 e2e: background --worktree --resume continues the retained tree (setup once, one tree); background cancel during setup kills only its tree and spends nothing", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const tmp = path.join(ws, "tmp");
    fs.mkdirSync(tmp, { recursive: true });
    const env = (base) => childEnv(ws, base, { ...ENV, TEMP: tmp, TMP: tmp, TMPDIR: tmp });
    const trees = () => git(cwd, "worktree", "list", "--porcelain").stdout.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
    const answer = finishAfterWrite();
    await withModelServer(answer, async (base) => {
      const first = await runCompanion(["task", "--write", "--worktree", "--setup", "node tools/setup-ok.js", "--max-iterations", "3", "--cwd", cwd, "add feature.js"], { cwd, env: env(base), timeout: 240_000 });
      assert.equal(first.timedOut, false);
      const wt = treeFrom(`${first.stdout}\n${first.stderr}`);
      assert.ok(wt && fs.existsSync(path.join(wt.path, "feature.js")), first.stderr);
      const launch = await runCompanion(["task", "--write", "--worktree", "--background", "--json", "--resume", "--setup", "node tools/setup-ok.js", "--max-iterations", "3", "--cwd", cwd, "continue"], { cwd, env: env(base), timeout: 120_000 });
      assert.equal(launch.status, 0, launch.stderr);
      const id = JSON.parse(launch.stdout).jobId;
      const w = await runCompanion(["status", id, "--wait", "--timeout-ms", "200000", "--json", "--cwd", cwd], { cwd, env: env(base), timeout: 240_000 });
      const job = JSON.parse(w.stdout).job ?? {};
      const log = job.logFile && fs.existsSync(job.logFile) ? fs.readFileSync(job.logFile, "utf8") : w.stdout;
      assert.match(log, /Resuming in the retained worktree of task/, log);
      assert.match(log, /setup: already ran in this worktree \(exit 0\) - not rerun/);
      assert.doesNotMatch(log, /No previous DeepSeek task thread/);
      assert.equal(fs.readFileSync(path.join(wt.path, "setup-count.txt"), "utf8").trim().split("\n").length, 1, "setup once across run + resume");
      assert.equal(trees().length, 2, "one retained deliverable");
      assert.equal(fs.existsSync(path.join(wt.path, "feature.js")), true, "the first run's edit is still there");
    });
    await withModelServer(() => textEvents("ok"), async (base, seen) => {
      const launch = await runCompanion(["task", "--write", "--worktree", "--background", "--json", "--fresh", "--setup", "node tools/sleep.js", "--cwd", cwd, "fix the bug"], { cwd, env: env(base), timeout: 120_000 });
      assert.equal(launch.status, 0, launch.stderr);
      const id = JSON.parse(launch.stdout).jobId;
      let pidFile = null;
      for (let i = 0; i < 120 && !pidFile; i += 1) {
        await new Promise((r) => setTimeout(r, 500));
        pidFile = trees().map((p) => path.join(p, "sleeper.pid")).find((p) => fs.existsSync(p)) ?? null;
      }
      assert.ok(pidFile, "the background setup started");
      const sleeper = Number(fs.readFileSync(pidFile, "utf8"));
      assert.equal(alive(sleeper), true);
      const c = await runCompanion(["cancel", id, "--cwd", cwd], { cwd, env: env(base), timeout: 60_000 });
      assert.equal(c.status, 0, c.stderr);
      let dead = false;
      for (let i = 0; i < 40 && !dead; i += 1) {
        await new Promise((r) => setTimeout(r, 250));
        dead = !alive(sleeper);
      }
      assert.equal(dead, true, "the cancelled job's setup tree is gone");
      assert.equal(agentRequests(seen).length, 0, "nothing was dispatched");
      assert.equal(alive(process.pid), true);
    });
    for (const p of trees().slice(1)) git(cwd, "worktree", "remove", "--force", p);
  });
});

test("round 2 e2e: --tier auto with --setup is resolved by MEANING after setup (not keywords), once, with the setup marker in place before the first request", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const prompt = "check";
    assert.notEqual(chooseTierDetailed(prompt, null).tier, "quick", "the keyword router would pick another tier");
    let firstRequestAt = null;
    let classifierCalls = 0;
    let agentModel = null;
    let wt = null;
    try {
      await withModelServer((body) => {
        firstRequestAt ??= Date.now();
        const parsed = JSON.parse(body);
        if (!isAgentRequest(parsed)) {
          classifierCalls += 1;
          return textEvents('{"tier":"quick","method":null,"rigor":"low","size":"small"}');
        }
        agentModel ??= parsed.model;
        return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "checked" }) }]);
      }, async (base) => {
        const r = await runCompanion(["task", "--write", "--worktree", "--tier", "auto", "--setup", "node tools/setup-ok.js", "--max-iterations", "3", "--cwd", cwd, prompt], { cwd, env: childEnv(ws, base, { ...ENV, RECKON_SEMANTIC_CLASSIFY: "1" }), timeout: 240_000 });
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(r.timedOut, false);
        assert.match(out, /tier auto and --auto are resolved by meaning after setup/);
        assert.match(out, /tier quick \(auto, resolved after setup - chosen by meaning\)/, out);
        wt = treeFrom(out);
        const count = fs.readFileSync(path.join(wt.path, "setup-count.txt"), "utf8").trim().split("\n");
        assert.ok(Number(count[0]) <= firstRequestAt, "setup finished before the first provider request");
        assert.equal(classifierCalls, 1, "classified once - no second classification downstream");
        assert.match(String(agentModel), new RegExp(String(TIERS.quick.model)), `the agent ran on the quick tier's model, got ${agentModel}`);
      });
    } finally {
      if (wt) cleanupTree(cwd, wt);
    }
  });
});test("round 2 e2e: a declined deferred tier classification falls back to keywords with its bounded second call, and nothing downstream classifies again", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    let classifierCalls = 0;
    let wt = null;
    try {
      await withModelServer((body) => {
        const parsed = JSON.parse(body);
        if (!isAgentRequest(parsed)) {
          classifierCalls += 1;
          return textEvents("no answer");
        }
        return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "checked" }) }]);
      }, async (base) => {
        const r = await runCompanion(["task", "--write", "--worktree", "--tier", "auto", "--setup", "node tools/setup-ok.js", "--max-iterations", "3", "--cwd", cwd, "check"], { cwd, env: childEnv(ws, base, { ...ENV, RECKON_SEMANTIC_CLASSIFY: "1" }), timeout: 240_000 });
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(r.timedOut, false);
        assert.match(out, /resolved after setup - chosen by KEYWORDS: the meaning classifier declined the tier twice/, out);
        wt = treeFrom(out);
        assert.equal(classifierCalls, 2, "the tier's bounded two calls, and no third classification downstream");
      });
    } finally {
      if (wt) cleanupTree(cwd, wt);
    }
  });
});import { resolveWorktreeResume } from "../scripts/lib/worktree-resume.mjs";
import { listJobs, resolveJobFile, readJobFile, writeJobFile } from "../scripts/lib/state.mjs";

test("round 2 resume: the recorded worktree is validated - missing, unregistered, other-branch, caller-tree and outside-root metadata are refused by name", { skip: NO_GIT }, async () => {
  await withTempWorkspace(async (ws) => {
    const cwd = path.join(ws, "repo");
    seedRepo(cwd);
    const tmp = path.join(ws, "tmp");
    fs.mkdirSync(tmp, { recursive: true });
    await withModelServer(finishAfterWrite(), async (base) => {
      const r = await runCompanion(["task", "--write", "--worktree", "--max-iterations", "3", "--cwd", cwd, "add feature.js"], { cwd, env: childEnv(ws, base, { ...ENV, TEMP: tmp, TMP: tmp, TMPDIR: tmp }), timeout: 240_000 });
      assert.equal(r.timedOut, false);
    });
    const prev = process.env.CLAUDE_PLUGIN_DATA;
    process.env.CLAUDE_PLUGIN_DATA = path.join(ws, ".plugin-data");
    try {
      const root = path.join(tmp, "reckon-worktrees");
      const ok = resolveWorktreeResume({ callerRoot: cwd, repoRoot: cwd, worktreeRoot: root });
      assert.ok(ok.thread && fs.existsSync(path.join(ok.worktree.path, "feature.js")), "the valid recorded tree resolves with its thread");
      const job = listJobs(cwd).find((j) => j.id === ok.job.id);
      const file = resolveJobFile(cwd, job.id);
      const original = readJobFile(file);
      const tamper = (wt) => writeJobFile(cwd, job.id, { ...original, result: { ...original.result, worktree: { ...original.result.worktree, ...wt } } });
      const stray = path.join(root, "stray");
      fs.mkdirSync(stray, { recursive: true });
      for (const [wt, why] of [
        [{ path: path.join(root, "gone") }, /no longer exists/],
        [{ path: stray }, /not registered for this repository/],
        [{ branch: "reckon/other" }, /recorded the branch reckon\/other/],
        [{ path: cwd }, /the caller's own working tree/],
        [{ path: null }, /recorded no worktree/]
      ]) {
        tamper(wt);
        assert.throws(() => resolveWorktreeResume({ callerRoot: cwd, repoRoot: cwd, worktreeRoot: root }), why);
      }
      writeJobFile(cwd, job.id, original);
      assert.throws(() => resolveWorktreeResume({ callerRoot: cwd, repoRoot: cwd, worktreeRoot: path.join(ws, "elsewhere") }), /outside the task-worktree root/);
      git(cwd, "worktree", "remove", "--force", ok.worktree.path);
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
      else process.env.CLAUDE_PLUGIN_DATA = prev;
    }
  });
});
