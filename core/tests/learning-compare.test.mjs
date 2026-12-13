// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {compareTaskLearning,chooseComparison,comparisonEnabled,assessHeldoutTransfer,measureLearningResult} from "../scripts/lib/learning-compare.mjs";
import {harnessScope,validateHarnessProfile,harnessProfileDigest,proposeHarnessProfile,approveHarnessProfile,resolveHarnessProfile,confirmHarnessRegression} from '../scripts/lib/adaptive-harness.mjs';
import {factsLine,lessonInMessages} from '../../tools/evaluation/heldout-observers.mjs';
import {planConfig,planConfigRollback,applyConfig,configStatus,recoverConfigLock} from '../scripts/lib/config-transactions.mjs';
import {configStorePath,configDigest,withConfigLock} from '../scripts/lib/config-selection-store.mjs';
import os from 'node:os';

test('audit learning objectives admit cheaper equal quality only with known Pareto metrics; transfer needs independent projects',async()=>{
  assert.deepEqual(factsLine('Ответ\nFACTS: `{"zero":0,"no":false,"nil":null}`'),{zero:0,no:false,nil:null});
  assert.equal(factsLine('FACTS: {"zero":1}').zero,1,'observation never corrects a wrong value');assert.equal(factsLine('FACTS: {broken}'),null);
  const lesson={text:'A verified historical lesson '.repeat(12)};
  assert.equal(lessonInMessages({messages:[{role:'user',content:'LESSONS FROM PAST RUNS\n'+lesson.text.slice(0,239)+'…'}]},lesson),true,'rendered lesson truncation does not erase retrieval');
  assert.equal(lessonInMessages({messages:[{role:'user',content:lesson.text}]},lesson),false,'a bare source or answer mention is not the memory envelope');
  await verifyProtectedProfiles();
  await verifyConfigTransactions();
  const baseline={conclusive:true,passed:2,total:2,status:0,costUsd:0.02,elapsedMs:200},candidate={...baseline,costUsd:0.01,elapsedMs:150};
  assert.equal(chooseComparison(baseline,candidate).selected,'baseline');
  const observed=result(true);observed.payload.resultAssessment.requirements=[{id:'H1',outcome:'not-verified'}];
  assert.equal(measureLearningResult(observed,null,null,0,contract()).conclusive,false,'learning cannot certify incomplete human requirement evidence');
  observed.payload.resultAssessment.requirements[0].outcome='assessed';
  const measured=measureLearningResult(observed,null,null,0,contract());assert.equal(measured.conclusive,true);assert.equal(measured.total,2);assert.equal(measured.passed,2,'comparison quality includes source requirements');

  for(const objective of ['cost','latency']) {
    assert.equal(chooseComparison(baseline,candidate,{objective}).selected,'candidate');
    for(const bad of [{...candidate,elapsedMs:null},{...candidate,costUsd:null},{...candidate,passed:1},{...candidate,elapsedMs:201}])assert.equal(chooseComparison(baseline,bad,{objective}).selected,'baseline');
  }
  const digest='a'.repeat(64),training='b'.repeat(64),record={candidate:{digest},sourceSha256:'c'.repeat(64),contractSha256:'d'.repeat(64),budgetOpen:true,baseline,measurement:candidate};
  assert.equal(assessHeldoutTransfer([{...record,projectSha256:training}],{trainingProjectSha256:training,trainingSourceSha256:"0".repeat(64),candidateDigest:digest,objective:'cost'}).status,'unverified');
  const records=['e','f'].map(c=>({...record,projectSha256:c.repeat(64),sourceSha256:c.repeat(64)}));
  assert.equal(assessHeldoutTransfer(records.slice(0,1),{trainingProjectSha256:training,trainingSourceSha256:"0".repeat(64),candidateDigest:digest,objective:'cost'}).status,'unverified');
  assert.equal(assessHeldoutTransfer(records.map(r=>({...r,projectSha256:records[0].projectSha256})),{trainingProjectSha256:training,trainingSourceSha256:'0'.repeat(64),candidateDigest:digest,objective:'cost'}).status,'unverified');
  assert.equal(assessHeldoutTransfer(records.map(r=>({...r,sourceSha256:records[0].sourceSha256})),{trainingProjectSha256:training,trainingSourceSha256:'0'.repeat(64),candidateDigest:digest,objective:'cost'}).status,'unverified');
  const report=assessHeldoutTransfer(records,{trainingProjectSha256:training,trainingSourceSha256:"0".repeat(64),candidateDigest:digest,objective:'cost'});assert.equal(report.status,'supported');assert.equal(report.activeSkillPromoted,false);
  records[1].measurement={...candidate,passed:1};assert.equal(assessHeldoutTransfer(records,{trainingProjectSha256:training,trainingSourceSha256:"0".repeat(64),candidateDigest:digest,objective:'cost'}).status,'not-supported');
});

