// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeTempDir, setEnv } from "./helpers.mjs";
import { approvalCandidate, claimApprovalAttempt } from "../scripts/lib/command-approval.mjs";
import { classifyTarget } from "../scripts/lib/command-risk.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { appendSteering } from "../scripts/lib/inbox.mjs";
import { refusalOf } from "../scripts/lib/agent-events.mjs";

test("Windows profile roots stay catastrophic; contained project children can be bounded",()=>{
  const options={workspaceRoot:"C:/Users/operator/Projects/demo",home:"C:/Users/operator"};
  for(const p of ["C:/", "C:/Users", "C:/Users/operator", "C:/Windows/System32", "C:/Users/operator/.ssh/key"])assert.equal(classifyTarget(p,options),"catastrophic",p);
  assert.equal(classifyTarget("build",options),"bounded");
  assert.equal(classifyTarget("C:/Users/other/project",options),"outside");
});

test("approval candidate is narrow, contained, protected-subtree aware and continuation-scoped",()=>{
  const root=makeTempDir("reckon-approval-");
  try {
    fs.mkdirSync(path.join(root,"build"));fs.writeFileSync(path.join(root,"build","out.txt"),"owned");
    const ctx={workspaceRoot:root,write:true};
    assert.ok(approvalCandidate("rm -rf build",ctx));
    fs.mkdirSync(path.join(root,"actual"));
    fs.mkdirSync(path.join(root,"actual","subdir"));
    fs.symlinkSync(path.join(root,"actual"),path.join(root,"alias"),process.platform==="win32"?"junction":"dir");
    assert.equal(approvalCandidate("rm -rf alias",ctx),null,"contained links still change approval identity");
    assert.equal(approvalCandidate("rm -rf alias/subdir",ctx),null,"a linked ancestor still changes approval identity");
    fs.symlinkSync(path.join(root,"actual"),path.join(root,"build","linked"),process.platform==="win32"?"junction":"dir");
    assert.equal(approvalCandidate("rm -rf build",ctx),null,"a linked descendant is not an approval candidate");
    fs.unlinkSync(path.join(root,"build","linked"));
    for(const privateName of [".git",".ssh",".aws",".gnupg",".kube",".docker"]){
      fs.mkdirSync(path.join(root,"build",privateName));assert.equal(approvalCandidate("rm -rf build",ctx),null,privateName);fs.rmdirSync(path.join(root,"build",privateName));
    }
    for(const cmd of ["rm -rf .", "rm -rf ../", "rm -rf missing", "rm -rf build*", "rm -rf build && echo yes", "sudo rm -rf build", "rm -rf $DIR", "git reset --hard",'rm -rf "build;echo yes"'])assert.equal(approvalCandidate(cmd,ctx),null,cmd);
    assert.equal(approvalCandidate("rm -rf build",{...ctx,write:false}),null);
    assert.equal(approvalCandidate("rm -rf build",{...ctx,protectedPaths:["build/out.txt"]}),null);
    fs.writeFileSync(path.join(root,"build","test_oracle.py"),"assert True");
    assert.equal(approvalCandidate("rm -rf build",{...ctx,protectTests:true}),null);
    fs.mkdirSync(path.join(root,"build",".reckon"));
    assert.equal(approvalCandidate("rm -rf build",ctx),null);
    const checkpoints={};assert.equal(claimApprovalAttempt({checkpoints},"call"),true);assert.equal(claimApprovalAttempt({checkpoints},"call"),false);
    assert.equal(claimApprovalAttempt({checkpoints},"different"),true);assert.equal(claimApprovalAttempt({checkpoints:{}},"call"),true);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test("real handler allows only explicit operator answer once; deny/timeout/no-provider never dispatch",async()=>{
  for(const answer of ["Allow this call","Deny","yes","stale","timeout","no-provider","disabled"]){
    const root=makeTempDir("reckon-approval-");
    const restore=setEnv("CLAUDE_PLUGIN_DATA",path.join(root,".plugin-data"));
    try {
      fs.mkdirSync(path.join(root,"build"));let starts=0;const events=[];const task={id:"bg-probe",label:"probe"};
      const ctx={workspaceRoot:root,stateRoot:root,write:true,jobId:answer==="no-provider"?null:"task-approval-probe",
        env:{RECKON_ASK_USER:answer==="disabled"?"0":"1",RECKON_ASK_TIMEOUT_MS:"0"},touchedFiles:new Set(),
        backgroundPool:{start:()=>{starts++;return task;},get:()=>task},
        onProgress:e=>{events.push(e);if(e?.event?.type==="question"&&answer!=="timeout")appendSteering(root,ctx.jobId,answer==="Allow this call"?e.event.options[1]:answer==="stale"?"Allow this call q-old-stale":answer);}};
      const result=await _internals.executeRunCommand({command:"rm -rf build",background:true},ctx);
      assert.equal(starts,answer==="Allow this call"?1:0,answer);
      if(answer!=="Allow this call")assert.equal(refusalOf(result),"blocked-command");
      const questions=events.filter(e=>e?.event?.type==="question");
      assert.equal(questions.length,["no-provider","disabled"].includes(answer)?0:1);
      if(questions.length){
        assert.equal(questions[0].event.suggested,"Deny");
        assert.equal(questions[0].event.approval.command,"rm -rf build");
        assert.equal(questions[0].event.approval.workspace,fs.realpathSync(root));
        assert.ok(Number.isFinite(Date.parse(questions[0].event.approval.deadline)));
      }
      const again=await _internals.executeRunCommand({command:"rm -rf build",background:true},ctx);
      assert.equal(refusalOf(again),"blocked-command");assert.equal(events.filter(e=>e?.event?.type==="question").length,questions.length);
    } finally {restore();fs.rmSync(root,{recursive:true,force:true});}
  }
});

test("hard guard and changed-target controls never ask or dispatch",async()=>{
  const root=makeTempDir("reckon-approval-");
  const restore=setEnv("CLAUDE_PLUGIN_DATA",path.join(root,".plugin-data"));
  try {
    fs.mkdirSync(path.join(root,"build"));let asks=0;
    const base={workspaceRoot:root,write:true,jobId:"task-approval-probe",env:{RECKON_ASK_USER:"1"},onProgress:e=>{if(e?.event?.type==="question")asks++;}};
    for(const ctx of [{...base,write:false},{...base,protectedPaths:["build"]},{...base,protectTests:true}]) {
      if(ctx.protectTests)fs.writeFileSync(path.join(root,"build","test_gate.py"),"assert True");
      const result=await _internals.executeRunCommand({command:"rm -rf build",background:true},ctx);assert.ok(result.error);
    }
    assert.equal(asks,0);
    fs.rmSync(path.join(root,"build","test_gate.py"));
    const ctx={...base,onProgress:e=>{if(e?.event?.type==="question"){asks++;fs.mkdirSync(path.join(root,"build",".reckon"));appendSteering(root,base.jobId,e.event.options[1]);}}};
    const result=await _internals.executeRunCommand({command:"rm -rf build",background:true},ctx);
    assert.equal(refusalOf(result),"blocked-command");assert.match(result.error,/changed while awaiting/);
  } finally {restore();fs.rmSync(root,{recursive:true,force:true});}
});
