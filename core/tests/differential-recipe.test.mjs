// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {readDifferentialRecipe,validateDifferentialRecipe,runDifferentialRecipe} from "../scripts/lib/differential-recipe.mjs";
import {withTempWorkspace,runCompanion,childEnv} from "./helpers.mjs";

function setup(cwd,kind="equal") {
  const script=path.join(cwd,"serializer.mjs");
  fs.writeFileSync(script,`import fs from 'node:fs';let input='';for await(const part of process.stdin)input+=part;const s=JSON.parse(input);fs.appendFileSync('calls.log',process.argv[2]+'\\n');
    const state={value:s.input.value+(process.argv[2]==='right'&&${JSON.stringify(kind)}==='different'?1:0),items:process.argv[2]==='left'?[2,1]:[1,2],stamp:process.argv[2]};
    if(${JSON.stringify(kind)}==='missing'){console.log('{}');}else if(${JSON.stringify(kind)}==='fail'){process.exitCode=7;}else if(${JSON.stringify(kind)}==='wait'){setInterval(()=>{},1000);}else {console.log(JSON.stringify({v:1,serializer:s.serializer,stimulus:s.id,seed:s.seed,full_state:${JSON.stringify(kind)}!=='partial',state}));}`);
  return {v:1,project:"synthetic-plumbing-control",serializer:"fixture-full-state-v1",backends:{left:[process.execPath,script,"left"],right:[process.execPath,script,"right"]},stimuli:[{id:"first",seed:7,input:{value:4}},{id:"second",seed:19,input:{value:9}}],compare_paths:[""],normalization:{ignore_paths:["/stamp"],sort_arrays:["/items"]},timeout_ms:10_000};
}
test("differential readiness is opt-in and synthetic controls cannot close the second real-project prerequisite",()=>withTempWorkspace(async cwd=>{
  const recipe=setup(cwd),result=await runDifferentialRecipe({workspace:cwd,recipe});
  assert.equal(result.status,"ready-not-run");assert.equal(result.readiness,"field-prerequisite-open");assert.equal(result.fieldVerified,false);assert.equal(fs.existsSync(path.join(cwd,"calls.log")),false);
  const file=path.join(cwd,"recipe.json");fs.writeFileSync(file,JSON.stringify(recipe));
  assert.deepEqual(readDifferentialRecipe(cwd,"recipe.json"),recipe);
  const cli=await runCompanion(["differential","--cwd",cwd,"--recipe","recipe.json","--json"],{cwd,env:childEnv(cwd,"http://127.0.0.1:1",{RECKON_API_KEY:""})});
  assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).status,"ready-not-run");assert.equal(fs.existsSync(path.join(cwd,"calls.log")),false);
}));
test("differential actual exit0 backends compare full normalized serialized states and preserve frozen seeds",()=>withTempWorkspace(async cwd=>{
  const recipe=setup(cwd),before=JSON.stringify(recipe);const result=await runDifferentialRecipe({workspace:cwd,recipe,execute:true});
  assert.equal(result.status,"equal");assert.equal(result.results.length,2);assert.equal(JSON.stringify(recipe),before);
  assert.deepEqual(result.results.map(row=>row.seed),[7,19]);
  for(const row of result.results){assert.equal(row.backends.left.exit_code,0);assert.equal(row.backends.right.exit_code,0);assert.equal(row.backends.left.state_sha256,row.backends.right.state_sha256);}
  assert.equal(result.fieldVerified,false);assert.equal(result.readiness,"field-prerequisite-open");
}));
test("differential two passing commands with different state report stimulus and actual differing paths",()=>withTempWorkspace(async cwd=>{
  const recipe=setup(cwd,"different"),file=path.join(cwd,"recipe.json");fs.writeFileSync(file,JSON.stringify(recipe));
  const cli=await runCompanion(["differential","--recipe","recipe.json","--run","--json"],{cwd,env:childEnv(cwd,"http://127.0.0.1:1",{RECKON_API_KEY:""})});
  assert.equal(cli.status,1,cli.stderr);const result=JSON.parse(cli.stdout);assert.equal(result.status,"state-mismatch");
  assert.deepEqual(result.results[0].differences,["/value"]);assert.equal(result.results[0].stimulus,"first");
  assert.equal(result.results[0].backends.left.exit_code,0);assert.equal(result.results[0].backends.right.exit_code,0);
}));
test("differential missing serializers, unavailable backend and real nonzero exits stay inconclusive",()=>withTempWorkspace(async cwd=>{
  for(const kind of ["missing","partial","fail"]){const recipe=setup(cwd,kind),result=await runDifferentialRecipe({workspace:cwd,recipe,execute:true});assert.equal(result.status,"inconclusive");assert.equal(result.results[0].backends.left.exit_code,kind==="fail"?7:0);assert.equal(result.results[0].backends.left.status,kind==="fail"?"failed":"inconclusive");}
  const recipe=setup(cwd);recipe.backends.left=[path.join(cwd,"absent-native-backend")];
  const result=await runDifferentialRecipe({workspace:cwd,recipe,execute:true});assert.equal(result.status,"inconclusive");assert.equal(result.results[0].backends.left.reason,"backend-unavailable");
}));
test("differential global deadline and cancellation stop dispatch; incomplete work never equals",()=>withTempWorkspace(async cwd=>{
  const recipe=setup(cwd,"wait");recipe.timeout_ms=500;
  const timed=await runDifferentialRecipe({workspace:cwd,recipe,execute:true});assert.equal(timed.status,"inconclusive");assert.equal(timed.results[0].backends.left.reason,"deadline");assert.equal(timed.results[0].backends.right.status,"not-run");
  const cancelled=await runDifferentialRecipe({workspace:cwd,recipe,execute:true,signal:AbortSignal.abort()});assert.equal(cancelled.status,"inconclusive");assert.ok(cancelled.results.every(row=>row.backends.left.status==="not-run"&&row.backends.right.status==="not-run"));
}));
test("differential validates full-state scope, serializers, stimuli, normalization and bounds before execution",()=>withTempWorkspace(async cwd=>{
  const recipe=setup(cwd);
  for(const patch of [{serializer:""},{compare_paths:["/subset"]},{stimuli:[]},{stimuli:[recipe.stimuli[0],recipe.stimuli[0]]},{timeout_ms:0},{normalization:{ignore_paths:["/__proto__/x"],sort_arrays:[]}},{backends:{left:["--exec"],right:["node"]}},{unknown:"authority"}])assert.throws(()=>validateDifferentialRecipe({...recipe,...patch}));
  const deep={};let cursor=deep;for(let i=0;i<30;i++){cursor.next={};cursor=cursor.next;}
  assert.throws(()=>validateDifferentialRecipe({...recipe,stimuli:[{id:"deep",seed:1,input:deep}]}),/structure/);
}));
