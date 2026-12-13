// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-24: compile immutable inputs once per worker; every scenario gets its own
// class directory. Different source groups keep separate compiler contexts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {after} from 'node:test';

const roots=new Set();
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
after(()=>{for(const root of roots){
  if(path.dirname(path.resolve(root))!==path.resolve(os.tmpdir())||!path.basename(root).startsWith('reckon-javac-cache-')||fs.lstatSync(root).isSymbolicLink())throw Error('java-fixture-cleanup-owner');
  fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
}});
const environment=()=>Object.fromEntries(Object.entries(process.env).filter(([key])=>!/API_?KEY|_KEY$|_TOKEN|_SECRET|PASSWORD/i.test(key)));
function compilerRuntime(){
  const home=process.env.JAVA_HOME,suffix=process.platform==='win32'?'.exe':'';
  if(home)try{
    const java=path.join(home,'bin','java'+suffix),javac=path.join(home,'bin','javac'+suffix);
    if(fs.existsSync(java)&&fs.existsSync(javac)&&/JVM_VARIANT="Hotspot"/.test(fs.readFileSync(path.join(home,'release'),'utf8')))return {java,javac,c1:true};
  }catch{/* unknown VM keeps its original portable flags */}
  return {java:'java',javac:'javac',c1:false};
}
// Both javac and the source-mode grouped compiler need the same bounded VM.
// JDK_JAVAC_OPTIONS only reaches the former. Never tune scenario JVMs here.
export function fixtureCompilerVmOptions(source=process.env,hotspot=compilerRuntime().c1){
  if(!hotspot)return [];
  const explicit=String(source.JAVA_TOOL_OPTIONS??'');
  return [
    [/-XX:(?:TieredStopAtLevel=|[+-]TieredCompilation\b)/,'-XX:TieredStopAtLevel=1'],
    [/-XX:ActiveProcessorCount=/,'-XX:ActiveProcessorCount=2'],
    [/-XX:[+-]Use[A-Za-z0-9]*GC\b/,'-XX:+UseSerialGC']
  ].filter(([pattern])=>!pattern.test(explicit)).map(([,option])=>option);
}
function compileGroups(groups,root) {
  const empty=path.join(root,'empty-classpath');fs.mkdirSync(empty);
  const jobs=[];
  for(const label of Object.keys(groups)){
    const sources=groups[label];
    const destination=path.join(root,label);fs.mkdirSync(destination);
    jobs.push(['--release','17','-encoding','UTF-8','-proc:none','-classpath',empty,'-d',destination,...sources]);
  }
  // Short-lived compiler JVMs need no C2 warmup. Runtime harness JVMs keep their
  // original flags; emitted Java17 bytecode and every assertion are unchanged.
  const runtime=compilerRuntime(),vm=fixtureCompilerVmOptions(process.env,runtime.c1);
  let command=runtime.javac,args=[...vm.map(option=>'-J'+option),...jobs[0]];
  if(jobs.length>1){
    // One JVM, separate JavacTool.run tasks and output/classpaths: no group can
    // satisfy another group's missing source dependency.
    const driver=path.join(root,'ReckonFixtureCompiler.java');
    fs.writeFileSync(driver,'import javax.tools.ToolProvider; class ReckonFixtureCompiler { public static void main(String[] files) { var compiler=ToolProvider.getSystemJavaCompiler(); if(compiler==null)throw new IllegalStateException("JDK compiler unavailable"); for(String file:files){int status=compiler.run(null,System.out,System.err,"@"+file);if(status!=0)System.exit(status);} } }\n');
    const quote=value=>'"'+String(value).replaceAll('\\','/').replaceAll('"','\\"')+'"';
    const files=jobs.map((job,index)=>{const file=path.join(root,index+'.args');fs.writeFileSync(file,job.map(quote).join('\n')+'\n');return file;});
    command=runtime.java;args=['-Dfile.encoding=UTF-8',...vm,'--source','17',driver,...files];
  }
  const result=spawnSync(command,args,{encoding:'utf8',windowsHide:true,shell:false,env:environment(),timeout:120000,maxBuffer:8*1024*1024});
  if(result.error||result.status!==0)throw Error('java-fixture-compile-failed: '+(result.error?.message??'')+'\n'+result.stdout+'\n'+result.stderr);
}

export function createJavaFixturePool(getGroups,{build=compileGroups}={}) {
  const cache=new Map();
  const identity=()=>{
    const groups=getGroups();
    for(const label of Object.keys(groups))if(!/^[a-z][a-z0-9-]*$/.test(label))throw Error('java-fixture-group');
    const inputs=Object.entries(groups).map(([label,files])=>[label,files.map(file=>[path.resolve(file),sha(fs.readFileSync(file))])]);
    const env=['JAVA_HOME','Path','PATH','JAVA_TOOL_OPTIONS','JDK_JAVAC_OPTIONS','CLASSPATH'].map(key=>[key,process.env[key]??null]);
    return {groups,key:sha(JSON.stringify([inputs,env,compilerRuntime()]))};
  };
  return (label,out)=>{
    const before=identity();if(!Object.hasOwn(before.groups,label))throw Error('java-fixture-group');
    let root=cache.get(before.key);
    if(!root){
      root=fs.mkdtempSync(path.join(os.tmpdir(),'reckon-javac-cache-'));roots.add(root);
      build(before.groups,root);
      if(identity().key!==before.key)throw Error('java-fixture-inputs-changed');
      cache.set(before.key,root);
    }
    fs.mkdirSync(out,{recursive:true});
    fs.cpSync(path.join(root,label),out,{recursive:true});
    return out;
  };
}
