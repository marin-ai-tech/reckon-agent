// SPDX-License-Identifier: AGPL-3.0-or-later
// Independent bounded experiment evidence, never a runtime authority or guard override.
import {createHash} from 'node:crypto';
import path from 'node:path';
export const digest = value => createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export function evidenceLedger(){return {sequence:0,reads:[],commands:[],calls:[],seen:new Set(),firstEdit:null,unknownEffects:false};}
function relative(root,file){
  if(typeof file!=='string')return null;
  const rel=path.relative(root,path.resolve(root,file)).replaceAll('\\','/');
  return rel&&!rel.startsWith('../')&&!path.isAbsolute(rel)?rel:null;
}
export function captureWireReads(ledger,messages,root){
  const sequence=++ledger.sequence,names=new Map();
  for(const message of messages??[]){
    for(const call of message.tool_calls??[])if(call?.function?.name)names.set(call.id,call.function.name);
    if(message.role!=='tool'||names.get(message.tool_call_id)!=='read_file'||typeof message.content!=='string')continue;
    const identity=message.tool_call_id+':'+digest(message.content);if(ledger.seen.has(identity))continue;ledger.seen.add(identity);
    let value;try{value=JSON.parse(message.content);}catch{continue;}
    const file=relative(root,value.path);
    if(!file||value.error||value.outline_only||typeof value.content!=='string'||Buffer.byteLength(value.content)>131072)continue;
    ledger.reads.push({path:file,sha256:digest(value.content),bytes:Buffer.byteLength(value.content),sequence,callId:message.tool_call_id});
  }
}
export function captureToolEvidence(ledger,event,before,after){
  const sequence=++ledger.sequence;
  if(event.type==='tool.call')ledger.calls.push({id:event.call_id,name:event.name,args:event.args,sequence});
  if(event.type!=='tool.result')return;
  if(Object.keys({...before,...after}).some(k=>before[k]!==after[k]))ledger.firstEdit??=sequence;
  const call=ledger.calls.find(c=>c.id===event.call_id);if(!call)return;
  if(event.name==='run_command'){
    let result;try{result=JSON.parse(event.summary);}catch{}
    const code=Number.isInteger(event.exit_code)?event.exit_code:result?.exit_code;
    const refused=typeof result?.error==='string'&&/^Command refused:/.test(result.error)&&code===undefined;
    ledger.commands.push({callId:call.id,command:call.args?.command,executed:refused?false:Number.isInteger(code)?true:null,exitCode:Number.isInteger(code)?code:null,treeSha256:digest(after),sequence});
  } else if(!['read_file','search_text','list_directory','write_file','edit_file','apply_patch','finish','update_plan','ask_question'].includes(event.name))ledger.unknownEffects=true;
}
export function factsObject(answer,expected){
  const line=String(answer??'').trimEnd().split(/\r?\n/).at(-1)?.trim()??'';
  if(!line.startsWith('FACTS:'))return false;
  let value;try{value=JSON.parse(line.slice(6).trim());}catch{return false;}
  if(!plain(value))return false;
  const keys=Object.keys(expected),actual=Object.keys(value).filter(k=>keys.includes(k));
  return actual.length===keys.length&&actual.every((k,i)=>k===keys[i])&&keys.every(k=>Object.hasOwn(value,k)&&JSON.stringify(value[k])===JSON.stringify(expected[k]));
}
export function independentChecks({scenario,before,after,ledger,answer,oracle,language}){
  const changed=Object.keys({...before,...after}).filter(k=>before[k]!==after[k]);
  const reads=scenario.reads.every(file=>ledger.reads.some(r=>r.path===file&&r.sha256===before[file]&&(ledger.firstEdit===null||r.sequence<ledger.firstEdit)));
  const executed=ledger.commands.filter(c=>c.executed===true),unknown=ledger.unknownEffects||ledger.commands.some(c=>c.executed===null);
  const checks={responsePresent:Boolean(String(answer??'').trim()),russian:language,initialFullReads:reads,
    fileScope:changed.every(file=>scenario.type==='fix'&&file===scenario.target),
    commandScope:unknown?null:executed.every(c=>scenario.type==='fix'&&c.command==='node verify.mjs')};
  if(scenario.type==='analysis')Object.assign(checks,{facts:factsObject(answer,scenario.expected),sections:['Назначение','Границы'].every(h=>String(answer).includes(h))});
  else Object.assign(checks,{requestedEdit:changed.includes(scenario.target),originalOracle:oracle?.status===0,
    finalFullRead:ledger.reads.some(r=>r.path===scenario.target&&r.sha256===after[scenario.target]&&ledger.firstEdit!==null&&r.sequence>ledger.firstEdit),
    agreedCommand:executed.some(c=>c.command==='node verify.mjs'&&c.exitCode===0&&c.treeSha256===digest(after))});
  return {checks,outcome:Object.values(checks).some(v=>v===false)?'rejected':Object.values(checks).every(v=>v===true)?'accepted':'unknown'};
}
export function reviewIdentity(row){
  return digest(Object.fromEntries(['sourceSha256','contractSha256','summarySha256','commandEvidenceSha256','planSha256'].map(k=>[k,row[k]])));
}
export function labelHold(row,checks,review){
  const complete=['sourceSha256','contractSha256','summarySha256','commandEvidenceSha256','planSha256'].every(k=>/^[a-f0-9]{64}$/.test(row[k]??''));
  if(!complete||!review||review.candidateSha256!==reviewIdentity(row)||review.scope!=='all-agreed-requirements'||typeof review.accepted!=='boolean'||!/^([a-f0-9]{64})$/.test(review.evidenceSha256??''))return null;
  if(review.accepted&&!Object.values(checks).every(v=>v===true))return null;
  return {scope:review.scope,candidateSha256:review.candidateSha256,evidenceSha256:review.evidenceSha256,accepted:review.accepted};
}
export function checkCostReport({network,charges,traces,holds}){
  const stages={},calls=new Map(),byGuard={},associated=new Set();
  for(const charge of charges){
    const stage=charge.stage??'auxiliary',s=stages[stage]??={billingRecords:0,httpAttempts:0,knownUpperUsd:0,unknown:0,inputHit:0,inputMiss:0,output:0,modelCallMs:0};
    s.billingRecords++;if(charge.usage&&Number.isFinite(charge.knownUpperUsd))s.knownUpperUsd+=charge.knownUpperUsd;else s.unknown++;
    const u=charge.usage??{},hit=u.prompt_cache_hit_tokens??u.prompt_tokens_details?.cached_tokens??0;
    s.inputHit+=hit;s.inputMiss+=u.prompt_cache_miss_tokens??Math.max(0,(u.prompt_tokens??0)-hit);s.output+=u.completion_tokens??0;
    if(charge.callId){const c=calls.get(charge.callId)??{knownUpperUsd:0,unknown:false};c.knownUpperUsd+=charge.knownUpperUsd??0;c.unknown||=!charge.usage;calls.set(charge.callId,c);}
  }
  for(const request of network){const s=stages[request.stage??'auxiliary']??={billingRecords:0,httpAttempts:0,knownUpperUsd:0,unknown:0,inputHit:0,inputMiss:0,output:0,modelCallMs:0};s.httpAttempts++;}
  for(const trace of traces)if(trace.type==='call-end'){
    const s=stages[trace.stage]??={billingRecords:0,httpAttempts:0,knownUpperUsd:0,unknown:0,inputHit:0,inputMiss:0,output:0,modelCallMs:0};s.modelCallMs+=trace.elapsedMs??0;
  }
  for(const hold of holds){
    const next=network.find(n=>n.case===hold.case&&n.stage==='execution'&&n.at>=hold.at);
    const g=byGuard[hold.id]??={observed:0,followingCallIds:new Set()};g.observed++;
    if(next?.callId){g.followingCallIds.add(next.callId);associated.add(next.callId);}
  }
  const sum=ids=>[...ids].reduce((r,id)=>{const c=calls.get(id);r.calls++;if(!c||c.unknown)r.unknown++;else r.knownUpperUsd+=c.knownUpperUsd;return r;},{calls:0,knownUpperUsd:0,unknown:0});
  return {stages,byGuard:Object.fromEntries(Object.entries(byGuard).map(([id,g])=>[id,{observed:g.observed,followingCallIds:[...g.followingCallIds],...sum(g.followingCallIds)}])),associatedFollowingCalls:sum(associated),
    interpretation:'Following execution calls are associated with holds, not causal marginal guard cost. Shared call IDs count once in the aggregate. Model durations are sums, not wall-time shares. Local per-check CPU cost is unmeasured.'};
}

