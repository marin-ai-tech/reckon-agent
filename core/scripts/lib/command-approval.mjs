// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0 (ENG-3): one exact, bounded cleanup may be proposed to the operator. No shell language,
// wrapper, wildcard, outside path or protected subtree is eligible for this escape from the rm pattern rule.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { assessCommandRisk, classifyTarget } from "./command-risk.mjs";
import { matchesProtected, writesEngineState } from "./protected-paths.mjs";
import { isProtectedTestFile } from "./test-hint.mjs";
const privateStore=/(?:^|\/)(?:\.git|\.ssh|\.aws|\.gnupg|\.kube|\.docker)(?:\/|$)|(?:^|\/)\.config\/gcloud(?:\/|$)/i;

export function approvalCandidate(command, ctx) {
  const m=String(command).match(/^rm\s+(-[rfv]+)\s+(?:--\s+)?(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s'"\r\n]+))$/);
  if(!m || !m[1].includes("r") || !ctx?.write)return null;
  const target=m[2]??m[3]??m[4];
  if(!target || target.startsWith("-") || /[$`%!;&|<>*?{}\[\]~]/.test(target) || path.isAbsolute(target))return null;
  const bounds={workspaceRoot:ctx.workspaceRoot,home:os.homedir()};
  const risk=assessCommandRisk(command,bounds);
  if(risk.blocked || classifyTarget(target,bounds)!=="bounded")return null;
  try {
    const root=fs.realpathSync(ctx.workspaceRoot), abs=path.resolve(root,target);
    if(abs===root || !abs.startsWith(root+path.sep))return null;
    // Inspect every ancestor: even a contained alias must not change what the approval names.
    let cursor=abs;
    while(cursor!==root){if(fs.lstatSync(cursor).isSymbolicLink())return null;cursor=path.dirname(cursor);}
    let remaining=2000;
    const visit=file=>{
      if(--remaining<0)return false;
      if(privateStore.test(file.replaceAll("\\","/")))return false;
      const rel=path.relative(root,file).split(path.sep).join("/");
      if(writesEngineState(rel)||writesEngineState(rel+"/")||matchesProtected(rel,ctx.protectedPaths)||ctx.protectTests&&isProtectedTestFile(rel))return false;
      const stat=fs.lstatSync(file);if(stat.isSymbolicLink())return false;
      return !stat.isDirectory()||fs.readdirSync(file).every(n=>visit(path.join(file,n)));
    };
    if(!visit(abs))return null;
    return { target, workspace:root, key:JSON.stringify([root,command]) };
  } catch { return null; } // unknown target is a refusal, not an approval candidate
}

const attempts=new WeakMap();
export function claimApprovalAttempt(ctx,key) {
  // Checkpoints are shared by the run's automatic continuation segments; no permission survives in a file.
  const owner=ctx.checkpoints??ctx;
  let seen=attempts.get(owner);if(!seen){seen=new Set();attempts.set(owner,seen);}
  if(seen.has(key))return false;
  seen.add(key);return true;
}
