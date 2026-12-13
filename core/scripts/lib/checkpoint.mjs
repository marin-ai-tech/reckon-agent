// SPDX-License-Identifier: AGPL-3.0-or-later
//
// FEEDBACK (Cline-port checkpoints): a per-run baseline store — the original (pre-first-edit) content
// of every file the agent changes, so a file can be cleanly reverted to its run-start state. This is
// the SAFE core of "checkpoints": it only ever touches files the agent itself edited this run, never a
// user file it didn't. The mechanical auto-revert-on-regression POLICY (revert when a change broke a
// previously-passing test) is a separate layer built on top, deferred until it can be live-validated.
//
// Keys are caller-normalized repo-relative paths (see normRel in agent.mjs). A baseline value of `null`
// means the file did not exist at capture time (the agent created it) — reverting then removes it.
import fs from "node:fs";
import path from "node:path";

export function createCheckpointStore() {
  return { baselines: new Map() };
}

// Capture a file's baseline the FIRST time it's about to change. Idempotent — a later edit to the same
// file does NOT overwrite the run-start snapshot, so revert always returns to the clean starting point.
export function captureBaseline(store, relPath, priorContent) {
  if (!store || !relPath || store.baselines.has(relPath)) return;
  store.baselines.set(relPath, typeof priorContent === "string" ? priorContent : null);
}

export function hasBaseline(store, relPath) {
  return Boolean(store) && store.baselines.has(relPath);
}

// Files checkpointed this run, sorted.
export function listCheckpointed(store) {
  return store ? [...store.baselines.keys()].sort() : [];
}

// The run-start content for a file, `null` if it didn't exist then, or `undefined` if not checkpointed.
export function baselineContent(store, relPath) {
  return store && store.baselines.has(relPath) ? store.baselines.get(relPath) : undefined;
}

// Positive content evidence survives an operator commit, unlike Git's current dirty set.
// Unknown/unsafe reads never supply a claimed change; genuine reverted/identical edits remain absent.
export function changedCheckpointFiles(store, workspaceRoot, { ignore = () => false } = {}) {
  const changed=[];let total=0;
  for(const rel of listCheckpointed(store).slice(0,10000)) {
    if(ignore(rel))continue;
    let fd;
    try {
      const root=path.resolve(workspaceRoot),file=path.resolve(root,rel);
      if(typeof rel!=='string'||path.isAbsolute(rel)||path.win32.isAbsolute(rel)||!file.startsWith(root+path.sep))continue;
      const prior=baselineContent(store,rel);
      if(prior===undefined||typeof prior==='string'&&prior.includes('\ufffd'))continue;
      let stat;
      try {stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT'&&prior!==null)changed.push(rel);continue;}
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024||(total+=stat.size)>32*1024*1024)continue;
      const real=fs.realpathSync(file),realRoot=fs.realpathSync(root);if(!real.startsWith(realRoot+path.sep))continue;
      fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
      const before=fs.fstatSync(fd);if(before.size!==stat.size||before.ino!==stat.ino)continue;
      const buffer=Buffer.alloc(before.size+1),size=fs.readSync(fd,buffer,0,buffer.length,0),after=fs.fstatSync(fd);
      if(before.ino!==after.ino||before.mtimeMs!==after.mtimeMs||before.size!==after.size||size!==before.size)continue;
      const text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,size));
      if(prior===null||text!==prior)changed.push(rel);
    } catch { /* no positive evidence from an unavailable/unsafe current file */ }
    finally {if(fd!==undefined)fs.closeSync(fd);}
  }
  return changed;
}

// Revert a checkpointed file to its run-start state: rewrite the original content, or remove the file
// if the agent created it this run. `absPath` is the resolved absolute path; the caller is responsible
// for workspace-boundary validation.
export function revertToBaseline(store, relPath, absPath) {
  if (!hasBaseline(store, relPath)) {
    return { error: `No checkpoint for ${relPath} — it was not edited this run, so there is nothing to revert.` };
  }
  const prior = store.baselines.get(relPath);
  if (prior === null) {
    let removed = false;
    try {
      if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        fs.unlinkSync(absPath);
        removed = true;
      }
    } catch (err) {
      return { error: `Could not remove ${relPath}: ${err.message}` };
    }
    return { reverted: relPath, action: removed ? "removed (the agent created it this run)" : "already absent" };
  }
  try {
    fs.writeFileSync(absPath, prior, "utf8");
  } catch (err) {
    return { error: `Could not restore ${relPath}: ${err.message}` };
  }
  return { reverted: relPath, action: "restored to its run-start content" };
}

// Revert EVERY checkpointed file to its run-start state (the mechanical auto-revert action). Returns the
// per-file results. `workspaceRoot` resolves the normalized relative keys back to absolute paths.
export function revertAllToBaseline(store, workspaceRoot) {
  return listCheckpointed(store).map((rel) => revertToBaseline(store, rel, path.join(workspaceRoot, rel)));
}

// Read the CURRENT on-disk content of every checkpointed file (null when absent), so a TRIAL revert can
// be undone — used by the gate's auto-revert to materialize the baseline, test it, then restore the edits
// if the failure turns out not to be a regression this run introduced.
export function snapshotCurrent(store, workspaceRoot) {
  const map = new Map();
  for (const rel of listCheckpointed(store)) {
    const abs = path.join(workspaceRoot, rel);
    let current = null;
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) current = fs.readFileSync(abs, "utf8");
    } catch {
      current = null;
    }
    map.set(rel, current);
  }
  return map;
}

// Write a captured content map back to disk (undo a trial revert). A null value means the file should not
// exist (remove it).
export function restoreContentMap(map, workspaceRoot) {
  for (const [rel, content] of map) {
    const abs = path.join(workspaceRoot, rel);
    try {
      if (content === null) {
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
      } else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, "utf8");
      }
    } catch {
      // best-effort restore
    }
  }
}
