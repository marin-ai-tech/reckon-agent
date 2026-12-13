// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-43: the dashboard, the jobs list and the tray say what a job was asked to do and, once it ends, what came of
// it — the A2A message or the stored task prompt with its checks, then the verdict, the gate, the changed files, the
// cost and the start of the report. Every text is redacted. The A2A verdict artifact names the changed files too
// (3.220.0 read two fields the result never had and always sent null).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { withTempWorkspace, withModelServer, runCompanion, childEnv, scaled, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { describeTask, describeOutcome, resultChanges } from "../scripts/lib/serve-describe.mjs";

const COMPANION = path.join(RECKON_PLUGIN_ROOT, "scripts", "reckon-companion.mjs");
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const ENV = {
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
// Long enough for the redactor's literal-value pass (it ignores values under 12 characters).
const SECRET = "sk-serve-describe-0123456789abcdef";
const KEY_ENV = { RECKON_API_KEY: SECRET };

test("describeTask: the A2A message, then the stored prompt, then the creation brief; checks and mode; secrets redacted", () => {
  const a2a = describeTask({ id: "task-a", status: "running", request: { prompt: "ignored", write: true } }, { text: `Fix the parser; key ${SECRET}`, skill: "rescue", args: { until: "npm test" } }, { env: KEY_ENV });
  assert.equal(a2a.source, "a2a");
  assert.ok(a2a.text.startsWith("Fix the parser"), "the brief is the A2A message");
  assert.ok(!a2a.text.includes(SECRET), "the brief never carries the key");
  assert.deepEqual(a2a.checks, [{ name: null, command: "npm test" }]);
  assert.equal(a2a.mode, "write");

  const local = describeTask({ id: "task-b", status: "completed", summary: "Wrote it.", request: { prompt: "Add a CSV export\nwith headers", write: false, gateChain: [{ name: "unit", command: "npm test" }, { name: "lint", command: "npm run lint" }] } }, null, { env: KEY_ENV, full: true });
  assert.equal(local.source, "request");
  assert.equal(local.text, "Add a CSV export\nwith headers", "the full brief keeps its lines");
  assert.deepEqual(local.checks.map((c) => c.name), ["unit", "lint"]);
  assert.equal(local.mode, "read-only");
  assert.equal(describeTask({ status: "running", request: { prompt: "Add a CSV export\nwith headers" } }).text, "Add a CSV export with headers", "the preview is one line");

  const long = describeTask({ status: "running", request: { prompt: "x".repeat(1000) } });
  assert.equal(long.text.length, 240);
  assert.equal(long.truncated, true);

  assert.equal(describeTask({ status: "completed", brief: "Review branch feat", summary: "No findings.", jobClass: "review" }).text, "Review branch feat", "brief outlives the result summary");
  assert.equal(describeTask({ status: "completed", brief: "Review branch feat", jobClass: "review" }).mode, "review");
  assert.equal(describeTask({ status: "running", summary: "Do the thing" }).text, "Do the thing", "a running index row's summary is still the brief");
  const old = describeTask({ status: "completed", summary: "Result line of an old record" });
  assert.equal(old.text, null, "an old finished index row has no brief: its summary is the result");
  assert.equal(old.source, "none");
  assert.equal(describeTask({ status: "completed", summary: "Asked for this" }, null, { stored: true }).text, "Asked for this", "a stored record keeps the creation summary");
});

test("describeOutcome: verdict first, NOT DONE says why, the gate, changed files, cost, report excerpt; null while running", () => {
  assert.equal(describeOutcome({ status: "running" }), null);
  const done = describeOutcome({
    status: "completed",
    iterations: 4,
    rendered: Array.from({ length: 30 }, (_, i) => `report line ${i}${i === 2 ? ` ${SECRET}` : ""}`).join("\n"),
    result: { verdict: { done: true, gate: "passed", reasons: [] }, gate: { passed: true, command: "npm test", loops: 1 }, touchedFiles: ["src/a.js", "src/b.js"], diskChangedFiles: ["src/b.js", "src/c.js"], editsApplied: 3, costUsdEst: 0.0123, rawOutput: "Added the export." }
  }, { env: KEY_ENV, full: true, stored: true });
  assert.equal(done.done, true);
  assert.equal(done.headline, "DONE · gate green · 3 files changed · ≈$0.01 — Added the export.");
  assert.deepEqual(done.changedFiles, ["src/a.js", "src/b.js", "src/c.js"]);
  assert.equal(done.edits, 3);
  assert.deepEqual(done.gate, { passed: true, command: "npm test", loops: 1 });
  assert.equal(done.report.split("\n").length, 12, "the report excerpt is the first lines");
  assert.equal(done.reportTruncated, true);
  assert.ok(!done.report.includes(SECRET), "the report excerpt never carries the key");

  const notDone = describeOutcome({ status: "failed", result: { verdict: { done: false, gate: "failed", reasons: [{ code: "gate-red", text: `npm test still fails ${SECRET}` }] }, gate: { passed: false, command: "npm test" }, rawOutput: "I fixed it." } }, { env: KEY_ENV });
  assert.match(notDone.headline, /^NOT DONE \(gate-red\) · gate red — npm test still fails/);
  assert.ok(!notDone.headline.includes("I fixed it."), "a NOT DONE headline gives the reason, not the model's claim");
  assert.ok(!JSON.stringify(notDone).includes(SECRET));

  const row = describeOutcome({ status: "failed", counters: { done: false }, notDone: "The exit gate stayed red", summary: "Edited two files." });
  assert.equal(row.headline, "NOT DONE — The exit gate stayed red", "an index row: counters.done and notDone");
  assert.equal(describeOutcome({ status: "completed", counters: { done: true }, summary: "Wrote the note." }).headline, "DONE — Wrote the note.");
  assert.equal(describeOutcome({ status: "cancelled" }).headline, "Cancelled");
  assert.equal(describeOutcome({ status: "completed", rendered: "## Review: **slugify** change\n\nNo blocking issues." }, { stored: true }).headline, "Completed — Review: slugify change", "a report's Markdown heading is not part of the line");
  assert.equal(describeOutcome({ status: "completed", summary: "## Review: `slugify` change" }).headline, "Completed — Review: `slugify` change", "nor is it on an index row");
  assert.deepEqual(resultChanges({ touchedFiles: ["a"], diskChangedFiles: ["a", "b"], survivingEdits: 2 }), { files: ["a", "b"], edits: 2 });
});

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  fs.writeFileSync(path.join(cwd, ".gitignore"), ".plugin-data/\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");

function writerModel() {
  let agentCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    agentCalls += 1;
    if (agentCalls % 2 === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: `note-${agentCalls}.txt`, content: "note\n" }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Wrote the note." }) }]);
  };
}

