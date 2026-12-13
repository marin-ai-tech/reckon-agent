// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { withTempWorkspace, withModelServer, childEnv, runCompanion, scaled } from "./helpers.mjs";
import { lintCard } from "../scripts/lib/task-card.mjs";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import { refineInTerminal } from "../scripts/lib/refine-terminal.mjs";
import { runMcpServer } from "../scripts/lib/mcp-server.mjs";

const facts={gate:null,scripts:{},tree:[],paths:[],directives:{allowed:[],forbidden:[],targeted:[],contested:[]}};
const card={title:"Описание проекта",kind:"review",risk:"low",result_type:"response",output_language:"ru",context:"Только анализ",what_to_do:["Дать краткое описание по-русски"],acceptance:[{text:"Назначение",verification:"response",expected:"Описание назначения проекта на русском языке"}],allowed_paths:[],forbidden_paths:[],checks:[],assumptions:[]};
const lint=command=>({ ...card,result_type:"change",allowed_paths:["src/"],acceptance:[{text:"check",command}] });

test("contextual PATH is unknown rather than root-PATH missing, but a bare missing program remains blocking",()=>{
  const options={env:{PATH:"",PATHEXT:".CMD"},platform:"win32"};
  for(const command of ['set PATH=C:\\tool;%PATH% && private_tool --check', 'export PATH=/tool:$PATH; private_tool --check', '$env:PATH="C:/tool"; private_tool --check', 'PATH=/tool private_tool --check', 'source env.sh; private_tool --check', 'call "setup tools.cmd" && private_tool --check'])
    assert.deepEqual(lintCard(lint(command),"",facts,options).filter(f=>f.code==="command-not-runnable"),[],command);
  assert.equal(lintCard(lint("private_tool --check"),"",facts,options).filter(f=>f.code==="command-not-runnable").length,1);
  assert.equal(lintCard(lint("echo PATH=/tool && private_tool --check"),"",facts,options).filter(f=>f.code==="command-not-runnable").length,1);
});

test("selected package and cd scripts resolve against contained metadata without execution",()=>withTempWorkspace(async root=>{
  fs.mkdirSync(path.join(root,"packages","web"),{recursive:true});fs.writeFileSync(path.join(root,"packages","web","package.json"),JSON.stringify({scripts:{check:"MUST NEVER RUN"}}));
  const options={env:{PATH:""},workspaceRoot:root};
  for(const prefix of ['npm --prefix packages/web run','npm -w packages/web run','pnpm --dir packages/web run','yarn --cwd packages/web run','yarn workspace packages/web run','cd packages/web && npm run']){
    assert.deepEqual(lintCard(lint(`${prefix} check`),"",facts,options).filter(f=>f.code==="command-not-runnable"),[],prefix);
    assert.equal(lintCard(lint(`${prefix} missing`),"",facts,options).filter(f=>f.code==="command-not-runnable").length,1,prefix);
  }
  for(const command of ['npm --workspace selected-name run check','npm --prefix ../outside run check','yarn workspace selected-name run check','npm --workspaces run check','pnpm -r run check','pnpm --filter=web run check','yarn workspaces foreach run check'])
    assert.deepEqual(lintCard(lint(command),"",facts,options).filter(f=>f.code==="command-not-runnable"),[]);
  assert.equal(fs.readFileSync(path.join(root,"packages","web","package.json"),"utf8").includes("MUST NEVER RUN"),true);
  fs.writeFileSync(path.join(root,"packages","web","probe.cmd"),"MUST NEVER RUN");
  assert.deepEqual(lintCard(lint("cd packages/web && ./probe.cmd"),"",facts,options).filter(f=>f.code==="command-not-runnable"),[]);
}));

test("third facts filter answers only known present build tool, keeping ambiguity and future choices",async()=>{
  for(const question of ["Which build tool does this project use?","Какая система сборки используется в проекте?"]){
    const result=await runRefine({task:"Опиши проект по-русски",facts:{...facts,tree:["pom.xml"]},ask:async()=>JSON.stringify({card,questions:[{question}]})});
    assert.equal(result.status,"ready");assert.equal(result.stats.questions_dropped_by_facts,1);assert.ok(result.assumptions.includes("Known: the project build tool is Maven"));assert.equal(result.contract.output_language,"ru");
  }
  for(const [question,tree] of [["Which build tool does this project use?",[]],["Which build tool does this project use?",["pom.xml","build.gradle"]],["Should we choose Maven or Gradle?",["pom.xml"]]]){
    const result=await runRefine({task:"Подготовь предложение о переносе сборки на другой инструмент",facts:{...facts,tree},ask:async()=>JSON.stringify({card,questions:[{question}]})});
    assert.equal(result.status,"questions");assert.equal(result.stats.questions_dropped_by_facts,0);
  }
});