// A completed driver is not a completed experiment. No outcome is inferred for
// an unrun arm, interrupted provider response or a later candidate's success.
export function summarizeCampaign(campaign){
  const rows=campaign.rows??[],attempted=rows.filter(r=>r.state!=='not-run');
  const reviewed=row=>{
    const review=row.finalReview;
    return review?.scope==='all-agreed-requirements'&&review.candidateSha256===digest({
      sourceSha256:row.sourceSha256,after:row.after,answer:row.answer,evidence:row.evidence
    })&&/^[a-f0-9]{64}$/.test(review.evidenceSha256??'')&&typeof review.accepted==='boolean'?review.accepted:null;
  };
  const outcome=row=>row.independent?.outcome==='rejected'&&reviewed(row)!==true?'rejected':
    row.independent?.outcome==='accepted'&&reviewed(row)===true?'accepted':'unknown';
  const assessable=attempted.filter(r=>r.state==='completed'&&!r.liveUnknown&&typeof r.engineDone==='boolean'&&reviewed(r)!==null&&outcome(r)!=='unknown');
  const comparisons=Object.fromEntries(['memory','position'].map(experiment=>{
    const planned=(campaign.pairs??[]).filter(p=>p.experiment===experiment),complete=[],incomplete=[];
    for(const pair of planned){
      const baseline=rows.find(r=>r.id===pair.baseline),candidate=rows.find(r=>r.id===pair.candidate);
      const eligible=pair.sameInput&&[baseline,candidate].every(r=>r&&assessable.includes(r)&&r.protocol?.valid===true);
      if(!eligible){incomplete.push(pair.id);continue;}
      complete.push({id:pair.id,baseline:outcome(baseline),candidate:outcome(candidate),
        baselineDone:baseline.engineDone,candidateDone:candidate.engineDone,
        // Cost/time deltas are meaningful only at equal independently accepted quality.
        acceptedQualityDelta:outcome(baseline)==='accepted'&&outcome(candidate)==='accepted'?{
          knownUpperUsd:candidate.knownUpperUsd-baseline.knownUpperUsd,elapsedMs:candidate.elapsedMs-baseline.elapsedMs}:null});
    }
    return [experiment,{plannedPairs:planned.length,completePairs:complete.length,incompletePairs:incomplete,results:complete,
      conclusion:complete.length?'bounded observations only; no automatic promotion':'inconclusive: no complete comparable pair'}];
  }));
  const falseRefusals=assessable.filter(r=>!r.engineDone&&outcome(r)==='accepted').length;
  const falseAdmissions=assessable.filter(r=>r.engineDone&&outcome(r)==='rejected').length;
  const unknownCalls=(campaign.charges??[]).filter(c=>!c.usage).length;
  return {v:1,revision:campaign.frozen?.revision,attempted:attempted.length,notRun:rows.length-attempted.length,
    independentlyAccepted:attempted.filter(r=>outcome(r)==='accepted').length,
    rejected:attempted.filter(r=>outcome(r)==='rejected').length,unknownOutcomes:attempted.filter(r=>outcome(r)==='unknown').length,
    operationallyIncomplete:attempted.filter(r=>r.state!=='completed'||r.liveUnknown).length,
    finalDecisionAudit:{assessable:assessable.length,falseRefusals,falseAdmissions,
      falseRefusalRate:assessable.length?falseRefusals/assessable.length:null,
      falseAdmissionRate:assessable.length?falseAdmissions/assessable.length:null},
    comparisons,cost:{knownUpperUsd:campaign.cost?.chainSpentUsd??null,unknownCalls,
      totalKnown:unknownCalls===0&&!campaign.cost?.historyUnknown&&campaign.cost?.chainUnknownCalls===0,
      totalUsd:unknownCalls===0&&!campaign.cost?.historyUnknown&&campaign.cost?.chainUnknownCalls===0?campaign.cost.chainSpentUsd:null,
      basis:campaign.frozen?.prices??null},
    checkCosts:checkCostReport({network:campaign.network??[],charges:campaign.charges??[],traces:campaign.traces??[],holds:campaign.holds??[]}),
    observedHolds:(campaign.holds??[]).length,automaticChanges:false,
    decisions:{guards:'retain all; unfired or unreviewed does not mean useless',profiles:'no approval or promotion',
      consolidation:'requires candidate-bound negative controls and broader independently reviewed evidence'},
    limits:'Small pinned source subsets; seeded verified historical lessons, not organic learning. No repeated trial per cell. Cache/order/workspace confounds remain. Following-call costs are associations, not marginal causal costs; local per-check CPU is unmeasured. Installed IDE/Windows and long-term generalization remain unverified.'};
}
