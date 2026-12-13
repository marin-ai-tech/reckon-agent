// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {runAgent} from "../scripts/lib/agent.mjs";
import {installFetchMock,buildSseResponse,withTempWorkspace,validateAgainstSchema} from "./helpers.mjs";
import {createRunBudget,runWithBudget} from "../scripts/lib/run-cost-budget.mjs";

const schema=JSON.parse(fs.readFileSync(new URL("../schemas/agent-event.schema.json",import.meta.url),"utf8"));
const call=(id,tool,args)=>({id,tool,args});
async function drive(cwd,steps,{enabled=true,write=true,env={},signal,onEvent=()=>{},maxIterations=4,verificationSteps=null}={}) {
  const bodies=[],events=[],readDeliveries=[];
  const mock=installFetchMock((_url,init,index)=>{
    bodies.push(JSON.parse(init.body));
    const fn=index===0||index===1&&verificationSteps?{name:"run_program",arguments:JSON.stringify({steps:index===0?steps:verificationSteps})}:{name:"finish",arguments:JSON.stringify({summary:"Согласованная работа завершена по фактическим результатам."})};
    return buildSseResponse([{choices:[{delta:{tool_calls:[{index:0,id:index===0?"parent":"done-"+index,type:"function",function:fn}]},finish_reason:"tool_calls"}],usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20,prompt_cache_miss_tokens:10}}]);
  });
  try {
    const result=await runAgent({workspaceRoot:cwd,write,readDeliveries,model:"deepseek-v4-pro",maxIterations,signal,
      initialMessages:[{role:"system",content:"Follow the human requirements."},{role:"user",content:write?"Создай allowed.txt и скопируй исходные данные из source.txt в copied.txt. Не меняй oracle.txt; тесты не нужны.":"Опиши source.txt на русском, без изменений и тестов."}],
      protectedPaths:["oracle.txt"],env:{...process.env,RECKON_CODE_MODE:enabled?"1":"0",RECKON_MEMORY:"0",RECKON_FORMAT:"0",RECKON_PROVENANCE:"0",RECKON_LIVE_DIAGNOSTICS:"0",...env},
      onProgress:value=>{if(value?.event){events.push(value.event);onEvent(value.event);}}});
    return {result,bodies,events,readDeliveries};
  } finally {mock.restore();}
}
test("actual agent program mounts only when enabled and disabled calls cannot create files",()=>withTempWorkspace(async cwd=>{
  const {bodies,events}=await drive(cwd,[call("write","write_file",{path:"allowed.txt",content:"no"})],{enabled:false});
  assert.equal(bodies[0].tools.some(tool=>tool.function.name==="run_program"),false);
  assert.ok(!bodies[0].messages.some(message=>message.role==="system"&&message.content.includes("Optional run_program")));
  assert.equal(fs.existsSync(path.join(cwd,"allowed.txt")),false);assert.equal(events.filter(event=>event.type==="file.edit").length,0);
}));
test("actual agent program uses guarded child calls, stable IDs, references, edit attribution and real command evidence",()=>withTempWorkspace(async cwd=>{
  fs.writeFileSync(path.join(cwd,"source.txt"),"Alpha\n");
  const steps=[call("first","write_file",{path:"allowed.txt",content:"first\n"}),call("read","read_file",{path:"source.txt"}),call("copy","write_file",{path:"copied.txt",content:{$ref:["read","result","content"]}}),call("check","run_command",{command:'"'+process.execPath+'" --version'})];
  const {result,bodies,events,readDeliveries}=await drive(cwd,steps);
  assert.equal(readDeliveries.length,1,"program JSON retains actual child read evidence without leaking capabilities");
  assert.equal(readDeliveries[0].path,"source.txt");
  assert.ok(bodies[0].tools.some(tool=>tool.function.name==="run_program"));assert.ok(bodies[0].messages.some(message=>message.role==="system"&&message.content.includes("Optional run_program")));
  assert.ok(fs.existsSync(path.join(cwd,"allowed.txt")),"the real child write must create the requested file");
  assert.equal(fs.readFileSync(path.join(cwd,"allowed.txt"),"utf8"),"first\n");assert.equal(fs.readFileSync(path.join(cwd,"copied.txt"),"utf8"),"Alpha\n");
  const edits=events.filter(event=>event.type==="file.edit");assert.deepEqual(edits.map(event=>event.call_id),["parent:1","parent:3"]);
  assert.equal(edits[0].old_text,null);assert.equal(edits[0].new_text,"first\n");
  const calls=events.filter(event=>event.type==="tool.call"&&event.call_id.startsWith("parent:"));assert.deepEqual(calls.map(event=>event.call_id),["parent:1","parent:2","parent:3","parent:4"]);
  assert.ok(result.commandEvidence.some(item=>item.command.includes("--version")&&item.ok===true),"actual child dispatch records evidence, not parent JSON");
  for(const [index,event]of events.entries())assert.deepEqual(validateAgainstSchema(schema,{v:1,seq:index+1,at:"2026-10-24T00:00:00Z",job:"program-control",...event}),[],event.type);
}));
test("actual agent partial program preserves first edit, refuses protected oracle and dispatches no later child",()=>withTempWorkspace(async cwd=>{
  fs.writeFileSync(path.join(cwd,"oracle.txt"),"original oracle");
  const {events,result}=await drive(cwd,[call("first","write_file",{path:"allowed.txt",content:"kept"}),call("oracle","write_file",{path:"oracle.txt",content:"weakened"}),call("later","write_file",{path:"later.txt",content:"no"})]);
  assert.equal(fs.readFileSync(path.join(cwd,"allowed.txt"),"utf8"),"kept");assert.equal(fs.readFileSync(path.join(cwd,"oracle.txt"),"utf8"),"original oracle");assert.equal(fs.existsSync(path.join(cwd,"later.txt")),false);
  const rejected=events.find(event=>event.type==="tool.result"&&event.call_id==="parent:2");assert.equal(rejected.status,"rejected");assert.match(rejected.rejected_reason,/protected/);
  assert.equal(events.some(event=>event.call_id==="parent:3"),false);assert.equal(events.filter(event=>event.type==="file.edit").length,1);
  const reply=result.messages.find(message=>message.role==="tool"&&message.tool_call_id==="parent");assert.equal(JSON.parse(reply.content).status,"partial");
}));
test("actual verification pass programs retain namespaced child identity and actual final edit evidence",()=>withTempWorkspace(async cwd=>{
  const {events,result}=await drive(cwd,[call("first","write_file",{path:"allowed.txt",content:"first"})],{maxIterations:1,verificationSteps:[call("second","write_file",{path:"allowed.txt",content:"verified"}),call("check","run_command",{command:'"'+process.execPath+'" --version'})]});
  assert.equal(fs.readFileSync(path.join(cwd,"allowed.txt"),"utf8"),"verified");
  const edit=events.find(event=>event.type==="file.edit"&&event.call_id==="verify:done-1:1");assert.ok(edit,JSON.stringify(events));assert.equal(edit.old_text,"first");assert.equal(edit.new_text,"verified");
  assert.ok(result.commandEvidence.some(item=>item.command.includes("--version")&&item.ok));
}));
test("actual agent programs cannot broaden read-only permission or bypass an operator child hook",()=>withTempWorkspace(async cwd=>{
  await drive(cwd,[call("write","write_file",{path:"allowed.txt",content:"no"})],{write:false});assert.equal(fs.existsSync(path.join(cwd,"allowed.txt")),false);
  const hooks=path.join(cwd,".reckon","hooks");fs.mkdirSync(hooks,{recursive:true});
  fs.writeFileSync(path.join(hooks,"block.mjs"),"export function toolExecuteBefore({name}){if(name==='write_file')return {block:'child refused by operator'};}");
  const {events}=await drive(cwd,[call("write","write_file",{path:"allowed.txt",content:"no"})],{env:{RECKON_HOOKS:"1",RECKON_PROJECT_TRUST:"allow"}});
  assert.equal(fs.existsSync(path.join(cwd,"allowed.txt")),false);assert.equal(events.find(event=>event.type==="tool.result"&&event.call_id==="parent:1").status,"failed");
}));
test("actual agent program propagates original cancellation and budget stops after retaining earlier effects",()=>withTempWorkspace(async cwd=>{
  const controller=new AbortController(),sentinel=new Error("original cancellation");
  const steps=[call("first","write_file",{path:"allowed.txt",content:"kept"}),call("later","write_file",{path:"later.txt",content:"no"})];
  await assert.rejects(drive(cwd,steps,{signal:controller.signal,onEvent:event=>{if(event.type==="file.edit")controller.abort(sentinel);}}),error=>error===sentinel);
  assert.equal(fs.readFileSync(path.join(cwd,"allowed.txt"),"utf8"),"kept");assert.equal(fs.existsSync(path.join(cwd,"later.txt")),false);
  const budget=createRunBudget({capUsd:1});
  await assert.rejects(runWithBudget(budget,()=>drive(cwd,[call("first","write_file",{path:"budget-first.txt",content:"kept"}),call("later","write_file",{path:"budget-later.txt",content:"no"})],{onEvent:event=>{if(event.type==="file.edit")budget.stop("cost-limit","original shared cap");}})),error=>error.name==="BudgetStopError"&&error.stop===budget.stopped);
  assert.equal(fs.readFileSync(path.join(cwd,"budget-first.txt"),"utf8"),"kept");assert.equal(fs.existsSync(path.join(cwd,"budget-later.txt")),false);
}));
