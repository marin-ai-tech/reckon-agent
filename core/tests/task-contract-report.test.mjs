// SPDX-License-Identifier: AGPL-3.0-or-later
// Exercise the actual report -> stored job -> status CLI -> typed event -> chat transport for all criterion outcomes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { renderTaskResult, buildTaskFooter } from "../scripts/lib/render.mjs";
import { buildTaskJob } from "../scripts/lib/task-jobs.mjs";
import { runTrackedJob } from "../scripts/lib/tracked-jobs.mjs";
import { createEventWriter } from "../scripts/lib/agent-events.mjs";
import { verdictLine } from "../scripts/lib/verdict.mjs";
import { readStoredJob } from "../scripts/lib/job-control.mjs";
import { withTempPluginData, withTempWorkspace, childEnv, runCompanion } from "./helpers.mjs";
import { buildTerminalDiagnostics } from "../scripts/lib/terminal-diagnostics.mjs";
import { buildResultExport } from "../scripts/lib/result-export.mjs";

test("result criteria: a verified response or artifact footer does not request an unrelated command", () => {
  const verdict = { done: true, gate: null, reasons: [] };
  for (const [result_type, outcome] of [["response", "assessed"], ["artifact", "checked"]]) {
    const resultAssessment = { result_type, status: "passed", criteria: [{ id: "AC1", outcome, method: "deterministic", reason: "agreed result" }] };
    const report = renderTaskResult({ rawOutput: "Ответ человеку." }, { verdict, resultAssessment });
    assert.doesNotMatch(report, /Nothing objective proves|add `--until/);
    assert.match(report, /Result criteria:/);
    if (outcome === "assessed") assert.match(report, /judgment, not a code gate/);
  }
  for (const resultAssessment of [null, { result_type: "response", status: "passed", criteria: [] }, { result_type: "response", status: "not-verified", criteria: [{ outcome: "not-verified" }] }, { result_type: "change", status: "passed", criteria: [{ outcome: "assessed" }] }]) {
    assert.match(verdictLine(verdict, { resultAssessment }), /Nothing objective proves/);
  }
});

test("result criteria: report bounds, redaction, unknown outcomes and legacy output", () => {
  const criteria = Array.from({ length: 25 }, (_, i) => ({ id: `AC${i} ` + "i".repeat(80), method: "m".repeat(90), outcome: "checked", reason: "api_key = sk-abcdefghijklmnopqrstuvwxyz0123456789\n" + "z".repeat(1000) }));
  const footer = buildTaskFooter({ resultAssessment: { criteria } }).join("\n");
  assert.equal(footer.split("Criterion ").length - 1, 20);
  assert.doesNotMatch(footer, /sk-abcdefghijklmnopqrstuvwxyz|i{21}|m{21}|z{301}/);
  assert.deepEqual(buildTaskFooter({ resultAssessment: { criteria: [{ id: "x", outcome: "constructor", method: "bad" }] } }), buildTaskFooter({}));
  assert.deepEqual(buildTaskFooter({ resultAssessment: null }), buildTaskFooter({}));
  const secret='diagnostic-fixture-secret';
  const diagnostic=buildTerminalDiagnostics({exitStatus:1,env:{RECKON_API_KEY:secret},payload:{verdict:{done:false},gate:{passed:false,chain:[{command:`https://user:pass@example.com/run?token=private ${secret}`,runtimeReceipt:{apiKey:secret}}]},resultAssessment:{criteria:Array.from({length:45},(_,i)=>({id:'AC'+i,outcome:'not-verified',reason:'x'.repeat(2000)}))}}});
  assert.equal(diagnostic.truncated,true);assert.equal(diagnostic.criteria.length,40);assert.equal(diagnostic.done,false);
  assert.ok(Buffer.byteLength(JSON.stringify(diagnostic))<=65536);assert.doesNotMatch(JSON.stringify(diagnostic),/diagnostic-fixture-secret|user:pass|token=private/);
  assert.equal(diagnostic.changes.recordedEdits,null,'absence of a record never proves zero edits');
  for(const [cause,exitStatus,payload] of [
    ['completed',0,{verdict:{done:true,reasons:[]},resultAssessment:{criteria:[{id:'AC1',outcome:'checked',method:'command'}]}}],
    ['engine-incomplete',0,{}],
    ['acceptance-failed',0,{verdict:{done:false,reasons:[{code:'result-unverified',text:'Agreed criterion remains unverified'}]}}],
    ['runtime-unavailable',1,{gate:{passed:false,failedInfrastructure:'Maven unavailable',chain:[{command:'mvn -q test',executedCommand:'C:/Maven/bin/mvn.cmd -q test',exitCode:1,runtimeReceipt:{kind:'maven'}}]}}],
    ['provider-failed',1,{stopReason:'error',providerFailure:{kind:'request-failed',httpStatus:503}}],
    ['cancelled',1,{stopReason:'cancelled'}],
    ['limit',1,{stopReason:'max_iterations'}]
  ]){
    const actual=buildTerminalDiagnostics({payload,exitStatus,env:{}});
    assert.equal(actual.cause,cause);assert.equal(actual.done,cause==='completed');
    if(cause==='runtime-unavailable')assert.equal(actual.gate.chain[0].executedCommand,'C:/Maven/bin/mvn.cmd -q test');
  }
  const review=buildTerminalDiagnostics({kind:'adversarial-review',exitStatus:0,payload:{}});
  assert.equal(review.cause,'process-completed');assert.equal(review.done,false,'a completed review is not a task DONE verdict');
});


test("result criteria: report, actual status CLI, event and chat preserve the same four outcomes", async () => {
  await withTempPluginData(async (profile) => withTempWorkspace(async (ws) => {
    const outcomes = ["checked", "assessed", "failed", "not-verified"];
    const criteria = outcomes.map((outcome, i) => ({ id: `AC${i + 1}`, outcome, method: i === 0 ? "command" : "semantic", reason: `criterion reason ${i + 1}` }));
    const resultAssessment = { status: "failed", criteria };
    const verdict = { done: false, reasons: [{ code: "result-unverified", text: "The agreed criteria were not all verified" }] };
    const report = renderTaskResult({ rawOutput: "Ответ на запрос человека." }, { resultAssessment, verdict });
    const job = buildTaskJob(ws, { title: "Criterion parity", summary: "bounded transport" }, false);
    const file = path.join(ws, "events.ndjson"), writer = createEventWriter(file, job.id);
    writer.emit({ type: "run.started", kind: "task", title: "Criterion parity" });
    await runTrackedJob(job, async () => ({ exitStatus: 1, payload: { verdict, resultAssessment }, rendered: report, summary: "Ответ на запрос человека." }), { events: writer });
    const r = await runCompanion(["status", job.id, "--cwd", ws, "--json"], { cwd: ws, env: childEnv(ws, "http://127.0.0.1:1", { CLAUDE_PLUGIN_DATA: profile }), timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    const status = JSON.parse(r.stdout).job;
    const stored = readStoredJob(ws, job.id);
    assert.deepEqual(status.criteria, criteria, "status lost the criterion outcomes");
    assert.deepEqual(stored.result.resultAssessment.criteria, criteria);
    assert.equal(stored.rendered, report); assert.equal(status.counters.done, false); assert.equal(status.status, "failed");
    const events = fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse), finished = events.at(-1);
    assert.deepEqual(finished.criteria, criteria); assert.equal(finished.report, stored.rendered); assert.equal(finished.verdict.done, false);
    for (const c of criteria) assert.ok(report.includes(`${c.id} [${c.method}]: ${c.outcome}`), `report lost ${c.id} ${c.outcome}`);
    assert.match(report, /assessed.*judgment/);
    assert.deepEqual(finished.terminal,stored.result.terminal,'typed stream and stored result share captured diagnosis');
    fs.writeFileSync(path.join(ws,'later-unrelated.txt'),'must never enter historical diagnostics');
    const exported=buildResultExport({job,storedJob:stored,eventsFile:file,env:{}});
    assert.deepEqual(exported.terminal,finished.terminal);assert.doesNotMatch(JSON.stringify(exported.terminal),/later-unrelated/);
    const crashed=buildTaskJob(ws,{title:'provider throw'},false),crashFile=path.join(ws,'crash.jsonl'),crashEvents=createEventWriter(crashFile,crashed.id);
    await assert.rejects(runTrackedJob(crashed,async()=>{throw Object.assign(new Error('fixture provider error'),{status:503});},{events:crashEvents}),/fixture provider error/);
    assert.equal(readStoredJob(ws,crashed.id).result.terminal.cause,'provider-failed');
    assert.equal(JSON.parse(fs.readFileSync(crashFile,'utf8').trim()).terminal.cause,'provider-failed');
  }));
});