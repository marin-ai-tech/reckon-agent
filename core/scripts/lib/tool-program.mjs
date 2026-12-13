// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-15: bounded data-only tool programs; the agent supplies the real guarded capability.
// A data-only interpreter: the trusted caller owns the tool capability and real dispatcher.
const LIMITS=Object.freeze({inputBytes:65536,outputBytes:65536,steps:32,staticSteps:64,loopItems:16,depth:3,dataDepth:24});
const FORBIDDEN=new Set(['__proto__','prototype','constructor']);
const TOOLS=new Set(['read_file','skill_read','list_directory','search_text','memory_search','edit_file','edit_range','write_file','delete_file','restore_file','apply_patch','run_command','background_list','background_output','background_wait','background_stop','code_search','code_recall','edit_in_symbol','web_search','paper_search']);
const idPattern=/^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const bytes=v=>Buffer.byteLength(JSON.stringify(v),'utf8');
class ProgramStop extends Error { constructor(reason){super(reason);this.reason=reason;} }
const stop=reason=>{throw new ProgramStop(reason);};

function jsonData(value,depth=0,seen=new Set(),budget={nodes:0,size:0}) {
  if(++budget.nodes>4096)stop('data-size-limit');
  if(depth>LIMITS.dataDepth)stop('data-depth-limit');
  if(value===null||typeof value==='boolean'){budget.size+=5;return;}
  if(typeof value==='number'){if(!Number.isFinite(value))stop('non-json-data');budget.size+=24;return;}
  if(typeof value==='string'){budget.size+=Buffer.byteLength(JSON.stringify(value),'utf8');if(budget.size>LIMITS.inputBytes)stop('data-size-limit');return;}
  if(typeof value!=='object'||seen.has(value)||(!Array.isArray(value)&&!plain(value)))stop('non-json-data');
  if(Object.getOwnPropertySymbols(value).length||Array.isArray(value)&&value.length>1024)stop('non-json-data');
  seen.add(value);
  const entries=Object.entries(Object.getOwnPropertyDescriptors(value));
  if(entries.length>1024)stop('data-size-limit');
  for(const [key,descriptor]of entries){
    if(Array.isArray(value)&&key==='length')continue;
    if(FORBIDDEN.has(key)||!Object.hasOwn(descriptor,'value'))stop('unsafe-data-key');
    budget.size+=Buffer.byteLength(key,'utf8')+4;if(budget.size>LIMITS.inputBytes)stop('data-size-limit');
    jsonData(descriptor.value,depth+1,seen,budget);
  }
  seen.delete(value);
}

function shape(object,keys) {
  if(!plain(object)||Object.keys(object).some(k=>!keys.includes(k)))stop('invalid-program');
}

function validate(program,allowedTools) {
  jsonData(program);if(bytes(program)>LIMITS.inputBytes)stop('input-limit');
  shape(program,['steps']);let count=0;
  function list(steps,depth) {
    if(!Array.isArray(steps)||steps.length===0||depth>LIMITS.depth)stop('invalid-program');
    const ids=new Set();
    for(const step of steps){
      if(++count>LIMITS.staticSteps)stop('static-step-limit');
      if(!plain(step)||!idPattern.test(step.id??'')||FORBIDDEN.has(step.id)||ids.has(step.id))stop('invalid-step-id');
      ids.add(step.id);
      if(Object.hasOwn(step,'tool')){
        shape(step,['id','tool','args']);
        if(typeof step.tool!=='string'||!TOOLS.has(step.tool)||!allowedTools.has(step.tool))stop('tool-unavailable');
        if(!plain(step.args))stop('invalid-tool-arguments');
      }else{
        shape(step,['id','for_each','as','steps']);
        if(!Object.hasOwn(step,'for_each')||!idPattern.test(step.as??'')||FORBIDDEN.has(step.as)||ids.has(step.as))stop('invalid-loop');
        list(step.steps,depth+1);
      }
    }
  }
  list(program.steps,1);
}

