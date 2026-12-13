// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {prepareReviewReproduction} from "../scripts/lib/review-repro.mjs";
import {withTempWorkspace,withModelServer,runCompanion,childEnv} from "./helpers.mjs";

const git=(cwd,...args)=>{const r=spawnSync("git",args,{cwd,encoding:"utf8",windowsHide:true});assert.equal(r.status,0,r.stderr);return r.stdout;};
const image="fixture/repro@sha256:"+"a".repeat(64),imageId="sha256:"+"b".repeat(64),cid="c".repeat(64);
const config={RECKON_REVIEW_REPRO:"1",RECKON_REPRO_IMAGE:image,RECKON_REPRO_COMMAND:'["node","repro.js"]',RECKON_API_KEY:"test-repro-key-secret-98172",UNRELATED_SECRET_TOKEN:"never-forward"};
function seed(cwd){fs.writeFileSync(path.join(cwd,"repro.js"),"process.exit(1);\n");git(cwd,"init","-q");git(cwd,"-c","user.name=Fixture","-c","user.email=fixture@local","add","repro.js");git(cwd,"-c","user.name=Fixture","-c","user.email=fixture@local","commit","-qm","seed");}
function instrument({onCreate=()=>{},exitCode=1,unavailable=false,missingImage=false,runReason=null,cleanupFail=false}={}) {
  const calls=[];
  const adapter=async(args,options)=>{
    calls.push({args:[...args],env:options.env});
    assert.equal(options.env.RECKON_API_KEY,undefined);assert.equal(options.env.UNRELATED_SECRET_TOKEN,undefined);
    if(args[0]==="version")return {status:unavailable?1:0,stdout:"28",stderr:""};
    if(args[0]==="image")return {status:missingImage?1:0,stdout:JSON.stringify({Id:imageId,RepoDigests:[image]}),stderr:""};
    if(args[0]==="create"){await onCreate(args);return {status:0,stdout:cid+"\n",stderr:""};}
    if(args[0]==="start")return {status:exitCode,reason:runReason,stdout:"observed fixture output "+config.RECKON_API_KEY,stderr:""};
    if(args[0]==="inspect")return {status:0,stdout:JSON.stringify({Running:false,Status:"exited",ExitCode:exitCode,OOMKilled:false}),stderr:""};
    if(args[0]==="ps")return {status:0,stdout:cleanupFail?cid:"",stderr:""};
    if(args[0]==="rm")return {status:cleanupFail?1:0,stdout:"",stderr:""};
    throw new Error("Unexpected Docker orchestration call");
  };return {adapter,calls};
}
test("repro opt-in, risk and missing sandbox/image never execute a project command on the host",()=>withTempWorkspace(async cwd=>{
  seed(cwd);let calls=0;const forbidden=async()=>{calls++;throw new Error("must not be called");};
  assert.equal((await prepareReviewReproduction({workspace:cwd,env:{},adapter:forbidden}))===null,true);
  for(const value of ['["rm","-rf","."]','["node","-e","process.exit()"]','["node","../outside.js"]','["bash","repro.sh"]','["node","repro.js;echo no"]']) {
    const s=await prepareReviewReproduction({workspace:cwd,env:{...config,RECKON_REPRO_COMMAND:value},adapter:forbidden});assert.equal((await s.run()).reason,"risk-rejected");await s.close();
  }
  assert.equal(calls,0);
  for(const options of [{unavailable:true},{missingImage:true}]){
    const p=instrument(options),s=await prepareReviewReproduction({workspace:cwd,target:{mode:"working-tree"},env:config,adapter:p.adapter});
    const result=await s.run();assert.equal(result.status,"not-run");assert.equal(result.proves_finding,false);assert.equal(p.calls.some(call=>call.args[0]==="create"),false);await s.close();
  }
}));
test("repro materializes dirty/new reviewed bytes, mounts only contained source read-only, preserves index and removes owned worktree",()=>withTempWorkspace(async cwd=>{
  seed(cwd);fs.writeFileSync(path.join(cwd,"repro.js"),"process.exit(2); // dirty reviewed source\n");fs.writeFileSync(path.join(cwd,"new.txt"),"new reviewed input\n");fs.writeFileSync(path.join(cwd,".env"),config.RECKON_API_KEY);
  const index=fs.readFileSync(path.join(cwd,".git","index")),source=fs.readFileSync(path.join(cwd,"repro.js"));let mounted;
  const p=instrument({onCreate:args=>{
    const mount=args[args.indexOf("--mount")+1];mounted=/src=(.*),dst=/.exec(mount)[1];
    assert.equal(fs.readFileSync(path.join(mounted,"repro.js"),"utf8"),source.toString("utf8"));assert.equal(fs.readFileSync(path.join(mounted,"new.txt"),"utf8"),"new reviewed input\n");
    assert.equal(fs.existsSync(path.join(mounted,".git")),false);assert.equal(fs.existsSync(path.join(mounted,".env")),false);
    for(const flag of ["--rm","--pull=never","--network=none","--read-only","--user=65534:65534","--cap-drop=ALL","--security-opt=no-new-privileges","--memory=256m","--pids-limit=64"])assert.ok(args.includes(flag),flag);
    assert.match(mount,/,readonly$/);assert.equal(args[args.indexOf("--entrypoint")+1],"timeout");assert.equal(args.includes(imageId),true);assert.equal(args.some(arg=>arg.includes("docker.sock")),false);
  }});
  const s=await prepareReviewReproduction({workspace:cwd,target:{mode:"working-tree"},env:config,adapter:p.adapter});
  try{s.bindContext("exact static review input");const result=await s.run();assert.equal(result.status,"observed");assert.equal(result.exit_code,1);assert.equal(result.proves_finding,false);assert.match(result.snapshot_sha256,/^[a-f0-9]{64}$/);assert.equal(result.container_cleaned,true);assert.ok(!result.stdout.includes(config.RECKON_API_KEY));}
  finally{await s.close();}
  assert.equal(fs.existsSync(mounted),false);assert.deepEqual(fs.readFileSync(path.join(cwd,".git","index")),index);assert.deepEqual(fs.readFileSync(path.join(cwd,"repro.js")),source);
  assert.equal(git(cwd,"worktree","list","--porcelain").match(/^worktree /gm).length,1);
  assert.deepEqual(p.calls.filter(call=>call.args[0]==="rm").map(call=>call.args),[["rm","--force","--volumes",cid]]);
}));
test("repro branch uses committed HEAD, changed review inputs and materialized tampering refuse before create",()=>withTempWorkspace(async cwd=>{
  seed(cwd);fs.writeFileSync(path.join(cwd,"repro.js"),"unreviewed working-tree edit");let copied;
  const branch=instrument({onCreate:args=>{copied=/src=(.*),dst=/.exec(args[args.indexOf("--mount")+1])[1];assert.equal(fs.readFileSync(path.join(copied,"repro.js"),"utf8"),"process.exit(1);\n");}});
  const b=await prepareReviewReproduction({workspace:cwd,target:{mode:"branch"},env:config,adapter:branch.adapter});try{b.bindContext("committed branch diff");assert.equal((await b.run()).status,"observed");}finally{await b.close();}
  const p=instrument(),s=await prepareReviewReproduction({workspace:cwd,target:{mode:"working-tree"},env:config,adapter:p.adapter});
  try{fs.writeFileSync(path.join(cwd,"repro.js"),"changed while context was read");s.bindContext("later input");assert.equal((await s.run()).reason,"snapshot-changed-during-review");assert.equal(p.calls.some(call=>call.args[0]==="create"),false);}finally{await s.close();}
  const tamper=instrument(),t=await prepareReviewReproduction({workspace:cwd,target:{mode:"working-tree"},env:config,adapter:tamper.adapter});
  try{
    t.bindContext("unchanged reviewed input");const checkout=git(cwd,"worktree","list","--porcelain").split("\n").find(line=>line.startsWith("worktree ")&&line.includes("reckon-review-repro-"));
    assert.ok(checkout);const snapshot=path.join(path.dirname(checkout.slice(9)),"source","repro.js");fs.writeFileSync(snapshot,"tampered disposable source");
    assert.equal((await t.run()).reason,"snapshot-changed");assert.equal(tamper.calls.some(call=>call.args[0]==="create"),false);
  }finally{await t.close();}
}));
test("repro rejects links, secret-bound source and oversized snapshots; no project repro process is run",()=>withTempWorkspace(async cwd=>{
  seed(cwd);const cases=[()=>fs.writeFileSync(path.join(cwd,"source-token.txt"),"key="+config.RECKON_API_KEY),()=>fs.writeFileSync(path.join(cwd,"large.txt"),"a".repeat(262145)),()=>{if(process.platform==="win32"){fs.mkdirSync(path.join(cwd,"real-dir"));fs.writeFileSync(path.join(cwd,"real-dir","a.txt"),"source");fs.symlinkSync(path.join(cwd,"real-dir"),path.join(cwd,"link.txt"),"junction");}else fs.symlinkSync(path.join(cwd,"repro.js"),path.join(cwd,"link.txt"),"file");}];
  for(let i=0;i<cases.length;i++){
    cases[i]();const p=instrument(),s=await prepareReviewReproduction({workspace:cwd,target:{mode:"working-tree"},env:config,adapter:p.adapter});
    try{const result=await s.run();assert.equal(result.status,"not-run");assert.equal(result.reason,"snapshot-unavailable");assert.equal(p.calls.some(call=>call.args[0]==="create"),false);}finally{await s.close();}
    fs.unlinkSync(path.join(cwd,i===0?"source-token.txt":i===1?"large.txt":"link.txt"));
  }
}));
test("repro timeout/cancel/unknown completion stay inconclusive and remove only the owned container",()=>withTempWorkspace(async cwd=>{
  seed(cwd);
  for(const options of [{exitCode:137},{runReason:"cancelled"},{runReason:"timeout"}]){
    const p=instrument(options),s=await prepareReviewReproduction({workspace:cwd,target:{mode:"working-tree"},env:config,adapter:p.adapter});
    try{s.bindContext("review");const result=await s.run();assert.equal(result.status,"inconclusive");assert.equal(result.proves_finding,false);assert.equal(result.container_cleaned,true);}finally{await s.close();}
    assert.deepEqual(p.calls.filter(call=>call.args[0]==="rm").map(call=>call.args.at(-1)),[cid]);
  }
}));
test("actual review CLI missing pinned sandbox reports not-run without changing review findings or dispatching repro code",()=>withTempWorkspace(async cwd=>{
  seed(cwd);fs.writeFileSync(path.join(cwd,"repro.js"),"throw new Error('not executed on host');\n");
  await withModelServer(()=>[{choices:[{delta:{content:"Статический обзор: необходима проверка вызывающей стороны."},finish_reason:"stop"}]}],async(base,seen)=>{
    const r=await runCompanion(["review","--scope","working-tree","--json"],{cwd,env:childEnv(cwd,base,{RECKON_LANGUAGE:"ru",RECKON_REVIEW_REPRO:"1",RECKON_REPRO_IMAGE:"not-pinned",RECKON_REPRO_COMMAND:config.RECKON_REPRO_COMMAND})});
    assert.equal(r.status,0,r.stderr);const payload=JSON.parse(r.stdout);assert.ok(payload.reproduction,"the actual review must record the optional sandbox refusal");assert.equal(payload.reproduction.status,"not-run");assert.equal(payload.reproduction.reason,"sandbox-unavailable");assert.equal(payload.reproduction.proves_finding,false);assert.equal(seen.length,1);
    assert.match(payload.reckon.stdout,/Статический обзор/);assert.equal(git(cwd,"worktree","list","--porcelain").match(/^worktree /gm).length,1);
  });
}));

test("repro interrupted create cleans its exact random name; AutoRemove absence is confirmed without swallowing daemon failures",()=>withTempWorkspace(async cwd=>{
  seed(cwd);const calls=[];const p=instrument();
  const adapter=async(args,options)=>{calls.push(args);if(args[0]==="create")return {status:null,reason:"cancelled",stdout:"",stderr:""};if(args[0]==="rm")return {status:1,stdout:"",stderr:"already removed"};if(args[0]==="ps")return {status:0,stdout:"",stderr:""};return p.adapter(args,options);};
  const session=await prepareReviewReproduction({workspace:cwd,target:{mode:"working-tree"},env:config,adapter});
  try{session.bindContext("review");assert.equal((await session.run()).reason,"cancelled");}finally{await session.close();}
  const name=calls.find(args=>args[0]==="create")[calls.find(args=>args[0]==="create").indexOf("--name")+1];
  assert.deepEqual(calls.find(args=>args[0]==="rm"),["rm","--force","--volumes",name]);assert.deepEqual(calls.find(args=>args[0]==="ps"),["ps","--all","--quiet","--filter",`name=^/${name}$`]);
  assert.equal(git(cwd,"worktree","list","--porcelain").match(/^worktree /gm).length,1);
}));
