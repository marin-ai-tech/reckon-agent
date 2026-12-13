// SPDX-License-Identifier: AGPL-3.0-or-later
// pet-insights (PET-1): the deterministic collector and the `insights` CLI over seeded temporary workspaces - real git
// history, the engine's own job/ledger/memory record shapes, a local scripted model server. No external network.
import { importGitCommits } from "./git-fixtures.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  INSIGHT_FLOORS,
  INSIGHT_LIMITS,
  collectGit,
  collectInsights,
  createReader,
  detectCochange,
  findingId,
  rewriteInsights
} from "../scripts/lib/insights.mjs";
import { createEventWriter } from "../scripts/lib/agent-events.mjs";
import { resolveStateDir } from "../scripts/lib/state.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COMPANION = path.resolve(HERE, "..", "scripts", "reckon-companion.mjs");
const DAY = 24 * 60 * 60 * 1000;

function tmp(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function git(cwd, args, env = {}) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env }, windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function commit(ws, files, subject, at) {
  for (const f of files) {
    const abs = path.join(ws, f);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.appendFileSync(abs, `${subject}\n`);
  }
  git(ws, ["add", "-A"]);
  const date = new Date(at).toISOString();
  git(ws, ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", subject], {
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date
  });
}

/** A workspace + its own plugin-data root, so the state dir is private to the test. */
function seedWorkspace() {
  const ws = tmp("reckon-ws-insights-");
  const data = tmp("reckon-ws-insights-data-");
  git(ws, ["init", "-q"]);
  return { ws, data, env: { CLAUDE_PLUGIN_DATA: data } };
}

function withPluginData(data, fn) {
  const prev = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = data;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = prev;
  }
}

function stateDirFor(ws, data) {
  return withPluginData(data, () => resolveStateDir(ws));
}

/** Job records in the shapes runTrackedJob writes: state.json index + jobs/<id>.json with result.reliability.holdCounts. */
function seedJobs(stateDir, jobs) {
  fs.mkdirSync(path.join(stateDir, "jobs"), { recursive: true });
  const index = { version: 1, config: { stopReviewGate: false }, jobs: [] };
  for (const j of jobs) {
    index.jobs.push({ id: j.id, status: j.status ?? "completed", phase: "done", completedAt: j.completedAt, updatedAt: j.completedAt });
    const record = {
      id: j.id,
      status: j.status ?? "completed",
      completedAt: j.completedAt,
      notDone: j.notDone ?? null,
      result: { stopReason: j.stopReason ?? "finished", reliability: { holdCounts: j.holdCounts ?? {} } },
      rendered: j.rendered ?? `Final report of ${j.id}`
    };
    fs.writeFileSync(path.join(stateDir, "jobs", `${j.id}.json`), `${JSON.stringify(record, null, 2)}\n`);
  }
  fs.writeFileSync(path.join(stateDir, "state.json"), `${JSON.stringify(index, null, 2)}\n`);
}

function seedLedger(stateDir, steps) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "gate-ledger.json"), `${JSON.stringify({ steps }, null, 2)}\n`);
}

function seedMemory(ws, lessons) {
  fs.mkdirSync(path.join(ws, ".reckon"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".reckon", "memory.json"), JSON.stringify({ entries: [], episodes: [], lessons }, null, 2));
}

function snapshot(root) {
  const out = {};
  if (!fs.existsSync(root)) return out;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else out[path.relative(root, abs)] = createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
    }
  };
  walk(root);
  return out;
}

