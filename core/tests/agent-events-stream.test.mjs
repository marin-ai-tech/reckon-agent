// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.178.0 (agent-event-stream, part C — ESA-C): the run's own events — run.started, gate.step, notice, run.finished —
// and the three ways the stream is served: `--events` (stdout carries only events), `watch --events` and `events`.
// End to end through the companion against a local model server; the text log and default stdout stay as they were.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { createEventWriter, lastSeqOf } from "../scripts/lib/agent-events.mjs";
import { resolveJobsDir, resolveJobEventsFile, resolveJobFile, resolveJobLogFile } from "../scripts/lib/state.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv, setEnv, validateAgainstSchema, makeTempDir, RECKON_PLUGIN_ROOT, scaled } from "./helpers.mjs";

const SCHEMA = JSON.parse(fs.readFileSync(path.join(RECKON_PLUGIN_ROOT, "schemas", "agent-event.schema.json"), "utf8"));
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
  RECKON_MAX_GATE_LOOPS: "5"
};
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");

function seedRepo(cwd, extra = {}) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  for (const [name, content] of Object.entries(extra)) fs.writeFileSync(path.join(cwd, name), content, "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

// The model writes one file, then finishes (odd agent calls write, even ones finish — a gate loop repeats the pair).
function writeThenFinish(file = "feature") {
  let agentCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    agentCalls += 1;
    if (agentCalls % 2 === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: `${file}-${agentCalls}.js`, content: `export const attempt = ${agentCalls};\n` }) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Added the feature." }) }]);
  };
}

function withPluginData(cwd, fn) {
  const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(cwd, ".plugin-data"));
  try {
    return fn();
  } finally {
    restore();
  }
}
const jobIds = (cwd) =>
  withPluginData(cwd, () => {
    const dir = resolveJobsDir(cwd);
    if (!fs.existsSync(dir)) return [];
    return [...new Set(fs.readdirSync(dir).map((f) => f.match(/^((?:task|review)-[a-z0-9]+-[a-z0-9]+)\./)?.[1]).filter(Boolean))];
  });
const onlyJob = (cwd) => {
  const ids = jobIds(cwd);
  assert.equal(ids.length, 1, `one job expected, got ${ids.join(", ")}`);
  return ids[0];
};
const eventsFileOf = (cwd, id) => withPluginData(cwd, () => resolveJobEventsFile(cwd, id));
const readEvents = (cwd, id) => fs.readFileSync(eventsFileOf(cwd, id), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
const readRecord = (cwd, id) => withPluginData(cwd, () => JSON.parse(fs.readFileSync(resolveJobFile(cwd, id), "utf8")));
const readLog = (cwd, id) => withPluginData(cwd, () => fs.readFileSync(resolveJobLogFile(cwd, id), "utf8"));

function assertWellFormedStream(events, label) {
  assert.ok(events.length >= 2, `${label}: at least run.started and run.finished`);
  events.forEach((e, i) => {
    assert.equal(e.seq, i + 1, `${label}: seq ${i + 1} without a gap`);
    assert.deepEqual(validateAgainstSchema(SCHEMA, e), [], `${label}: line ${i + 1} validates: ${JSON.stringify(e)}`);
  });
  assert.equal(events[0].type, "run.started", `${label}: first is run.started`);
  assert.equal(events.at(-1).type, "run.finished", `${label}: last is run.finished`);
  assert.equal(events.filter((e) => e.type === "run.finished").length, 1, `${label}: run.finished exactly once`);
}

// Timestamps, job ids, the workspace path and measured durations differ between two runs of the same task.
function normalize(text, ws) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let out = String(text);
  for (const form of [ws, ws.replace(/\\/g, "/"), ws.replace(/\\/g, "\\\\")]) out = out.replace(new RegExp(esc(form), "gi"), "<WS>");
  return out
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, "<T>")
    .replace(/(task|review)-[a-z0-9]+-[a-z0-9]+/g, "<JOB>")
    .replace(/thr-[a-z0-9]+-[a-z0-9]+/g, "<THREAD>")
    .replace(/reckon-ws-[A-Za-z0-9]+/g, "<WSNAME>")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|m|min)\b/g, "<D>")
    .replace(/\$\d+(?:\.\d+)?/g, "<$>");
}