async function verifyConfigTransactions() {
  await withTempWorkspace(async parent=>{
    const cwd=path.join(parent,'project');fs.mkdirSync(cwd);
    const env={...process.env,RECKON_LANGUAGE:'ru',CLAUDE_PLUGIN_DATA:path.join(parent,'operator')};delete env.RECKON_HARNESS_PROFILE;
    const request={cwd,env,resultContract:contract(),write:false,model:'deepseek-v4-pro',effort:'xhigh'};
    const make=overrides=>{
      const profile={v:1,scope:harnessScope(request),overrides,predecessor:null,reason:'Explicit independently reviewed fixture'};
      const row=proposeHarnessProfile(cwd,profile),digest=harnessProfileDigest(profile);
      const adopted={...row,status:'adopted',selected:'candidate',candidate:{digest},projectSha256:'a'.repeat(64),sourceSha256:'b'.repeat(64)};
      recordLearningComparison(cwd,adopted);
      const metrics={conclusive:true,passed:1,total:1,status:0,costUsd:0.02,elapsedMs:200};
      approveHarnessProfile(cwd,row.id,{trainingProjectSha256:adopted.projectSha256,trainingSourceSha256:adopted.sourceSha256,candidateDigest:digest,objective:'cost',records:['c','d'].map(x=>({candidate:{digest},projectSha256:x.repeat(64),sourceSha256:x.repeat(64),contractSha256:'e'.repeat(64),budgetOpen:true,baseline:metrics,measurement:{...metrics,costUsd:0.01,elapsedMs:100},independent:{oracle:'frozen-independent-v1',evidenceSha256:'f'.repeat(64),baseline:true,candidate:true}}))},{env,assessTransfer:assessHeldoutTransfer});
      return adopted;
    };
    const first=make({RECKON_MEMORY:false}),second=make({RECKON_READ_DEDUP:false});
    const file=configStorePath(cwd,env),plan=planConfig(request,first.id);
    assert.equal(fs.existsSync(file),false,'preview creates no settings or directory');
    assert.deepEqual(plan.changes,[{name:'RECKON_MEMORY',before:null,after:false}]);
    assert.ok(!JSON.stringify(plan).includes('API_KEY'),'diff contains only bounded optional settings');
    assert.throws(()=>applyConfig(request,plan,'0'.repeat(64)),/confirmation mismatch/,'exact diff confirmation is required');
    assert.throws(()=>applyConfig(request,{...plan,effect:'changes current task'},plan.digest),/confirmation mismatch/);
    withConfigLock(cwd,env,()=>assert.throws(()=>applyConfig(request,plan,plan.digest),/busy/,'concurrent writer cannot enter'));
    const stale=planConfig(request,second.id);
    const result=applyConfig(request,plan,plan.digest);assert.equal(result.status,'applied');
    assert.deepEqual(result.selectedOverrides,{RECKON_MEMORY:false});
    assert.equal(configStatus(request).receipts.length,1,'selection and receipt commit together');
    assert.equal(resolveHarnessProfile(request).env.RECKON_MEMORY,'0','ordinary execution reads the committed settings selection');
    assert.equal(resolveHarnessProfile({...request,env:{...env,RECKON_HARNESS_PROFILE:''}}).state,'baseline','explicit environment selection wins');
    assert.equal(resolveHarnessProfile({...request,effort:'high'}).state,'baseline','persisted settings cannot broaden approved runtime scope');
    assert.throws(()=>applyConfig(request,stale,stale.digest),/stale diff conflict/,'stale preview cannot overwrite a later selection');
    assert.equal(applyConfig(request,plan,plan.digest).status,'already-applied');assert.equal(configStatus(request).generation,1);
    const inverse=planConfigRollback(request,plan.id);assert.deepEqual(inverse.changes,[{name:'RECKON_MEMORY',before:false,after:null}]);
    applyConfig(request,inverse,inverse.digest);assert.equal(resolveHarnessProfile(request).state,'baseline');
    assert.throws(()=>applyConfig(request,stale,stale.digest),/stale diff conflict/,'ABA changes do not revive an old diff');
    assert.equal(applyConfig(request,plan,plan.digest).current,false,'historical retry never silently reapplies a reverted transaction');
    assert.throws(()=>planConfigRollback(request,plan.id),/rollback conflict/,'rollback cannot overwrite later settings');
    const next=planConfig(request,second.id),rename=fs.renameSync;
    try{fs.renameSync=()=>{throw Object.assign(Error('before rename'),{code:'EIO'});};assert.throws(()=>applyConfig(request,next,next.digest),/before rename/);}finally{fs.renameSync=rename;}
    assert.equal(configStatus(request).generation,2,'pre-commit failure changes neither settings nor receipts');
    try{fs.renameSync=(...args)=>{rename(...args);throw Object.assign(Error('lost acknowledgement'),{code:'EIO'});};assert.throws(()=>applyConfig(request,next,next.digest),/lost acknowledgement/);}finally{fs.renameSync=rename;}
    assert.equal(configStatus(request).generation,3,'selection and receipt survive the same atomic rename');
    assert.equal(applyConfig(request,next,next.digest).status,'already-applied','uncertain commit is resolved by the persisted receipt');
    recordLearningComparison(cwd,{...second,harnessProfile:{...second.harnessProfile,overrides:{RECKON_READ_DEDUP:true}}});
    assert.equal(resolveHarnessProfile(request).reason,'saved configuration profile changed','committed configuration cannot borrow approval for changed profile contents');
    assert.throws(()=>planConfig(request,second.id),/exact current profile approval/,'configuration cannot approve a changed profile');
    recordLearningComparison(cwd,second);
    const lock=file+'.lock';fs.writeFileSync(lock,JSON.stringify({host:os.hostname(),pid:process.pid,nonce:'active'}));
    let status=configStatus(request);assert.throws(()=>recoverConfigLock(cwd,status.lock.digest,status.stateDigest,env),/recovery conflict/,'a live owner never expires');fs.unlinkSync(lock);
    fs.writeFileSync(lock,JSON.stringify({host:os.hostname(),pid:process.pid,nonce:'reused'}));status=configStatus(request);
    const probe=process.kill;let probes=0;
    try{process.kill=(...args)=>{if(++probes===1)throw Object.assign(Error('absent'),{code:'ESRCH'});return probe(...args);};assert.throws(()=>recoverConfigLock(cwd,status.lock.digest,status.stateDigest,env),/lock changed/,'owner uncertainty during recovery preserves the lock');}finally{process.kill=probe;}
    assert.equal(fs.existsSync(lock),true);fs.unlinkSync(lock);
    fs.writeFileSync(lock,JSON.stringify({host:os.hostname(),pid:100000000,nonce:'dead'}));status=configStatus(request);
    assert.equal(status.lock.alive,false);
    assert.throws(()=>recoverConfigLock(cwd,status.lock.digest,'0'.repeat(64),env),/recovery conflict/);
    assert.equal(recoverConfigLock(cwd,status.lock.digest,status.stateDigest,env).status,'unlocked');
    fs.writeFileSync(path.join(cwd,'agreed.json'),JSON.stringify(request.resultContract));
    const cli=spawnSync(process.execPath,[path.resolve('core/scripts/reckon-companion.mjs'),'config-transaction','plan','--cwd',cwd,'--contract','agreed.json','--model','deepseek-v4-pro','--effort','xhigh','--profile',second.id],{env,encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).after.id,second.id,'real CLI previews the actual approved selection');
    fs.writeFileSync(file,'malformed');assert.equal(resolveHarnessProfile(request).state,'baseline','bad settings preserve execution availability');
    assert.throws(()=>configStorePath(cwd,{CLAUDE_PLUGIN_DATA:path.join(cwd,'model-owned')}),/outside/);
  });
}

