import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
// Actual composer -> Java argv -> CLI/local provider; native .cmd fixture, not real JUnit acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { withTempWorkspace, withModelServer, runCompanion, childEnv, makeTempDir } from './helpers.mjs';
import { normalizeContract } from '../scripts/lib/task-result-contract.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const git=(cwd,...args)=>{const r=spawnSync('git',args,{cwd,encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
const textEvents=text=>[{choices:[{delta:{content:text},finish_reason:'stop'}]},{usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}}];
const tools=calls=>[{choices:[{delta:{tool_calls:calls.map((f,i)=>({index:i,id:'p'+i,type:'function',function:{name:f.name,arguments:JSON.stringify(f.args)}}))},finish_reason:'tool_calls'}]}];
let classes;
const ENV={RECKON_PLAN:'0',RECKON_READINESS:'0',RECKON_BRIEF_JUDGE:'0',RECKON_AUTO_VERIFY:'0',RECKON_SAMPLES:'1',RECKON_PLAN_PANEL:'off',RECKON_REVIEW_PANEL:'off',RECKON_JUDGES:'off',RECKON_MAX_GATE_LOOPS:'1'};
test('ordinary task records already-satisfied only with an independent unchanged baseline and complete acceptance',{timeout:120000},async()=>{
 for(const baselineFails of [false,true])await withTempWorkspace(async ws=>{
  seed(ws);
  for(const name of ['mvnw','mvnw.cmd']){const f=path.join(ws,name);fs.writeFileSync(f,fs.readFileSync(f,'utf8').split('\n').filter(l=>!l.includes('maven-invocations')).join('\n'));}
  if(baselineFails){const batch=path.join(ws,'mvnw.cmd'),posix=path.join(ws,'mvnw');fs.writeFileSync(batch,fs.readFileSync(batch,'utf8').replace('@echo off','@echo off\nif not exist ".reckon\\baseline-seen" (\nmkdir .reckon 2>nul\necho first>.reckon\\baseline-seen\nexit /b 3\n)'));fs.writeFileSync(posix,fs.readFileSync(posix,'utf8').replace('#!/bin/sh','#!/bin/sh\nif [ ! -f .reckon/baseline-seen ]; then mkdir -p .reckon; : > .reckon/baseline-seen; exit 3; fi'));}
  git(ws,'add','-A');git(ws,'commit','-m','stable runtime');
  const c=normalizeContract({result_type:'change',allow_no_changes:true,source:{task:'Verify the existing implementation; no changes are needed if it already passes the agreed tests.'},criteria:[{id:'AC1',text:'Existing tests pass',verification:'command',command:'mvn -q test'}]}).contract;
  const answer=body=>{const p=JSON.parse(body);if(String(p.messages?.[0]?.content??'').startsWith('TASK CONTRACT CONSISTENCY'))return textEvents(JSON.stringify(consistentFixture(p)));if(p.tools?.some(t=>t.function?.name==='finish'))return tools([{name:'finish',args:{summary:'Existing implementation already satisfies the requested test criterion; no files changed.'}}]);return textEvents('{}');};
  await withModelServer(answer,async base=>{const r=await runCompanion(['task','--json','--write','--result-contract',JSON.stringify(c),'--',c.source.task],{cwd:ws,env:childEnv(ws,base,ENV),timeout:100000});const out=JSON.parse(r.stdout);assert.equal(out.verdict.done,!baselineFails,JSON.stringify(out.verdict));if(baselineFails){assert.equal(out.noChangeReceipt,null);assert.equal(out.gate.passed,true,'a later green alone cannot waive the failed baseline');}else{assert.equal(out.noChangeReceipt?.outcome,'already-satisfied',JSON.stringify(out).slice(-3000));assert.equal(out.noChangeReceipt.baseline[0].executedCommand,out.gate.chain[0].executedCommand);}assert.equal(out.noOp,false);},{connectionClose:true});
 });
});
function seed(ws){
 fs.writeFileSync(path.join(ws,'pom.xml'),'<project/>');fs.writeFileSync(path.join(ws,'README.md'),'Maven fixture\n');
 fs.writeFileSync(path.join(ws,'mvnw.cmd'),'@echo off\necho %*>> maven-invocations.log\necho Tests run: 20, Failures: 0, Errors: 0, Skipped: 0\nexit /b 0\n');
 fs.writeFileSync(path.join(ws,'mvnw'),'#!/bin/sh\necho "$*" >> maven-invocations.log\necho "Tests run: 20, Failures: 0, Errors: 0, Skipped: 0"\n');if(process.platform!=='win32')fs.chmodSync(path.join(ws,'mvnw'),0o755);
 git(ws,'init','--initial-branch=main');git(ws,'config','user.email','fixture@local');git(ws,'config','user.name','Fixture');git(ws,'add','-A');git(ws,'commit','-m','fixture');
}

test('read-only native acceptance checks every agreed response command even after a red', {timeout:120000},async()=>{
 for(const code of [0,3])await withTempWorkspace(async ws=>{
  seed(ws);fs.writeFileSync(path.join(ws,'verify-one.mjs'),'console.log("first measured");process.exit('+code+');\n');fs.writeFileSync(path.join(ws,'verify-two.mjs'),'console.log("second measured");\n');git(ws,'add','-A');git(ws,'commit','-m','agreed response checks');
  const c=normalizeContract({result_type:'response',output_language:'ru',source:{task:'Ответь по-русски и выполни только две согласованные проверки; файлы не менять.',answers:[]},criteria:[{id:'AC1',text:'First computation',verification:'command',deliverable:'response',origin:'human',command:'node verify-one.mjs'},{id:'AC2',text:'Second computation',verification:'command',deliverable:'response',origin:'human',command:'node verify-two.mjs'}]}).contract;
  const answer=body=>{const p=JSON.parse(body);if(String(p.messages?.[0]?.content??'').startsWith('TASK CONTRACT CONSISTENCY'))return textEvents(JSON.stringify(consistentFixture(p)));if(p.tools?.some(t=>t.function?.name==='finish'))return tools([{name:'finish',args:{summary:'Ответ дан на русском языке; используются только две согласованные проверки результата.'}}]);return textEvents('{}');};
  await withModelServer(answer,async base=>{const env=childEnv(ws,base,ENV);const r=await runCompanion(['task','--json','--result-contract',JSON.stringify(c),'--',c.source.task],{cwd:ws,env,timeout:100000});const out=JSON.parse(r.stdout);assert.deepEqual(out.resultAssessment.criteria.map(c=>c.outcome),[code?'failed':'checked','checked'],JSON.stringify(out));assert.equal(out.verdict.done,!code,JSON.stringify(out.verdict));assert.equal(out.verdict.write,false);assert.equal(fs.existsSync(path.join(ws,'maven-invocations.log')),false,'no unrelated Maven invocation');const ownState=path.relative(ws,env.CLAUDE_PLUGIN_DATA).replaceAll('\\','/');const changed=spawnSync('git',['status','--porcelain','--untracked-files=all'],{cwd:ws,encoding:'utf8'}).stdout.split(/\r?\n/).filter(Boolean).filter(line=>!(ownState&&!ownState.startsWith('..')&&line.startsWith('?? '+ownState+'/')));assert.deepEqual(changed,[],'agreed response checks changed no project files');},{connectionClose:true});
 });
});
