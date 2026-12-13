// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { desktopChecklist, globalTestStubs, serializerKeyGaps, unwiredExports, removalOracleConflicts, sourceMask } from "../scripts/lib/engine-diff-advice.mjs";

test("desktop checklist follows changed Python imports, never ambient repository contents",()=>{
  for(const source of ["from PySide6.QtWidgets import QApplication", "import pystray"]){
    const found=desktopChecklist([{file:"gui.py",before:"",after:source}]);
    for(const term of ["Desktop checklist", "quitOnLastWindowClosed", "sys.exit", "QThread.run", "try/except"])assert.ok(found.includes(term));
    assert.equal(desktopChecklist([{file:"gui.py",before:source,after:source}]),"");
  }
  for(const source of ["# import PySide6", 'text="import PySide6"', 'doc="""\nimport pystray\n"""',"import os"])
    assert.equal(desktopChecklist([{file:"gui.py",before:"",after:source}]),"");
  assert.equal(desktopChecklist([{file:"notes.md",before:"",after:"import PySide6"}]),"");
});

test("global test stubs: real net additions, including import-time conditionals, with scope/string controls",()=>{
  const base="sys.modules['old'] = fake\n";
  const source=base+`sys.modules['new'] = other\nif missing:\n    sys.modules['optional'] = fake\n`;
  const rows=globalTestStubs([{file:"tests/test_gui.py",before:base,after:source}]);
  assert.deepEqual(rows.map(r=>r.line),[2,4]);assert.ok(rows[0].text.includes("WARN global test stub"));
  const controls=`# sys.modules['comment'] = fake\ntext="sys.modules['string'] = fake"\ntext='''\nsys.modules['doc'] = fake\n'''\ndef fixture():\n    sys.modules['fixture'] = fake\nwith patch.dict(sys.modules):\n    sys.modules['with'] = fake\nclass Suite:\n    sys.modules['class'] = fake\n`;
  assert.deepEqual(globalTestStubs([{file:"test_gui.py",before:"",after:controls}]),[]);
  assert.deepEqual(globalTestStubs([{file:"app.py",before:"",after:source}]),[]);
  assert.deepEqual(globalTestStubs([{file:"test_gui.py",before:source,after:source}]),[]);
  assert.equal(sourceMask('"😀"; const next=1;').code.indexOf("next"), '"😀"; const next=1;'.indexOf("next"));
});

test("serializer keys follow nearest function context and net key identity",()=>{
  const before=`export function serializeState(x) { return { old: x.old }; }\nfunction unrelated() { return { old: 1 }; }`;
  const after=`export function serializeState(x) { return { old: x.old, "added": x.added }; }\nfunction unrelated() { return { old: 1, other: 2 }; }`;
  const files=[{file:"state.mjs",before,after}];
  const rows=serializerKeyGaps(files);assert.deepEqual(rows.map(r=>[r.function,r.key]),[["serializeState","added"]]);
  assert.ok(rows[0].text.includes("WARN serializer key without test"));
  assert.deepEqual(serializerKeyGaps([...files,{file:"tests/state.test.mjs",before:"",after:"assert.equal(serializeState(x).added, 2)"}]),[]);
  assert.equal(serializerKeyGaps([...files,{file:"tests/other.test.mjs",before:"",after:"assert.equal(unrelated(), 2)"}]).length,1);
  assert.deepEqual(serializerKeyGaps([{file:"state.mjs",before:after,after}]),[]);
  assert.deepEqual(serializerKeyGaps([{file:"state.mjs",before:"",after:`function serializeState() { function helper() { return { internal: 1 }; } return {}; }`}]),[]);
  const py=`def to_dict(x):\n    return {"field": x.field}\ndef other(x):\n    return {"ignored": 1}\n`;
  assert.deepEqual(serializerKeyGaps([{file:"state.py",before:"",after:py}]).map(r=>r.key),["field"]);
  assert.deepEqual(serializerKeyGaps([{file:"state.py",before:"",after:py.replaceAll("\n","\r\n")}]).map(r=>r.key),["field"]);
  assert.deepEqual(serializerKeyGaps([{file:"state.py",before:"",after:"def to_dict(x):\r\n"+"    \r\n".repeat(80)+'    return {"field": 1}\r\n'}]).map(r=>r.key),["field"]);
  assert.deepEqual(serializerKeyGaps([{file:"state.py",before:"",after:'def to_dict(x):\n    return {"имя": x.name, "content-type": x.type}\n'}]).map(r=>r.key),["имя","content-type"]);
  for(const source of ['export const serializeState = x => ({ added: x });','const toJson = (x) => { return {"added":x}; };'])
    assert.deepEqual(serializerKeyGaps([{file:"arrow.mjs",before:"",after:source}]).map(r=>r.key),["added"]);
  assert.equal(serializerKeyGaps([...files,{file:"tests/irrelevant.test.mjs",before:"",after:"// serializeState added\nassert.ok(true)"}]).length,1);
});

