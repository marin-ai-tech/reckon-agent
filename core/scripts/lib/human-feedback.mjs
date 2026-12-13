// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import {createHash} from 'node:crypto';
import {redactSecrets} from './redact.mjs';
/** Local preferences are inspectable hypotheses, never objective credit or instructions granting authority. */
export function feedbackFile(root,{dataRoot=path.join(os.homedir(),'.reckon','pet-feedback')}={}){return path.join(dataRoot,createHash('sha256').update(fs.realpathSync.native(root)).digest('hex'),'feedback.json');}
export function readHumanFeedback(root,{env=process.env,dataRoot}={}){
 let fd;
 try{
  const file=feedbackFile(root,{dataRoot}),dir=path.dirname(file);
  for(let at=dir;;at=path.dirname(at)){if(fs.lstatSync(at).isSymbolicLink())return [];if(path.dirname(at)===at)break;}
  const info=fs.lstatSync(file);if(!info.isFile()||info.isSymbolicLink()||info.size>1_000_000)return [];
  fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));const stat=fs.fstatSync(fd);if(stat.ino!==info.ino||stat.size!==info.size)return [];
  const raw=fs.readFileSync(fd,'utf8');if(Buffer.byteLength(raw)>1_000_000)return [];
  const data=JSON.parse(raw);if(data.v!==1||!Array.isArray(data.records)||data.records.length>256)return [];
  const seen=new Set(),out=[];
  for(const r of data.records){
   if(!r||typeof r.job!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(r.job)||!Number.isSafeInteger(r.revision)||r.revision<1||r.id!==r.job+':'+r.revision||seen.has(r.id)||!Number.isSafeInteger(r.version)||r.version<1||r.origin!=='operator'||r.verifiedCorrectness!==false||!['praise','error','none'].includes(r.value)||!['quality','requirements','style','environment','provider'].includes(r.category)||typeof r.reason!=='string'||r.reason.length>300||typeof r.objectiveDone!=='boolean'||!Array.isArray(r.history)||r.history.length>8)return [];
   seen.add(r.id);out.push({id:r.id,job:r.job,revision:r.revision,version:r.version,value:r.value,category:r.category,reason:redactSecrets(r.reason,env),objectiveDone:r.objectiveDone,verifiedCorrectness:false,origin:'local-operator-preference',at:String(r.at??'').slice(0,40)});
  }return out;
 }catch{return [];}finally{if(fd!==undefined)fs.closeSync(fd);}
}
export function feedbackLearningCandidates(feedback,task=''){
 const words=new Set(String(task).toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu)??[]);
 return (feedback??[]).filter(r=>r.value!=='none'&&!['environment','provider'].includes(r.category)).map(r=>({
  id:r.id,version:r.version,kind:'human-feedback-candidate',status:'candidate',category:r.category,preference:r.value,text:r.reason||JSON.stringify({result:r.id,preference:r.value,needs:'inspect recorded trajectory and independent criteria before deriving a lesson'}),
  // Even a DONE receipt is context, not evidence that this new lesson transfers or is correct.
  priorRunDone:r.objectiveDone,verified:false,promoted:false,requires:['independent-criterion-evidence','reviewed-skill-candidate','bounded-baseline-comparison','held-out-transfer'],
  relevance:[...words].filter(w=>r.reason.toLowerCase().includes(w)).length
 })).filter(r=>!words.size||r.relevance>0).sort((a,b)=>b.relevance-a.relevance||b.version-a.version).slice(0,8);
}
