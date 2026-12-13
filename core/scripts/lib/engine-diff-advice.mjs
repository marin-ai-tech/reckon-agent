// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0 (ENG-6/7/9/14, Z22–Z29 and Aug4 benchmark): these are changed-code ADVISORIES.
// No heuristic here changes acceptance, grants a permission or manufactures test evidence.
import { looksLikeTestFile, isProtectedTestFile } from "./test-hint.mjs";
import { addedExportedFunctions } from "./decl-scan.mjs";
import { stripCommentsAndStrings } from "./code-text.mjs";

const identifier = /^[A-Za-z_$][\w$]{0,127}$/;
const codeFile = /\.(?:[cm]?[jt]sx?|py|java|rs|go)$/i;
const serializer = /(?:serializ|to_?json|to_?dict|as_?dict|^encode$)/i;
const word = name => new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`);

// v3.194.0: HEAD predates a human's dirty edits. Prefer the actual task baseline; an unknown dirty
// baseline cannot support a net-added finding. null checkpoint means a known newly-created file.
export function adviceBefore({checkpoint, preDirty, readHead}) {
  if (checkpoint !== undefined) return {text:checkpoint};
  if (preDirty) return null;
  return {text:readHead()};
}

// Position-preserving lexical mask. Python triple strings and JS strings/templates cannot invent scopes or keys.
export function sourceMask(source, python = false) {
  const raw = String(source ?? ""); const out = raw.split(""); const strings = [];
  const blank = (a,b) => { for (let k=a;k<b;k++) if (raw[k] !== "\n" && raw[k] !== "\r") out[k]=" "; };
  for (let i=0;i<raw.length;) {
    if (python && raw[i] === "#" || !python && raw.slice(i,i+2) === "//") {
      const end=raw.indexOf("\n",i); const j=end<0?raw.length:end; blank(i,j); i=j; continue;
    }
    if (!python && raw.slice(i,i+2) === "/*") {
      const end=raw.indexOf("*/",i+2); const j=end<0?raw.length:end+2; blank(i,j); i=j; continue;
    }
    if ("\"'`".includes(raw[i])) {
      const start=i; const quote=python && raw.slice(i,i+3)===raw[i].repeat(3)?raw[i].repeat(3):raw[i];
      i+=quote.length;
      while (i<raw.length) { if(raw[i]==="\\"){i+=2;continue;} if(raw.slice(i,i+quote.length)===quote){i+=quote.length;break;} i++; }
      strings.push({ start,end:i,raw:raw.slice(start,i) }); blank(start,i); continue;
    }
    i++;
  }
  return { code:out.join(""), strings };
}

export function desktopChecklist(files) {
  const paths=(files??[]).filter(f=>/\.py$/i.test(f.file) && f.before !== f.after &&
    /(?:^|\n)[\t ]*(?:from\s+(?:PySide6|pystray)\b|import\s+(?:PySide6|pystray)\b)/.test(sourceMask(f.after,true).code)).map(f=>f.file);
  return paths.length ? `Desktop checklist (${paths.join(", ")}): check quitOnLastWindowClosed; avoid sys.exit from a daemon thread; wrap QThread.run in try/except and report failures.` : "";
}

function globalStubs(source) {
  const raw=String(source??"").split(/\r?\n/);
  const lines=sourceMask(source,true).code.split(/\r?\n/); const scopes=[]; const found=[];
  for(let i=0;i<lines.length;i++) {
    const line=lines[i]; if(!line.trim())continue;
    const indent=line.match(/^[\t ]*/)[0].replaceAll("\t","        ").length;
    while(scopes.length && indent<=scopes.at(-1).indent)scopes.pop();
    if(/^(?:async\s+)?(?:def|class|with)\b/.test(line.trim()))scopes.push({indent});
    if(!scopes.length && /\bsys\s*\.\s*modules\s*\[[^\]\n]*\]\s*=(?!=)/.test(line))found.push({line:i+1,signature:raw[i].trim()});
  }
  return found;
}

function netAdded(before, after, key) {
  const counts=new Map();
  for(const row of before)counts.set(key(row),(counts.get(key(row))??0)+1);
  return after.filter(row=>{const k=key(row),n=counts.get(k)??0;if(n){counts.set(k,n-1);return false;}return true;});
}

export function globalTestStubs(files) {
  return (files??[]).filter(f=>/\.py$/i.test(f.file)&&looksLikeTestFile(f.file)).flatMap(f=>
    netAdded(globalStubs(f.before),globalStubs(f.after),r=>r.signature).map(r=>({file:f.file,line:r.line,code:"global-test-stub",text:`WARN global test stub: ${f.file}:${r.line} — module-level sys.modules assignment can affect other tests`}))) ;
}

