// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.192.0 (IDE screenshot77e412bb): wrapper success and final bare-Maven RED were different invocations.
// Resolve the same narrow host commands for tools and gates; never infer success or weaken arguments.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

// One task owns its bindings. Independent workspaces/learning trajectories never inherit another task's Maven.
const runtimes = new AsyncLocalStorage();
export const withCommandRuntimes = run => runtimes.run(new Map(), run);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function jarContains(file,entry){
 try{
  const bytes=fs.readFileSync(file);let end=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(bytes.readUInt32LE(i)===0x06054b50&&i+22+bytes.readUInt16LE(i+20)===bytes.length){end=i;break;}
  if(end<0||bytes.readUInt16LE(end+4)!==0||bytes.readUInt16LE(end+6)!==0)return false;
  const count=bytes.readUInt16LE(end+10),size=bytes.readUInt32LE(end+12),offset=bytes.readUInt32LE(end+16);if(!count||count>10000||offset+size!==end)return false;
  let at=offset,found=false;
  for(let i=0;i<count;i++){
   if(at+46>end||bytes.readUInt32LE(at)!==0x02014b50)return false;
   const name=bytes.readUInt16LE(at+28),extra=bytes.readUInt16LE(at+30),comment=bytes.readUInt16LE(at+32),local=bytes.readUInt32LE(at+42),compressed=bytes.readUInt32LE(at+20);
   if(at+46+name+extra+comment>end||local+30>offset||bytes.readUInt32LE(local)!==0x04034b50||local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28)+compressed>offset)return false;
   if(bytes.toString('utf8',at+46,at+46+name)===entry)found=true;at+=46+name+extra+comment;
  }return at===end&&found;
 }catch{return false;}
}
function literalFile(file, root) {
 try {
  const absolute=path.resolve(file), base=path.resolve(root??path.parse(absolute).root);
  const rel=path.relative(base,absolute); if(rel.startsWith('..')||path.isAbsolute(rel))return false;
  let at=base;if(fs.lstatSync(at).isSymbolicLink())return false;
  for(const part of rel.split(path.sep).filter(Boolean)){at=path.join(at,part);if(fs.lstatSync(at).isSymbolicLink())return false;}
  return fs.statSync(absolute).isFile()&&fs.statSync(absolute).size<=2*1024*1024;
 }catch{return false;}
}

/** Only a complete, unambiguous, already installed wrapper distribution; never downloads or picks a version. */
export function cachedMaven({env=process.env,platform=process.platform}={}) {
 const home=envValue(env,'MAVEN_USER_HOME')||path.join(envValue(env,'USERPROFILE')||envValue(env,'HOME')||'', '.m2');
 if(!path.isAbsolute(home))return null;
 const root=path.join(home,'wrapper','dists'), candidates=[];let visited=0;
 try {
  const walk=(dir,depth)=>{
   if(++visited>128)throw new Error('cache limit');
   if(fs.lstatSync(dir).isSymbolicLink())throw new Error('linked Maven cache');
   const entries=fs.readdirSync(dir,{withFileTypes:true});if(entries.length>128)throw new Error('cache limit');
   if(depth===3){
    const launcher=path.join(dir,'bin',platform==='win32'?'mvn.cmd':'mvn');
    const boot=path.join(dir,'boot'),lib=path.join(dir,'lib');
    if(!literalFile(launcher,home)||!safeLauncher(launcher)||!literalFile(path.join(dir,'conf','settings.xml'),home))return;
    if([boot,lib].some(p=>fs.lstatSync(p).isSymbolicLink()))throw new Error('linked distribution');
    const b=fs.readdirSync(boot).filter(n=>/^plexus-classworlds-[\w.-]+\.jar$/.test(n));
    const c=fs.readdirSync(lib).filter(n=>/^maven-core-[\w.-]+\.jar$/.test(n));
    if(b.length!==1||c.length!==1)return;
    const files=[launcher,path.join(boot,b[0]),path.join(lib,c[0]),path.join(dir,'conf','settings.xml')];
    if(files.some(f=>!literalFile(f,home)||fs.statSync(f).size===0))return;
    if(!jarContains(files[1],'org/codehaus/plexus/classworlds/launcher/Launcher.class')||!jarContains(files[2],'org/apache/maven/DefaultMaven.class'))return;
    candidates.push({file:launcher,via:'wrapper-cache',identityFiles:files});return;
   }
   for(const e of entries.sort((a,b)=>a.name.localeCompare(b.name))){
    if(e.isSymbolicLink())throw new Error('linked cache entry');
    if(e.isDirectory()&&(depth!==0||/^apache-maven-[0-9][\w.-]*$/.test(e.name)))walk(path.join(dir,e.name),depth+1);
   }
  };walk(root,0);
 }catch{return null;}
 return candidates.length===1?candidates[0]:null;
}

