// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {boundedProcessTimeout,gitSpawnSync,venvAugmentedEnv} from './process.mjs';

// Dirty paths alone cannot see an unjournaled shell edit that an operator commits during correction.
// Observe tracked paths too, using native hidden Git and the existing run deadline, never a shell.
export function trackedContentPaths(root, env=process.env) {
  try {
    const result=gitSpawnSync(['-c','core.fsmonitor=false','ls-files','-z'],{cwd:root,env:venvAugmentedEnv(root,env),shell:false,windowsHide:true,maxBuffer:2*1024*1024,timeout:boundedProcessTimeout(10000,10000)});
    if(result.error||result.signal||result.status!==0)return null;
    const names=new TextDecoder('utf-8',{fatal:true}).decode(result.stdout).split('\0').filter(Boolean);
    return names.length>10000?null:names;
  } catch {return null;}
}

// Git publication changes the dirty set, not the source bytes. Retain observed paths for the whole
// assessment/correction interval, including the executor's recorded paths after publication.
// Same bounds as the existing plain-folder effects evidence; unknown observations fail closed.
export function createTrackedContentSnapshot(root,{files,ignore=()=>false,captureContents=false}={}) {
  const observed=new Set();
  return ()=>{
    try {
      if(fs.lstatSync(root).isSymbolicLink())return null;
      const names=files();if(!names)return null;
      for(const name of names) {
        if(typeof name!=='string'||path.isAbsolute(name)||path.win32.isAbsolute(name)||name.split(/[\\/]/).some(p=>p==='..'||!p))return null;
        if(!ignore(name))observed.add(name);
      }
      if(observed.size>10000)return null;
      const result=new Map(),contents=captureContents?new Map():null;let total=0;
      for(const name of observed) {
        let file=root,missing=false;
        for(const part of name.split(/[\\/]/)) {
          file=path.join(file,part);
          try {if(fs.lstatSync(file).isSymbolicLink())return null;}
          catch(error){if(error.code!=='ENOENT')throw error;missing=true;break;}
        }
        if(missing){result.set(name,'(missing)');contents?.set(name,null);continue;}
        let fd;
        try {
          fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
          const before=fs.fstatSync(fd);
          if(!before.isFile()||before.size>2*1024*1024||(total+=before.size)>32*1024*1024)return null;
          const buffer=Buffer.alloc(before.size+1),size=fs.readSync(fd,buffer,0,buffer.length,0),after=fs.fstatSync(fd);
          if(before.ino!==after.ino||before.mtimeMs!==after.mtimeMs||before.size!==after.size||size!==before.size)return null;
          result.set(name,createHash('sha256').update(JSON.stringify([before.mode&0o777,size])).update(buffer.subarray(0,size)).digest('hex'));
          contents?.set(name,buffer.subarray(0,size).toString('utf8'));
        } finally {if(fd!==undefined)fs.closeSync(fd);}
      }
      if(contents)Object.defineProperty(result,'readText',{value:name=>contents.get(name)});
      return result;
    } catch{return null;}
  };
}
