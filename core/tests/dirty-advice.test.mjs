// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0: user changes before the task are not new scanner findings, but real subsequent additions still are.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {adviceBefore} from "../scripts/lib/engine-diff-advice.mjs";
import {withTempWorkspace,withModelServer,runCompanion,childEnv} from "./helpers.mjs";
import {probeEnv,toolEvents,textEvents} from "./fixtures/typed-progress-probe.mjs";

test("advice baseline prefers exact checkpoints, abstains on unknown dirty content and uses HEAD only for clean files",()=>{
  let reads=0;const readHead=()=>{reads++;return "HEAD";};
  for(const checkpoint of [null,"","human dirty text"])assert.deepEqual(adviceBefore({checkpoint,preDirty:true,readHead}),{text:checkpoint});
  assert.equal(reads,0);assert.equal(adviceBefore({preDirty:true,readHead}),null);assert.equal(reads,0);
  assert.deepEqual(adviceBefore({preDirty:false,readHead}),{text:"HEAD"});assert.equal(reads,1);
});

for(const tracked of [true,false])test(`actual run advice preserves preexisting ${tracked?"dirty tracked":"untracked"} content and finds only new additions`,()=>withTempWorkspace(async stateRoot=>withTempWorkspace(async cwd=>{
  const git=(...args)=>assert.equal(spawnSync("git",args,{cwd,windowsHide:true,stdio:"pipe"}).status,0);
  fs.mkdirSync(path.join(cwd,"tests"));fs.writeFileSync(path.join(cwd,"README.md"),"fixture\n");
  const base="export function serializeState(x) { return { old: x.old }; }\n";
  const pyBase="import sys\n";
  if(tracked){fs.writeFileSync(path.join(cwd,"state.mjs"),base);fs.writeFileSync(path.join(cwd,"tests/test_gui.py"),pyBase);}
  git("init","--initial-branch=main");git("config","user.email","t@local");git("config","user.name","Test");git("add","-A");git("commit","-m","fixture");
  const dirty=base.replace("old: x.old","old: x.old, old_dirty: 1")+"export function priorDirtyExport() { return 1; }\n";
  const pyDirty=pyBase+"sys.modules['old_gui'] = object()\n";
  fs.writeFileSync(path.join(cwd,"state.mjs"),dirty);fs.writeFileSync(path.join(cwd,"tests/test_gui.py"),pyDirty);
  const next=dirty.replace("old_dirty: 1","old_dirty: 1, fresh: 2")+"export function freshNewExport() { return 2; }\n";
  const pyNext=pyDirty+"\nsys.modules['new_gui'] = object()\n";let turn=0;const tools=[];
  await withModelServer(body=>{
    const request=JSON.parse(body);if(!request.tools?.some(t=>t.function.name==="finish"))return textEvents("ok");
    for(const m of request.messages??[])if(m.role==="tool")tools.push(m.name);
    if(turn++===0)return toolEvents([{name:"read_file",args:{path:"state.mjs"}},{name:"read_file",args:{path:"tests/test_gui.py"}}]);
    if(turn===2)return toolEvents([{name:"edit_file",args:{path:"state.mjs",old_string:dirty,new_string:next}},{name:"edit_file",args:{path:"tests/test_gui.py",old_string:pyDirty,new_string:pyNext}}]);
    return toolEvents([{name:"finish",args:{summary:"Added fresh state metadata and a new explicit stub; preserved prior human changes."}}]);
  },async baseUrl=>{
    const r=await runCompanion(["task","--json","--write","--cwd",cwd,"--max-iterations","5","--","Add fresh metadata to state.mjs and an explicit new stub in tests/test_gui.py. Preserve all prior human edits. Do not run tests."],{cwd,env:childEnv(cwd,baseUrl,{...probeEnv,RECKON_ALLOW_ORACLE_UPDATE:"1",CLAUDE_PLUGIN_DATA:stateRoot})});
    assert.equal(r.timedOut,false);const data=JSON.parse(r.stdout),advice=data.engineAdvice;
    assert.equal(fs.readFileSync(path.join(cwd,"state.mjs"),"utf8"),next);assert.equal(fs.readFileSync(path.join(cwd,"tests/test_gui.py"),"utf8"),pyNext);
    assert.deepEqual(advice.filter(a=>a.code==="global-test-stub").map(a=>a.line),[4]);
    assert.deepEqual(advice.filter(a=>a.code==="serializer-key-without-test").map(a=>a.key),["fresh"]);
    assert.ok(advice.some(a=>a.code==="unwired-export"&&a.name==="freshNewExport"));assert.ok(!advice.some(a=>a.name==="priorDirtyExport"));
    // Real installations keep the journal outside the project. Putting it under cwd would make
    // git grep treat its copied code as a caller and conceal the old export-warning regression.
    const storage=stateRoot;
    const logs=fs.readdirSync(storage,{recursive:true}).filter(f=>f.endsWith(".log")).map(f=>fs.readFileSync(path.join(storage,f),"utf8"));
    assert.ok(logs.length>0);assert.ok(!logs.some(log=>log.includes("Unwired export: `priorDirtyExport`")),"legacy HEAD scan must not reintroduce the false finding");
    assert.ok(!tools.includes("run_command"));
  });
})));
