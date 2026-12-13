// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-27/28: 3.206 inventory got DONE after search replaced explicitly requested full reads.
// Source provenance and execution evidence are engine facts, separate from the model's output judgment.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const READ_EVIDENCE=Symbol("engine-read-evidence");
const hash = text => createHash('sha256').update(text).digest('hex');
const rel = value => String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
export function humanRequirementUnits(source) {
  const units=[];
  const add=(text,origin)=>{
    const original=String(text??'');
    // Partition all accepted bytes/whitespace. Thousands of one-character lines must
    // not inflate an 8000-character source into thousands of assessor obligations.
    for(let at=0;at<original.length;at+=1000) {
      const quote=original.slice(at,at+1000);
      units.push({id:`H${units.length+1}`,origin,quote,sha256:hash(quote)});
    }
  };
  add(source?.task,'task');
  for(const [i,a] of (source?.answers??[]).entries())add(a.answer,`answer:${i+1}`);
  return units;
}

export function validateRequirementCoverage(raw,contract) {
  const units=humanRequirementUnits(contract.source), ids=new Set(contract.criteria.map(c=>c.id));
  if(!Array.isArray(raw)||raw.length!==units.length)return null;
  const rows=[],seen=new Set();
  for(const entry of raw) {
    const unit=units.find(u=>u.id===entry?.id);
    if(!unit||seen.has(unit.id)||entry.sha256!==unit.sha256&&entry.quote!==unit.quote||typeof entry.reason!=='string'||!entry.reason.trim()||entry.reason.length>1000)return null;
    if(!Array.isArray(entry.criteria)||!entry.criteria.length||entry.criteria.length>ids.size||new Set(entry.criteria).size!==entry.criteria.length||entry.criteria.some(id=>!ids.has(id)))return null;
    seen.add(unit.id);rows.push({...unit,criteria:[...entry.criteria],reason:entry.reason});
  }
  return rows;
}

export function requirementTrace(contract,coverage,criteria) {
  const valid=validateRequirementCoverage(coverage,contract), byId=new Map(criteria.map(c=>[c.id,c]));
  return humanRequirementUnits(contract.source).map(unit=>{
    const linked=valid?.find(row=>row.id===unit.id);
    const outcomes=linked?.criteria.map(id=>byId.get(id)?.outcome)??[];
    const outcome=!linked?'not-verified':outcomes.includes('failed')?'failed':outcomes.some(o=>!['checked','assessed'].includes(o))?'not-verified':'assessed';
    return {...unit,criteria:linked?.criteria??[],outcome,method:'requirements',reason:linked?.reason??'the human requirement has no verified mapping to agreed acceptance',evidence:linked?.criteria.map(id=>`${id}: ${byId.get(id)?.evidence??''}`).join('; ')??''};
  });
}

