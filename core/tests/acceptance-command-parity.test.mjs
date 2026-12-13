// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.192.0: screenshot77e412bb shows wrapper success beside a bare-Maven RED and an unrun second criterion.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runShellLineTreeKill, runShellLine, runCommand } from "../scripts/lib/process.mjs";
import { runGateChain, summarizeGateChain } from "../scripts/lib/gate.mjs";
import { inferGateCommand } from "../scripts/lib/gate-infer.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { BackgroundPool } from "../scripts/lib/background-tasks.mjs";
import { posixNullRedirects, resolveHostCommand } from "../scripts/lib/command-runtime.mjs";
import * as contracts from "../scripts/lib/task-result-contract.mjs";
let runtime=null;
try { runtime=await import("../scripts/lib/command-runtime.mjs"); } catch(e) { if(e.code!=="ERR_MODULE_NOT_FOUND")throw e; }
const win=process.platform==="win32";
const quote=s=>'"'+s+'"';
test('wrapper-cache Maven is complete, bounded and unambiguous; runtime receipts bind baseline and final',fixture(async cwd=>{
 const home=path.join(cwd,'home'),dist=path.join(home,'.m2/wrapper/dists/apache-maven-3.9.9-bin/cache/apache-maven-3.9.9');
 const launcher=wrapper(dist,0,win?'bin/mvn.cmd':'bin/mvn');
 const jar=entry=>{const name=Buffer.from(entry),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(name.length,26);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(name.length,28);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(46+name.length,12);end.writeUInt32LE(30+name.length,16);return Buffer.concat([local,name,central,name,end]);};
 for(const [file,body]of [['boot/plexus-classworlds-2.8.jar',jar('org/codehaus/plexus/classworlds/launcher/Launcher.class')],['lib/maven-core-3.9.9.jar',jar('org/apache/maven/DefaultMaven.class')],['conf/settings.xml','fixture']]){fs.mkdirSync(path.dirname(path.join(dist,file)),{recursive:true});fs.writeFileSync(path.join(dist,file),body);}
 const env=environment({USERPROFILE:home,HOME:home});
 await runtime.withCommandRuntimes(async()=>{
  const baseline=await runGateChain([{name:'mvn',command:'mvn -q test'}],{cwd,env,timeout:10000});assert.equal(baseline.passed,true);
  wrapper(cwd,9); // A new wrapper cannot silently change the already agreed runtime within a task.
  const final=await runGateChain([{name:'mvn',command:'mvn -q test'}],{cwd,env,timeout:10000});assert.equal(final.passed,true);
  assert.deepEqual(final.steps[0].runtimeReceipt,baseline.steps[0].runtimeReceipt);assert.equal(final.steps[0].runtimeReceipt.via,'wrapper-cache');
  assert.deepEqual(summarizeGateChain(final).chain[0].runtimeReceipt,baseline.steps[0].runtimeReceipt);
  fs.appendFileSync(launcher,'\nchanged');const changed=await runGateChain([{name:'mvn',command:'mvn -q test'}],{cwd,env,timeout:10000});assert.equal(changed.passed,false);assert.match(changed.failed.infrastructure,/changed/);
 });
 fs.rmSync(path.join(cwd,win?'mvnw.cmd':'mvnw'));
 const other=path.join(home,'.m2/wrapper/dists/apache-maven-3.8.8-bin/cache/apache-maven-3.8.8');fs.cpSync(dist,other,{recursive:true});assert.equal(runtime.cachedMaven({env}),null,'ambiguous versions are not guessed');
 fs.rmSync(other,{recursive:true});fs.writeFileSync(path.join(dist,'lib/maven-core-3.9.9.jar'),'corrupt');assert.equal(runtime.cachedMaven({env}),null,'corrupt JAR is not an installed runtime');fs.rmSync(path.join(dist,'lib/maven-core-3.9.9.jar'));assert.equal(runtime.cachedMaven({env}),null,'partial cache is not a runtime');
}));
function fixture(fn){return async()=>{const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"reckon-ws-acceptance Русский path-"));try{await fn(cwd);}finally{fs.rmSync(cwd,{recursive:true,force:true});}};}
function environment(extra={}){const env={...process.env};for(const k of Object.keys(env))if(/(?:API_?KEY|_KEY$|_TOKEN|_SECRET|PASSWORD)/i.test(k))delete env[k];for(const k of Object.keys(env))if(k.toLowerCase()==="path"||/^(MAVEN_HOME|M2_HOME)$/i.test(k))delete env[k];env.Path=win?path.join(process.env.SystemRoot??"C:/Windows","System32"):'/usr/bin:/bin';return {...env,...extra};}
function wrapper(cwd,code=0,file=win?'mvnw.cmd':'mvnw'){
 const target=path.join(cwd,file);fs.mkdirSync(path.dirname(target),{recursive:true});
 fs.writeFileSync(target,win?`@echo off\necho ARGS:%*\necho CWD:%CD%\necho Tests run: 20, Failures: 0, Errors: 0, Skipped: 0\nexit /b ${code}\n`:`#!/bin/sh\necho "ARGS:$*"\necho "CWD:$PWD"\necho "Tests run: 20, Failures: 0, Errors: 0, Skipped: 0"\nexit ${code}\n`);if(!win)fs.chmodSync(target,0o755);return target;
}
const baseContract=criteria=>contracts.normalizeContract({result_type:'change',source:{task:'Add tests and check both agreed commands',answers:[{question:'Language?',answer:'Русский'}]},criteria}).contract;
const criteria=[{id:'AC1',text:'Maven tests pass',verification:'command',command:'mvn -q test'},{id:'AC2',text:'Test files exist',verification:'command',command:'find src/test/java -name "*Test.java"'},{id:'AC3',text:'Human review',verification:'manual'}];
function plan(contract,steps){assert.equal(typeof contracts.planContractCommands,'function','all agreed commands require a core plan');return contracts.planContractCommands(contract,steps);}
function resolve(command,cwd,env=environment(),platform=process.platform){assert.ok(runtime,'host command resolver must exist');return runtime.resolveHostCommand(command,{cwd,env,platform});}

