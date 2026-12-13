// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import {boundedProcessTimeout,gitSpawnSync} from './process.mjs';
import {splitCommandChain,tokenizeCommand} from './command-risk.mjs';

// This is a human-imposed workflow condition, never a default obligation or permission to publish.
// Keep the exact named remote/ref: cleanliness and a local commit alone do not prove publication.
export function sourcePublicationDirective(text) {
  let directive;
  const rules = /(?:before\s+(?:automated\s+)?(?:checks|tests|builds)[^;\n]{0,240}|перед\s+(?:автоматическ[\p{L}]*\s+)?(?:проверк[\p{L}]*|тест[\p{L}]*|сборк[\p{L}]*)[^;\n]{0,240})/giu;
  for (const match of String(text ?? '').matchAll(rules)) {
    const clause = match[0];
    if (/(?:publication\s+(?:is\s+)?not\s+required|(?:commit|push|публикац[\p{L}]*)\s+не\s+(?:нуж[\p{L}]*|треб[\p{L}]*))/iu.test(clause)) { directive = null; continue; }
    if (!/(?:commit\s*\/\s*push|commit\s+(?:and|then)\s+push|зафиксир[\p{L}]*[^;\n]{0,60}отправ[\p{L}]*)/iu.test(clause)) continue;
    const ref = clause.match(/\borigin\s+HEAD:(refs\/heads\/[A-Za-z0-9_./-]+)/)?.[1]?.replace(/[.]+$/,'') ?? null;
    directive = Object.freeze({remote:'origin', ref: ref && !/(?:\.\.|\/\/|\/$|\.lock$)/.test(ref) ? ref : null});
  }
  return directive;
}

export function needsPublishedSource(command, policy) {
  if (!policy?.sourcePublication) return false;
  const original = String(command ?? ''), text = original.replace(/["']/g,'');
  if ((policy.commands ?? []).some(row => row.command === original)) return true;
  // A shell's cwd prefix or quoting does not remove a human publication condition from a named
  // custom check. Match executable token sequences, never text inside a cat/printf argument.
  const agreed=(policy.commands??[]).flatMap(row=>splitCommandChain(row.command).map(part=>tokenizeCommand(part).map(token=>token.text)));
  const invokesAgreed=(line,depth=0)=>splitCommandChain(line).some(part=>{
    const tokens=tokenizeCommand(part).map(token=>token.text);
    if(agreed.some(expected=>expected.length>0&&expected.length===tokens.length&&expected.every((value,i)=>value===tokens[i])))return true;
    const shell=String(tokens[0]??'').replaceAll('\\','/').split('/').at(-1);
    if(depth>=3||!/^(?:bash|sh|dash|zsh|ksh|fish|cmd(?:\.exe)?|pwsh(?:\.exe)?|powershell(?:\.exe)?)$/i.test(shell))return false;
    const option=tokens.findIndex((token,i)=>i>0&&/^(?:-[a-z]*c|\/c|\/k|-command)$/i.test(token));
    return option>0&&tokens[option+1]!==undefined&&invokesAgreed(tokens[option+1],depth+1);
  });
  if(invokesAgreed(original))return true;
  // Preliminary compilation belongs to the same condition. Reading files, Git metadata and CodeGraph
  // exploration do not. Unknown custom checks are covered when named as agreed command criteria.
  return /(?:^|[\s\/\\;&|])(?:gradlew?(?:\.bat)?|mvnw?(?:\.cmd)?|mvn(?:\.cmd)?|gradle|pytest|ctest|javac)(?=\s|$)|\bnode(?:\.exe)?\s+--test\b|\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|check|build|lint|typecheck)\b|\b(?:cargo|go|dotnet|make|cmake)\s+(?:test|check|build|compile|verify|all)\b/i.test(text);
}

export function verifySourcePublication(root, policy, {env = process.env, timeout = 10000} = {}) {
  const condition = policy?.sourcePublication;
  if (!condition) return {ok:true, required:false};
  const refused = code => ({ok:false, required:true, code, executed:false, exitCode:null,
    error:`Check not executed: source publication is not verified (${code}). Ask the operator to commit/push the final source to origin ${condition.ref ?? '(confirm the target ref)'}; no Git mutation permission is granted.`});
  if (!condition.ref) return refused('target-ref-missing');
  const childEnv = {...env, GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'};
  const stateRelative = env.CLAUDE_PLUGIN_DATA ? path.relative(path.resolve(root),path.resolve(env.CLAUDE_PLUGIN_DATA)).replace(/\\/g,'/') : null;
  const ownedState = stateRelative && stateRelative !== '..' && !stateRelative.startsWith('../') && !path.isAbsolute(stateRelative) ? stateRelative : null;
  for (const key of Object.keys(childEnv)) if (/^(?:RECKON|DEEPSEEK|OPENAI|ANTHROPIC)_API_KEY$/i.test(key)) delete childEnv[key];
  let deadline;
  try { deadline = Date.now() + boundedProcessTimeout(Math.max(1, Math.min(10000, Number(timeout) || 10000)),10000); }
  catch { return refused('deadline-exhausted'); }
  const git = args => {
    const left = deadline - Date.now();
    if (left <= 0) return null;
    const r = gitSpawnSync(['-c','core.fsmonitor=false',...args], {cwd:root, env:childEnv, shell:false, windowsHide:true, encoding:'utf8', maxBuffer:1024*1024, timeout:left});
    return r.error || r.signal || r.status !== 0 ? null : r.stdout;
  };
  try {
    const top = git(['rev-parse','--show-toplevel']);
    if (!top || fs.realpathSync(top.trim()) !== fs.realpathSync(path.resolve(root))) return refused('repository-unavailable');
    const status = git(['status','--porcelain=v1','-z','--untracked-files=all']);
    if (status === null) return refused('status-unavailable');
    const entries = status.split('\0').filter(Boolean);
    for (let i=0;i<entries.length;i++) {
      const entry=entries[i], state=entry.slice(0,2), name=entry.slice(3).replace(/\\/g,'/');
      if (/[RC]/.test(state)) i++; // the second name is a rename/copy source, not another status record
      // Ignored build products are already absent from git status. Do not exempt arbitrary untracked
      // build inputs just because they sit in a directory called build/ or .gradle/.
      if (/^(?:\.reckon|\.codegraph)\//.test(name) || ownedState && (name===ownedState || name.startsWith(ownedState+'/'))) continue;
      return refused('unpublished-file-changes');
    }
    const head = git(['rev-parse','--verify','HEAD'])?.trim();
    const remote = git(['ls-remote','--exit-code','origin',condition.ref]);
    if (!head || !/^[a-f0-9]{40,64}$/.test(head) || !remote) return refused('remote-unavailable');
    const rows=remote.trim().split(/\r?\n/).map(row=>row.split(/\s+/));
    if (rows.length!==1 || rows[0][0]!==head || rows[0][1]!==condition.ref) return refused('remote-head-mismatch');
    return {ok:true, required:true, head, remote:'origin', ref:condition.ref};
  } catch { return refused('observation-unavailable'); }
}