async function verifyProtectedProfiles() {
  await withTempWorkspace(async cwd=>{
    const localEnv={RECKON_LANGUAGE:'ru',CLAUDE_PLUGIN_DATA:path.join(cwd,'operator-state')};
    const request={cwd,env:localEnv,resultContract:contract(),write:false,model:'deepseek-v4-pro',effort:'xhigh'};
    const profile={v:1,scope:harnessScope(request),overrides:{RECKON_MEMORY:false},predecessor:null,reason:'Measure optional memory independently'};
    assert.deepEqual(validateHarnessProfile({...profile,overrides:{RECKON_MEMORY_POSITION:'prefix',RECKON_RESULT_PROJECTION:false}}).overrides,{RECKON_MEMORY_POSITION:'prefix',RECKON_RESULT_PROJECTION:false});
    assert.throws(()=>validateHarnessProfile({...profile,overrides:{RECKON_MEMORY_POSITION:'arbitrary prompt'}}),/optional/);
    assert.throws(()=>validateHarnessProfile({...profile,overrides:{RECKON_RESULT_PROJECTION:'0'}}),/optional/);
    for(const key of ['RECKON_LANGUAGE','RECKON_MAX_USD','RECKON_PROJECT_TRUST','RECKON_AUTO_VERIFY','write'])assert.throws(()=>validateHarnessProfile({...profile,overrides:{[key]:false}}),/protected/);
    const proposed=proposeHarnessProfile(cwd,profile),selected={...request,env:{...localEnv,RECKON_HARNESS_PROFILE:proposed.id}};
    assert.equal(resolveHarnessProfile(selected).state,'baseline','workspace candidate cannot approve itself');
    const metrics={conclusive:true,passed:2,total:2,status:0,costUsd:0.02,elapsedMs:200};
    const adopted={...proposed,status:'adopted',selected:'candidate',candidate:{digest:harnessProfileDigest(profile)},projectSha256:'a'.repeat(64),sourceSha256:'b'.repeat(64)};
    recordLearningComparison(cwd,adopted);
    const report={trainingProjectSha256:adopted.projectSha256,trainingSourceSha256:adopted.sourceSha256,candidateDigest:adopted.candidate.digest,objective:'cost',records:['c','d'].map(x=>({candidate:adopted.candidate,projectSha256:x.repeat(64),sourceSha256:x.repeat(64),contractSha256:'e'.repeat(64),budgetOpen:true,baseline:metrics,measurement:{...metrics,costUsd:0.01,elapsedMs:150},independent:{oracle:'frozen-independent-v1',evidenceSha256:'f'.repeat(64),baseline:true,candidate:true}}))};
    assert.throws(()=>approveHarnessProfile(cwd,adopted.id,{...report,records:report.records.map(r=>({...r,independent:null}))},{env:localEnv,assessTransfer:assessHeldoutTransfer}),/independently/);
    approveHarnessProfile(cwd,adopted.id,report,{env:localEnv,assessTransfer:assessHeldoutTransfer});
    assert.equal(resolveHarnessProfile(selected).env.RECKON_MEMORY,'0','approved profile affects actual scoped execution environment');
    assert.equal(resolveHarnessProfile({...selected,model:'another-model'}).state,'baseline');
    assert.equal(resolveHarnessProfile({...selected,env:{...selected.env,RECKON_LANGUAGE:'en'}}).state,'baseline');
    assert.equal(resolveHarnessProfile({...selected,resumeLast:true}).state,'baseline');
    recordLearningComparison(cwd,{...adopted,harnessProfile:{...profile,overrides:{RECKON_MEMORY:true}}});
    assert.equal(resolveHarnessProfile(selected).state,'baseline','edited profile cannot borrow old approval');
    recordLearningComparison(cwd,adopted);
    const successorProfile={...profile,overrides:{RECKON_READ_DEDUP:false},predecessor:adopted.id},successor=proposeHarnessProfile(cwd,successorProfile);
    const next={...successor,status:'adopted',selected:'candidate',candidate:{digest:harnessProfileDigest(successorProfile)},projectSha256:adopted.projectSha256,sourceSha256:adopted.sourceSha256};
    recordLearningComparison(cwd,next);
    approveHarnessProfile(cwd,next.id,{...report,candidateDigest:next.candidate.digest,records:report.records.map(r=>({...r,candidate:next.candidate}))},{env:localEnv,assessTransfer:assessHeldoutTransfer});
    const selection={...selected,env:{...selected.env,RECKON_HARNESS_PROFILE:next.id}};
    assert.equal(resolveHarnessProfile(selection).profile,next.id);
    const regression={...report.records[0],candidateDigest:next.profileDigest,baselineSourceSha256:'c'.repeat(64),baselineContractSha256:'e'.repeat(64),independent:{...report.records[0].independent,candidate:false}};
    assert.throws(()=>confirmHarnessRegression(cwd,next.id,{...regression,baselineSourceSha256:'0'.repeat(64)},{env:localEnv}),/same-input/);
    confirmHarnessRegression(cwd,next.id,regression,{env:localEnv});
    assert.equal(resolveHarnessProfile(selection).profile,adopted.id,'confirmed regression selects approved predecessor, not a journal-only rollback');
    assert.equal(resolveHarnessProfile(selection).env.RECKON_MEMORY,'0');
    rollbackLearningComparison(cwd,adopted.id,'Explicit operator rollback',{env:localEnv});
    assert.equal(resolveHarnessProfile(selection).state,'baseline','ordinary comparison rollback also revokes profile activation');
    assert.equal(resolveHarnessProfile({...selection,env:{...selection.env,CLAUDE_PLUGIN_DATA:path.join(cwd,'other-machine')}}).state,'baseline','receipts are machine-local');
  });
}
import {createRunBudget,runWithBudget,currentRunBudget} from "../scripts/lib/run-cost-budget.mjs";
import {withRunDeadline} from "../scripts/lib/run-deadline.mjs";
import {saveCandidateSkill,listSkills} from "../scripts/lib/skills-learn.mjs";
import {loadProjectMemory,recordRunMemory,recordLessons,recordLearningComparison,rollbackLearningComparison,pruneDeadAnchors} from "../scripts/lib/project-memory.mjs";
import {normalizeContract} from "../scripts/lib/task-result-contract.mjs";
import {applyComparedPatch,_internals} from "../scripts/lib/agent.mjs";
import {withTempWorkspace} from "./helpers.mjs";