test('control: an explicit quoted launcher works in the actual platform shell',fixture(async cwd=>{const target=wrapper(cwd);const r=await runShellLineTreeKill(quote(target)+' -q test',{cwd,env:environment(),timeout:10000});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/ARGS:-q test/);}));
test('bare Maven uses the project wrapper in tools and final gates without weakening arguments',fixture(async cwd=>{
 wrapper(cwd);fs.writeFileSync(path.join(cwd,'pom.xml'),'<project/>');const command='mvn -q test';
 const tool=await runShellLineTreeKill(command,{cwd,env:environment(),timeout:10000});assert.equal(tool.status,0,tool.stderr);assert.match(tool.stdout,/ARGS:-q test/);assert.ok(!tool.stdout.includes('skipTests'));
 const gate=await runGateChain([{name:'mvn',command}],{cwd,env:environment(),timeout:10000});assert.equal(gate.passed,true,JSON.stringify(gate.failed));assert.equal(gate.steps[0].command,command);assert.equal(gate.steps[0].testsRan,20);assert.match(gate.steps[0].executedCommand,/mvnw/);assert.equal(summarizeGateChain(gate).chain[0].executedCommand,gate.steps[0].executedCommand);
}));
test('Maven configured home is resolved when no project wrapper exists',fixture(async cwd=>{const home=path.join(cwd,'Maven home');wrapper(home,0,win?'bin/mvn.cmd':'bin/mvn');const r=await runShellLineTreeKill('mvn -q test',{cwd,env:environment({MAVEN_HOME:home}),timeout:10000});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/ARGS:-q test/);}));
test('explicit Maven pins bare follow-up checks and refuses a different launcher in the same task',fixture(async cwd=>{
 const first=wrapper(path.join(cwd,'first'),0,win?'bin/mvn.cmd':'bin/mvn'),second=wrapper(path.join(cwd,'second'),0,win?'bin/mvn.cmd':'bin/mvn');
 await runtime.withCommandRuntimes(async()=>{const explicit=await runShellLineTreeKill(quote(first)+' -q test',{cwd,env:environment(),timeout:10000});const final=await runShellLineTreeKill('mvn -q test',{cwd,env:environment(),timeout:10000});assert.equal(explicit.status,0);assert.equal(final.status,0);assert.deepEqual(final.runtimeReceipt,explicit.runtimeReceipt);const other=await runShellLineTreeKill(quote(second)+' -q test',{cwd,env:environment(),timeout:10000});assert.equal(other.runtimeBlocked,true);assert.equal(other.status,1);});
}));
test('Maven M2_HOME and PATH routes preserve precedence and record the effective launcher',fixture(async cwd=>{
 const home=path.join(cwd,'M2 home');const target=wrapper(home,0,win?'bin/mvn.cmd':'bin/mvn');let r=resolve('mvn -q test',cwd,environment({M2_HOME:home}));assert.ok(r.commandLine.includes(target));
 const env=environment();env.Path=path.dirname(target)+path.delimiter+env.Path;r=await runShellLineTreeKill('mvn -q test',{cwd,env,timeout:10000});assert.equal(r.status,0,r.stderr);assert.ok(r.commandLine.includes(target),r.commandLine);
}));
test('Maven inference selects an existing native project wrapper',fixture(async cwd=>{wrapper(cwd);fs.writeFileSync(path.join(cwd,'pom.xml'),'<project/>');assert.match(inferGateCommand(cwd).command,/mvnw/);}));
test('project wrapper wins over configured Maven; real nonzero exits remain failures',fixture(async cwd=>{wrapper(cwd,7);const home=path.join(cwd,'global');wrapper(home,0,win?'bin/mvn.cmd':'bin/mvn');const r=await runGateChain([{name:'mvn',command:'mvn -q test'}],{cwd,env:environment({MAVEN_HOME:home}),timeout:10000});assert.equal(r.passed,false);assert.equal(r.steps[0].exitCode,7);}));
test('explicit launcher authority and unsupported shell text are not rewritten',fixture(async cwd=>{const target=wrapper(cwd);for(const cmd of [quote(target)+' -q test','mvn -q test && echo extra','find src/test/java -exec echo x ;','find src/test/java -name "*Test.java" | echo hidden'])assert.equal(resolve(cmd,cwd).commandLine,cmd);}));
test('non-Windows unsupported Maven/discovery commands are untouched',fixture(async cwd=>{assert.equal(resolve('find src -name "*.java"',cwd,environment(),'linux').commandLine,'find src -name "*.java"');assert.equal(resolve('echo hello',cwd).commandLine,'echo hello');}));
test('Windows find enumerates actual matching files through the native shared runner',fixture(async cwd=>{
 fs.mkdirSync(path.join(cwd,'src/test/java'),{recursive:true});for(const n of ['FactorialTest.java','FibonacciTest.java','Ignored.txt'])fs.writeFileSync(path.join(cwd,'src/test/java',n),'fixture');
 if(win){const r=await runGateChain([{name:'AC2',command:criteria[1].command}],{cwd,env:environment(),timeout:10000});assert.equal(r.passed,true,JSON.stringify(r.failed));assert.match(r.steps[0].executedCommand,/command-runtime/);}
 const command=resolve(criteria[1].command,cwd,environment(),'win32');assert.match(command.commandLine,/command-runtime/);
 assert.ok(runtime);const listing=runtime.discoverCommandFiles(cwd,'src/test/java','*Test.java');assert.deepEqual(listing,['src/test/java/FactorialTest.java','src/test/java/FibonacciTest.java']);
}));
test('portable discovery refuses no-match, missing, private, outside and linked directories',fixture(async cwd=>{
 assert.ok(runtime);fs.mkdirSync(path.join(cwd,'empty'));fs.mkdirSync(path.join(cwd,'.reckon'));fs.writeFileSync(path.join(cwd,'.reckon','SecretTest.java'),'private');
 for(const dir of ['empty','absent','.reckon','../'])assert.throws(()=>runtime.discoverCommandFiles(cwd,dir,'*Test.java'));
 fs.mkdirSync(path.join(cwd,'inside'));fs.mkdirSync(path.join(cwd,'real'));fs.writeFileSync(path.join(cwd,'real','OneTest.java'),'fixture');assert.throws(()=>runtime.discoverCommandFiles(path.join(cwd,'inside'),'../real','*Test.java'));fs.symlinkSync(path.join(cwd,'real'),path.join(cwd,'link'),win?'junction':'dir');assert.throws(()=>runtime.discoverCommandFiles(cwd,'link','*Test.java'));
}));
test('portable discovery is bounded and never accepts extra find options',fixture(async cwd=>{
 assert.ok(runtime);fs.mkdirSync(path.join(cwd,'src'));fs.writeFileSync(path.join(cwd,'src','OneTest.java'),'fixture');assert.throws(()=>runtime.discoverCommandFiles(cwd,'src','*Test.java',{maxEntries:0}));assert.throws(()=>runtime.discoverCommandFiles(cwd,'src','../*'),/basename pattern/);fs.mkdirSync(path.join(cwd,'src','nested'));fs.writeFileSync(path.join(cwd,'src/nested','DeepTest.java'),'fixture');assert.throws(()=>runtime.discoverCommandFiles(cwd,'src','*Test.java',{maxDepth:0}),/depth limit/);assert.equal(resolve('find src -name "*.java" -delete',cwd,environment(),'win32').commandLine,'find src -name "*.java" -delete');
}));
test('every distinct agreed command is planned, exact duplicates share one measurement and manual stays manual',()=>{
 const c=baseContract([...criteria,{...criteria[0],id:'AC4'}]);const p=plan(c,[{name:'mvn',command:criteria[0].command},{name:'extra',command:'node lint.mjs'}]);assert.deepEqual(p.map(s=>s.command),[criteria[0].command,'node lint.mjs',criteria[1].command]);assert.deepEqual(p[0].criterionIds,['AC1','AC4']);assert.deepEqual(p[2].criterionIds,['AC2']);assert.ok(p.every(s=>s.command));assert.deepEqual(c.source.answers,[{question:'Language?',answer:'Русский'}]);
});
test('collecting agreed checks retains a later green after an earlier red',async()=>{const seen=[];const r=await runGateChain([{name:'one',command:'node one.mjs'},{name:'two',command:'node two.mjs'}],{collectAll:true},async command=>{seen.push(command);return {status:seen.length===1?7:0,stdout:'actual result',stderr:''};});assert.equal(seen.length,2);assert.equal(r.passed,false);assert.equal(r.failed.name,'one');assert.equal(summarizeGateChain(r).exitCode,7);assert.deepEqual(r.steps.map(s=>s.passed),[false,true]);});
test('collecting criteria continues after an actual missing test path',async()=>{const r=await runGateChain([{name:'missing',command:'node --test missing/unit.test.mjs'},{name:'two',command:'node two.mjs'}],{collectAll:true},async()=>({status:0,stdout:'second ran',stderr:''}));assert.equal(r.steps.length,2);assert.equal(r.passed,false);});
test('control: untyped legacy gate chains still stop on their first red',async()=>{let n=0;const r=await runGateChain([{name:'one',command:'one'},{name:'two',command:'two'}],{},async()=>{n++;return {status:1,stdout:'red',stderr:''};});assert.equal(n,1);assert.equal(r.passed,false);});
test('control: exact command matching and manual review never accept a basename or overall green',()=>{const c=baseContract(criteria);const a=contracts.assessResult({contract:c,gate:{passed:true,chain:[{command:'mvn -q test -DskipTests',passed:true}]}});assert.equal(a.criteria[0].outcome,'not-verified');assert.equal(a.criteria[1].outcome,'not-verified');assert.equal(a.criteria[2].outcome,'not-verified');assert.equal(a.criteria[2].method,'manual');});
test('all measured automatic criteria are credited without closing the manual criterion',()=>{const c=baseContract(criteria);const a=contracts.assessResult({contract:c,gate:{passed:true,chain:criteria.slice(0,2).map(c=>({command:c.command,passed:true,executedCommand:'host-native command'}))}});assert.deepEqual(a.criteria.map(r=>r.outcome),['checked','checked','not-verified']);assert.equal(a.status,'not-verified');});
test('response-only and artifact-only criteria add no unrelated automatic suite',()=>{for(const result_type of ['response','artifact']){const c={result_type,criteria:[{id:'AC1',verification:'response',text:'Describe in Russian'}]};assert.deepEqual(plan(c,null),[]);}});