test("lastSeqOf / startSeq: a writer started at the file's last seq continues it; an absent or empty file is 0", async () => {
  const dir = makeTempDir("reckon-esa-c-");
  try {
    const file = path.join(dir, "j.events.ndjson");
    assert.equal(lastSeqOf(file), 0, "absent");
    fs.writeFileSync(file, "", "utf8");
    assert.equal(lastSeqOf(file), 0, "empty");
    const w = createEventWriter(file, "j1");
    w.emit({ type: "phase", phase: "starting" });
    w.emit({ type: "phase", phase: "editing" });
    assert.equal(lastSeqOf(file), 2);
    const next = createEventWriter(file, "j1", { startSeq: lastSeqOf(file) });
    const rec = next.emit({ type: "phase", phase: "done" });
    assert.equal(rec.seq, 3);
    assert.deepEqual(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).seq), [1, 2, 3]);
    assert.equal(createEventWriter(file, "j1").emit({ type: "phase", phase: "x" }).seq, 1, "without startSeq the numbering starts at 1 (unchanged)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "e2e: `task --write --events` — stdout is only events, the file is a gapless schema-valid stream from run.started to ONE run.finished with the run's verdict and report; no secret; the log is unchanged by RECKON_EVENTS=0; `events --from`",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (ws1) => {
      await withTempWorkspace(async (ws2) => {
        await withTempWorkspace(async (ws3) => {
          for (const ws of [ws1, ws2, ws3]) seedRepo(ws);
          const args = (ws) => ["task", "--write", "--max-iterations", "6", "--cwd", ws, "add a feature file"];
          // (1, 6, 7, 10) the --events run, with a secret in its environment
          const evRun = await withModelServer(writeThenFinish(), (base) =>
            runCompanion([...args(ws1), "--events"], { cwd: ws1, env: childEnv(ws1, base, { ...ENV, RECKON_API_KEY: "sk-test-secret" }), timeout: 300_000 })
          );
          assert.equal(evRun.timedOut, false);
          const stdoutLines = evRun.stdout.split("\n").filter((l) => l.trim());
          assert.ok(stdoutLines.length > 0, `stderr=\n${evRun.stderr}`);
          const stdoutEvents = stdoutLines.map((l) => JSON.parse(l));
          assert.ok(stdoutEvents.every((e) => typeof e.type === "string" && Number.isInteger(e.seq)), "every stdout line is an event");
          assert.equal(stdoutEvents.at(-1).type, "run.finished");
          assert.ok(!stdoutLines.some((l) => /^(?:Verdict:|Files changed:|---$)/.test(l.trim())), "no human report line on stdout (the report travels inside run.finished)");
          const id1 = onlyJob(ws1);
          const events = readEvents(ws1, id1);
          assertWellFormedStream(events, "--events run");
          assert.deepEqual(stdoutEvents, events, "stdout carries exactly the file's events");
          const fileText = fs.readFileSync(eventsFileOf(ws1, id1), "utf8");
          assert.ok(!fileText.includes("sk-test-secret") && !evRun.stdout.includes("sk-test-secret"), "the secret appears nowhere");
          const finished = events.at(-1);
          const record = readRecord(ws1, id1);
          assert.equal(finished.report, record.rendered, "the report is the run's rendered text");
          assert.deepEqual(finished.coverage, { events: events.length, log_events: events.filter((e) => e.type === "log").length });
          assert.equal(finished.exit_status, evRun.status ?? 0);
          assert.ok(record.result?.verdict, "the run built a verdict");
          assert.equal(finished.verdict.done, record.result.verdict.done, "the verdict is the run's, not recomputed");
          assert.deepEqual(finished.verdict.reasons, (record.result.verdict.reasons ?? []).map((r) => String(r?.text ?? r?.code ?? r)));
          if (record.result.verdict.done) assert.equal(finished.status, "completed");
          assert.equal(events.filter((e) => e.type === "run.started")[0].kind, "task");
          assert.equal(events[0].write, true);

          // the same run without --events: its stdout is the report run.finished carried
          const plain = await withModelServer(writeThenFinish(), (base) => runCompanion(args(ws2), { cwd: ws2, env: childEnv(ws2, base, ENV), timeout: 300_000 }));
          assert.equal(plain.timedOut, false);
          assert.equal(normalize(finished.report, ws1).trim(), normalize(plain.stdout, ws2).trim(), "report equals the human run's rendered text");
          const id2 = onlyJob(ws2);

          // (2) RECKON_EVENTS=0: no events file, and the log is the same log
          const off = await withModelServer(writeThenFinish(), (base) =>
            runCompanion(args(ws3), { cwd: ws3, env: childEnv(ws3, base, { ...ENV, RECKON_EVENTS: "0" }), timeout: 300_000 })
          );
          assert.equal(off.timedOut, false);
          const id3 = onlyJob(ws3);
          assert.equal(fs.existsSync(eventsFileOf(ws3, id3)), false, "no events file");
          assert.equal(normalize(readLog(ws3, id3), ws3), normalize(readLog(ws2, id2), ws2), "the .log is the same with and without the events file");
          assert.equal(normalize(off.stdout, ws3), normalize(plain.stdout, ws2), "default stdout unchanged");
          const none = await runCompanion(["events", id3, "--cwd", ws3], { cwd: ws3, env: childEnv(ws3, "http://127.0.0.1:9", ENV), timeout: 60_000 });
          assert.equal(none.status, 0);
          assert.equal(none.stdout, "", "a job with no events file prints nothing");

          // (8) events --from 3, and an unknown job
          const env1 = childEnv(ws1, "http://127.0.0.1:9", ENV);
          const from = await runCompanion(["events", id1, "--from", "3", "--cwd", ws1], { cwd: ws1, env: env1, timeout: 60_000 });
          assert.equal(from.status, 0, from.stderr);
          const expected = fileText.split("\n").filter((l) => l.trim() && JSON.parse(l).seq >= 3);
          assert.deepEqual(from.stdout.split("\n").filter((l) => l.trim()), expected);
          const unknown = await runCompanion(["events", "task-nope-nope", "--cwd", ws1], { cwd: ws1, env: env1, timeout: 60_000 });
          assert.notEqual(unknown.status, 0, "an unknown job fails");
        });
      });
    });
  }
);

