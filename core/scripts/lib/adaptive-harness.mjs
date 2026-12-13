// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-33: optional execution hints only; project data never grants its own approval.
import fs from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import {loadProjectMemory,recordLearningComparison} from './project-memory.mjs';
import {canonicalWorkspace,loadTrustStore,saveTrustStore,findReceipt,recordReceipt,dropReceipt} from './trust.mjs';
import {resolveModelLanguage} from './model-language.mjs';
import {resolveRuntime,readOnlyEffortDefault,PRO_MODEL} from './llm.mjs';
import {readConfigState} from './config-selection-store.mjs';

const engine=JSON.parse(fs.readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const id=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype;
const keys=(value,allowed)=>plain(value)&&Object.keys(value).every(k=>allowed.includes(k));
const optional=Object.freeze({RECKON_READ_PAGING_CAP:[0,8],RECKON_READ_RUN_CAP:[0,60],RECKON_READ_DEDUP:'bool',RECKON_MEMORY:'bool',RECKON_MEMORY_POSITION:{values:['tail','prefix']},RECKON_RESULT_PROJECTION:'bool'});
const HARNESS_PROFILE_ENV='RECKON_HARNESS_PROFILE';

export function harnessScope(request) {
  const env=request.env??process.env;
  const endpoint=new URL(env.RECKON_BASE_URL||'https://api.deepseek.com');
  if(endpoint.username||endpoint.password||!['https:','http:'].includes(endpoint.protocol))throw Error('Profile endpoint scope unavailable');
  // Hash, do not publish, exact operator configuration. Secrets and the selection/control knobs
  // are not configuration dimensions. Profile changes cannot change this original input digest.
  const config=Object.entries(env).filter(([k])=>k.startsWith('RECKON_')&&!/KEY|TOKEN|SECRET|PASSWORD/.test(k)&&![HARNESS_PROFILE_ENV,'RECKON_LEARNING_COMPARE','RECKON_LEARNING_CANDIDATE','RECKON_LEARNING_OBJECTIVE'].includes(k)).sort(([a],[b])=>a.localeCompare(b));
  const effort=readOnlyEffortDefault({write:request.write,explicitEffort:request.effort},env)??request.effort;
  const runtime=resolveRuntime(request.model,effort,{model:PRO_MODEL});
  return {provider:endpoint.origin+endpoint.pathname.replace(/\/$/,''),model:runtime.model,effort:JSON.stringify(runtime.thinking),modelRevision:null,engine,
    taskType:request.resultContract?.result_type??'unknown',write:Boolean(request.write),language:request.resultContract?.output_language??resolveModelLanguage(env).language,configurationSha256:digest(config)};
}

export function validateHarnessProfile(raw) {
  if(!keys(raw,['v','scope','overrides','predecessor','reason'])||raw.v!==1||!keys(raw.scope,['provider','model','effort','modelRevision','engine','taskType','write','language','configurationSha256'])||!keys(raw.overrides,Object.keys(optional)))throw Error('Invalid harness profile or protected override');
  const s=raw.scope;
  if(Object.keys(s).length!==9||!['response','change','artifact','mixed'].includes(s.taskType)||typeof s.write!=='boolean'||!hex(s.configurationSha256)||s.modelRevision!==null&&!(typeof s.modelRevision==='string'&&s.modelRevision.length<=100)||['provider','model','effort','engine','language'].some(k=>typeof s[k]!=='string'||!s[k]||s[k].length>256))throw Error('Incomplete harness profile scope');
  const url=new URL(s.provider);if(url.username||url.password||url.search||url.hash||!['https:','http:'].includes(url.protocol))throw Error('Invalid harness provider scope');
  if(raw.predecessor!==null&&!id(raw.predecessor)||typeof raw.reason!=='string'||!raw.reason.trim()||raw.reason.length>1000||!Object.keys(raw.overrides).length)throw Error('Invalid harness lineage/reason');
  for(const [key,value]of Object.entries(raw.overrides)) {
    const rule=optional[key];
    if(rule==='bool'?typeof value!=='boolean':Array.isArray(rule)?!Number.isSafeInteger(value)||value<rule[0]||value>rule[1]:!rule.values.includes(value))throw Error('Invalid optional harness parameter: '+key);
  }
  return structuredClone(raw);
}
export const harnessProfileDigest=raw=>digest(validateHarnessProfile(raw));
export function proposeHarnessProfile(root,raw) {
  const profile=validateHarnessProfile(raw);
  return recordLearningComparison(root,{v:1,id:randomBytes(16).toString('hex'),at:new Date().toISOString(),status:'profile-candidate',harnessProfile:profile,profileDigest:digest(profile),activeSkillPromoted:false});
}

function reviewedPair(record) {
  // These are explicit external-oracle labels. The engine's own DONE is insufficient.
  return record?.independent?.oracle==='frozen-independent-v1'&&hex(record.independent.evidenceSha256)&&
    ['baseline','candidate'].every(label=>typeof record.independent[label]==='boolean')&&
    hex(record.sourceSha256)&&hex(record.contractSha256)&&hex(record.projectSha256);
}
export function approveHarnessProfile(root,comparison,evidence,{env=process.env,assessTransfer}={}) {
  const row=loadProjectMemory(root).learningComparisons.find(r=>r.id===comparison);
  if(!row?.harnessProfile||row.status!=='adopted'||row.selected!=='candidate'||!Array.isArray(evidence?.records)||!evidence.records.length||evidence.records.some(r=>!reviewedPair(r)||r.independent.candidate!==true||r.independent.baseline!==true)||evidence.candidateDigest!==row.candidate?.digest||evidence.trainingSourceSha256!==row.sourceSha256||evidence.trainingProjectSha256!==row.projectSha256||!['cost','latency','reliability'].includes(evidence.objective))throw Error('Profile needs an adopted comparison and independently reviewed held-out evidence');
  if(typeof assessTransfer!=='function'||assessTransfer(evidence.records,evidence).status!=='supported')throw Error('Profile held-out transfer is unsupported');
  const profile=validateHarnessProfile(row.harnessProfile),store=loadTrustStore(env),workspace=canonicalWorkspace(root),profileDigest=digest(profile);
  recordLearningComparison(root,{...row,profileDigest,approvalEvidenceSha256:digest(evidence)});
  recordReceipt(store,{workspace,kind:'harness-profile',name:row.id,digest:profileDigest,subject:'Explicit operator approval; held-out report '+digest(evidence)});
  dropReceipt(store,{workspace,kind:'harness-revoked',name:row.id});saveTrustStore(store,env);
  return {id:row.id,profileDigest,approved:true,modelRevision:profile.scope.modelRevision};
}

export function confirmHarnessRegression(root,comparison,evidence,{env=process.env}={}) {
  const row=loadProjectMemory(root).learningComparisons.find(r=>r.id===comparison);
  if(!row?.harnessProfile||!reviewedPair(evidence)||evidence.independent.baseline!==true||evidence.independent.candidate!==false||evidence.candidateDigest!==row.profileDigest||!hex(evidence.baselineSourceSha256)||evidence.baselineSourceSha256!==evidence.sourceSha256||evidence.baselineContractSha256!==evidence.contractSha256)throw Error('Regression requires same-input independent paired failure evidence');
  const store=loadTrustStore(env),workspace=canonicalWorkspace(root);
  const approved=findReceipt(store,{workspace,kind:'harness-profile',name:comparison});
  if(approved?.digest!==harnessProfileDigest(row.harnessProfile))throw Error('Profile is not approved here');
  // Revoke first: even if journal persistence fails the candidate can no longer be selected.
  recordReceipt(store,{workspace,kind:'harness-revoked',name:comparison,digest:approved.digest,subject:'Confirmed paired regression '+digest(evidence)});
  dropReceipt(store,{workspace,kind:'harness-profile',name:comparison});saveTrustStore(store,env);
  recordLearningComparison(root,{v:1,id:'profile-rollback-'+comparison,at:new Date().toISOString(),status:'rolled-back',rolledBack:comparison,predecessor:row.harnessProfile.predecessor,evidenceSha256:digest(evidence),activeSkillPromoted:false});
  return {revoked:comparison,predecessor:row.harnessProfile.predecessor};
}

export function resolveHarnessProfile(request) {
  const env=request.env??process.env;
  let selection=null;
  if(env[HARNESS_PROFILE_ENV]===undefined)try{selection=readConfigState(request.cwd??process.cwd(),env).selection;}catch{return {env,state:'baseline',reason:'configuration selection unavailable',profile:null};}
  const name=String(env[HARNESS_PROFILE_ENV]??selection?.id??'');
  const baseline=reason=>({env,state:'baseline',reason,profile:null});
  if(!name||request.learningChild)return baseline('profile not selected');
  if(!id(name)||!request.resultContract||request.resumeLast||request.forkThread||request.worktree)return baseline('profile input or continuation scope unavailable');
  const root=request.cwd??process.cwd(),rows=loadProjectMemory(root).learningComparisons,store=loadTrustStore(env),workspace=canonicalWorkspace(root),seen=new Set();
  let current=name,scope;try{scope=harnessScope(request);}catch{return baseline('scope unavailable');}
  for(let depth=0;current&&depth<8;depth++) {
    if(seen.has(current))return baseline('profile lineage cycle');seen.add(current);
    const row=rows.find(r=>r.id===current);let profile;
    try{profile=validateHarnessProfile(row?.harnessProfile);}catch{return baseline('profile unavailable or invalid');}
    if(current===name&&selection&&selection.digest!==digest(profile))return baseline('saved configuration profile changed');
    if(findReceipt(store,{workspace,kind:'harness-revoked',name:current})) {current=profile.predecessor;continue;}
    const approved=findReceipt(store,{workspace,kind:'harness-profile',name:current});
    if(approved?.digest!==digest(profile))return baseline('exact profile has no machine-local approval');
    if(digest(profile.scope)!==digest(scope))return baseline('provider/model/engine/task/configuration scope changed');
    return {env:{...env,...Object.fromEntries(Object.entries(profile.overrides).map(([k,v])=>[k,typeof v==='boolean'?(v?'1':'0'):String(v)]))},state:'approved',reason:current===name?'explicit approved profile':'approved predecessor after regression',profile:current,digest:digest(profile),modelRevision:profile.scope.modelRevision};
  }
  return baseline('baseline predecessor or lineage bound');
}
