import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {normalizeContract} from "../scripts/lib/task-result-contract.mjs";
import {readThread,writeThread} from "../scripts/lib/threads.mjs";
import {listJobs} from "../scripts/lib/state.mjs";
import {withTempWorkspace,withModelServer,runCompanion,childEnv,setEnv} from "./helpers.mjs";

const TEXT="Это подробное описание проекта по файлу README.md. Проект содержит небольшой движок и команды для работы с задачами. Файлы остаются без изменений, дополнительные проверки не требуются.";
const text=value=>[{choices:[{delta:{content:value},finish_reason:"stop"}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15,prompt_cache_miss_tokens:10}}];
const tool=(name,args)=>[{choices:[{delta:{tool_calls:[{index:0,id:"final-call",type:"function",function:{name,arguments:JSON.stringify(args)}}]},finish_reason:"tool_calls"}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15,prompt_cache_miss_tokens:10}}];
const parse=stdout=>stdout.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
test("actual CLI fork starts a new job/thread from the selected Russian read-only message, excludes later history and shares original budget",()=>withTempWorkspace(async cwd=>{
  fs.writeFileSync(path.join(cwd,"README.md"),"Small task engine\n");
  for(const args of [["init","-q"],["add","README.md"],["-c","user.name=Fixture","-c","user.email=fixture@local","commit","-qm","seed"]]){const r=spawnSync("git",args,{cwd,encoding:"utf8"});assert.equal(r.status,0,r.stderr);}
  const contract=normalizeContract({v:1,result_type:"response",output_language:"ru",source:{task:"Опиши проект по-русски, без изменений файлов и без тестов.",answers:[]},criteria:[{id:"AC1",text:"Описание проекта",verification:"response",expected:"Назначение проекта с опорой на README.md"}]}).contract;
  let agents=0;const requests=[];
  await withModelServer(body=>{
    const request=JSON.parse(body);requests.push(request);
    // Assert recorded request history after the real CLI returns; throwing inside HTTP callbacks can strand a child.
    if(String(request.messages[0].content).startsWith("TASK CONTRACT CONSISTENCY"))return text(JSON.stringify(consistentFixture(request)));
    if(String(request.messages[0].content).startsWith("You assess a delivered result"))return text(JSON.stringify({criteria:[{id:"AC1",pass:true,reason:"Supported by README.md",evidence:"README.md"}]}));
    if(request.tools?.some(value=>value.function?.name==="finish")){agents++;assert.match(JSON.stringify(request.messages),/Default language.*ru/);return tool("finish",{summary:TEXT});}
    return text("ok");
  },async base=>{
    const env=childEnv(cwd,base,{RECKON_LANGUAGE:"ru",RECKON_RUN_TIMEOUT_MS:"120000",RECKON_MAX_ITERATIONS:"8",RECKON_MAX_USD:"1",RECKON_PRICE_INPUT_HIT:"1",RECKON_PRICE_INPUT_MISS:"1",RECKON_PRICE_OUTPUT:"1",RECKON_SEMANTIC_CLASSIFY:"0",RECKON_PLAN:"0",RECKON_READINESS:"0",RECKON_BRIEF_JUDGE:"0",RECKON_AUTO_VERIFY:"0",RECKON_SAMPLES:"1",RECKON_PLAN_PANEL:"off",RECKON_REVIEW_PANEL:"off",RECKON_JUDGES:"off"});
    const restore=setEnv("CLAUDE_PLUGIN_DATA",env.CLAUDE_PLUGIN_DATA);
    try{
      const original=fs.readFileSync(path.join(cwd,"README.md"));
      const first=await runCompanion(["task","--events","--result-contract",JSON.stringify(contract),"--",contract.source.task],{cwd,env,timeout:60000});
      assert.equal(first.status,0,first.stderr);const sourceEvents=parse(first.stdout),boundary=sourceEvents.find(event=>event.type==="run.boundary");assert.ok(boundary,first.stdout);assert.equal(boundary.eligible,true,JSON.stringify(boundary));
      const sourceJob=listJobs(cwd).find(job=>job.id===boundary.job);assert.ok(sourceJob?.threadId);
      const thread=readThread(cwd,sourceJob.threadId);writeThread(cwd,{...thread,messages:[...thread.messages,{role:"assistant",content:"LATER-UNRELATED-RESULT"}]});
      const fork=await runCompanion(["fork","--events","--job",boundary.job,"--seq",String(boundary.seq),"--receipt",boundary.receipt],{cwd,env:{...env,RECKON_LANGUAGE:"en",LANG:"en_US.UTF-8"},timeout:60000});
      assert.equal(fork.status,0,fork.stderr);const forkEvents=parse(fork.stdout),start=forkEvents.find(event=>event.type==="run.started");assert.ok(start);assert.notEqual(start.job,boundary.job);assert.equal(start.write,false);
      const forkJob=listJobs(cwd).find(job=>job.id===start.job);assert.notEqual(forkJob.threadId,sourceJob.threadId);
      const branched=readThread(cwd,forkJob.threadId);assert.deepEqual(branched.resultContract.source,contract.source);assert.equal(branched.resultContract.output_language,"ru");assert.ok(!JSON.stringify(branched.messages).includes("LATER-UNRELATED-RESULT"));
      assert.equal(branched.forkedFrom.job,boundary.job);assert.equal(branched.forkedFrom.seq,boundary.seq);assert.ok(branched.costBudget.chainSpentUsd>=thread.costBudget.chainSpentUsd);
      assert.ok(branched.forkRemaining<thread.forkRemaining,"a new job does not grant a fresh iteration allowance");assert.deepEqual(fs.readFileSync(path.join(cwd,"README.md")),original);
      const count=requests.length,bad=await runCompanion(["fork","--job",boundary.job,"--seq",String(boundary.seq),"--receipt",boundary.receipt,"--write"],{cwd,env});assert.notEqual(bad.status,0);assert.equal(requests.length,count);
      assert.ok(requests.every(request=>!JSON.stringify(request.messages).includes("LATER-UNRELATED-RESULT")));
      assert.equal(agents,2);
    }finally{restore();}
  },{connectionClose:true});
}));
