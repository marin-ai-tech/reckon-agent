// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.211 (Coddy turn-context/result-eviction review): project the request rather
// than destroying the run journal. Never an acceptance/authority store.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isEngineMemoryMessage} from './project-memory-store.mjs';

const REPRODUCIBLE=new Set(['read_file','search_text','list_directory']);
const READ_ONLY=new Set([...REPRODUCIBLE,'code_search','code_recall','outline_file','update_plan','finish','report_existing_check']);
const INTERNAL=Object.freeze(['_contextRead','_contextGeneration','_contextStale','_contextUnverified','_contextMemory']);
const UNVERIFIED=Symbol('bounded freshness check');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const contextInternalFields=INTERNAL;

export function memoryAfterHistory(messages,{position='tail',humanTask,projectHistory,enabled=true,snapshot}={}) {
  const memory=[],history=[];let prefix=true,insertion=0;
  for(const message of messages) {
    // An actual human message is never reclassified by marker-shaped text.
    if(message?.role==='user'&&message.content===humanTask)prefix=false;
    if((prefix||snapshot!==undefined)&&isEngineMemoryMessage(message)&&message.content!==humanTask) {
      if(!memory.length)insertion=history.length;
      memory.push(message);
    }
    else {history.push(message);if(message?.role!=='system')prefix=false;}
  }
  // The newest selected snapshot is inserted first by the engine. Older
  // snapshots remain in the journal, but cannot override it on the wire.
  if(snapshot===undefined&&position==='prefix'&&enabled&&memory.length===1&&!projectHistory)return messages;
  const projected=projectHistory?projectHistory(memory.length?history:messages):(memory.length?history:messages);
  const selected=snapshot===undefined?memory[0]:snapshot;
  if(!enabled||!selected)return projected;
  if(snapshot!==undefined){insertion=0;while(projected[insertion]?.role==='system')insertion++;}
  if(position==='prefix')return [...projected.slice(0,insertion),selected,...projected.slice(insertion)];
  return [...projected,selected];
}