const ownFile=fileURLToPath(import.meta.url);
const envValue=(env,key)=>String(Object.entries(env??{}).find(([k])=>k.toLowerCase()===key.toLowerCase())?.[1]??'');
const isFile=file=>{try{return fs.statSync(file).isFile();}catch{return false;}};
// Native boundary probe: double quotes execute $(...) in a POSIX launcher path. Keep the executable literal.
const quote=(value,platform)=>platform==='win32'?'"'+String(value)+'"':"'"+String(value).replaceAll("'","'\\''")+"'";
const safeLauncher=value=>!/["%!\r\n]/.test(value);
const PRIVATE=/^(?:\.git|\.reckon|node_modules|\.ssh|\.aws|\.azure|\.gnupg|\.env(?:\..*)?)$/i;

// Harness study (2026-12-09): qwen ran `cmd 2>nul` on Linux, sh created a file named `nul` in the workspace, and
// the run reported DONE with that stray file in the diff. On a POSIX host a redirect to the Windows null device
// (`>nul`, `2>nul`, `>>NUL`, `&>nul`), outside quotes, means /dev/null. Nothing else in the line changes.
export function posixNullRedirects(command){
 const s=String(command??'');
 let out='',quote=null;
 for(let i=0;i<s.length;i++){
  const ch=s[i];
  if(quote){out+=ch;if(ch===quote)quote=null;continue;}
  if(ch==="'"||ch==='"'){quote=ch;out+=ch;continue;}
  if(ch==='>'){
   const m=s.slice(i).match(/^(>>?)\s*nul:?(?=$|[\s;&|)<>])/i);
   if(m){out+=m[1]+'/dev/null';i+=m[0].length-1;continue;}
  }
  out+=ch;
 }
 return out;
}

