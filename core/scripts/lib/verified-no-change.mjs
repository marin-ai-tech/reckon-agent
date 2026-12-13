// SPDX-License-Identifier: AGPL-3.0-or-later
// A no-change receipt is engine evidence, never a claim extracted from the executor's final message.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const OMIT = new Set(['.git', '.reckon', '.codegraph', 'node_modules', '.venv', 'venv', 'target', 'build', 'dist', '.gradle', '__pycache__', '.pytest_cache']);

function walkSourceFiles(root, ignore, visit) {
  let entries = 0;
  let bytes = 0;
  const walk = (dir, prefix = '', depth = 0) => {
    if (depth > 32) throw new Error('depth');
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > 10000) throw new Error('entries');
      const file = path.join(dir, entry.name);
      const name = prefix + entry.name;
      if (ignore(entry, file, name)) continue;
      const before = fs.lstatSync(file);
      if (before.isSymbolicLink()) throw new Error('link');
      if (before.isDirectory()) {
        walk(file, name + '/', depth + 1);
        continue;
      }
      if (!before.isFile() || before.size > 2 * 1024 * 1024 || (bytes += before.size) > 32 * 1024 * 1024) throw new Error('bytes');
      const content = fs.readFileSync(file);
      const after = fs.lstatSync(file);
      if (before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || before.size !== after.size || content.length !== before.size) throw new Error('raced');
      visit(name, before.mode & 0o777, content);
    }
  };
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('link');
  walk(root);
}

/** Bounded plain-folder effects evidence. An incomplete walk cannot prove unchanged files. */
export function sourceContentSnapshot(root, ignore) {
  try {
    const files = new Map();
    walkSourceFiles(root, (entry, _file, name) => ignore(entry.isDirectory() ? name + '/' : name), (name, mode, content) => {
      files.set(name, createHash('sha256').update(JSON.stringify([mode, content.length])).update(content).digest('hex'));
    });
    return files;
  } catch {
    return null;
  }
}

export function sourceFingerprint(root,{stateDirectories=[],artifacts=[]}={}){
 try{
  const hash=createHash('sha256');
  walkSourceFiles(root, (entry, file) => OMIT.has(entry.name) || stateDirectories.some(d => path.resolve(d) === path.resolve(file)), (name, mode, content) => {
    hash.update(JSON.stringify([name, mode, content.length]));
    hash.update(content);
  });
  for(const name of artifacts){
   if(typeof name!=='string'||path.isAbsolute(name)||path.win32.isAbsolute(name)||name.split(/[\\/]/).some(p=>p==='..'||!p))return null;
   let file=path.resolve(root);for(const part of name.split(/[\\/]/)){file=path.join(file,part);if(fs.lstatSync(file).isSymbolicLink())return null;}
   const stat=fs.lstatSync(file);if(!stat.isFile()||stat.size>2*1024*1024)return null;hash.update(JSON.stringify(['artifact',name]));hash.update(fs.readFileSync(file));
  }return hash.digest('hex');
 }catch{return null;}
}
export function verifiedNoChange({contract,baseline,gate,assessment,before,after}){
 if(contract?.allow_no_changes!==true||!before||before!==after||baseline?.passed!==true||gate?.passed!==true||assessment?.status!=='passed')return null;
 const final=gate.chain??gate.steps,initial=baseline.steps;
 if(!Array.isArray(final)||!Array.isArray(initial)||!initial.length||initial.length!==final.length)return null;
 if(initial.some((s,i)=>s.passed!==true||final[i].passed!==true||s.command!==final[i].command||s.executedCommand!==final[i].executedCommand||JSON.stringify(s.runtimeReceipt??null)!==JSON.stringify(final[i].runtimeReceipt??null)))return null;
 if(contract.criteria.some(c=>!(assessment.criteria??[]).some(a=>a.id===c.id&&['checked','assessed'].includes(a.outcome))))return null;
 return {outcome:'already-satisfied',sourceSha256:before,baseline:initial,final,criteria:assessment.criteria.map(c=>({id:c.id,outcome:c.outcome}))};
}
