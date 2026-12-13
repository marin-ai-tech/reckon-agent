// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.175.0 (field, project A — R7, the 2026-09-23 field feedback): `.reckon/spill`,
// `.reckon/compaction` and the memory landed in the project tree and the lead added `.reckon/` to `.gitignore` by
// hand. The engine's state is excluded from the operator's index on first use — one managed block in
// `.git/info/exclude`, only the paths git does not already ignore, idempotent, said once; the operator's own
// `.reckon/skills/`, `rules/`, `hooks/` are never excluded.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { ENGINE_STATE_PATHS, ENGINE_STATE_MARKER, ensureEngineStateExcluded, stripManagedBlock, managedPaths, describeEngineStateExclusion } from "../scripts/lib/engine-state-exclude.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });

function seedRepo(cwd, { gitignore = null } = {}) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  if (gitignore != null) fs.writeFileSync(path.join(cwd, ".gitignore"), gitignore, "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}
const excludeFile = (cwd) => path.join(cwd, ".git", "info", "exclude");

test("ensureEngineStateExcluded: the first call adds nine, the second adds nothing and leaves the file byte-identical", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const first = ensureEngineStateExcluded(cwd);
    assert.deepEqual(first.added, [...ENGINE_STATE_PATHS], "nine paths, in the fixed order");
    assert.equal(path.resolve(first.file), path.resolve(excludeFile(cwd)));
    const text = fs.readFileSync(excludeFile(cwd), "utf8");
    assert.ok(text.endsWith(`${ENGINE_STATE_MARKER}\n${ENGINE_STATE_PATHS.join("\n")}\n`), text);
    assert.deepEqual(managedPaths(text), [...ENGINE_STATE_PATHS]);
    assert.equal(describeEngineStateExclusion(first), "Engine state: 9 path(s) under .reckon/ added to .git/info/exclude (not committed — delete the block to track them)");
    const bytes = fs.readFileSync(excludeFile(cwd));
    const second = ensureEngineStateExcluded(cwd);
    assert.deepEqual(second.added, []);
    assert.equal(describeEngineStateExclusion(second), null, "nothing added, nothing said");
    assert.ok(fs.readFileSync(excludeFile(cwd)).equals(bytes), "the file is untouched — not even rewritten");
    // git agrees: every state path is ignored, and the operator's configuration is not.
    for (const p of ENGINE_STATE_PATHS) assert.equal(git(cwd, "check-ignore", "-q", "--no-index", p).status, 0, `${p} is ignored`);
    for (const p of [".reckon/skills/", ".reckon/rules/", ".reckon/hooks/"]) assert.equal(git(cwd, "check-ignore", "-q", "--no-index", p).status, 1, `${p} is the operator's`);
  });
});

test("ensureEngineStateExcluded: a .gitignore that already ignores .reckon/ → nothing added, nothing written", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd, { gitignore: "node_modules/\n.reckon/\n" });
    const r = ensureEngineStateExcluded(cwd);
    assert.deepEqual(r.added, []);
    const text = fs.existsSync(excludeFile(cwd)) ? fs.readFileSync(excludeFile(cwd), "utf8") : "";
    assert.ok(!text.includes(ENGINE_STATE_MARKER), "no block was written");
  });
  // Half ignored by the operator: only the rest is added.
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd, { gitignore: ".reckon/spill/\n.reckon/scratch/\n" });
    const r = ensureEngineStateExcluded(cwd);
    assert.deepEqual(r.added, ENGINE_STATE_PATHS.filter((p) => p !== ".reckon/spill/" && p !== ".reckon/scratch/"));
    assert.deepEqual(managedPaths(fs.readFileSync(excludeFile(cwd), "utf8")), r.added);
  });
});

test("ensureEngineStateExcluded: configuration stays the operator's — skills/, rules/, hooks/ are never in the block; a non-git directory is skipped", { skip: !gitAvailable() }, async () => {
  assert.ok(ENGINE_STATE_PATHS.every((p) => !/\.reckon\/(skills|rules|hooks)\//.test(p)));
  assert.equal(ENGINE_STATE_PATHS.length, 9);
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    ensureEngineStateExcluded(cwd);
    const block = managedPaths(fs.readFileSync(excludeFile(cwd), "utf8"));
    assert.ok(block.every((p) => !/skills|rules|hooks/.test(p)), block.join(", "));
  });
  await withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "README.md"), "no repo\n", "utf8");
    const r = ensureEngineStateExcluded(cwd);
    assert.equal(r.skipped, "not a git repository");
    assert.deepEqual(r.added, []);
    assert.equal(r.file, null);
  });
});

