// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-24: reuse immutable setup only. Each scenario still runs real Git against
// an independent index/object database; no review/diff/status result is cached.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {after} from 'node:test';
const roots=new Set();
after(()=>{for(const root of roots){
  if(path.dirname(path.resolve(root))!==path.resolve(os.tmpdir())||!path.basename(root).startsWith('reckon-git-cache-')||fs.lstatSync(root).isSymbolicLink())throw Error('git-fixture-cleanup-owner');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export function gitFixtureSignature(cwd,message='init'){
  const files=[];
  const walk=(dir,rel='')=>{for(const name of fs.readdirSync(dir).sort()){if(!rel&&name==='.git')continue;const f=path.join(dir,name),key=rel+name,stat=fs.lstatSync(f);if(stat.isDirectory())walk(f,key+'/');else files.push([key,stat.mode&0o111,stat.isSymbolicLink()?fs.readlinkSync(f):sha(fs.readFileSync(f))]);}};
  walk(cwd);return sha(JSON.stringify([message,files]));
}
function git(cwd,args,options={}){
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/API_?KEY|_KEY$|_TOKEN|_SECRET|PASSWORD/i.test(key)));
  const r=spawnSync('git',args,{cwd,encoding:'utf8',windowsHide:true,shell:false,env,...options});
  if(r.error||r.status!==0)throw Error('git-fixture-failed: '+r.stderr);
  return r.stdout;
}
export function createGitFixturePool(){
  let root;const seeds=new Map();
  const base=()=>{
    if(!root){root=fs.mkdtempSync(path.join(os.tmpdir(),'reckon-git-cache-'));roots.add(root);const empty=path.join(root,'empty');fs.mkdirSync(empty);
      git(empty,['init','--initial-branch=main']);
      const hooks=path.join(root,'no-hooks');fs.mkdirSync(hooks);
      fs.appendFileSync(path.join(empty,'.git','config'),'\n[user]\n\temail = t@t.local\n\tname = T\n[core]\n\tfsmonitor = false\n\thooksPath = '+JSON.stringify(hooks.replaceAll('\\','/'))+'\n[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n');
    }return path.join(root,'empty','.git');
  };
  return {
    init(cwd){fs.cpSync(base(),path.join(cwd,'.git'),{recursive:true,errorOnExist:true,force:false});},
    commit(cwd,message='init'){
      const key=gitFixtureSignature(cwd,message);
      const ref=path.join(cwd,'.git','refs','heads','main');
      const initial=!fs.existsSync(ref)&&!fs.existsSync(path.join(cwd,'.git','packed-refs'));
      if(initial&&seeds.has(key)){
        const target=path.resolve(cwd,'.git');if(path.dirname(target)!==path.resolve(cwd)||fs.lstatSync(target).isSymbolicLink())throw Error('git-fixture-copy-owner');
        fs.rmSync(target,{recursive:true,force:true});fs.cpSync(seeds.get(key),target,{recursive:true});return;
      }
      git(cwd,['add','-A']);git(cwd,['commit','-m',message]);
      if(initial&&!seeds.has(key)){const destination=path.join(root,key);fs.cpSync(path.join(cwd,'.git'),destination,{recursive:true});seeds.set(key,destination);}
    }
  };
}

// Same append-only histories and exact Git commit objects as the old per-commit
// add/commit setup, imported in one process and with a real refreshed index.
export function importGitCommits(cwd,records){
  const match=fs.readFileSync(path.join(cwd,'.git','HEAD'),'utf8').match(/^ref: (refs\/heads\/[^\s]+)\s*$/);
  if(!match)throw Error('git-fixture-unborn-head');
  const chunks=[];const text=value=>chunks.push(Buffer.from(value));
  const data=bytes=>{text('data '+bytes.length+'\n');chunks.push(bytes);text('\n');};
  for(const [index,record]of records.entries()){
    const seconds=Math.floor(record.at/1000);text('commit '+match[1]+'\nmark :'+(index+1)+'\nauthor t <t@example.invalid> '+seconds+' +0000\ncommitter t <t@example.invalid> '+seconds+' +0000\n');
    data(Buffer.from(record.subject+'\n'));if(index)text('from :'+index+'\n');
    for(const rel of record.files){
      if(!/^[a-zA-Z0-9_./-]+$/.test(rel)||rel.split('/').includes('..')||path.isAbsolute(rel))throw Error('git-fixture-path');
      const file=path.join(cwd,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.appendFileSync(file,record.subject+'\n');
      text('M 100644 inline '+rel+'\n');data(fs.readFileSync(file));
    }text('\n');
  }
  git(cwd,['-c','maintenance.auto=false','fast-import','--quiet'],{input:Buffer.concat(chunks)});
  git(cwd,['reset','--mixed','--quiet','HEAD']);
}
