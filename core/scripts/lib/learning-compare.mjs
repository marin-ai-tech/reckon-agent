// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-16: two ordinary engine executions, one immutable human contract and one enclosing budget.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash,randomBytes} from "node:crypto";
import {resolveBoolFlag} from "./env.mjs";
import {normalizeContract} from "./task-result-contract.mjs";
import {listSkills,skillDigest,receiptedSkills,selectRelevantSkills,renderSkillsPreamble,resolveLearnSkills} from "./skills-learn.mjs";
import {recordLearningComparison,loadProjectMemory} from "./project-memory.mjs";
import {currentRunBudget} from "./run-cost-budget.mjs";
import {assertRunDeadline,remainingRunTime} from "./run-deadline.mjs";
import {gitSpawnSync,minimalExecEnv} from "./process.mjs";
import {redactSecrets} from "./redact.mjs";
import {resolveModelLanguage} from "./model-language.mjs";
import {feedbackLearningCandidates} from './human-feedback.mjs';
import {validateHarnessProfile,harnessProfileDigest,harnessScope} from './adaptive-harness.mjs';

const hash=value=>createHash("sha256").update(typeof value==="string"||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest("hex");
const privatePath=/(?:^|\/)(?:\.git|\.reckon|\.codegraph|node_modules|\.venv|venv|\.ssh|\.aws)(?:\/|$)|(?:^|\/)\.env(?:[./]|$)|(?:credential|secret)|\.(?:pem|key|p12|pfx)$/i;
const clone=value=>JSON.parse(JSON.stringify(value));
const sealedKeys=["prompt","write","resultContract","gateChain","readOnlyChecks","forbidden","method","patchOnly","model","effort","maxIterations"];
export function comparisonEnabled(request) {return !request.learningChild&&resolveBoolFlag(request.env??process.env,"RECKON_LEARNING_COMPARE");}
function git(cwd,args,input) {
  const r=gitSpawnSync(["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-c","core.autocrlf=false",...args],{cwd,input,encoding:"utf8",env:minimalExecEnv(null,process.env),shell:false,windowsHide:true,timeout:10000,maxBuffer:2*1024*1024});
  if(r.error||r.status!==0)throw new Error("comparison snapshot operation failed");return r.stdout;
}
function snapshot(root,env) {
  const names=[...new Set(git(root,["ls-files","--cached","--others","--exclude-standard","-z"]).split("\0").filter(Boolean))].sort();
  if(names.length>1000)throw new Error("comparison snapshot file limit");
  const files=new Map();let total=0;
  for(const rel of names) {
    if(privatePath.test(rel))continue;
    if(!rel||rel.length>1024||rel.includes("\\")||rel.split("/").some(x=>!x||x===".."||x===".")||path.isAbsolute(rel))throw new Error("comparison snapshot path refused");
    const abs=path.resolve(root,rel);if(!abs.startsWith(root+path.sep))throw new Error("comparison snapshot path refused");
    if(!fs.existsSync(abs))continue;
    const info=fs.lstatSync(abs);if(!info.isFile()||fs.realpathSync(abs)!==abs||info.size>262144)throw new Error("comparison snapshot link/size refused");
    const fd=fs.openSync(abs,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));let bytes;
    try{const buffer=Buffer.alloc(262145),size=fs.readSync(fd,buffer,0,buffer.length,0);if(size>262144)throw new Error("comparison snapshot size refused");bytes=buffer.subarray(0,size);}finally{fs.closeSync(fd);}
    const after=fs.lstatSync(abs);if(after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ino!==info.ino)throw new Error("comparison snapshot changed");
    total+=bytes.length;if(total>8*1024*1024)throw new Error("comparison snapshot byte limit");
    if(redactSecrets(bytes.toString("utf8"),env)!==bytes.toString("utf8"))throw new Error("comparison snapshot credential-bound");
    files.set(rel,{bytes,mode:info.mode&0o777});
  }
  return files;
}
const snapshotHash=files=>hash([...files].map(([name,file])=>[name,hash(file.bytes),file.mode]));
function materialize(root,files) {
  fs.mkdirSync(root);git(root,["init","-q"]);
  for(const [rel,file]of files){const abs=path.join(root,rel);fs.mkdirSync(path.dirname(abs),{recursive:true});fs.writeFileSync(abs,file.bytes,{mode:file.mode,flag:"wx"});}
  git(root,["add","--all"]);git(root,["-c","user.name=Reckon comparison","-c","user.email=comparison@local","commit","--allow-empty","-qm","immutable comparison input"]);
}
export function measureLearningResult(result,before,after,elapsedMs,contract) {
  const criteria=result?.payload?.resultAssessment?.criteria;
  const requirements=result?.payload?.resultAssessment?.requirements??[];
  const ids=contract.criteria.map(c=>c.id);
  const conclusive=Array.isArray(criteria)&&criteria.length===ids.length&&ids.every(id=>criteria.filter(c=>c.id===id&&["checked","assessed","failed"].includes(c.outcome)).length===1)&&Array.isArray(requirements)&&requirements.every(r=>r&&["checked","assessed","failed"].includes(r.outcome));
  const rows=[...(Array.isArray(criteria)?criteria:[]),...(Array.isArray(requirements)?requirements:[])];
  return {conclusive,passed:conclusive?rows.filter(c=>["checked","assessed"].includes(c.outcome)).length:null,total:ids.length+(Array.isArray(requirements)?requirements.length:0),
    costUsd:before&&after&&before.chainUnknownCalls===0&&after.chainUnknownCalls===0&&!before.historyUnknown&&!after.historyUnknown?after.chainSpentUsd-before.chainSpentUsd:null,
    elapsedMs,status:result?.exitStatus??null,assessmentSha256:hash({criteria:criteria??null,requirements})};
}
export function chooseComparison(baseline,candidate,{unchanged=true,budgetOpen=true,objective='reliability'}={}) {
  if(!unchanged)return {selected:"baseline",reason:"candidate-rejected: contract changed"};
  if(!budgetOpen||!baseline?.conclusive||!candidate?.conclusive||baseline.costUsd==null||candidate.costUsd==null)return {selected:"baseline",reason:"comparison-inconclusive"};
  const nonnegative = value => Number.isFinite(value) && value >= 0;
  const quality = value => Number.isSafeInteger(value?.total)&&value.total>0&&Number.isSafeInteger(value.passed)&&value.passed>=0&&value.passed<=value.total;
  if(!quality(baseline)||!quality(candidate))return {selected:'baseline',reason:'comparison-inconclusive: invalid quality metrics'};
  if (!['reliability','cost','latency'].includes(objective) || !nonnegative(baseline.costUsd) || !nonnegative(candidate.costUsd) || candidate.total !== baseline.total || candidate.status!==0 || candidate.passed!==candidate.total || candidate.passed<baseline.passed || candidate.costUsd>baseline.costUsd) return {selected:'baseline',reason:'candidate-rejected: threshold not met'};
  const qualityGain = candidate.passed > baseline.passed;
  const timed = nonnegative(baseline.elapsedMs) && nonnegative(candidate.elapsedMs);
  const objectiveGain = objective === 'reliability' ? qualityGain : timed && candidate.elapsedMs <= baseline.elapsedMs && (objective === 'cost' ? candidate.costUsd < baseline.costUsd : candidate.elapsedMs < baseline.elapsedMs);
  if (!objectiveGain) return {selected:'baseline',reason:'candidate-rejected: threshold not met or objective metrics unknown'};
  return {selected:'candidate',reason:`candidate-adopted: ${objective} improved without reducing agreed quality or increasing measured cost`};
}

