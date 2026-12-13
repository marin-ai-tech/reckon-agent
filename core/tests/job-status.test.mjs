// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.175.0 (field, project A — R5, the 2026-09-23 field feedback): `status --json` carried no
// counters — the orchestrator grepped the job log for the iteration, the edits, the gate's state and the cost,
// and tripped on the `Cancel: /reckon:cancel …` line. The job record now carries `counters` and `method` from
// the progress stream, `watch <job>` streams the log as it lands, and the text status has no cancel line.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { createJobProgressUpdater, runTrackedJob } from "../scripts/lib/tracked-jobs.mjs";
import { parseJobLogLine } from "../scripts/lib/job-control.mjs";
import { listJobs, readJobFile, resolveJobFile, resolveJobsDir, writeJobFile } from "../scripts/lib/state.mjs";
import { withTempPluginData, withTempWorkspace, withModelServer, runCompanion, childEnv, setEnv, scaled } from "./helpers.mjs";

// ── the record ───────────────────────────────────────────────────────────────────────────────────────────────────

test("createJobProgressUpdater: the agent's and the companion's counters compose on one record; the method lands once", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      writeJobFile(cwd, "task-1", { id: "task-1", status: "running" });
      const update = createJobProgressUpdater(cwd, "task-1");
      update({ message: "Iteration 3/12.", phase: "thinking", counters: { iteration: 3, budget: 12, edits: 2, files: 1, cost_usd: 0.01, elapsed_ms: 5000 } });
      update({ message: "Exit gate chain (build · unit): running.", counters: { gate: { step: "build", status: "running", loop: 0 } } });
      update({ message: "Methodology: auto→tdd — test-first (TDD).", method: "auto→tdd" });
      update({ message: "Iteration 4/12.", phase: "thinking", counters: { iteration: 4, budget: 12, edits: 3, files: 2, cost_usd: 0.02, elapsed_ms: 7000 } });
      const stored = readJobFile(resolveJobFile(cwd, "task-1"));
      assert.deepEqual(stored.counters, {
        done: null,
        iteration: 4,
        budget: 12,
        edits: 3,
        files: 2,
        cost_usd: 0.02,
        elapsed_ms: 7000,
        gate: { step: "build", status: "running", loop: 0 }
      });
      assert.equal(stored.method, "auto→tdd");
      const listed = listJobs(cwd).find((j) => j.id === "task-1");
      assert.deepEqual(listed.counters, stored.counters, "the state list carries the same counters (status --json without an id)");
      assert.equal(listed.method, "auto→tdd");
      // A plain string event and an event without counters change nothing about them.
      update("Reasoning…");
      update({ message: "Plan reviewed.", phase: "editing" });
      assert.deepEqual(readJobFile(resolveJobFile(cwd, "task-1")).counters, stored.counters);
    });
  });
});

test("runTrackedJob: the completion record carries `done` from the verdict and keeps the counters and the method", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      const runWith = async (id, payload) => {
        await runTrackedJob({ id, workspaceRoot: cwd, kind: "task", title: "T" }, async () => {
          const update = createJobProgressUpdater(cwd, id);
          update({ message: "Iteration 1/12.", counters: { iteration: 1, budget: 12, edits: 0, files: 0, cost_usd: null, elapsed_ms: 10 } });
          update({ message: "Methodology: reproduce — reproduce-first (issue-only).", method: "reproduce" });
          return { exitStatus: 0, payload, rendered: "ok", summary: "ok", iterations: 1, usage: null };
        });
        return readJobFile(resolveJobFile(cwd, id));
      };
      const done = await runWith("task-2", { verdict: { done: true, reasons: [] } });
      assert.equal(done.status, "completed");
      assert.equal(done.counters.done, true);
      assert.equal(done.counters.iteration, 1, "the counters the stream wrote survive the completion write");
      assert.equal(done.method, "reproduce");
      assert.equal(listJobs(cwd).find((j) => j.id === "task-2").counters.done, true, "and so does the state list");
      const notDone = await runWith("task-3", { verdict: { done: false, reasons: [{ text: "the gate is red" }] } });
      assert.equal(notDone.counters.done, false);
      const noVerdict = await runWith("task-4", {});
      assert.equal(noVerdict.counters.done, null, "no verdict, no boolean");
    });
  });
});