// Track enclosing FUNCTION rather than file: the nearest nested non-serializer function also excludes its keys.
function functions(source, python) {
  const code=sourceMask(source,python).code; const out=[];
  if(python) {
    const lines=code.split("\n"); let offset=0; // keep CR bytes so offsets agree with Windows source spans
    for(let i=0;i<lines.length;i++) {
      const m=lines[i].match(/^(\s*)(?:async\s+)?def\s+(\w+)\s*\(/);
      if(m) {
        const indent=m[1].length; let end=offset+lines[i].length+1;
        for(let j=i+1;j<lines.length;j++){if(lines[j].trim() && lines[j].match(/^\s*/)[0].length<=indent)break;end+=lines[j].length+1;}
        out.push({name:m[2],start:offset,end});
      }
      offset+=lines[i].length+1;
    }
  } else {
    const re=/(?:\bfunction\s+([\w$]+)\s*\([^)]*\)|\b(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*\(?|\b([\w$]+)\s*\([^)]*\)|\b(?:module\.)?exports\.([\w$]+)\s*=\s*(?:async\s*)?function(?:\s+[\w$]+)?\s*\([^)]*\))\s*\{/g;
    for(const m of code.matchAll(re)) {
      const name=m[1]??m[2]??m[3]??m[4]; if(["if","for","while","switch","catch","with"].includes(name))continue;
      const start=m.index; let depth=1,j=re.lastIndex;
      // matchAll uses its own regexp iterator; derive body position from the matched text.
      j=m.index+m[0].length;
      while(j<code.length&&depth){if(code[j]==="{")depth++;else if(code[j]==="}")depth--;j++;}
      if(!depth)out.push({name,start,end:j});
    }
  }
  return out;
}

function serializerKeys(source, python) {
  const raw=String(source??"");const {code,strings}=sourceMask(raw,python);const ranges=functions(raw,python);const out=[];
  const candidates=[];
  for(const s of strings) {
    if(!/^(['"])[^'"\r\n]{1,128}\1$/.test(s.raw))continue;
    if(!/^\s*:/.test(code.slice(s.end)))continue;
    const prev=code.slice(0,s.start).trimEnd().at(-1);if(!["{",","].includes(prev))continue;
    candidates.push({start:s.start,key:s.raw.slice(1,-1)});
  }
  if(!python)for(const m of code.matchAll(/[{,]\s*([A-Za-z_$][\w$]*)\s*:/g))candidates.push({start:m.index+m[0].indexOf(m[1]),key:m[1]});
  for(const c of candidates) {
    const range=ranges.filter(f=>f.start<c.start&&c.start<f.end).sort((a,b)=>b.start-a.start)[0];
    if(range&&serializer.test(range.name))out.push({function:range.name,key:c.key,line:raw.slice(0,c.start).split("\n").length});
  }
  return out;
}

export function serializerKeyGaps(files) {
  const tests=(files??[]).filter(f=>looksLikeTestFile(f.file)&&f.before!==f.after).map(f=>sourceMask(f.after,/\.py$/i.test(f.file)));
  const out=[];
  for(const f of files??[]) {
    if(looksLikeTestFile(f.file)||!/\.(?:[cm]?[jt]sx?|py)$/i.test(f.file))continue;
    const py=/\.py$/i.test(f.file);
    for(const r of netAdded(serializerKeys(f.before,py),serializerKeys(f.after,py),r=>`${r.function}:${r.key}`)) {
      if(tests.some(t=>word(r.function).test(t.code)||word(r.key).test(t.code)||t.strings.some(s=>s.raw.slice(1,-1)===r.key)))continue;
      out.push({file:f.file,...r,code:"serializer-key-without-test",text:`WARN serializer key without test: ${f.file}:${r.line} — ${r.function}.${r.key}; no changed test references this function or key`});
    }
  }
  return out;
}

export function unwiredExports(files, lookup, { maxCandidates = 24 } = {}) {
  const out=[];
  let candidates=0;
  for(const f of files??[]) {
    if(looksLikeTestFile(f.file)||!/\.[cm]?jsx?$/i.test(f.file)||f.after==null)continue;
    const exportsOf=source=>addedExportedFunctions(`+++ b/${f.file}\n${String(source??"").split("\n").map(l=>"+"+l).join("\n")}`, { limit: Infinity });
    const old=new Set(exportsOf(f.before).map(x=>x.name));
    for(const exp of exportsOf(f.after)) {
      if(old.has(exp.name))continue;
      if(candidates++>=maxCandidates)return out;
      const refs=lookup(exp.name);if(!Array.isArray(refs))continue;
      if(refs.some(p=>p.replaceAll("\\","/")!==f.file.replaceAll("\\","/")&&codeFile.test(p)&&!looksLikeTestFile(p)))continue;
      const range=functions(f.after,false).find(r=>r.name===exp.name);
      if(!range)continue; // undecidable declaration/body boundary, not evidence of absent production use
      const raw=String(f.after), outside=stripCommentsAndStrings(raw.slice(0,range.start)+" ".repeat(range.end-range.start)+raw.slice(range.end));
      const calledName=exp.name.replaceAll("$","\\$");
      if(new RegExp(`(?<![\\w$])${calledName}\\s*\\(`).test(outside))continue;
      out.push({...exp,code:"unwired-export",text:`WARN unwired export: ${exp.name} (${f.file}) — no production reference outside its own declaration; test-only references do not establish integration`});
    }
  }
  return out;
}

export function removalOracleConflicts(targets, tests, protectTests) {
  if(!protectTests)return [];
  return (targets??[]).filter(s=>typeof s==="string"&&identifier.test(s)).flatMap(symbol=>(tests??[])
    .filter(t=>isProtectedTestFile(t.file)&&typeof t.content==="string"&&word(symbol).test(sourceMask(t.content,/\.py$/i.test(t.file)).code))
    .map(t=>({symbol,file:t.file,text:`Removal/oracle conflict: ${symbol} is referenced by protected test ${t.file}. Only the operator can authorise RECKON_ALLOW_ORACLE_UPDATE=1; otherwise report CONTRADICTS: ${t.file} — <why the oracle conflicts with the requested removal>. No waiver was granted.`})));
}