test('synchronous shell and argv APIs share actual project Maven resolution',fixture(async cwd=>{wrapper(cwd);for(const r of [runShellLine('mvn -q test',{cwd,env:environment()}),runCommand('mvn',['-q','test'],{cwd,env:environment()})]){assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/ARGS:-q test/);}}));
test('Maven Surefire class rows and aggregate report the real count once',async()=>{
 const out='[INFO] Tests run: 11, Failures: 0, Errors: 0, Skipped: 0 -- in FactorialTest\n[INFO] Tests run: 9, Failures: 0, Errors: 0, Skipped: 0 -- in FibonacciTest\n[INFO] Tests run: 20, Failures: 0, Errors: 0, Skipped: 0\n';
 for(const [stdout,count]of [[out,20],[out.slice(0,out.lastIndexOf('[INFO] Tests run: 20')),20]]){const r=await runGateChain([{name:'maven',command:'mvn -q test'}],{},async()=>({status:0,stdout,stderr:''}));assert.equal(r.steps[0].testsRan,count);}
 const zero=await runGateChain([{name:'maven',command:'mvn -q test'}],{},async()=>({status:0,stdout:'[INFO] Tests run: 0, Failures: 0, Errors: 0, Skipped: 0\n',stderr:''}));assert.equal(zero.passed,false);assert.equal(zero.steps[0].hollow,true);
});
test('the latest exact final measurement decides a repeated criterion',()=>{const c=baseContract([criteria[0]]);const a=contracts.assessResult({contract:c,gate:{passed:false,chain:[{command:criteria[0].command,passed:true},{command:criteria[0].command,passed:false}]}});assert.equal(a.criteria[0].outcome,'failed');});
test('Windows canonical private aliases cannot expose engine state',fixture(async cwd=>{assert.ok(runtime);fs.mkdirSync(path.join(cwd,'.reckon'));fs.writeFileSync(path.join(cwd,'.reckon','HiddenTest.java'),'private');if(win)for(const name of ['.reckon.','.reckon '])assert.throws(()=>runtime.discoverCommandFiles(cwd,name,'*Test.java'));}));

