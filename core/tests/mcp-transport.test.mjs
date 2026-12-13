// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import net from "node:net";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSession, listenLoopback, LIMITS, inWorkspace } from "../port-kit/mcp-transport.mjs";
import { createPortDispatch } from "../port-kit/mcp-server.mjs";
import { runChild } from "../port-kit/mcp-child.mjs";
import { redactSecrets } from "../scripts/lib/redact.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { withTempWorkspace, withModelServer, childEnv, scaled } from "./helpers.mjs";

const waitFor = async (condition, label) => {
  const deadline = Date.now() + scaled(10000);
  while (!condition()) { if (Date.now() > deadline) assert.fail(`Timed out: ${label}`); await new Promise(r => setTimeout(r, 10)); }
};
const rpc = (id, method, params = {}) => ({ jsonrpc: "2.0", id, method, params });
const cancelled = id => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === "ESRCH") return false; throw error; } };
function peer(input = new PassThrough(), output = new PassThrough()) {
  const frames = []; let buffer = "";
  output.setEncoding("utf8"); output.on("data", chunk => {
    buffer += chunk; let at;
    while ((at = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); if (line) frames.push(JSON.parse(line)); }
  });
  return { input, output, frames, send: msg => input.write(JSON.stringify(msg) + "\n") };
}

test("MCP transport cancellation bypasses queued work and suppresses late progress/reply/ID resurrection", async () => {
  const p = peer(); let release, aborted = false, late;
  const session = createSession({ ...p, sanitize: x => x, dispatch: async (msg, { signal, progress }) => {
    if (msg.id === 1) {
      late = progress; progress("working");
      signal.addEventListener("abort", () => { aborted = true; }, { once: true });
      await new Promise(resolve => { release = resolve; });
      progress("late"); return { done: true };
    }
    return {};
  } });
  p.send(rpc(1, "tools/call", { _meta: { progressToken: 0 } }));
  await waitFor(() => release, "active request"); p.send(cancelled(1));
  await waitFor(() => aborted, "abort delivered");
  p.send(rpc(1, "tools/call"));
  await new Promise(r=>setTimeout(r,120)); // Fence must work after coalescing can no longer mask a stale sender.
  assert.equal(late("revived"), false);
  release(); await waitFor(() => p.frames.some(f => f.method === "notifications/message"), "cancel record");
  p.input.end(); await session.done;
  assert.equal(p.frames.filter(f => f.id === 1).length, 0, "no response to cancelled original request");
  assert.ok(p.frames.some(f => f.error?.message === "Active request ID"));
  assert.deepEqual(p.frames.filter(f => f.method === "notifications/progress").map(f => f.params.progressToken), [0]);
});

test("MCP framing, metadata, pending and output bounds refuse before dispatch and never echo malformed input", async () => {
  let calls = 0; const p = peer();
  const session = createSession({ ...p, sanitize: x => x, dispatch: async () => { calls++; return {}; } });
  p.input.write('not-json-private-secret\n');
  p.send(rpc(1, "tools/call", { _meta: [] }));
  await waitFor(()=>p.frames.some(f=>f.id===1),"metadata refusal before disconnect");
  assert.equal(calls,0,"invalid metadata is refused before dispatch even on an open connection");
  p.input.write("x".repeat(LIMITS.line + 1));
  p.input.end();
  await session.done;
  assert.equal(calls, 0); assert.match(JSON.stringify(p.frames), /Parse error/);
  assert.match(JSON.stringify(p.frames), /Input limit exceeded/); assert.doesNotMatch(JSON.stringify(p.frames), /private-secret/);
  const p2 = peer(); let release;
  const gate = new Promise(r => { release = r; });
  const session2 = createSession({ ...p2, sanitize: x => x, drainOnEnd: true, dispatch: async () => { await gate; return {}; } });
  for (let i = 0; i < 5; i++) p2.send(rpc(i, "tools/call"));
  assert.ok(p2.frames.some(f => f.id === 4 && f.error)); release(); p2.input.end(); await session2.done;
  let writes = 0;
  const input = new PassThrough(), output = new Writable({ write(_chunk, _enc, callback) { writes++; callback(); } });
  const session3 = createSession({ input, output, drainOnEnd:true, sanitize: x => x, dispatch: async () => ({ text: "x".repeat(LIMITS.output + 1) }) });
  input.end(JSON.stringify(rpc(1, "tools/call")) + "\n"); await session3.done;
  assert.equal(writes, 0, "oversized reply is never written");
});