export function createRequestHistory(workspaceRoot) {
  const view=[],originals=new WeakMap();let cursor=0,generation=0;
  const root=fs.realpathSync.native(workspaceRoot);
  const sync=journal=>{
    if(journal.length<cursor)throw Error('Canonical request journal must be append-only');
    for(;cursor<journal.length;cursor++) {
      const raw=journal[cursor],copy={...raw};view.push(copy);originals.set(copy,raw);
    }
    return view;
  };
  const observe=(message,name,result,evidence)=>{
    // Stamp only bytes actually delivered to the model, not an oversized result
    // that the existing serialization cap may have cut off.
    try {result=JSON.parse(message.content);}catch {result=null;}
    if(!READ_ONLY.has(name))generation++;
    if(name==='search_text'||name==='list_directory')message._contextGeneration=generation;
    if(name==='read_file'&&typeof result?.path==='string'&&/^[a-f0-9]{64}$/.test(evidence?.sha256??'')&&typeof result.content==='string'&&!result.error&&!result.outline_only) {
      message._contextRead={path:result.path,sha256:evidence.sha256};
    }
    return message;
  };
  const prepare=({enabled=true,stats,pendingPaths=new Set(),keepRecentTools=8}={})=>{
    const pins=new Set(),protectedCalls=new Set(),calls=new Map();
    const pending=new Set([...pendingPaths].map(p=>String(p).replaceAll('\\','/').replace(/^\.\//,'')));
    for(const message of view)for(const call of message.tool_calls??[]) {
      const name=call.function?.name;let args={};try{args=JSON.parse(call.function?.arguments??'{}');}catch{}
      calls.set(call.id,{name,args});
      if(enabled&&(!REPRODUCIBLE.has(name)||args.keep===true))protectedCalls.add(call.id);
      if(enabled&&name==='read_file'&&pending.has(String(args.path??'').replaceAll('\\','/').replace(/^\.\//,'')))protectedCalls.add(call.id);
      if(enabled&&REPRODUCIBLE.has(name)&&args.keep===true)pins.add(call.id);
    }
    if(!enabled)return {pins,protectedCalls};
    // A recent dedup reference must not outlive the verbatim read it refers to.
    // Keep all current ranges of that file while the reference is in use.
    const norm=file=>String(file??'').replaceAll('\\','/').replace(/^\.\//,'');
    const tools=view.filter(m=>m.role==='tool'),recent=new Set(tools.slice(-keepRecentTools));
    const references=[];
    for(const message of tools) {
      if(calls.get(message.tool_call_id)?.name!=='read_file'||message._contextStale)continue;
      let value;try{value=JSON.parse(message.content);}catch{continue;}
      if(value.unchanged!==true)continue;
      references.push({message,path:norm(value.path)});
      if(!recent.has(message)&&!pins.has(message.tool_call_id)&&!pending.has(norm(value.path)))continue;
      for(const target of tools)if(target._contextRead&&norm(target._contextRead.path)===norm(value.path)&&!target._contextStale) {
        const raw=originals.get(target);
        if(raw&&target.content!==raw.content)try {
          if(typeof JSON.parse(raw.content).content==='string') {
            if(stats)stats.savedCompactionChars=Math.max(0,(stats.savedCompactionChars??0)-Math.max(0,raw.content.length-target.content.length));
            target.content=raw.content;
          }
        }catch{}
        pins.add(target.tool_call_id);protectedCalls.add(target.tool_call_id);protectedCalls.add(message.tool_call_id);
      }
    }
    const hashes=new Map();let reads=0;
    const current=file=>{
      if(hashes.has(file))return hashes.get(file);
      let value=UNVERIFIED;
      if(reads++<32)try {
        const resolved=fs.realpathSync.native(path.resolve(root,file)),rel=path.relative(root,resolved);
        if(rel&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)) {
          const before=fs.lstatSync(resolved);
          // A formerly regular read can now be a directory/device/FIFO. Reject
          // it before opening: opening a FIFO can block the model dispatch.
          if(!before.isFile()){hashes.set(file,null);return null;}
          const fd=fs.openSync(resolved,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));
          try {const stat=fs.fstatSync(fd);if(stat.isFile()&&stat.ino===before.ino&&stat.dev===before.dev&&stat.size<=8*1024*1024&&fs.realpathSync.native(path.resolve(root,file))===resolved){const bytes=Buffer.alloc(stat.size+1),size=fs.readSync(fd,bytes,0,bytes.length,0);if(size===stat.size)value=sha(bytes.subarray(0,size));}}finally{fs.closeSync(fd);}
        } else value=null;
      } catch {value=null; /* unavailable is not current */ }
      hashes.set(file,value);return value;
    };
    let sourceChanged=false;const stalePaths=new Set();
    // Recent observations get the bounded filesystem budget first.
    for(let n=view.length-1;n>=0;n--) {
      const message=view[n],receipt=message._contextRead;
      if(message.role!=='tool')continue;
      if(message._contextStale){pins.delete(message.tool_call_id);protectedCalls.delete(message.tool_call_id);continue;}
      const info=calls.get(message.tool_call_id);
      let reason=null;
      if(receipt&&/^[a-f0-9]{64}$/.test(receipt.sha256??'')) {
        const digest=current(receipt.path);
        if(digest===UNVERIFIED) {
          try {const result=JSON.parse(message.content);result.context_freshness='not-verified: bounded freshness check; keep is not current-source evidence';message.content=JSON.stringify(result);}catch{}
          if(!message._contextUnverified&&stats)stats.projectionUnverified=(stats.projectionUnverified??0)+1;
          message._contextUnverified=true;continue;
        }
        if(digest!==receipt.sha256)reason=digest?'source bytes changed':'current source unavailable or outside the bounded freshness check';
      } else if(info?.name==='read_file'&&pins.has(message.tool_call_id)) {
        try {const result=JSON.parse(message.content);result.context_freshness='not-verified: no trusted read receipt; keep is not current-source evidence';message.content=JSON.stringify(result);}catch{}
      }
      if(reason) {
        message.content=`[Reckon result projection: ${reason}. Original retained in the run journal. Repeat the read/search/list only if current contents are needed; this placeholder is not read evidence.]`;
        message._contextStale=true;pins.delete(message.tool_call_id);protectedCalls.delete(message.tool_call_id);
        if(stats){stats.projectionInvalidations=(stats.projectionInvalidations??0)+1;stats.readDedupSeen?.clear();}
        if(receipt)sourceChanged=true;
        if(receipt)stalePaths.add(norm(receipt.path));
      }
    }
    for(const {message,path:file} of references)if(stalePaths.has(file)) {
      message.content='[Reckon result projection: referenced source snapshot is no longer current. Original retained in the run journal; repeat the read only if needed.]';
      message._contextStale=true;pins.delete(message.tool_call_id);protectedCalls.delete(message.tool_call_id);
    }
    if(sourceChanged)generation++;
    for(const message of view) {
      const name=calls.get(message.tool_call_id)?.name;
      if(message._contextStale||!['search_text','list_directory'].includes(name)||!Number.isSafeInteger(message._contextGeneration)||message._contextGeneration===generation)continue;
      message.content='[Reckon result projection: scope may have changed after a tool action or source invalidation. Original retained in the run journal; repeat the search/list only if current information is needed.]';
      message._contextStale=true;pins.delete(message.tool_call_id);protectedCalls.delete(message.tool_call_id);
      if(stats)stats.projectionInvalidations=(stats.projectionInvalidations??0)+1;
    }
    if(stats)stats.projectionPinned=pins.size;
    return {pins,protectedCalls};
  };
  return {sync,observe,prepare,original:message=>originals.get(message)??message};
}