function seedRich(now) {
  const s = seedWorkspace();
  const history=[];
  for(let i=0;i<3;i++)history.push({files:["src/ui.js"],subject:`fix: ui crash ${i}`,at:now-(i+1)*DAY});
  for(let i=0;i<5;i++)history.push({files:["src/a.js","src/b.js"],subject:`feat: pair ${i}`,at:now-(10+i)*DAY});
  history.push({files:Array.from({length:10},(_,i)=>`lib/m${i}.js`),subject:"feat: big drop",at:now-20*DAY});
  importGitCommits(s.ws,history);
  const stateDir = stateDirFor(s.ws, s.data);
  seedJobs(stateDir, [
    { id: "task-1", completedAt: new Date(now - 1 * DAY).toISOString(), holdCounts: { "tests-first": 1 } },
    { id: "task-2", completedAt: new Date(now - 2 * DAY).toISOString(), holdCounts: { "tests-first": 2 } },
    { id: "task-3", completedAt: new Date(now - 3 * DAY).toISOString(), holdCounts: {} },
    { id: "task-4", completedAt: new Date(now - 4 * DAY).toISOString(), holdCounts: { "tests-first": 1 } },
    { id: "task-5", completedAt: new Date(now - 5 * DAY).toISOString(), stopReason: "max_iterations" }
  ]);
  seedLedger(stateDir, {
    "npm test": { lastMs: 150000, lastPassed: true, lastGreenMs: 150000, samples: 3, updatedAt: new Date(now - DAY).toISOString() }
  });
  seedMemory(s.ws, [{ kind: "missing-tests", text: "Tests for the parser were missing.", tags: [], hits: 3, at: new Date(now).toISOString() }]);
  return { ...s, stateDir };
}

/** A local scripted model server; `reply(body)` returns { status, body }. */
async function scriptedServer(reply) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ url: req.url, headers: req.headers, body: raw });
      const r = reply(raw);
      res.writeHead(r.status ?? 200, { "Content-Type": "application/json" });
      res.end(r.body);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

