// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.176.0 (field, project A phase 3 — `docs/feedback-executors-phase3.md` §4.3): Reckon wrote straight into the `cwd` it
// was handed, so it could not run beside another executor in one working copy — the lead built the worktrees by hand.
// `task --write --worktree` gives the run a tree of its own on a named branch (`reckon/<job-id>`), from HEAD, under the OS
// temp directory; the caller's working copy is never written, and nothing on the run's path removes the tree. Pinned at the
// git layer (addTaskWorktree) and end to end (the companion against a local model server).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { addTaskWorktree, describeTaskWorktree } from "../scripts/lib/git.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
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

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

/** A model that writes ONE distinct file, then finishes. */
function writeThenFinish(file) {
  let calls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    calls += 1;
    if (calls === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: file, content: `export const from = ${JSON.stringify(file)};\n` }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: `Wrote ${file}.` }) }]);
  };
}

test("addTaskWorktree: a named branch from HEAD under the temp directory; two jobs, two trees; the caller's tree is untouched", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const head = git(cwd, "rev-parse", "HEAD").stdout.trim();
    const a = addTaskWorktree(cwd, "task-aaa");
    const b = addTaskWorktree(cwd, "task-bbb");
    try {
      assert.notEqual(a.path, b.path);
      assert.equal(a.branch, "reckon/task-aaa");
      assert.equal(b.branch, "reckon/task-bbb");
      assert.equal(a.base, head);
      assert.ok(a.path.startsWith(path.join(os.tmpdir(), "reckon-worktrees")), a.path);
      assert.equal(fs.existsSync(path.join(a.path, "README.md")), true);
      assert.equal(git(a.path, "rev-parse", "--abbrev-ref", "HEAD").stdout.trim(), "reckon/task-aaa", "a named branch, not a detached HEAD");
      assert.equal(git(cwd, "status", "--porcelain").stdout.trim(), "", "the caller's working copy is clean");
      assert.match(describeTaskWorktree(a), new RegExp(`^🌿 worktree .+ \\(branch reckon/task-aaa, base ${head.slice(0, 7)}\\) — merge or remove it yourself$`));
      assert.equal(describeTaskWorktree(null), null);
    } finally {
      for (const wt of [a, b]) {
        git(cwd, "worktree", "remove", "--force", wt.path);
        git(cwd, "branch", "-D", wt.branch);
      }
    }
  });
});

test("task --worktree: two runs against one repository — two trees, each with its own edit, the caller's copy clean, both kept after the run", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const kept = [];
    try {
      for (const file of ["alpha.js", "beta.js"]) {
        await withModelServer(writeThenFinish(file), async (base) => {
          const r = await runCompanion(["task", "--write", "--worktree", "--max-iterations", "6", "--cwd", cwd, `add ${file}`], { cwd, env: childEnv(cwd, base, ENV), timeout: 300_000 });
          assert.equal(r.timedOut, false);
          const out = `${r.stdout}\n${r.stderr}`;
          const m = out.match(/🌿 worktree (.+?) \(branch (reckon\/[^,]+), base ([0-9a-f]{7})\) — merge or remove it yourself/);
          assert.ok(m, `the footer names the worktree; out=\n${out}`);
          kept.push({ path: m[1], branch: m[2], file });
        });
      }
      assert.equal(kept.length, 2);
      assert.notEqual(kept[0].path, kept[1].path, "two runs, two directories");
      assert.notEqual(kept[0].branch, kept[1].branch, "two runs, two branches");
      for (const wt of kept) {
        assert.equal(fs.existsSync(wt.path), true, "the worktree outlives the run");
        assert.equal(fs.existsSync(path.join(wt.path, wt.file)), true, "the run's edit is in its own tree");
        const other = kept.find((k) => k !== wt);
        assert.equal(fs.existsSync(path.join(wt.path, other.file)), false, "the other run's edit is not");
        assert.match(git(cwd, "branch", "--list", wt.branch).stdout, new RegExp(wt.branch.replace("/", "\\/")), "the branch exists");
      }
      assert.equal(fs.existsSync(path.join(cwd, "alpha.js")), false, "nothing was written in the caller's working copy");
      assert.equal(fs.existsSync(path.join(cwd, "beta.js")), false);
      // `.plugin-data/` is the test harness's own state directory (childEnv), not the run's writing.
      assert.equal(git(cwd, "status", "--porcelain").stdout.split("\n").filter((l) => l.trim() && !l.includes(".plugin-data")).join("\n"), "");
    } finally {
      for (const wt of kept) {
        git(cwd, "worktree", "remove", "--force", wt.path);
        git(cwd, "branch", "-D", wt.branch);
      }
    }
  });
});