test("MCP session redacts nested result values without corrupting protocol IDs and rejects weak socket config", async()=>{
  const secret='secret-fixture-A1b2C3d4E5f6G7h8',p=peer();
  const session=createSession({...p,drainOnEnd:true,sanitize:text=>redactSecrets(text,{RECKON_MCP_SOCKET_TOKEN:secret}),
    dispatch:async()=>({nested:[{text:secret}],safe:"Описание"})});
  p.send(rpc(secret,"tools/call"));p.input.end();await session.done;
  assert.equal(p.frames[0].id,secret,"an opaque request ID stays the caller's ID");
  assert.equal(p.frames[0].result.nested[0].text,"***REDACTED***");assert.equal(p.frames[0].result.safe,"Описание");
  for(const [port,token] of [[-1,secret],[65536,secret],[0,"x".repeat(40)],[0,"short"]]) {
    let refused=false;
    try { const server=await listenLoopback({port,secret:token,createDispatch:()=>()=>{},sanitize:x=>x});await server.close(); }
    catch(error) {assert.match(error.message,/Invalid loopback/);refused=true;}
    assert.equal(refused,true,"weak/invalid configuration refused before listening");
  }
});

test("MCP real workspace aliases serialize while queued cancellation dispatches no project work", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-mcp-lock-"));
  const first = new AbortController(), second = new AbortController(); let release, calls = 0;
  try {
    const a = inWorkspace(cwd, first.signal, async () => { await new Promise(r => { release = r; }); });
    await waitFor(() => release, "workspace lock");
    const b = inWorkspace(path.join(cwd, "."), second.signal, async () => { calls++; });
    const rejected=assert.rejects(b,{name:"AbortError"});let settled=false;
    rejected.then(()=>{settled=true;},()=>{settled=true;});
    second.abort();await waitFor(()=>settled,"queued cancellation before previous task finishes");await rejected;
    let thirdStarted=false;
    const third=inWorkspace(cwd,new AbortController().signal,async()=>{thirdStarted=true;});
    await new Promise(r=>setTimeout(r,20)); assert.equal(thirdStarted,false,"aborting queued work cannot release another request's workspace lock");
    release(); await a; await third;
    assert.equal(calls, 0);
  } finally { release?.();fs.rmSync(cwd, { recursive: true, force: true }); }
});

function reapFixture(root) {
  // Calibration may deliberately disable the product's kill path. Test cleanup independently checks
  // both the recorded PID and this fixture's exact companion path before terminating any survivor.
  const owned=new Set();
  for(const dir of [root,path.join(root,"other")]) {
    const file=path.join(dir,"starts.jsonl");
    if(fs.existsSync(file))for(const line of fs.readFileSync(file,"utf8").trim().split("\n"))owned.add(JSON.parse(line).pid);
  }
  if(!owned.size)return;
  const script=path.join(root,"scripts/reckon-companion.mjs");
  if(process.platform==="win32") {
    const command="$fixturePath='"+script.replaceAll("'","''")+"'; Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($fixturePath) } | ForEach-Object { $_.ProcessId }";
    const result=spawnSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",command],{encoding:"utf8",windowsHide:true});
    assert.equal(result.status,0,"fixture PID ownership inspection");
    for(const text of result.stdout.trim().split(/\s+/))if(owned.has(Number(text)))terminateProcessTree(Number(text));
  } else {
    const result=spawnSync("ps",["-eo","pid=,args="],{encoding:"utf8"});
    assert.equal(result.status,0,"fixture PID ownership inspection");
    for(const line of result.stdout.split("\n")) {const match=/^\s*(\d+)\s+(.*)$/.exec(line);if(match&&owned.has(Number(match[1]))&&match[2].includes(script))terminateProcessTree(Number(match[1]));}
  }
}