async function withServe(ws, env, fn) {
  const child = spawn(process.execPath, [COMPANION, "serve", "--port", "0", "--workspace", ws], { cwd: ws, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => (stderr += d));
  const exited = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => {
      stdout += d;
      const line = stdout.split("\n").find((l) => l.includes("serve.listening"));
      if (line) resolve(JSON.parse(line));
    });
    exited.then((code) => reject(new Error(`serve exited ${code} before listening: ${stderr}`)));
  });
  try {
    const info = await ready;
    const token = fs.readFileSync(path.join(env.CLAUDE_PLUGIN_DATA, "state", "serve", "token"), "utf8").trim();
    return await fn({ port: info.port, token });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === "win32") {
        try { terminateProcessTree(child.pid); } catch { child.kill(); }
      } else child.kill("SIGTERM");
    }
    const force = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 10_000);
    await exited;
    clearTimeout(force);
  }
}

const api = async (port, token, route) => {
  const r = await fetch(`http://127.0.0.1:${port}${route}`, { headers: { authorization: `Bearer ${token}` } });
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) };
};

async function waitFor(check, label, ms = scaled(120_000)) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test("serve jobs carry the task brief from the start and the result description at the end, for A2A and local jobs, in the list, the job and attention", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withModelServer(writerModel(), async (base) => {
      const env = childEnv(ws, base, { ...ENV, RECKON_API_KEY: SECRET });
      await withServe(ws, env, async ({ port, token }) => {
        const r = await fetch(`http://127.0.0.1:${port}/a2a/v1`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "A2A-Version": "1.0" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: `Write a short note for the release; key ${SECRET}` }], metadata: { reckon: { until: "git --version" } } } } })
        });
        const sent = await r.text();
        const task = JSON.parse(sent).result.task;
        assert.equal(task.status.state, "TASK_STATE_COMPLETED", sent);
        const jobId = task.metadata.reckon.jobId;
        const verdictArtifact = task.artifacts.find((a) => a.name === "verdict").parts[0].data;
        assert.ok(Array.isArray(verdictArtifact.changedFiles) && verdictArtifact.changedFiles.some((f) => f.endsWith(".txt")), `the verdict artifact names the changed files: ${JSON.stringify(verdictArtifact)}`);
        assert.ok(Number.isFinite(verdictArtifact.edits) && verdictArtifact.edits > 0, "and the edits");

        const detail = await api(port, token, `/api/jobs/${jobId}`);
        assert.equal(detail.body.brief.source, "a2a");
        assert.ok(detail.body.brief.text.startsWith("Write a short note for the release"), "the job page shows the A2A brief");
        // The engine names a single --until step after its program; the command is what the operator wrote.
        assert.deepEqual(detail.body.brief.checks.map((c) => c.command), ["git --version"]);
        const outcome = detail.body.outcome;
        assert.equal(outcome.done, true);
        assert.match(outcome.headline, /^DONE · gate green · \d+ files? changed/, "the result description leads with the verdict");
        assert.ok(outcome.changedFiles.some((f) => f.endsWith(".txt")));
        assert.equal(outcome.gate.passed, true);
        assert.ok(typeof outcome.report === "string" && outcome.report.length > 0, "the start of the report");

        // A local background job: its brief and checks come from the stored request, before it finishes.
        const queued = await runCompanion(["task", "--background", "--write", "--json", "--until", "git --version", "--cwd", ws, "Add a local changelog line"], { cwd: ws, env, timeout: scaled(60_000) });
        assert.equal(queued.status, 0, queued.stderr);
        const localId = JSON.parse(queued.stdout).jobId;
        const listed = await waitFor(async () => (await api(port, token, "/api/jobs")).body.jobs.find((j) => j.id === localId), "the local job in the list");
        assert.equal(listed.brief.text, "Add a local changelog line", "the list shows the brief from the start");
        assert.equal(listed.brief.source, "request");
        const ended = await waitFor(async () => {
          const j = (await api(port, token, "/api/jobs")).body.jobs.find((x) => x.id === localId);
          return j && j.outcome ? j : null;
        }, "the local job to finish");
        assert.equal(ended.brief.text, "Add a local changelog line", "the brief survives the end of the run");
        assert.match(ended.outcome.headline, /^DONE/, "the list shows the result line");

        // A foreground local job stores no request: its index row keeps the creation brief (`brief`) while the
        // summary becomes the result line.
        const fg = await runCompanion(["task", "--write", "--json", "--cwd", ws, "Foreground brief for the list"], { cwd: ws, env, timeout: scaled(240_000) });
        assert.ok(fg.status === 0 || fg.status === 1, fg.stderr);
        const fgRow = (await api(port, token, "/api/jobs")).body.jobs.find((j) => j.brief?.text === "Foreground brief for the list");
        assert.ok(fgRow, "a finished foreground job keeps its brief");
        assert.ok(fgRow.outcome, "and has its result line");

        const attention = await api(port, token, "/api/attention");
        const row = attention.body.recent.find((x) => x.jobId === localId);
        assert.equal(row.brief, "Add a local changelog line", "the tray names the task");
        assert.match(row.outcome, /^DONE/, "and says what came of it");

        for (const text of [sent, detail.text, attention.text, (await api(port, token, "/api/jobs")).text]) {
          assert.ok(!text.includes(SECRET), "no description carries the API key");
          assert.ok(!text.includes(token), "nor the bearer token");
        }
      });
    });
  });
});