export function resolveHostCommand(command,{cwd=process.cwd(),env=process.env,platform=process.platform}={}){
 const requested=String(command??'');
 const original=platform==='win32'?requested:posixNullRedirects(requested);
 const unchanged={commandLine:original,requestedCommandLine:requested,resolution:null};
 const explicit=original.match(/^\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"']+))(\s[^\r\n]*)?$/);
 if(explicit){
  const raw=explicit[1]??explicit[2]??explicit[3],tail=explicit[4]??'';
  if(/^(?:mvn|mvnw)(?:\.cmd|\.exe)?$/i.test(path.basename(raw))&&(path.isAbsolute(raw)||/[\\/]/.test(raw)||/^mvnw(?:\.cmd)?$/i.test(raw))&&!/[&|<>^%!\r\n]/.test(tail)){
   const file=path.resolve(cwd,raw),key=path.resolve(cwd),bindings=runtimes.getStore(),prior=bindings?.get(key);
   if(!safeLauncher(file)||!literalFile(file))return {...unchanged,runtimeError:'The explicit Maven launcher is missing, unsafe or linked.'};
   if(prior&&(prior.file!==file||prior.files.some(f=>!literalFile(f.path)||digest(f.path)!==f.sha256)))return {...unchanged,runtimeError:'The explicit Maven launcher differs from the bound runtime; keep the agreed runtime for this run.'};
   const selected=prior??{file,via:'explicit',files:[{path:file,sha256:digest(file)}]};bindings?.set(key,selected);
   return {...unchanged,executable:file,resolution:'maven:'+selected.via,runtimeReceipt:{kind:'maven',cwd:key,via:selected.via,files:selected.files}};
  }
 }
 // A compound shell line keeps its own semantics. This adapter never guesses at pipelines, env expansion or flags.
 const m=original.match(/^\s*mvn(?:\.cmd)?(\s[^\r\n]*)?$/i);
 if(m&&!/[&|<>^%!\r\n]/.test(m[1]??'')){
  const names=platform==='win32'?['mvn.cmd','mvn.exe']:['mvn'];
  const wrapper=path.join(cwd,platform==='win32'?'mvnw.cmd':'mvnw');
  const candidates=[{file:wrapper,via:'project-wrapper'}];
  for(const key of ['MAVEN_HOME','M2_HOME']){const home=envValue(env,key).trim().replace(/^"|"$/g,'');if(home)for(const name of names)candidates.push({file:path.join(home,'bin',name),via:key});}
  for(const dir of envValue(env,'PATH').split(platform==='win32'?';':':').filter(Boolean))for(const name of names)candidates.push({file:path.join(dir.replace(/^"|"$/g,''),name),via:'PATH'});
  const key=path.resolve(cwd), bindings=runtimes.getStore();
  let selected=bindings?.get(key);
  if(selected){
   if(selected.files.some(f=>!literalFile(f.path)||digest(f.path)!==f.sha256))return {...unchanged,runtimeError:'The bound Maven runtime changed or disappeared; start a new run after checking the runtime.'};
  }else{
   if(fs.existsSync(wrapper)&&(!safeLauncher(wrapper)||!literalFile(wrapper)))return {...unchanged,runtimeError:'The project Maven wrapper is unsafe or linked; check the launcher before another run.'};
   const configured=['MAVEN_HOME','M2_HOME'].some(k=>envValue(env,k).trim());
   const candidate=candidates.find(c=>safeLauncher(c.file)&&literalFile(c.file))??(!configured?cachedMaven({env,platform}):null);
   if(!candidate&&configured)return {...unchanged,runtimeError:'Configured MAVEN_HOME/M2_HOME has no usable Maven launcher; check the runtime configuration.'};
   if(candidate){selected={...candidate,file:path.resolve(candidate.file),files:(candidate.identityFiles??[candidate.file]).map(file=>({path:path.resolve(file),sha256:digest(file)}))};bindings?.set(key,selected);}
  }
  if(selected)return {...unchanged,commandLine:quote(selected.file,platform)+(m[1]??''),resolution:'maven:'+selected.via,executable:selected.file,runtimeReceipt:{kind:'maven',cwd:key,via:selected.via,files:selected.files}};
 }
 if(platform==='win32'){
  // Only the field's literal read-only find shape. Windows find.exe is a text search, not POSIX traversal.
  const f=original.match(/^find\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"']+))\s+-name\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"']+))\s*$/);
  if(f){const dir=f[1]??f[2]??f[3],pattern=f[4]??f[5]??f[6];
   if(!/[&|<>^%!\r\n]/.test(dir+pattern)&&safeLauncher(process.execPath)&&safeLauncher(ownFile))return {...unchanged,commandLine:[process.execPath,ownFile,'--find',dir,pattern].map(value=>quote(value,platform)).join(' '),resolution:'windows:find-files'};
  }
 }
 return unchanged;
}

/** A gate's file-existence evidence must come from this workspace, with no private/link escape or empty green. */
export function discoverCommandFiles(cwd,directory,pattern,{maxEntries=10000,maxDepth=32}={}){
 const root=fs.realpathSync(cwd),raw=String(directory??''),parts=raw.replaceAll('\\','/').split('/').filter(Boolean);
 if(!raw||path.isAbsolute(raw)||path.win32.isAbsolute(raw)||parts.some(p=>p==='..'||PRIVATE.test(p)))throw new Error('file discovery requires a project-contained, non-private directory');
 if(!pattern||/[\\/\0\[\]{}]/.test(pattern))throw new Error('file discovery requires a basename pattern using only literal characters, * and ?');
 let at=root;
 for(const part of parts){at=path.join(at,part);if(fs.lstatSync(at).isSymbolicLink())throw new Error('file discovery refuses linked directories');}
 const start=path.resolve(at),rel=path.relative(root,fs.realpathSync(start));
 if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||rel.split(path.sep).some(p=>PRIVATE.test(p)))throw new Error('file discovery escaped the workspace');
 if(!fs.statSync(start).isDirectory())throw new Error('file discovery requires a directory');
 const re=new RegExp('^'+pattern.split('').map(c=>c==='*'?'.*':c==='?'?'.':c.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('')+'$');
 const out=[];let entries=0;
 function visit(dir,depth){
  if(depth>maxDepth)throw new Error('file discovery depth limit exceeded');
  for(const e of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   if(++entries>maxEntries)throw new Error('file discovery entry limit exceeded');
   if(PRIVATE.test(e.name))continue;
   const file=path.join(dir,e.name),st=fs.lstatSync(file);if(st.isSymbolicLink())continue;
   if(st.isDirectory())visit(file,depth+1);
   else if(st.isFile()&&re.test(e.name))out.push(path.relative(root,file).replaceAll('\\','/'));
  }
 }
 visit(start,0);
 if(!out.length)throw new Error('file discovery found no matching files');
 return out.sort();
}
if(process.argv[1]&&path.resolve(process.argv[1])===ownFile){
 try{if(process.argv.length!==5||process.argv[2]!=='--find')throw new Error('unsupported internal command');process.stdout.write(discoverCommandFiles(process.cwd(),process.argv[3],process.argv[4]).join('\n')+'\n');}
 catch(error){process.stderr.write('File discovery failed: '+String(error.message)+'\n');process.exitCode=1;}
}
