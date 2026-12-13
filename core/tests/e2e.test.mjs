// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * End-to-end test against the real DeepSeek API.
 *
 * Storyline: DeepSeek plays "spec writer + implementer + reviewer" for a small CLI
 * number-guessing game. Across one resumed thread it produces SPEC.md, game.js, and
 * test.js. Then we ask it for a plain review of the resulting tree, and an
 * adversarial review that must return structured JSON.
 *
 * Skipped automatically when RECKON_API_KEY is unset. Otherwise this hits the
 * live API and may take a minute or two.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { listThreads } from "../scripts/lib/threads.mjs";
import { listJobs } from "../scripts/lib/state.mjs";
import { makeTempDir } from "./helpers.mjs";
import { e2eSkip, extractJson, gitInit, runCompanion } from "./e2e-helpers.mjs";

const TEST_TIMEOUT_MS = 10 * 60 * 1000;

const { skip, reason } = e2eSkip();

test("E2E: spec → game → tests → reviews against the live DeepSeek API", { skip, timeout: TEST_TIMEOUT_MS }, async () => {
  if (skip) {
    console.log(`[e2e] skipped: ${reason}`);
    return;
  }

  // Isolate plugin state and create a clean git workspace.
  const pluginDataDir = makeTempDir("deepseek-e2e-state-");
  const workspaceDir = makeTempDir("deepseek-e2e-workspace-");
  const childEnv = {
    ...process.env,
    CLAUDE_PLUGIN_DATA: pluginDataDir,
    // FEEDBACK EM1: this is a MULTI-STEP workflow — step 1 builds the game (its prompt mentions tests) and a
    // LATER step writes them, so per-step "changed source but no test" is expected here, not a failure. The
    // opt-out keeps the workflow e2e testing pipeline mechanics rather than per-step test-completeness.
    RECKON_ALLOW_MISSING_TESTS: "1"
  };

  // listThreads / listJobs in this test process read CLAUDE_PLUGIN_DATA from process.env.
  const previousPluginData = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = pluginDataDir;

  try {
    gitInit(workspaceDir);

    // --- Setup ping ---
    const setup = runCompanion(["setup", "--json"], { cwd: workspaceDir, env: childEnv });
    assert.equal(setup.status, 0, `setup stderr: ${setup.stderr}`);
    const setupPayload = JSON.parse(setup.stdout);
    assert.equal(setupPayload.ready, true, `setup not ready: ${JSON.stringify(setupPayload, null, 2)}`);
    assert.equal(setupPayload.auth.set, true);
    assert.equal(setupPayload.api.available, true);

    // --- Step 1: write SPEC.md + game.js via rescue (write mode) ---
    const prompt1 = [
      "You are a senior CLI game designer.",
      "Use the write_file tool to create exactly two files in the workspace root:",
      "  1. SPEC.md — concise spec for a Node.js console 'guess the number' game (target 1..100, max 7 attempts, says 'higher'/'lower', tracks attempts).",
      "  2. game.js — a CommonJS (`require`) Node.js implementation. It must export a pure helper `evaluateGuess(target, guess)` that returns the string 'correct', 'higher', or 'lower', so it can be unit-tested without the interactive loop. Use `module.exports = { evaluateGuess }`. Put any interactive readline loop inside a `function main()`, and only call main() when `require.main === module`.",
      "Keep both files short and self-contained. Then call the `finish` tool with a one-line summary.",
      "Do not run any commands; just write the files and finish."
    ].join("\n");
    const step1 = runCompanion(["task", "--write", "--model", "flash", prompt1], { cwd: workspaceDir, env: childEnv });
    assert.equal(step1.status, 0, `step1 stderr: ${step1.stderr}\nstdout: ${step1.stdout}`);

    const specPath = path.join(workspaceDir, "SPEC.md");
    const gamePath = path.join(workspaceDir, "game.js");
    assert.ok(fs.existsSync(specPath), "SPEC.md should exist after step 1");
    assert.ok(fs.existsSync(gamePath), "game.js should exist after step 1");

    const specText = fs.readFileSync(specPath, "utf8");
    const gameText = fs.readFileSync(gamePath, "utf8");
    assert.ok(specText.length > 50, "SPEC.md should have real content");
    assert.match(gameText, /readline|process\.stdin|evaluateGuess/i, "game.js should look like the intended game");

    // Syntactic check on the generated JS — proves the model wrote valid Node.
    const syntaxCheck = spawnSync(process.execPath, ["--check", gamePath], { encoding: "utf8" });
    assert.equal(syntaxCheck.status, 0, `game.js failed --check: ${syntaxCheck.stderr}`);

    // Threads dir should now hold exactly one thread.
    const threadsAfterStep1 = listThreads(workspaceDir);
    assert.equal(threadsAfterStep1.length, 1, "should have one thread after first rescue");
    const threadId = threadsAfterStep1[0].id;
    assert.ok(threadsAfterStep1[0].messages.length >= 2, "thread should contain conversation");

    // --- Step 2: resume the same thread to add tests ---
    const prompt2 = [
      "Continuing the same project, add one more file:",
      "  - test.js — a CommonJS file that uses `node:test` and `node:assert/strict` to `require('./game.js')` and assert at least three cases for `evaluateGuess`: a correct guess, a guess too low, and a guess too high.",
      "Do not modify SPEC.md or game.js. Use write_file, then call finish."
    ].join("\n");
    const step2 = runCompanion(["task", "--write", "--resume", "--model", "flash", prompt2], { cwd: workspaceDir, env: childEnv });
    assert.equal(step2.status, 0, `step2 stderr: ${step2.stderr}\nstdout: ${step2.stdout}`);

    const testPath = path.join(workspaceDir, "test.js");
    assert.ok(fs.existsSync(testPath), "test.js should exist after resumed step");
    const testText = fs.readFileSync(testPath, "utf8");
    assert.match(testText, /evaluateGuess/, "test.js should reference the exported helper");
    assert.match(testText, /node:test/i, "test.js should use node:test");

    // Still exactly one thread; it just grew.
    const threadsAfterStep2 = listThreads(workspaceDir);
    assert.equal(threadsAfterStep2.length, 1, "resume should reuse the same thread");
    assert.equal(threadsAfterStep2[0].id, threadId, "thread id should be stable across resume");
    assert.ok(
      threadsAfterStep2[0].messages.length > threadsAfterStep1[0].messages.length,
      "resumed thread should have grown"
    );

    // --- Status: two completed task jobs ---
    const statusJson = runCompanion(["status", "--json"], { cwd: workspaceDir, env: childEnv });
    assert.equal(statusJson.status, 0, statusJson.stderr);
    const statusPayload = JSON.parse(statusJson.stdout);
    assert.equal(statusPayload.running.length, 0);
    const finishedTaskJobs = [statusPayload.latestFinished, ...statusPayload.recent]
      .filter(Boolean)
      .filter((job) => job.jobClass === "task");
    assert.ok(finishedTaskJobs.length >= 2, `expected at least 2 finished task jobs, got ${finishedTaskJobs.length}`);
    for (const job of finishedTaskJobs) {
      assert.equal(job.status, "completed", `task ${job.id} should be completed`);
      assert.equal(job.threadId, threadId, "task jobs should share the resumed thread");
    }

    // --- Result: latest finished job ---
    const resultRendered = runCompanion(["result"], { cwd: workspaceDir, env: childEnv });
    assert.equal(resultRendered.status, 0, resultRendered.stderr);
    assert.match(resultRendered.stdout, new RegExp(threadId), "result should reference the thread");

    // --- Commit baseline so review has a stable working tree to compare against ---
    spawnSync("git", ["add", "-A"], { cwd: workspaceDir });
    spawnSync("git", ["commit", "-m", "baseline: spec + game + tests"], {
      cwd: workspaceDir,
      env: { ...process.env, GIT_AUTHOR_NAME: "E2E", GIT_AUTHOR_EMAIL: "e2e@test.local", GIT_COMMITTER_NAME: "E2E", GIT_COMMITTER_EMAIL: "e2e@test.local" }
    });

    // Introduce a deliberate, small "change" to review.
    fs.appendFileSync(path.join(workspaceDir, "SPEC.md"), "\n## Open question\n- Should we accept guesses outside 1..100 silently?\n");

    // --- Plain review ---
    const review = runCompanion(["review", "--scope", "working-tree", "--json"], {
      cwd: workspaceDir,
      env: childEnv
    });
    assert.equal(review.status, 0, `review stderr: ${review.stderr}\nstdout: ${review.stdout}`);
    const reviewPayload = JSON.parse(review.stdout);
    assert.equal(reviewPayload.review, "Review");
    assert.ok(
      typeof reviewPayload.reckon.stdout === "string" && reviewPayload.reckon.stdout.trim().length > 0,
      "plain review should return non-empty text"
    );

    // --- Adversarial review (structured JSON) ---
    // Default is v4-pro + reasoning_effort max; pin flash here to keep the e2e fast and cheap.
    const adversarial = runCompanion(
      ["adversarial-review", "--scope", "working-tree", "--model", "flash", "--json", "challenge the input validation"],
      { cwd: workspaceDir, env: childEnv }
    );
    assert.equal(adversarial.status, 0, `adversarial stderr: ${adversarial.stderr}\nstdout: ${adversarial.stdout}`);
    const adversarialPayload = JSON.parse(adversarial.stdout);
    assert.equal(adversarialPayload.review, "Adversarial Review");
    const parsed = adversarialPayload.result ?? extractJson(adversarialPayload.reckon?.stdout ?? "");
    assert.ok(parsed && typeof parsed === "object", "adversarial review should return a structured object");
    assert.ok(
      ["approve", "needs-attention"].includes(parsed.verdict),
      `verdict should be one of approve/needs-attention, got ${parsed.verdict}`
    );
    assert.ok(typeof parsed.summary === "string" && parsed.summary.length > 0, "summary required");
    assert.ok(Array.isArray(parsed.findings), "findings should be an array");

    // --- Final accounting: one shared thread, jobs include 2 tasks + 1 review + 1 adversarial-review ---
    const jobs = listJobs(workspaceDir);
    const taskJobs = jobs.filter((j) => j.jobClass === "task");
    const reviewJobs = jobs.filter((j) => j.jobClass === "review");
    assert.equal(taskJobs.length, 2, "exactly 2 task jobs");
    assert.equal(reviewJobs.length, 2, "exactly 2 review jobs (plain + adversarial)");
    for (const job of jobs) {
      assert.equal(job.status, "completed", `${job.id} should be completed`);
    }

    console.log("[e2e] generated artifacts:");
    console.log(`  SPEC.md       (${fs.statSync(specPath).size} bytes)`);
    console.log(`  game.js       (${fs.statSync(gamePath).size} bytes)`);
    console.log(`  test.js       (${fs.statSync(testPath).size} bytes)`);
    console.log(`  thread        ${threadId}`);
    console.log(`  jobs          ${jobs.map((j) => `${j.id}(${j.kindLabel})`).join(", ")}`);
    console.log(`  adversarial verdict: ${parsed.verdict}, findings: ${parsed.findings.length}`);

    // Bonus: run the generated test.js, if syntax is okay and node:test is in there.
    const runTestJs = spawnSync(process.execPath, ["--test", testPath], {
      cwd: workspaceDir,
      encoding: "utf8",
      timeout: 60_000
    });
    console.log(`[e2e] node --test test.js exit=${runTestJs.status}`);
    if (runTestJs.status !== 0) {
      console.log(`[e2e] generated test output:\n${runTestJs.stdout}\n${runTestJs.stderr}`);
    }
  } finally {
    if (previousPluginData === undefined) {
      delete process.env.CLAUDE_PLUGIN_DATA;
    } else {
      process.env.CLAUDE_PLUGIN_DATA = previousPluginData;
    }
    fs.rmSync(pluginDataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});