async function fixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-mcp-child-"));
  fs.mkdirSync(path.join(root, "scripts/lib"), { recursive: true });
  const processUrl = new URL("../scripts/lib/process.mjs", import.meta.url).href;
  fs.writeFileSync(path.join(root, "scripts/lib/process.mjs"), `export {terminateProcessTree} from ${JSON.stringify(processUrl)};`);
  fs.writeFileSync(path.join(root, "package.json"), '{"version":"9.9.9"}');
  fs.writeFileSync(path.join(root, "scripts/reckon-companion.mjs"), `
    import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process';
    const argv=process.argv.slice(2), cwd=argv[argv.indexOf('--cwd')+1], task=argv.at(-1);
    fs.appendFileSync(path.join(cwd,'starts.jsonl'), JSON.stringify({pid:process.pid,argv, secret:process.env.RECKON_MCP_SOCKET_TOKEN??process.env.reckon_mcp_socket_token??null})+'\\n');
    if(argv[0]==='refine') {console.log(JSON.stringify({status:'ready',text:'structured'}));}
    else if(!argv.includes('--events')) {console.log('plain-mode');}
    else {
      let seq=0; const emit=data=>console.log(JSON.stringify({v:1,seq:++seq,job:'fixture',...data}));
      if(task==='wait') {
        const descendant=spawn(process.execPath,['-e', 'setInterval(()=>{},1000)'],{stdio:['ignore','ignore','pipe'],windowsHide:true});
        descendant.stderr.on('data',data=>fs.appendFileSync(path.join(cwd,'descendant-errors.txt'),data));
        fs.appendFileSync(path.join(cwd,'descendants.jsonl'),JSON.stringify({parent:process.pid,child:descendant.pid})+'\\n');
      }
      emit({type:'run.started'});
      emit({type:'message',kind:'thought',text:'private-reasoning'});
      if(task==='wait') {
        setInterval(()=>emit({type:'phase',phase:'running'}),120);
      } else if(task==='missing') {} else if(task==='badseq') {emit({type:'phase',seq:1});}
      else if(task==='overflow') {emit({type:'message',text:'x'.repeat(1100000)});}
      else if(task==='disagree') {emit({type:'run.finished',report:'report',exit_status:1});}
      else {
        setTimeout(()=>{emit({type:'tool.call',name:'read_file'});emit({type:'run.finished',report:'Полный отчёт',exit_status:0});},180);
      }
    }
  `);
  try { await run(root); } finally { reapFixture(root);fs.rmSync(root, { recursive: true, force: true }); }
}

