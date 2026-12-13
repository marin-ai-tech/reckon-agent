// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import childProcess, { spawnSync } from "node:child_process";

import { collectReviewContext, resolveReviewTarget, getRepoRoot, addWorktree, removeWorktree, captureWorktreeDiff } from "../scripts/lib/git.mjs";
import { syncBuiltinESMExports } from "node:module";
import { mayDiscoverGit, recentChangeLog } from "../scripts/lib/git.mjs";
import { listLanguageFiles, listLanguageTestFiles, listFixtureFiles } from "../scripts/lib/migration-map.mjs";
import { gitUntrackedFiles } from "../scripts/lib/created-reconcile.mjs";
import { resolveWorkspaceRoot } from "../scripts/lib/workspace.mjs";
import { createGitFixturePool, gitFixtureSignature } from "./git-fixtures.mjs";
import { makeTempDir } from "./helpers.mjs";

function gitAvailable() {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
}

const repositoryFixtures=createGitFixturePool();
function initRepo(cwd) { repositoryFixtures.init(cwd); }
function commitAll(cwd,message="init") { repositoryFixtures.commit(cwd,message); }

function worktreePaths(repoRoot) {
  const r = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: repoRoot, encoding: "utf8" });
  return (r.stdout ?? "").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length).trim());
}

const skip = !gitAvailable();