test("new exports need production callers; tests/docs/recursion and unknown lookup controls",()=>{
  const f={file:"src/new.mjs",before:"",after:"export function computeNew(x) { return x ? computeNew(x-1) : 0; }"};
  for(const refs of [[],[f.file],["tests/new.test.mjs"],["README.md"]]){
    const rows=unwiredExports([f],()=>refs);assert.equal(rows.length,1);assert.ok(rows[0].text.includes("WARN unwired export"));
  }
  assert.deepEqual(unwiredExports([f],()=>null),[]);
  assert.deepEqual(unwiredExports([f],()=>["src/driver.mjs"]),[]);
  assert.deepEqual(unwiredExports([{...f,before:f.after}],()=>[]),[]);
  assert.deepEqual(unwiredExports([{...f,after:f.after+"\nfunction driver(){ return computeNew(1); }"}],()=>[]),[]);
  assert.deepEqual(unwiredExports([{...f,after:f.after+'\nfunction driver(){ return `${computeNew(1)}`; }'}],()=>[]),[],"template interpolation is real production code");
  assert.deepEqual(unwiredExports([{file:"cjs.js",before:"",after:"exports.computeNew = function(x){return x;};\nfunction driver(){return exports.computeNew(1);}"}],()=>[]),[]);
  assert.equal(unwiredExports([{file:"cjs.js",before:"",after:"exports.computeNew = function(x){return x;};"}],()=>[]).length,1);
  assert.deepEqual(unwiredExports([{file:"arrow.mjs",before:"",after:"export const computeNew = x => x+1;\nfunction driver(){return computeNew(1);}"}],()=>[]),[],"unparsed expression-body boundaries remain unknown");
  assert.deepEqual(unwiredExports([{file:"dollar.mjs",before:"",after:"export function $compute(){return 1;}\nfunction driver(){return $compute();}"}],()=>[]),[]);
  const existing=Array.from({length:9},(_,i)=>`export function existing${i}(){return 0;}`).join("\n");
  assert.deepEqual(unwiredExports([{...f,before:existing,after:existing+"\n"+f.after}],()=>[]).map(r=>r.name),["computeNew"]);
});

test("removal warning intersects semantic identifiers and protected oracle code, never grants a waiver",()=>{
  const tests=[{file:"tests/test_old.py",content:"def test_old():\n    assert oldFeature() == 1"},{file:"tests/conftest.py",content:"oldFeature()"},{file:"tests/test_doc.py",content:"# oldFeature()\ntext='oldFeature'"}];
  const rows=removalOracleConflicts(["oldFeature"],tests,true);
  assert.deepEqual(rows.map(r=>r.file),["tests/test_old.py"]);
  for(const s of ["Removal/oracle conflict","RECKON_ALLOW_ORACLE_UPDATE=1","CONTRADICTS:","No waiver was granted"])assert.ok(rows[0].text.includes(s));
  assert.deepEqual(removalOracleConflicts(["oldFeature"],tests,false),[]);
  assert.deepEqual(removalOracleConflicts(["unknown","bad.*"],tests,true),[]);
  assert.deepEqual(removalOracleConflicts(null,tests,true),[]);
});