test("actual port streams before completion, retains final report/refinement and negotiates supported versions", async () => fixture(async root => {
  const p = peer(); const session = createSession({ ...p, drainOnEnd: true, sanitize: x => x, dispatch: createPortDispatch({ root }) });
  try {
    p.send(rpc(1, "initialize", { protocolVersion: "2099-01-01" }));
    await waitFor(() => p.frames.some(f => f.id === 1), "initialize");
    assert.equal(p.frames[0].result.protocolVersion, "2025-06-18");
    p.send(rpc(2, "tools/call", { name: "reckon_rescue", arguments: { workspace: root, task: "report", read_only: true }, _meta: { progressToken: 0 } }));
    await waitFor(() => p.frames.some(f => f.method === "notifications/progress"), "live progress");
    assert.ok(!p.frames.some(f => f.id === 2), "progress precedes final reply");
    await waitFor(() => p.frames.some(f => f.id === 2), "report");
    assert.match(p.frames.find(f => f.id === 2).result.content[0].text, /Полный отчёт/);
    assert.doesNotMatch(JSON.stringify(p.frames), /private-reasoning/);
    p.send(rpc(3, "tools/call", { name: "reckon_refine", arguments: { workspace: root, task: "refine" } }));
    await waitFor(() => p.frames.some(f => f.id === 3), "structured result");
    assert.equal(p.frames.find(f => f.id === 3).result.structuredContent?.status, "ready");
    p.send(rpc(4, "tools/call", { name: "reckon_rescue", arguments: { workspace: root, task: "missing" } }));
    await waitFor(() => p.frames.some(f => f.id === 4), "missing completion");
    assert.match(p.frames.find(f => f.id === 4).error.message, /before its completion/);
    for(const [id,task,reason] of [[5,"badseq",/Invalid engine event stream/],[6,"overflow",/event limit exceeded/],[7,"disagree",/disagrees with process exit/]]) {
      p.send(rpc(id,"tools/call",{name:"reckon_rescue",arguments:{workspace:root,task}}));
      await waitFor(()=>p.frames.some(f=>f.id===id),task);
      assert.match(p.frames.find(f=>f.id===id).error?.message??"",reason);
    }
  } finally { p.input.end(); await session.done; }
}));

test("owned engine children are bounded globally and an overflow request starts no fifth child",()=>fixture(async root=>{
  const controllers=Array.from({length:5},()=>new AbortController()),runs=[];
  try {
    for(let i=0;i<4;i++)runs.push(runChild(root,["task","--events","--cwd",root,"--","wait"],{signal:controllers[i].signal,events:true}).catch(error=>error));
    await waitFor(()=>fs.existsSync(path.join(root,"starts.jsonl"))&&fs.readFileSync(path.join(root,"starts.jsonl"),"utf8").trim().split("\n").length===4,"four owned child starts");
    const timer=setTimeout(()=>controllers[4].abort(),300);
    try {await assert.rejects(runChild(root,["task","--events","--cwd",root,"--","wait"],{signal:controllers[4].signal,events:true}),/Engine child limit exceeded/);}
    finally {clearTimeout(timer);}
    assert.equal(fs.readFileSync(path.join(root,"starts.jsonl"),"utf8").trim().split("\n").length,4);
  } finally {for(const controller of controllers)controller.abort();await Promise.allSettled(runs);}
}));

test("owned-child control remains alive through progress until explicitly cancelled",()=>fixture(async root=>{
  const controller=new AbortController();let progress=0;
  const run=runChild(root,["task","--events","--cwd",root,"--","wait"],{signal:controller.signal,events:true,progress:()=>{progress++;}}).catch(error=>error);
  let descendant;
  try {
    await waitFor(()=>fs.existsSync(path.join(root,"descendants.jsonl")),"descendant receipt");
    descendant=JSON.parse(fs.readFileSync(path.join(root,"descendants.jsonl"),"utf8").trim()).child;
    await waitFor(()=>progress>=2,"uncancelled child continues to emit progress");
    assert.equal(pidAlive(descendant),true,"uncancelled descendant remains alive");
  } finally {controller.abort();await run;}
  await waitFor(()=>!pidAlive(descendant),"control descendant reaped after explicit cancellation");
}));

test("actual socket input bound rejects before dispatch, while another connection stays usable", async () => {
  let calls=0; const secret="socket-fixture-A1b2C3d4E5f6G7h8I9j0K1L2";
  const server=await listenLoopback({port:0,secret,sanitize:x=>x,createDispatch:()=>async()=>{calls++;return {};}});
  const sockets=[];
  try {
    const open=async()=>{const s=net.connect(server.port,"127.0.0.1");sockets.push(s);await new Promise(r=>s.once("connect",r));return peer(s,s);};
    const bad=await open(); bad.input.write("x".repeat(LIMITS.line+1));
    await waitFor(()=>bad.frames.length,"socket input bound");
    assert.equal(bad.frames[0].error.message,"Input limit exceeded"); assert.equal(calls,0);
    const good=await open();good.send(rpc(1,"reckon/authenticate",{token:secret}));await waitFor(()=>good.frames.length,"other authentication");
    good.send(rpc(2,"ping"));await waitFor(()=>good.frames.some(f=>f.id===2),"other connection reply");assert.equal(calls,1);
    assert.equal(good.input.remoteAddress,"127.0.0.1");
  } finally {for(const s of sockets)s.destroy();await server.close();}
});

