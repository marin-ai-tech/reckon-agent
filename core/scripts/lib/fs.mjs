// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function ensureAbsolutePath(cwd, maybePath) {
  return path.isAbsolute(maybePath) ? maybePath : path.resolve(cwd, maybePath);
}

export function createTempDir(prefix = "deepseek-plugin-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// FEEDBACK (audit P2 — temp leak): the metamorphic/mutation flows mkdtemp a scratch dir cleaned in a `finally`, but an
// external SIGKILL (which no signal handler can catch) bypasses it, so a force-killed long run can leave a
// `reckon-mm-*` behind. Sweep our OWN stale scratch dirs (older than maxAgeMs by mtime) from the temp root — bounded,
// best-effort, only touches name-prefixed dirs we created, never throws. `now` is injected for testing. Returns the
// count removed. The age threshold is generous (a live run is <1h) so a still-active concurrent run is never touched.
export function sweepStaleTempDirs(tmpRoot, prefixes, maxAgeMs, now = Date.now()) {
  let removed = 0;
  let entries;
  try {
    entries = fs.readdirSync(tmpRoot);
  } catch {
    return 0;
  }
  for (const name of entries) {
    if (!prefixes.some((p) => name.startsWith(p))) continue;
    const full = path.join(tmpRoot, name);
    try {
      const st = fs.statSync(full);
      if (!st.isDirectory() || now - st.mtimeMs < maxAgeMs) continue;
      fs.rmSync(full, { recursive: true, force: true });
      removed++;
    } catch {
      /* race / permission / already gone — skip */
    }
  }
  return removed;
}

export function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

export function writeJsonFile(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function safeReadFile(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
}

let __atomicWriteCounter = 0;

// FEEDBACK (audit P2 — write atomicity): a direct fs.writeFileSync can leave a user's file truncated/corrupted if the
// process is killed (abort, SIGKILL, power loss) part-way through a large write. Write to a sibling temp file in the
// SAME directory (so the rename is a same-volume atomic op) then rename over the target — renameSync replaces the
// destination on both POSIX and Windows (libuv MoveFileEx REPLACE_EXISTING). The temp is same-dir (not os.tmpdir) so
// the rename can't become a cross-device copy. Existing file mode is preserved across the replace. If the rename
// fails (locked file / AV / FS quirk), fall back to a direct write so we never turn a would-succeed write into a
// failure — the atomicity is best-effort, the write itself is guaranteed.
export function atomicWriteFileSync(filePath, data, encoding = "utf8") {
  const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.reckon-tmp-${process.pid}-${__atomicWriteCounter++}`);
  try {
    fs.writeFileSync(tmp, data, encoding);
    try {
      const st = fs.statSync(filePath); // preserve existing file mode (e.g. the executable bit) across the replace
      fs.chmodSync(tmp, st.mode);
    } catch {
      /* new file, or stat/chmod unsupported (Windows) — default mode is fine */
    }
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      fs.writeFileSync(filePath, data, encoding); // fallback: guarantee the write even if the atomic rename can't happen
    }
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    fs.writeFileSync(filePath, data, encoding); // temp write failed (dir perms?) — try a direct write; propagate if it throws
  }
}

export function isProbablyText(buffer) {
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (const value of sample) {
    if (value === 0) {
      return false;
    }
  }
  return true;
}

export function readStdinIfPiped() {
  if (process.stdin.isTTY) {
    return "";
  }
  return fs.readFileSync(0, "utf8");
}
