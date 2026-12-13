// SPDX-License-Identifier: AGPL-3.0-or-later
// TEST-3: admission and post-run regression budgets, separate from native pass/fail evidence.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const keyOf=(file,root)=>path.relative(root,path.resolve(root,file)).replaceAll('\\','/');
const fileKey=value=>typeof value==='string'&&/^core\/tests\/[A-Za-z0-9][A-Za-z0-9._-]*\.test\.mjs$/.test(value);
const counters=['tests','passed','failed','cancelled','skipped','suites','todo'];

export function policyProblems(policy,now=Date.now()) {
  const errors=[];
  if(!record(policy)||policy.version!==1||!record(policy.categories)||!record(policy.files)||!record(policy.inputs)||!Array.isArray(policy.exceptions)||!record(policy.baseline))return ['invalid test quota policy'];
  if(Object.keys(policy.files).length>2000||policy.exceptions.length>32)return ['test quota policy exceeds its bound'];
  if(!['win32','linux','darwin'].includes(policy.baseline.platform)||!['x64','arm64','ia32'].includes(policy.baseline.arch)||!Number.isSafeInteger(policy.baseline.nodeMajor)||policy.baseline.nodeMajor<18)errors.push('invalid quota baseline host');
  for(const [name,budget]of Object.entries(policy.categories)) {
    if(!/^[a-z][a-z-]{0,40}$/.test(name)||!record(budget)||!integer(budget.maxFiles)||!integer(budget.maxTests)||!Number.isFinite(budget.maxMs)||budget.maxMs<=0)errors.push('invalid category budget: '+name);
  }
  for(const [file,budget]of Object.entries(policy.files)) {
    if(!fileKey(file)||!record(budget)||!Object.hasOwn(policy.categories,budget.category)||typeof budget.scope!=='string'||!integer(budget.tests)||!Number.isFinite(budget.maxMs)||budget.maxMs<=0||!Number.isFinite(budget.baselineMs)||budget.baselineMs<0||!/^[a-f0-9]{64}$/.test(budget.sha256??''))errors.push('invalid file admission: '+file);
  }
  for(const [file,digest]of Object.entries(policy.inputs))if(typeof file!=='string'||file.includes('..')||!file.startsWith('core/')||!/^[a-f0-9]{64}$/.test(digest))errors.push('invalid shared test input: '+file);
  const ids=new Set();
  for(const exception of policy.exceptions) {
    if(!record(exception)){errors.push('invalid budget exception');continue;}
    const expires=typeof exception.expires==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(exception.expires)?Date.parse(exception.expires+'T23:59:59.999Z'):NaN;
    const named=['id','owner','reason'].every(field=>typeof exception[field]==='string'&&exception[field].trim().length>0&&exception[field].length<=500);
    const scoped=Object.hasOwn(policy.categories,exception.category)&&(exception.file===undefined||Object.hasOwn(policy.files,exception.file)&&policy.files[exception.file].category===exception.category);
    const numbers=['extraFiles','extraTests','extraMs'].every(field=>exception[field]===undefined||integer(exception[field]));
    if(!named||ids.has(exception.id)||!scoped||!numbers||!Number.isFinite(expires)||expires<now||expires-now>31*86400000||new Date(expires).toISOString().slice(0,10)!==exception.expires)errors.push('invalid or expired budget exception: '+String(exception.id??'?'));
    ids.add(exception.id);
  }
  return errors;
}

const allowance=(policy,category,field,file)=>policy.exceptions.filter(item=>item.category===category&&(file===undefined||item.file===file)).reduce((sum,item)=>sum+(item[field]??0),0);

export function checkTestPlan(policy,files,{root,read=file=>fs.readFileSync(path.join(root,file)),now=Date.now()}={}) {
  const errors=policyProblems(policy,now);if(errors.length)return errors;
  const counts={};
  for(const file of files) {
    const admission=Object.hasOwn(policy.files,file)?policy.files[file]:null;
    if(!admission){errors.push('unclassified test: '+file);continue;}
    counts[admission.category]=(counts[admission.category]??0)+1;
    try{if(hash(read(file))!==admission.sha256)errors.push('test admission needs review: '+file);}catch{errors.push('test input unavailable: '+file);}
  }
  for(const [file,digest]of Object.entries(policy.inputs))try{if(hash(read(file))!==digest)errors.push('shared test input needs review: '+file);}catch{errors.push('shared test input unavailable: '+file);}
  for(const [category,count]of Object.entries(counts))if(count>policy.categories[category].maxFiles+allowance(policy,category,'extraFiles'))errors.push('file quota exceeded: '+category);
  return errors;
}

