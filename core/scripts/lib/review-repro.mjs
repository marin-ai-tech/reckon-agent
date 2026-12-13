// SPDX-License-Identifier: AGPL-3.0-or-later
// REV-2: project repro code runs only inside an already-present pinned local container image.
// A disposable no-checkout worktree records ownership; only its materialized source subtree is mounted.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {spawn} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import {resolveBoolFlag} from "./env.mjs";
import {gitSpawnSync,minimalExecEnv,terminateProcessTree} from "./process.mjs";
import {assessCommandRisk} from "./command-risk.mjs";
import {redactSecrets} from "./redact.mjs";
import {remainingRunTime} from "./run-deadline.mjs";

const CAP=Object.freeze({files:1000,fileBytes:262144,totalBytes:8*1024*1024,outputBytes:16384,wallMs:10000});
const sha=value=>createHash("sha256").update(value).digest("hex");
const imagePattern=/^[A-Za-z0-9][A-Za-z0-9._:/-]*@sha256:[a-f0-9]{64}$/;
const privatePath=/(?:^|\/)(?:\.git|\.reckon|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|node_modules|\.venv|venv)(?:\/|$)|(?:^|\/)\.env(?:[./]|$)|(?:secret|credential)|\.(?:pem|key|p12|pfx|keystore|jks)$/i;
const host=process.platform==="win32"?"npipe:////./pipe/docker_engine":"unix:///var/run/docker.sock";
function dockerExecutable() {
  // Do not resolve a project-supplied docker.exe/script from cwd or PATH while preparing an isolated review.
  const candidates=process.platform==="win32"?[path.join(process.env.ProgramFiles??"C:/Program Files","Docker/Docker/resources/bin/docker.exe")]:["/usr/bin/docker","/usr/local/bin/docker","/opt/homebrew/bin/docker","/Applications/Docker.app/Contents/Resources/bin/docker"];
  return candidates.find(file=>{try{return fs.statSync(file).isFile();}catch{return false;}})??null;
}
function refusal(reason,detail="") {return {status:"not-run",reason,detail,exit_code:null,proves_finding:false};}
function command(value) {
  let argv;try{argv=JSON.parse(String(value??""));}catch{return null;}
  if(!Array.isArray(argv)||argv.length<2||argv.length>16||!argv.every(arg=>typeof arg==="string"&&arg.length>0&&arg.length<=2048&&!/[\x00\r\n;&|<>`$]/.test(arg)))return null;
  if(!["node","python","python3","pytest"].includes(argv[0])||argv.some(arg=>["-e","--eval","-c","--require","--import","--loader","-r"].includes(arg)))return null;
  if(argv.some(arg=>arg.split(/[\\/]/).includes("..")||/^[\\/]|^[A-Za-z]:/.test(arg)))return null;
  if(assessCommandRisk(argv.map(arg=>JSON.stringify(arg)).join(" "),{workspaceRoot:"/workspace",home:"/nonexistent"}).blocked)return null;
  return argv;
}
function git(cwd,args,encoding="utf8") {
  const reply=gitSpawnSync(["-c","core.hooksPath=/dev/null","-c","core.fsmonitor=false","-c","submodule.recurse=false",...args],{cwd,env:minimalExecEnv(null,process.env),encoding,timeout:10000,maxBuffer:CAP.totalBytes+CAP.fileBytes,windowsHide:true,shell:false});
  if(reply.error||reply.status!==0)throw new Error("git snapshot operation failed");return reply.stdout;
}
function captureSource(root,target,env,output=null) {
  const revision=git(root,["rev-parse","HEAD"]).trim();
  const branch=target?.mode==="branch";
  const raw=branch?git(root,["ls-tree","-r","-z",revision]):git(root,["ls-files","--cached","--others","--exclude-standard","-z"]);
  const listed=raw.split("\0").filter(Boolean),files=[];let total=0;
  if(listed.length>CAP.files)throw new Error("snapshot-file-limit");
  for(const entry of [...new Set(listed)].sort()) {
    const match=branch?/^(\d+) blob ([a-f0-9]+)\t(.+)$/.exec(entry):null;
    if(branch&&!match)throw new Error("unsupported-snapshot-entry");
    const name=(branch?match[3]:entry).replaceAll("\\","/");
    if(privatePath.test(name))continue;
    if(!name||name.startsWith("/")||name.split("/").some(part=>!part||part===".."||part===".")||name.length>1024)throw new Error("invalid-snapshot-path");
    let bytes;
    if(branch) {
      if(!["100644","100755"].includes(match[1]))throw new Error("snapshot-link-refused");
      const size=Number(git(root,["cat-file","-s",match[2]]));if(!Number.isSafeInteger(size)||size>CAP.fileBytes)throw new Error("snapshot-file-limit");
      bytes=git(root,["cat-file","blob",match[2]],null);
    } else {
      const abs=path.resolve(root,name);if(!abs.startsWith(root+path.sep))throw new Error("snapshot-outside-workspace");
      if(!fs.existsSync(abs)){continue;}
      const info=fs.lstatSync(abs);if(!info.isFile()||fs.realpathSync(abs)!==abs)throw new Error("snapshot-link-refused");
      if(info.size>CAP.fileBytes)throw new Error("snapshot-file-limit");
      const fd=fs.openSync(abs,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
      try{const data=Buffer.alloc(CAP.fileBytes+1),size=fs.readSync(fd,data,0,data.length,0);if(size>CAP.fileBytes)throw new Error("snapshot-file-limit");bytes=data.subarray(0,size);}finally{fs.closeSync(fd);}
      const after=fs.lstatSync(abs);if(info.size!==after.size||info.mtimeMs!==after.mtimeMs||info.ino!==after.ino)throw new Error("snapshot-changed-during-copy");
    }
    total+=bytes.length;if(total>CAP.totalBytes)throw new Error("snapshot-byte-limit");
    const text=bytes.toString("utf8");if(redactSecrets(text,env)!==text)throw new Error("snapshot-secret-bound");
    files.push({path:name,sha256:sha(bytes),bytes:bytes.length});
    if(output){const dest=path.resolve(output,name);if(!dest.startsWith(output+path.sep))throw new Error("snapshot-outside-copy");fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes,{flag:"wx"});}
  }
  return {revision,mode:branch?"branch":"working-tree",files,sha256:sha(JSON.stringify({revision,files}))};
}
function docker(args,{env,signal,timeoutMs=3000,cleanup=false}={}) {
  if(signal?.aborted)return Promise.resolve({status:null,reason:"cancelled",stdout:"",stderr:""});
  const executable=dockerExecutable();if(!executable)return Promise.resolve({status:null,reason:"sandbox-unavailable",stdout:"",stderr:""});
  return new Promise(resolve=>{
    let stdout="",stderr="",count=0,reason=null;
    const child=spawn(executable,["--host",host,...args],{env:minimalExecEnv(null,env),shell:false,windowsHide:true,detached:process.platform!=="win32",stdio:["ignore","pipe","pipe"]});
    const stop=why=>{if(reason)return;reason=why;if(child.pid){try{terminateProcessTree(child.pid);}catch{}try{child.kill("SIGKILL");}catch{}}};
    const abort=()=>stop("cancelled");signal?.addEventListener("abort",abort,{once:true});if(signal?.aborted)abort();
    const timer=setTimeout(()=>stop("timeout"),Math.max(1,cleanup?timeoutMs:Math.min(timeoutMs,remainingRunTime())));
    child.stdout.setEncoding("utf8");child.stderr.setEncoding("utf8");
    for(const [stream,kind]of[[child.stdout,"stdout"],[child.stderr,"stderr"]])stream.on("data",text=>{count+=Buffer.byteLength(text);if(count>CAP.outputBytes){stop("output-limit");return;}if(kind==="stdout")stdout+=text;else stderr+=text;});
    child.on("error",error=>{reason=error.code==="ENOENT"?"sandbox-unavailable":"sandbox-start-failed";});
    child.on("close",status=>{clearTimeout(timer);signal?.removeEventListener("abort",abort);resolve({status,reason,stdout,stderr});});
  });
}
export async function prepareReviewReproduction({workspace,target,env=process.env,adapter=docker}={}) {
  if(!resolveBoolFlag(env,"RECKON_REVIEW_REPRO"))return null;
  const root=fs.realpathSync(workspace),argv=command(env.RECKON_REPRO_COMMAND),image=String(env.RECKON_REPRO_IMAGE??"");
  let record=refusal("sandbox-unavailable","Configure a present pinned image and an explicit bounded command; nothing is downloaded."),owned=null,checkout=null,source=null,initial=null,reviewSha=null,cid=null,registered=false,createAttempted=false;
  const name="reckon-repro-"+randomBytes(12).toString("hex");
  const runDocker=(args,options={})=>adapter(args,{env:minimalExecEnv(null,env),...options});
  const cleanContainer=async()=>{
    if(!createAttempted)return true;
    const removed=await runDocker(["rm","--force","--volumes",cid??name],{timeoutMs:3000,cleanup:true});
    // AutoRemove may have finished before explicit cleanup reaches the daemon.
    const absent=removed.status===0?true:await runDocker(["ps","--all","--quiet","--filter",`name=^/${name}$`],{timeoutMs:2000,cleanup:true}).then(r=>r.status===0&&r.stdout.trim()==="");
    if(absent){cid=null;createAttempted=false;}return absent;
  };
  const session={
    bindContext(content){
      reviewSha=sha(String(content??""));
      if(initial)try{if(captureSource(root,target,env).sha256!==initial.sha256)record=refusal("snapshot-changed-during-review");}catch{record=refusal("snapshot-unavailable");}
    },
    async run({signal}={}) {
      if(record.status!=="ready")return {...record,review_sha256:reviewSha};
      if(signal?.aborted||remainingRunTime()<=0)return {...refusal("cancelled-or-deadline"),review_sha256:reviewSha};
      // Verify the materialized bytes again: a stale or modified disposable tree is not the reviewed snapshot.
      try{for(const file of initial.files){const abs=path.resolve(source,file.path);if(fs.realpathSync(abs)!==abs||!fs.lstatSync(abs).isFile()||fs.statSync(abs).size!==file.bytes||sha(fs.readFileSync(abs))!==file.sha256)throw new Error();}}catch{return {...refusal("snapshot-changed"),review_sha256:reviewSha};}
      const ttl=Math.max(0.001,Math.min(10,remainingRunTime()/1000));
      const args=["create","--rm","--name",name,"--pull=never","--network=none","--read-only","--user=65534:65534","--ipc=none","--cap-drop=ALL","--security-opt=no-new-privileges","--memory=256m","--memory-swap=256m","--cpus=1","--pids-limit=64","--ulimit","nofile=1024:1024","--tmpfs","/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777","--mount",`type=bind,src=${source},dst=/workspace,readonly`,"--workdir","/workspace","--env","HOME=/tmp","--env","PYTHONNOUSERSITE=1","--label",`reckon.repro.owner=${name}`,"--entrypoint","timeout",record.image_id,"--signal=KILL","--kill-after=1s",`${ttl}s`,...argv];
      let observed;
      try {
        createAttempted=true;
        const created=await runDocker(args,{signal});
        if(created.status!==0||!/^([a-f0-9]{64})\s*$/.test(created.stdout))return {...refusal(created.reason??"container-create-failed"),snapshot_sha256:initial.sha256,review_sha256:reviewSha};
        cid=created.stdout.trim();
        const ran=await runDocker(["start","--attach",cid],{signal,timeoutMs:Math.min(CAP.wallMs,remainingRunTime())});
        // Docker's attached start waits for exit/removal and returns the container exit code.
        // 125/126/127 can instead describe Docker/entrypoint failures; do not interpret them as repro evidence.
        const valid=Number.isSafeInteger(ran.status)&&ran.status>=0&&ran.status<=255;
        const boundedTimeout=valid&&[124,137].includes(ran.status);
        const infrastructure=valid&&[125,126,127].includes(ran.status);
        observed={status:valid&&!ran.reason&&!boundedTimeout&&!infrastructure?"observed":"inconclusive",reason:ran.reason??(boundedTimeout?"runtime-timeout":infrastructure?"runtime-unavailable":valid?null:"completion-unavailable"),exit_code:valid?ran.status:null,
          command:argv.map(arg=>redactSecrets(arg,env)),snapshot_sha256:initial.sha256,review_sha256:reviewSha,image_id:record.image_id,container_id:cid,proves_finding:false,stdout:redactSecrets(ran.stdout,env).slice(0,CAP.outputBytes),stderr:redactSecrets(ran.stderr,env).slice(0,CAP.outputBytes)};
      } finally {
        const cleaned=await cleanContainer();if(observed)observed.container_cleaned=cleaned;
      }
      return observed;
    },
    async close(){
      if(!await cleanContainer())throw new Error("Owned container cleanup could not be confirmed");
      if(owned){
        const temp=fs.realpathSync(os.tmpdir());
        if(path.dirname(owned)!==temp||!path.basename(owned).startsWith("reckon-review-repro-")||fs.realpathSync(owned)!==owned)throw new Error("Owned repro directory changed; cleanup refused");
        if(registered){try{git(root,["worktree","unlock",checkout]);}catch{}try{git(root,["worktree","remove","--force",checkout]);}catch{throw new Error("Owned repro worktree cleanup failed");}}
        fs.rmSync(owned,{recursive:true,force:true});owned=null;
      }
    }
  };
  if(!argv){record=refusal("risk-rejected","Give RECKON_REPRO_COMMAND as a bounded interpreter/test argv JSON array; shell/eval/destructive forms are refused.");return session;}
  if(!imagePattern.test(image))return session;
  const available=await runDocker(["version","--format","{{.Server.Version}}"]);
  if(available.status!==0){record=refusal("sandbox-unavailable");return session;}
  const present=await runDocker(["image","inspect",image,"--format","{{json .}}"]);let info;try{info=JSON.parse(present.stdout);}catch{}
  if(present.status!==0||!/^sha256:[a-f0-9]{64}$/.test(info?.Id??"")||!Array.isArray(info?.RepoDigests)||!info.RepoDigests.some(digest=>typeof digest==="string"&&digest.endsWith(image.slice(image.indexOf("@"))))){record=refusal("pinned-image-unavailable","No image pull was attempted.");return session;}
  try {
    owned=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"reckon-review-repro-"));checkout=path.join(owned,"checkout");source=path.join(owned,"source");
    if(source.includes(","))throw new Error("unsupported-mount-path");
    const revision=git(root,["rev-parse","HEAD"]).trim();
    try{git(root,["worktree","add","--detach","--no-checkout","--lock",checkout,revision]);registered=true;}finally{if(!registered)registered=git(root,["worktree","list","--porcelain"]).split("\n").some(line=>line.startsWith("worktree ")&&path.resolve(line.slice(9))===checkout);}
    fs.mkdirSync(source);initial=captureSource(root,target,env,source);
    if(captureSource(root,target,env).sha256!==initial.sha256)throw new Error("snapshot-changed-during-copy");
    record={status:"ready",image_id:info.Id};
  } catch(error){record=refusal("snapshot-unavailable",String(error.message).slice(0,120));}
  return session;
}

export const REVIEW_REPRO_LIMITS=CAP;
