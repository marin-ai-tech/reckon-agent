// SPDX-License-Identifier: AGPL-3.0-or-later
// A footer printed, four lines apart:
//
//   ⚠️ NO-OP run: … the task's actual goal was not advanced on disk.
//   Verdict: ✅ DONE — Exit gate: ✅ GREEN (`test · vet`).
//
// verdict.mjs exists so that "a status word can never again contradict the gate line above it", and the NO-OP
// verdict slipped past it by living only in the renderer. Whether the banner is right on a given run is a
// separate question from this one: the two lines cannot BOTH be printed, because an incoherent footer is
// unactionable — strictly worse than a wrong one the operator can argue with.
import test from "node:test";
import assert from "node:assert/strict";

import { buildRunVerdict, verdictLine } from "../scripts/lib/verdict.mjs";
import { runIsNoOp } from "../scripts/lib/render.mjs";
import { verifiedNoChange, sourceFingerprint } from '../scripts/lib/verified-no-change.mjs';
import { normalizeContract, contractFromCard, buildConsistencyPrompt,mergeContinuationContract,renderContractContext } from '../scripts/lib/task-result-contract.mjs';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';

test('already-satisfied requires reviewed permission, byte identity and every independent baseline/final criterion',()=>{
 const command={name:'AC1',command:'mvn -q test',executedCommand:'"C:/Maven/mvn.cmd" -q test',passed:true,runtimeReceipt:{kind:'maven',files:[{path:'mvn.cmd',sha256:'abc'}]}};
 const contract=normalizeContract({result_type:'change',allow_no_changes:true,source:{task:'Check the fix; if it is already correct, no changes needed.'},criteria:[{id:'AC1',text:'tests pass',verification:'command',command:'mvn -q test'}]}).contract;
 const input={contract,before:'hash',after:'hash',baseline:{passed:true,steps:[command]},gate:{passed:true,chain:[command]},assessment:{status:'passed',criteria:[{id:'AC1',outcome:'checked'}]}};
 assert.equal(verifiedNoChange(input).outcome,'already-satisfied');
 for(const altered of [{contract:{...contract,allow_no_changes:false}},{before:null},{after:'edited'},{baseline:{passed:false,steps:[command]}},{assessment:{status:'not-verified',criteria:[]}},{gate:{passed:true,chain:[{...command,executedCommand:'mvn -DskipTests test'}]}},{gate:{passed:true,chain:[{...command,runtimeReceipt:null}]}}])assert.equal(verifiedNoChange({...input,...altered}),null);
 assert.ok(contractFromCard({...contract,acceptance:[{text:'tests',verification:'command',command:'mvn -q test'}]},{task:contract.source.task}).contract.allow_no_changes);
 assert.match(buildConsistencyPrompt(contract),/allow_no_changes=true/);
 assert.ok(normalizeContract({...contract,allow_no_changes:'yes'}).error);
 const replacement={...contract};delete replacement.allow_no_changes;assert.equal(mergeContinuationContract(contract,replacement).contract.allow_no_changes,true,'a model draft cannot silently drop the agreed no-change option');assert.equal(mergeContinuationContract(contract,{...replacement,allow_no_changes:false},{instruction:'An actual change is now required.'}).contract.allow_no_changes,false);
});
// Harness study (2026-12-07): a response-only review was shown "allow_no_changes=false" and the consistency judge
// read it as a mandated modification against "Do not change any file" - two false refusals of correct reviews.
test('a response-only contract shows no-change permission as not applicable to the judge and the executor',()=>{
 const review=normalizeContract({result_type:'response',source:{task:'Review emitter.mjs: list each real bug. Do not change any file and do not run commands.'},criteria:[{id:'AC1',text:'names each real bug with line, case and fix',verification:'response',expected:'each real bug with its line'}]}).contract;
 const prompt=buildConsistencyPrompt(review);
 assert.match(prompt,/allow_no_changes=not applicable \(a response-only result changes no file/);
 assert.doesNotMatch(prompt,/allow_no_changes=false/);
 assert.doesNotMatch(prompt,/When allow_no_changes=true/);
 assert.match(renderContractContext(review),/no-change outcome permitted: not applicable/);
 const change=normalizeContract({result_type:'change',source:{task:'Fix the parser.'},criteria:[{id:'AC1',text:'tests pass',verification:'command',command:'node test.mjs'}]}).contract;
 assert.match(buildConsistencyPrompt(change),/allow_no_changes=false/);
 assert.match(buildConsistencyPrompt(change),/When allow_no_changes=true/);
 assert.match(renderContractContext(change),/no-change outcome permitted: no$/m);
});
test('no-change source evidence sees dirty contents, additions and deletions, and refuses linked/oversized sources',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reckon-ws-nochange-'));
 try{fs.writeFileSync(path.join(dir,'code.txt'),'before');const original=sourceFingerprint(dir);assert.ok(original);fs.writeFileSync(path.join(dir,'code.txt'),'after');assert.notEqual(sourceFingerprint(dir),original);fs.writeFileSync(path.join(dir,'code.txt'),'before');assert.equal(sourceFingerprint(dir),original);fs.writeFileSync(path.join(dir,'new.txt'),'new');assert.notEqual(sourceFingerprint(dir),original);fs.rmSync(path.join(dir,'new.txt'));fs.mkdirSync(path.join(dir,'target'));fs.writeFileSync(path.join(dir,'target/report.txt'),'before');const withArtifact=sourceFingerprint(dir,{artifacts:['target/report.txt']});fs.writeFileSync(path.join(dir,'target/report.txt'),'after');assert.notEqual(sourceFingerprint(dir,{artifacts:['target/report.txt']}),withArtifact,'declared artifacts are measured even under a build directory');assert.equal(sourceFingerprint(dir,{artifacts:['../outside']}),null);fs.mkdirSync(path.join(dir,'real'));fs.symlinkSync(path.join(dir,'real'),path.join(dir,'alias'),process.platform==='win32'?'junction':'dir');assert.equal(sourceFingerprint(dir),null);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

const GREEN = { command: "test · vet", passed: true };

test("a NO-OP run is NOT DONE, even with a green gate", () => {
  const v = buildRunVerdict({ write: true, gate: GREEN, noOp: true });
  assert.equal(v.done, false);
  assert.deepEqual(v.reasons.map((r) => r.code), ["no-op"]);
  const line = verdictLine(v, { gate: GREEN });
  assert.match(line, /^Verdict: ❌ NOT DONE/);
  assert.match(line, /byte-identical to the pre-run state/);
  // The gate's own result still prints beside it — that is the module's contract, and the reason the two
  // together are informative rather than contradictory.
  assert.match(line, /Exit gate: ✅ GREEN/);
});

test("without the NO-OP signal the same run still reads DONE — the signal is what changed the verdict", () => {
  const v = buildRunVerdict({ write: true, gate: GREEN, noOp: false });
  assert.equal(v.done, true);
  assert.match(verdictLine(v, { gate: GREEN }), /^Verdict: ✅ DONE/);
});

test("no-op and no-edits are different accusations and cannot both fire", () => {
  // no-edits = the registry recorded nothing. no-op = it recorded edits and the tree is unchanged anyway.
  const noEdits = buildRunVerdict({ write: true, gate: GREEN, notDelivered: true });
  assert.deepEqual(noEdits.reasons.map((r) => r.code), ["no-edits"]);
  const noOp = buildRunVerdict({ write: true, gate: GREEN, noOp: true });
  assert.deepEqual(noOp.reasons.map((r) => r.code), ["no-op"]);
});

test("a dead provider suppresses the no-op accusation, as it does the no-edits one", () => {
  // Zero disk change under a provider outage is a consequence, not the agent's doing — the same rule the
  // no-edits arm already encodes. The provider reason still stands on its own.
  const v = buildRunVerdict({ write: true, gate: null, noOp: true, stopReason: "error" });
  assert.deepEqual(v.reasons.map((r) => r.code), ["provider-error"]);
});

// ── the coupling itself ─────────────────────────────────────────────────────────────────────────────────────
// The banner and the verdict must read ONE boolean. This is the part that makes the contradiction structurally
// impossible rather than merely fixed on today's inputs.
test("runIsNoOp honours the precomputed boolean the companion put on the meta", () => {
  // A meta whose raw fields say "no-op" but whose precomputed answer says otherwise: the precomputed one wins,
  // because it is the one the verdict was built from.
  const rawSaysNoOp = {
    write: true,
    editsApplied: 21,
    diskChangedFiles: [],
    touchedPreDirty: 0,
    treeSnapshotAvailable: true
  };
  assert.equal(runIsNoOp(rawSaysNoOp), true, "derivation, when nothing was precomputed");
  assert.equal(runIsNoOp({ ...rawSaysNoOp, noOp: false }), false, "precomputed false wins");
  assert.equal(runIsNoOp({ write: true, editsApplied: 21, diskChangedFiles: ["a.go"], noOp: true }), true, "precomputed true wins");
});

test("the companion's own signal shape produces one answer for both surfaces", () => {
  // Exactly the object the companion builds, run through both consumers.
  const signals = {
    write: true,
    editsApplied: 21,
    diskChangedFiles: [],
    touchedPreDirty: 0,
    treeSnapshotAvailable: true
  };
  const noOp = runIsNoOp(signals);
  const meta = { ...signals, noOp };
  const v = buildRunVerdict({ write: true, gate: GREEN, noOp });

  assert.equal(runIsNoOp(meta), v.reasons.some((r) => r.code === "no-op"), "banner and verdict agree by construction");
  assert.equal(v.done, false);
});

test("and they agree on the other side too — a run that really changed files", () => {
  const signals = {
    write: true,
    editsApplied: 21,
    diskChangedFiles: ["pkg/ecm/sharing.go"],
    touchedPreDirty: 0,
    treeSnapshotAvailable: true
  };
  const noOp = runIsNoOp(signals);
  assert.equal(noOp, false);
  const v = buildRunVerdict({ write: true, gate: GREEN, noOp });
  assert.equal(runIsNoOp({ ...signals, noOp }), v.reasons.some((r) => r.code === "no-op"));
  assert.equal(v.done, true);
});
