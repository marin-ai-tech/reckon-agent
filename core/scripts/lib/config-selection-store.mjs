// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.212 (Coddy config-commit review): one atomic operator-owned selection,
// never a second approval store and never workspace-controlled configuration.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomBytes} from 'node:crypto';
import {canonicalWorkspace,trustStorePath} from './trust.mjs';

export const configDigest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const inside=(root,file)=>{const rel=path.relative(root,file);return rel===''||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
const id=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export function configStorePath(root,env=process.env,create=false) {
  root=canonicalWorkspace(root);
  const parent=path.dirname(trustStorePath(env)),dir=path.join(parent,'config-selections');
  if(inside(root,path.resolve(dir)))throw Error('Configuration store must be outside the workspace');
  if(create)fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.existsSync(dir)) {
    const st=fs.lstatSync(dir),real=fs.realpathSync.native(dir);
    if(!st.isDirectory()||st.isSymbolicLink()||inside(root,real))throw Error('Unsafe configuration store');
  }
  return path.join(dir,configDigest(root)+'.json');
}
export function readConfigState(root,env=process.env) {
  const file=configStorePath(root,env),workspace=canonicalWorkspace(root);
  if(!fs.existsSync(file))return {v:1,workspace,generation:0,selection:null,receipts:[]};
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>256*1024)throw Error('Unsafe configuration state');
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
  const selection=s=>s===null||s&&Object.keys(s).length===2&&id(s.id)&&hex(s.digest);
  if(!value||Object.keys(value).sort().join(',')!=='generation,receipts,selection,v,workspace'||value.v!==1||value.workspace!==workspace||!Number.isSafeInteger(value.generation)||value.generation<0||!selection(value.selection)||!Array.isArray(value.receipts)||value.receipts.length>64)throw Error('Invalid configuration state');
  for(const r of value.receipts)if(!id(r.id)||!hex(r.digest)||!selection(r.before)||!selection(r.after)||!Number.isSafeInteger(r.generation)||r.generation>value.generation)throw Error('Invalid configuration receipt');
  return value;
}
export function configLockStatus(root,env=process.env) {
  const file=configStorePath(root,env)+'.lock';
  if(!fs.existsSync(file))return null;
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>4096)throw Error('Invalid configuration lock');
  const bytes=fs.readFileSync(file,'utf8'),owner=JSON.parse(bytes);let alive=true;
  if(owner.host!==os.hostname()||!Number.isSafeInteger(owner.pid)||owner.pid<=0)throw Error('Unverifiable configuration lock');
  try{process.kill(owner.pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}
  return {digest:configDigest(bytes),alive};
}
export function recoverConfigLock(root,expectedLock,expectedState,env=process.env) {
  const status=configLockStatus(root,env);
  if(!status)return {status:'unlocked'};
  if(status.alive||status.digest!==expectedLock||configDigest(readConfigState(root,env))!==expectedState)throw Error('Configuration lock recovery conflict');
  // No automatic expiry: PID reuse conservatively refuses recovery. Check exact
  // lock identity again; the dead owner's lock cannot be acquired by a writer.
  const rechecked=configLockStatus(root,env);
  if(!rechecked||rechecked.alive||rechecked.digest!==expectedLock)throw Error('Configuration lock changed');
  fs.unlinkSync(configStorePath(root,env)+'.lock');return {status:'unlocked'};
}
export function withConfigLock(root,env,action) {
  const file=configStorePath(root,env,true)+'.lock',nonce=randomBytes(16).toString('hex');
  let fd;try{fd=fs.openSync(file,'wx',0o600);}catch(e){if(e.code==='EEXIST')throw Error('Configuration transaction busy; inspect status before recovery');throw e;}
  try{fs.writeFileSync(fd,JSON.stringify({host:os.hostname(),pid:process.pid,nonce}));fs.fsyncSync(fd);fs.closeSync(fd);fd=null;return action();}
  finally{if(fd!==null&&fd!==undefined)fs.closeSync(fd);try{if(JSON.parse(fs.readFileSync(file,'utf8')).nonce===nonce)fs.unlinkSync(file);}catch{/* unknown lock stays for inspection */}}
}
export function writeConfigState(root,env,state,expectedDigest) {
  const file=configStorePath(root,env),temp=file+'.'+randomBytes(16).toString('hex')+'.tmp';
  let fd;try {
    fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(state)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=null;
    if(expectedDigest!==configDigest(readConfigState(root,env)))throw Error('Configuration state changed before commit');
    fs.renameSync(temp,file);
    // A failed directory flush has an uncertain durability outcome, not license
    // to reapply. The receipt is in the same rename as the selected profile.
    try{const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}}catch(e){if(process.platform!=='win32'||!['EINVAL','EPERM','EISDIR'].includes(e.code))throw e;}
  } finally {if(fd!==null&&fd!==undefined)fs.closeSync(fd);fs.rmSync(temp,{force:true});}
}
