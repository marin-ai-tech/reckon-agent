// SPDX-License-Identifier: AGPL-3.0-or-later
// Transactions select already approved bounded harness profiles; they cannot
// edit secrets, task criteria, authority or the operator's approval receipts.
import {randomBytes} from 'node:crypto';
import {loadProjectMemory} from './project-memory.mjs';
import {canonicalWorkspace,loadTrustStore,findReceipt} from './trust.mjs';
import {harnessScope,validateHarnessProfile,harnessProfileDigest} from './adaptive-harness.mjs';
import {configDigest,readConfigState,writeConfigState,withConfigLock,configLockStatus,recoverConfigLock} from './config-selection-store.mjs';
export {recoverConfigLock};
const eq=(a,b)=>configDigest(a)===configDigest(b);
const EFFECT='future matching task runs; explicit RECKON_HARNESS_PROFILE wins; running tasks unchanged';
function approved(request,selection,scope) {
  if(selection===null)return null;
  const root=request.cwd,env=request.env??process.env;
  const row=loadProjectMemory(root).learningComparisons.find(r=>r.id===selection.id),profile=validateHarnessProfile(row?.harnessProfile),digest=harnessProfileDigest(profile);
  const store=loadTrustStore(env),workspace=canonicalWorkspace(root);
  if(digest!==selection.digest||findReceipt(store,{workspace,kind:'harness-profile',name:selection.id})?.digest!==digest||findReceipt(store,{workspace,kind:'harness-revoked',name:selection.id}))throw Error('Configuration target needs exact current profile approval');
  if(!eq(profile.scope,scope))throw Error('Configuration profile scope changed');
  return profile;
}
export function configStatus(request) {
  const state=readConfigState(request.cwd,request.env);return {...state,stateDigest:configDigest(state),lock:configLockStatus(request.cwd,request.env)};
}
export function planConfig(request,profileId=null,{rollbackOf=null}={}) {
  const state=readConfigState(request.cwd,request.env),scope=harnessScope(request);
  let target=null;
  if(profileId!==null) {
    const row=loadProjectMemory(request.cwd).learningComparisons.find(r=>r.id===profileId);
    target={id:profileId,digest:harnessProfileDigest(row?.harnessProfile)};
  }
  const next=approved(request,target,scope);let prior=null;
  try{prior=approved(request,state.selection,scope);}catch{/* show baseline when prior selection is unavailable */}
  const before=prior?.overrides??{},after=next?.overrides??{};
  const changes=[...new Set([...Object.keys(before),...Object.keys(after)])].sort().filter(k=>!eq(before[k]??null,after[k]??null)).map(name=>({name,before:before[name]??null,after:after[name]??null}));
  const proposal={v:1,id:randomBytes(16).toString('hex'),workspace:canonicalWorkspace(request.cwd),baseGeneration:state.generation,baseDigest:configDigest(state),before:state.selection,after:target,scope,changes,rollbackOf,effect:EFFECT};
  return {...proposal,digest:configDigest(proposal)};
}
export function planConfigRollback(request,transactionId) {
  const state=readConfigState(request.cwd,request.env),r=state.receipts.find(r=>r.id===transactionId);
  if(!r||r.generation!==state.generation||!eq(r.after,state.selection))throw Error('Configuration rollback conflict: later changes exist');
  return planConfig(request,r.before?.id??null,{rollbackOf:transactionId});
}
export function applyConfig(request,proposal,confirmation) {
  if(!proposal||proposal.v!==1||typeof proposal.id!=='string'||!/^[a-f0-9]{32}$/.test(proposal.id))throw Error('Invalid configuration proposal');
  const {digest,...material}=proposal;
  if(digest!==configDigest(material)||confirmation!==digest||proposal.effect!==EFFECT||proposal.workspace!==canonicalWorkspace(request.cwd)||!eq(proposal.scope,harnessScope(request)))throw Error('Configuration diff confirmation mismatch');
  return withConfigLock(request.cwd,request.env??process.env,()=>{
    const state=readConfigState(request.cwd,request.env),receipt=state.receipts.find(r=>r.id===proposal.id);
    if(receipt) {
      if(receipt.digest!==digest)throw Error('Configuration transaction identity conflict');
      return {status:'already-applied',receipt,currentGeneration:state.generation,current:state.generation===receipt.generation};
    }
    if(state.generation!==proposal.baseGeneration||configDigest(state)!==proposal.baseDigest||!eq(state.selection,proposal.before))throw Error('Configuration stale diff conflict');
    if(state.generation>=Number.MAX_SAFE_INTEGER)throw Error('Configuration generation exhausted');
    if(proposal.rollbackOf) {
      const previous=state.receipts.find(r=>r.id===proposal.rollbackOf);
      if(!previous||previous.generation!==state.generation||!eq(previous.before,proposal.after))throw Error('Configuration rollback conflict');
    }
    const target=approved(request,proposal.after,proposal.scope);
    // Recompute the operator-visible diff, not just the supplied digest.
    const expected=planConfig(request,proposal.after?.id??null,{rollbackOf:proposal.rollbackOf});
    if(!eq(expected.changes,proposal.changes)||!eq(expected.after,proposal.after))throw Error('Configuration diff no longer matches approved values');
    const record={id:proposal.id,digest,before:state.selection,after:proposal.after,generation:state.generation+1,rollbackOf:proposal.rollbackOf,at:new Date().toISOString()};
    const next={...state,generation:record.generation,selection:proposal.after,receipts:[...state.receipts,record].slice(-64)};
    writeConfigState(request.cwd,request.env??process.env,next,configDigest(state));
    return {status:'applied',receipt:record,selectedOverrides:target?.overrides??{},scope:proposal.scope};
  });
}