// Caller supplies frozen evaluation records, including held-out projects. Task-local adoption is never promotion.
export function assessHeldoutTransfer(records, {trainingProjectSha256, trainingSourceSha256, candidateDigest, objective='reliability'}={}) {
  const valid = /^[a-f0-9]{64}$/;
  if (!valid.test(trainingProjectSha256 ?? '') || !valid.test(trainingSourceSha256??'') || !valid.test(candidateDigest ?? '') || !Array.isArray(records) || records.length>256) return {status:'unverified',reason:'bounded records and training/candidate provenance required'};
  const heldout = records.filter(r => r?.candidate?.digest===candidateDigest && valid.test(r.projectSha256??'') && r.projectSha256!==trainingProjectSha256 && valid.test(r.sourceSha256??'') && r.sourceSha256!==trainingSourceSha256 && valid.test(r.contractSha256??''));
  const projects = new Set(heldout.map(r=>r.projectSha256));
  const sources=new Set(heldout.map(r=>r.sourceSha256));
  if (projects.size < 2 || sources.size < 2 || !heldout.length) return {status:'unverified',reason:'at least two distinct held-out projects and source snapshots required',projects:projects.size};
  const decisions = heldout.map(r=>chooseComparison(r.baseline,r.measurement,{unchanged:!r.invariantsChanged,budgetOpen:r.budgetOpen===true,objective}));
  return {status:decisions.every(d=>d.selected==='candidate')?'supported':'not-supported',projects:projects.size,cases:heldout.length,activeSkillPromoted:false,reason:'Evidence applies only to the supplied frozen cases; no automatic promotion'};
}

