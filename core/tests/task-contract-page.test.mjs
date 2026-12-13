// SPDX-License-Identifier: AGPL-3.0-or-later
// The real bundled page, exercised with the repository's DOM driver; this does not claim live JCEF acceptance.
import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import fs from 'node:fs';import {fileURLToPath,pathToFileURL} from 'node:url';
import {HELP_TOPICS} from '../scripts/lib/plugin-guide.mjs';
import {answerPluginHelp,helpContext} from '../scripts/lib/plugin-help.mjs';
import {currentRunBudget} from '../scripts/lib/run-cost-budget.mjs';
const health={ready:true,node:{available:true,detail:'v24'},auth:{set:true,detail:'set'},api:{available:true,detail:'ok'},balance:{available:true,detail:'5 USD',balances:[{currency:'USD',total:5}]},nextSteps:[]};
const task='Объясни хранилище на русском. Файлы не меняй.',answers=[{id:'q1',question:'На каком языке писать результат?',answer:'На русском языке'}];
const contract={v:1,result_type:'response',output_language:'ru',source:{task,answers},criteria:[{id:'AC1',text:'Объясни хранилище',verification:'response',expected:'Объяснение с источниками'}]};
const ready={status:'ready',text:'Объясни хранилище с источниками.',flags:{},contract};
const calls=(p,type)=>p.intents().filter(i=>i.type===type);
const indicatorPng='data:image/png;base64,iVBORw0KGgo=';
const petIndicators=Object.fromEntries(['needs-setup','refining','thinking','working','waiting','done','failed','cancelled'].map(mood=>[mood,{src:indicatorPng,frames:['refining','thinking','working'].includes(mood)?3:1}]));
test('owl context is bounded and cited, preserves configured language, redacts selected diagnostics and has no tools or write authority',async()=>{
 const question='Почему Maven не найден?',env={RECKON_LANGUAGE:'ru-RU',RECKON_API_KEY:'sk-secret-abcdefghijklmnopqrst',RECKON_MAX_USD:'1'};let called=0;
 assert.ok(helpContext(question,{language:'ru'}).some(t=>t.id==='runtime'||t.id==='troubleshooting'));
 const result=await answerPluginHelp({question,diagnostic:'API_KEY=sk-secret-abcdefghijklmnopqrst https://user:pass@example.com/?token=secret',env,call:async options=>{
  called++;assert.ok(currentRunBudget());assert.equal(options.tools,undefined);const material=JSON.parse(options.messages[1].content);assert.equal(material.question,question);assert.ok(material.documentation.length<=4);assert.doesNotMatch(material.selectedErrorExcerpt,/abcdefghijkl|user:pass|token=secret/);assert.match(options.messages[0].content,/ru-RU/);return {message:{content:JSON.stringify({answer:'Maven отсутствует: проверьте runtime; это объяснение, не выполненная проверка.',citations:[material.documentation[0].id]})}};
 }});assert.equal(called,1);assert.equal(result.status,'ok');assert.equal(result.citations.length,1);
 const bad=await answerPluginHelp({question,env,call:async()=>({message:{content:'{"answer":"ready","citations":["invented"]}'}})});assert.equal(bad.status,'error');
});
function startPage(p){p.type(task);p.send();p.view.refineResult(p.inRealm(ready));p.view.processEnded(0);p.click('[data-action="runCard"]');p.view.pushLines(JSON.stringify({v:1,seq:1,type:'run.started',job:'j1',kind:'task',title:task})+'\n');}
function failRefinement(p){p.type(task);p.send();assert.equal(calls(p,'refine').length,1);p.view.refineResult(p.inRealm({status:'error',reason:'provider unavailable',source:{task,answers}}));p.view.processEnded(1);}