test("task --worktree: refused before a job exists — outside a repository, and for a read-only run", async () => {
  await withTempWorkspace(async (cwd) => {
    await withModelServer(() => textEvents("unused"), async (base) => {
      const env = childEnv(cwd, base, { ...ENV, GIT_CEILING_DIRECTORIES: path.dirname(cwd) });
      const notRepo = await runCompanion(["task", "--write", "--worktree", "--cwd", cwd, "do it"], { cwd, env, timeout: 120_000 });
      assert.notEqual(notRepo.status, 0);
      assert.match(`${notRepo.stdout}\n${notRepo.stderr}`, /--worktree needs a git repository/);
      const readOnly = await runCompanion(["task", "--worktree", "--cwd", cwd, "do it"], { cwd, env, timeout: 120_000 });
      assert.notEqual(readOnly.status, 0);
      assert.match(`${readOnly.stdout}\n${readOnly.stderr}`, /--worktree only applies to a write run/);
    });
  });
});

test("the run's path never removes a task worktree — pinned in the source (kept for --resume and for the operator to merge)", () => {
  const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "..", "scripts", "reckon-companion.mjs"), "utf8");
  // Follow workspace, budget and task-owned runtime scopes; keep every no-removal pin.
  const fn = (name) => {
    const start = src.indexOf(`async function ${name}(request)`);
    assert.notEqual(start, -1, `${name} not found in reckon-companion.mjs`);
    const end = src.indexOf("\nasync function ", start + 10);
    return src.slice(start, end === -1 ? undefined : end);
  };
  const outer = fn("executeTaskRun");
  const scoped = fn("executeTaskRunScoped");
  const inner = fn("executeTaskRunBody");
  const bound = fn("executeTaskRunBoundBody");
  assert.match(outer, /withWorkspaceResolution\(request\?\.cwd\?\?process\.cwd\(\),\(\)=>executeTaskRunScoped\(request\)\)/, "executeTaskRun must enter the workspace scope");
  assert.match(scoped, /executeTaskRunBody\(request\)/, "the scoped budget wrapper must run the task through executeTaskRunBody");
  assert.match(inner, /withCommandRuntimes\(\(\)=>executeTaskRunBoundBody\(request\)\)/, "Maven bindings belong to this task");
  assert.match(bound, /addTaskWorktree\(/);
  for (const [name, body] of [["executeTaskRun", outer], ["executeTaskRunScoped", scoped], ["executeTaskRunBody", inner], ["executeTaskRunBoundBody", bound]]) {
    assert.doesNotMatch(body, /removeWorktree\(/, `${name} must not remove the task worktree`);
  }
});

// ENG-4 (worktree-setup): without --carry / --setup a --worktree run is exactly what v3.176.0 shipped - from HEAD, the
// caller's uncommitted edit is NOT carried and the run says so; nothing runs in the tree before the model.
test("task --worktree without --carry/--setup: the uncommitted edit stays behind, the omission is said, no setup line", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    fs.writeFileSync(path.join(cwd, "README.md"), "fixture\nuncommitted\n", "utf8");
    let kept = null;
    try {
      await withModelServer(writeThenFinish("gamma.js"), async (base) => {
        const r = await runCompanion(["task", "--write", "--worktree", "--max-iterations", "6", "--cwd", cwd, "add gamma.js"], { cwd, env: childEnv(cwd, base, ENV), timeout: 300_000 });
        assert.equal(r.timedOut, false);
        const out = `${r.stdout}\n${r.stderr}`;
        const m = out.match(/🌿 worktree (.+?) \(branch (reckon\/[^,]+), base ([0-9a-f]{7})\) — merge or remove it yourself/);
        assert.ok(m, out);
        kept = { path: m[1], branch: m[2] };
        assert.match(out, /a worktree starts from HEAD and does not carry them/);
        assert.doesNotMatch(out, /^(?:\[deepseek\] )?(?:carry|setup): /m, "no carry or setup without the flags");
        assert.equal(fs.readFileSync(path.join(kept.path, "README.md"), "utf8").replace(/\r\n/g, "\n"), "fixture\n", "the tree starts from HEAD");
        assert.equal(fs.readFileSync(path.join(cwd, "README.md"), "utf8"), "fixture\nuncommitted\n", "the caller's edit is untouched");
      });
    } finally {
      if (kept) {
        git(cwd, "worktree", "remove", "--force", kept.path);
        git(cwd, "branch", "-D", kept.branch);
      }
    }
  });
});