test("e2e: `--events` is exclusive with `--json` and needs a foreground run", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    const env = childEnv(cwd, "http://127.0.0.1:9", ENV);
    const j = await runCompanion(["task", "--write", "--events", "--json", "--cwd", cwd, "x"], { cwd, env, timeout: 60_000 });
    assert.notEqual(j.status, 0);
    assert.match(`${j.stdout}\n${j.stderr}`, /--events is exclusive with --json/);
    const b = await runCompanion(["task", "--write", "--events", "--background", "--cwd", cwd, "x"], { cwd, env, timeout: 60_000 });
    assert.notEqual(b.status, 0);
    assert.match(`${b.stdout}\n${b.stderr}`, /--events needs a foreground run/);
    const r = await runCompanion(["adversarial-review", "--events", "--json", "--cwd", cwd], { cwd, env, timeout: 60_000 });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stdout}\n${r.stderr}`, /--events is exclusive with --json/);
    assert.deepEqual(jobIds(cwd), [], "no job was created");
  });
});

test("e2e: a gate that fails once then passes — gate.step running, failed (loop 0), running, passed (loop 1)", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    const gate = [
      'import fs from "node:fs";',
      'const n = Number(fs.existsSync(".gate-runs") ? fs.readFileSync(".gate-runs", "utf8") : "0");',
      'fs.writeFileSync(".gate-runs", String(n + 1));',
      'if (n === 0) { console.log("not ok 1 - feature works"); console.log("# fail 1"); process.exit(1); }',
      'console.log("ok 1 - feature works"); console.log("# pass 1");',
      ""
    ].join("\n");
    seedRepo(cwd, { "gate.mjs": gate, ".gitignore": ".gate-runs\n" });
    await withModelServer(writeThenFinish(), async (base) => {
      const r = await runCompanion(["task", "--write", "--until-all", "unit=node gate.mjs", "--max-iterations", "10", "--cwd", cwd, "add the feature"], {
        cwd,
        env: childEnv(cwd, base, ENV),
        timeout: 600_000
      });
      assert.equal(r.timedOut, false);
      const events = readEvents(cwd, onlyJob(cwd));
      assertWellFormedStream(events, "gate run");
      const steps = events.filter((e) => e.type === "gate.step").map((e) => [e.step, e.status, e.loop]);
      assert.deepEqual(steps, [["unit", "running", 0], ["unit", "failed", 0], ["unit", "running", 1], ["unit", "passed", 1]], `out=\n${r.stdout}\n${r.stderr}`);
      assert.ok(events.filter((e) => e.type === "gate.step" && e.status !== "running").every((e) => Number.isInteger(e.duration_ms)), "measured steps carry duration_ms");
      assert.deepEqual(events[0].gate, ["unit"], "run.started names the gate chain");
    });
  });
});

test("e2e: a contested path — a notice path-conflict, level question, with the footer's text", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd, { "publish.ts": "export const publish = 1;\n" });
    await withModelServer(writeThenFinish("digest"), async (base) => {
      const r = await runCompanion(["task", "--write", "--max-iterations", "6", "--cwd", cwd, "Update publish.ts to add a digest check. Do not edit publish.ts or paths.ts."], {
        cwd,
        env: childEnv(cwd, base, ENV),
        timeout: 300_000
      });
      assert.equal(r.timedOut, false);
      const events = readEvents(cwd, onlyJob(cwd));
      assertWellFormedStream(events, "contested run");
      const notice = events.find((e) => e.type === "notice" && e.code === "path-conflict");
      assert.ok(notice, `a path-conflict notice; out=\n${r.stdout}\n${r.stderr}`);
      assert.equal(notice.level, "question");
      assert.ok(r.stdout.includes(notice.text) || r.stderr.includes(notice.text), "exactly the footer's text");
    });
  });
});

test("e2e: a run stopped by a 402 — a notice `partial` and run.finished with stop_reason usage_limit", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    let agentCalls = 0;
    const answer = (body) => {
      const parsed = JSON.parse(body);
      if (!isAgentRequest(parsed)) return textEvents("ok");
      agentCalls += 1;
      if (agentCalls === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "feature.js", content: "export const x = 1;\n" }) }]);
      return { status: 402, body: { error: { message: "Insufficient Balance" } } };
    };
    await withModelServer(answer, async (base) => {
      const r = await runCompanion(["task", "--write", "--max-iterations", "8", "--cwd", cwd, "add feature.js"], { cwd, env: childEnv(cwd, base, ENV), timeout: 300_000 });
      assert.equal(r.timedOut, false);
      const events = readEvents(cwd, onlyJob(cwd));
      assertWellFormedStream(events, "402 run");
      const partial = events.find((e) => e.type === "notice" && e.code === "partial");
      assert.ok(partial, "a partial notice");
      assert.match(partial.text, /^PARTIAL — stopped by usage_limit/);
      assert.ok(r.stdout.includes(partial.text), "the PARTIAL block's first line");
      assert.equal(events.at(-1).stop_reason, "usage_limit");
      assert.equal(events.at(-1).verdict.done, false);
    });
  });
});

test("e2e: `watch --events` on a background task prints the events and exits 0 after run.finished", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    await withModelServer(writeThenFinish(), async (base) => {
      const env = childEnv(cwd, base, ENV);
      const launch = await runCompanion(["task", "--write", "--background", "--max-iterations", "6", "--cwd", cwd, "add a feature file"], { cwd, env, timeout: scaled(120_000) });
      assert.equal(launch.status, 0, launch.stderr);
      const id = onlyJob(cwd);
      // v3.187.0 (chat-polish, TEST-1): --timeout-ms is a product argument and stays 300000; only the test's bound scales.
      const w = await runCompanion(["watch", "--events", id, "--cwd", cwd, "--timeout-ms", "300000"], { cwd, env, timeout: scaled(360_000) });
      assert.equal(w.status, 0, w.stderr);
      const printed = w.stdout.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
      assert.equal(printed.at(-1).type, "run.finished");
      assertWellFormedStream(printed, "watch --events");
      assert.deepEqual(printed, readEvents(cwd, id));
    });
  });
});

// A model server that holds every agent request until released — the job stays running for `cancel`.
async function withHeldServer(fn) {
  const held = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      const parsed = (() => {
        try {
          return JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return {};
        }
      })();
      const answer = (events) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const ev of events) res.write(`data: ${JSON.stringify(ev)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      };
      if (!isAgentRequest(parsed)) return answer(textEvents("ok"));
      held.push(() => answer(toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "x" }) }])));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, held);
  } finally {
    for (const release of held) {
      try {
        release();
      } catch {
        // the client is gone
      }
    }
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

test("e2e: `cancel` appends run.finished cancelled with the next seq to a running job's stream", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    await withHeldServer(async (base, held) => {
      const env = childEnv(cwd, base, ENV);
      const launch = await runCompanion(["task", "--write", "--background", "--max-iterations", "6", "--cwd", cwd, "add a feature file"], { cwd, env, timeout: scaled(120_000) });
      assert.equal(launch.status, 0, launch.stderr);
      const id = onlyJob(cwd);
      const deadline = Date.now() + scaled(120_000); // v3.187.0 (chat-polish, TEST-1): the test's poll bound
      while (held.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      assert.ok(held.length > 0, "the worker reached the model");
      const before = readEvents(cwd, id);
      assert.equal(before[0].type, "run.started");
      const c = await runCompanion(["cancel", id, "--cwd", cwd], { cwd, env, timeout: scaled(60_000) });
      assert.equal(c.status, 0, c.stderr);
      const after = readEvents(cwd, id);
      const last = after.at(-1);
      assert.equal(last.type, "run.finished");
      assert.equal(last.status, "cancelled");
      assert.equal(last.exit_status, 1);
      assert.equal(last.seq, before.at(-1).seq + 1, "the next seq");
      assert.equal(last.report, "");
      assert.deepEqual(validateAgainstSchema(SCHEMA, last), []);
      assert.equal(after.filter((e) => e.type === "run.finished").length, 1);
    });
  });
});

