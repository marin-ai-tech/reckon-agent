// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { typedProgressProbe, probeEnv, toolEvents, textEvents } from "./fixtures/typed-progress-probe.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv, validateAgainstSchema, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { engineProgress, engineNotice, ENGINE_NOTICE_CODES } from "../scripts/lib/engine-progress.mjs";
import { classifyProgress } from "../scripts/lib/agent-events.mjs";
import { buildTaskFooter, renderStoredJobResult } from "../scripts/lib/render.mjs";
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { parseClassification } from "../scripts/lib/semantic-classify.mjs";

test("source-typed progress preserves explicit events, counters, phases and unknown external fallback",()=>{
  const out=[];engineNotice(e=>out.push(e),"provider-request","Readable provider line","thinking");
  assert.ok(out[0].event,"the producer must attach a typed event");
  assert.equal(out[0].message,"Readable provider line");assert.equal(out[0].phase,"thinking");assert.equal(out[0].event.code,"provider-request");
  engineProgress(e=>out.push(e),"task-progress",{message:"counter",counters:{iterations:1}});assert.equal(out[1].event.type,"counters");
  const event={type:"plan.updated",steps:[{text:"human plan",status:"pending"}]};engineProgress(e=>out.push(e),"task-progress",{message:"plan",event});assert.deepEqual(out[2].event,event);
  const legacy={type:"notice",code:"worktree",level:"info",text:"existing typed producer"};engineProgress(e=>out.push(e),"task-progress",{message:"tree",event:legacy});assert.deepEqual(out[3].event,legacy);
  const ctx={};assert.deepEqual(classifyProgress({message:"foreign untyped text"},ctx),[{type:"log",message:"foreign untyped text",phase:null}]);
  assert.equal(classifyProgress(out[0],ctx).some(e=>e.type==="log"),false);
  const schema=JSON.parse(fs.readFileSync(path.join(RECKON_PLUGIN_ROOT,"schemas","agent-event.schema.json"),"utf8"));
  for(const code of ENGINE_NOTICE_CODES){let record;engineNotice(e=>record=e.event,code,"fixture");assert.deepEqual(validateAgainstSchema(schema,{v:1,seq:1,at:"now",job:"fixture",...record}),[],code);}
  assert.throws(()=>engineNotice(()=>{},"unknown-code","fixture"),/Unknown source notice code/);
});

test("actual tracked CLI has source-selected event codes and truthful coverage, never unrelated tests",async()=>{
  const result=await typedProgressProbe();assert.equal(result.status,0,result.stderr);
  assert.equal(result.events[0].type,"run.started");assert.equal(result.events.at(-1).type,"run.finished");
  const schema=JSON.parse(fs.readFileSync(path.join(RECKON_PLUGIN_ROOT,"schemas","agent-event.schema.json"),"utf8"));
  result.events.forEach((e,i)=>{assert.equal(e.seq,i+1);assert.deepEqual(validateAgainstSchema(schema,e),[],JSON.stringify(e));});
  assert.ok(result.events.some(e=>e.type==="notice"&&e.code==="provider-request"));
  assert.ok(result.events.some(e=>e.type==="notice"&&e.code==="plan-milestone"));
  assert.ok(result.events.some(e=>e.type==="notice"&&e.code==="task-preparation"));
  assert.ok(result.events.some(e=>e.type==="notice"&&e.code==="run-continuity"));
  assert.equal(result.events.some(e=>e.type==="tool.call"&&e.name==="run_command"),false);
  const beforeFinish=result.events.slice(0,-1);
  assert.equal(result.coverage.events,result.events.length);
  assert.equal(result.coverage.log_events,beforeFinish.filter(e=>e.type==="log").length);
  assert.ok(result.coverage.log_events<result.coverage.events/4,JSON.stringify(result.coverage));
});

test("Qt guidance reaches the model only after a successful relevant edit",()=>withTempWorkspace(async root=>{
  const ctx={workspaceRoot:root,write:true,touchedFiles:new Set(),createdFiles:new Set()};
  const ordinary=await _internals.dispatchTool("write_file",JSON.stringify({path:"ordinary.py",content:"import os\n"}),ctx);assert.ok(!ordinary.note?.includes("Desktop checklist"));
  const qt=await _internals.dispatchTool("write_file",JSON.stringify({path:"gui.py",content:"from PySide6.QtCore import QThread\n"}),ctx);assert.match(qt.note,/Desktop checklist/);
  const again=await _internals.dispatchTool("write_file",JSON.stringify({path:"next.py",content:"import os\n"}),ctx);assert.ok(!again.note?.includes("Desktop checklist"));
  const denied=await _internals.dispatchTool("write_file",JSON.stringify({path:"blocked.py",content:"import pystray\n"}),{...ctx,write:false});assert.ok(denied.error);assert.ok(!denied.note?.includes("Desktop checklist"));
}));

test("all new advice survives live and stored footer without becoming a verdict signal",()=>{
  const engineAdvice=["global test stub","serializer key without test","unwired export"].map((s,i)=>({code:`probe-${i}`,text:`WARN ${s}: file.py`}));
  const removalConflicts=[{text:"Removal/oracle conflict: old in test_old.py"}];
  const before=buildRunVerdict({});const after=buildRunVerdict({engineAdvice,removalConflicts});assert.deepEqual(after,before);
  const meta={engineAdvice,removalConflicts,iterations:1,stopReason:"finished",verdict:before};
  const footer=buildTaskFooter(meta).join("\n");const stored=renderStoredJobResult({write:true},{result:{...meta,rawOutput:"Actual answer"}});
  for(const row of [...engineAdvice,...removalConflicts]){assert.ok(footer.includes(row.text));assert.ok(stored.includes(row.text));}
});