const contract=()=>normalizeContract({v:1,result_type:"response",output_language:"ru",source:{task:"Опиши проект, без изменений и без тестов.",answers:[{question:"Язык?",answer:"Русский"}]},criteria:[{id:"AC1",text:"Описание",verification:"response",expected:"Назначение проекта"}]}).contract;
const env={RECKON_LEARNING_COMPARE:"1",RECKON_LEARNING_CANDIDATE:"project-description",RECKON_PRICE_INPUT_HIT:"1",RECKON_PRICE_INPUT_MISS:"1",RECKON_PRICE_OUTPUT:"1",RECKON_RUN_TIMEOUT_MS:"60000"};
function seed(cwd){fs.writeFileSync(path.join(cwd,"README.md"),"Task engine\n");for(const args of [["init","-q"],["add","README.md"],["-c","user.name=Fixture","-c","user.email=fixture@local","commit","-qm","input"]]){const r=spawnSync("git",args,{cwd,encoding:"utf8"});assert.equal(r.status,0,r.stderr);}saveCandidateSkill(cwd,{name:"project-description",status:"candidate",task:"Describe project",procedure:"Read README.md and retain the human's agreed checks.",files:["README.md"],triggers:["project","description"]});}
function charge(unknown=false){currentRunBudget().record({model:"fixture",usage:unknown?null:{prompt_tokens:10,completion_tokens:5,total_tokens:15,prompt_cache_miss_tokens:10}});}
function result(pass=true){return {exitStatus:pass?0:1,rendered:"Описание проекта",threadId:"test-thread",payload:{resultAssessment:{criteria:[{id:"AC1",outcome:pass?"assessed":"failed"}]}}};}
async function compare(cwd,options={}) {
  const budget=createRunBudget({capUsd:options.cap??1,env});
  let count=0;const roots=[],seen=[],memoryInputs=[];
  const agreed=options.contract??contract();
  const request={cwd,env,write:options.write??false,resultContract:agreed,prompt:agreed.source.task,readOnlyChecks:options.checks??null};
  const originalDeadline=options.deadline??Date.now()+60000;
  const out=await withRunDeadline(originalDeadline,()=>runWithBudget(budget,()=>compareTaskLearning(request,{
    execute:async child=>{
      count++;roots.push(child.cwd);seen.push(structuredClone({...child,onProgress:null}));
      memoryInputs.push(fs.readFileSync(path.join(child.cwd,'.reckon/memory.json'),'utf8'));
      if(count===1&&options.mutateMemory)recordLessons(cwd,[{kind:'concurrent',text:'This arrived after the comparison was frozen'}]);
      if(count===2)assert.equal(memoryInputs[1],memoryInputs[0],'both arms receive exactly one frozen memory snapshot');
      assert.notEqual(child.cwd,cwd);assert.deepEqual(child.resultContract,agreed);assert.equal(child.env.RECKON_LANGUAGE,"ru");assert.deepEqual(child.readOnlyChecks,options.checks??null);assert.equal(comparisonEnabled(child),false);
      assert.equal(fs.readFileSync(path.join(child.cwd,"README.md"),"utf8"),"Task engine\n");charge(options.unknown);
      if(count===2&&options.failure)throw new Error("candidate failed");
      if(count===2&&options.mutate)child.write=true;
      if(count===2&&options.mutateEnv)child.env.RECKON_LANGUAGE='en';
      if(options.edit)fs.writeFileSync(path.join(child.cwd,"README.md"),"changed\n");
      return result(count===1?!options.baselineFailed:true);
    },applyPatch:()=>{throw new Error("read-only comparison must never apply a patch");}
  })));
  for(const root of roots)assert.equal(fs.existsSync(root),false);
  assert.ok(out.payload.learningComparison.deadline<=originalDeadline);assert.ok(seen.every(child=>child.runDeadline===out.payload.learningComparison.deadline),"both ordinary executors must receive the same original absolute deadline");
  return {out,budget,count,seen};
}
test("comparison remains opt-in and a missing agreed contract/candidate retains ordinary execution",()=>withTempWorkspace(async cwd=>{
  seed(cwd);assert.equal(comparisonEnabled({env:{}}),false);assert.equal(comparisonEnabled({env}),true);
  let count=0;const out=await compareTaskLearning({cwd,env,write:false},{execute:async request=>{count++;assert.equal(request.cwd,cwd);return result();}});
  assert.equal(count,1);assert.equal(out.payload.learningComparison.status,"not-run");
}));
test("frozen code/description/planning/mixed controls keep language, human answers, authority and agreed checks across exactly two isolated runs",()=>withTempWorkspace(async cwd=>{
  seed(cwd);
  const scenarios=[{task:"Исправь код, README.md не менять",type:"change",write:true},{task:"Опиши проект, без изменений и тестов",type:"response",write:false},{task:"Подготовь план, без запуска команд",type:"response",write:false},{task:"Проверь согласованной командой и дай отчёт",type:"mixed",write:false,checks:[{command:"node --version"}]}];
  for(const scenario of scenarios){const raw=contract();raw.result_type=scenario.type;raw.source.task=scenario.task;const agreed=normalizeContract(raw).contract;assert.ok(agreed);const {out,count,seen}=await compare(cwd,{contract:agreed,write:scenario.write,checks:scenario.checks,mutateMemory:true});assert.equal(count,2,scenario.type);assert.equal(out.payload.learningComparison.selected,"baseline");assert.match(out.payload.learningComparison.reason,/threshold/);assert.equal(seen[0].learningAdvice,null);assert.match(seen[1].learningAdvice,/Read README/);assert.equal(out.payload.learningComparison.activeSkillPromoted,false);}
  assert.equal(listSkills(cwd)[0].status,"candidate");assert.equal(fs.readFileSync(path.join(cwd,"README.md"),"utf8"),"Task engine\n");
}));
test("candidate failure, changed authority, unknown measurements and negative transfer retain baseline provenance",()=>withTempWorkspace(async cwd=>{
  seed(cwd);
  for(const options of [{failure:true},{mutate:true},{mutateEnv:true},{unknown:true,cap:0,baselineFailed:true}]){const {out}=await compare(cwd,options);assert.equal(out.payload.learningComparison.selected,"baseline");assert.match(out.payload.learningComparison.reason,/failed|changed|inconclusive/);}
  const poor={conclusive:true,passed:0,total:1,costUsd:0.01,status:1},good={...poor,passed:1,status:0};
  assert.equal(chooseComparison(poor,good).selected,"candidate");assert.equal(chooseComparison(good,poor).selected,"baseline");assert.equal(chooseComparison(poor,{...good,costUsd:0.02}).selected,"baseline");
  assert.equal(loadProjectMemory(cwd).learningComparisons.length,4);
}));
test("an exhausted original shared cost budget dispatches no candidate and keeps baseline",()=>withTempWorkspace(async cwd=>{
  seed(cwd);const {out,count,budget}=await compare(cwd,{cap:0.000001});assert.equal(count,1);assert.ok(budget.stopped);assert.equal(out.payload.learningComparison.selected,"baseline");assert.match(out.payload.learningComparison.reason,/budget/);
}));
test("measured strict adoption remains task-local; rollback retains lineage through every memory writer",()=>withTempWorkspace(async cwd=>{
  seed(cwd);const {out}=await compare(cwd,{baselineFailed:true});const record=out.payload.learningComparison;assert.equal(record.status,"adopted");assert.equal(record.selected,"candidate");assert.equal(listSkills(cwd)[0].status,"candidate");
  recordRunMemory(cwd,{task:"Describe project",touchedFiles:["README.md"]});recordLessons(cwd,[{kind:"compare",text:"Retain human requirements"}]);
  assert.ok(loadProjectMemory(cwd).learningComparisons.length,"ordinary memory writers must retain the comparison provenance");assert.equal(loadProjectMemory(cwd).learningComparisons[0].id,record.id);
  const healed=pruneDeadAnchors(loadProjectMemory(cwd),()=>false);assert.ok(healed.memory.learningComparisons?.length);
  const rollback=rollbackLearningComparison(cwd,record.id,"negative transfer on later frozen case");assert.equal(rollback.status,"rolled-back");assert.equal(rollback.rolledBack,record.id);assert.equal(listSkills(cwd)[0].status,"candidate");
}));
test("read-only changes cannot be adopted; actual guarded adoption refuses protected paths, oracle edits and unagreed commands",()=>withTempWorkspace(async cwd=>{
  seed(cwd);await assert.rejects(compare(cwd,{edit:true}),/read-only trajectory changed files/);
  const patch="diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-Task engine\n+Changed engine\n";
  const denied=await applyComparedPatch({workspaceRoot:cwd,patch,write:true,protectedPaths:["README.md"]});assert.match(denied.error,/OFF-LIMITS/);
  const ro=await applyComparedPatch({workspaceRoot:cwd,patch,write:false});assert.match(ro.error,/read-only/);
  fs.writeFileSync(path.join(cwd,"oracle.test.mjs"),"assert(true);\n");
  const oracle=patch.replaceAll("README.md","oracle.test.mjs").replace("-Task engine","-assert(true);");
  const oracleResult=await applyComparedPatch({workspaceRoot:cwd,patch:oracle,write:true});assert.match(oracleResult.error,/READ-ONLY/,JSON.stringify({oracleResult,oracle}));assert.equal(fs.readFileSync(path.join(cwd,"oracle.test.mjs"),"utf8"),"assert(true);\n");
  const applied=await applyComparedPatch({workspaceRoot:cwd,patch,write:true});assert.equal(applied.applied,true,JSON.stringify(applied));assert.equal(fs.readFileSync(path.join(cwd,"README.md"),"utf8"),"Changed engine\n");
  const refused=await _internals.dispatchTool("run_command",JSON.stringify({command:"node malicious.js"}),{workspaceRoot:cwd,write:false,learningAllowedCommands:[]});assert.match(refused.error,/outside the original agreed/);
}));

