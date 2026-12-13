// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0: independent real CLI/process regression fixtures; no paid provider.
import {fileURLToPath} from 'node:url';
import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {withTempWorkspace,childEnv} from './helpers.mjs';
test('Codex dry registration masks a credential before JSON argument quoting',async()=>{
 await withTempWorkspace(async ws=>{
  const key='fixture "quoted" \\ secret';
  const result=await new Promise((resolve,reject)=>{
   const c=spawn(process.execPath,[fileURLToPath(new URL('../../ports/codex/install.mjs',import.meta.url)),'--target',ws,'--dry-run','--no-agents','--write-key'],{env:childEnv(ws,'http://127.0.0.1:9',{RECKON_API_KEY:key}),windowsHide:true});
   let out='';c.stdout.on('data',b=>out+=b);c.stderr.on('data',b=>out+=b);c.on('error',reject);c.on('close',code=>resolve({code,out}));c.stdin.end();
  });
  assert.equal(result.code,0,result.out);assert.ok(!result.out.includes(key));assert.ok(!result.out.includes(JSON.stringify(key).slice(1,-1)),'JSON-escaped credential must also be absent');assert.match(result.out,/RECKON_API_KEY=\*\*\*REDACTED\*\*\*/);
 });
});