test("semantic removal targets are strict, bounded and advisory",()=>{
  assert.deepEqual(parseClassification('{"removalTargets":["old","old","bad.*",12]}').removalTargets,["old"]);
  assert.deepEqual(parseClassification('{"removalTargets":"old"}').removalTargets,[]);
  assert.equal(parseClassification(JSON.stringify({removalTargets:Array.from({length:20},(_,i)=>"old"+i)})).removalTargets.length,12);
});

test("actual companion scans changed code, publishes advice, and result replay retains it",()=>withTempWorkspace(async cwd=>{
  const before="export function serializeState(x) { return { old: x.old }; }\n";
  fs.writeFileSync(path.join(cwd,"state.mjs"),before);fs.writeFileSync(path.join(cwd,"README.md"),"fixture\n");
  for(const args of [["init","--initial-branch=main"],["config","user.email","t@local"],["config","user.name","Test"],["add","-A"],["commit","-m","fixture"]])assert.equal(spawnSync("git",args,{cwd,windowsHide:true}).status,0);
  let turn=0;
  await withModelServer(body=>{
    const request=JSON.parse(body);if(!request.tools?.some(t=>t.function.name==="finish"))return textEvents("ok");
    switch(turn++){
      case 0:return toolEvents([{name:"read_file",args:{path:"state.mjs"}}]);
      case 1:return toolEvents([{name:"edit_file",args:{path:"state.mjs",old_string:before,new_string:before.replace("old: x.old","old: x.old, added: 1")+"export function lonelyNew() { return 1; }\nexport function $dynamic() { return 2; }\n"}},
        {name:"write_file",args:{path:"gui.py",content:"import pystray\n"}},
        {name:"write_file",args:{path:"tests/test_gui.py",content:"import sys\nsys.modules['optional_gui'] = object()\n"}}]);
      default:return toolEvents([{name:"finish",args:{summary:"Updated state.mjs, gui.py and tests/test_gui.py. The changed serializer contains added; lonelyNew is an exported helper."}}]);
    }
  },async base=>{
    const env=childEnv(cwd,base,probeEnv);const result=await runCompanion(["task","--json","--write","--cwd",cwd,"--max-iterations","7","--","Update state.mjs serializer and create gui.py and tests/test_gui.py. Preserve other files."],{cwd,env});
    assert.equal(result.timedOut,false);const data=JSON.parse(result.stdout);
    for(const code of ["desktop-checklist","global-test-stub","serializer-key-without-test","unwired-export"])assert.ok(data.engineAdvice.some(r=>r.code===code),`${code}: ${JSON.stringify(data.engineAdvice)}`);
    assert.equal(data.engineAdvice.some(r=>r.code==="unwired-export"&&r.name==="$dynamic"),false,"unsupported reference lookup remains unknown");
    const replay=await runCompanion(["result","--cwd",cwd],{cwd,env});assert.equal(replay.status,0,replay.stderr);
    for(const row of data.engineAdvice)assert.ok(replay.stdout.includes(row.text),row.text);
  });
}));

for(const waived of [false,true])test(`actual startup names protected oracle before first agent turn without changing it (${waived?"operator waiver":"protected"})`,()=>withTempWorkspace(async cwd=>{
  fs.mkdirSync(path.join(cwd,"tests"));const oracle="export const verify = oldFeature();\n";
  fs.writeFileSync(path.join(cwd,"tests","old.test.mjs"),oracle);fs.writeFileSync(path.join(cwd,"README.md"),"fixture\n");
  for(const args of [["init","--initial-branch=main"],["config","user.email","t@local"],["config","user.name","Test"],["add","-A"],["commit","-m","fixture"]])assert.equal(spawnSync("git",args,{cwd,windowsHide:true}).status,0);
  fs.writeFileSync(path.join(cwd,"tests","preexisting.test.mjs"),oracle);
  await withModelServer(body=>{
    const request=JSON.parse(body);
    if(request.messages.some(m=>m.content?.includes("Classify this coding-task brief")))return textEvents('{"removalTargets":["oldFeature"]}');
    return toolEvents([{name:"finish",args:{summary:"CONTRADICTS: tests/old.test.mjs — this protected oracle still calls the feature requested for removal."}}]);
  },async base=>{
    const result=await runCompanion(["task","--events","--cwd",cwd,"--max-iterations","2","--","Remove oldFeature; do not rewrite protected tests."],{cwd,env:childEnv(cwd,base,{...probeEnv,RECKON_SEMANTIC_CLASSIFY:"1",RECKON_PROTECT_TESTS:"1",...(waived?{RECKON_ALLOW_ORACLE_UPDATE:"1"}:{})})});
    assert.equal(result.timedOut,false);const events=result.stdout.trim().split("\n").map(JSON.parse);
    const warning=events.findIndex(e=>e.type==="notice"&&e.code==="removal-oracle-conflict");
    if(waived)assert.equal(warning,-1);
    else {assert.ok(warning>0);assert.ok(warning<events.findIndex(e=>e.type==="notice"&&e.code==="provider-request"));
      assert.match(events[warning].text,/RECKON_ALLOW_ORACLE_UPDATE=1/);assert.match(events[warning].text,/CONTRADICTS:/);
      assert.ok(events.some(e=>e.code==="removal-oracle-conflict"&&e.text.includes("tests/preexisting.test.mjs")),"untracked pre-existing oracle is protected too");}
    assert.equal(fs.readFileSync(path.join(cwd,"tests","old.test.mjs"),"utf8"),oracle);
  });
}));