test("parseJobLogLine: a log line becomes { at, message }; a block's body line has at: null", () => {
  assert.deepEqual(parseJobLogLine("[2026-09-24T10:00:00.000Z] Iteration 3/12."), { at: "2026-09-24T10:00:00.000Z", message: "Iteration 3/12." });
  assert.deepEqual(parseJobLogLine('  "summary": "done"'), { at: null, message: '  "summary": "done"' });
  assert.deepEqual(parseJobLogLine("[not a date] x"), { at: null, message: "[not a date] x" });
  assert.deepEqual(parseJobLogLine("[2026-09-24T10:00:00.000Z] Exit gate chain: running.\r"), { at: "2026-09-24T10:00:00.000Z", message: "Exit gate chain: running." });
});

// ── end to end: a companion run, read through `status --json` and `watch` while it runs ─────────────────────────

const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const USAGE = { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 };
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }], usage: USAGE }];
const toolEvents = (calls) => [
  { choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }], usage: USAGE }
];
const RUN_ENV = {
  // cost-cap: the local provider has no trusted built-in price. This fixture asserts a POSITIVE measured cost,
  // so give it explicit operator rates; unknown-priced providers must continue to surface null in the product.
  RECKON_PRICE_INPUT_HIT: "1",
  RECKON_PRICE_INPUT_MISS: "1",
  RECKON_PRICE_OUTPUT: "1",
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off",
  RECKON_MAX_GATE_LOOPS: "3"
};
// The spec's line for run 2's brief — the chooser names the word, the arms are what tdd + a gate turn on.
const RUN2_METHOD_LINE =
  "Methodology: auto→tdd — test-first (TDD), chosen by the words «unit-тесты» (RECKON_METHOD unset). Arms: a covering test is required " +
  "(NOT DONE without one); pre-existing tests are read-only; broad-regression before the first finish; the exit gate decides DONE.";
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
const inGateLoop = (body) => body.includes("is the exit gate for this task, and it is currently FAILING");

const TEST_SRC = [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'import { add } from "./calc.js";',
  "",
  'test("add returns the sum", () => {',
  "  assert.equal(add(2, 3), 5);",
  "});",
  ""
].join("\n");

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "calc.js"), "export function add(a, b) {\n  return a - b;\n}\n", "utf8");
  // The build step takes three seconds, so a watcher started during the run has a window to see its end.
  fs.writeFileSync(path.join(cwd, "build.mjs"), 'setTimeout(() => { console.log("built"); process.exit(0); }, 3000);\n', "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

// A model that writes the unit test the brief asked for and finishes; sent back by the red gate, it fixes add().
function writesTheTestThenFixesInTheLoop(cwd) {
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    if (!inGateLoop(body)) {
      if (!fs.existsSync(path.join(cwd, "calc.test.mjs"))) {
        return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "calc.test.mjs", content: TEST_SRC }) }]);
      }
      return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Wrote the unit test for add() in calc.test.mjs." }) }]);
    }
    if (fs.readFileSync(path.join(cwd, "calc.js"), "utf8").includes("a - b")) {
      return toolEvents([{ name: "edit_file", arguments: JSON.stringify({ path: "calc.js", old_string: "a - b", new_string: "a + b" }) }]);
    }
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Fixed add() to return the sum; the unit test passes." }) }]);
  };
}

