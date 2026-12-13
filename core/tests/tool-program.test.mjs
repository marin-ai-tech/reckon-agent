// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {executeToolProgram,TOOL_PROGRAM_LIMITS} from '../scripts/lib/tool-program.mjs';
const tools=new Set(['list_directory','read_file','write_file','finish']);
const call=(id,tool,args)=>({id,tool,args});
const completed=result=>({status:'completed',result});
const run=(steps,execute,extra={})=>executeToolProgram({steps},{allowedTools:tools,execute,...extra});

test('tool program: bounded references and loops are data-only and retain stable child identities',async()=>{
  const seen=[];const program={steps:[
    call('listing','list_directory',{path:'src'}),
    {id:'files',for_each:{$ref:['listing','result','entries']},as:'item',steps:[call('read','read_file',{path:{$ref:['item','path']}})]},
    call('summary','write_file',{path:'summary.txt',content:{$ref:['files',0,'read','result','text']}}),
  ]};const original=JSON.stringify(program);let boundaries=0;
  const result=await executeToolProgram(program,{allowedTools:tools,parentId:'parent-1',beforeStep:()=>{boundaries++;},execute:async c=>{
    seen.push(c);
    if(c.name==='list_directory')return completed({entries:[{path:'a'},{path:'b'}]});
    if(c.name==='read_file')return completed({text:c.args.path==='a'?'Alpha':'Beta'});
    return completed({written:true});
  }});
  assert.equal(result.status,'completed');assert.equal(result.executed,4);assert.equal(boundaries,5);
  assert.deepEqual(seen.map(c=>c.callId),['parent-1:1','parent-1:2','parent-1:3','parent-1:4']);
  assert.deepEqual(seen.slice(1,3).map(c=>c.args.path),['a','b']);assert.equal(seen[3].args.content,'Alpha');assert.equal(JSON.stringify(program),original);
});

test('tool program: unsupported/control tools and accessor/prototype data refuse before dispatch',async()=>{
  let calls=0,gets=0;const execute=async()=>{calls++;return completed({});};
  for(const name of ['finish','run_program','mcp__remote__exec','eval'])assert.equal((await run([call('x',name,{})],execute)).reason,'tool-unavailable');
  const bad=JSON.parse('{"steps":[{"id":"x","tool":"read_file","args":{"constructor":"evil"}}]}');
  assert.equal((await executeToolProgram(bad,{allowedTools:tools,execute})).reason,'unsafe-data-key');
  const accessor={get steps(){gets++;return [];}};
  assert.equal((await executeToolProgram(accessor,{allowedTools:tools,execute})).reason,'unsafe-data-key');
  assert.equal(gets,0);assert.equal(calls,0);
  assert.equal((await run([call('x','read_file',{data:Array(10000000)})],execute)).status,'rejected');
});

test('tool program: partial failure retains applied calls and refuses later dispatch',async()=>{
  const effects=[];
  const steps=[call('first','write_file',{path:'a'}),call('protected','write_file',{path:'oracle'}),call('later','write_file',{path:'b'})];
  const result=await run(steps,async c=>{
    if(c.args.path==='oracle')return {status:'rejected',result:{error:'protected-test'}};
    effects.push(c.args.path);return completed({written:true});
  });
  assert.equal(result.status,'partial');assert.equal(result.reason,'child-rejected');assert.deepEqual(effects,['a']);
  assert.equal(result.executed,2);assert.equal(result.steps[0].status,'completed');assert.equal(result.steps[1].result.error,'protected-test');
  const invalid=await run([call('first','write_file',{path:'a'}),call('later','read_file',{path:{$ref:['missing']}})],async()=>completed({}));
  assert.equal(invalid.status,'partial');assert.equal(invalid.reason,'invalid-reference');assert.equal(invalid.executed,1);
});

test('tool program: loop and total step caps stop execution and bound response bytes',async()=>{
  let calls=0;const execute=async()=>{calls++;return completed({});};
  const loop={id:'loop',as:'item',for_each:Array(17).fill('x'),steps:[call('read','read_file',{})]};
  assert.equal((await run([loop],execute)).reason,'loop-limit');assert.equal(calls,0);
  loop.for_each=Array(16).fill('x');loop.steps.push(call('second','read_file',{}));
  const limited=await run([loop],execute);assert.equal(limited.reason,'step-limit');assert.ok(calls<=TOOL_PROGRAM_LIMITS.steps);assert.equal(limited.executed,calls);
  calls=0;
  const large=await run([call('a','read_file',{}),call('b','read_file',{}),call('c','read_file',{})],async()=>{calls++;return completed({text:'x'.repeat(40000)});});
  assert.equal(large.reason,'output-limit');assert.equal(calls,2);assert.equal(large.steps[1].status,'completed');assert.equal(large.steps[1].truncated,true);
  assert.ok(Buffer.byteLength(JSON.stringify(large))<=TOOL_PROGRAM_LIMITS.outputBytes);
});

test('tool program: dispatch metadata cannot spoof call identity and stored results are independent',async()=>{
  const reply={status:'completed',result:{path:'original'},id:'forged',tool:'finish',callId:'forged'};let n=0;
  const result=await run([call('a','read_file',{}),call('b','read_file',{path:{$ref:['a','result','path']}})],async c=>{
    n++;if(n===1)return reply;
    reply.result.path='changed';assert.equal(c.args.path,'original');return completed({});
  });
  assert.equal(result.steps[0].callId,'program:1');assert.equal(result.steps[0].tool,'read_file');assert.equal(result.steps[0].result.path,'original');
});

test('tool program: actual budget/abort stop identity propagates without a fresh allowance',async()=>{
  const sentinel=new Error('original shared budget stop');sentinel.name='BudgetStopError';let checks=0,calls=0;
  await assert.rejects(run([call('a','read_file',{}),call('b','read_file',{})],async()=>{calls++;return completed({});},{beforeStep:()=>{if(++checks===2)throw sentinel;}}),e=>e===sentinel);
  assert.equal(calls,1);
  await assert.rejects(run([call('a','read_file',{})],async()=>{throw sentinel;}),e=>e===sentinel);
});
