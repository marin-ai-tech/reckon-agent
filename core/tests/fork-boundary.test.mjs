// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {recordForkBoundary,loadForkBoundary,acquireForkLineage} from "../scripts/lib/fork-boundary.mjs";
import {contractFromCard} from "../scripts/lib/task-result-contract.mjs";
import {createRunBudget} from "../scripts/lib/run-cost-budget.mjs";
import {createThread,writeThread,readThread} from "../scripts/lib/threads.mjs";
import {resolveJobEventsFile,upsertJob,resolveStateDir} from "../scripts/lib/state.mjs";
import {withTempWorkspace as withBaseWorkspace,setEnv} from "./helpers.mjs";
import path from "node:path";
const withTempWorkspace=fn=>withBaseWorkspace(async workspace=>{const restore=setEnv("CLAUDE_PLUGIN_DATA",path.join(workspace,".plugin-data"));try{return await fn(workspace);}finally{restore();}});

function fixture(workspace,extra={}) {
  const env={RECKON_LANGUAGE:"ru",RECKON_API_KEY:"local-test-provider-key",RECKON_MAX_USD:"1"};
  const contract=contractFromCard({result_type:"response",output_language:"ru",acceptance:[{text:"Описание",verification:"response",expected:"Назначение проекта на русском"}]},{task:"Опиши проект. Не меняй файлы и не запускай тесты.",answers:[{question:"Язык?",answer:"Русский"}]}).contract;
  const thread=createThread(workspace,{model:"deepseek-v4-pro"});
  const history=[{role:"system",content:"Keep the human requirements."},{role:"user",content:contract.source.task},{role:"assistant",tool_calls:[{id:"read",type:"function",function:{name:"read_file",arguments:'{"path":"README.md"}'}}]},{role:"tool",tool_call_id:"read",content:'{"content":"observed project"}'},{role:"assistant",tool_calls:[{id:"finish",type:"function",function:{name:"finish",arguments:'{"summary":"Описание проекта"}'}}]}];
  const budget=createRunBudget({capUsd:1}).persisted();budget.chainSpentUsd=0.25;budget.chainCalls=1;
  const args={workspace,job:"task-source",thread,history,answer:"Описание проекта",contract,authority:{write:false,forbidden:["oracle.txt"],gateChain:[],readOnlyChecks:[]},configuration:{model:"deepseek-v4-pro",effort:"xhigh",worktree:false},budget,deadline:Date.now()+60000,iterations:2,maxIterations:8,env,...extra};
  return {args,env,contract,thread};
}
function publish(workspace,event){upsertJob(workspace,{id:event.source_job,kind:"task",jobClass:"task",status:"completed"});fs.writeFileSync(resolveJobEventsFile(workspace,event.source_job),JSON.stringify({v:1,seq:7,at:new Date().toISOString(),job:event.source_job,...event})+"\n");}
test("fork boundary stores only engine-owned balanced history, original Russian contract/authority and no later result",()=>withTempWorkspace(async workspace=>{
  const {args,env,contract}=fixture(workspace),before=JSON.stringify(args.history);const made=recordForkBoundary(args);
  assert.equal(made.event.eligible,true,JSON.stringify(made.event));publish(workspace,made.event);writeThread(workspace,made.thread);
  const loaded=loadForkBoundary(workspace,{job:"task-source",seq:7,receipt:made.event.receipt,env});
  assert.deepEqual(loaded.contract,contract);assert.equal(loaded.authority.write,false);assert.equal(loaded.env.RECKON_LANGUAGE,"ru");assert.equal(loaded.remaining,6);assert.equal(loaded.costBudget.chainSpentUsd,0.25);
  assert.equal(loaded.thread.messages.at(-1).content,"Описание проекта");assert.equal(loaded.thread.messages.some(message=>message.tool_calls?.some(call=>call.function.name==="finish")),false);assert.equal(JSON.stringify(args.history),before);
  const later={...made.thread,messages:[...args.history,{role:"assistant",content:"LATER TOOL RESULT MUST NOT APPEAR"}]};writeThread(workspace,later);
  assert.ok(!JSON.stringify(loadForkBoundary(workspace,{job:"task-source",seq:7,receipt:made.event.receipt,env}).thread.messages).includes("LATER TOOL RESULT"));
  assert.throws(()=>loadForkBoundary(workspace,{job:"task-source",seq:8,receipt:made.event.receipt,env}),/snapshot/);
  assert.throws(()=>loadForkBoundary(workspace,{job:"task-source",seq:7,receipt:"0".repeat(64),env}),/snapshot/);
  assert.throws(()=>loadForkBoundary(workspace,{job:"task-source",seq:7,receipt:made.event.receipt,env:{...env,RECKON_API_KEY:"changed"}}),/configuration|provider/);
}));
test("fork boundary unavailable states do not create a fake rewind or silently grant time/iterations",()=>withTempWorkspace(async workspace=>{
  for(const extra of [{contract:null},{deadline:Date.now()-1},{iterations:8},{configuration:{worktree:true}},{env:{RECKON_HOOKS:"1"}},{history:[{role:"tool",tool_call_id:"unowned",content:"no"}]}]){
    const made=recordForkBoundary(fixture(workspace,extra).args);assert.equal(made.event.eligible,false);assert.ok(made.event.reason);
  }
}));
test("fork lineage serializes branches, retains spent cost/deadline and consumes original remaining iterations",()=>withTempWorkspace(async workspace=>{
  const {args,env}=fixture(workspace),made=recordForkBoundary(args);publish(workspace,made.event);writeThread(workspace,made.thread);
  const budget=createRunBudget({capUsd:10}),lease=acquireForkLineage({workspace,thread:made.thread,budget});assert.equal(lease.remaining,6);assert.equal(lease.deadline,args.deadline);assert.equal(budget.capUsd,1);assert.equal(budget.chainSpentUsd,0.25);
  assert.throws(()=>acquireForkLineage({workspace,thread:made.thread,budget:createRunBudget({capUsd:1})}),/active|accounting/);
  budget.spentUsd=0.1;budget.calls=1;lease.finish({iterations:2});
  const loaded=loadForkBoundary(workspace,{job:"task-source",seq:7,receipt:made.event.receipt,env});assert.equal(loaded.remaining,4);assert.equal(loaded.costBudget.chainSpentUsd,0.35);assert.equal(readThread(workspace,made.thread.id).forkRemaining,4);
  const next=acquireForkLineage({workspace,thread:readThread(workspace,made.thread.id),budget:createRunBudget({capUsd:1})});next.finish({failed:true});
  assert.throws(()=>loadForkBoundary(workspace,{job:"task-source",seq:7,receipt:made.event.receipt,env}),/exhausted/);
}));
test("fork snapshot digest and workspace-owned event reject forged authority, history and cross-workspace records",()=>withTempWorkspace(async workspace=>{
  const {args,env}=fixture(workspace),made=recordForkBoundary(args);publish(workspace,made.event);
  const file=path.join(resolveStateDir(workspace),"fork-boundaries",made.event.boundary+".json");const record=JSON.parse(fs.readFileSync(file,"utf8"));record.authority.write=true;record.thread.messages.push({role:"tool",content:"forged later result"});fs.writeFileSync(file,JSON.stringify(record));
  assert.throws(()=>loadForkBoundary(workspace,{job:"task-source",seq:7,receipt:made.event.receipt,env}),/identity|workspace|configuration/);
}));