test("the managed block replaces an earlier one and keeps the operator's own lines", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    fs.mkdirSync(path.join(cwd, ".git", "info"), { recursive: true });
    fs.writeFileSync(excludeFile(cwd), `# mine\n*.local\n${ENGINE_STATE_MARKER}\n.reckon/spill/\n.reckon/old-thing.json\nafter.txt\n`, "utf8");
    const r = ensureEngineStateExcluded(cwd);
    assert.ok(r.added.length > 0);
    const text = fs.readFileSync(excludeFile(cwd), "utf8");
    assert.equal(text.split(ENGINE_STATE_MARKER).length - 1, 1, "one block, not two");
    assert.match(text, /^# mine\n\*\.local\nafter\.txt\n/, "the operator's lines stay, the old block is gone");
    const block = managedPaths(text);
    assert.ok(block.includes(".reckon/old-thing.json"), "a path an earlier block managed is kept");
    assert.deepEqual(stripManagedBlock(text).trim(), "# mine\n*.local\nafter.txt");
  });
});

// ── end to end: a write run in the field's workspace ────────────────────────────────────────────────────────────

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const RUN_ENV = { RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off" };
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
function writesThenFinishes() {
  let agentCalls = 0;
  return (body) => {
    if (!isAgentRequest(JSON.parse(body))) return textEvents("ok");
    agentCalls += 1;
    if (agentCalls === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "feature.js", content: "export const feature = 1;\n" }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Added the feature module." }) }]);
  };
}
const EXCLUDE_LINE = "Engine state: 9 path(s) under .reckon/ added to .git/info/exclude (not committed — delete the block to track them)";

test("e2e: the field's workspace, first run — the line, the block, a clean status with the operator's skill still listed; the second run says nothing", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    fs.mkdirSync(path.join(cwd, ".reckon", "skills", "my-skill"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".reckon", "skills", "my-skill", "SKILL.md"), "---\nname: my-skill\n---\nmine\n", "utf8");
    await withModelServer(writesThenFinishes(), async (base) => {
      const env = childEnv(cwd, base, RUN_ENV);
      const first = await runCompanion(["task", "--write", "--max-iterations", "4", "--cwd", cwd, "add the feature module"], { cwd, env, timeout: 600_000 });
      assert.equal(first.timedOut, false);
      const out1 = `${first.stdout}\n${first.stderr}`;
      assert.ok(out1.includes(EXCLUDE_LINE), out1);
      const text = fs.readFileSync(excludeFile(cwd), "utf8");
      assert.ok(text.endsWith(`${ENGINE_STATE_MARKER}\n${ENGINE_STATE_PATHS.join("\n")}\n`), text);
      // `-uall`: git collapses an untracked directory to one row otherwise, and the question is which FILES are listed.
      const status = git(cwd, "status", "--short", "--untracked-files=all").stdout.split(/\r?\n/).filter(Boolean);
      assert.ok(status.includes("?? .reckon/skills/my-skill/SKILL.md"), `the operator's skill is still untracked and listed:\n${status.join("\n")}`);
      // Everything still listed under .reckon/ is the operator's configuration — the engine seeds a rules file for
      // the operator to edit (`.reckon/rules/anti-patterns.md`), and that is theirs to track, like the skill.
      const underReckon = status.filter((l) => /^\?\? \.reckon\//.test(l));
      assert.ok(underReckon.every((l) => /^\?\? \.reckon\/(skills|rules|hooks)\//.test(l)), `only the operator's configuration is listed:\n${underReckon.join("\n")}`);
      const second = await runCompanion(["task", "--write", "--max-iterations", "4", "--cwd", cwd, "add the feature module again"], { cwd, env, timeout: 600_000 });
      assert.equal(second.timedOut, false);
      assert.ok(!`${second.stdout}\n${second.stderr}`.includes("Engine state:"), "said once");
      assert.equal(fs.readFileSync(excludeFile(cwd), "utf8"), text, "the block is unchanged");
    });
  });
});