export function assessTestQuotas(policy,events,{root,files,platform=process.platform,arch=process.arch,nodeMajor=Number(process.versions.node.split('.')[0]),now=Date.now()}={}) {
  const errors=policyProblems(policy,now),observed=new Map(),fallback=new Map();
  if(errors.length)return {ok:false,errors,categories:{},timing:'unverified'};
  const selected=new Set(files);
  for(const event of events) {
    if(event.truncated){errors.push('test metrics truncated');continue;}
    if(typeof event.file!=='string')continue;
    const file=keyOf(event.file,root);if(!selected.has(file))continue;
    if(event.event==='test:summary'&&record(event.counts)) {
      if(observed.has(file)){errors.push('duplicate file metrics: '+file);continue;}
      observed.set(file,{counts:event.counts,ms:event.durationMs});
    } else if(['test:pass','test:fail'].includes(event.event)&&event.type!=='suite') {
      const item=fallback.get(file)??{counts:Object.fromEntries(counters.map(key=>[key,0])),ms:null};
      item.counts.tests++;
      item.counts[event.todo?'todo':event.skip?'skipped':event.event==='test:pass'?'passed':'failed']++;
      fallback.set(file,item);
    }
  }
  const timed=policy.baseline.platform===platform&&policy.baseline.arch===arch&&policy.baseline.nodeMajor===nodeMajor;
  const categories={},fileResults=[];
  for(const file of files) {
    const admission=Object.hasOwn(policy.files,file)?policy.files[file]:null;
    if(!admission){errors.push('unclassified test metrics: '+file);continue;}
    // Older supported Node versions lack per-file summaries; native pass/fail events still expose case counts.
    const item=observed.get(file)??fallback.get(file);
    if(!item||!counters.every(key=>integer(item.counts[key]))){errors.push('incomplete file metrics: '+file);continue;}
    const category=admission.category,total=categories[category]??{files:0,tests:0,passed:0,failed:0,cancelled:0,skipped:0,todo:0,ms:0,timedFiles:0};
    total.files++;for(const key of ['tests','passed','failed','cancelled','skipped','todo'])total[key]+=item.counts[key];
    if(Number.isFinite(item.ms)&&item.ms>=0){total.ms+=item.ms;total.timedFiles++;}
    categories[category]=total;fileResults.push({file,...item});
    if(item.counts.tests>admission.tests+allowance(policy,category,'extraTests',file))errors.push('case quota exceeded: '+file);
    if(item.counts.todo>0)errors.push('TODO is not completed coverage: '+file);
    if(timed&&Number.isFinite(item.ms)&&item.ms>admission.maxMs+allowance(policy,category,'extraMs',file))errors.push('file time quota exceeded: '+file);
  }
  for(const [category,total]of Object.entries(categories)) {
    const budget=policy.categories[category];
    if(total.tests>budget.maxTests+allowance(policy,category,'extraTests'))errors.push('category case quota exceeded: '+category);
    if(timed&&total.timedFiles===total.files&&total.ms>budget.maxMs+allowance(policy,category,'extraMs'))errors.push('category time quota exceeded: '+category);
  }
  return {ok:errors.length===0,errors,categories,files:fileResults,timing:timed?'calibrated host; missing per-file durations remain unverified':'uncalibrated host; counts enforced',exceptions:policy.exceptions};
}

export function readQuotaPolicy(root) {return JSON.parse(fs.readFileSync(path.join(root,'core/tests/test-quotas.json'),'utf8'));}
export function readResourceReport(directory,{files=[],root=process.cwd()}={}) {
  const seen=new Set();
  const result={scope:'preloaded-node-api-observations; OS-global descendants and killed workers unverified',workers:0,launches:0,peakWorkerActive:0,maxWorkerRssKiB:0,userCpuMicros:0,systemCpuMicros:0,violations:0};
  for(const group of ['parallel','heavy']) {
    const dir=path.join(directory,group+'.jsonl.resources');if(!fs.existsSync(dir))continue;
    const names=fs.readdirSync(dir);if(names.length>10000)throw Error('Resource observation count limit');
    for(const name of names) {
      if(!/^\d+-[a-f0-9]{16}\.json$/.test(name))continue;
      const file=path.join(dir,name);if(!fs.lstatSync(file).isFile()||fs.statSync(file).size>16384)throw Error('Invalid resource observation');
      const item=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!['launches','peakActive','maxRSS','userCPUTime','systemCPUTime','violations'].every(key=>integer(item[key])))throw Error('Incomplete resource observation');
      result.workers++;result.launches+=item.launches;result.peakWorkerActive=Math.max(result.peakWorkerActive,item.peakActive);result.maxWorkerRssKiB=Math.max(result.maxWorkerRssKiB,item.maxRSS);result.userCpuMicros+=item.userCPUTime;result.systemCpuMicros+=item.systemCPUTime;result.violations+=item.violations;
      if(typeof item.file==='string')seen.add(keyOf(item.file,root));
    }
  }
  result.missingFiles=files.filter(file=>!seen.has(file));result.complete=result.missingFiles.length===0;
  return result;
}
export function readQuotaEvents(directory) {
  const events=[];
  for(const name of ['parallel.jsonl','heavy.jsonl']) {
    const file=path.join(directory,name);if(!fs.existsSync(file))continue;
    const bytes=fs.readFileSync(file);if(bytes.length>32*1024*1024)throw Error('test quota metrics exceed32MiB');
    for(const line of bytes.toString('utf8').split('\n'))if(line.trim())events.push(JSON.parse(line));
  }
  return events;
}
