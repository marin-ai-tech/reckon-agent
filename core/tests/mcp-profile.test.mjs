// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0: independent real CLI/process regression fixtures; no paid provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _internals, runAgent } from '../scripts/lib/agent.mjs';
import { withTempWorkspace, setEnv, installFetchMock, buildSseResponse } from './helpers.mjs';
const fixture=fileURLToPath(new URL('./fixtures/mock-mcp-server.mjs', import.meta.url));
async function isolated(check) {
  await withTempWorkspace(async cwd => {
    const home=path.join(cwd,'home');fs.mkdirSync(home);
    fs.writeFileSync(path.join(cwd,'.mcp.json'),JSON.stringify({mcpServers:{fixture:{command:process.execPath,args:[fixture]}}}));
    const settings={HOME:home,USERPROFILE:home,RECKON_PROJECT_TRUST:'allow',RECKON_MCP_SERVERS:'fixture',RECKON_CODEGRAPH_MCP:'0',CLAUDE_PLUGIN_DATA:path.join(cwd,'state')};
    const restore=Object.entries(settings).map(([k,v])=>setEnv(k,v));
    try {await check(cwd,{...process.env,...settings,RECKON_PROJECT_TRUST:'deny'});} finally {restore.reverse().forEach(fn=>fn());}
  });
}
test('MCP forwarding obeys request deny even when process policy allows the same workspace declaration',async()=>{
  await isolated(async(cwd,env)=>{
    const allowed=await _internals.buildForwardedMcpTools(cwd,null,{...env,RECKON_PROJECT_TRUST:'allow'});
    try {assert.ok(allowed.defs.some(d=>d.function.name==='mcp__fixture__echo'),'positive control: valid fixture launches');} finally {allowed.clients.forEach(c=>c.close());}
    const denied=await _internals.buildForwardedMcpTools(cwd,null,env);
    try {assert.deepEqual(denied.defs,[]);assert.equal(denied.registry.size,0);assert.equal(denied.clients.length,0);} finally {denied.clients.forEach(c=>c.close());}
  });
});
test('actual agent request does not mount workspace MCP tools forbidden by that run profile',async()=>{
  await isolated(async(cwd,env)=>{
    const bodies=[];
    const mock=installFetchMock(async(url,init)=>{bodies.push(JSON.parse(init.body));return buildSseResponse([{choices:[{delta:{content:'Project overview in Russian.'},finish_reason:'stop'}]}]);});
    try {
      await runAgent({workspaceRoot:cwd,initialMessages:[{role:'user',content:'Give a short project overview; do not run tests.'}],model:'deepseek-v4-pro',apiKey:'fixture',baseUrl:'https://fixture.invalid',env,maxIterations:1,write:false});
      assert.ok(bodies.length>0,'actual mocked model dispatch observed');
      for(const b of bodies)assert.equal((b.tools??[]).some(t=>t.function.name.startsWith('mcp__fixture__')),false,'request profile reaches actual tool mounting');
    } finally {mock.restore();}
  });
});

for (const route of ['forwarded', 'codegraph']) test(`${route} MCP child inherits the request profile rather than the process profile`, async()=>{
  await isolated(async(cwd,env)=>{
    const restore=setEnv('MOCK_NODE_FILE','global-profile.js');
    const profile={...env, RECKON_PROJECT_TRUST:'allow', MOCK_NODE_FILE:'request-profile.js'};
    let clients=[];
    try {
      let client;
      if(route==='forwarded') {
        const tools=await _internals.buildForwardedMcpTools(cwd,null,profile);clients=tools.clients;
        assert.equal(clients.length,1);client=clients[0];
      } else {
        const ctx={workspaceRoot:cwd,write:false,env:profile,codegraphMcp:{command:process.execPath,args:[fixture]}};
        const result=await _internals.executeCodeSearch({query:'fixture',mode:'search'},ctx);
        assert.equal(result.error,undefined);client=ctx.mcpClient;clients=[client];
      }
      const reply=await client.call('codegraph_node',{symbol:'fixture'});
      assert.match(reply.text,/request-profile\.js/);
      assert.doesNotMatch(reply.text,/global-profile\.js/);
    } finally {clients.forEach(c=>c.close());restore();}
  });
});
