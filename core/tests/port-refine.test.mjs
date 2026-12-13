// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0: exercise the real MCP-host port, not just the engine's separate MCP entry point.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {withTempWorkspace,withModelServer,childEnv,RECKON_PLUGIN_ROOT,scaled} from "./helpers.mjs";
const card={title:"Описание",kind:"review",risk:"low",result_type:"response",output_language:"ru",context:"Только анализ",what_to_do:["Кратко описать проект по-русски"],acceptance:[{text:"Назначение",verification:"response",expected:"Краткое описание назначения проекта на русском"}],allowed_paths:[],forbidden_paths:[],checks:[],assumptions:[]};
const textEvents=text=>[{choices:[{delta:{content:text},finish_reason:"stop"}]}];
test("port MCP refinement retains human answers and never executes a task",()=>withTempWorkspace(async cwd=>{
  fs.writeFileSync(path.join(cwd,"README.md"),"fixture\n");
  let round=0;const requests=[];
  await withModelServer(body=>{
    requests.push(JSON.parse(body));
    if(round++===0)return textEvents(JSON.stringify({card,questions:[{question:"Какой объём обзора нужен?"}]}));
    return textEvents(JSON.stringify({card,questions:[]}));
  },async(base,seen)=>{
    const server=fileURLToPath(new URL("../port-kit/mcp-server.mjs",import.meta.url));
    const child=spawn(process.execPath,[server],{cwd,env:childEnv(cwd,base,{RECKON_COMPANION_ROOT:RECKON_PLUGIN_ROOT}),windowsHide:true});
    let buffer="",id=0;const pending=new Map();
    child.stdout.setEncoding("utf8");child.stdout.on("data",chunk=>{
      buffer+=chunk;let nl;while((nl=buffer.indexOf("\n"))>=0){const line=buffer.slice(0,nl);buffer=buffer.slice(nl+1);if(!line.trim())continue;const msg=JSON.parse(line),wait=pending.get(msg.id);if(wait){clearTimeout(wait.timer);pending.delete(msg.id);wait.resolve(msg);}}
    });
    child.stderr.resume();
    const call=(method,params)=>new Promise((resolve,reject)=>{
      const current=++id,timer=setTimeout(()=>{pending.delete(current);reject(new Error("port MCP reply timed out"));},scaled(120000));
      pending.set(current,{resolve,reject,timer});child.stdin.write(JSON.stringify({jsonrpc:"2.0",id:current,method,params})+"\n");
    });
    try {
      const catalog=await call("tools/list",{});assert.ok(catalog.result.tools.some(t=>t.name==="reckon_refine"));
      for(const invalid of [{task:""},{task:"x",answers:"wrong"},{task:"x",answers:[{question:"q"}]},{task:"x",workspace:"relative"}]){
        const result=await call("tools/call",{name:"reckon_refine",arguments:invalid});assert.equal(result.result?.isError,true);assert.equal(seen.length,0);
      }
      const rough="Опиши проект без изменений";
      const one=await call("tools/call",{name:"reckon_refine",arguments:{workspace:cwd,task:rough,model:"flash"}});
      assert.equal(one.result?.isError,false,JSON.stringify(one));assert.equal(one.result.structuredContent?.status,"questions");
      const answers=[{question:one.result.structuredContent.questions[0].question,answer:"Краткий русский ответ, без изменений"}];
      const two=await call("tools/call",{name:"reckon_refine",arguments:{workspace:cwd,task:rough,model:"flash",answers}});
      const data=two.result?.structuredContent;assert.equal(data?.status,"ready",JSON.stringify(two));assert.equal(data.round,2);
      assert.deepEqual(data.source.answers,answers);assert.equal(data.contract.output_language,"ru");assert.equal(data.flags.write,false);assert.equal(data.flags.until,null);
      assert.deepEqual(JSON.parse(two.result.content[0].text),data);assert.equal(seen.length,2);
      assert.ok(requests.every(r=>r.model==="deepseek-v4-flash"&&!r.tools));
      assert.ok(JSON.stringify(requests[1]).includes("Краткий русский ответ, без изменений"));
      assert.deepEqual(fs.readdirSync(cwd).sort(),["README.md"]);assert.equal(fs.readFileSync(path.join(cwd,"README.md"),"utf8"),"fixture\n");
    } finally {for(const p of pending.values())clearTimeout(p.timer);child.kill();}
  });
}));
