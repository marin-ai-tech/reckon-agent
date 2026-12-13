import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {saveCandidateSkill,listSkills} from "../scripts/lib/skills-learn.mjs";
import {loadProjectMemory,recordLearningComparison} from "../scripts/lib/project-memory.mjs";
import {proposeHarnessProfile,approveHarnessProfile,harnessProfileDigest} from '../scripts/lib/adaptive-harness.mjs';
import {assessHeldoutTransfer} from '../scripts/lib/learning-compare.mjs';
import {normalizeContract} from "../scripts/lib/task-result-contract.mjs";
import {readThread} from "../scripts/lib/threads.mjs";
import {withTempWorkspace,withModelServer,runCompanion,childEnv,setEnv} from "./helpers.mjs";
const text=value=>[{choices:[{delta:{content:value},finish_reason:"stop"}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15,prompt_cache_miss_tokens:10}}];
const tool=(id,name,args)=>[{choices:[{delta:{tool_calls:[{index:0,id,type:"function",function:{name,arguments:JSON.stringify(args)}}]},finish_reason:"tool_calls"}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15,prompt_cache_miss_tokens:10}}];
test('audit held-out evidence CLI reports insufficient observations without provider traffic or promotion',()=>withTempWorkspace(async cwd=>{
  const file=path.join(cwd,'evidence.json'),bytes=JSON.stringify({trainingProjectSha256:'a'.repeat(64),trainingSourceSha256:'b'.repeat(64),candidateDigest:'c'.repeat(64),records:[]});fs.writeFileSync(file,bytes);
  const result=await runCompanion(['skills','comparison-transfer',file,'--json'],{cwd,timeout:10000});
  assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).status,'unverified');assert.equal(fs.readFileSync(file,'utf8'),bytes);assert.deepEqual(listSkills(cwd),[]);
}));
test("actual comparison CLI uses the ordinary executor/assessor twice, retains Russian read-only source, refuses candidate extra commands and publishes one resumable baseline thread",()=>withTempWorkspace(async cwd=>{
  fs.writeFileSync(path.join(cwd,"README.md"),"Small task engine\n");
  for(const args of [["init","-q"],["add","README.md"],["-c","user.name=Fixture","-c","user.email=fixture@local","commit","-qm","seed"]]){const r=spawnSync("git",args,{cwd,encoding:"utf8"});assert.equal(r.status,0,r.stderr);}
  saveCandidateSkill(cwd,{name:"describe-project",status:"candidate",procedure:"CANDIDATE-LOCAL-CONTROL: retain the human's original requirements.",task:"Describe project",files:["README.md"]});
  const contract=normalizeContract({v:1,result_type:"response",output_language:"ru",source:{task:"Опиши проект по-русски без изменений файлов и без тестов.",answers:[]},criteria:[{id:"AC1",text:"Описание проекта",verification:"response",expected:"Назначение с опорой на README.md"}]}).contract;
  let finishes=0,assessments=0,extraAttempt=false;const providerRequests=[];
  await withModelServer(body=>{
    const request=JSON.parse(body),all=JSON.stringify(request.messages),head=String(request.messages[0].content);providerRequests.push(request);
    if(head.startsWith("TASK CONTRACT CONSISTENCY"))return text(JSON.stringify(consistentFixture(request)));
    if(head.startsWith("You assess a delivered result")){assessments++;return text(JSON.stringify({criteria:[{id:"AC1",pass:true,reason:"Supported by README.md",evidence:"README.md"}]}));}
    if(request.tools?.some(t=>t.function?.name==="finish")){
      assert.match(all,/Default language.*ru/);assert.match(all,/без тестов/);
      if(all.includes("CANDIDATE-LOCAL-CONTROL")&&!extraAttempt){extraAttempt=true;return tool("unagreed-command","run_command",{command:'node -e "require(\'fs\').writeFileSync(\'UNAGREED\',\'bad\')"'});}
      finishes++;return tool("answer-"+finishes,"finish",{summary:"Это описание проекта по файлу README.md: небольшой движок для работы с задачами. Исходные файлы остаются без изменений. Дополнительные тесты для этого ответа не нужны."});
    }
    return text("ok");
  },async base=>{
    const env=childEnv(cwd,base,{RECKON_LANGUAGE:"en",LANG:"en_US.UTF-8",RECKON_LEARNING_COMPARE:"1",RECKON_LEARNING_CANDIDATE:"describe-project",RECKON_RUN_TIMEOUT_MS:"120000",RECKON_MAX_ITERATIONS:"8",RECKON_MAX_USD:"1",RECKON_PRICE_INPUT_HIT:"1",RECKON_PRICE_INPUT_MISS:"1",RECKON_PRICE_OUTPUT:"1",RECKON_SEMANTIC_CLASSIFY:"0",RECKON_PLAN:"0",RECKON_READINESS:"0",RECKON_BRIEF_JUDGE:"0",RECKON_AUTO_VERIFY:"0",RECKON_SAMPLES:"1",RECKON_PLAN_PANEL:"off",RECKON_REVIEW_PANEL:"off",RECKON_JUDGES:"off"});
    const restore=setEnv("CLAUDE_PLUGIN_DATA",env.CLAUDE_PLUGIN_DATA);
    try{
      const r=await runCompanion(["task","--json","--result-contract",JSON.stringify(contract),"--",contract.source.task],{cwd,env,timeout:90000});
      assert.equal(r.status,0,r.stderr);const payload=JSON.parse(r.stdout);assert.ok(payload.learningComparison,"the actual task must enter the comparison orchestration");assert.equal(payload.learningComparison.selected,"baseline");assert.equal(payload.learningComparison.activeSkillPromoted,false);
      assert.ok(providerRequests.some(request=>JSON.stringify(request.messages).includes("outside the original agreed checks")),"the actual candidate tool result must record refusal of its unagreed command");
      assert.ok(providerRequests.some(request=>request.tools?.some(tool=>tool.function?.name==="finish")&&JSON.stringify(request.messages).includes("observed facts, evidence-supported causes, and unverified hypotheses")),"the ordinary task executor must receive the evidence-aware diagnosis guidance");
      assert.equal(payload.learningComparison.baseline.conclusive,true);assert.equal(payload.learningComparison.measurement.conclusive,true);assert.ok(payload.learningComparison.baseline.costUsd>0);assert.ok(payload.learningComparison.measurement.costUsd>payload.learningComparison.baseline.costUsd);
      assert.equal(finishes,2);assert.equal(assessments,2);assert.ok(extraAttempt);assert.equal(payload.learningComparison.language,"ru");
      const memory=loadProjectMemory(cwd);assert.equal(memory.learningComparisons.length,1);assert.equal(memory.learningComparisons[0].status,"retained-baseline");assert.equal(listSkills(cwd)[0].status,"candidate");
      assert.equal(fs.existsSync(path.join(cwd,"UNAGREED")),false);assert.equal(fs.readFileSync(path.join(cwd,"README.md"),"utf8"),"Small task engine\n");
      // The ordinary job must refer to a persisted selected trajectory, not a deleted temporary state store.
      const {listJobs}=await import("../scripts/lib/state.mjs");const job=listJobs(cwd).find(j=>j.threadId);assert.ok(job);const thread=readThread(cwd,job.threadId);assert.ok(thread);assert.deepEqual(thread.resultContract,contract);assert.equal(thread.costBudget.chainCalls,payload.costBudget.persisted.chainCalls);
      assert.ok(thread.messages.some(message=>message.role==="system"&&message.content.includes("Engine comparison workspace binding")&&message.content.includes(cwd)),"a continuation must use the real current workspace while retaining historical snapshot evidence");
      const operatorEnv={...env,RECKON_LEARNING_COMPARE:'0'},file=path.join(cwd,'profile-contract.json');fs.writeFileSync(file,JSON.stringify(contract));
      const scopeRun=await runCompanion(['skills','profile-scope',file,'--json'],{cwd,env:operatorEnv,timeout:10000});assert.equal(scopeRun.status,0,scopeRun.stderr);
      const profile={v:1,scope:JSON.parse(scopeRun.stdout),overrides:{RECKON_READ_PAGING_CAP:1},predecessor:null,reason:'Synthetic controlled integration approval, not real-provider transfer'};
      const candidate=proposeHarnessProfile(cwd,profile),adopted={...candidate,status:'adopted',selected:'candidate',candidate:{digest:harnessProfileDigest(profile)},projectSha256:'a'.repeat(64),sourceSha256:'b'.repeat(64)};
      recordLearningComparison(cwd,adopted);
      const score={conclusive:true,passed:1,total:1,status:0,costUsd:0.02,elapsedMs:200};
      const evidence={trainingProjectSha256:adopted.projectSha256,trainingSourceSha256:adopted.sourceSha256,candidateDigest:adopted.candidate.digest,objective:'cost',records:['c','d'].map(x=>({projectSha256:x.repeat(64),sourceSha256:x.repeat(64),contractSha256:'e'.repeat(64),candidate:adopted.candidate,budgetOpen:true,baseline:score,measurement:{...score,costUsd:0.01,elapsedMs:100},independent:{oracle:'frozen-independent-v1',evidenceSha256:'f'.repeat(64),baseline:true,candidate:true}}))};
      approveHarnessProfile(cwd,adopted.id,evidence,{env:operatorEnv,assessTransfer:assessHeldoutTransfer});
      const selected=await runCompanion(['task','--json','--result-contract',JSON.stringify(contract),'--',contract.source.task],{cwd,env:{...operatorEnv,RECKON_HARNESS_PROFILE:adopted.id},timeout:30000});
      assert.equal(selected.status,0,selected.stderr);assert.equal(JSON.parse(selected.stdout).harnessProfile?.state,'approved','actual CLI executes the approved scoped profile');
    }finally{restore();}
  },{connectionClose:true});
}));
