// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-23, v3.202.0: a recycled PID cannot authorize cancellation. The private
// live slot also prevents an old job from stopping its process's successor.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { terminateProcessTree } from "./process.mjs";
import { resolveStateRoot } from "./state.mjs";

const validId = id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
// Copies of the module must share one slot even after a wall-clock correction.
const startedAt = globalThis[Symbol.for("reckon.processBirth.v1")] ??= Math.round(Date.now() - process.uptime() * 1000);
const active = globalThis[Symbol.for("reckon.activeRunOwners.v1")] ??= new Map();
const canonical = cwd => fs.realpathSync(cwd);
const hash = value => createHash("sha256").update(value).digest("hex");
const probeEnv=()=>Object.fromEntries(Object.entries(process.env).filter(([key])=>!/API_?KEY|_KEY$|_TOKEN|_SECRET|PASSWORD/i.test(key)));
let osProof;

// Stored PIDs are not process identities. Probe only on explicit cancellation,
// never once per status row. Windows pins the process handle through taskkill.
export function terminateOwnedWorker(owner, id, { platform = process.platform, run = spawnSync, kill = terminateProcessTree } = {}) {
  if (!validId(id) || !Number.isInteger(owner?.pid) || owner.pid <= 0 || !Number.isFinite(owner.startedAt) ||
      typeof owner.script !== "string" || !path.isAbsolute(owner.script) || /[\r\n\0]/.test(owner.script)) return false;
  const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
  const mode=owner.mode??"task-worker";
  if(!/^[a-z][a-z0-9-]{0,47}$/.test(mode))return false;
  if(owner.jobId!==undefined&&owner.jobId!==id)return false;
  const sealedTitle=typeof owner.titleProof==="string"&&new RegExp('^reckon-'+mode+'-[a-f0-9-]{36}$').test(owner.titleProof)&&owner.jobId===id;
  const sealedWindows=/^\d{17,19}$/.test(owner.createdTicks??"")&&/^[a-f0-9]{64}$/.test(owner.commandSha??"")&&owner.jobId===id;
  if(mode!=="task-worker"&&(platform==="win32"?(!/^\d{17,19}$/.test(owner.createdTicks??"")||!/^[a-f0-9]{64}$/.test(owner.commandSha??"")):!new RegExp('^reckon-'+mode+'-[a-f0-9-]{36}$').test(owner.titleProof??"")))return false;
  if (platform === "win32") {
    const script = `$ErrorActionPreference='Stop';$p=$null;try {
try{$p=[Diagnostics.Process]::GetProcessById(${owner.pid})}catch [ArgumentException]{if(${sealedWindows?"$true":"$false"}){exit 0};exit 3};$null=$p.Handle;
$started=([DateTimeOffset]$p.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds();
$entry=Get-CimInstance Win32_Process -Filter 'ProcessId = ${owner.pid}';
$ageOk=[Math]::Abs($started-${Math.round(owner.startedAt)}) -le 2000;
if(${literal(owner.createdTicks??"")} -ne ''){$ageOk=$p.StartTime.ToUniversalTime().Ticks.ToString() -eq ${literal(owner.createdTicks??"")}};
$scriptOk=$null -ne $entry.CommandLine -and $entry.CommandLine.IndexOf(${literal(owner.script)},[StringComparison]::OrdinalIgnoreCase) -ge 0;
$argsOk=$entry.CommandLine -match '(?:^|[\\s\"])task-worker(?:[\\s\"]|$)' -and $entry.CommandLine -match ('(?:^|[\\s\"])--job-id[\"]?\\s+[\"]?'+[Regex]::Escape(${literal(id)})+'(?:[\\s\"]|$)');
if(${literal(mode)} -ne 'task-worker' -or ${sealedWindows?"$true":"$false"}){
$commandSha=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::Unicode.GetBytes($entry.CommandLine)))).Replace('-','').ToLowerInvariant();
$scriptOk=$commandSha -eq ${literal(owner.commandSha??"")};
if(${literal(mode)} -ne 'task-worker'){$argsOk=$entry.CommandLine -match ('(?:^|[\\s\"])'+[Regex]::Escape(${literal(mode)})+'(?:[\\s\"]|$)')};
};
if (!$ageOk -or !$scriptOk -or !$argsOk -or $p.HasExited) { exit 3 };
& ($env:SystemRoot+'\\System32\\taskkill.exe') /PID ${owner.pid} /T /F >$null 2>&1;
if($LASTEXITCODE -ne 0 -or !$p.WaitForExit(1000)){exit 3};exit 0
} catch { exit 3 } finally { if($null -ne $p){$p.Dispose()} }`;
    const result = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { encoding: "utf8", windowsHide: true, shell: false, timeout: 5000, maxBuffer: 16384, env:probeEnv() });
    return result.status === 0 && !result.error;
  }
  const result = run("ps", ["-p", String(owner.pid), "-o", "lstart=", "-o", "args="],
    { encoding: "utf8", windowsHide:true, shell: false, timeout: 3000, maxBuffer: 16384, env: { ...probeEnv(), LC_ALL: "C" } });
  // FEEDBACK (HeadlessHost replay): the native host can close its pinned handle
  // before the concurrent CLI cancel probes it. A sole sealed live receipt plus
  // a clean OS "no such PID" is completed cancellation; a probe error is not.
  if(sealedTitle&&!result.error&&result.status===1&&!String(result.stdout??"").trim()&&!String(result.stderr??"").trim())return true;
  const match = result.status === 0 && !result.error && String(result.stdout).trim().match(/^(.{24})\s+(.*)$/s);
  const command = match?.[2] ?? "";
  const tokens = command.match(/(?:[^\s"]+|"[^"]*")+/g)?.map(s => s.replace(/^"|"$/g, "")) ?? [];
  const flag = tokens.indexOf("--job-id");
  const sealed=sealedTitle;
  const modeOk=sealed?command===owner.titleProof:mode==="task-worker"&&tokens.includes("task-worker")&&flag>=0&&tokens[flag+1]===id;
  const birth=match?Date.parse(match[1]):NaN;
  const birthOk=Number.isSafeInteger(owner.osStartedAt)?birth===owner.osStartedAt:Math.abs(birth-owner.startedAt)<=2000;
  if (!match || !Number.isFinite(birth) || !birthOk ||
      (!sealed&&!command.includes(owner.script)) || !modeOk) return false;
  if(kill(owner.pid).delivered!==true)return false;
  // FEEDBACK (Arcade cancellation): delivery is not proof of termination.
  // Bound confirmation; a live/uncertain target leaves its receipt recoverable.
  const deadline=performance.now()+1000;
  do {
    const state=run("ps",["-p",String(owner.pid),"-o","stat="],{encoding:"utf8",windowsHide:true,shell:false,timeout:1000,maxBuffer:1024,env:{...probeEnv(),LC_ALL:"C"}});
    if(!state.error&&(state.status===1||state.status===0&&/^Z/.test(String(state.stdout).trim())))return true;
    if(state.error||state.status!==0)return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
  }while(performance.now()<deadline);
  return false;
}

/**
 * Is the process behind a stored owner gone? `kill(pid, 0)` alone is not enough: after a reboot the PID may belong to
 * another process, and the action would look alive for ever. A worker born before this boot is gone. With `probe` the
 * OS birth time of the PID is compared too. Only a clear mismatch counts; an unanswered probe means "still there".
 */
export function ownerGone(owner,{probe=false,isAlive,bootAt=Date.now()-os.uptime()*1000,platform=process.platform,run=spawnSync}={}) {
  if(!isAlive(owner?.pid))return true;
  if(owner.pid===process.pid)return false;
  // Two minutes of slack: a clock correction after boot must not make live work look interrupted.
  if(Number.isFinite(owner.startedAt)&&owner.startedAt<bootAt-120_000)return true;
  if(!probe||!Number.isFinite(owner.startedAt))return false;
  let birth=NaN;
  if(platform==="win32"){
    const code=`$ErrorActionPreference='Stop';([DateTimeOffset][Diagnostics.Process]::GetProcessById(${Number(owner.pid)}).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()`;
    const r=run("powershell.exe",["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(code,"utf16le").toString("base64")],{encoding:"utf8",windowsHide:true,shell:false,timeout:5000,maxBuffer:1024,env:probeEnv()});
    if(r.status===0&&!r.error&&/^\d+$/.test(String(r.stdout).trim()))birth=Number(String(r.stdout).trim());
  }else{
    const r=run("ps",["-p",String(owner.pid),"-o","lstart="],{encoding:"utf8",windowsHide:true,shell:false,timeout:3000,maxBuffer:1024,env:{...probeEnv(),LC_ALL:"C"}});
    if(r.status===0&&!r.error)birth=Date.parse(String(r.stdout).trim());
  }
  return Number.isFinite(birth)&&Math.abs(birth-(owner.osStartedAt??owner.startedAt))>10_000;
}

export function currentRunIdentity({platform=process.platform,run=spawnSync}={}) {
  const script = path.resolve(process.argv[1] ?? "");
  const mode = process.argv[2] ?? "";
  const cli=path.basename(script) === "reckon-companion.mjs" && /^[a-z][a-z0-9-]{0,47}$/.test(mode);
  if(cli&&osProof===undefined){
    if(platform==="win32"){
      // Node normalizes argv[1], while Windows may retain a relative launch path.
      // Seal the actual OS command line; never store its potentially private text.
      const code=`$ErrorActionPreference='Stop';$p=[Diagnostics.Process]::GetProcessById(${process.pid});$c=(Get-CimInstance Win32_Process -Filter 'ProcessId = ${process.pid}').CommandLine;if([string]::IsNullOrEmpty($c)){exit 3};$h=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::Unicode.GetBytes($c)))).Replace('-','').ToLowerInvariant();@{ticks=$p.StartTime.ToUniversalTime().Ticks.ToString();commandSha=$h}|ConvertTo-Json -Compress`;
      const r=run('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true,shell:false,timeout:5000,maxBuffer:1024,env:probeEnv()});
      let proof;try{proof=JSON.parse(String(r.stdout??''));}catch{/* fail closed below */}
      // A busy CIM provider must not abort unrelated work. Missing proof still
      // fails the mandatory cancellation guard, without increasing this deadline.
      if(r.status===0&&!r.error&&/^\d{17,19}$/.test(proof?.ticks??'')&&/^[a-f0-9]{64}$/.test(proof?.commandSha??''))osProof={createdTicks:proof.ticks,commandSha:proof.commandSha};else osProof={};
    }else{
      const previous=process.title,tag='reckon-'+mode+'-'+randomUUID();process.title=tag;
      const r=run('ps',['-p',String(process.pid),'-o','lstart=','-o','args='],{encoding:'utf8',windowsHide:true,shell:false,timeout:3000,maxBuffer:16384,env:{...probeEnv(),LC_ALL:'C'}});
      const proof=r.status===0&&String(r.stdout).trim().match(/^(.{24})\s+(.*)$/s),birth=proof?Date.parse(proof[1]):NaN;
      if(proof&&proof[2]===tag&&Number.isSafeInteger(birth))osProof={titleProof:tag,osStartedAt:birth};else{process.title=previous;osProof={};}
    }
  }
  return { pid: process.pid, startedAt, script, mode, cli,...(cli?osProof:{}) };
}
function directory() {
  const dir = path.join(resolveStateRoot(), "process-owners-" + hash(os.userInfo().username).slice(0,16));
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.lstatSync(dir).isSymbolicLink())throw Error("job-owner-linked-state");
  return dir;
}
function slot(owner) {
  if(!Number.isSafeInteger(owner?.pid)||owner.pid<=0||!Number.isSafeInteger(owner.startedAt)||owner.startedAt<=0)throw Error("job-cancel-unverified: invalid process identity");
  return path.join(directory(),owner.pid+"-"+owner.startedAt+".json");
}
function read(file) {
  if(!fs.existsSync(file))return null;
  if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>131072)throw Error("job-cancel-unverified: invalid live receipt");
  const row=JSON.parse(fs.readFileSync(file,"utf8"));
  if(row.v!==1||!Array.isArray(row.runs)||row.runs.length>32)throw Error("job-cancel-unverified: invalid live receipt");
  return row;
}
function write(file,runs) {
  if(!runs.length){fs.rmSync(file,{force:true});return;}
  const text=JSON.stringify({v:1,runs})+"\n";if(Buffer.byteLength(text)>131072)throw Error("job-owner-record-too-large");
  const tmp=file+"."+randomUUID()+".tmp";
  try{const fd=fs.openSync(tmp,"wx",0o600);try{fs.writeFileSync(fd,text);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,file);}finally{fs.rmSync(tmp,{force:true});}
}
function locked(file,fn) {
  let fd;try{fd=fs.openSync(file+".lock","wx",0o600);}catch(e){if(e.code==="EEXIST")throw Error("job-owner-busy");throw e;}
  try{return fn();}finally{fs.closeSync(fd);fs.unlinkSync(file+".lock");}
}
function prune(dir) {
  const names=fs.readdirSync(dir).filter(n=>/^\d+-\d+\.json$/.test(n));
  if(names.length<128)return;
  for(const name of names){const pid=Number(name.split("-")[0]);try{process.kill(pid,0);}catch(e){if(e.code==="ESRCH"){const file=path.join(dir,name);try{locked(file,()=>{if(read(file))fs.unlinkSync(file);});}catch{/* retain uncertain state */}}}}
  if(fs.readdirSync(dir).filter(n=>n.endsWith(".json")).length>=256)throw Error("job-owner-registry-full");
}
export function registerRunOwner(cwd,id,{identity=currentRunIdentity()}={}) {
  if(!validId(id))throw Error("job-owner-invalid-id");
  const file=slot(identity),workspace=canonical(cwd);
  const owner={...identity,v:1,workspace,jobId:id,token:randomUUID()};
  prune(path.dirname(file));
  locked(file,()=>{
    const runs=new Map(active.get(file)??[]);if(runs.size>=32)throw Error("job-owner-shared-limit");
    runs.set(owner.token,owner);write(file,[...runs.values()]);active.set(file,runs);
  });
  let released=false;
  return {owner,release(){
    if(released)return;released=true;
    const runs=active.get(file);runs?.delete(owner.token);if(!runs?.size)active.delete(file);
    try{locked(file,()=>write(file,[...(runs?.values()??[])]));}catch{/* cancel owns the lock; a successor must still acquire it */}
  }};
}
export function cancelRegisteredRun(cwd,id,receipt,{terminate=terminateOwnedWorker}={}) {
  if(!validId(id))throw Error("job-cancel-unverified: invalid job");
  const workspace=canonical(cwd);let owner=receipt;
  if(!owner){
    // Only an actual live registration can repair an old/missing job-file field.
    const dir=directory(),names=fs.readdirSync(dir).filter(n=>/^\d+-\d+\.json$/.test(n));
    if(names.length>256)throw Error("job-cancel-unverified: registry bound");
    const matches=names.flatMap(n=>read(path.join(dir,n))?.runs??[]).filter(r=>r.jobId===id&&r.workspace===workspace);
    if(matches.length!==1)throw Error("job-cancel-unverified: legacy run has no unique live owner receipt");
    owner=matches[0];
  }
  const file=slot(owner);
  return locked(file,()=>{
    const row=read(file),runs=row?.runs??[];
    const found=runs.find(r=>r.jobId===id&&r.workspace===workspace&&r.token===owner.token);
    if(!found||['v','pid','startedAt','script','mode','cli','workspace','jobId','token','createdTicks','commandSha','titleProof','osStartedAt'].some(key=>found[key]!==owner[key]))throw Error("job-cancel-unverified: live owner does not match");
    if(runs.length!==1||found.cli!==true)throw Error("job-cancel-unverified: shared or embedded process");
    if(!terminate(found,id))throw Error("job-cancel-unverified: process termination not verified");
    fs.rmSync(file,{force:true});active.delete(file);return true;
  });
}