test("real authenticated loopback isolates clients; cancellation kills the owned child tree and strips socket secret", async () => fixture(async root => {
  const secret = "local-fixture-A1b2C3d4E5f6G7h8I9j0K1L2";
  const other = path.join(root, "other"); fs.mkdirSync(other);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^RECKON_MCP_SOCKET_(TOKEN|PORT)$/i.test(key)));
  env.reckon_mcp_socket_token=secret;
  const sanitize = text => redactSecrets(text, env);
  const server = await listenLoopback({ port: 0, secret, sanitize, createDispatch: () => createPortDispatch({ root, env, sanitize }) });
  const sockets = [];
  const connect = async token => {
    const socket = net.connect(server.port, "127.0.0.1"); sockets.push(socket);
    await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    const p = peer(socket, socket); p.send(rpc(0, "reckon/authenticate", { token }));
    await waitFor(() => p.frames.length, "authentication"); return p;
  };
  try {
    assert.equal(server.host,"127.0.0.1");
    const wrong = await connect("wrong"); assert.equal(wrong.frames[0].error?.message, "Authentication failed");
    assert.equal(fs.existsSync(path.join(root, "starts.jsonl")), false);
    const a = await connect(secret), b = await connect(secret);
    a.send(rpc(1, "tools/call", { name: "reckon_rescue", arguments: { workspace: root, task: "wait" }, _meta: { progressToken: "a" } }));
    b.send(rpc(1, "tools/call", { name: "reckon_rescue", arguments: { workspace: other, task: "report" }, _meta: { progressToken: "b" } }));
    await waitFor(() => a.frames.some(f => f.method === "notifications/progress"), "first real child");
    const descendant = JSON.parse(fs.readFileSync(path.join(root,"descendants.jsonl"),"utf8").trim().split("\n")[0]).child;
    assert.ok(descendant > 0 && pidAlive(descendant), "the descendant exists before cancellation");
    a.send(cancelled(1));
    await waitFor(() => a.frames.some(f => f.method === "notifications/message"), "cancel record");
    await waitFor(() => b.frames.some(f => f.id === 1), "other client completes");
    assert.equal(a.frames.filter(f => f.id === 1).length, 0);
    assert.ok(a.frames.filter(f => f.method === "notifications/progress").every(f => f.params.progressToken === "a"));
    assert.ok(b.frames.filter(f => f.method === "notifications/progress").every(f => f.params.progressToken === "b"));
    await waitFor(() => !pidAlive(descendant), "cancelled process grandchild was reaped");
    const starts = fs.readFileSync(path.join(root, "starts.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(starts.length, 1); assert.equal(starts[0].secret, null);
    assert.doesNotMatch(JSON.stringify([...a.frames, ...b.frames, ...wrong.frames]), new RegExp(secret));
    a.send(rpc(3,"tools/call",{name:"reckon_rescue",arguments:{workspace:root,task:"wait"},_meta:{progressToken:"disconnect"}}));
    await waitFor(()=>a.frames.some(f=>f.params?.progressToken==="disconnect"),"new owned child before disconnect");
    const disconnectedDescendant = JSON.parse(fs.readFileSync(path.join(root,"descendants.jsonl"),"utf8").trim().split("\n").at(-1)).child;
    assert.ok(pidAlive(disconnectedDescendant), "the new descendant exists before disconnect");
    a.input.destroy();
    await waitFor(() => !pidAlive(disconnectedDescendant), "disconnect reaps only the connection's remaining child");
    assert.equal(a.frames.filter(f=>f.id===3).length,0);
  } finally { for (const socket of sockets) socket.destroy();reapFixture(root); await server.close(); }
}));

