// SPDX-License-Identifier: AGPL-3.0-or-later
//
// THE REVIEW PATH, COVERED IN-HOUSE — our answer to the tester's §6.3.
//
// Their finding is the reason this file exists, and it is about coverage, not about a bug: every one of the
// 744 assertions their benchmark carried exercised `task` — migration, reproduction, defect management, tech
// debt, by-example, architecture, redesign, iteration, all eight methodologies — and ZERO touched the review
// path. So `DEFAULT_INLINE_DIFF_MAX_FILES = 2` (any review of three files silently dropped the diff) shipped
// from v3.1.0 until an operator hit it in a live IDE. Our own 1850 tests missed it for exactly as long, which
// is the part that matters here: "categories are chosen, and everything outside the chosen ones is unmeasured
// by construction" applies to a unit suite as much as to a benchmark.
//
// Their BLOCK 25 is the spec for the first four tests below (three- and six-file reviews must carry the diff;
// a bound a CALLER passes must still be honoured; the byte budget must still gate; the shipped constants must
// not re-tighten silently). The rest cover what neither suite reached: branch mode, staged-only changes, and
// the last mile — that the diff reaches the PROMPT, which is where the operator's complaint actually lived
// ("the model received a summary, not the full diff").
//
// Real throwaway repositories, not fixtures: the defect was in what git returns, and a fixture cannot be
// wrong about that in the same way.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { collectReviewContext, resolveReviewTarget } from "../scripts/lib/git.mjs";
import { buildReviewUserPrompt, buildReviewCoverageNote } from "../scripts/lib/review-prompts.mjs";
import { makeTempDir } from "./helpers.mjs";

const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const skip = !gitAvailable();

function initRepo(cwd) {
  spawnSync("git", ["init", "--initial-branch=main"], { cwd, encoding: "utf8" });
  spawnSync("git", ["config", "user.email", "t@t.local"], { cwd });
  spawnSync("git", ["config", "user.name", "T"], { cwd });
}
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });

/** A repo with `count` committed files, each then modified with a findable marker line. */
function repoWithModifiedFiles(dir, count) {
  initRepo(dir);
  for (let i = 1; i <= count; i += 1) fs.writeFileSync(path.join(dir, `mod${i}.js`), `export const v${i} = ${i};\n`, "utf8");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "init");
  for (let i = 1; i <= count; i += 1) {
    fs.writeFileSync(path.join(dir, `mod${i}.js`), `export const v${i} = ${i};\nexport const MARK${i} = "REVIEWED_BODY_${i}";\n`, "utf8");
  }
}

