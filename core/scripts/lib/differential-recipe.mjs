// SPDX-License-Identifier: AGPL-3.0-or-later
// TEST-2: opt-in project serializers compare full normalized state, never just two exit codes.
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {isolateLaunch,sanitizeSubprocessEnv,terminateProcessTree} from "./process.mjs";
import {redactSecrets} from "./redact.mjs";

const LIMITS=Object.freeze({recipe:65_536,state:65_536,stimuli:16,depth:24,nodes:10_000,timeout:60_000});
const sha=value=>createHash("sha256").update(typeof value==="string"?value:JSON.stringify(value)).digest("hex");
const plain=value=>value!==null&&typeof value==="object"&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
function closed(value,keys,label) {if(!plain(value)||Object.keys(value).some(key=>!keys.includes(key)))throw new Error(`Invalid ${label}`);}
function boundedJson(value) {
  let nodes=0;
  const visit=(node,depth)=>{
    if(++nodes>LIMITS.nodes||depth>LIMITS.depth)throw new Error("State structure exceeds its bound");
    if(node===null||typeof node==="string"||typeof node==="boolean"||typeof node==="number"&&Number.isFinite(node))return;
    if(!Array.isArray(node)&&!plain(node))throw new Error("State is not plain JSON");
    for(const child of Object.values(node))visit(child,depth+1);
  };
  visit(value,0);if(Buffer.byteLength(JSON.stringify(value))>LIMITS.state)throw new Error("State exceeds 64 KiB");return value;
}
function pointer(text) {
  if(typeof text!=="string"||text.length>512||!text.startsWith("/")||/~(?![01])/.test(text))throw new Error("Invalid normalization pointer");
  const parts=text.slice(1).split("/").map(part=>part.replaceAll("~1","/").replaceAll("~0","~"));
  if(parts.some(part=>["__proto__","prototype","constructor"].includes(part)))throw new Error("Invalid normalization pointer");return parts;
}
function stable(value) {
  if(Array.isArray(value))return value.map(stable);
  return plain(value)?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
}
function normalize(state,recipe) {
  const copy=JSON.parse(JSON.stringify(boundedJson(state)));
  for(const key of ["ignore_paths","sort_arrays"])for(const text of recipe.normalization[key]) {
    const parts=pointer(text),leaf=parts.pop();let parent=copy;
    for(const part of parts){if(!parent||typeof parent!=="object"||!Object.hasOwn(parent,part)){parent=null;break;}parent=parent[part];}
    if(!parent||typeof parent!=="object"||!Object.hasOwn(parent,leaf))continue;
    if(key==="ignore_paths")delete parent[leaf];
    else {if(!Array.isArray(parent[leaf]))throw new Error("sort_arrays path is not an array");parent[leaf]=parent[leaf].map(stable).sort((a,b)=>{const left=JSON.stringify(a),right=JSON.stringify(b);return left<right?-1:left>right?1:0;});}
  }
  return stable(copy);
}
export function validateDifferentialRecipe(value) {
  closed(value,["v","project","serializer","backends","stimuli","compare_paths","normalization","timeout_ms"],"differential recipe");
  if(value.v!==1||typeof value.project!=="string"||!value.project.trim()||value.project.length>120||typeof value.serializer!=="string"||!value.serializer.trim()||value.serializer.length>120)throw new Error("Recipe project and full-state serializer are required");
  closed(value.backends,["left","right"],"backend pair");
  for(const key of ["left","right"]) {
    const argv=value.backends[key];
    if(!Array.isArray(argv)||argv.length<1||argv.length>16||!argv.every(arg=>typeof arg==="string"&&arg.length>0&&arg.length<=4096&&!/[\x00\r\n]/.test(arg))||argv[0].startsWith("-"))throw new Error("Both explicit backend argv arrays are required");
  }
  if(!Array.isArray(value.stimuli)||!value.stimuli.length||value.stimuli.length>LIMITS.stimuli)throw new Error("Recipe needs 1..16 frozen stimuli");
  const ids=new Set();
  for(const stimulus of value.stimuli) {
    closed(stimulus,["id","seed","input"],"stimulus");
    if(typeof stimulus.id!=="string"||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(stimulus.id)||ids.has(stimulus.id)||!Number.isSafeInteger(stimulus.seed)||!Object.hasOwn(stimulus,"input"))throw new Error("Each stimulus needs a unique id, deterministic seed and input");
    ids.add(stimulus.id);boundedJson(stimulus.input);
  }
  if(JSON.stringify(value.compare_paths)!=='[""]')throw new Error('Full-state recipe v1 requires compare_paths: [""] (the complete serializer state)');
  closed(value.normalization,["ignore_paths","sort_arrays"],"explicit normalization");
  for(const key of ["ignore_paths","sort_arrays"]){if(!Array.isArray(value.normalization[key])||value.normalization[key].length>16)throw new Error("Explicit normalization lists are required");value.normalization[key].forEach(pointer);}
  if(!Number.isInteger(value.timeout_ms)||value.timeout_ms<100||value.timeout_ms>LIMITS.timeout)throw new Error("Recipe timeout must be 100..60000 ms");
  if(Buffer.byteLength(JSON.stringify(value))>LIMITS.recipe)throw new Error("Recipe exceeds 64 KiB");
  return JSON.parse(JSON.stringify(value));
}
export function readDifferentialRecipe(workspace,file) {
  const root=fs.realpathSync(workspace),abs=path.resolve(root,file);
  if(!abs.startsWith(root+path.sep)||fs.realpathSync(abs)!==abs||!fs.lstatSync(abs).isFile()||fs.statSync(abs).size>LIMITS.recipe)throw new Error("Recipe must be a contained regular project file up to 64 KiB");
  const fd=fs.openSync(abs,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));let bytes;
  try {const buffer=Buffer.alloc(LIMITS.recipe+1),size=fs.readSync(fd,buffer,0,buffer.length,0);if(size>LIMITS.recipe)throw new Error("Recipe exceeds 64 KiB");bytes=buffer.subarray(0,size);}finally{fs.closeSync(fd);}
  return validateDifferentialRecipe(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
}
function runBackend(argv,{cwd,input,deadline,env,signal}) {
  if(signal?.aborted||Date.now()>=deadline)return Promise.resolve({status:"not-run",reason:signal?.aborted?"cancelled":"deadline",exit_code:null});
  return new Promise(resolve=>{
    const stdoutChunks=[];let stderr="",count=0,reason=null,finished=false;
    // ENG-36: a recipe backend is project code.
    const planned=isolateLaunch({file:argv[0],args:argv.slice(1),shell:false,cwd,env:sanitizeSubprocessEnv(env)},{isolation:{root:cwd,write:true,env}});
    if(planned.refused){resolve({status:"not-run",reason:"isolation-refused",exit_code:null,stderr:planned.refused});return;}
    const launch=planned.spec;
    const child=spawn(launch.file,launch.args,{cwd:launch.cwd,env:launch.env,shell:launch.shell,windowsHide:true,detached:process.platform!=="win32",stdio:["pipe","pipe","pipe"]});
    const stop=why=>{if(reason)return;reason=why;if(child.pid){try{terminateProcessTree(child.pid);}catch{}try{child.kill("SIGKILL");}catch{}}};
    const onAbort=()=>stop("cancelled");signal?.addEventListener("abort",onAbort,{once:true});
    if(signal?.aborted)onAbort();
    const timer=setTimeout(()=>stop("deadline"),Math.max(1,deadline-Date.now()));
    const finish=record=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener("abort",onAbort);resolve(record);};
    child.stderr.setEncoding("utf8");child.stdin.on("error",()=>{});
    for(const [stream,key]of[[child.stdout,"stdout"],[child.stderr,"stderr"]])stream.on("data",text=>{count+=Buffer.byteLength(text);if(count>LIMITS.state*2){stop("output-limit");return;}if(key==="stdout")stdoutChunks.push(text);else stderr+=text;});
    child.on("error",error=>{reason=error.code==="ENOENT"?"backend-unavailable":"backend-start-failed";});
    child.on("close",code=>{let stdout="";try{stdout=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(stdoutChunks));}catch{reason??="invalid-utf8";}finish({status:reason?"inconclusive":code===0?"completed":"failed",reason,exit_code:code,stdout,stderr:redactSecrets(stderr,env).slice(0,2048)});});
    child.stdin.end(JSON.stringify(input)+"\n");
  });
}
function differences(left,right,prefix="",out=[]) {
  if(out.length>=16||JSON.stringify(left)===JSON.stringify(right))return out;
  if(plain(left)&&plain(right)||Array.isArray(left)&&Array.isArray(right)) {
    const keys=[...new Set([...Object.keys(left),...Object.keys(right)])].sort();
    for(const key of keys){if(out.length>=16)break;const location=prefix+"/"+key.replaceAll("~","~0").replaceAll("/","~1");if(!Object.hasOwn(left,key)||!Object.hasOwn(right,key))out.push(location);else differences(left[key],right[key],location,out);}
  } else out.push(prefix||"");return out;
}
export async function runDifferentialRecipe({workspace,recipe,execute=false,env=process.env,signal}={}) {
  const frozen=validateDifferentialRecipe(recipe),digest=sha(frozen);
  const report={v:1,project:frozen.project,recipe_sha256:digest,readiness:"field-prerequisite-open",fieldVerified:false,status:"ready-not-run",results:[],limitations:["Second genuine dual-backend project and project-owned full-state serializer have not been established by this tool."]};
  if(!execute)return report;
  const deadline=Date.now()+frozen.timeout_ms;
  for(const stimulus of frozen.stimuli) {
    const record={stimulus:stimulus.id,seed:stimulus.seed,backends:{},status:"inconclusive",differences:[]};report.results.push(record);
    const states={};
    for(const side of ["left","right"]) {
      const observed=await runBackend(frozen.backends[side],{cwd:workspace,input:{v:1,serializer:frozen.serializer,...stimulus},deadline,env,signal});
      record.backends[side]={status:observed.status,reason:observed.reason??null,exit_code:observed.exit_code,stderr:observed.stderr??""};
      if(observed.status!=="completed")continue;
      try {
        const value=JSON.parse(observed.stdout);closed(value,["v","serializer","stimulus","seed","full_state","state"],"serializer reply");
        if(value.v!==1||value.serializer!==frozen.serializer||value.stimulus!==stimulus.id||value.seed!==stimulus.seed||value.full_state!==true||!Object.hasOwn(value,"state"))throw new Error("Missing or mismatched project full-state serialization");
        states[side]=normalize(value.state,frozen);record.backends[side].state_sha256=sha(states[side]);
      } catch {record.backends[side].status="inconclusive";record.backends[side].reason="invalid-serializer-reply";}
    }
    if(Object.hasOwn(states,"left")&&Object.hasOwn(states,"right")) {record.differences=differences(states.left,states.right).map(text=>redactSecrets(text,env).slice(0,512));record.status=record.differences.length?"state-mismatch":"equal";}
    if(signal?.aborted||Date.now()>=deadline)break;
  }
  report.status=report.results.some(record=>record.status==="state-mismatch")?"state-mismatch":report.results.length===frozen.stimuli.length&&report.results.every(record=>record.status==="equal")?"equal":"inconclusive";
  return report;
}
