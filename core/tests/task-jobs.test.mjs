// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { cancelRegisteredRun, ownerGone, registerRunOwner } from "../scripts/lib/run-owner.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { ActionQueue, terminateOwnedWorker } from "../scripts/lib/action-queue.mjs";
import { ProactivePolicy, runProactiveCommand, recordProactiveEvent } from "../scripts/lib/proactive.mjs";
import { setPendingQuestion } from "../scripts/lib/inbox.mjs";
import { runTrackedJob } from "../scripts/lib/tracked-jobs.mjs";
import { resolveJobFile, readJobFile, resolveStateDir } from "../scripts/lib/state.mjs";
import { enqueueBackgroundTask, recoverBackgroundTasks, buildTaskJob } from "../scripts/lib/task-jobs.mjs";

import { buildReviewJobMetadata, renderQueuedTaskLaunch } from "../scripts/lib/task-jobs.mjs";

// Pure job-metadata helpers, extracted from the companion; now unit-testable in isolation.
test("buildReviewJobMetadata: maps review name → kind/title/summary", () => {
  const adv = buildReviewJobMetadata("Adversarial Review", { label: "PR #7" });
  assert.deepEqual(adv, { kind: "adversarial-review", title: "Reckon Adversarial Review", summary: "Adversarial Review PR #7" });

  const plain = buildReviewJobMetadata("Review", { label: "branch feat" });
  assert.equal(plain.kind, "review");
  assert.equal(plain.title, "Reckon Review", "the bare 'Review' name isn't doubled");
  assert.equal(plain.summary, "Review branch feat");

  const rescue = buildReviewJobMetadata("Rescue", { label: "x" });
  assert.equal(rescue.kind, "review", "any non-adversarial name is the 'review' kind");
  assert.equal(rescue.title, "Reckon Rescue");
});

test("renderQueuedTaskLaunch: names the job and points at status", () => {
  const line = renderQueuedTaskLaunch({ title: "Reckon Task", jobId: "task_abc123" });
  assert.match(line, /Reckon Task queued in the background as task_abc123/);
  assert.match(line, /\/reckon:status task_abc123/);
});

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-actions-"));
  fs.mkdirSync(path.join(cwd, ".git"));
  t.after(() => { fs.rmSync(resolveStateDir(cwd), { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); });
  return cwd;
}

