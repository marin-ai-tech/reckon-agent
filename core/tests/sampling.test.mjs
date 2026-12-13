// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { resolveSamples, selectBestSample, summarizeSampling, runBestOfN, normalizeDiffForDedup, diffModifiesExistingTest, selectConsensusTests, crossoverDiffs, runEvolution, resolveEvolve, resolveGenerations, resolveJudges, runJudgePanel, JUDGE_LENSES } from "../scripts/lib/sampling.mjs";
import { addWorktree, removeWorktree, captureWorktreeDiff, applyDiff } from "../scripts/lib/git.mjs";

test("resolveSamples: default 1, env override, clamped to 1..8", () => {
  assert.equal(resolveSamples({}), 1, "default off");
  assert.equal(resolveSamples({ RECKON_SAMPLES: "5" }), 5);
  assert.equal(resolveSamples({ RECKON_SAMPLES: "0" }), 1, "floored at 1");
  assert.equal(resolveSamples({ RECKON_SAMPLES: "99" }), 8, "capped at 8");
  assert.equal(resolveSamples({ RECKON_SAMPLES: "junk" }), 1, "garbage -> default");
});

test("selectBestSample: a gate-passer wins by lowest index, else first non-empty, else null", () => {
  // a passer wins even if a later sample has more edits
  assert.equal(
    selectBestSample([
      { index: 0, passed: false, edits: 9, diff: "d0" },
      { index: 1, passed: true, edits: 1, diff: "d1" },
      { index: 2, passed: true, edits: 5, diff: "d2" }
    ]).index,
    1,
    "lowest-index passer wins"
  );
  // no passer -> first non-empty attempt
  assert.equal(
    selectBestSample([
      { index: 0, passed: false, edits: 0, diff: "" },
      { index: 1, passed: false, edits: 3, diff: "d1" },
      { index: 2, passed: false, edits: 2, diff: "d2" }
    ]).index,
    1,
    "first non-empty when none pass"
  );
  // all empty -> null
  assert.equal(selectBestSample([{ index: 0, passed: false, edits: 0, diff: "" }]), null);
  assert.equal(selectBestSample([]), null);
});

const gitDiff = (path, { isNew = false, body = "+x\n" } = {}) =>
  `diff --git a/${path} b/${path}\n${isNew ? "new file mode 100644\n" : "index 111..222 100644\n"}--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,2 @@\n ctx\n${body}`;

test("normalizeDiffForDedup: strips volatile headers so identical changes hash the same", () => {
  const a = "diff --git a/f.js b/f.js\nindex aaa..bbb 100644\n@@ -1,1 +1,2 @@\n a\n+b";
  const b = "diff --git a/f.js b/f.js\nindex ccc..ddd 100644\n@@ -9,9 +9,9 @@\n a\n+b  ";
  assert.equal(normalizeDiffForDedup(a), normalizeDiffForDedup(b), "same logical change => same key");
  const c = "diff --git a/f.js b/f.js\nindex ccc..ddd 100644\n@@ -1,1 +1,2 @@\n a\n+DIFFERENT";
  assert.notEqual(normalizeDiffForDedup(a), normalizeDiffForDedup(c));
});

test("diffModifiesExistingTest: true for a modified pre-existing test, false for a new test or source", () => {
  assert.equal(diffModifiesExistingTest(gitDiff("tests/foo.test.mjs")), true, "modified existing test");
  assert.equal(diffModifiesExistingTest(gitDiff("tests/foo.test.mjs", { isNew: true })), false, "NEW test file is fine");
  assert.equal(diffModifiesExistingTest(gitDiff("src/foo.mjs")), false, "source file");
});

test("selectBestSample: dedups structurally-identical diffs, keeping the lowest index", () => {
  const dup = gitDiff("src/a.mjs");
  const winner = selectBestSample([
    { index: 0, passed: false, edits: 3, diff: dup },
    { index: 1, passed: false, edits: 3, diff: dup.replace("index 111..222", "index 999..888") } // same change, diff hash
  ]);
  assert.equal(winner.index, 0, "the two identical diffs collapse to the lowest-index representative");
});

