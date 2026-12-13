// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { reviewAnalysis } from "../scripts/lib/review-analysis.mjs";
import { runFindingDebate } from "../scripts/lib/review-debate.mjs";
import { redactSecrets } from "../scripts/lib/redact.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv, validateAgainstSchema } from "./helpers.mjs";

const event=(seq,type,rest={})=>({v:1,seq,at:"2026-10-23T00:00:00Z",job:"fixture",type,...rest});
const raw={vectors:[{key:"<img src=x onerror=alert(1)>",required:3,accounted:2,findingsOk:1,examinedOk:1,rejected:[{index:1,reason:"no-anchor"}],shortfall:true}],
  debate:{enabled:true,skipped:null,rounds:1,ceiling:3,calls:3,findings:[{index:0,title:"<script>bad()</script>",outcome:"unresolved",ended:"failed",rationale:"No verified evidence",rounds:1,calls:3,unverifiedEvidence:1,
    transcript:[{round:1,points:[{id:"A1",text:"<b>claim</b>"}],reply:{concede:false,items:[{to:"A1",kind:"answer",text:"response",evidenceStatus:"unverified",evidence:{file:"a.js",line_start:1,line_end:1,quote:"<svg>"}}],unanswered:[]}}]}]}};

test("review analysis preserves recorded counts/outcomes, bounds/redacts before clipping, and keeps unknown states",()=>{
  const source=JSON.parse(JSON.stringify(raw)),secret="private-review-token-"+"Ab1".repeat(40);
  source.vectors[0].key=secret+"x".repeat(300);
  source.vectors[0].rejected=Array.from({length:20},(_,index)=>({index,reason:"no-anchor"}));
  source.vectors.push({key:"unknown"});
  for(let i=0;i<30;i++)source.vectors.push({...source.vectors[0]});
  source.debate.findings[0].transcript=Array(10).fill(source.debate.findings[0].transcript[0]);
  const analysis=reviewAnalysis(source,text=>redactSecrets(text,{TEST_SECRET:secret}));
  assert.equal(analysis.truncated,true);assert.equal(analysis.vectors[0].key.length,80);
  assert.equal(analysis.vectors.length,20);
  assert.ok(analysis.vectors[0].key.startsWith("***REDACTED***"),"redact before clipping an opaque long secret");
  assert.equal(analysis.vectors[0].rejectedCount,20);assert.equal(analysis.vectors[0].rejected.length,5);
  assert.doesNotMatch(JSON.stringify(analysis),new RegExp(secret));
  assert.equal(analysis.vectors[1].accounted,null);assert.equal(analysis.vectors[1].shortfall,null);
  assert.equal(analysis.debate.findings[0].transcript.length,3);
  assert.deepEqual(reviewAnalysis(analysis),analysis,"normalization/replay retains actual rejected counts and truncation");
  assert.equal(source.debate.findings[0].transcript.length,10,"source is unchanged");
});

test("actual debate retains the round transcript including evidence verification, not an inferred report timeline",async()=>{
  const record=await runFindingDebate({target:{index:0,finding:{title:"claim",severity:"high"}},rounds:1,
    ask:{critic:async()=>JSON.stringify({points:["quoted claim"]}),defender:async()=>JSON.stringify({replies:[{to:"A1",text:"reply",evidence:{file:"a.js",quote:"source",line_start:1,line_end:1}}]}),
      judge:async()=>JSON.stringify({outcome:"unresolved",critic_quality:2,defender_quality:2,rationale:"not established"})},verify:()=>false});
  assert.equal(record.transcript?.length,1);assert.equal(record.transcript[0].points[0].text,"quoted claim");
  assert.equal(record.transcript[0].reply.items[0].evidenceStatus,"unverified");assert.equal(record.outcome,"unresolved");
});


