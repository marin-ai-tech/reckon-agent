// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { _internals } from "../scripts/lib/agent.mjs";
import { executeTaskRun } from "../scripts/reckon-companion.mjs";
import { resolveWorkspaceRoot, withWorkspaceResolution } from "../scripts/lib/workspace.mjs";

const { withinWorkspace, realpathOfNearestExisting } = _internals;

function mk() {
  // realpath so the workspace root and the guard's internal realpath agree (macOS /tmp, Windows short names).
  // `.native` since CF4 — the guard resolves both sides that way now, and a helper that normalised the root
  // differently from the code under test is what kept this suite from ever seeing the short-name mismatch.
  return (fs.realpathSync.native ?? fs.realpathSync)(fs.mkdtempSync(path.join(os.tmpdir(), "reckon-ws-")));
}

// The root as the OS hands it to us, un-normalised — on Windows that is the 8.3 spelling
// (C:\Users\ADMINI~1\…), which is what an operator's own `%TEMP%` path actually looks like.
function mkRaw() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "reckon-raw-"));
}

// FEEDBACK (audit P2 — symlink escape): withinWorkspace must reject a path that resolves (through a symlink/junction)
// outside the workspace, while still allowing ordinary in-workspace paths and files that don't exist yet.
test("withinWorkspace: allows an ordinary in-workspace path", async () => {
  const ws = mk();
  try {
    assert.equal(withinWorkspace(ws, "src/app.js"), path.join(ws, "src", "app.js"));
    const git=cwd=>{const r=spawnSync('git',['init','--initial-branch=main'],{cwd,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);};
    git(ws);    const child=path.join(ws,'nested'),other=path.join(ws,'other');fs.mkdirSync(child);fs.mkdirSync(other);
    await withWorkspaceResolution(child,async()=>{
      assert.equal(path.resolve(resolveWorkspaceRoot(child)),ws);git(child);
      for(let i=0;i<12;i++)assert.equal(path.resolve(resolveWorkspaceRoot(child)),ws,'state identity remains pinned through repository initialization');
      await withWorkspaceResolution(other,async()=>{git(other);assert.equal(path.resolve(resolveWorkspaceRoot(other)),ws);});
      await Promise.resolve();assert.equal(path.resolve(resolveWorkspaceRoot(child)),ws);
    });
    assert.equal(path.resolve(resolveWorkspaceRoot(child)),child,'a later execution sees the new repository');
    const task=path.join(ws,'task');fs.mkdirSync(task);
    await assert.rejects(executeTaskRun({cwd:task,write:true,get judgeRole(){
      git(task);assert.equal(path.resolve(resolveWorkspaceRoot(task)),ws,'task scope precedes validation');return true;
    }}),/--judge-role is read-only/);
    assert.equal(path.resolve(resolveWorkspaceRoot(task)),task,'rejected tasks release their scope');
    await Promise.all([withWorkspaceResolution(child,async()=>{await Promise.resolve();assert.equal(path.resolve(resolveWorkspaceRoot(child)),child);}),withWorkspaceResolution(other,async()=>{await Promise.resolve();assert.equal(path.resolve(resolveWorkspaceRoot(other)),other);})]);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("withinWorkspace: allows a not-yet-existing file (write_file target)", () => {
  const ws = mk();
  try {
    assert.equal(withinWorkspace(ws, "brand/new/file.txt"), path.join(ws, "brand", "new", "file.txt"));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("withinWorkspace: rejects a lexical escape (../.. and absolute)", () => {
  const ws = mk();
  try {
    assert.equal(withinWorkspace(ws, "../../etc/passwd"), null);
    assert.equal(withinWorkspace(ws, path.resolve(os.tmpdir(), "elsewhere.txt")), null);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("withinWorkspace: rejects a symlink that escapes the workspace, allows one that stays inside", () => {
  const ws = mk();
  const outside = mk();
  try {
    fs.writeFileSync(path.join(outside, "secret.txt"), "sk-live");
    fs.writeFileSync(path.join(ws, "inside.txt"), "ok");
    let symlinksWork = true;
    try {
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(ws, "escape"));
      fs.symlinkSync(path.join(ws, "inside.txt"), path.join(ws, "loopback"));
    } catch {
      symlinksWork = false; // e.g. Windows without symlink privilege — can't exercise this path
    }
    if (!symlinksWork) return;
    assert.equal(withinWorkspace(ws, "escape"), null, "symlink to an outside file is rejected");
    assert.equal(withinWorkspace(ws, "loopback"), path.join(ws, "loopback"), "symlink to an inside file is allowed");
    // and reading THROUGH a symlinked directory that escapes is rejected too
    try {
      fs.symlinkSync(outside, path.join(ws, "outdir"));
      assert.equal(withinWorkspace(ws, path.join("outdir", "secret.txt")), null, "path through an escaping dir symlink is rejected");
    } catch {
      /* dir symlink may need a separate privilege — skip if unavailable */
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

// FEEDBACK (QA harness, CF4): a link inside the workspace, under a root the caller spells differently from the
// way the filesystem canonicalises it. On Windows that is the real case — an 8.3 root (`C:\Users\ADMINI~1\…`,
// which is what %TEMP% is here) with a junction whose target is stored long: plain realpathSync expands the
// junction but not the short root, the two sides stop agreeing, and a file genuinely INSIDE the workspace is
// refused. It fails closed, so it cost availability rather than safety — and `mk()` above normalised the root
// through the same resolver as the guard, which is precisely why this suite never saw it.
test("withinWorkspace: a link inside the workspace is admitted even when the root is spelled differently", () => {
  const raw = mkRaw();
  const root = path.join(raw, "ws");
  const real = path.join(root, "packages", "core");
  fs.mkdirSync(real, { recursive: true });
  fs.writeFileSync(path.join(real, "file.txt"), "inside", "utf8");
  const canonical = (fs.realpathSync.native ?? fs.realpathSync)(root);
  try {
    let linked = true;
    try {
      if (process.platform === "win32") {
        // A junction pointing at the CANONICAL (long) spelling of a directory inside the same workspace.
        const r = spawnSync("cmd", ["/c", "mklink", "/J", path.join(root, "core-link"), path.join(canonical, "packages", "core")], { encoding: "utf8" });
        if (r.status !== 0) linked = false;
      } else {
        fs.symlinkSync(path.join(canonical, "packages", "core"), path.join(root, "core-link"));
      }
    } catch {
      linked = false; // Windows without the privilege, or a filesystem without links
    }
    if (!linked) return;
    const target = path.join("core-link", "file.txt");
    assert.ok(withinWorkspace(root, target), "the root as the OS spelled it — this is the case that was refused");
    assert.ok(withinWorkspace(canonical, target), "…and the canonical spelling, which always worked");
    // The guarantee this must not trade away: a genuine escape is still refused from either spelling.
    const outside = mkRaw();
    try {
      fs.writeFileSync(path.join(outside, "secret.txt"), "sk-live", "utf8");
      let escaped = true;
      try {
        if (process.platform === "win32") {
          const r = spawnSync("cmd", ["/c", "mklink", "/J", path.join(root, "out-link"), outside], { encoding: "utf8" });
          if (r.status !== 0) escaped = false;
        } else {
          fs.symlinkSync(outside, path.join(root, "out-link"));
        }
      } catch {
        escaped = false;
      }
      if (escaped) {
        assert.equal(withinWorkspace(root, path.join("out-link", "secret.txt")), null, "a link OUT of the workspace is still refused");
        assert.equal(withinWorkspace(canonical, path.join("out-link", "secret.txt")), null);
      }
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(raw, { recursive: true, force: true });
  }
});

test("realpathOfNearestExisting: resolves the existing ancestor and re-attaches the missing tail", () => {
  const ws = mk();
  try {
    const got = realpathOfNearestExisting(path.join(ws, "does", "not", "exist.txt"));
    assert.equal(got, path.join(ws, "does", "not", "exist.txt"), "existing root resolved, missing tail preserved");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