test("selectBestSample (preferNoTestEdits): a clean passer beats an earlier passer that edited a pre-existing test", () => {
  const samples = [
    { index: 0, passed: true, edits: 2, diff: gitDiff("tests/oracle.test.mjs") }, // passed by editing the oracle
    { index: 1, passed: true, edits: 2, diff: gitDiff("src/fix.mjs") } // passed by fixing source
  ];
  assert.equal(selectBestSample(samples, { preferNoTestEdits: true }).index, 1, "prefer the source-only passer");
  // default (feature/tdd): the contrastive guard is off, so lowest-index passer wins as before
  assert.equal(selectBestSample(samples).index, 0, "without the flag, lowest-index passer wins");
});

test("selectBestSample (preferNoTestEdits): if ALL passers edited tests, still pick the lowest-index passer", () => {
  const samples = [
    { index: 0, passed: true, edits: 2, diff: gitDiff("tests/a.test.mjs") },
    { index: 1, passed: true, edits: 2, diff: gitDiff("tests/b.test.mjs") }
  ];
  assert.equal(selectBestSample(samples, { preferNoTestEdits: true }).index, 0, "no clean passer => lowest-index passer");
});

test("summarizeSampling: reports passer vs fallback vs nothing", () => {
  const samples = [{ index: 0, passed: false }, { index: 1, passed: true }];
  assert.match(summarizeSampling(samples, { index: 1, passed: true }), /best-of-2 \(1 gate-passing\): sample 2 passed/);
  assert.match(summarizeSampling(samples, { index: 0, passed: false }), /no sample passed.*kept sample 1/);
  assert.match(summarizeSampling(samples, null), /no sample produced an applicable change/);
});


test("runBestOfN: identicalFailure when all signatures share one hash", async () => {
  const sig = { hash: "abc123", step: "go test", tail: "--- FAIL: TestUpload (<t>)" };
  const { collected, winner, identicalFailure } = await runBestOfN({
    samples: 3,
    runSample: async (i) => ({ passed: false, edits: 1, diff: "d" + i, signature: sig })
  });
  assert.equal(identicalFailure?.count, 3);
  assert.equal(identicalFailure?.step, "go test");
  assert.match(
    summarizeSampling(collected, winner, identicalFailure),
    /every sample failed identically at `go test` — one setup problem, not 3 attempts/
  );
});

test("runBestOfN: identicalFailure null when signatures differ", async () => {
  const { identicalFailure } = await runBestOfN({
    samples: 3,
    runSample: async (i) => ({
      passed: false,
      edits: 1,
      diff: "d" + i,
      signature: { hash: i === 2 ? "other" : "same", step: "t", tail: "x" }
    })
  });
  assert.equal(identicalFailure, null);
});

test("runBestOfN: runs N samples, selects the gate-passer, survives a crashing sample", async () => {
  const ran = [];
  const { collected, winner } = await runBestOfN({
    samples: 3,
    runSample: async (i) => {
      ran.push(i);
      if (i === 0) return { passed: false, edits: 2, diff: "d0" };
      if (i === 1) throw new Error("boom"); // a crashed trajectory must not sink the round
      return { passed: true, edits: 1, diff: "d2", agentResult: { tag: "win" } };
    }
  });
  assert.deepEqual(ran, [0, 1, 2], "all N samples are attempted");
  assert.equal(collected.length, 3);
  assert.equal(collected[1].diff, "", "the crashed sample is recorded empty");
  assert.equal(winner.index, 2, "the gate-passer wins");
  assert.deepEqual(winner.agentResult, { tag: "win" });
});

// --- worktree isolation primitives (the per-sample sandbox) ------------------------------------------

