// SPDX-License-Identifier: AGPL-3.0-or-later
// IDE-8: engine-owned message snapshots. Conversation branches do not rewind filesystem state or budgets.
import fs from "node:fs";
import path from "node:path";
import {createHash,randomBytes} from "node:crypto";
import {resolveStateDir,resolveJobEventsFile,listJobs} from "./state.mjs";
import {readThread,writeThread} from "./threads.mjs";
import {CONFIG_SCHEMA} from "./config-catalog.mjs";
import {normalizeContract,validateContract} from "./task-result-contract.mjs";
import {resolveModelLanguage} from "./model-language.mjs";
import {redactSecrets} from "./redact.mjs";

const CAP=1048576,MAX_RECORDS=128;
const id=value=>typeof value==="string"&&/^[a-f0-9]{32}$/.test(value);
const jobId=value=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const sha=value=>createHash("sha256").update(typeof value==="string"?value:JSON.stringify(value)).digest("hex");
const workspaceId=workspace=>sha(process.platform==="win32"?fs.realpathSync(workspace).toLowerCase():fs.realpathSync(workspace));
const schemaHash=()=>sha(CONFIG_SCHEMA.map(({name,type,default:defaultValue})=>({name,type,default:defaultValue})));
const providerHash=env=>sha(["RECKON_API_KEY","DEEPSEEK_API_KEY","RECKON_BASE_URL","RECKON_JUDGE_API_KEY","RECKON_JUDGE_BASE_URL","RECKON_JUDGE_MODEL","RECKON_REVIEW_API_KEY","RECKON_REVIEW_BASE_URL","RECKON_REVIEW_MODEL"].map(key=>[key,String(env[key]??"")]));
function files(workspace,kind){const dir=path.join(resolveStateDir(workspace),kind);fs.mkdirSync(dir,{recursive:true,mode:0o700});return dir;}
function read(file){let fd;try{if(!fs.lstatSync(file).isFile()||fs.realpathSync(file)!==path.resolve(file))throw new Error();fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));const bytes=Buffer.alloc(CAP+1),size=fs.readSync(fd,bytes,0,bytes.length,0);if(size>CAP)throw new Error();return JSON.parse(bytes.subarray(0,size).toString("utf8"));}catch{throw new Error("Engine fork record is unavailable or exceeds its bound");}finally{if(fd!==undefined)fs.closeSync(fd);}}
function write(file,value){const text=JSON.stringify(value);if(Buffer.byteLength(text)>CAP)throw new Error("Fork record exceeds 1 MiB");const temp=file+"."+randomBytes(8).toString("hex")+".tmp";fs.writeFileSync(temp,text,{flag:"wx",mode:0o600});try{fs.renameSync(temp,file);}finally{try{fs.unlinkSync(temp);}catch{}}}
function location(workspace,kind,token){if(!id(token))throw new Error("Invalid engine fork identity");return path.join(files(workspace,kind),token+".json");}
function policy(env){return Object.fromEntries(CONFIG_SCHEMA.filter(({name,type})=>!(type==="string"&&/(?:API_KEY|TOKEN|SECRET|PASSWORD)$/.test(name))).map(({name})=>[name,String(env[name]??"")]));}
function validBudget(value){return value?.version===1&&value.currency==="USD"&&Number.isFinite(value.chainSpentUsd)&&value.chainSpentUsd>=0&&Number.isSafeInteger(value.chainCalls)&&value.chainCalls>=0&&Number.isSafeInteger(value.chainUnknownCalls)&&value.chainUnknownCalls>=0&&value.chainUnknownCalls<=value.chainCalls&&typeof value.historyUnknown==="boolean"&&(value.capUsd===null||Number.isFinite(value.capUsd)&&value.capUsd>0)&&[null,"cost-limit","cost-unknown"].includes(value.stopped);}
function boundedHistory(messages,answer) {
  const copy=structuredClone(messages),omitted=new Set();
  // finish is control-plane bookkeeping, not an executed project tool. The boundary is the actual final answer.
  for(const message of copy)if(message.role==="assistant"&&Array.isArray(message.tool_calls)){
    for(const call of message.tool_calls)if(call.function?.name==="finish")omitted.add(call.id);
    message.tool_calls=message.tool_calls.filter(call=>call.function?.name!=="finish");if(!message.tool_calls.length)delete message.tool_calls;
  }
  const history=copy.filter(message=>!(message.role==="tool"&&omitted.has(message.tool_call_id))&&!(message.role==="assistant"&&!message.tool_calls&&!message.content));
  const pending=new Set();
  for(const message of history){
    if(message.role==="assistant"&&Array.isArray(message.tool_calls)){if(pending.size)throw new Error("Unbalanced tool history");for(const call of message.tool_calls){if(typeof call.id!=="string"||pending.has(call.id))throw new Error("Invalid tool identity");pending.add(call.id);}}
    else if(message.role==="tool"){if(!pending.delete(message.tool_call_id))throw new Error("Unbalanced tool history");}
    else if(pending.size)throw new Error("Incomplete tool history");
  }
  if(pending.size)throw new Error("Incomplete tool history");
  if(history.at(-1)?.role!=="assistant"||history.at(-1)?.content!==answer)history.push({role:"assistant",content:answer});
  return history;
}
function ledger(workspace,token){const file=location(workspace,"fork-lineages",token),value=read(file);if(value.v!==1||value.workspace!==workspaceId(workspace)||value.id!==token||!Number.isSafeInteger(value.remaining)||value.remaining<0||!validBudget(value.costBudget)||(value.deadline!==null&&(!Number.isFinite(value.deadline)||value.deadline<=0)))throw new Error("Fork lineage accounting is unavailable");return {file,value};}

