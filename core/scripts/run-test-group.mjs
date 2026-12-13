#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.195.0 (field): `node --test` captures spawn before CLI preloads, so a --require alone misses its workers.
// Load the visibility policy before dynamically importing the public node:test runner; preserve native TAP/isolation.
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import fs from "node:fs";
import path from 'node:path';

const files=[];let concurrency=1,pattern,metricsFile,metricsFd;
try {
  const argv=process.argv.slice(2);
  for(let index=0;index<argv.length;index++) {
    const item=argv[index];
    if(item.startsWith('--concurrency='))concurrency=Number(item.slice(14));
    else if(item.startsWith('--metrics-file='))metricsFile=item.slice(15);
    else if(item==='--test-name-pattern') { pattern=argv[++index];if(pattern===undefined)throw Error('Missing test-name pattern'); }
    else if(item.startsWith('--test-name-pattern='))pattern=item.slice(20);
    else if(item.startsWith('-'))throw Error('Unsupported test-group option');
    else files.push(item);
  }
  if(!files.length||!Number.isInteger(concurrency)||concurrency<1)throw Error('Explicit test files and positive concurrency are required');
  if(metricsFile) {const dir=path.resolve(path.dirname(metricsFile),path.basename(metricsFile)+'.resources');fs.mkdirSync(dir,{recursive:true});process.env.TEST_RESOURCE_DIR=dir;}
  await import('./test-process-policy.cjs');
  const {run}=await import('node:test');
  const {tap}=await import('node:test/reporters');
  const policy=fileURLToPath(new URL('./test-process-policy.cjs',import.meta.url));
  const stream=run({files,concurrency:process.platform==='win32'?1:concurrency,execArgv:['--require',policy],...(pattern===undefined?{}:{testNamePatterns:[new RegExp(pattern)]})});
  if(metricsFile) {
    metricsFd=fs.openSync(metricsFile,'wx');let records=0;
    for(const event of ['test:pass','test:fail','test:complete','test:summary'])stream.on(event,data=>{
      if(records++>=20000) { if(records===20001)fs.writeSync(metricsFd,'{"truncated":true}\n');return; }
      const number=value=>Number.isFinite(value)?value:null;
      fs.writeSync(metricsFd,JSON.stringify({event,file:typeof(data.entryFile??data.file)==='string'?(data.entryFile??data.file).slice(0,1024):null,
        type:data.type??data.details?.type??null,durationMs:number(data.details?.duration_ms??data.duration_ms),skip:Boolean(data.skip),todo:Boolean(data.todo),
        counts:data.counts?Object.fromEntries(['tests','passed','failed','cancelled','skipped','suites','todo'].map(key=>[key,number(data.counts[key])])):null})+'\n');
    });
  }
  stream.on('test:fail',data=>{if(!data.todo&&!data.skip)process.exitCode=1;});
  for await(const chunk of tap(stream))if(!process.stdout.write(chunk))await once(process.stdout,'drain');
} catch(error) {
  process.stderr.write(`test-group: ${error.message}\n`);process.exitCode=1;
} finally {
  if(metricsFd!==undefined)fs.closeSync(metricsFd);
}
