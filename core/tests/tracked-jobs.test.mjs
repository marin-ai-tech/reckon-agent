// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { createProgressReporter, runTrackedJob } from "../scripts/lib/tracked-jobs.mjs";
import { registerRunOwner, cancelRegisteredRun, currentRunIdentity, terminateOwnedWorker } from "../scripts/lib/run-owner.mjs";
import { readJobFile, resolveJobFile, listJobs } from "../scripts/lib/state.mjs";
import { withTempPluginData, withTempWorkspace } from "./helpers.mjs";
import { resolveWorkspaceRoot } from "../scripts/lib/workspace.mjs";

function withTempLog(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tj-"));
  const logFile = path.join(dir, "job.log");
  fs.writeFileSync(logFile, "");
  try {
    return fn(logFile);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// FEEDBACK AH4: repeated identical progress lines ("Generating response...") must collapse
// to a single log line instead of one per stream poll, while onEvent still fires each time.
test("createProgressReporter: collapses consecutive identical messages", async () => {
  const first=currentRunIdentity(),clock=Date.now;let copy;
  try{Date.now=()=>clock()+12345;copy=await import('../scripts/lib/run-owner.mjs?tracked-birth-proof=1');}finally{Date.now=clock;}
  assert.equal(copy.currentRunIdentity().startedAt,first.startedAt,'module copies share one process birth despite wall-clock correction');
  const argv=process.argv;let unverified;
  try{process.argv=[process.execPath,path.resolve('reckon-companion.mjs'),'task'];assert.doesNotThrow(()=>{unverified=currentRunIdentity({platform:'win32',run:()=>({status:null,error:{code:'ETIMEDOUT'}})});},'an owner probe failure must not abort task execution');}finally{process.argv=argv;}
  assert.equal(unverified.cli,true);assert.equal(unverified.createdTicks,undefined);
  assert.equal(terminateOwnedWorker(unverified,'probe-timeout',{platform:'win32',run:()=>{throw Error('unverified identity must not reach an OS termination probe');}}),false,'probe failure never authorizes cancellation');
  withTempLog((logFile) => {
    const events = [];
    const report = createProgressReporter({ logFile, onEvent: (e) => events.push(e.message) });
    report("Generating response...");
    report("Generating response...");
    report("Generating response...");
    report("Reasoning...");
    report("Generating response...");

    const lines = fs
      .readFileSync(logFile, "utf8")
      .split("\n")
      .filter((l) => l.includes("Generating response...") || l.includes("Reasoning..."));
    // 3 distinct runs of lines: Generating (x3 collapsed), Reasoning, Generating again.
    assert.equal(lines.length, 3);
    // onEvent fires for every emit so live consumers keep ticking.
    assert.equal(events.length, 5);
  });
  await withTempPluginData(()=>withTempWorkspace(async cwd=>{
    const a=registerRunOwner(cwd,'copy-a',{identity:{...first,cli:true}});
    const b=copy.registerRunOwner(cwd,'copy-b',{identity:{...copy.currentRunIdentity(),cli:true}});
    try{assert.throws(()=>cancelRegisteredRun(cwd,'copy-a',a.owner,{terminate:()=>{throw Error('shared copies must never reach termination');}}),/shared or embedded/);}finally{b.release();a.release();}
    const git=dir=>{const r=spawnSync('git',['init','--initial-branch=main'],{cwd:dir,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);};
    git(cwd);const nested=path.join(cwd,'nested');fs.mkdirSync(nested);
    await runTrackedJob({id:'tracked-scope',workspaceRoot:nested,kind:'task'},async()=>{
      git(nested);assert.equal(path.resolve(resolveWorkspaceRoot(nested)),path.resolve(cwd),'tracked execution pins its state root');
      return{exitStatus:0,payload:{},rendered:'done'};
    });
    assert.equal(path.resolve(resolveWorkspaceRoot(nested)),path.resolve(nested),'tracked scope is released');
    let owner;
    const job={id:'tracked-owner',workspaceRoot:cwd,kind:'task',title:'Owned run'};
    await runTrackedJob(job,async()=>{
      owner=readJobFile(resolveJobFile(cwd,job.id)).processOwner;
      assert.equal(owner.jobId,job.id);assert.equal(owner.pid,process.pid);
      assert.equal(Object.hasOwn(listJobs(cwd)[0],'processOwner'),false,'private receipt is not added to the public index');
      assert.throws(()=>cancelRegisteredRun(cwd,job.id,owner,{terminate:()=>{throw Error('must not kill an embedded test worker');}}),/shared or embedded/);
      return{exitStatus:0,payload:{verdict:{done:true}},rendered:'done',summary:'done'};
    });
    assert.throws(()=>cancelRegisteredRun(cwd,job.id,owner,{terminate:()=>{throw Error('retired owner');}}),/does not match/);
    await assert.rejects(runTrackedJob({...job,id:'tracked-owner-fail'},async()=>{
      owner=readJobFile(resolveJobFile(cwd,'tracked-owner-fail')).processOwner;throw Error('fixture runner failure');
    }),/fixture runner failure/);
    assert.throws(()=>cancelRegisteredRun(cwd,'tracked-owner-fail',owner),/does not match/);
  }));
});

test("createProgressReporter: a titled block always passes through and resets dedup", async () => {
  withTempLog((logFile) => {
    const report = createProgressReporter({ logFile });
    report("Generating response...");
    report("Generating response..."); // collapsed
    report({ message: "Verification: edit_file", logTitle: "Verify edit_file", logBody: "{...}" });
    report("Generating response..."); // distinct again (block reset dedup)

    const content = fs.readFileSync(logFile, "utf8");
    const genLines = content.split("\n").filter((l) => l.includes("Generating response..."));
    assert.equal(genLines.length, 2, "two distinct Generating lines around the block");
    assert.ok(content.includes("Verify edit_file"), "block title written");
  });
  await withTempPluginData(()=>withTempWorkspace(async cwd=>{
    const identity={pid:424242,startedAt:123456789,script:path.resolve(cwd,'reckon-companion.mjs'),mode:'task',cli:true};
    const a=registerRunOwner(cwd,'owner-a',{identity});let calls=0;
    const terminate=()=>{calls++;return true;};
    for(const patch of [{token:'wrong'},{workspace:path.dirname(cwd)},{script:identity.script+'-other'},{mode:'review'},{jobId:'other'},{osStartedAt:123456000}])assert.throws(()=>cancelRegisteredRun(cwd,'owner-a',{...a.owner,...patch},{terminate}),/does not match/);
    assert.equal(calls,0);
    const b=registerRunOwner(cwd,'owner-b',{identity});
    assert.throws(()=>cancelRegisteredRun(cwd,'owner-a',a.owner,{terminate}),/shared or embedded/);b.release();
    assert.throws(()=>cancelRegisteredRun(cwd,'owner-a',a.owner,{terminate:()=>false}),/termination not verified/);
    cancelRegisteredRun(cwd,'owner-a',a.owner,{terminate:()=>{
      assert.throws(()=>registerRunOwner(cwd,'successor',{identity}),/job-owner-busy/);return true;
    }});a.release();
    const c=registerRunOwner(cwd,'owner-c',{identity});
    assert.equal(cancelRegisteredRun(cwd,'owner-c',null,{terminate}),true,'missing job field is repaired only from live registry');c.release();
    assert.throws(()=>cancelRegisteredRun(cwd,'legacy-pid-only',null,{terminate}),/legacy run has no unique/);
    assert.equal(calls,1);
  }));
});