test("collectReviewContext: flags a large untracked file as excluded (FEEDBACK 3.1)", { skip }, () => {
  const dir = makeTempDir("reckon-cov-");
  try {
    assert.equal(mayDiscoverGit(dir,{}),false);
    assert.equal(mayDiscoverGit(dir,{GIT_DIR:'explicit-layout'}),true,'an explicit Git layout is never guessed away');
    fs.writeFileSync(path.join(dir,'.git'),'gitdir: linked-worktree\n');assert.equal(mayDiscoverGit(dir,{}),true,'linked worktrees remain eligible');fs.unlinkSync(path.join(dir,'.git'));
    const lstat=fs.lstatSync;fs.lstatSync=()=>{throw Object.assign(Error('fixture access denied'),{code:'EACCES'});};
    try { assert.equal(mayDiscoverGit(dir,{}),true,'uncertain access keeps the real Git probe'); } finally { fs.lstatSync=lstat; }
    const bare=path.join(dir,'bare');fs.mkdirSync(bare);fs.writeFileSync(path.join(bare,'HEAD'),'ref: refs/heads/main\n');fs.mkdirSync(path.join(bare,'objects'));
    assert.equal(mayDiscoverGit(bare,{}),true,'bare repositories remain eligible');
    fs.unlinkSync(path.join(bare,'HEAD'));fs.rmdirSync(path.join(bare,'objects'));fs.rmdirSync(bare);
    let probes=0;const original=childProcess.spawnSync;
    childProcess.spawnSync=(file,...args)=>{if(/^git(?:\.exe)?$/i.test(path.basename(String(file))))probes++;return original(file,...args);};syncBuiltinESMExports();
    try {
      assert.equal(resolveWorkspaceRoot(dir),dir);assert.equal(recentChangeLog(dir),'');listLanguageFiles(dir,'java');listLanguageTestFiles(dir,'java');listFixtureFiles(dir);assert.deepEqual(gitUntrackedFiles(dir),[]);
      assert.equal(probes,0,'optional queries do not spawn Git in a known non-repository');
    } finally { childProcess.spawnSync=original;syncBuiltinESMExports(); }
    initRepo(dir);
    // Large untracked file (> 24KB inline limit) + a small one.
    fs.writeFileSync(path.join(dir, "big.js"), "x".repeat(30_000), "utf8");
    fs.writeFileSync(path.join(dir, "small.js"), "console.log(1);\n", "utf8");

    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const context = collectReviewContext(dir, target);

    assert.ok(Array.isArray(context.excludedFiles));
    const big = context.excludedFiles.find((f) => f.path === "big.js");
    assert.ok(big, "big.js should be reported as excluded");
    assert.match(big.reason, /bytes exceeds/);
    assert.ok(!context.excludedFiles.some((f) => f.path === "small.js"), "small file is not excluded");
    assert.equal(typeof context.diffOmitted, "boolean");
    const signature=gitFixtureSignature(dir),originalSmall=fs.readFileSync(path.join(dir,'small.js'));
    fs.appendFileSync(path.join(dir,'small.js'),'changed fixture bytes\n');assert.notEqual(gitFixtureSignature(dir),signature,'fixture identity includes source bytes');fs.writeFileSync(path.join(dir,'small.js'),originalSmall);
    assert.equal(mayDiscoverGit(dir,{}),true,'initialization is discovered without an invalidation knob');
    fs.writeFileSync(path.join(dir,'Main.java'),'class Main {}');spawnSync('git',['add','Main.java'],{cwd:dir,windodirHide:true});
    assert.deepEqual(listLanguageFiles(dir,'java'),['Main.java']);
    fs.writeFileSync(path.join(dir,'Other.java'),'class Other {}');spawnSync('git',['add','Other.java'],{cwd:dir,windodirHide:true});
    assert.deepEqual(listLanguageFiles(dir,'java'),['Main.java','Other.java'],'tracked contents remain live');
    fs.writeFileSync(path.join(dir,'Untracked.java'),'class Untracked {}');assert.ok(gitUntrackedFiles(dir).includes('Untracked.java'));
    spawnSync('git',['add','Untracked.java'],{cwd:dir,windodirHide:true});assert.equal(gitUntrackedFiles(dir).includes('Untracked.java'),false,'untracked status remains live');

    const alias=makeTempDir('reckon-git-alias-');
    try {
      const sub=path.join(dir,'sub');fs.mkdirSync(sub);const link=path.join(alias,'view');fs.symlinkSync(sub,link,'junction');
      assert.equal(mayDiscoverGit(link,{}),true,'Git discovery follows the physical directory of a junction');
    } finally { fs.rmSync(alias,{recursive:true,force:true}); }

  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("collectReviewContext: no exclusions when all files are small text (FEEDBACK 3.1)", { skip }, () => {
  const dir = makeTempDir("reckon-cov-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "a.js"), "const a = 1;\n", "utf8");
    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const context = collectReviewContext(dir, target);
    assert.deepEqual(context.excludedFiles, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// FEEDBACK (audit #4 — orchestration wiring, slice 3): best-of-N sampling isolates each trajectory in a detached
// worktree and must clean it up in a finally (a leaked worktree accumulates on every N>1 run). This exercises the
// real worktree lifecycle primitives runBestOfNTask depends on: add → capture diff (incl. untracked) → remove.
test("worktree lifecycle: add checks out HEAD, captureWorktreeDiff includes untracked, remove leaves no trace (audit #4)", { skip }, () => {
  const dir = makeTempDir("reckon-wt-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "base.js"), "module.exports = 1;\n", "utf8");
    commitAll(dir);
    const repoRoot = getRepoRoot(dir);

    const wt = path.join(dir, ".wt-sample-0");
    addWorktree(repoRoot, wt);
    assert.ok(fs.existsSync(path.join(wt, "base.js")), "the worktree is checked out at HEAD (base.js present)");
    assert.ok(worktreePaths(repoRoot).some((p) => fs.existsSync(p) && path.basename(p) === ".wt-sample-0"), "git registered the worktree");

    // A sample's work: modify a file AND add an untracked one — the captured diff must include BOTH.
    fs.writeFileSync(path.join(wt, "base.js"), "module.exports = 2;\n", "utf8");
    fs.writeFileSync(path.join(wt, "new.js"), "module.exports = 3;\n", "utf8");
    const diff = captureWorktreeDiff(wt);
    assert.match(diff, /base\.js/, "diff includes the modified tracked file");
    assert.match(diff, /new\.js/, "diff includes the untracked new file (staged before diff)");
    assert.match(diff, /module\.exports = 2/, "diff carries the actual change");

    removeWorktree(repoRoot, wt);
    assert.ok(!fs.existsSync(wt), "the worktree directory is gone after removal");
    assert.ok(!worktreePaths(repoRoot).some((p) => path.basename(p) === ".wt-sample-0"), "git no longer lists the worktree (no leak)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("worktree lifecycle: N parallel-style worktrees all clean up (no accumulation across a best-of-N run) (audit #4)", { skip }, () => {
  const dir = makeTempDir("reckon-wt-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "base.js"), "x\n", "utf8");
    commitAll(dir);
    const repoRoot = getRepoRoot(dir);
    const before = worktreePaths(repoRoot).length; // the main worktree

    const created = [];
    for (let i = 0; i < 3; i++) {
      const wt = path.join(dir, `.wt-${i}`);
      addWorktree(repoRoot, wt);
      created.push(wt);
    }
    assert.equal(worktreePaths(repoRoot).length, before + 3, "all 3 sample worktrees registered");

    for (const wt of created) removeWorktree(repoRoot, wt); // the finally-cleanup best-of-N runs per sample
    assert.equal(worktreePaths(repoRoot).length, before, "back to just the main worktree — nothing leaked");
    for (const wt of created) assert.ok(!fs.existsSync(wt), `${path.basename(wt)} removed from disk`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// FEEDBACK (field, Cursor port v3.109.0): an operator ran `/reckon-review` on six uncommitted files
// (+287/-23, ~17 KB of diff) and the review "only got a file-list summary, not the actual diff" — so the
// host agent routed around the flagship review command with `task --read-only` and a hand-built file list.
// The cause was not size: DEFAULT_INLINE_DIFF_MAX_FILES was 2, so ANY review touching three or more files
// dropped the diff, with the exact byte budget (256 KB) never consulted and no operator override anywhere.
// A file count is a PROXY for cost; the bytes are measured exactly. The proxy must not veto an in-budget diff.
test("collectReviewContext: six small changed files still inline the REAL diff (field: 6 files read as a file list)", { skip }, () => {
  const dir = makeTempDir("reckon-inline-");
  try {
    initRepo(dir);
    for (let i = 1; i <= 6; i += 1) fs.writeFileSync(path.join(dir, `mod${i}.js`), `export const v${i} = ${i};\n`, "utf8");
    commitAll(dir);
    for (let i = 1; i <= 6; i += 1) {
      fs.writeFileSync(path.join(dir, `mod${i}.js`), `export const v${i} = ${i};\nexport const marker${i} = "REVIEWABLE_BODY";\n`, "utf8");
    }

    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const context = collectReviewContext(dir, target);

    assert.equal(context.fileCount, 6, "all six files are in scope");
    assert.equal(context.diffOmitted, false, "an in-budget diff is not omitted because there are more than two files");
    assert.equal(context.inputMode, "inline-diff");
    assert.match(context.content, /REVIEWABLE_BODY/, "the review context carries the changed LINES, not just the paths");
    assert.match(context.content, /^\+.*marker1/m, "and carries them as diff additions");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// FEEDBACK (field, Cursor v3.110.0 run): the review that finally saw the diff spent one of its five findings
// on `.reckon/memory.json` — "an untracked tool-generated cache file … should likely be ignored". That file
// is OURS: the engine's own workspace state. Untracked files are not merely listed in the review context,
// their CONTENT is inlined (up to 24 KB each), so the project memory store was being fed back into the review
// prompt, counted against the inline-diff byte budget, and answered with housekeeping advice about our own
// tool. The engine's state directory is never the operator's change set.
test("collectReviewContext: the engine's own .reckon/ state is not part of the reviewed change set", { skip }, () => {
  const dir = makeTempDir("reckon-selfstate-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "app.js"), "const a = 1;\n", "utf8");
    commitAll(dir);
    fs.writeFileSync(path.join(dir, "app.js"), "const a = 2;\n", "utf8");
    fs.mkdirSync(path.join(dir, ".reckon"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".reckon", "memory.json"), JSON.stringify({ records: [{ lesson: "ENGINE_STATE_MARKER" }] }), "utf8");
    fs.writeFileSync(path.join(dir, "notes.txt"), "OPERATOR_UNTRACKED_MARKER\n", "utf8");

    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const context = collectReviewContext(dir, target);

    assert.ok(!context.changedFiles.some((f) => f.startsWith(".reckon/")), `.reckon/ must not be a reviewed file: ${context.changedFiles.join(", ")}`);
    assert.doesNotMatch(context.content, /ENGINE_STATE_MARKER/, "and its contents must never be inlined into the review prompt");
    // Counter-arm: an ordinary untracked file the operator wrote is still reviewed.
    assert.ok(context.changedFiles.includes("notes.txt"), "a real untracked file stays in scope");
    assert.match(context.content, /OPERATOR_UNTRACKED_MARKER/, "and its body is still inlined");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// v3.115.0: the same exclusion, now done in JS instead of through a `:(exclude)` pathspec — the argument
// that correlates with the field job exiting 1. Proven unnecessary for the reported case first: an UNTRACKED
// file never appears in `git diff` at all, so the pathspec was excluding nothing there. It only ever mattered
// when `.reckon/` is COMMITTED, which is this arm.
test("collectReviewContext: a TRACKED .reckon/ is filtered out of the diff body too", { skip }, () => {
  const dir = makeTempDir("reckon-tracked-state-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "app.js"), "const a = 1;\n", "utf8");
    fs.mkdirSync(path.join(dir, ".reckon"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".reckon", "memory.json"), '{"records":[]}\n', "utf8");
    commitAll(dir); // .reckon/ is now TRACKED — it will show up in `git diff`
    fs.writeFileSync(path.join(dir, "app.js"), "const a = 2;\n", "utf8");
    fs.writeFileSync(path.join(dir, ".reckon", "memory.json"), '{"records":[{"lesson":"TRACKED_ENGINE_STATE"}]}\n', "utf8");

    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const context = collectReviewContext(dir, target);

    assert.doesNotMatch(context.content, /TRACKED_ENGINE_STATE/, "the engine's own state never enters the review prompt");
    assert.doesNotMatch(context.content, /diff --git a\/\.reckon/, "and its diff section is gone entirely");
    assert.ok(!context.changedFiles.some((f) => f.startsWith(".reckon/")), "nor is it a reviewed file");
    assert.match(context.content, /^\+const a = 2;$/m, "while the operator's own change is intact");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("collectReviewContext: no git argument carries a shell metacharacter (the v3.112.0 regression)", { skip }, () => {
  // The category, not the instance: on Windows every git call is a command LINE handed to ComSpec, so a
  // token only git understands (`:(exclude)`, `:!`) is one shell away from being parsed as syntax. The
  // review builds its own argument lists — none of them may contain shell punctuation.
  // Three drafts, and the first two were worthless — recorded because the lesson is the point. Draft 1 read
  // only double-quoted strings and missed the template literal that WAS the defect. Draft 2 read every string
  // in the file and failed on prose ("--cwd <subdir>") and code fragments. Draft 3 read only the arrays
  // literally inside git(...) calls — and was verified against the ACTUAL v3.112.0 shape, a const spread into
  // those calls, which it did not catch either. What survives reads every STRING-ONLY array literal: an
  // argument list is one, and so is a const spread into one. Checked both ways before it was trusted.
  const src = fs.readFileSync(new URL("../scripts/lib/git.mjs", import.meta.url), "utf8");
  const hostile = [];
  let arrays = 0;
  for (const m of src.matchAll(/\[([^[\]]*)\]/g)) {
    const parts = m[1].trim().split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) continue;
    const strings = parts.map((p) => /^"([^"]*)"$/.exec(p)?.[1] ?? /^`([^`]*)`$/.exec(p)?.[1] ?? null);
    if (strings.some((s) => s === null)) continue; // spreads, identifiers, calls — not an argument list
    arrays += 1;
    for (const s of strings) {
      // `${…}` spans are CODE: the parens in `${Math.max(1, n)}` never reach a command line, and a computed
      // value's own punctuation is what shellArg quotes at runtime. This is about punctuation an author TYPED.
      if (/[()&|;<>^']/.test(s.replace(/\$\{[^}]*\}/g, "X"))) hostile.push(s);
    }
  }
  assert.ok(arrays >= 15, `the scanner must actually be reading argument arrays (found ${arrays})`);
  assert.deepEqual(hostile, [], `git argument(s) a shell can interpret: ${JSON.stringify(hostile)}`);
});

test("collectReviewContext: the BYTE budget still governs — a diff over it is omitted (counter-arm)", { skip }, () => {
  const dir = makeTempDir("reckon-inline-cap-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "a.js"), "const a = 1;\n", "utf8");
    commitAll(dir);
    fs.writeFileSync(path.join(dir, "a.js"), `const a = 1;\n${"// padding line\n".repeat(400)}`, "utf8");

    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const context = collectReviewContext(dir, target, { maxInlineDiffBytes: 128 });
    assert.equal(context.diffOmitted, true, "over the byte budget the summary path still applies");
    assert.equal(context.inputMode, "self-collect");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The other half of the same field defect: in the omitted-diff mode the review prompt told the model to
// "inspect the target diff yourself with read-only git commands" — which a review CANNOT do. Both review
// modes are one-shot streamChatCompletion calls with no tool loop, and the coverage note says so in its own
// parenthesis ("rescue has read_file tools; review modes do not"). An instruction the runtime cannot satisfy
// leaves the model only one move: summarize the file list and present it as a review. That is what shipped.
test("collectReviewContext: the omitted-diff guidance never asks a tool-less review to run git commands", { skip }, () => {
  const dir = makeTempDir("reckon-guidance-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "a.js"), "const a = 1;\n", "utf8");
    commitAll(dir);
    fs.writeFileSync(path.join(dir, "a.js"), "const a = 2;\n", "utf8");
    const target = resolveReviewTarget(dir, { scope: "working-tree" });

    const omitted = collectReviewContext(dir, target, { includeDiff: false });
    assert.equal(omitted.diffOmitted, true);
    assert.doesNotMatch(
      omitted.collectionGuidance,
      /yourself|read-only git|git commands|inspect the target diff/i,
      "review modes have no tools — telling the model to collect the diff itself is an instruction it cannot follow"
    );
    assert.match(omitted.collectionGuidance, /summary|cannot see|not the full diff/i, "it must say what the model actually has");

    const inlined = collectReviewContext(dir, target, { includeDiff: true });
    assert.match(inlined.collectionGuidance, /primary evidence/i, "the full-diff wording is unchanged");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