async function waitFor(probe, timeoutMs, everyMs = 300) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`waitFor: nothing after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

test(
  "e2e: counters in `status --json` while the run is in flight and after it; `watch` follows the run to its end; the text status",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedRepo(cwd);
      const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(cwd, ".plugin-data"));
      try {
        let observeReady=false,releaseObservation;
        const observation=new Promise(resolve=>{releaseObservation=resolve;});
        const scripted=writesTheTestThenFixesInTheLoop(cwd);
        // v3.204.0: a valid first-loop snapshot can have edits=0 immediately
        // after counters reset. Hold the fixture's post-edit finish reply instead
        // of racing a poll against that reset or waiting on the asserted fields.
        const controlled=async body=>{
          if(inGateLoop(body)&&isAgentRequest(JSON.parse(body))&&!fs.readFileSync(path.join(cwd,"calc.js"),"utf8").includes("a - b")){
            observeReady=true;await observation;
          }
          return scripted(body);
        };
        await withModelServer(controlled, async (base) => {
          const env = childEnv(cwd, base, RUN_ENV);
          const status = async (...extra) => {
            // v3.187.0 (chat-polish, TEST-1): every bound in this test is the test's own wait (scaled); the watchers'
            // --timeout-ms 600000 is a product argument and stays.
            const r = await runCompanion(["status", ...extra, "--cwd", cwd], { cwd, env, timeout: scaled(120_000) });
            return r;
          };
          const run = runCompanion(
            ["task", "--write", "--method", "auto", "--until-all", "build=node build.mjs", "--until-all", "unit=node --test calc.test.mjs", "--max-iterations", "12", "--cwd", cwd, "напиши unit-тесты плагина"],
            { cwd, env, timeout: scaled(900_000) }
          );
          const jobsDir = resolveJobsDir(cwd);
          // The job is watchable once the state list carries it (the same list `status` and `watch` resolve from).
          const jobId = await waitFor(() => listJobs(cwd).find((j) => /^task-/.test(String(j.id)))?.id ?? null, scaled(120_000));
          // Two watchers from (almost) the start: the plain stream, and the machine-readable one.
          const watch = runCompanion(["watch", jobId, "--timeout-ms", "600000", "--cwd", cwd], { cwd, env, timeout: scaled(900_000) });
          const watchJson = runCompanion(["watch", jobId, "--json", "--timeout-ms", "600000", "--cwd", cwd], { cwd, env, timeout: scaled(900_000) });
          // The barrier is an independent model-protocol fact, not a predicate
          // on edits/files/done. All original state assertions remain below.
          let inFlight;
          try {
          await waitFor(()=>observeReady,scaled(600_000));
          inFlight=JSON.parse((await status(jobId,"--json")).stdout).job;
          assert.equal(inFlight.status,"running");
          assert.equal(inFlight.counters.done, null, "done is null while the job runs");
          assert.deepEqual(inFlight.counters.gate, { step: "unit", status: "red", loop: 1 });
          assert.ok(inFlight.counters.iteration >= 1, JSON.stringify(inFlight.counters));
          assert.equal(inFlight.counters.budget, 12);
          assert.ok(inFlight.counters.edits >= 1 && inFlight.counters.files >= 1, JSON.stringify(inFlight.counters));
          assert.ok(typeof inFlight.counters.cost_usd === "number" && inFlight.counters.cost_usd > 0, JSON.stringify(inFlight.counters));
          assert.ok(inFlight.counters.elapsed_ms > 0);
          assert.equal(inFlight.method, "auto→tdd");
          } finally { releaseObservation(); }

          const finished = await run;
          assert.equal(finished.timedOut, false, "the run took longer than 900 s");
          const out = `${finished.stdout}\n${finished.stderr}`;
          assert.ok(/Verdict: ✅ DONE/.test(out), out);
          // R9: the methodology, its chooser and what it arms — the spec's line, verbatim, in the first log lines.
          const methodLines = out.split(/\r?\n/).filter((l) => l.includes("Methodology: ")).map((l) => l.replace(/^\[[^\]]*\] /, "").trim());
          assert.ok(methodLines.includes(RUN2_METHOD_LINE), `expected ${JSON.stringify(RUN2_METHOD_LINE)}\ngot ${JSON.stringify(methodLines)}`);
          assert.equal(JSON.parse((await status(jobId, "--json")).stdout).job.method, "auto→tdd");

          // After the run: the last gate run's colour and the verdict's boolean.
          const after = JSON.parse((await status(jobId, "--json")).stdout).job;
          assert.equal(after.status, "completed");
          assert.deepEqual(after.counters.gate, { step: "unit", status: "green", loop: 1 });
          assert.equal(after.counters.done, true);
          const listed = JSON.parse((await status("--json")).stdout);
          const row = [...(listed.running ?? []), ...(listed.recent ?? []), listed.latestFinished].filter(Boolean).find((j) => j.id === jobId);
          assert.ok(row?.counters?.done === true, `status --json lists the counters on every job: ${JSON.stringify(row?.counters)}`);

          // The text status: the methodology beside the phase, no cancel line.
          const text = (await status(jobId)).stdout;
          assert.match(text, /^  - \*\*Methodology:\*\* auto→tdd$/m);
          assert.doesNotMatch(text, /reckon:cancel/);

          // The watchers: every line written after they started, in order, and exit 0 once the job completed.
          const watched = await watch;
          assert.equal(watched.status, 0, `watch exit ${watched.status}: ${watched.stderr}`);
          const lines = watched.stdout.split(/\r?\n/).filter(Boolean);
          assert.ok(lines.every((l) => /^\[\d{4}-\d\d-\d\dT[^\]]+\] /.test(l) || !l.startsWith("[")), "the log's own form");
          const idx = (re) => lines.findIndex((l) => re.test(l));
          const lastIdx = (re) => lines.length - 1 - [...lines].reverse().findIndex((l) => re.test(l));
          const resuming = idx(/Resuming to satisfy the exit gate/);
          const holdRate = lastIdx(/Hold fire-rate/); // the fix-loop segment's own, after the resume
          const gateGreen = idx(/Exit gate chain .*passed after 1 fix loop/);
          assert.ok(resuming >= 0 && holdRate > resuming && gateGreen > holdRate, `order: resuming ${resuming}, hold ${holdRate}, gate ${gateGreen}\n${lines.join("\n")}`);
          const logText = fs.readFileSync(path.join(jobsDir, `${jobId}.log`), "utf8");
          const logLines = logText.split(/\r?\n/).filter(Boolean);
          const firstWatched = logLines.indexOf(lines[0]);
          assert.ok(firstWatched > 0, "the watcher started after the log had begun and printed nothing from before");
          assert.deepEqual(lines, logLines.slice(firstWatched), "every line after the start, in order, none twice");

          const watchedJson = await watchJson;
          assert.equal(watchedJson.status, 0);
          const objects = watchedJson.stdout.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
          assert.ok(objects.length > 0);
          assert.ok(objects.every((o) => "at" in o && typeof o.message === "string"));
          const iteration = objects.find((o) => /^Iteration \d+\/12\.$/.test(o.message));
          assert.ok(iteration && Number.isFinite(Date.parse(iteration.at)), JSON.stringify(objects.slice(0, 5)));
        });
      } finally {
        restore();
      }
    });
  }
);

// R9: an operator's explicit method names the flag as its chooser, and reproduce's arms without a gate.
test("e2e: `--method reproduce` — the line names the flag and what reproduce arms", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const finishes = (body) => (isAgentRequest(JSON.parse(body)) ? toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Looked, nothing to do." }) }]) : textEvents("ok"));
    await withModelServer(finishes, async (base) => {
      const env = childEnv(cwd, base, RUN_ENV);
      const r = await runCompanion(["task", "--write", "--method", "reproduce", "--max-iterations", "3", "--cwd", cwd, "the login handler crashes on an empty password"], { cwd, env, timeout: 600_000 });
      assert.equal(r.timedOut, false);
      const out = `${r.stdout}\n${r.stderr}`;
      const want = "Methodology: reproduce — reproduce-first (issue-only), chosen by --method reproduce. Arms: a repro must be built and seen RED; pre-existing tests are read-only; broad-regression before the first finish.";
      const methodLines = out.split(/\r?\n/).filter((l) => l.includes("Methodology: ")).map((l) => l.replace(/^\[[^\]]*\] /, "").trim());
      assert.ok(methodLines.includes(want), `expected ${JSON.stringify(want)}\ngot ${JSON.stringify(methodLines)}`);
    });
  });
});

test("watch: an unknown job id fails the way status does, and the timeout exits 2", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    const env = childEnv(cwd, "http://127.0.0.1:9", {});
    const unknown = await runCompanion(["watch", "task-nope", "--cwd", cwd], { cwd, env, timeout: 120_000 });
    assert.equal(unknown.status, 1);
    assert.match(`${unknown.stdout}\n${unknown.stderr}`, /No job found for "task-nope"/);
    // A job that never finishes: the watcher gives up at --timeout-ms with exit 2 and says so.
    const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(cwd, ".plugin-data"));
    try {
      const { upsertJob } = await import("../scripts/lib/state.mjs");
      const logFile = path.join(cwd, "stuck.log");
      fs.writeFileSync(logFile, "[2026-09-24T10:00:00.000Z] Starting.\n", "utf8");
      writeJobFile(cwd, "task-stuck", { id: "task-stuck", status: "running", kind: "task", title: "Stuck", logFile });
      upsertJob(cwd, { id: "task-stuck", status: "running", kind: "task", title: "Stuck", logFile });
      const stuck = await runCompanion(["watch", "task-stuck", "--timeout-ms", "1500", "--from-start", "--cwd", cwd], { cwd, env, timeout: 120_000 });
      assert.equal(stuck.status, 2, stuck.stderr);
      assert.match(stuck.stdout, /^\[2026-09-24T10:00:00.000Z\] Starting\.$/m, "--from-start replays the log first");
      assert.match(stuck.stdout, /^watch: still running after \d+s$/m);
    } finally {
      restore();
    }
  });
});
