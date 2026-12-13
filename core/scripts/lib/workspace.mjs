// SPDX-License-Identifier: AGPL-3.0-or-later
import { ensureGitRepository, mayDiscoverGit } from "./git.mjs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

// ENG-24, v3.202.0: one 24-case file spent37s on410 root probes.
// Pin state identity for an execution, not globally: later runs discover afresh.
const execution = new AsyncLocalStorage();
const keyOf=cwd=>{const key=path.resolve(cwd);return process.platform==="win32"?key.toLowerCase():key;};
export function withWorkspaceResolution(cwd,work) {
  if(typeof cwd!=="string"||!cwd)return work();
  const input=keyOf(cwd),scope=execution.getStore();
  if(scope&&(input===scope.input||input===scope.rootKey))return work();
  const root=resolveWorkspaceRoot(cwd);
  return execution.run({input,root,rootKey:typeof root==="string"?keyOf(root):null},work);
}

export function resolveWorkspaceRoot(cwd) {
  const key=typeof cwd==="string"?keyOf(cwd):null,scope=execution.getStore();
  if (scope && (key === scope.input || key === scope.rootKey)) return scope.root;
  if (!mayDiscoverGit(cwd)) return cwd;
  try {
    return ensureGitRepository(cwd);
  } catch {
    return cwd;
  }
}