test("actual CLI review emits valid recorded analysis before completion and engine-to-page replay retains it",()=>withTempWorkspace(async cwd=>{
  const secret="analysis-private-secret-A1b2C3d4E5f6";
  const git=(...args)=>{const r=spawnSync("git",args,{cwd,encoding:"utf8"});assert.equal(r.status,0,r.stderr);};
  fs.writeFileSync(path.join(cwd,"a.js"),"export function add(a,b) {\n return a+b;\n}\n");
  git("init","-q");git("-c","user.name=Fixture","-c","user.email=fixture@local","add","-A");
  git("-c","user.name=Fixture","-c","user.email=fixture@local","commit","-qm","fixture");
  fs.writeFileSync(path.join(cwd,"a.js"),"export function add(a,b) {\n return a-b;\n}\n");
  const goal="Проверь вычисления без изменений файлов";let observedGoal=false;
  const reply=body=>{
    const text=JSON.stringify(JSON.parse(body).messages);let content;
    if(text.includes(goal))observedGoal=true;
    if(text.includes("JUDGE of a structured debate"))content={outcome:"unresolved",critic_quality:2,defender_quality:2,rationale:"Insufficient evidence"};
    else if(text.includes("DEFENDER in a structured debate"))content={replies:[{to:"A1",text:"Unverified explanation"}]};
    else if(text.includes("CRITIC in a structured debate"))content={points:["Line 2 subtracts "+secret]};
    else content={verdict:"needs-attention",summary:"Recorded review",findings:[{severity:"high",title:"Subtracts",body:"Line 2 returns `a-b`.",file:"a.js",line_start:2,line_end:2,confidence:0.9,recommendation:"Review intent"}],next_steps:["Inspect intent"]};
    return [{choices:[{delta:{content:JSON.stringify(content)},finish_reason:"stop"}]}];
  };
  await withModelServer(reply,async base=>{
    const result=await runCompanion(["adversarial-review","--events","--debate","--cwd",cwd],{cwd,env:childEnv(cwd,base,{
      RECKON_LANGUAGE:"ru",RECKON_REVIEW_PANEL:"0",RECKON_CROSS_EXAM:"0",RECKON_ADVERSARIAL_VECTORS:"1",RECKON_DEBATE_ROUNDS:"1",
      RECKON_DEBATE_JUDGE_MODEL:"judge-fixture",RECKON_DEBATE_JUDGE_BASE_URL:base,RECKON_DEBATE_JUDGE_API_KEY:secret})});
    assert.equal(result.status,0,result.stderr);
    const events=result.stdout.trim().split("\n").map(JSON.parse),at=events.findIndex(e=>e.type==="review.analysis");
    assert.ok(at>=0,"actual engine analysis event");assert.ok(at<events.findIndex(e=>e.type==="run.finished"));
    const schema=JSON.parse(fs.readFileSync(new URL("../schemas/agent-event.schema.json",import.meta.url),"utf8"));
    for(const e of events)assert.deepEqual(validateAgainstSchema(schema,e),[],JSON.stringify(e));
    const analysis=events[at].analysis;assert.equal(analysis.vectors[0].accounted,1);
    assert.equal(analysis.debate.findings[0].outcome,"unresolved");assert.equal(analysis.debate.findings[0].transcript[0].points[0].id,"A1");
    assert.ok(analysis.debate.findings[0].transcript[0].points[0].text.includes("***REDACTED***"));
    assert.ok(!JSON.stringify(analysis).includes(secret));
    assert.equal(fs.readFileSync(path.join(cwd,"a.js"),"utf8"),"export function add(a,b) {\n return a-b;\n}\n");
    const focused=await runCompanion(["review","--events","--cwd",cwd,"--",goal],{cwd,env:childEnv(cwd,base,{RECKON_LANGUAGE:"ru"})});
    assert.equal(focused.status,0,focused.stderr);assert.equal(observedGoal,true,"confirmed plain-review goal reaches the actual provider request");
    const plainEvents=focused.stdout.trim().split("\n").map(JSON.parse);
    assert.ok(plainEvents.some(e=>e.type==="run.started"&&e.write===false));assert.ok(plainEvents.some(e=>e.type==="run.finished"));
    assert.equal(fs.readFileSync(path.join(cwd,"a.js"),"utf8"),"export function add(a,b) {\n return a-b;\n}\n");
  });
}));