// v3.187.0 (chat-polish, IDE-4): question.answered carries the operator's answer and the question's opaque id. Field
// (docs/BACKLOG.md IDE-4): it carried neither, so a replayed view, ACP and the event log could not see the answer.
// Three questions with the same text (one id each); the first answer holds the run's own key (redacted in the event and
// the log, raw in the model's tool result), the third is 5000 characters (exactly 4000 on the event); the answers
// arrive through the real `steer` command, and no steer event carries them.
test("e2e: question and question.answered share a question_id; the answer is redacted and bounded on the event and the log, raw for the model", { skip: !gitAvailable() }, async () => {
  const SECRET = "sk-test-secret";
  const LONG = "z".repeat(5000);
  const answers = [`use ${SECRET} for the port`, "yes", LONG];
  await withTempWorkspace(async (cwd) => {
    seedRepo(cwd);
    let agentCalls = 0;
    let rawForModel = false;
    const model = (body) => {
      const parsed = JSON.parse(body);
      if (!isAgentRequest(parsed)) return textEvents("ok");
      if ((parsed.messages ?? []).some((m) => m.role === "tool" && String(m.content ?? "").includes(SECRET))) rawForModel = true;
      agentCalls += 1;
      if (agentCalls <= 3) return toolEvents([{ name: "ask_user_question", arguments: JSON.stringify({ question: "Which port?", options: ["8080", "9090"] }) }]);
      if (agentCalls === 4) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "port.js", content: "export const port = 8080;\n" }) }]);
      return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Set the port." }) }]);
    };
    await withModelServer(model, async (base) => {
      const env = childEnv(cwd, base, { ...ENV, RECKON_API_KEY: SECRET });
      const run = runCompanion(["task", "--write", "--events", "--max-iterations", "10", "--cwd", cwd, "Set the port, ask me which"], { cwd, env, timeout: scaled(300_000) });
      const seenIds = [];
      const steerOut = [];
      const deadline = Date.now() + scaled(240_000);
      for (const answer of answers) {
        let record = null;
        let id = null;
        while (Date.now() < deadline) {
          const ids = jobIds(cwd);
          if (ids.length === 1) {
            const file = withPluginData(cwd, () => path.join(resolveJobsDir(cwd), `${ids[0]}.question.json`));
            try {
              record = JSON.parse(fs.readFileSync(file, "utf8"));
            } catch {
              record = null;
            }
            if (record && record.id && !seenIds.includes(record.id)) {
              id = ids[0];
              break;
            }
          }
          await new Promise((r) => setTimeout(r, 150));
        }
        assert.ok(id, "the run asked its question");
        seenIds.push(record.id);
        const s = await runCompanion(["steer", id, answer, "--cwd", cwd, "--json"], { cwd, env, timeout: scaled(60_000) });
        assert.equal(s.status, 0, s.stderr);
        steerOut.push(s.stdout);
      }
      const r = await run;
      assert.equal(r.timedOut, false);
      const id = onlyJob(cwd);
      const events = readEvents(cwd, id);
      assertWellFormedStream(events, "question run");
      const questions = events.filter((e) => e.type === "question");
      const echoes = events.filter((e) => e.type === "question.answered");
      assert.equal(questions.length, 3);
      assert.equal(echoes.length, 3);
      for (const q of questions) assert.match(q.question_id, /^q-[0-9a-f]{12}$/);
      assert.equal(new Set(questions.map((q) => q.question_id)).size, 3, "the same text asked three times is three ids");
      assert.deepEqual(questions.map((q) => q.question_id), seenIds, "the inbox record carries the event's id");
      assert.deepEqual(echoes.map((e) => e.question_id), seenIds, "each echo carries its question's id");
      assert.ok(!echoes[0].answer.includes(SECRET), echoes[0].answer);
      assert.match(echoes[0].answer, /^use .+ for the port$/, "redacted, not dropped");
      assert.equal(echoes[1].answer, "yes");
      assert.equal(echoes[2].answer, "z".repeat(4000), "5000 characters -> exactly 4000");
      // v3.194.0 (ENG-13): source-typed control notices retain the same bounded, redacted prose.
      const answeredLogs = events.filter((e) => e.type === "notice" && e.code === "operator-control" && /^Operator answered: /.test(e.text));
      assert.equal(answeredLogs.length, 3);
      assert.ok(answeredLogs.every((e) => !e.text.includes(SECRET)), "the typed control notice is redacted");
      const steers = events.filter((e) => e.type === "steer");
      for (const s of steers) assert.ok(!answers.includes(s.text) && !echoes.some((e) => e.answer === s.text), `a steer carried an answer: ${s.text.slice(0, 60)}`);
      // The model's tool result keeps the raw answer (the run needs what the operator said), and the tool.result event
      // has mirrored that result since v3.178.0 - the one stdout line that may hold it. Every copy this change owns
      // (question.answered, the Operator answered line, the job log, the steer output) is redacted.
      const leaking = events.filter((e) => JSON.stringify(e).includes(SECRET));
      assert.deepEqual(leaking.map((e) => `${e.type}:${e.name ?? ""}`), ["tool.result:ask_user_question"], "only the mirrored tool result holds the raw answer");
      assert.ok(rawForModel, "the model's tool result keeps the raw text");
      // The job log: its Operator answered / steering lines are redacted; the one line that holds the raw answer is the
      // mirrored tool output (pre-existing, as on the event stream above).
      const logLines = readLog(cwd, id).split("\n");
      assert.ok(logLines.some((l) => /Operator answered: use .+ for the port/.test(l)));
      assert.ok(logLines.some((l) => /Operator steering queued: use .+ for the port/.test(l)));
      assert.deepEqual(logLines.filter((l) => l.includes(SECRET)).map((l) => l.trim()), [`"answer": "use ${SECRET} for the port",`], "only the mirrored tool output holds it");
      for (const out of steerOut) assert.ok(!out.includes(SECRET), "the steer command's output has no secret");
    });
  });
});
