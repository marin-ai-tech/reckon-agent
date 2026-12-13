// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0: Run (read-only) must not dispatch with an earlier --write grant still enabled.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {refinedWritePermission} from "../scripts/lib/refine-terminal.mjs";

test("confirmed terminal card narrows optional write authority and preserves explicit read-only",()=>{
  const options={write:true,until:"explicit check",forbidden:["private/"]};const saved=structuredClone(options);
  assert.equal(refinedWritePermission(options,{flags:{write:false}}),false);
  assert.equal(refinedWritePermission({write:false},{flags:{write:true}}),true);
  assert.equal(refinedWritePermission({"read-only":true},{flags:{write:false}}),false);
  assert.throws(()=>refinedWritePermission({"read-only":true},{flags:{write:true}}),/conflicts with --read-only; no task started/);
  assert.equal(refinedWritePermission(options,{flags:{}}),false);assert.equal(refinedWritePermission(options,{flags:{write:"false"}}),false);
  assert.deepEqual(options,saved);
});

test("actual CLI derives write from the confirmed terminal permission",()=>{
  const source=fs.readFileSync(new URL("../scripts/reckon-companion.mjs",import.meta.url),"utf8");
  const body=source.slice(source.indexOf("async function handleTaskBody"),source.indexOf("const resumeLast =",source.indexOf("async function handleTaskBody")));
  assert.match(body,/options\.write = refinedWritePermission\(options, refined\);/);
});