test('control: later code correction invalidates earlier command success',()=>{const c=baseContract([criteria[0]]);const a=contracts.assessResult({contract:c,gate:{passed:true,chain:[{command:criteria[0].command,passed:true}]}});const changed=contracts.invalidateAfterCorrection(a,['src/main/java/Factorial.java'],{contract:c,hasPriorCommandEvidence:true});assert.equal(changed.status,'failed');assert.equal(changed.criteria[0].outcome,'not-verified');assert.ok(changed.criteria.some(c=>c.id==='correction'&&c.outcome==='failed'));});

const toolCtx=(cwd,extra={})=>({workspaceRoot:cwd,write:true,allowOutbound:false,protectedPaths:[],createdFiles:new Set(),touchedFiles:new Set(),commandEvidence:{entries:[]},onProgress:()=>{},...extra});
test('agent direct foreground uses the shared project wrapper and preserves command evidence',fixture(async cwd=>{wrapper(cwd);const ctx=toolCtx(cwd);const r=await _internals.executeRunCommand({command:'mvn -q test'},ctx);assert.equal(r.exit_code,0,JSON.stringify(r));assert.match(r.stdout,/ARGS:-q test/);assert.match(r.executed_command,/mvnw/);assert.ok(ctx.commandEvidence.entries.some(e=>e.command==='mvn -q test'&&e.ok));}));
test('agent pooled foreground uses the same wrapper as the final gate',fixture(async cwd=>{wrapper(cwd);const pool=new BackgroundPool({cwd,hardCapMs:10000,onEvent:()=>{}});try{const r=await _internals.executeRunCommand({command:'mvn -q test'},toolCtx(cwd,{backgroundPool:pool}));assert.equal(r.exit_code,0,JSON.stringify(r));assert.match(r.executed_command,/mvnw/);}finally{pool.reapAll({silent:true});}}));
test('agent explicit background resolves Maven before handing it to the pool',fixture(async cwd=>{wrapper(cwd);const pool=new BackgroundPool({cwd,hardCapMs:10000,onEvent:()=>{}});const ctx=toolCtx(cwd,{backgroundPool:pool});try{const start=await _internals.executeRunCommand({command:'mvn -q test',background:true},ctx);assert.ok(start.task_id,JSON.stringify(start));const r=await _internals.TOOL_HANDLERS.get('background_wait')({task_id:start.task_id,timeout_seconds:5},ctx);assert.equal(r.exit_code,0,JSON.stringify(r));assert.match(r.stdout,/ARGS:-q test/);}finally{pool.reapAll({silent:true});}}));
test('agent synchronous content command also resolves the project Maven wrapper',fixture(async cwd=>{wrapper(cwd);const r=await _internals.TOOL_HANDLERS.get('write_file')({path:'captured.out',content_command:'mvn -q test'},toolCtx(cwd));assert.ok(!r.error,JSON.stringify(r));assert.match(fs.readFileSync(path.join(cwd,'captured.out'),'utf8'),/ARGS:-q test/);}));