test("durable actions: exclusive ownership, uncertain recovery and terminal/cancel replay", async t => {
  // A missing process group is not proof that the exact owned child is absent.
  for (const code of ["ESRCH", "EPERM"]) {
    const calls = [];
    const result = terminateProcessTree(424242, { platform: "linux", killImpl: (pid, signal) => {
      calls.push([pid, signal]);
      if (pid < 0) throw Object.assign(new Error("group unavailable"), { code });
    } });
    assert.deepEqual(calls, [[-424242, "SIGTERM"], [424242, "SIGTERM"]]);
    assert.equal(result.delivered, true);
    assert.equal(result.method, "process");
  }
  assert.equal(terminateProcessTree(424242, { platform: "linux", killImpl: () => { throw Object.assign(new Error("absent"), { code: "ESRCH" }); } }).delivered, false);
  assert.throws(() => terminateProcessTree(424242, { platform: "linux", killImpl: () => { throw Object.assign(new Error("denied"), { code: "EPERM" }); } }), /denied/);
  const cwd = fixture(t), request = { prompt: "Только ответ по-русски", write: false, criteria: ["ответ"] };
  const q = new ActionQueue(cwd, { pid: 424242, isAlive: () => true });
  q.enqueue("task-safe", request);
  q.locked("task-safe", () => assert.throws(() => new ActionQueue(cwd).claim("task-safe", request), /action-busy-or-interrupted-lock/));
  const claim = q.claim("task-safe", request);
  assert.equal(claim.status, "claimed");
  assert.equal(new ActionQueue(cwd, { isAlive: () => true }).claim("task-safe", request).status, "action-already-claimed");
  assert.equal(q.settle("task-safe", "wrong-owner", "completed"), false);
  const dead = new ActionQueue(cwd, { isAlive: () => false });
  assert.equal(dead.recover()[0].status, "recovery-required");
  assert.equal(dead.claim("task-safe", request).status, "recovery-required");
  assert.equal(q.settle("task-safe", claim.token, "completed"), false);
  // ENG-19, a reboot: the PID is alive again but belongs to another process. A worker born before this boot is gone; one
  // from this boot is compared by its birth time, and an unanswered probe keeps it.
  const owner = { pid: 424242, startedAt: Date.now() };
  const ps = (stdout, status = 0) => ({ platform: "linux", probe: true, isAlive: () => true, run: () => ({ status, stdout }) });
  assert.equal(ownerGone({ ...owner, startedAt: Date.now() - 3_600_000 }, { isAlive: () => true, bootAt: Date.now() - 60_000 }), true, "a worker older than the boot is gone");
  assert.equal(ownerGone(owner, { isAlive: () => true, bootAt: Date.now() - 3_600_000 }), false);
  assert.equal(ownerGone(owner, { ...ps("Mon Jan  4 10:00:00 2021"), bootAt: 0 }), true);
  assert.equal(ownerGone(owner, { ...ps(new Date().toString().slice(0, 24)), bootAt: 0 }), false);
  assert.equal(ownerGone(owner, { ...ps("", 1), bootAt: 0 }), false);
  q.enqueue("task-reboot", request);
  const before = q.claim("task-reboot", request);
  assert.equal(q.interrupted("task-reboot"), false);
  const row = q.read("task-reboot");
  row.owner.startedAt = 1;
  q.write(row);
  assert.equal(q.interrupted("task-reboot"), true);
  assert.equal(q.read("task-reboot").status, "recovery-required");
  assert.equal(q.settle("task-reboot", before.token, "completed"), false);
  fs.rmSync(q.file("task-reboot"));
  q.enqueue("task-terminal", request);
  const second = q.claim("task-terminal", request);
  assert.equal(q.settle("task-terminal", second.token, "completed"), true);
  assert.equal(q.claim("task-terminal", request).status, "action-already-claimed");
  q.enqueue("task-cancel", request); q.cancel("task-cancel");
  assert.equal(q.claim("task-cancel", request).status, "action-already-claimed");
  q.enqueue("task-cancel-active", request);q.claim("task-cancel-active", request);
  assert.equal(q.cancel("task-cancel-active").pid,424242,"cancel captures the claimed process inside its lock");
  fs.writeFileSync(q.file("task-corrupt"), "{");
  assert.equal(dead.recover().find(x => x.id === "task-corrupt").status, "recovery-required");
  assert.throws(() => q.claim("../escape", request), /action-invalid-id/);
  const kills=[],owners=[];
  q.enqueue("task-cancel-bound",request);q.claim("task-cancel-bound",request);
  q.cancelWorker("task-cancel-bound",{legacyPid:123,kill:p=>kills.push(p),owned:(owner,id)=>owners.push({owner,id})});
  assert.deepEqual(kills,[],"a queue-owned launch never falls back to job-file PIDs");
  assert.equal(owners[0].owner.pid,424242);
  assert.equal(owners[0].id,"task-cancel-bound");
  assert.equal(typeof owners[0].owner.startedAt,"number");
  assert.throws(()=>q.cancelWorker("legacy-job",{legacyPid:123,kill:p=>kills.push(p)}),/job-cancel-unverified/);
  assert.deepEqual(kills,[],"an unsealed legacy PID never authorizes a signal");
  q.enqueue("task-cancel-unknown",request);q.claim("task-cancel-unknown",request);
  assert.throws(()=>q.cancelWorker("task-cancel-unknown",{owned:()=>false}),/action-cancel-unverified/);
  assert.equal(q.read("task-cancel-unknown").status,"recovery-required","unverified termination is not reported as cancelled");
  q.enqueue('task-cancel-probe-error',request);q.claim('task-cancel-probe-error',request);
  assert.throws(()=>q.cancelWorker('task-cancel-probe-error',{owned:()=>{throw Error('private OS probe error');}}),/action-cancel-unverified/);
  assert.equal(q.read('task-cancel-probe-error').status,'recovery-required','a throwing probe preserves uncertain ownership');
  q.enqueue('task-shared-cli',request);q.claim('task-shared-cli',request);
  const sharedIdentity={...q.read('task-shared-cli').owner,cli:true};delete sharedIdentity.token;
  const a=registerRunOwner(cwd,'task-shared-cli',{identity:sharedIdentity}),b=registerRunOwner(cwd,'another-shared-run',{identity:sharedIdentity});
  try {
    q.write({...q.read('task-shared-cli'),owner:{...q.read('task-shared-cli').owner,cli:true}});
    let signals=0;
    assert.throws(()=>q.cancelWorker('task-shared-cli',{owned:()=>{signals++;return true;}}),/action-cancel-unverified/);
    assert.equal(signals,0,'a shared CLI process cannot be cancelled through its queue row');
    assert.equal(q.read('task-shared-cli').status,'recovery-required');
  }finally{b.release();a.release();}
  assert.equal(terminateOwnedWorker({pid:424242},"task-cancel-bound",{run:()=>{throw Error("must not probe an unbound PID");}}),false);

  // Only our harmless fixture may be killed, including in ablated source runs.
  const script=path.join(cwd,"cancel-worker.mjs"),id="cancel-fixture";
  fs.writeFileSync(script,'process.stdout.write(JSON.stringify({pid:process.pid,startedAt:Math.round(Date.now()-process.uptime()*1000),script:process.argv[1]})+"\\n");setInterval(()=>{},1000);');
  const child=spawn(process.execPath,[script,"task-worker","--job-id",id],{stdio:["ignore","pipe","pipe"],windowsHide:true});
  try {
    const [data]=await once(child.stdout,"data",{signal:AbortSignal.timeout(5000)}),owner=JSON.parse(String(data).trim());
    assert.equal(terminateOwnedWorker({...owner,startedAt:owner.startedAt-10000},id),false,"PID reuse/birth mismatch refuses cancellation");
    assert.doesNotThrow(()=>process.kill(child.pid,0),"birth mismatch leaves our unrelated fixture alive");
    assert.equal(terminateOwnedWorker({...owner,script:script+"-other"},id),false,"different script refuses cancellation");
    assert.doesNotThrow(()=>process.kill(child.pid,0));
    assert.equal(terminateOwnedWorker(owner,id+"-other"),false,"different job refuses cancellation");
    assert.doesNotThrow(()=>process.kill(child.pid,0));
    assert.equal(terminateOwnedWorker(owner,id),true,"exact owned fixture can be cancelled");
    await once(child,"exit",{signal:AbortSignal.timeout(5000)});
  } finally { if(child.exitCode===null&&child.signalCode===null)child.kill(); }
  const foreground=path.join(cwd,'reckon-companion.mjs'),fgId='foreground-fixture';
  // Simulate a slow Node startup / clock correction: approximate uptime birth is
  // not the OS birth. The same exact sealed identity must cover both CLI modes.
  fs.writeFileSync(foreground,'const clock=Date.now;Date.now=()=>clock()+10000;const {registerRunOwner}=await import('+JSON.stringify(pathToFileURL(path.resolve('core/scripts/lib/run-owner.mjs')).href)+');Date.now=clock;const r=registerRunOwner('+JSON.stringify(cwd)+','+JSON.stringify(fgId)+');process.stdout.write(JSON.stringify(r.owner)+"\\n");setInterval(()=>{},1000);');
  for(const mode of ['task','task-worker']) {
  const fg=spawn(process.execPath,[path.relative(process.cwd(),foreground),mode,'--job-id',fgId],{stdio:['ignore','pipe','pipe'],windowsHide:true});
  try {
    const [data]=await once(fg.stdout,'data',{signal:AbortSignal.timeout(5000)}),owner=JSON.parse(String(data).trim());
    assert.equal(owner.mode,mode);assert.equal(owner.cli,true);
    if(process.platform!=='win32') {
      assert.equal(Number.isSafeInteger(owner.osStartedAt),true);
      assert.equal(terminateOwnedWorker({...owner,osStartedAt:owner.osStartedAt+1000},fgId),false,'an OS birth mismatch cannot authorize cancellation');
      const forged=owner.titleProof.slice(0,-1)+(owner.titleProof.endsWith('0')?'1':'0');
      assert.equal(terminateOwnedWorker({...owner,titleProof:forged},fgId),false,'forged title cannot authorize cancellation');
    }
    assert.equal(terminateOwnedWorker(owner,fgId+'-other'),false,'sealed foreground/worker receipt belongs to this job only');
    if(process.platform==='win32')assert.match(owner.createdTicks,/^\d{17,19}$/);
    if(process.platform==='win32')assert.equal(terminateOwnedWorker({...owner,createdTicks:String(BigInt(owner.createdTicks)+1n)},fgId),false,'foreground birth requires exact ticks, not an approximate timestamp');
    if(process.platform==='win32')assert.equal(terminateOwnedWorker({...owner,commandSha:'0'.repeat(64)},fgId),false,'a different OS launch fingerprint refuses cancellation');
    assert.equal(terminateOwnedWorker({...owner,mode:'review'},fgId),false,'another foreground command mode refuses cancellation');
    assert.doesNotThrow(()=>process.kill(fg.pid,0));
    assert.equal(cancelRegisteredRun(cwd,fgId,null),true,'a foreground CLI without --job-id uses its sole live receipt');
    await once(fg,'exit',{signal:AbortSignal.timeout(5000)});
    assert.equal(terminateOwnedWorker(owner,fgId),true,'a sealed owner already stopped by the native host is verified absent');
    assert.equal(terminateOwnedWorker({...owner,titleProof:undefined,createdTicks:undefined,commandSha:undefined},fgId),false,'an unsealed stale PID alone is never verified cancelled');
    assert.equal(terminateOwnedWorker(owner,fgId,{platform:'linux',run:()=>({status:1,stdout:'',stderr:'probe failure'})}),false,'an OS error is not absence');
  }finally{if(fg.exitCode===null&&fg.signalCode===null)fg.kill();}
  }
  if(process.platform!=='win32') {
    fs.writeFileSync(foreground,'import {registerRunOwner} from '+JSON.stringify(pathToFileURL(path.resolve('core/scripts/lib/run-owner.mjs')).href)+';process.on("SIGTERM",()=>{});const r=registerRunOwner('+JSON.stringify(cwd)+','+JSON.stringify(fgId)+');process.stdout.write(JSON.stringify(r.owner)+"\\n");setInterval(()=>{},1000);');
    const stubborn=spawn(process.execPath,[foreground,'task'],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    try {
      const [data]=await once(stubborn.stdout,'data',{signal:AbortSignal.timeout(5000)}),owner=JSON.parse(String(data).trim());
      assert.equal(terminateOwnedWorker(owner,fgId),false,'delivered SIGTERM is not completed cancellation');
      assert.doesNotThrow(()=>process.kill(stubborn.pid,0),'the live worker remains explicitly unverified');
    }finally{stubborn.kill('SIGKILL');await once(stubborn,'exit',{signal:AbortSignal.timeout(5000)});}
  }
});

test("durable actions: exact mandate, workspace, legacy and bounded receipt validation", async t => {
  await verifyProactivePolicy(t);
  const cwd = fixture(t), request = { prompt: "Do not change files", write: false, language: "ru" };
  const q = new ActionQueue(cwd);
  q.enqueue("task-authority", request);
  for (const changed of [{ ...request, write: true }, { ...request, language: "en" }, { ...request, prompt: "Run tests" }]) {
    assert.throws(() => q.claim("task-authority", changed), /action-authority-mismatch/);
  }
  const row = q.read("task-authority");
  for (const patch of [{ source: "github-bot" }, { workspace: path.dirname(cwd) }, { v: 2 }]) {
    q.write({ ...row, mandate: { ...row.mandate, ...patch } });
    assert.throws(() => q.claim("task-authority", request), /action-authority-mismatch/);
  }
  q.write(row);
  assert.equal(q.claim("task-authority", request).status, "claimed");
  assert.throws(() => q.claim("task-legacy", request), /action-missing-authority/);
  assert.throws(() => q.enqueue("task-huge", { prompt: "x".repeat(1024 * 1024) }), /action-record-too-large/);
  assert.equal(fs.readdirSync(q.dir).some(f => f.endsWith(".tmp") || f.endsWith(".lock")), false);
  for(let i=0;i<129;i++){
    const id="receipt-"+i;
    fs.writeFileSync(q.file(id),JSON.stringify({...row,id,status:"settled",settledAt:new Date(i).toISOString()}));
  }
  q.prune();
  assert.equal(q.recover().filter(r=>r.status==="settled").length,128,"bounded terminal retention");
  assert.equal(q.read("task-authority").status,"running","retention preserves active authority");
  for(let i=0;i<127;i++)fs.writeFileSync(q.file("pending-"+i),JSON.stringify({...row,id:"pending-"+i}));
  assert.throws(()=>q.enqueue("task-overflow",request),/action-queue-full/,"pending/corrupt evidence is preserved when storage is full");
});

// ENG-21: extend the existing authority/receipt registration, retain its checks
// and numeric quota. No extra worker, shell or model is needed for policy cases.
async function verifyProactivePolicy(t) {
  const cwd = fixture(t); let clock = 86400000 + 3600000;
  assert.equal(spawnSync("git",["init","--quiet"],{cwd,encoding:"utf8",windowsHide:true}).status,0,"nested discovery needs a valid repository, not an empty .git marker");
  const p = new ProactivePolicy(cwd, { now: () => clock });
  t.after(() => fs.rmSync(p.dir, { recursive: true, force: true }));
  const event = key => ({ rule: "question-waiting", job: "task-attention", key });
  assert.equal(p.status().policy.mode, "off");
  assert.equal(p.event(event("off")).outcome, "off");
  assert.equal(fs.existsSync(p.dir), false, "off makes no private files");
  assert.throws(() => p.configure({ revision: 1, mode: "observe" }), /stale-policy/);
  p.configure({ revision: 0, mode: "observe", rule: "question-waiting", cooldownMinutes: 0 });
  assert.throws(() => p.configure({ revision: 1, mode: "auto", rule: "question-waiting", approveRevision: 1 }), /insufficient-observations/);
  for (const key of ["a", "b", "c"]) {
    const row = p.event(event(key)); assert.equal(row.outcome, "would-notify");
    p.rate({ revision: 1, decision: row.id, value: "helpful" });
    p.rate({ revision: 1, decision: row.id, value: "helpful" });
  }
  const before = p.status(); assert.equal(before.measurements["question-waiting"].labelled, 3);
  assert.equal(before.decisions[0].policyRevision,1);assert.equal(before.decisions[0].mode,"observe");
  assert.deepEqual(before.measurements["question-waiting"].attention,{simulated:3,queued:0,suppressed:0});
  assert.equal(before.measurements["question-waiting"].noiseRate,0);
  const nested=path.join(cwd,"nested");fs.mkdirSync(nested);
  assert.doesNotThrow(()=>assert.deepEqual(new ProactivePolicy(nested).status(),before),"nested launches share the canonical workspace policy");
  assert.equal(before.notifications.length, 0);
  p.rate({ revision: 1, decision: before.decisions[0].id, value: "noise" });
  assert.throws(() => p.configure({ revision: 1, mode: "auto", rule: "question-waiting", approveRevision: 1 }), /insufficient-observations/);
  p.rate({ revision: 1, decision: before.decisions[0].id, value: "helpful" });
  assert.throws(() => p.configure({ revision: 1, mode: "auto", rule: "question-waiting" }), /explicit-approval-required/);
  assert.throws(() => p.configure({ revision: 0, mode: "auto", rule: "question-waiting", approveRevision: 0 }), /stale-policy/);
  p.configure({ revision: 1, mode: "auto", rule: "question-waiting", approveRevision: 1 });
  assert.equal(p.event(event("budget")).outcome, "suppressed-budget");
  clock += 86400000;
  const notified = p.event(event("new-day")); assert.equal(notified.outcome, "notified");
  assert.equal(new ProactivePolicy(cwd).status().notifications.length, 1, "notification survives restart");
  assert.equal(p.event(event("new-day")).replay, true);
  assert.equal(p.status().usage["question-waiting"].count, 1, "replay cannot spend twice");
  assert.equal(p.event({ rule: "run-failed", job: "task-other-rule", key: "terminal" }).outcome, "would-notify", "approval is per rule");
  p.acknowledge({ decision: notified.id }); p.acknowledge({ decision: notified.id });
  assert.equal(p.status().notifications.length, 0);
  assert.throws(() => p.rate({ revision: 2, decision: notified.id, value: "helpful" }), /not-observation/);
  p.configure({ revision: 2, rule: "question-waiting", limit: 1, cooldownMinutes: 30 });
  assert.deepEqual(p.status().policy.approved, {}); assert.equal(p.status().policy.mode, "observe");
  assert.equal(p.event(event("after-config")).outcome, "suppressed-budget", "editing cannot reset spend");
  clock += 86400000;
  assert.equal(p.event(event("next")).outcome, "would-notify");
  p.configure({ revision: 3, rule: "question-waiting", limit: 3 });
  assert.equal(p.event(event("too-soon")).outcome, "suppressed-cooldown");
  clock -= 1; assert.throws(() => p.event(event("clock")), /clock-regressed/); clock += 1;
  const bytes = fs.readFileSync(p.file);
  for (const args of [["event"], ["status", "--mode", "auto"], ["configure", "--revision", "4", "--mode", "observe", "--command", "whoami"],
    ["configure", "--revision", "NaN", "--mode", "observe"], ["status", "--json", "--json"]])
    assert.throws(() => runProactiveCommand([...args, "--cwd", cwd]), /proactive-/);
  assert.equal(runProactiveCommand(["status", "--cwd", cwd]).policy.revision, 4);
  assert.deepEqual(fs.readFileSync(p.file), bytes, "status and rejected CLI calls are read-only");
  fs.writeFileSync(path.join(p.dir, "ledger.lock"), "interrupted");
  assert.throws(() => p.status(), /busy-or-interrupted-lock/);
  assert.throws(() => p.event(event("lock")), /busy-or-interrupted-lock/);
  fs.unlinkSync(path.join(p.dir, "ledger.lock"));
  fs.writeFileSync(p.file, "{}"); assert.throws(() => p.status(), /invalid-ledger/);
  assert.equal(recordProactiveEvent(cwd, event("bad" )).outcome, "unavailable");
  assert.equal(fs.readFileSync(p.file, "utf8"), "{}", "corruption is not silently reset");
  fs.writeFileSync(p.file, bytes);
  const full = p.read(), seed = full.decisions[0];
  full.decisions = Array.from({ length: 512 }, (_, i) => ({ ...seed, id: i.toString(16).padStart(64, "0") })); p.write(full);
  assert.throws(() => p.event(event("capacity")), /ledger-full/); fs.writeFileSync(p.file, bytes);
  const other = fixture(t), otherPolicy = new ProactivePolicy(other);
  t.after(() => fs.rmSync(otherPolicy.dir, { recursive: true, force: true }));
  fs.mkdirSync(otherPolicy.dir, { recursive: true }); fs.copyFileSync(p.file, otherPolicy.file);
  assert.throws(() => otherPolicy.status(), /invalid-ledger/, "ledger cannot grant another workspace authority");
  // Real persisted fact hooks; task semantics and human output remain unchanged.
  p.configure({ revision: 4, rule: "question-waiting", limit: 20, cooldownMinutes: 0 });
  assert.ok(setPendingQuestion(cwd, "hook-question", "Только ответ?", { questionId: "question-hook" }));
  assert.ok(p.status().decisions.some(d => d.job === "hook-question" && d.rule === "question-waiting"));
  for (const [job, done] of [["hook-success", true], ["hook-failure", false]]) {
    const result = await runTrackedJob({ id: job, workspaceRoot: cwd, kind: "task" }, async () => ({ exitStatus: done ? 0 : 1,
      payload: { verdict: { done, reasons: [] } }, rendered: "Ответ по-русски", summary: "Согласованный результат" }));
    assert.equal(result.rendered, "Ответ по-русски");
    assert.ok(p.status().decisions.some(d => d.job === job && d.rule === (done ? "result-ready" : "run-failed")));
  }
  await assert.rejects(runTrackedJob({ id: "hook-throw", workspaceRoot: cwd, kind: "task" }, async () => { throw Error("original failure"); }), /original failure/);
  assert.ok(p.status().decisions.some(d => d.job === "hook-throw" && d.rule === "run-failed"));
  const noiseId = before.decisions[0].id;
  // Original configuration feedback is not transferable after budget changes.
  assert.throws(() => p.rate({ revision: 5, decision: noiseId, value: "noise" }), /not-observation/);
}

test("durable actions: persist before dispatch, failed spawn recovery and no uncertain redispatch", t => {
  const cwd = fixture(t), request = { cwd, prompt: "Only describe", write: false };
  const job = buildTaskJob(cwd.replaceAll("\\", "/"), { title: "Task", summary: "describe" }, false);
  let calls = 0;
  enqueueBackgroundTask(cwd, job, request, { spawnWorker: () => {
    calls++;
    assert.deepEqual(readJobFile(resolveJobFile(cwd, job.id)).request, request);
    assert.deepEqual(new ActionQueue(cwd).read(job.id).request, request);
    throw new Error("spawn unavailable");
  } });
  assert.equal(calls, 1);
  assert.equal(recoverBackgroundTasks(cwd)[0].status, "pending");
  // A crash after journalling but before the job file is harmless to recovery.
  fs.unlinkSync(resolveJobFile(cwd, job.id));
  const report = recoverBackgroundTasks(cwd, { dispatch: true, spawnWorker: () => { calls++; } });
  assert.equal(report[0].dispatched, true);
  const q = new ActionQueue(cwd, { isAlive: () => false });
  q.claim(job.id, request);
  q.recover();
  recoverBackgroundTasks(cwd, { dispatch: true, spawnWorker: () => { throw new Error("must never redispatch"); } });
  assert.equal(calls, 2);
  q.enqueue("task-pending-a", request, { ...job, id:"task-pending-a" });
  q.enqueue("task-pending-b", request, { ...job, id:"task-pending-b" });
  let resumed=0;
  recoverBackgroundTasks(cwd, { dispatch:true, spawnWorker:()=>{resumed++;} });
  assert.equal(resumed,1,"recovery dispatch is bounded to one launch");
  q.claim("task-pending-a",request);
  recoverBackgroundTasks(cwd, { dispatch:true, spawnWorker:()=>{resumed++;} });
  assert.equal(resumed,1,"an active claim keeps recovery from adding another worker");
});
