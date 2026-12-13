// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
import {DIAGNOSIS_GUIDANCE} from "../scripts/lib/diagnosis-guidance.mjs";
import {buildReviewSystemPrompt,buildAdversarialReviewPrompt} from "../scripts/lib/review-prompts.mjs";
import {runRefine} from "../scripts/lib/task-refine.mjs";

const baseline=JSON.parse(fs.readFileSync(new URL("./fixtures/diagnosis-baseline-v1.json",import.meta.url),"utf8"));
test("diagnosis frozen baseline distinguishes the false historical claim, supported lifecycle cause and synthetic controls",()=>{
  assert.equal(baseline.observedHistoricalCases,2);assert.equal(baseline.observedFalseCausalClaims,1);assert.equal(baseline.currentProviderFalseClaimRate,null);
  assert.equal(baseline.cases.find(item=>item.id==="Z24").supported,false);assert.equal(baseline.cases.find(item=>item.id==="Z25").supported,true);
  assert.deepEqual(baseline.cases.find(item=>item.id==="description").expectedCommands,[]);
  assert.equal(baseline.cases.find(item=>item.id==="static-cause").requiresNewTest,false);
});
test("diagnosis instruction preserves useful static causes, uncertainty, human criteria and the no-extra-test rule on both review paths",()=>{
  for(const text of [DIAGNOSIS_GUIDANCE,buildReviewSystemPrompt({label:"working tree"}),buildAdversarialReviewPrompt({target:{label:"working tree"},collectionGuidance:"bounded source",content:"code"},"review",fileURLToPath(new URL("..",import.meta.url)))]){
    assert.match(text,/observed facts, evidence-supported causes, and unverified hypotheses/);
    assert.match(text,/passing unrelated command is not reproduction/);
    assert.match(text,/source-backed static explanation can be sufficient/);
    assert.match(text,/Description, planning and report-only tasks require no additional reproduction or tests/);
  }
});
test("diagnosis report/description/planning/mixed refinements retain language, immutable source and only agreed checks",async()=>{
  for(const type of ["description","planning","agreed-check","mixed"]){
    const input=baseline.cases.find(item=>item.id===type);
    const change=input.write;
    // The frozen mixed case names a project-owned agreed check; this synthetic fixture binds it to Node's
    // installed version probe. It measures command-list retention, not correctness of a product repair.
    const checks=(type==="mixed"||type==="agreed-check")?input.expectedCommands.map(command=>command==="project-owned agreed check"?"node --version":command):[];
    const card={title:"Согласованный результат",kind:change?"feature":"review",risk:"low",result_type:change?"mixed":"response",output_language:"ru",context:"По исходным требованиям",what_to_do:[input.task],
      acceptance:[{text:"Результат на русском",verification:"response",expected:"Ответ соответствует исходному запросу"},...checks.map(command=>({text:"Согласованная проверка",verification:"command",command,expected:"Результат команды отражён в отчёте"})),...(change?[{text:"Указанный дефект исправлен",verification:"artifact",artifact:{path:"src/result.txt",format:"text"},expected:"Изменение исправляет согласованный дефект"}]:[])],allowed_paths:change?["src/"]:[],forbidden_paths:[],checks,assumptions:[]};
    const result=await runRefine({task:input.task,facts:{gate:checks[0]??null,scripts:{},tree:[],paths:[],directives:{allowed:[],forbidden:[],targeted:[],contested:[]}},env:{RECKON_LANGUAGE:"ru",LANG:"en_US.UTF-8"},ask:async()=>JSON.stringify({card,questions:[]})});
    if(type==="agreed-check" && result.status==="questions") {
      assert.equal(result.source.task,input.task);assert.ok(result.findings.some(finding=>finding.code==="command-not-runnable"&&finding.detail.includes("mvn -q test")));
      assert.equal(result.contract,null,"unavailable agreed command is neither replaced nor claimed as run");continue;
    }
    assert.ok(result.contract,`${type}: ${JSON.stringify(result)}`);assert.equal(result.source.task,input.task);assert.equal(result.contract.output_language,"ru");assert.equal(result.flags.write,change);assert.deepEqual(result.card.checks,checks);
  }
});