const FULL_READ=/(?:\bread\b[^!?\n]{0,300}\b(?:in full|fully|entire(?:ly)?|all lines)\b|\b(?:fully|entirely)\s+read\b|\bfull[- ](?:file )?read|проч(?:итать|ти|есть|итай)[^!?\n]{0,300}(?:полностью|целиком)|(?:полностью|целиком)\s+проч(?:итать|ти|есть|итай)|полн(?:ое|ого|остью)[^!?\n]{0,35}чтени)/iu;
// DOG-2: Reckon's proposed fix scoped the negation to the read verb. Independent review
// retained that fix and also covered the already-supported reversed/adverb forms.
const NEGATED=/(?:do not|don't|no need to|не (?:нужно|надо|требуется))[^\S\n]*(?:(?:fully|entirely|полностью|целиком)[^\S\n]+)?(?:read\b|чита|проч)/iu;
const ORDERED=/\b(?:sequential|in order|ordered)\b|последовательн|по порядку/iu;
// A quoted example is data, not an additional instruction to execute that example.
const instructionText=text=>String(text).replace(/`[^`\n]*`|"[^"\n]*"/gu,quoted=>FULL_READ.test(quoted)||NEGATED.test(quoted)?' '.repeat(quoted.length):quoted);

function inside(root,relative) {
  const absolute=path.resolve(root,relative), diff=path.relative(root,absolute);
  if(!relative||path.isAbsolute(relative)||/^[A-Za-z]:/.test(relative)||diff==='..'||diff.startsWith('..'+path.sep))return null;
  try {const real=fs.realpathSync(absolute),d=path.relative(fs.realpathSync(root),real);return d==='..'||d.startsWith('..'+path.sep)?null:absolute;} catch{return null;}
}

export function fullReadRequirement(source,root) {
  const history=[source?.task,...(source?.answers??[]).map(a=>FULL_READ.test(instructionText(a.question??''))
    ? /^(?:no|нет)(?:$|\s|[.!])/iu.test(a.answer)?"do not read in full":/^(?:yes|да|полностью)(?:$|\s|[.!])/iu.test(a.answer)?a.question:a.answer
    :a.answer)].filter(s=>typeof s==='string');
  let explicit=null;
  for(const text of history) {
    const instruction=instructionText(text);
    // Preserve dots in filenames and protected code spans, but stop a read
    // selector before unrelated later sentences (including forbidden files).
    const clauses=instruction.match(/(?:`[^`\n]*`|"[^"\n]*"|[.!?](?!\s|$)|[^`".!?;\n])+(?:[.!?](?=\s|$)|[;\n]|$)/gu)??[];
    const reads=clauses.filter(clause=>FULL_READ.test(clause));
    if(reads.length)explicit=reads.filter(clause=>!NEGATED.test(clause)).join(' ')||null;
    else if(FULL_READ.test(instruction))explicit=NEGATED.test(instruction)?null:text; // uncertain multi-line forms stay conservative
  }
  if(!explicit)return null;
  const tokens=[...explicit.matchAll(/`([^`\n]+)`|(?:^|[\s(])([\p{L}\p{N}_.@+-]+(?:[\\/][\p{L}\p{N}_.@+-]+)*[\\/]|[\p{L}\p{N}_.@+-]+(?:[\\/][\p{L}\p{N}_.@+-]+)*\.[A-Za-z0-9]{1,12})(?=$|[\s,;:).])/gu)].map(m=>rel(m[1]??m[2]));
  const files=[],seen=new Set();let unknown=false, directory=false;
  const add=file=>{if(!seen.has(file)){seen.add(file);files.push(file);}};
  const walk=(relative,depth=0)=>{
    const absolute=inside(root,relative);if(!absolute||files.length>=256||depth>8){unknown=true;return;}
    let stat;try{stat=fs.lstatSync(absolute);}catch{unknown=true;return;}if(stat.isSymbolicLink()){unknown=true;return;}
    if(stat.isFile()){add(rel(path.relative(fs.realpathSync(root),fs.realpathSync(absolute))));return;}
    if(!stat.isDirectory()){unknown=true;return;}
    directory=true;
    let names;try{names=fs.readdirSync(absolute).sort();}catch{unknown=true;return;}
    for(const name of names)walk(path.posix.join(rel(relative),name),depth+1);
  };
  for(const token of tokens) {if(!/[./\\]/.test(token))continue;walk(token);}
  return {files,ordered:ORDERED.test(explicit),orderKnown:!directory,unknown:unknown||files.length===0,quote:explicit};
}

/** Only engine read metadata on the actual serialized delivery may close a range. */
export function recordReadDelivery(ledger,name,delivered,engineEvidence=null,workspace=null) {
  if(name==='run_program') {
    let parent;try{parent=JSON.parse(delivered);}catch{return;}
    if(!Array.isArray(parent.steps)||!Array.isArray(engineEvidence))return;
    for(const receipt of engineEvidence) {
      const step=parent.steps.find(s=>s.callId===receipt.callId&&s.tool==='read_file'&&s.status==='completed');
      if(step?.result)recordReadDelivery(ledger,'read_file',JSON.stringify(step.result),receipt.evidence,workspace);
    }
    return;
  }
  if(!ledger||name!=='read_file')return;
  if(ledger.workspace&&workspace){try{if(fs.realpathSync(workspace)!==ledger.workspace)return;}catch{return;}}
  let value;try{value=JSON.parse(delivered);}catch{return;}
  const e=engineEvidence;
  if(value.error||value.outline_only||typeof value.content!=='string'||!e||!Number.isSafeInteger(e.totalLines)||!Number.isSafeInteger(e.start)||!Number.isSafeInteger(e.end)||e.start<1||e.end<e.start||e.end>e.totalLines||!/^([a-f0-9]{64})$/.test(e.sha256??''))return;
  let file=rel(value.path);
  if(workspace){try{const absolute=inside(workspace,file);if(!absolute)return;file=rel(path.relative(fs.realpathSync(workspace),fs.realpathSync(absolute)));}catch{return;}}
  if(!file||file.length>1000)return;
  if(ledger.length>=2048){ledger.incomplete=true;return;}
  ledger.push({path:file,...e});
}

export function assessFullReads(requirement,ledger,root) {
  if(!requirement)return null;
  const missing=[],completed=[];
  for(const file of requirement.files) {
    const absolute=inside(root,file);let digest,totalLines;
    try{const bytes=absolute&&fs.readFileSync(absolute);digest=bytes&&hash(bytes);totalLines=bytes?.toString('utf8').split(/\r?\n/).length;}catch{digest=null;}
    const rows=(Array.isArray(ledger)?ledger:[]).filter(r=>r.path===file&&r.sha256===digest&&r.totalLines===totalLines).sort((a,b)=>a.start-b.start);
    let through=0;
    for(const row of rows)if(row.start<=through+1)through=Math.max(through,row.end);
    if(rows.length&&through>=rows[0].totalLines)completed.push(file);else missing.push(file);
  }
  let orderOK=true;
  if(requirement.ordered&&requirement.orderKnown) {
    // Use when full coverage became available, not the first partial read of a later file.
    let next=0,since=0;
    for(let n=0;n<(ledger?.length??0)&&next<requirement.files.length;n++) {
      const expected=requirement.files[next];
      if(ledger[n].path!==expected)continue;
      const single=assessFullReads({files:[expected],ordered:false,unknown:false},ledger.slice(since,n+1),root);
      if(single.outcome==='checked'){next++;since=n+1;}
    }
    orderOK=next===requirement.files.length;
  }
  const unknown=requirement.unknown||ledger?.incomplete||requirement.ordered&&!requirement.orderKnown;
  return {id:'explicit-full-read',method:'execution',outcome:missing.length||!orderOK?'failed':unknown?'not-verified':'checked',reason:missing.length?`missing complete current read evidence: ${missing.join(', ')}`:!orderOK?'the explicit file read order was not observed':unknown?'the requested selector, ordering or bounded read evidence could not be fully verified':'all explicitly requested file content was delivered',evidence:completed.join(', ')};
}

// Restored evidence is scoped to the exact accepted source and physical workspace. File fingerprints
// are rechecked at assessment; resuming never makes an old read valid for subsequently changed bytes.
export function restoreReadLedger(source,workspace,stored) {
  const sourceHash=hash(JSON.stringify(source??null));
  let root;try{root=fs.realpathSync(workspace);}catch{return [];}
  const rows=[];rows.workspace=root;
  if(stored?.v!==1||stored.sourceHash!==sourceHash||stored.workspace!==root||!Array.isArray(stored.reads)||stored.reads.length>2048)return rows;
  for(const r of stored.reads) {
    if(!r||typeof r.path!=="string"||!/^([a-f0-9]{64})$/.test(r.sha256??"")||![r.start,r.end,r.totalLines].every(Number.isSafeInteger)||r.start<1||r.end<r.start||r.end>r.totalLines){rows.length=0;return rows;}
    rows.push({...r});
  }
  rows.incomplete=stored.incomplete===true;
  return rows;
}
export function retainReadLedger(source,workspace,rows) {
  return {v:1,sourceHash:hash(JSON.stringify(source??null)),workspace:fs.realpathSync(workspace),reads:rows.slice(0,2048),incomplete:rows.incomplete===true};
}