function runCli(args, { cwd, env }) {
  return new Promise((resolve) => {
    const childEnv = { ...process.env, ...env };
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete childEnv[k];
    const child = spawn(process.execPath, [COMPANION, "insights", ...args], { cwd, env: childEnv, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function modelReply(content) {
  return { status: 200, body: JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }) };
}

test("no history: exit 0, findings [], sources unavailable, no file created, zero requests even with a key", async () => {
  const ws = tmp("reckon-ws-insights-empty-");
  const data = tmp("reckon-ws-insights-data-");
  const server = await scriptedServer(() => modelReply("{}"));
  try {
    const before = snapshot(ws);
    const r = await runCli(["--json"], { cwd: ws, env: { CLAUDE_PLUGIN_DATA: data, RECKON_API_KEY: "sk-test-insights-0000000000000000", RECKON_BASE_URL: server.url } });
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.version, 1);
    assert.deepEqual(out.findings, []);
    for (const name of ["jobs", "events", "reports", "gate-ledger", "git", "memory", "host-log", "budget"]) {
      const s = out.sources.find((x) => x.name === name);
      assert.ok(s, `source ${name} reported`);
      assert.equal(s.status, "unavailable", `${name} unavailable`);
    }
    assert.deepEqual(snapshot(ws), before, "workspace unchanged");
    assert.deepEqual(fs.readdirSync(data), [], "no state directory created");
    assert.equal(server.requests.length, 0, "no model request without --rewrite");
  } finally {
    await server.close();
  }
});

test("recurring evidence: every detector above its floor, stable ids and order, evidence names its measurements", () => {
  const now = Date.now();
  const s = seedRich(now);
  const a = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  const b = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  assert.deepEqual(a.findings.map((f) => f.id), b.findings.map((f) => f.id), "same inputs and clock -> same ids and order");
  const kinds = a.findings.map((f) => f.kind);
  assert.deepEqual(kinds, ["recurring-stop", "slow-gate", "fixed-file", "memory-lesson", "co-change", "large-commit-no-tests"]);
  assert.equal(new Set(a.findings.map((f) => f.id)).size, a.findings.length, "no repeated id");
  const stop = a.findings[0];
  assert.equal(stop.id, findingId("recurring-stop", "hold:tests-first"));
  assert.equal(stop.evidence.count, 3);
  assert.equal(stop.evidence.window, 5);
  assert.deepEqual(stop.evidence.jobs, ["task-1", "task-2", "task-4"]);
  const slow = a.findings[1];
  assert.equal(slow.evidence.lastMs, 150000);
  assert.equal(slow.evidence.samples, 3);
  assert.match(slow.text, /last duration, not an average/);
  const fixed = a.findings[2];
  assert.equal(fixed.evidence.file, "src/ui.js");
  assert.equal(fixed.evidence.fixes, 3);
  assert.equal(a.findings[3].evidence.hits, 3);
  assert.deepEqual(a.findings[4].evidence.files, ["src/a.js", "src/b.js"]);
  assert.match(a.findings[5].text, /not proof of missing coverage/);
  for (const f of a.findings) {
    assert.ok(f.text && f.task && f.evidence?.source, `finding ${f.id} has text, task and evidence source`);
  }
  assert.equal(a.sources.find((x) => x.name === "host-log").status, "unavailable");
  assert.equal(a.sources.find((x) => x.name === "budget").status, "unavailable");
  assert.ok(!a.findings.some((f) => /balance|remaining run/i.test(f.text)), "no invented budget estimate");
});

test("thin evidence: one below each floor -> no tip", () => {
  const now = Date.now();
  const s = seedWorkspace();
  for (let i = 0; i < 2; i += 1) commit(s.ws, ["src/ui.js"], `fix: ui crash ${i}`, now - (i + 1) * DAY);
  commit(s.ws, ["src/ui.js"], "fix: old crash", now - 30 * DAY); // outside the 14-day window
  for (let i = 0; i < 4; i += 1) commit(s.ws, ["src/a.js", "src/b.js"], `feat: pair ${i}`, now - (10 + i) * DAY); // sample 4 < 5
  commit(s.ws, Array.from({ length: 9 }, (_, i) => `lib/m${i}.js`), "feat: nine files", now - 20 * DAY);
  const stateDir = stateDirFor(s.ws, s.data);
  seedJobs(stateDir, [
    { id: "task-1", completedAt: new Date(now - 1 * DAY).toISOString(), holdCounts: { "tests-first": 1 } },
    { id: "task-2", completedAt: new Date(now - 2 * DAY).toISOString(), holdCounts: { "tests-first": 1 } },
    { id: "task-3", completedAt: new Date(now - 3 * DAY).toISOString() },
    { id: "task-4", completedAt: new Date(now - 4 * DAY).toISOString() },
    { id: "task-5", completedAt: new Date(now - 5 * DAY).toISOString() },
    { id: "task-6", completedAt: new Date(now - 6 * DAY).toISOString(), holdCounts: { "tests-first": 1 } } // outside last 5
  ]);
  seedLedger(stateDir, {
    "npm test": { lastMs: 119999, lastPassed: true, samples: 9, updatedAt: new Date(now).toISOString() },
    "npm run e2e": { lastMs: 600000, lastPassed: true, samples: 2, updatedAt: new Date(now).toISOString() }
  });
  seedMemory(s.ws, [{ kind: "k", text: "Twice only.", hits: 2 }]);
  const out = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  assert.deepEqual(out.findings, []);
  assert.equal(INSIGHT_FLOORS.slowGateMs, 120000);
});

test("corrupt and oversized sources are reported, never thrown, and do not block independent findings", () => {
  const now = Date.now();
  const s = seedRich(now);
  fs.writeFileSync(path.join(s.stateDir, "state.json"), "{ not json");
  fs.writeFileSync(path.join(s.ws, ".reckon", "memory.json"), `{"lessons":[],"pad":"${"x".repeat(1024 * 1024 + 10)}"}`);
  const out = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  assert.deepEqual(out.sources.find((x) => x.name === "jobs"), { name: "jobs", status: "unavailable", reason: "malformed" });
  assert.deepEqual(out.sources.find((x) => x.name === "memory"), { name: "memory", status: "unavailable", reason: "oversized" });
  assert.ok(out.findings.some((f) => f.kind === "slow-gate"), "the ledger still contributes");
  assert.ok(!out.findings.some((f) => f.kind === "recurring-stop" || f.kind === "memory-lesson"));
});

test("containment: a junction/symlink or traversal out of a trusted root is never read", () => {
  const now = Date.now();
  const s = seedRich(now);
  const outside = tmp("reckon-ws-insights-outside-");
  fs.writeFileSync(path.join(outside, "memory.json"), JSON.stringify({ lessons: [{ kind: "x", text: "OUTSIDE SECRET LESSON", hits: 9 }] }));
  fs.rmSync(path.join(s.ws, ".reckon"), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(s.ws, ".reckon"), "junction");
  // a job index entry that tries to traverse out of jobs/
  fs.writeFileSync(path.join(outside, "evil.json"), JSON.stringify({ result: { reliability: { holdCounts: { evil: 1 } } } }));
  const index = JSON.parse(fs.readFileSync(path.join(s.stateDir, "state.json"), "utf8"));
  index.jobs.unshift({ id: `../../${path.basename(outside)}/evil`, status: "completed", completedAt: new Date(now).toISOString() });
  fs.writeFileSync(path.join(s.stateDir, "state.json"), JSON.stringify(index));
  const out = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  const mem = out.sources.find((x) => x.name === "memory");
  assert.equal(mem.status, "unavailable");
  assert.equal(mem.reason, "outside-root");
  assert.ok(!JSON.stringify(out).includes("OUTSIDE SECRET LESSON"));
  assert.ok(!out.findings.some((f) => f.evidence?.reason === "hold:evil"));
});

test("CLI read-only: seeded workspace and state are byte-identical after insights --json; zero requests with a key", async () => {
  const now = Date.now();
  const s = seedRich(now);
  const server = await scriptedServer(() => modelReply("{}"));
  try {
    const wsBefore = snapshot(s.ws);
    const stateBefore = snapshot(s.data);
    const r = await runCli(["--json"], { cwd: s.ws, env: { ...s.env, RECKON_API_KEY: "sk-test-insights-0000000000000000", RECKON_BASE_URL: server.url } });
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.ok(out.findings.length >= 6);
    assert.deepEqual(snapshot(s.ws), wsBefore);
    assert.deepEqual(snapshot(s.data), stateBefore);
    assert.equal(server.requests.length, 0);
  } finally {
    await server.close();
  }
});

test("--rewrite: exactly one request over at most two redacted facts; ids/evidence/order immutable; AI wording labelled and logged redacted", async () => {
  const now = Date.now();
  const s = seedRich(now);
  const secret = "insights-secret-value-1234567890";
  seedLedger(s.stateDir, {
    [`npm test --token=${secret}`]: { lastMs: 150000, lastPassed: true, samples: 3, updatedAt: new Date(now).toISOString() }
  });
  const base = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  let sent;
  const server = await scriptedServer((raw) => {
    sent = JSON.parse(JSON.parse(raw).messages[1].content).facts;
    return modelReply(JSON.stringify({ rewrites: sent.map((f) => ({ id: f.id, text: `Friendly: ${f.kind}` })) }));
  });
  try {
    const env = { ...s.env, RECKON_API_KEY: "sk-test-insights-0000000000000000", RECKON_BASE_URL: server.url, INSIGHTS_TEST_TOKEN: secret };
    const r = await runCli(["--json", "--rewrite"], { cwd: s.ws, env });
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(server.requests.length, 1);
    assert.equal(sent.length, 2);
    assert.ok(!server.requests[0].body.includes(secret), "secret never sent");
    assert.deepEqual(out.findings.map((f) => f.id), base.findings.map((f) => f.id));
    assert.deepEqual(out.findings.map((f) => f.evidence), base.findings.map((f) => f.evidence));
    assert.deepEqual(out.findings.map((f) => f.text), base.findings.map((f) => f.text));
    assert.equal(out.findings.filter((f) => f.wording === "ai").length, 2);
    assert.equal(out.findings[0].aiText, `Friendly: ${out.findings[0].kind}`);
    const logFile = path.join(s.stateDir, "insights-rewrite.log.jsonl");
    const log = fs.readFileSync(logFile, "utf8");
    assert.match(log, /insights\.rewrite\.request/);
    assert.ok(!log.includes(secret), "log redacted");
    assert.ok(!path.relative(s.ws, logFile).split(path.sep).every((p) => p !== ".."), "log outside the workspace");
  } finally {
    await server.close();
  }
});

for (const [name, reply] of [
  ["malformed JSON", () => modelReply("not json at all")],
  ["an invented finding id", () => modelReply(JSON.stringify({ rewrites: [{ id: "slow-gate-0000000000000000", text: "made up" }] }))],
  ["a provider error (no retry)", () => ({ status: 500, body: "{}" })]
]) {
  test(`--rewrite fallback on ${name}: at most one request, deterministic findings kept, warning`, async () => {
    const now = Date.now();
    const s = seedRich(now);
    const base = withPluginData(s.data, () => collectInsights(s.ws, { now }));
    const server = await scriptedServer(reply);
    try {
      const r = await runCli(["--json", "--rewrite"], { cwd: s.ws, env: { ...s.env, RECKON_API_KEY: "sk-test-insights-0000000000000000", RECKON_BASE_URL: server.url } });
      assert.equal(r.code, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(server.requests.length, 1);
      assert.deepEqual(out.findings.map((f) => f.id), base.findings.map((f) => f.id));
      assert.ok(out.findings.every((f) => f.wording === undefined && f.aiText === undefined));
      assert.ok(out.warnings.some((w) => /rewrite (rejected|failed)/.test(w)), out.warnings.join("; "));
    } finally {
      await server.close();
    }
  });
}

test("--rewrite without a key: zero requests and a warning", async () => {
  const now = Date.now();
  const s = seedRich(now);
  const server = await scriptedServer(() => modelReply("{}"));
  try {
    const r = await runCli(["--json", "--rewrite"], { cwd: s.ws, env: { ...s.env, RECKON_API_KEY: undefined, RECKON_BASE_URL: server.url } });
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(server.requests.length, 0);
    assert.ok(out.warnings.some((w) => /rewrite skipped/.test(w)));
  } finally {
    await server.close();
  }
});

test("rewriteInsights cannot replace evidence even when the model returns extra fields", async () => {
  const now = Date.now();
  const s = seedRich(now);
  const base = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  let calls = 0;
  const out = await rewriteInsights(base, {
    log: () => {},
    complete: async (messages) => {
      calls += 1;
      const facts = JSON.parse(messages[1].content).facts;
      return JSON.stringify({ rewrites: facts.map((f) => ({ id: f.id, text: "x", evidence: { source: "model" } })) });
    }
  });
  assert.equal(calls, 1);
  assert.deepEqual(out.findings.map((f) => f.evidence), base.findings.map((f) => f.evidence));
  assert.deepEqual(out.findings.map((f) => f.id), base.findings.map((f) => f.id));
});

// ---- round 2 (lead review): denominator, fail-closed audit, shared budget, events/report adapters --------------------

const pairs = (n) => Array.from({ length: n }, () => ({ files: ["a.mjs", "b.mjs"] }));
const only = (file, n) => Array.from({ length: n }, () => ({ files: [file] }));

test("co-change denominator: single-file commits count in the per-file sample; only pair commits count together", () => {
  // 5 pair commits beside 20 a-only and 20 b-only: 5 of 25 (20%), not 5 of 5
  assert.deepEqual(detectCochange([...pairs(5), ...only("a.mjs", 20), ...only("b.mjs", 20)]), []);
  // just below the 60% floor: 5 of 9 (55.6%) -> nothing
  assert.deepEqual(detectCochange([...pairs(5), ...only("a.mjs", 4), ...only("b.mjs", 4)]), []);
  // just above it: 5 of 8 (62.5%) -> one finding whose evidence states the denominator
  const found = detectCochange([...pairs(5), ...only("a.mjs", 3), ...only("b.mjs", 3)]);
  assert.equal(found.length, 1);
  assert.equal(found[0].evidence.together, 5);
  assert.equal(found[0].evidence.sample, 8);
  assert.equal(found[0].evidence.share, 0.625);
  assert.match(found[0].evidence.denominator, /single-file commits included/);
  assert.match(found[0].text, /5 of 8 commits \(63%\)/);
  const reference=tmp('reckon-ws-insights-reference-'),batch=tmp('reckon-ws-insights-batch-');
  try {
    git(reference,['init','-q']);git(batch,['init','-q']);
    const records=[{files:['a.js'],subject:'fix: first',at:1700000000000},{files:['a.js','b.js'],subject:'feat: second',at:1700000060000}];
    for(const row of records)commit(reference,row.files,row.subject,row.at);
    importGitCommits(batch,records);
    assert.equal(git(batch,['rev-parse','HEAD']),git(reference,['rev-parse','HEAD']),'batch setup preserves exact commit objects, tree, messages and dates');
    assert.equal(git(batch,['status','--porcelain']),'','the imported index and working tree agree');
  } finally {fs.rmSync(reference,{recursive:true,force:true});fs.rmSync(batch,{recursive:true,force:true});}

});

test("rewriteInsights fails closed: no audit log, or a log that throws -> no request, deterministic wording, warning without the error text", async () => {
  const base = { findings: [{ id: "slow-gate-x", kind: "slow-gate", text: "A slow check", evidence: { source: "gate-ledger" } }], warnings: [] };
  for (const log of [undefined, () => { throw new Error("EACCES C:\\private\\state sk-live-should-not-leak"); }]) {
    let calls = 0;
    const out = await rewriteInsights(base, { log, complete: async () => { calls += 1; return "{\"rewrites\":[]}"; } });
    assert.equal(calls, 0);
    assert.equal(out.rewrite.requests, 0);
    assert.ok(out.findings.every((f) => f.aiText === undefined));
    assert.ok(out.warnings.some((w) => /audit log/.test(w)), out.warnings.join("; "));
    assert.ok(!out.warnings.join(" ").includes("private") && !out.warnings.join(" ").includes("sk-live"));
  }
});

for (const variant of ["the log path is a directory", "the state directory is a junction"]) {
  test(`CLI --rewrite fails closed when ${variant}: zero requests, warning names no path`, async () => {
    const now = Date.now();
    const s = seedRich(now);
    let outside = null;
    if (variant.includes("directory is a junction")) {
      outside = tmp("reckon-ws-insights-audit-outside-");
      fs.cpSync(s.stateDir, outside, { recursive: true });
      fs.rmSync(s.stateDir, { recursive: true, force: true });
      fs.symlinkSync(outside, s.stateDir, "junction");
    } else {
      fs.mkdirSync(path.join(s.stateDir, "insights-rewrite.log.jsonl"));
    }
    const server = await scriptedServer(() => modelReply("{}"));
    try {
      const r = await runCli(["--json", "--rewrite"], { cwd: s.ws, env: { ...s.env, RECKON_API_KEY: "sk-test-insights-0000000000000000", RECKON_BASE_URL: server.url } });
      assert.equal(r.code, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(server.requests.length, 0, "nothing sent without a written audit record");
      assert.equal(out.rewrite.requests, 0);
      assert.ok(out.findings.length >= 6 && out.findings.every((f) => f.aiText === undefined));
      const w = out.warnings.find((x) => /audit log/.test(x));
      assert.ok(w, out.warnings.join("; "));
      assert.ok(!w.includes(s.data) && !w.includes(path.basename(s.stateDir)) && !w.includes("sk-test"), w);
      if (outside) assert.ok(!fs.existsSync(path.join(outside, "insights-rewrite.log.jsonl")), "nothing written through the junction");
    } finally {
      await server.close();
    }
  });
}

test("shared budget (real collection): git gets only what the file sources left, stdout and stderr together", () => {
  const now = Date.now();
  const s = seedRich(now);
  const full = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  assert.equal(full.sources.find((x) => x.name === "git").status, "available");
  const files = ["state.json", "gate-ledger.json", ...fs.readdirSync(path.join(s.stateDir, "jobs")).map((f) => path.join("jobs", f))];
  const fileBytes = files.reduce((n, f) => n + fs.statSync(path.join(s.stateDir, f)).size, 0) + fs.statSync(path.join(s.ws, ".reckon", "memory.json")).size;
  for (const left of [0, 64]) {
    const limits = { ...INSIGHT_LIMITS, aggregateBytes: fileBytes + left };
    const out = withPluginData(s.data, () => collectInsights(s.ws, { now, limits }));
    const g = out.sources.find((x) => x.name === "git");
    assert.notEqual(g.status, "available", `left ${left}: git must not get a budget of its own`);
    assert.equal(g.reason, "aggregate-limit");
    assert.ok(out.warnings.some((w) => /aggregate input limit/.test(w)));
    assert.ok(!out.findings.some((f) => ["fixed-file", "co-change", "large-commit-no-tests"].includes(f.kind)));
    assert.ok(out.findings.some((f) => f.kind === "slow-gate"), "the file sources still contribute");
  }
});

test("shared budget: git stderr is charged too; per-record and count caps hold on git records", () => {
  const ws = tmp("reckon-ws-insights-fakegit-");
  const block = (i) => `\u0001${"a".repeat(39)}${i}\u0002${1700000000 + i}\u0002feat: c${i}\nsrc/f${i}.js\n`;
  const stdout = Buffer.from([0, 1, 2, 3, 4].map(block).join(""), "utf8");
  const limits = { ...INSIGHT_LIMITS, aggregateBytes: stdout.length + 10 };
  const reader = createReader(limits);
  const noisy = collectGit(ws, limits, { spawn: () => ({ status: 0, stdout, stderr: Buffer.alloc(200, 0x77) }), reader });
  assert.equal(noisy.source.status, "partial");
  assert.equal(noisy.source.reason, "aggregate-limit");
  assert.ok(noisy.commits.length > 0 && noisy.commits.length < 5, `kept ${noisy.commits.length} complete records`);
  assert.ok(reader.truncated);
  assert.equal(reader.remainingBytes, 0);
  const quiet = () => ({ status: 0, stdout, stderr: Buffer.alloc(0) });
  const capped = collectGit(ws, { ...INSIGHT_LIMITS, commits: 3 }, { spawn: quiet });
  assert.equal(capped.commits.length, 3);
  assert.equal(capped.source.status, "partial");
  assert.equal(capped.source.capped, 3);
  const small = collectGit(ws, { ...INSIGHT_LIMITS, recordBytes: 20 }, { spawn: quiet });
  assert.equal(small.commits.length, 0);
  assert.equal(small.source.oversized, 5);
  const whole = collectGit(ws, INSIGHT_LIMITS, { spawn: quiet });
  assert.equal(whole.source.status, "available");
  assert.equal(whole.commits.length, 5);
});

test("events and reports: the real event writer's run.finished fills an unusable record once; coverage and saved reports surface", () => {
  const now = Date.now();
  const s = seedWorkspace();
  const stateDir = stateDirFor(s.ws, s.data);
  const at = (d) => new Date(now - d * DAY).toISOString();
  seedJobs(stateDir, [
    { id: "task-1", completedAt: at(1), stopReason: "max_iterations", notDone: "the gate is red" },
    { id: "task-2", completedAt: at(2), stopReason: "max_iterations" },
    { id: "task-3", completedAt: at(3) },
    { id: "task-4", completedAt: at(4) },
    { id: "task-5", completedAt: at(5) }
  ]);
  fs.writeFileSync(path.join(stateDir, "jobs", "task-3.json"), "{ torn record");
  const finishRun = (id, stop) => {
    const w = createEventWriter(path.join(stateDir, "jobs", `${id}.events.ndjson`), id);
    w.emit({ type: "phase", phase: "working" });
    const counts = w.counts();
    w.emit({ type: "run.finished", status: "completed", exit_status: 0, stop_reason: stop, verdict: { done: false, reasons: ["x"] }, summary: "s", report: "r", coverage: { events: counts.events + 1, log_events: counts.log_events } });
  };
  finishRun("task-1", "max_iterations"); // the record is authoritative; must not count twice
  finishRun("task-3", "max_iterations"); // the record is unusable; run.finished supplies the stop
  finishRun("evil", "never-indexed"); // not in the state index: never opened
  const out = withPluginData(s.data, () => collectInsights(s.ws, { now }));
  const stop = out.findings.find((f) => f.kind === "recurring-stop");
  assert.ok(stop, JSON.stringify(out.sources));
  assert.equal(stop.evidence.reason, "stop:max_iterations");
  assert.deepEqual(stop.evidence.jobs, ["task-1", "task-2", "task-3"]);
  assert.deepEqual(stop.evidence.fromRunFinished, ["task-3"]);
  const ev = out.sources.find((x) => x.name === "events");
  assert.equal(ev.status, "available");
  assert.equal(ev.records, 2);
  assert.equal(ev.runFinished, 2);
  assert.equal(ev.notDone, 2);
  assert.deepEqual(ev.coverage, { events: 4, log_events: 0 });
  assert.equal(ev.fallbackJobs, 1);
  const rep = out.sources.find((x) => x.name === "reports");
  assert.equal(rep.status, "available");
  assert.equal(rep.records, 4);
  assert.equal(rep.notDone, 1);
  assert.equal(out.sources.find((x) => x.name === "jobs").status, "partial");
  assert.ok(!JSON.stringify(out).includes("never-indexed"));
});
