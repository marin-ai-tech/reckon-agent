// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0: the canonical created-set guard exposed a segment-only Qt scan. Pin the real continuation boundary.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {_internals} from "../scripts/lib/agent.mjs";
import {createCheckpointStore} from "../scripts/lib/checkpoint.mjs";
import {withTempWorkspace} from "./helpers.mjs";
const context=(workspaceRoot,checkpoints=createCheckpointStore(),chainTouchedFiles=[])=>({workspaceRoot,write:true,touchedFiles:new Set(),createdFiles:new Set(),checkpoints,chainTouchedFiles});
const edit=async ctx=>{const out=await _internals.dispatchTool("write_file",JSON.stringify({path:"ordinary.py",content:"import os\n"}),ctx);assert.equal(out.error,undefined,JSON.stringify(out));return out;};

test("desktop guidance follows cumulative changes and is delivered once across segments",()=>withTempWorkspace(async root=>{
  fs.writeFileSync(path.join(root,"gui.py"),"import pystray\n");
  const checkpoints=createCheckpointStore();
  const prior=context(root,checkpoints,["gui.py"]);const first=await edit(prior);assert.match(first.note,/Desktop checklist/);
  const next=context(root,checkpoints,["gui.py"]);const again=await edit(next);assert.ok(!again.note?.includes("Desktop checklist"));
  const newRun=context(root,createCheckpointStore(),["gui.py"]);assert.match((await edit(newRun)).note,/Desktop checklist/);
  assert.ok(!Object.hasOwn(checkpoints,"desktopChecklistDelivered"),"delivery receipt is not persistent state");
}));

test("desktop guidance excludes ambient untracked files, outside links and over-cap paths",()=>withTempWorkspace(async outside=>withTempWorkspace(async root=>{
  assert.equal(spawnSync("git",["init","--initial-branch=main"],{cwd:root,windowsHide:true,stdio:"pipe"}).status,0);
  fs.writeFileSync(path.join(root,"ambient.py"),"import pystray\n");
  assert.ok(!(await edit(context(root))).note?.includes("Desktop checklist"));
  fs.writeFileSync(path.join(outside,"external.py"),"import pystray\n");fs.symlinkSync(outside,path.join(root,"linked"),"junction");
  assert.ok(!(await edit(context(root,createCheckpointStore(),["linked/external.py"]))).note?.includes("Desktop checklist"));
  const capped=Array.from({length:500},(_,i)=>`absent${i}.py`);capped.push("ambient.py");
  assert.ok(!(await edit(context(root,createCheckpointStore(),capped))).note?.includes("Desktop checklist"));
  assert.match((await edit(context(root,createCheckpointStore(),["ambient.py"]))).note,/Desktop checklist/);
})));
