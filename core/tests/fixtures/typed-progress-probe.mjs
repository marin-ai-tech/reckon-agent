// SPDX-License-Identifier: AGPL-3.0-or-later
// Frozen local-provider probe, reusable against an archived baseline engine and the candidate.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { withTempWorkspace, withModelServer, childEnv, RECKON_PLUGIN_ROOT } from "../helpers.mjs";

export const probeEnv={RECKON_PLAN:"0",RECKON_READINESS:"0",RECKON_BRIEF_JUDGE:"0",RECKON_AUTO_VERIFY:"0",RECKON_SAMPLES:"1",RECKON_PLAN_PANEL:"off",RECKON_REVIEW_PANEL:"off",RECKON_JUDGES:"off",RECKON_AUTO_RETRY:"0"};
export const textEvents=text=>[{choices:[{delta:{content:text},finish_reason:"stop"}]}];
export const toolEvents=calls=>[{choices:[{delta:{tool_calls:calls.map((c,i)=>({index:i,id:`c${i}`,type:"function",function:{name:c.name,arguments:JSON.stringify(c.args)}}))},finish_reason:"tool_calls"}]}];

export function typedProgressProbe(companion=path.join(RECKON_PLUGIN_ROOT,"scripts","reckon-companion.mjs")) {
  return withTempWorkspace(async cwd=>{
    fs.writeFileSync(path.join(cwd,"README.md"),"This fixture is a small project for a read-only description.\n");let step=0;
    return withModelServer(body=>{
      const request=JSON.parse(body);
      if(!request.tools?.some(t=>t.function.name==="finish"))return textEvents("ok");
      if(step++===0)return toolEvents([{name:"update_plan",args:{steps:[{description:"Read the project",status:"in_progress"}]}},{name:"read_file",args:{path:"README.md"}}]);
      return toolEvents([{name:"update_plan",args:{steps:[{description:"Read the project",status:"completed"}]}},{name:"finish",args:{summary:"The project is a small local fixture described by README.md."}}]);
    },async(base,seen)=>{
      const result=await new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,[companion,"task","--events","--cwd",cwd,"--max-iterations","5","--","Read README.md and describe this project. Do not change files or run tests."],{cwd,env:childEnv(cwd,base,probeEnv),windowsHide:true});
        let stdout="",stderr="";child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8");child.stdout.on("data",s=>stdout+=s);child.stderr.on("data",s=>stderr+=s);
        const timeout=setTimeout(()=>{child.kill();reject(new Error("typed progress probe timed out"));},120000);
        child.on("error",reject);child.on("close",status=>{clearTimeout(timeout);resolve({status,stdout,stderr});});
      });
      const events=result.stdout.trim().split("\n").filter(Boolean).map(JSON.parse);
      return {status:result.status,events,requests:seen.length,stderr:result.stderr,coverage:events.at(-1)?.coverage};
    });
  });
}