const withRepo = (label, count, fn) => {
  const dir = makeTempDir(`reckon-review-${label}-`);
  try {
    repoWithModifiedFiles(dir, count);
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// BLOCK 25 §1 — the exact shapes that were dropped. THREE is the boundary the old default cut at (3 > 2),
// six is the operator's real review, and twelve is well past any plausible "small change" reading.
for (const count of [1, 3, 6, 12]) {
  test(`review: a ${count}-file working-tree change carries the real DIFF, not a file list`, { skip }, () => {
    withRepo(`n${count}`, count, (dir) => {
      const context = collectReviewContext(dir, resolveReviewTarget(dir, { scope: "working-tree" }));
      assert.equal(context.fileCount, count, "every changed file is in scope");
      assert.equal(context.diffOmitted, false, `${count} in-budget files must not omit the diff`);
      assert.equal(context.inputMode, "inline-diff");
      for (let i = 1; i <= count; i += 1) {
        assert.match(context.content, new RegExp(`REVIEWED_BODY_${i}\\b`), `file ${i}'s changed LINES are present`);
      }
      // A coverage warning here would be a lie in the other direction.
      assert.equal(buildReviewCoverageNote(context), "", "no 'too large' note when the diff was sent");
    });
  });
}

// BLOCK 25 §2 — without this the checks above would be green for the wrong reason. The defect was a DEFAULT
// nobody could lift, not the existence of a limit: a caller that asks for a bound must still get one, or the
// fix would have been "remove the gate", which is a gate that never gates.
test("review: a bound the CALLER passes still gates — the fix removed a default, not the limit", { skip }, () => {
  withRepo("caller-bound", 6, (dir) => {
    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const bounded = collectReviewContext(dir, target, { maxInlineFiles: 2 });
    assert.equal(bounded.diffOmitted, true, "6 files against a caller's bound of 2 omits the diff");
    assert.equal(bounded.inputMode, "self-collect");
    assert.match(buildReviewCoverageNote(bounded), /summary, not the full diff/, "and the operator is told");

    const unbounded = collectReviewContext(dir, target);
    assert.equal(unbounded.diffOmitted, false, "the same repo with no caller bound inlines the diff");
  });
});

// BLOCK 25 §3 — the byte budget is the honest cost measure, and it must still gate at both ends.
test("review: the BYTE budget gates, and only it decides by default", { skip }, () => {
  const dir = makeTempDir("reckon-review-bytes-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "big.js"), "const a = 0;\n", "utf8");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "init");
    fs.writeFileSync(path.join(dir, "big.js"), `const a = 0;\n${"// padding line to grow the diff\n".repeat(4000)}`, "utf8");
    const target = resolveReviewTarget(dir, { scope: "working-tree" });

    // ~124 KB of added lines: inside the shipped 256 KB budget, so ONE file's large diff still goes inline.
    const inline = collectReviewContext(dir, target);
    assert.equal(inline.diffOmitted, false, "a large but in-budget diff is still sent whole");
    assert.ok(inline.diffBytes > 100_000, `the measurement is of the real diff (${inline.diffBytes} bytes)`);

    const capped = collectReviewContext(dir, target, { maxInlineDiffBytes: 4096 });
    assert.equal(capped.diffOmitted, true, "over the budget the summary path applies");
    assert.equal(capped.inputMode, "self-collect");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// BLOCK 25 §4 — the shipped constants must not re-tighten silently. Asserted BEHAVIOURALLY rather than by
// reading the constants: what matters is that a review of many in-budget files is not degraded, whatever the
// numbers are called or where they move to.
test("review: the shipped defaults are not silently re-tightened", { skip }, () => {
  withRepo("defaults", 40, (dir) => {
    const context = collectReviewContext(dir, resolveReviewTarget(dir, { scope: "working-tree" }));
    assert.equal(context.fileCount, 40);
    assert.equal(context.diffOmitted, false, "40 small files are nowhere near the byte budget — no file-count veto may exist");
    assert.match(context.content, /REVIEWED_BODY_40\b/, "including the last one");
  });
});

// FEEDBACK (field, Cursor): "The first pass couldn't see add.js because the working tree is full of
// untracked engine files" — the operator's ONE changed file was drowned by OUR OWN installed runtime. The
// Cursor port drops `.cursor/reckon/` (launcher + the whole bundled engine) into the project, git reports
// every file of it as untracked work, and the review both lists them and INLINES their contents. v3.112.0
// excluded the engine's STATE directory (`.reckon/`); the engine's installed RUNTIME is the same class and
// was still there. The host agent worked around it by hand-picking a single file — a workaround for a
// review that could not see the change it was asked about.
test("review: the port's own installed runtime does not drown the operator's change", { skip }, () => {
  const dir = makeTempDir("reckon-installed-runtime-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "add.js"), "export const add = (a, b) => a + b;\n", "utf8");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "init");
    fs.writeFileSync(path.join(dir, "add.js"), "export const add = (a, b) => Number(a) + Number(b); // OPERATOR_CHANGE\n", "utf8");

    // The Cursor workspace drop, as installed: launcher + bundled engine, all untracked.
    const engineDir = path.join(dir, ".cursor", "reckon", "engine", "scripts");
    fs.mkdirSync(engineDir, { recursive: true });
    for (let i = 1; i <= 25; i += 1) {
      fs.writeFileSync(path.join(engineDir, `lib_${i}.mjs`), `export const ENGINE_RUNTIME_${i} = ${i};\n`, "utf8");
    }
    fs.writeFileSync(path.join(dir, ".cursor", "reckon", "run.mjs"), "// ENGINE_RUNTIME_LAUNCHER\n", "utf8");
    // …beside the operator's OWN Cursor configuration, which is theirs and stays reviewable.
    fs.mkdirSync(path.join(dir, ".cursor", "rules"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".cursor", "rules", "house.mdc"), "OPERATOR_OWN_RULE\n", "utf8");

    const context = collectReviewContext(dir, resolveReviewTarget(dir, { scope: "working-tree" }));

    assert.ok(!context.changedFiles.some((f) => f.includes(".cursor/reckon/")), `our runtime is not the operator's work: ${context.changedFiles.join(", ")}`);
    assert.doesNotMatch(context.content, /ENGINE_RUNTIME_/, "and none of it is inlined into the review prompt");
    assert.match(context.content, /OPERATOR_CHANGE/, "while the actual change is present");
    assert.ok(context.changedFiles.includes(".cursor/rules/house.mdc"), "the operator's own .cursor config stays in scope");
    assert.match(context.content, /OPERATOR_OWN_RULE/, "body and all");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Beyond BLOCK 25 — the same veto applied to BRANCH reviews (`--base`), a surface neither suite reached.
test("review: a branch review against a base also carries the diff", { skip }, () => {
  const dir = makeTempDir("reckon-review-branch-");
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "seed.js"), "export const seed = 1;\n", "utf8");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "init");
    git(dir, "checkout", "-b", "feature");
    for (let i = 1; i <= 3; i += 1) fs.writeFileSync(path.join(dir, `feat${i}.js`), `export const BRANCH_BODY_${i} = ${i};\n`, "utf8");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "feature work");

    const target = resolveReviewTarget(dir, { base: "main" });
    assert.equal(target.mode, "branch");
    const context = collectReviewContext(dir, target);
    assert.equal(context.diffOmitted, false, "a three-file branch diff is not summarized away");
    for (let i = 1; i <= 3; i += 1) {
      assert.match(context.content, new RegExp(`BRANCH_BODY_${i}\\b`), `branch file ${i}'s lines are present`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("review: STAGED-only changes are reviewed with their diff", { skip }, () => {
  withRepo("staged", 3, (dir) => {
    git(dir, "add", "-A"); // everything moves to the index; nothing unstaged remains
    const context = collectReviewContext(dir, resolveReviewTarget(dir, { scope: "working-tree" }));
    assert.equal(context.diffOmitted, false);
    assert.match(context.content, /Staged Diff/, "the staged section is the one carrying it");
    for (let i = 1; i <= 3; i += 1) assert.match(context.content, new RegExp(`REVIEWED_BODY_${i}\\b`));
  });
});

// The last mile. Every check above reads the CONTEXT object; the operator's complaint was about what the
// MODEL received. The prompt is the only place where those two can diverge.
test("review: the diff reaches the PROMPT the model is sent", { skip }, () => {
  withRepo("prompt", 6, (dir) => {
    const target = resolveReviewTarget(dir, { scope: "working-tree" });
    const context = collectReviewContext(dir, target);
    const prompt = buildReviewUserPrompt(context);
    for (let i = 1; i <= 6; i += 1) {
      assert.match(prompt, new RegExp(`REVIEWED_BODY_${i}\\b`), `the prompt carries file ${i}'s changed lines`);
    }
    assert.match(prompt, /^\+.*MARK1/m, "as diff additions, not as a file listing");

    // And in the degraded mode the prompt says so instead of implying it has the code — the arm that turned
    // a dropped diff into a confident "review" of a file list.
    const omitted = collectReviewContext(dir, target, { includeDiff: false });
    const degraded = buildReviewUserPrompt(omitted);
    assert.doesNotMatch(degraded, /REVIEWED_BODY_1\b/, "no diff body in the summary mode");
    assert.match(degraded, /SUMMARY, not the full diff/i, "and the prompt states the limit");
  });
});