export function recordForkBoundary({workspace,job,thread,history,answer,contract,authority,configuration,budget,deadline,iterations,maxIterations,env=process.env}={}) {
  if(!jobId(job))return {event:null,thread};
  const unavailable=reason=>({event:{type:"run.boundary",eligible:false,reason,source_job:job},thread});
  const normalized=normalizeContract(contract);if(normalized.error||!normalized.contract)return unavailable("Original human contract is unavailable");
  if(configuration.worktree)return unavailable("Retained worktree requires explicit workspace selection");
  if(String(env.RECKON_MCP_SERVERS??"").trim()||!/^(?:|0|false|off)$/i.test(String(env.RECKON_HOOKS??"")))return unavailable("External tool/hook configuration cannot be frozen for this boundary");
  if(!answer||!validBudget(budget)||budget.stopped||!Number.isSafeInteger(iterations)||iterations<0||!Number.isSafeInteger(maxIterations)||maxIterations<1||maxIterations>400)return unavailable("Complete answer and original accounting are required");
  const remaining=Math.max(0,maxIterations-iterations);
  if(!remaining||deadline!=null&&Date.now()>=deadline)return unavailable("Original iteration or time allowance is exhausted");
  try {
    const balanced=boundedHistory(history,answer);
    const token=thread.forkLineage??randomBytes(16).toString("hex");
    const record={v:1,workspace:workspaceId(workspace),source_job:job,source_thread:thread.id,id:randomBytes(16).toString("hex"),lineage:token,
      schema:schemaHash(),provider:providerHash(env),at:new Date().toISOString(),remaining,deadline:deadline??null,
      authority:structuredClone(authority),configuration:structuredClone(configuration),policy:policy(env),language:resolveModelLanguage(env).language,
      contract:normalized.contract,thread:{...structuredClone(thread),messages:balanced,resultContract:normalized.contract,costBudget:budget,forkLineage:token,forkRemaining:remaining}};
    if(validateContract(record.contract,{write:Boolean(authority.write),gateChain:authority.readOnlyChecks??authority.gateChain}).length)return unavailable("Snapshot authority and agreed criteria conflict");
    if(Buffer.byteLength(JSON.stringify(record))>CAP)return unavailable("Conversation snapshot exceeds 1 MiB");
    if(redactSecrets(JSON.stringify(record),env)!==JSON.stringify(record))return unavailable("Conversation snapshot contains credential-bound data");
    const dir=files(workspace,"fork-boundaries");
    const old=fs.readdirSync(dir).filter(name=>/^[a-f0-9]{32}\.json$/.test(name)).map(name=>({name,time:fs.statSync(path.join(dir,name)).mtimeMs})).sort((a,b)=>a.time-b.time);
    while(old.length>=MAX_RECORDS)fs.unlinkSync(path.join(dir,old.shift().name));
    if(!thread.forkLineage){
      const lineageDir=files(workspace,"fork-lineages"),known=fs.readdirSync(lineageDir).filter(name=>/^[a-f0-9]{32}\.json$/.test(name));
      for(const name of known){const file=path.join(lineageDir,name);try{const old=read(file);if(old.deadline!=null&&old.deadline<Date.now()&&!fs.existsSync(file+".lock"))fs.unlinkSync(file);}catch{}}
      if(fs.readdirSync(lineageDir).filter(name=>/^[a-f0-9]{32}\.json$/.test(name)).length>=MAX_RECORDS)return unavailable("Fork lineage storage capacity reached");
      write(location(workspace,"fork-lineages",token),{v:1,id:token,workspace:workspaceId(workspace),remaining,deadline:deadline??null,costBudget:budget});
    }
    const receipt=sha(record);write(location(workspace,"fork-boundaries",record.id),{...record,receipt});
    const updated={...thread,forkLineage:token,forkRemaining:remaining,costBudget:budget};
    return {event:{type:"run.boundary",eligible:true,source_job:job,boundary:record.id,receipt,message_index:balanced.length-1,note:"Forked conversation; workspace not rewound"},thread:updated};
  } catch {return unavailable("Balanced bounded engine snapshot is unavailable");}
}

