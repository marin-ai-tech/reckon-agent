// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { installFetchMock, setEnv, makeTempDir } from "./helpers.mjs";
import { stopResponse, editResponse, isToolRequest } from "./orchestration-helpers.mjs";
import { runBestOfNTask } from "../scripts/reckon-companion.mjs";

// FEEDBACK (audit #4 — orchestration wiring, slice 3 completion): the FULL best-of-N flow was untested end-to-end —
// worktree-per-sample, a REAL gate selecting the winner, and replaying the winner's diff onto the real tree. This
// drives runBestOfNTask against a real git repo with a scripted agent (each sample makes the same edit) and a real
// shell gate that passes only when the edit is present. runBestOfN runs samples SEQUENTIALLY, so the mock serves one
// agent run at a time. It asserts every observable: winner returned, diff replayed onto the main workspace, and no
// leaked worktrees.
function gitAvailable() {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
}
function git(cwd, args) { return spawnSync("git", args, { cwd, encoding: "utf8" }); }
function initRepo(cwd) {
  git(cwd, ["init", "--initial-branch=main"]);
  git(cwd, ["config", "user.email", "t@t.local"]);
  git(cwd, ["config", "user.name", "T"]);
}
function worktreeCount(repoRoot) {
  const r = git(repoRoot, ["worktree", "list", "--porcelain"]);
  return (r.stdout ?? "").split("\n").filter((l) => l.startsWith("worktree ")).length;
}

const skip = !gitAvailable();

