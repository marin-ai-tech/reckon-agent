// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (chat-polish, IDE-6): the workspace drive's free space for `setup --json`. Field: on 2026-10-20 the machine
// reached 0 bytes free and runs died with ENOSPC, which read like engine crashes; nothing before the run said the disk
// was full. A lib (not a companion export) so the thresholds and the ready rule are testable with a stubbed statfs.
import fs from "node:fs";

import { resolveWorkspaceRoot } from "./workspace.mjs";

export const FAIL_BYTES = 209715200; // 200 MiB: below this a run is likely to die mid-write
export const WARN_BYTES = 2147483648; // 2 GiB: below this the operator is told, Send stays enabled

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/** Binary units, one decimal, round half up: MiB below 1 GiB, else GiB. Not a finite non-negative number -> "". */
export function formatBytes(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "";
  const [value, unit] = n < GIB ? [n / MIB, "MiB"] : [n / GIB, "GiB"];
  return `${(Math.round(value * 10) / 10).toFixed(1)} ${unit}`;
}

/**
 * `{ freeBytes, ok, level }` for the drive holding `root`: freeBytes = bavail * bsize; `fail` below 200 MiB, `warn`
 * below 2 GiB, else `ok` (strict `<`: exactly 200 MiB is `warn`, exactly 2 GiB is `ok`); `ok` is false only for
 * `fail`. A throwing statfs is `unknown` with freeBytes null - never a zero that would read as a full disk.
 */
export async function diskStatus(root, { statfs = fs.promises.statfs } = {}) {
  try {
    const s = await statfs(root);
    const freeBytes = Number(s.bavail) * Number(s.bsize);
    if (!Number.isFinite(freeBytes) || freeBytes < 0) return { freeBytes: null, ok: null, level: "unknown", error: "EBADSTAT" };
    const level = freeBytes < FAIL_BYTES ? "fail" : freeBytes < WARN_BYTES ? "warn" : "ok";
    return { freeBytes, ok: level !== "fail", level };
  } catch (err) {
    return { freeBytes: null, ok: null, level: "unknown", error: String(err?.code ?? "ERROR") };
  }
}

/** The disk of the workspace root of `cwd` (the git top level when there is one), not of process.cwd(). */
export function workspaceDisk(cwd, { statfs } = {}) {
  return diskStatus(resolveWorkspaceRoot(cwd), statfs ? { statfs } : {});
}

/** The disk can only make `ready` false (on `fail`); `warn` and `unknown` leave it as the other checks set it. */
export function readyWithDisk(ready, disk) {
  return Boolean(ready) && disk?.level !== "fail";
}