test('command identity never flattens a multiline command into different shell arguments',()=>{const command='node first.mjs\nnode second.mjs';const c=baseContract([{...criteria[0],command}]);const flat='node first.mjs node second.mjs';assert.equal(plan(c,[{name:'flat',command:flat}]).length,2);const a=contracts.assessResult({contract:c,gate:{passed:true,chain:[{command:flat,passed:true}]}});assert.equal(a.criteria[0].outcome,'not-verified');});

test('unsafe launcher expansion characters are never introduced by host resolution',fixture(async cwd=>{const unsafe=path.join(cwd,'percent%NAME%');fs.mkdirSync(unsafe);wrapper(unsafe);assert.equal(resolve('mvn -q test',unsafe).commandLine,'mvn -q test');}));
test('find adapter rejects expansion and operator characters in literal inputs',fixture(async cwd=>{for(const dir of ['src&echo','src%NAME%','src!NAME!']){const command='find "'+dir+'" -name "*.java"';assert.equal(resolve(command,cwd,environment(),'win32').commandLine,command);}}));

test('POSIX Maven launcher paths keep substitution and apostrophes literal',fixture(async cwd=>{
 const literal=path.join(cwd,"literal $(echo substituted) ' apostrophe");fs.mkdirSync(literal);wrapper(literal,0,'mvnw');
 const resolved=resolve('mvn -q test',literal,environment(),'linux');
 assert.ok(resolved.commandLine.startsWith("'"),'POSIX executable paths must not permit double-quoted command substitution');
 assert.ok(resolved.commandLine.includes("'\\''"),'an apostrophe must not terminate POSIX literal quoting');
 assert.ok(resolved.commandLine.endsWith("' -q test"),'original Maven arguments must remain outside the quoted executable');
 if(!win){const r=await runShellLineTreeKill('mvn -q test',{cwd:literal,env:environment(),timeout:10000});assert.equal(r.status,0,r.stderr);assert.ok(r.stdout.includes(literal));assert.match(r.stdout,/ARGS:-q test/);}
}));