test("best-of-N end-to-end: samples run in worktrees, the gate picks the winner, its diff is replayed, no worktree leak (audit #4)", { skip }, async () => {
  const dir = makeTempDir("reckon-bon-");
  // Each sample's agent makes exactly one edit (module.exports 1 → 2) then stops; a prior edit_file in the sent
  // history flips the reply to "stop" — robust for sequential samples.
  const mock = installFetchMock(async (_url, init) => {
    if (!isToolRequest(init)) return stopResponse();
    const body = JSON.parse(init.body);
    const alreadyEdited = (body.messages ?? []).some(
      (m) => m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.some((tc) => tc.function?.name === "edit_file")
    );
    return alreadyEdited ? stopResponse("done") : editResponse("base.js", "module.exports = 1;", "module.exports = 2;");
  });
  const restores = [
    setEnv("RECKON_API_KEY", "sk-test"),
    setEnv("RECKON_BASE_URL", "https://api.example.com"),
    setEnv("RECKON_SAMPLES", "2"),
    setEnv("RECKON_GATE_ALLOW_ZERO_TESTS", "1"), // the gate is a pure predicate (0 tests) — accept it
    setEnv("RECKON_JUDGES", undefined) // no judge panel: the gate is the arbiter (keeps the mock to agent turns only)
  ];
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "base.js"), "module.exports = 1;\n", "utf8");
    // A committed gate script: passes only when base.js has the edit. Present in every worktree (checked out at HEAD).
    fs.writeFileSync(path.join(dir, "check.js"), "const fs=require('fs');process.exit(fs.readFileSync('base.js','utf8').includes('module.exports = 2')?0:1);\n", "utf8");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-m", "init"]);

    const before = worktreeCount(dir);
    const runOptions = {
      initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "bump the export from 1 to 2 in base.js" }],
      model: "deepseek-v4-flash",
      thinking: { type: "disabled" },
      write: true,
      maxIterations: 6
    };
    const gateChain = [{ name: "probe", command: "node check.js" }];

    const winner = await runBestOfNTask({ runOptions, workspaceRoot: dir, gateChain, onProgress: null, methodId: null });

    assert.ok(winner, "a winner agentResult is returned");
    assert.ok((winner.editsApplied ?? 0) >= 1, "the winning sample applied the edit");
    assert.equal(fs.readFileSync(path.join(dir, "base.js"), "utf8").trim(), "module.exports = 2;", "the winner's diff was replayed onto the REAL workspace");
    assert.equal(worktreeCount(dir), before, "every sample worktree was cleaned up (no leak) — back to the main worktree");
  } finally {
    for (const r of restores) r();
    mock.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("best-of-N end-to-end: when NO sample passes the gate, nothing is falsely replayed onto the tree (audit #4)", { skip }, async () => {
  const dir = makeTempDir("reckon-bon-");
  // The agent never edits — every sample only reads — so no sample can pass the gate.
  const mock = installFetchMock(async (_url, init) => (isToolRequest(init)
    ? editResponse("base.js", "NOPE-does-not-match", "x") // an edit whose old_string never matches → 0 edits
    : stopResponse()));
  const restores = [
    setEnv("RECKON_API_KEY", "sk-test"),
    setEnv("RECKON_BASE_URL", "https://api.example.com"),
    setEnv("RECKON_SAMPLES", "2"),
    setEnv("RECKON_GATE_ALLOW_ZERO_TESTS", "1"),
    setEnv("RECKON_JUDGES", undefined)
  ];
  try {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "base.js"), "module.exports = 1;\n", "utf8");
    fs.writeFileSync(path.join(dir, "check.js"), "const fs=require('fs');process.exit(fs.readFileSync('base.js','utf8').includes('module.exports = 2')?0:1);\n", "utf8");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-m", "init"]);
    const before = worktreeCount(dir);

    const runOptions = {
      initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "bump the export" }],
      model: "deepseek-v4-flash", thinking: { type: "disabled" }, write: true, maxIterations: 4
    };
    const result = await runBestOfNTask({ runOptions, workspaceRoot: dir, gateChain: [{ name: "probe", command: "node check.js" }], onProgress: null, methodId: null });

    assert.equal(fs.readFileSync(path.join(dir, "base.js"), "utf8").trim(), "module.exports = 1;", "the real workspace is untouched — no false replay when nothing passed");
    assert.equal(result.stopReason, "no_sample", "reported no viable sample");
    assert.equal(worktreeCount(dir), before, "no worktree leak even on the all-fail path");
  } finally {
    for (const r of restores) r();
    mock.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── positional bias in the comparative judge fallback (ADOPTED FROM llm-as-a-verifier, v3.60.0) ────
//
// Their Probabilistic Pivot Tournament opens with a "ring pass comparing adjacent candidates to cancel positional
// bias". The tournament solves an O(N²) cost problem we do not have — N is 2–5, and our PRIMARY judge path scores
// candidates INDEPENDENTLY through the logprob expectation, so no ordering exists to bias. What transfers is the
// bias observation, and it lands on the comparative FALLBACK: it built one prompt with CANDIDATE 1..N in index
// order and sent it three times. Three votes on an identical ordering do not average a bias away — they repeat
// it, and under prefix caching the three replies are close to one reply paid for three times.
//
// Worth recording alongside: their self-verification numbers are on deepseek-v4-flash, our own model, with the
// SAME model as verifier — best-of-5 lifts 78.7% Pass@1 to 88.0% (oracle 96.6%). Direct evidence for the
// best-of-N design, and an honest counterweight to rejudge's cross-model argument.
import { rotateOrder, remapScores } from "../scripts/lib/sampling.mjs";

test("rotateOrder: every candidate gets a different slot each vote, and the cycle closes", () => {
  assert.deepEqual(rotateOrder(3, 0), [0, 1, 2]);
  assert.deepEqual(rotateOrder(3, 1), [1, 2, 0]);
  assert.deepEqual(rotateOrder(3, 2), [2, 0, 1]);
  assert.deepEqual(rotateOrder(3, 3), [0, 1, 2], "the cycle closes rather than running off the end");
  // Across the three votes actually used, each candidate occupies each position exactly once — which is what
  // makes averaging the votes cancel the bias instead of repeating it.
  const slots = [0, 1, 2].map((c) => [0, 1, 2].map((v) => rotateOrder(3, v).indexOf(c)).sort());
  for (const s of slots) assert.deepEqual(s, [0, 1, 2]);
  assert.deepEqual(rotateOrder(0, 1), [], "no candidates, no ordering, no crash");
  assert.deepEqual(rotateOrder(2, -1), [1, 0], "a negative vote index still rotates");
});

test("remapScores: presentation order is translated back, and a ragged reply cannot shift scores", () => {
  const order = rotateOrder(3, 1); // shows candidates 1, 2, 0
  assert.deepEqual(remapScores([9, 1, 5], order), [5, 9, 1], "the 9 belongs to candidate 1, not candidate 0");
  // The failure mode a careless rotation creates: a short reply silently assigning every score to the wrong
  // candidate. A missing slot contributes nothing instead.
  assert.deepEqual(remapScores([9], order), [null, 9, null]);
  assert.deepEqual(remapScores([9, "x", 5], order), [5, 9, null], "a non-numeric slot is dropped, not coerced");
  assert.deepEqual(remapScores(null, order), [null, null, null]);
  assert.deepEqual(remapScores([1, 2, 3], null), []);
  // Identity rotation is the old behaviour exactly — the change can never be worse than what it replaced.
  assert.deepEqual(remapScores([7, 8, 9], rotateOrder(3, 0)), [7, 8, 9]);
});

// ── FEEDBACK (harness v3.60.0 §1) — `null` is "no score", not zero ────────────────────────────────
//
// `remapScores` promised that a missing slot "contributes nothing rather than shifting every score onto the wrong
// candidate". It held for a short array and for `undefined`, and not for `null`: `Number(null)` is 0, 0 is
// finite, and the guard let it through — so a judge that declined to score a candidate handed it the LOWEST
// possible score, three votes running. `{"scores": [8, null, 7]}` is a well-formed reply, and JSON `null` is the
// only way to say "no score" in a format where `undefined` does not exist.
//
// The tester found ONE instance. The class is `Number.isFinite(Number(x))` doing double duty as "is a number" and
// "was provided", and the worst instance was elsewhere — see acceptance.test.mjs for the timed-out command.
import { providedNumber, providedNumberIs } from "../scripts/lib/num.mjs";

test("a declined score contributes nothing — the case the harness reported, verbatim", () => {
  const order = rotateOrder(3, 0);
  assert.deepEqual(remapScores([8, null, 7], order), [8, null, 7], "JSON null is a declined score, not a zero");
  assert.deepEqual(remapScores([8, undefined, 7], order), [8, null, 7], "and it now reads the same as undefined");
  // A real zero is still a real zero: the fix must not start discarding scores a judge actually gave.
  assert.deepEqual(remapScores([8, 0, 7], order), [8, 0, 7]);
  assert.deepEqual(remapScores(["8", "0"], rotateOrder(2, 0)), [8, 0], "numeric strings are provided numbers");
});

test("providedNumber: absent is absent, whatever shape the absence arrives in", () => {
  for (const absent of [null, undefined, "", "   ", [], {}, true, false, NaN, Infinity, "abc"]) {
    assert.equal(providedNumber(absent), null, JSON.stringify(absent) ?? String(absent));
  }
  assert.equal(providedNumber(0), 0);
  assert.equal(providedNumber(-2.5), -2.5);
  assert.equal(providedNumber(" 7 "), 7);
  assert.equal(providedNumberIs(0, 0), true);
  assert.equal(providedNumberIs(null, 0), false, "the whole point: null is never equal to zero");
  assert.equal(providedNumberIs("0", 0), true);
  assert.equal(providedNumberIs(1, 0), false);
});