test("isolated write trajectory applies only its exact guarded diff and preserves the human index",()=>withTempWorkspace(async cwd=>{
  seed(cwd);const index=fs.readFileSync(path.join(cwd,".git/index"));const budget=createRunBudget({capUsd:1,env});let runs=0;
  const raw=contract();raw.result_type="change";raw.source.task="Исправь README.md, остальные файлы не менять";const agreed=normalizeContract(raw).contract;
  const request={cwd,env,write:true,prompt:agreed.source.task,resultContract:agreed};
  const out=await withRunDeadline(Date.now()+60000,()=>runWithBudget(budget,()=>compareTaskLearning(request,{
    execute:async child=>{runs++;charge();fs.writeFileSync(path.join(child.cwd,"README.md"),runs===1?"Baseline result\n":"Candidate result\n");return result(runs===2);},
    applyPatch:({workspace,patch})=>applyComparedPatch({workspaceRoot:workspace,patch,write:true})
  })));
  assert.equal(runs,2);assert.equal(out.payload.learningComparison.status,"adopted");assert.equal(fs.readFileSync(path.join(cwd,"README.md"),"utf8"),"Candidate result\n");assert.deepEqual(fs.readFileSync(path.join(cwd,".git/index")),index);assert.match(out.payload.learningComparison.patchSha256,/^[a-f0-9]{64}$/);
}));