test("production engine MCP worker preserves locale/config/human requirements and final structured refinement", () => withTempWorkspace(async cwd => {
  const card = { title:"Описание",kind:"review",risk:"low",result_type:"response",output_language:"ru",context:"Только анализ",
    what_to_do:["Описать проект"],acceptance:[{text:"Описание",verification:"response",expected:"Описание проекта на русском"}],allowed_paths:[],forbidden_paths:[],checks:[],assumptions:[] };
  await withModelServer(body => {
    const request = JSON.parse(body);
    assert.equal(request.thinking?.reasoning_effort,"max","per-call effort reaches the actual worker/provider");
    assert.match(JSON.stringify(request.messages), /Default language.*ru/);
    assert.match(JSON.stringify(request.messages), /Без изменений и тестов/);
    return [{ choices:[{delta:{content:JSON.stringify({card,questions:[]})},finish_reason:"stop"}] }];
  }, async (base, seen) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../scripts/reckon-companion.mjs", import.meta.url)), "mcp"], {
      cwd, env:childEnv(cwd,base,{RECKON_LANGUAGE:"ru",LANG:"en_US.UTF-8"}), windowsHide:true
    });
    child.stderr.resume(); const p = peer(child.stdin, child.stdout);
    try {
      p.send(rpc(1,"initialize",{protocolVersion:"2025-06-18"}));
      await waitFor(() => p.frames.some(f=>f.id===1),"engine initialize");
      p.send(rpc(2,"tools/call",{name:"reckon_refine",arguments:{cwd,task:"Опиши проект. Без изменений и тестов",model:"pro",effort:"xhigh"}}));
      await waitFor(() => p.frames.some(f=>f.id===2),"engine owned worker result");
      const reply = p.frames.find(f=>f.id===2);
      assert.equal(reply.result?.structuredContent?.contract?.output_language,"ru",JSON.stringify(reply));
      assert.equal(reply.result.structuredContent.flags.write,false);
      assert.deepEqual(reply.result.structuredContent.card.checks,[]);
      assert.equal(seen.length,1);
    } finally {
      child.stdin.end(); await new Promise(resolve=>child.once("close",resolve));
    }
  });
}));

test("production engine MCP cancellation stops its actual provider connection and the server remains usable", () => withTempWorkspace(async cwd => {
  let calls=0, closed=0;
  const provider = http.createServer((req,res)=>{
    req.resume(); req.on("end",()=>{
      calls++; res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write('data: {"choices":[{"delta":{"content":""},"finish_reason":null}]}\n\n');
      res.on("close",()=>{closed++;});
    });
  });
  await new Promise(resolve=>provider.listen(0,"127.0.0.1",resolve));
  const base=`http://127.0.0.1:${provider.address().port}`;
  const child=spawn(process.execPath,[fileURLToPath(new URL("../scripts/reckon-companion.mjs",import.meta.url)),"mcp"],{
    cwd,env:childEnv(cwd,base,{RECKON_LANGUAGE:"ru"}),windowsHide:true
  });
  child.stderr.resume(); const p=peer(child.stdin,child.stdout);
  try {
    p.send(rpc(1,"tools/call",{name:"reckon_task",arguments:{cwd,prompt:"Опиши проект без изменений",write:false},_meta:{progressToken:0}}));
    await waitFor(()=>calls===1,"actual provider request");
    p.send(cancelled(1));
    await waitFor(()=>closed===1,"actual provider connection stopped");
    p.send(rpc(2,"ping")); await waitFor(()=>p.frames.some(f=>f.id===2),"server after cancellation");
    assert.equal(p.frames.filter(f=>f.id===1).length,0);
    assert.ok(p.frames.some(f=>f.params?.data==="Request cancelled"));
    assert.equal(calls,1);
  } finally {
    child.stdin.end(); await new Promise(resolve=>child.once("close",resolve));
    provider.closeAllConnections(); await new Promise(resolve=>provider.close(resolve));
  }
}));
