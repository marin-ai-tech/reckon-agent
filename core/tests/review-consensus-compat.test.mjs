// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.190.0: preserve the external legacy overlap API without confusing it with model independence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {spawnSync} from 'node:child_process';
import {mergePanelReviews} from '../scripts/lib/review-panel.mjs';
import {withTempWorkspace,runCompanion,childEnv} from './helpers.mjs';
const f=o=>({severity:'medium',confidence:0.8,title:'x',body:'b',file:'a.js',line_start:1,line_end:1,...o});
const critic=(model,lens='correctness',finding=f())=>({model,lens,review:{verdict:'needs-attention',summary:'s',findings:[finding],next_steps:[]}});
function counters(m,legacy,lenses,models){assert.equal(m.stats.consensus,legacy,'legacy cross-lens counter');assert.equal(m.stats.crossLensOverlaps,lenses,'named cross-lens overlap');assert.equal(m.stats.crossModelConsensus,models,'independent model counter');assert.match(m.review.summary,new RegExp(`${models} with independent model consensus`));}
test('exact unchanged QA case: anonymous lenses retain legacy consensus without independent confirmation',()=>{
 const m=mergePanelReviews([{lens:'correctness',review:{verdict:'needs-attention',summary:'s',findings:[f({title:'Off-by-one',severity:'medium',file:'a.js',line_start:10,line_end:12})]}},{lens:'logic',review:{verdict:'approve',summary:'s',findings:[f({title:'Guard never fires',severity:'high',file:'a.js',line_start:11,line_end:11})]}}]);
 counters(m,1,1,0);assert.equal(m.review.findings.length,1);assert.equal(m.review.findings[0].severity,'high');assert.match(m.review.findings[0].body,/panel: flagged by 2\/2 critics/);assert.doesNotMatch(m.review.findings[0].body,/CONFIRMED INDEPENDENTLY/);
});
test('aliases preserve old overlap but never manufacture independent confirmation',()=>{const m=mergePanelReviews([critic('pro'),critic('deepseek-v4-pro','security')]);counters(m,1,1,0);assert.deepEqual(m.stats.models,['deepseek-v4-pro']);assert.doesNotMatch(m.review.findings[0].body,/CONFIRMED INDEPENDENTLY/);});
test('two known different models on one lens are independent but have no legacy lens overlap',()=>{const m=mergePanelReviews([critic('pro'),critic('other-model')]);counters(m,0,0,1);assert.equal(new Set(m.authors[0]).size,2);assert.match(m.review.findings[0].body,/CONFIRMED INDEPENDENTLY/);});
test('two models on two lenses retain both distinct meanings',()=>counters(mergePanelReviews([critic('pro'),critic('other-model','security')]),1,1,1));
test('duplicate same-model seats and distinct findings do not create any overlap',()=>{counters(mergePanelReviews([critic('pro'),critic('pro')]),0,0,0);counters(mergePanelReviews([critic('pro'),critic('other-model','security',f({file:'b.js'}))]),0,0,0);});
test('unknown raw lens labels keep the historical counter without independent or known-lens inflation',()=>counters(mergePanelReviews([{...critic(undefined),lens:undefined},{...critic(null),lens:null}]),1,0,0));
test('empty panel stays empty and never declares independent confirmation',()=>counters(mergePanelReviews([]),0,0,0));
test('actual CLI plain review keeps human progress and report independent while JSON legacy data stays compatible',{timeout:60000},async()=>{
 await withTempWorkspace(async ws=>{
  const cwd=path.join(ws,'repo');fs.mkdirSync(cwd);
  for(const args of [['init','-q'],['config','user.name','Fixture'],['config','user.email','fixture@example.invalid']])assert.equal(spawnSync('git',args,{cwd}).status,0);
  fs.writeFileSync(path.join(cwd,'value.txt'),'base\n');for(const args of [['add','.'],['commit','-qm','base']])assert.equal(spawnSync('git',args,{cwd}).status,0);fs.writeFileSync(path.join(cwd,'value.txt'),'changed\n');
  let calls=0;const answer=JSON.stringify({verdict:'needs-attention',summary:'Checked',findings:[f({file:'value.txt',title:'Inspect value',line_start:1,line_end:1})],next_steps:[]});
  const server=http.createServer(async(req,res)=>{for await(const c of req){}calls++;res.writeHead(200,{'Content-Type':'text/event-stream',Connection:'close'});res.write('data: '+JSON.stringify({choices:[{delta:{content:answer},finish_reason:'stop'}]})+'\n\n');res.end('data: [DONE]\n\n');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{const env=childEnv(ws,`http://127.0.0.1:${server.address().port}`,{RECKON_API_KEY:'consensus-fixture',RECKON_REVIEW_PANEL:'2',RECKON_MAX_USD:'0',RECKON_JUDGE_MODEL:'',RECKON_JUDGE_BASE_URL:'',RECKON_JUDGE_API_KEY:'',RECKON_REVIEW_MODEL:'',RECKON_REVIEW_BASE_URL:'',RECKON_REVIEW_API_KEY:''});
   const a=await runCompanion(['adversarial-review','--json','--cwd',cwd],{cwd,env,timeout:20000});assert.equal(a.status,0,a.stderr+a.stdout);const payload=JSON.parse(a.stdout);assert.equal(payload.panel.crossModelConsensus,0);assert.match(payload.result.summary,/0 with independent model consensus/);
   const b=await runCompanion(['adversarial-review','--cwd',cwd],{cwd,env,timeout:20000});assert.equal(b.status,0,b.stderr+b.stdout);assert.match(b.stdout+b.stderr,/Panel merged: 1 unique finding\(s\), 1 cross-lens overlap\(s\), 0 with independent model consensus/);assert.equal(calls,4);assert.equal(payload.panel.consensus,1);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
 });
});
