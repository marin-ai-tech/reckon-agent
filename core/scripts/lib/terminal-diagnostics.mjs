// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-18: explain the captured outcome; this envelope never grants authority or changes the verdict.
import { redactSecrets } from './redact.mjs';

const LIMITS=new Set(['usage_limit','cost-limit','cost-unknown','timeout','run-clock','max_iterations','max-iterations']);
const PROVIDER=new Set(['provider-error','model-error','model_error']);
const NETWORK=new Set(['ECONNRESET','ECONNREFUSED','ETIMEDOUT','ENOTFOUND','EAI_AGAIN','SELF_SIGNED_CERT_IN_CHAIN','CERT_HAS_EXPIRED','UND_ERR_CONNECT_TIMEOUT']);
function providerError(error){
  let current=error;
  for(let i=0;current&&i<6;i++,current=current.cause){
    if(NETWORK.has(current.code)||Number.isInteger(current.status)&&current.status>=400)return true;
  }
  return false;
}
const object=value=>value&&typeof value==='object'&&!Array.isArray(value)?value:{};
const integer=value=>Number.isSafeInteger(value)&&value>=0?value:null;
function safe(value,env,depth=0,state={truncated:false}){
  if(depth>7){state.truncated=true;return null;}
  if(typeof value==='string'){
    const text=redactSecrets(value,env)
    .replace(/https?:\/\/[^\s<>"']+/gi,raw=>{try{const u=new URL(raw);return u.origin+u.pathname;}catch{return '[endpoint]';}})
    .replace(/\b(api[_-]?key|password|token|secret)\s*[=:]\s*[^\s,;]+/gi,'$1=***');
    if(text.length>1500)state.truncated=true;return text.slice(0,1500);
  }
  if(Array.isArray(value)){if(value.length>40)state.truncated=true;return value.slice(0,40).map(v=>safe(v,env,depth+1,state));}
  if(value&&typeof value==='object'){
    const entries=Object.entries(value);if(entries.length>40)state.truncated=true;
    return Object.fromEntries(entries.slice(0,40).map(([key,v])=>[
      key.slice(0,80),/api.?key|token|secret|password|authorization|credential/i.test(key)?'***':safe(v,env,depth+1,state)]));
  }
  return typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)?value:null;
}

export function buildTerminalDiagnostics({payload=null,exitStatus=null,error=null,kind='task',env=process.env}={}){
  const p=object(payload),gate=object(p.gate),stop=p.stopReason??null;
  let done=exitStatus===0&&p.verdict?.done===true;
  let cause=done?'completed':p.verdict?'acceptance-failed':exitStatus===0&&kind!=='task'&&!error?'process-completed':'engine-incomplete';
  if(LIMITS.has(stop)||p.costBudget?.stopped)cause='limit';
  else if(stop==='cancelled'||error?.name==='AbortError')cause='cancelled';
  else if(gate.failedInfrastructure||['runtime-unavailable','runtime-blocked'].includes(stop))cause='runtime-unavailable';
  else if(PROVIDER.has(stop)||p.providerFailure?.kind==='request-failed'||providerError(error))cause='provider-failed';
  else if(error)cause='engine-failed';
  else if(stop==='error')cause='engine-failed'; // error alone does not establish a provider/network cause.
  if(cause!=='completed')done=false;
  const chain=Array.isArray(gate.chain)?gate.chain:Array.isArray(gate.steps)?gate.steps:null;
  const bounded={truncated:false};
  const result=safe({v:1,cause,done,exitCode:Number.isInteger(exitStatus)?exitStatus:null,stopReason:stop,
    helpTopic:cause==='runtime-unavailable'?'runtime':cause==='acceptance-failed'?'acceptance':'troubleshooting',
    configuration:p.executionSnapshot?.configuration??null,
    verdict:p.verdict??null,
    criteria:Array.isArray(p.resultAssessment?.criteria)?p.resultAssessment.criteria.map(entry=>{const row=object(entry);return {id:row.id??null,outcome:row.outcome??null,method:row.method??row.verification??null,reason:row.reason??null};}):null,
    gate:Object.keys(gate).length?{passed:typeof gate.passed==='boolean'?gate.passed:null,failedStep:gate.failedStep??null,infrastructure:gate.failedInfrastructure??null,
      chain:chain?.map(entry=>{const s=object(entry);return {name:s.name??null,command:s.command??null,executedCommand:s.executedCommand??null,exitCode:s.exitCode??null,passed:s.passed??null,executed:s.executed??null,timedOut:s.timedOut??null,criterionIds:s.criterionIds??null,runtimeReceipt:s.runtimeReceipt??null};})??null}:null,
    providerFailure:p.providerFailure??null,
    changes:{recordedEdits:integer(p.recordedEdits),survivingEdits:integer(p.editsApplied),reconciledFiles:Array.isArray(p.touchedFiles)?p.touchedFiles:null,
      diskChangedFiles:Array.isArray(p.diskChangedFiles)?p.diskChangedFiles:null,touchedPreDirty:p.touchedPreDirty??null,baselineAvailable:typeof p.treeSnapshotAvailable==='boolean'?p.treeSnapshotAvailable:null,
      noOp:typeof p.noOp==='boolean'?p.noOp:null,alreadySatisfied:p.noChangeReceipt??null},
    error:error?{name:error.name??null,code:error.code??null}:null
  },env,0,bounded);
  // Never silently trim a partial gate/criteria array into apparent completeness.
  result.truncated=bounded.truncated;
  if(Buffer.byteLength(JSON.stringify(result))>64*1024)return {v:1,cause,done,exitCode:result.exitCode,helpTopic:result.helpTopic,truncated:true,evidence:null};
  return result;
}