function resolve(value,scope,depth=0) {
  if(depth>LIMITS.dataDepth)stop('reference-depth-limit');
  if(Array.isArray(value))return value.map(v=>resolve(v,scope,depth+1));
  if(!plain(value))return value;
  if(Object.hasOwn(value,'$ref')){
    shape(value,['$ref']);const ref=value.$ref;
    if(!Array.isArray(ref)||ref.length<1||ref.length>LIMITS.dataDepth||typeof ref[0]!=='string'||!scope.has(ref[0]))stop('invalid-reference');
    let current=scope.get(ref[0]);
    for(const key of ref.slice(1)){
      if((typeof key!=='string'&&!Number.isSafeInteger(key))||FORBIDDEN.has(String(key))||current===null||typeof current!=='object'||!Object.hasOwn(current,key))stop('invalid-reference');
      current=current[key];
    }
    return structuredClone(current);
  }
  const result=Object.create(null);
  for(const [key,v]of Object.entries(value))result[key]=resolve(v,scope,depth+1);
  return result;
}

export async function executeToolProgram(program,{allowedTools,execute,beforeStep=()=>{},parentId='program'}={}) {
  if(!(allowedTools instanceof Set)||typeof execute!=='function')throw new TypeError('Trusted capability and dispatcher required');
  if(typeof parentId!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(parentId))throw new TypeError('Bounded normalized parent identity required');
  const records=[];let consumed=0,executed=0,keptBytes=0;
  try{
    validate(program,allowedTools);
    async function list(steps,scope){
      for(const step of steps){
        if(++consumed>LIMITS.steps)stop('step-limit');
        await beforeStep();
        if(scope.has(step.id))stop('duplicate-binding');
        if(Object.hasOwn(step,'tool')){
          const args=resolve(step.args,scope);
          jsonData(args);if(bytes(args)>LIMITS.inputBytes)stop('input-limit');
          const callId=`${parentId}:${executed+1}`;executed++;
          const entry={id:step.id,tool:step.tool,callId,status:'unknown'};records.push(entry);
          const reply=await execute({name:step.tool,args,callId,parentId});
          if(plain(reply)&&['completed','failed','rejected'].includes(reply.status))entry.status=reply.status;
          jsonData(reply);
          if(!plain(reply)||!['completed','failed','rejected'].includes(reply.status)||!Object.hasOwn(reply,'result'))stop('invalid-dispatch-result');
          const copy={status:reply.status,result:structuredClone(reply.result)};entry.status=reply.status;
          const size=bytes({...entry,result:copy.result});keptBytes+=size;
          if(keptBytes>LIMITS.outputBytes-1024){entry.truncated=true;stop('output-limit');}
          entry.result=copy.result;scope.set(step.id,copy);
          if(reply.status!=='completed')stop(reply.status==='rejected'?'child-rejected':'child-failed');
        }else{
          const values=resolve(step.for_each,scope);
          if(!Array.isArray(values)||values.length>LIMITS.loopItems)stop('loop-limit');
          if(scope.has(step.as))stop('duplicate-binding');
          const iterations=[];
          for(const value of values){const local=new Map(scope);local.set(step.as,structuredClone(value));await list(step.steps,local);iterations.push(Object.fromEntries([...local].filter(([key])=>!scope.has(key)&&key!==step.as)));}
          scope.set(step.id,iterations);
        }
      }
    }
    await list(program.steps,new Map());
    return {status:'completed',executed,steps:records};
  }catch(error){
    if(!(error instanceof ProgramStop))throw error; // Abort/budget stops retain the engine's real type and lineage.
    return {status:executed?'partial':'rejected',reason:error.reason,executed,steps:records};
  }
}

export const TOOL_PROGRAM_LIMITS=LIMITS;
export const TOOL_PROGRAM_DIRECTIVE='Optional run_program is a bounded JSON data program, not JavaScript. Submit {steps:[{id:"first",tool:"read_file",args:{path:"file.txt"}}]}. Later args may use {"$ref":["first","result","field"]}; loops use {id:"each",for_each:[...],as:"item",steps:[...]}. Only actually mounted allowlisted tools are available; no finish, operator/control, recursive program or forwarded MCP calls. At most 32 executed steps, 16 loop items and 64 KiB input/output; every child retains the same human permissions, guards and shared budgets. A failed/refused child stops later dispatch, keeps earlier actual edits and reports partial; it does not roll back or prove acceptance.';