export async function compareTaskLearning(request,{execute,applyPatch,publishThread,observeArm}={}) {
  const startedAt=Date.now(),left=remainingRunTime(),originalDeadline=Number.isFinite(left)?startedAt+left:null;
  const env=request.env??process.env,root=fs.realpathSync(request.cwd??process.cwd()),budget=currentRunBudget();
  const normalized=normalizeContract(request.resultContract);
  // Unsupported external state cannot be frozen by a directory copy. Retain ordinary execution explicitly.
  const unavailable=!normalized.contract||normalized.error||Buffer.byteLength(JSON.stringify(normalized.contract??{}))>8192||redactSecrets(JSON.stringify(normalized.contract??{}),env)!==JSON.stringify(normalized.contract??{})||request.resumeLast||request.worktree||request.setup||request.carry||request.forkThread||request.selectedContext?.length||request.images?.length||
    String(env.RECKON_MCP_SERVERS??"").trim()||String(env.RECKON_HOOKS??"").trim()||String(env.RECKON_WORKTREE??"").match(/^(?:1|true|on|yes)$/i);
  const name=String(env.RECKON_LEARNING_CANDIDATE??"");
  const profileRow=loadProjectMemory(root).learningComparisons.find(r=>r.id===name&&r.status==='profile-candidate');
  let profile=null;
  try{if(profileRow){profile=validateHarnessProfile(profileRow.harnessProfile);if(hash(profile.scope)!==hash(harnessScope(request)))profile=null;}}catch{profile=null;}
  const skill=profile?{name,body:'Optional bounded profile '+harnessProfileDigest(profile),status:'candidate'}:/^[a-zA-Z0-9_-]{1,80}$/.test(name)?listSkills(root).find(s=>s.name===name&&s.status==="candidate"):null;
  if(unavailable||!skill||!skill.body||Buffer.byteLength(skill.body)>8192||redactSecrets(skill.body,env)!==skill.body) {
    const result=await execute(request);result.payload={...result.payload,learningComparison:{status:"not-run",reason:"An explicit bounded candidate and a fresh agreed contract without external/resumed state are required."}};return result;
  }
  const sealed=clone(Object.fromEntries(sealedKeys.map(key=>[key,request[key]??null]))),seal=hash(sealed);
  const approved=resolveLearnSkills(env)?selectRelevantSkills(receiptedSkills(listSkills(root),{workspaceRoot:root,env}).skills,sealed.prompt??""):[];
  const baseSkills=renderSkillsPreamble(approved);
  const language=normalized.contract.output_language??resolveModelLanguage(env).language;
  let input;
  try { input=snapshot(root,env); } catch {
    const result=await execute(request);result.payload={...result.payload,learningComparison:{status:'not-run',reason:'Source snapshot cannot be safely frozen; ordinary execution retained'}};return result;
  }
  const inputHash=snapshotHash(input),owned=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"reckon-learning-"));
  // Freeze once, including recovery of the last complete memory state. Both arms see
  // identical data even if another writer updates the source store during execution.
  const memoryBytes=Buffer.from(JSON.stringify(loadProjectMemory(root)));
  let rulesBytes=null;const rulesFile=path.join(root,'.reckon/rules.md');
  if(fs.existsSync(rulesFile)&&fs.lstatSync(rulesFile).isFile()&&fs.realpathSync(rulesFile)===rulesFile&&fs.statSync(rulesFile).size<=262144)rulesBytes=fs.readFileSync(rulesFile);
  const record={v:1,id:randomBytes(16).toString("hex"),at:new Date().toISOString(),status:"comparison-inconclusive",selected:"baseline",contractSha256:seal,contract:normalized.contract,sourceSha256:inputHash,language,deadline:originalDeadline,approvedSkills:approved.map(s=>({name:s.name,digest:skillDigest(s.body)})),candidate:{name:skill.name,digest:skillDigest(skill.body),status:"candidate",whenToUse:String(skill.whenToUse??"").slice(0,256),notWhen:String(skill.notWhen??"").slice(0,256)},baseline:null,measurement:null,predecessor:loadProjectMemory(root).learningComparisons?.find(r=>r.status==="adopted")?.id??null,activeSkillPromoted:false};
  record.projectSha256=hash(root); record.objective=String(env.RECKON_LEARNING_OBJECTIVE??'reliability'); record.evidenceScope='task-local';
  record.memorySha256=hash(memoryBytes);record.rulesSha256=rulesBytes?hash(rulesBytes):null;
  record.armOrder=['baseline','candidate'];record.cacheOrderControlled=false;
  if(profile){record.harnessProfile=profile;record.profileDigest=harnessProfileDigest(profile);record.candidate.digest=record.profileDigest;}
  record.humanFeedbackCandidates=feedbackLearningCandidates(loadProjectMemory(root).feedback,request.prompt).map(({id,version,category,preference,verified,requires})=>({id,version,category,preference,verified,requires}));
  record.humanFeedbackAffectsObjectiveScore=false;
  const results={},progress={baseline:[],candidate:[]};let selectedRoot=null;
  try {
    for(const label of ["baseline","candidate"]) {
      if(label==="candidate"&&(budget?.stopped||remainingRunTime()<=0)){record.reason="comparison-inconclusive: shared budget or deadline exhausted";break;}
      budget?.assertOpen();assertRunDeadline();
      const target=path.join(owned,label);materialize(target,input);
      // Ordinary memory and promoted-skill behavior uses the existing stores, copied as data, never promoted here.
      fs.mkdirSync(path.join(target,'.reckon'),{recursive:true});
      fs.writeFileSync(path.join(target,'.reckon/memory.json'),memoryBytes);
      if(rulesBytes)fs.writeFileSync(path.join(target,'.reckon/rules.md'),rulesBytes);
      const child={...request,...clone(sealed),cwd:target,jobId:null,runDeadline:originalDeadline,resumeLast:false,learningChild:true,learningBaseSkills:baseSkills,learningAdvice:label==="candidate"&&!profile?skill.body:null,
        env:{...env,...(label==='candidate'&&profile?Object.fromEntries(Object.entries(profile.overrides).map(([k,v])=>[k,typeof v==='boolean'?(v?'1':'0'):String(v)])):{}),RECKON_LANGUAGE:language,RECKON_LEARNING_COMPARE:"0",CLAUDE_PLUGIN_DATA:path.join(owned,label+"-state")},onProgress:value=>{if(progress[label].length<1024&&Buffer.byteLength(JSON.stringify(value))<=65536)progress[label].push(value);}};
      const environmentSeal=hash(child.env);
      const before=budget?.persisted(),started=Date.now();
      try {results[label]=await execute(child);}catch(error){if(label==="baseline")throw error;record.reason="candidate-rejected: execution failed";record.candidate.failure=String(redactSecrets(error.message??error,env)).slice(0,256);break;}
      const measured=measureLearningResult(results[label],before,budget?.persisted(),Date.now()-started,normalized.contract);
      // Trusted caller observation only, outside model context and never a replacement for
      // the sealed engine assessment. Used by frozen field oracles before scratch is removed.
      if(typeof observeArm==='function')await observeArm({label,result:results[label],workspace:target,measurement:structuredClone(measured)});
      measured.evidence=(results[label]?.payload?.resultAssessment?.criteria??[]).slice(0,20).map(c=>({id:c.id,outcome:c.outcome,method:c.method??c.verification??null,reason:String(redactSecrets(c.reason??"",env)).slice(0,160)}));
      measured.responseSha256=hash(results[label]?.rendered??"");
      if(label==="baseline")record.baseline=measured;else record.measurement=measured;
      if(hash(child.env)!==environmentSeal||hash(Object.fromEntries(sealedKeys.map(key=>[key,child[key]??null])))!==seal){if(label==="baseline")throw new Error("comparison baseline contract changed");record.reason="candidate-rejected: contract or protected configuration changed";record.invariantsChanged=true;break;}
    }
    record.budgetOpen=!budget?.stopped&&remainingRunTime()>0;
    const decision=chooseComparison(record.baseline,record.measurement,{unchanged:!record.invariantsChanged,budgetOpen:record.budgetOpen,objective:record.objective});
    record.selected=decision.selected;record.reason??=decision.reason;record.status=record.selected==="candidate"?"adopted":"retained-baseline";
    if(!results.baseline)throw new Error("comparison baseline unavailable");
    if(snapshotHash(snapshot(root,env))!==inputHash)throw new Error("comparison source changed; no isolated patch applied");
    selectedRoot=path.join(owned,record.selected);
    const selected=results[record.selected],after=snapshot(selectedRoot,env);
    const changed=snapshotHash(after)!==inputHash;
    if(changed&&!request.write)throw new Error("comparison read-only trajectory changed files; no patch applied");
    if(changed) {
      // Include newly created files in the unified patch without touching the human's index.
      git(selectedRoot,["add","--intent-to-add","--all"]);
      const paths=[...new Set([...input.keys(),...after.keys()])];
      const patch=git(selectedRoot,["diff","--binary","HEAD","--", ...paths]);
      if(Buffer.byteLength(patch)>2*1024*1024)throw new Error("comparison patch limit");
      const applied=await applyPatch({request,workspace:root,patch});
      if(!applied?.applied)throw new Error("comparison patch refused: "+String(applied?.error??"unknown"));
      if(snapshotHash(snapshot(root,env))!==snapshotHash(after))throw new Error("comparison applied bytes differ from the verified trajectory");
      record.patchSha256=hash(patch);
    }
    if(publishThread)await publishThread({result:selected,workspace:selectedRoot,destination:root,env:{...env,CLAUDE_PLUGIN_DATA:path.join(owned,record.selected+"-state")}});
    record.totalElapsedMs=Date.now()-startedAt;recordLearningComparison(root,record);
    if(typeof request.onProgress==="function")for(const value of progress[record.selected])request.onProgress(value);
    return {...selected,payload:{...selected.payload,learningComparison:record,costBudget:budget?{...budget.snapshot(),persisted:budget.persisted()}:null},rendered:selected.rendered+`\n\nLearning comparison: ${record.reason}. No skill was promoted.`};
  } catch(error) {
    record.status="comparison-inconclusive";record.reason=String(redactSecrets(error.message??error,env)).slice(0,512);recordLearningComparison(root,record);throw error;
  } finally {
    if(path.dirname(owned)!==fs.realpathSync(os.tmpdir())||fs.realpathSync(owned)!==owned||!path.basename(owned).startsWith("reckon-learning-"))throw new Error("comparison cleanup ownership changed");
    fs.rmSync(owned,{recursive:true,force:true});
  }
}