function git(cwd, args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

test("worktree primitives: isolate a sample, capture its diff, replay onto the real tree", (t) => {
  const gitOk = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;
  if (!gitOk) return t.skip("git not available");

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "sampling-"));
  try {
    git(repo, ["init", "--initial-branch=main"]);
    git(repo, ["config", "user.email", "s@t.local"]);
    git(repo, ["config", "user.name", "Sampling"]);
    git(repo, ["config", "core.autocrlf", "false"]); // keep LF byte-for-byte through the diff round-trip on Windows
    fs.writeFileSync(path.join(repo, "foo.txt"), "A\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "init"]);

    const wt = path.join(repo, ".sample-wt");
    addWorktree(repo, wt);
    try {
      // The sample edits its ISOLATED worktree — the real tree is untouched.
      fs.writeFileSync(path.join(wt, "foo.txt"), "B\n");
      fs.writeFileSync(path.join(wt, "bar.txt"), "new file\n");
      assert.equal(fs.readFileSync(path.join(repo, "foo.txt"), "utf8"), "A\n", "real tree untouched during the sample");

      const diff = captureWorktreeDiff(wt);
      assert.match(diff, /foo\.txt/);
      assert.match(diff, /bar\.txt/, "new files are captured too");

      // Replay the winning sample's diff onto the real tree.
      const res = applyDiff(repo, diff);
      assert.equal(res.ok, true, res.error);
      assert.equal(fs.readFileSync(path.join(repo, "foo.txt"), "utf8"), "B\n", "modified file applied");
      assert.equal(fs.readFileSync(path.join(repo, "bar.txt"), "utf8"), "new file\n", "new file applied");
    } finally {
      removeWorktree(repo, wt);
    }
    assert.equal(fs.existsSync(wt), false, "worktree cleaned up");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

// FEATURE E (Qwen/CodeMonkeys): keep tests the majority of independent candidate solutions agree with; drop the
// ones most solutions fail (likely a wrong assertion).
test("selectConsensusTests: majority-passed tests are kept, majority-failed tests dropped", () => {
  const matrix = [
    { id: "t_ok", results: [true, true, true, false] }, // 3/4 pass -> consensus-correct, keep
    { id: "t_bad", results: [false, false, true, false] }, // 1/4 pass -> most disagree, drop
    { id: "t_split", results: [true, false] }, // 1/2 -> at the 0.5 majority, keep
    { id: "t_empty", results: [] } // no solutions ran it -> drop
  ];
  const { kept, dropped } = selectConsensusTests(matrix);
  assert.deepEqual(kept.map((t) => t.id).sort(), ["t_ok", "t_split"]);
  assert.deepEqual(dropped.map((t) => t.id).sort(), ["t_bad", "t_empty"]);
});

test("selectConsensusTests: minAgreement raises the bar", () => {
  const matrix = [{ id: "a", results: [true, true, false] }]; // 2/3 = 0.67
  assert.equal(selectConsensusTests(matrix, { minAgreement: 0.5 }).kept.length, 1);
  assert.equal(selectConsensusTests(matrix, { minAgreement: 0.75 }).kept.length, 0, "0.67 < 0.75 -> dropped");
  assert.deepEqual(selectConsensusTests([]), { kept: [], dropped: [] });
});

// GA #1: when no sample passes the gate, prefer the one with the highest partial-credit fitness (most tests passing).
test("selectBestSample: no gate-passer -> highest-fitness sample wins (GA partial-credit)", () => {
  const samples = [
    { index: 0, passed: false, edits: 2, diff: "d0", fitness: 3 },
    { index: 1, passed: false, edits: 2, diff: "d1", fitness: 9 }, // fixes more tests
    { index: 2, passed: false, edits: 2, diff: "d2", fitness: 7 }
  ];
  assert.equal(selectBestSample(samples).index, 1, "highest fitness wins over lowest index");
  // a gate-passer still trumps any fitness
  const withPasser = [...samples, { index: 3, passed: true, edits: 1, diff: "d3", fitness: 1 }];
  assert.equal(selectBestSample(withPasser).index, 3);
  // no fitness info anywhere -> unchanged (first non-empty / lowest index)
  const noFit = [{ index: 0, passed: false, edits: 2, diff: "a" }, { index: 1, passed: false, edits: 2, diff: "b" }];
  assert.equal(selectBestSample(noFit).index, 0);
});

// GA #2: crossover two disjoint-file patches into a valid child; refuse when they share a file.
test("crossoverDiffs: merges disjoint-file patches, refuses shared-file overlap", () => {
  const dA = "diff --git a/src/x.py b/src/x.py\n--- a/src/x.py\n+++ b/src/x.py\n@@ -1 +1 @@\n-a\n+b\n";
  const dB = "diff --git a/src/y.py b/src/y.py\n--- a/src/y.py\n+++ b/src/y.py\n@@ -1 +1 @@\n-c\n+d\n";
  const dSame = "diff --git a/src/x.py b/src/x.py\n--- a/src/x.py\n+++ b/src/x.py\n@@ -5 +5 @@\n-e\n+f\n";
  const merged = crossoverDiffs(dA, dB);
  assert.match(merged, /src\/x\.py/);
  assert.match(merged, /src\/y\.py/);
  assert.equal(crossoverDiffs(dA, dSame), null, "shared file -> null");
  assert.equal(crossoverDiffs("", dB), null, "empty input -> null");
});

test("crossoverDiffs: the merged child is a VALID applicable patch (git round-trip)", (t) => {
  const gitOk = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;
  if (!gitOk) return t.skip("git not available");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "crossover-"));
  try {
    git(repo, ["init", "--initial-branch=main"]);
    git(repo, ["config", "user.email", "x@t.local"]);
    git(repo, ["config", "user.name", "X"]);
    git(repo, ["config", "core.autocrlf", "false"]);
    fs.writeFileSync(path.join(repo, "x.txt"), "A\n");
    fs.writeFileSync(path.join(repo, "y.txt"), "C\n");
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "init"]);
    // sample 1 edits x.txt (in its worktree), sample 2 edits y.txt
    const wt1 = path.join(repo, ".wt1");
    const wt2 = path.join(repo, ".wt2");
    addWorktree(repo, wt1);
    addWorktree(repo, wt2);
    let diffA, diffB;
    try {
      fs.writeFileSync(path.join(wt1, "x.txt"), "B\n");
      fs.writeFileSync(path.join(wt2, "y.txt"), "D\n");
      diffA = captureWorktreeDiff(wt1);
      diffB = captureWorktreeDiff(wt2);
    } finally {
      removeWorktree(repo, wt1);
      removeWorktree(repo, wt2);
    }
    const child = crossoverDiffs(diffA, diffB);
    assert.ok(child, "disjoint diffs produce a child");
    const res = applyDiff(repo, child);
    assert.equal(res.ok, true, res.error);
    assert.equal(fs.readFileSync(path.join(repo, "x.txt"), "utf8"), "B\n", "sample 1's change applied");
    assert.equal(fs.readFileSync(path.join(repo, "y.txt"), "utf8"), "D\n", "sample 2's change applied");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

// GA #3: evolutionary best-of-N — breed the next generation from the fittest survivors when gen-0 doesn't pass.
test("resolveEvolve / resolveGenerations: off by default; generations clamped 1..5 (default 2)", () => {
  assert.equal(resolveEvolve({}), false);
  assert.equal(resolveEvolve({ RECKON_EVOLVE: "1" }), true);
  assert.equal(resolveGenerations({}), 2);
  assert.equal(resolveGenerations({ RECKON_GENERATIONS: "4" }), 4);
  assert.equal(resolveGenerations({ RECKON_GENERATIONS: "9" }), 5, "capped");
  assert.equal(resolveGenerations({ RECKON_GENERATIONS: "0" }), 1, "floored");
});

test("runEvolution: early-exits when a gen-0 fresh candidate passes the gate", async () => {
  const res = await runEvolution({
    populationSize: 3,
    generations: 2,
    runFresh: async (gen, i) => ({ passed: i === 1, edits: 1, diff: gitDiff(`src/f${i}.py`), fitness: i === 1 ? Infinity : i }),
    evalChild: async () => { throw new Error("should not breed"); },
    runMutation: async () => { throw new Error("should not mutate"); }
  });
  assert.equal(res.reason, "gate_passed");
  assert.equal(res.generationsRun, 0);
});

test("runEvolution: when gen-0 fails, crossover of the two fittest disjoint-file survivors passes", async () => {
  const calls = [];
  const res = await runEvolution({
    populationSize: 3,
    generations: 2,
    runFresh: async (gen, i) => {
      calls.push(`fresh:${gen}:${i}`);
      // three non-passers touching DIFFERENT files, ascending fitness
      return { passed: false, edits: 1, diff: gitDiff(`src/f${i}.py`), fitness: i + 3 };
    },
    evalChild: async (gen, i, childDiff) => {
      calls.push(`child:${gen}:${i}`);
      // the crossover of the two fittest survivors fixes everything
      return { passed: true, edits: 2, diff: childDiff, fitness: Infinity, agentResult: { bred: true } };
    },
    runMutation: async () => { throw new Error("should have passed on crossover before mutation"); }
  });
  assert.equal(res.reason, "crossover_passed");
  assert.equal(res.generationsRun, 1);
  assert.equal(res.winner.agentResult.bred, true);
  assert.ok(calls.filter((c) => c.startsWith("fresh:0")).length === 3, "ran the full gen-0 population");
});

test("runEvolution: nothing passes -> returns the best-fitness candidate seen (best_effort)", async () => {
  const res = await runEvolution({
    populationSize: 2,
    generations: 1,
    runFresh: async (gen, i) => ({ passed: false, edits: 1, diff: gitDiff(`src/g${i}.py`), fitness: i * 2 }),
    evalChild: async (gen, i, childDiff) => ({ passed: false, edits: 1, diff: childDiff, fitness: 1 }),
    runMutation: async () => ({ passed: false, edits: 1, diff: gitDiff("src/m.py"), fitness: 5 })
  });
  assert.equal(res.reason, "best_effort");
  assert.equal(res.winner.fitness, 5, "the highest-fitness candidate across all generations wins");
});

// FEATURE M (Agentless majority-vote): among a tier, the patch the most independent samples converged on wins.
test("selectBestSample: among passers, the consensus (most-voted) patch wins over a lone one", () => {
  const dupA = gitDiff("src/fix.mjs"); // 3 samples produce this exact patch
  const dupAvar = dupA.replace("index 111..222", "index aaa..bbb"); // same change, different hash
  const samples = [
    { index: 0, passed: true, edits: 2, diff: gitDiff("src/other.mjs") }, // a lone passer (1 vote)
    { index: 1, passed: true, edits: 2, diff: dupA },
    { index: 2, passed: true, edits: 2, diff: dupAvar }, // same normalized patch as #1 -> 2nd vote
    { index: 3, passed: true, edits: 2, diff: dupA } // 3rd vote for the consensus patch
  ];
  const w = selectBestSample(samples);
  assert.equal(normalizeDiffForDedup(w.diff), normalizeDiffForDedup(dupA), "the 3-vote consensus patch wins over the lone passer");
  assert.equal(w.index, 1, "consensus group's lowest-index representative");
});

test("selectBestSample: distinct passers (1 vote each) still pick lowest index (M is backward-compatible)", () => {
  const samples = [
    { index: 0, passed: false, edits: 9, diff: "d0" },
    { index: 1, passed: true, edits: 1, diff: gitDiff("a.mjs") },
    { index: 2, passed: true, edits: 5, diff: gitDiff("b.mjs") }
  ];
  assert.equal(selectBestSample(samples).index, 1, "no consensus -> lowest-index passer, as before");
});

// FEATURE #3 (anti-hack faithfulness judge panel over gate-passers).
test("resolveJudges: off by default; 'on' -> 3; an int is clamped 1..5", () => {
  assert.equal(resolveJudges({}), 0);
  assert.equal(resolveJudges({ RECKON_JUDGES: "0" }), 0);
  assert.equal(resolveJudges({ RECKON_JUDGES: "off" }), 0);
  assert.equal(resolveJudges({ RECKON_JUDGES: "on" }), 3);
  assert.equal(resolveJudges({ RECKON_JUDGES: "true" }), 3);
  assert.equal(resolveJudges({ RECKON_JUDGES: "2" }), 2);
  assert.equal(resolveJudges({ RECKON_JUDGES: "99" }), 5, "clamped to 5");
  assert.equal(resolveJudges({ RECKON_JUDGES: "junk" }), 0);
});

test("runJudgePanel: condemned only on a STRICT majority of refutes; a judge error is fail-open", async () => {
  const lenses = JUDGE_LENSES.slice(0, 3);
  // 2 of 3 refute -> condemned
  const twoRefute = await runJudgePanel({ diff: "d" }, { lenses, judge: (c, l) => ({ refuted: l.key !== "completeness", reason: "x" }) });
  assert.equal(twoRefute.refutedCount, 2);
  assert.equal(twoRefute.faithful, false);
  // 1 of 3 refute -> kept
  const oneRefute = await runJudgePanel({ diff: "d" }, { lenses, judge: (c, l) => ({ refuted: l.key === "reward-hack" }) });
  assert.equal(oneRefute.faithful, true);
  // a throwing judge counts as NOT refuted (never condemn on a fault)
  const errs = await runJudgePanel({ diff: "d" }, { lenses, judge: () => { throw new Error("boom"); } });
  assert.equal(errs.refutedCount, 0);
  assert.equal(errs.faithful, true);
});

test("selectBestSample: an unfaithful (panel-condemned) passer is deprioritised in favor of a faithful one", () => {
  const samples = [
    { index: 0, passed: true, edits: 2, diff: gitDiff("hack.mjs") },   // the gamed pass (condemned)
    { index: 1, passed: true, edits: 2, diff: gitDiff("real.mjs") }    // the faithful pass
  ];
  // without the panel, lowest-index passer (0) wins
  assert.equal(selectBestSample(samples).index, 0);
  // with sample 0 marked unfaithful, the faithful passer (1) wins
  assert.equal(selectBestSample(samples, { unfaithfulIndices: new Set([0]) }).index, 1);
  // if ALL passers are condemned, we still ship a passer (gate > opinion) — fall back to lowest index
  assert.equal(selectBestSample(samples, { unfaithfulIndices: new Set([0, 1]) }).index, 0);
});

test("runBestOfN: the judge panel deprioritises a gamed passer (>=2 passers, RECKON_JUDGES on)", async () => {
  // sample 0 passes by 'gaming' (judge refutes it), sample 1 passes faithfully (judge clears it)
  const { winner } = await runBestOfN({
    samples: 2,
    judges: 3,
    judge: (candidate) => ({ refuted: /HACK/.test(candidate.diff) }),
    runSample: async (i) => ({ passed: true, edits: 2, diff: i === 0 ? gitDiff("a.mjs", { body: "+HACK\n" }) : gitDiff("b.mjs") })
  });
  assert.equal(winner.index, 1, "the faithful passer wins over the gamed one");
});

test("runBestOfN: the panel does NOT run with a single passer (no choice to make)", async () => {
  let judged = 0;
  const { winner } = await runBestOfN({
    samples: 2,
    judges: 3,
    judge: () => { judged += 1; return { refuted: true }; },
    runSample: async (i) => (i === 0 ? { passed: true, edits: 2, diff: gitDiff("a.mjs") } : { passed: false, edits: 1, diff: gitDiff("b.mjs") })
  });
  assert.equal(judged, 0, "one passer -> no panel");
  assert.equal(winner.index, 0, "the sole passer is still selected");
});

// FEATURE #1 (judge-panel selection WITHOUT a gate): when nothing passed, a scoreCandidates panel picks the best.
test("runBestOfN: no gate-passer -> scoreCandidates judge panel selects the highest-scored candidate", async () => {
  let scored = 0;
  const { winner } = await runBestOfN({
    samples: 3,
    // no gate -> every sample is passed:false with a distinct diff
    runSample: async (i) => ({ passed: false, edits: 2, diff: gitDiff(`f${i}.mjs`) }),
    scoreCandidates: (cands) => { scored = cands.length; return cands.map((c) => (c.index === 2 ? 8 : 2)); }
  });
  assert.equal(scored, 3, "all distinct candidates are scored");
  assert.equal(winner.index, 2, "the highest-scored candidate wins");
});

test("runBestOfN: scoreCandidates is NOT consulted when a sample passed the gate (gate stays primary)", async () => {
  let called = false;
  const { winner } = await runBestOfN({
    samples: 2,
    runSample: async (i) => (i === 0 ? { passed: false, edits: 2, diff: gitDiff("a.mjs") } : { passed: true, edits: 2, diff: gitDiff("b.mjs") }),
    scoreCandidates: () => { called = true; return [9, 0]; }
  });
  assert.equal(called, false, "a gate-passer short-circuits judge selection");
  assert.equal(winner.index, 1, "the gate-passer wins regardless of judge scores");
});

test("runBestOfN: scoreCandidates with <2 distinct candidates falls back to normal selection", async () => {
  let called = false;
  const dup = gitDiff("same.mjs");
  const { winner } = await runBestOfN({
    samples: 2,
    runSample: async () => ({ passed: false, edits: 2, diff: dup }), // identical diffs -> 1 distinct candidate
    scoreCandidates: () => { called = true; return [5, 5]; }
  });
  assert.equal(called, false, "no judge panel with a single distinct candidate");
  assert.equal(winner.index, 0, "the sole candidate is selected");
});