// Harness study (2026-12-09): `node x.mjs 2>nul` on Linux made sh create a file named `nul`; the run said DONE with
// that stray file in its diff. On a POSIX host the Windows null device means /dev/null, outside quotes only.
test("a redirect to the Windows null device means /dev/null on a POSIX host", () => {
  assert.equal(posixNullRedirects("cd /d 2>nul & node a.mjs >NUL"), "cd /d 2>/dev/null & node a.mjs >/dev/null");
  assert.equal(posixNullRedirects("node a.mjs >> nul: && echo ok"), "node a.mjs >>/dev/null && echo ok");
  assert.equal(posixNullRedirects("node a.mjs &>nul"), "node a.mjs &>/dev/null");
  assert.equal(posixNullRedirects('echo "a > nul" > null.txt'), 'echo "a > nul" > null.txt', "quoted text and other names stay");
  assert.equal(posixNullRedirects("cat nul.txt >nullable"), "cat nul.txt >nullable");
  const linux = resolveHostCommand("node a.mjs 2>nul", { platform: "linux" });
  assert.equal(linux.commandLine, "node a.mjs 2>/dev/null");
  assert.equal(linux.requestedCommandLine, "node a.mjs 2>nul", "the request is recorded as the model wrote it");
  assert.equal(resolveHostCommand("node a.mjs 2>nul", { platform: "win32" }).commandLine, "node a.mjs 2>nul", "Windows keeps its own device");
});