export function loadForkBoundary(workspace,{job,seq,receipt,env=process.env}={}) {
  if(!jobId(job)||!Number.isSafeInteger(seq)||seq<1||typeof receipt!=="string"||!/^[a-f0-9]{64}$/.test(receipt))throw new Error("Invalid fork boundary request");
  const sourceJob=listJobs(workspace).find(value=>value.id===job);if(!sourceJob||["queued","running"].includes(sourceJob.status))throw new Error("Source job is unavailable or still running");
  const file=resolveJobEventsFile(workspace,job);const fd=fs.openSync(file,"r");let text;
  try{const size=fs.fstatSync(fd).size,buffer=Buffer.alloc(Math.min(CAP,size));fs.readSync(fd,buffer,0,buffer.length,Math.max(0,size-buffer.length));text=buffer.toString("utf8");if(size>CAP)text=text.slice(text.indexOf("\n")+1);}finally{fs.closeSync(fd);}
  const event=text.split("\n").filter(Boolean).map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(value=>value?.job===job&&value.seq===seq&&value.type==="run.boundary"&&value.eligible===true&&value.receipt===receipt);
  if(!event||!id(event.boundary))throw new Error("Old or ineligible message has no engine fork snapshot");
  const record=read(location(workspace,"fork-boundaries",event.boundary)),{receipt:stored,...body}=record;
  if(stored!==receipt||sha(body)!==receipt||record.v!==1||record.workspace!==workspaceId(workspace)||record.source_job!==job||record.schema!==schemaHash()||record.provider!==providerHash(env))throw new Error("Fork snapshot identity, workspace, configuration or provider changed");
  const sourceLedger=ledger(workspace,record.lineage);if(fs.existsSync(sourceLedger.file+".lock"))throw new Error("Fork lineage is active or its interrupted accounting needs inspection");
  const accounting=sourceLedger.value;
  if(accounting.costBudget.stopped||accounting.deadline!=null&&Date.now()>=accounting.deadline||accounting.remaining<=0||record.remaining<=0)throw new Error("Original fork time, cost or iteration allowance is exhausted");
  const normalized=normalizeContract(record.contract);if(normalized.error||validateContract(normalized.contract,{write:Boolean(record.authority.write),gateChain:record.authority.readOnlyChecks??record.authority.gateChain}).length)throw new Error("Fork source/contract/authority is invalid");
  const restoredEnv={...env,...record.policy,RECKON_LANGUAGE:record.language};
  const cap=Number(env.RECKON_MAX_USD),oldCap=accounting.costBudget.capUsd;
  if(Number.isFinite(cap)&&cap>0&&(oldCap==null||cap<oldCap))restoredEnv.RECKON_MAX_USD=String(cap);
  return {...record,seq,env:restoredEnv,contract:normalized.contract,remaining:Math.min(record.remaining,accounting.remaining),costBudget:accounting.costBudget};
}

export function acquireForkLineage({workspace,thread,budget}={}) {
  if(!thread?.forkLineage)return null;
  const {file,value}=ledger(workspace,thread.forkLineage),lock=file+".lock",owner=randomBytes(16).toString("hex");
  if(!Number.isSafeInteger(thread.forkRemaining)||thread.forkRemaining<0||value.costBudget.stopped||value.deadline!=null&&Date.now()>=value.deadline||value.remaining<=0||thread.forkRemaining===0)throw new Error("Original fork allowance is exhausted or unreadable");
  let descriptor;try{descriptor=fs.openSync(lock,"wx",0o600);fs.writeFileSync(descriptor,JSON.stringify({pid:process.pid,owner}));}catch{throw new Error("Fork lineage is active or its interrupted accounting needs inspection");}finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
  const remaining=Math.min(value.remaining,Number.isSafeInteger(thread.forkRemaining)?thread.forkRemaining:value.remaining);
  try {
    if(value.costBudget.capUsd!=null&&(budget.capUsd==null||value.costBudget.capUsd<budget.capUsd)){budget.capUsd=value.costBudget.capUsd;budget.enabled=true;}
    budget.seed(value.costBudget);budget.assertOpen();
  } catch(error){try{fs.unlinkSync(lock);}catch{}throw error;}
  let released=false;
  return {remaining,deadline:value.deadline,costBudget:value.costBudget,
    finish({iterations,failed=false}={}) {
      if(released)return;released=true;
      if(read(lock).owner!==owner)throw new Error("Fork lineage ownership changed");
      const used=failed||!Number.isSafeInteger(iterations)?remaining:Math.max(0,iterations),costBudget=budget.persisted();
      const next={...value,remaining:Math.max(0,value.remaining-used),costBudget};
      write(file,next);
      const latest=readThread(workspace,thread.id);
      if(latest)writeThread(workspace,{...latest,forkRemaining:Math.max(0,remaining-used),costBudget});
      fs.unlinkSync(lock);
    }
  };
}