test("terminal refinement: two rounds maximum, explicit Run, and cancellation/blocked/noninteractive controls",async()=>{
  for(const mode of ["run","cancel","eof","blocked","noninteractive"]){
    const calls=[],shown=[];const answers=[mode==="eof"?null:"По-русски",["run","blocked"].includes(mode)?"Run":"yes"];
    const run=()=>refineInTerminal({task:"описание",interactive:mode!=="noninteractive",ask:async()=>answers.shift(),show:r=>shown.push(r),
      compute:async a=>{calls.push(a);return a?{status:"ready",flags:{write:false},findings:mode==="blocked"?[{severity:"blocking"}]:[],text:"Полная карточка",source:{task:"описание",answers:a}}:{status:"questions",questions:[{question:"Язык?"}]};}});
    if(mode==="noninteractive") {await assert.rejects(run,/interactive terminal/);assert.equal(calls.length,0);continue;}
    const result=await run();assert.equal(Boolean(result),mode==="run");assert.ok(calls.length<=2);
    if(mode==="run"){assert.deepEqual(result.source.answers,[{question:"Язык?",answer:"По-русски"}]);assert.equal(shown[0].text,"Полная карточка");}
  }
});

test("MCP refinement returns structured shared-service data and never calls task/review",async()=>{
  let dispatched=0;const calls=[],chunks=[];
  const frames=[{id:1,method:"initialize",params:{protocolVersion:"2025-06-18"}},
    {id:2,method:"tools/call",params:{name:"reckon_refine",arguments:{task:"Опиши проект",cwd:process.cwd()}}},
    {id:3,method:"tools/call",params:{name:"reckon_refine",arguments:{task:"Опиши проект",cwd:process.cwd(),answers:[{question:"Язык?",answer:"Русский"}]}}},
    {id:4,method:"tools/call",params:{name:"reckon_refine",arguments:{task:"x",cwd:"relative"}}}];
  await runMcpServer({executeTaskRun:async()=>{dispatched++;},executeReviewRun:async()=>{dispatched++;},computeRefine:async(options,positionals)=>{
    calls.push({options,positionals});return {status:options.answers?"ready":"questions",round:options.answers?2:1,source:{task:positionals[0],answers:options.answers?JSON.parse(options.answers):[]},text:"Полная карточка"};
  }},{stdin:Readable.from(frames.map(f=>JSON.stringify({jsonrpc:"2.0",...f})+"\n")),stdout:new Writable({write(c,e,cb){chunks.push(c.toString());cb();}})});
  const results=chunks.join("").trim().split("\n").map(JSON.parse);
  assert.equal(dispatched,0);assert.equal(calls.length,2);
  assert.deepEqual(results.find(r=>r.id===3).result.structuredContent.source.answers,[{question:"Язык?",answer:"Русский"}]);
  assert.equal(results.find(r=>r.id===4).error.code,-32602);
});

test("actual CLI noninteractive task --refine refuses before any provider call",()=>withTempWorkspace(async cwd=>{
  await withModelServer(()=>({status:400,body:{error:{code:"unexpected_noninteractive_request"}}}),async(base,seen)=>{
    const result=await runCompanion(["task","--refine","--cwd",cwd,"--","Опиши проект"],{cwd,env:childEnv(cwd,base),timeout:scaled(15000)});
    assert.equal(seen.length,0,"noninteractive refinement must never contact a provider");assert.equal(result.status,1);assert.match(result.stderr,/Refinement requires an interactive terminal/);
  });
}));

test("actual CLI round two retains human language, response-only authority and no unrelated commands",()=>withTempWorkspace(async cwd=>{
  const answers=[{question:"На каком языке?",answer:"Русский"}];
  await withModelServer(body=>{assert.ok(body.includes("Русский"));return [{choices:[{delta:{content:JSON.stringify({card,questions:[]})},finish_reason:"stop"}]}];},async(base,seen)=>{
    const result=await runCompanion(["refine","--json","--cwd",cwd,"--answers",JSON.stringify(answers),"--","Опиши проект"],{cwd,env:childEnv(cwd,base)});
    assert.equal(result.status,0,result.stderr);const data=JSON.parse(result.stdout);assert.equal(data.flags.write,false);assert.equal(data.flags.until,null);assert.deepEqual(data.source.answers,answers);assert.equal(data.contract.output_language,"ru");assert.equal(seen.length,1);
  });
}));
