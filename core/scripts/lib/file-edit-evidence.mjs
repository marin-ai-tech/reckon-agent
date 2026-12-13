// SPDX-License-Identifier: AGPL-3.0-or-later
// PORT-2: diff views need actual file bytes around a successful tool, not the model's intended replacement.
import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "./redact.mjs";
import { isSecretEnvName } from "./process.mjs";

export const EDIT_TEXT_LIMIT = 64 * 1024;
const BATCH_TEXT_LIMIT = 1024 * 1024;
const MAX_PATHS = 32;
const inside = (root, candidate) => { const rel = path.relative(root, candidate); return !rel || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel)); };
const omitted = reason => ({ omitted: reason });
function boundedUtf8(text, limit) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit) return { text, truncated: false };
  let end = limit;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return { text: bytes.subarray(0, end).toString("utf8"), truncated: true };
}

function readSide(state, relative) {
  let fd;
  try {
    const root = fs.realpathSync(state.workspaceRoot), absolute = path.resolve(state.workspaceRoot, relative);
    if (!inside(path.resolve(state.workspaceRoot), absolute)) return omitted("outside-workspace");
    let ancestor = absolute;
    while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
    if (!inside(root, fs.realpathSync(ancestor))) return omitted("outside-workspace");
    if (state.within && !state.within(state.workspaceRoot, relative)) return omitted("outside-workspace");
    let before;
    try { before = fs.lstatSync(absolute); }
    catch (error) { if (error.code === "ENOENT") return { text: null, exists: false, truncated: false }; throw error; }
    if (!before.isFile() || before.isSymbolicLink()) return omitted("not-regular-file");
    if (state.remaining <= 0) return omitted("snapshot-budget");
    // Read beyond the displayed boundary before redacting: a key split by the excerpt boundary must still be masked.
    const longestSecret = Math.max(8192, ...Object.entries(state.env).filter(([k, v]) => isSecretEnvName(k) && typeof v === "string").map(([, v]) => Buffer.byteLength(v, "utf8")));
    const readLimit = EDIT_TEXT_LIMIT + longestSecret + 256;
    if (readLimit > BATCH_TEXT_LIMIT) return omitted("secret-bound");
    fd = fs.openSync(absolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return omitted("file-changed");
    const buffer = Buffer.alloc(readLimit); let read = 0;
    while (read < readLimit) { const n = fs.readSync(fd, buffer, read, readLimit - read, read); if (!n) break; read += n; }
    const bytes = buffer.subarray(0, read);
    if (bytes.includes(0)) return omitted("binary");
    let raw;
    try { raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: opened.size > read }); }
    catch { return omitted("non-utf8"); }
    const after = fs.lstatSync(absolute), final = fs.fstatSync(fd);
    if (after.dev !== opened.dev || after.ino !== opened.ino || final.size !== opened.size || final.mtimeMs !== opened.mtimeMs
        || !inside(root, fs.realpathSync(absolute))) return omitted("file-changed");
    const safe = redactSecrets(raw, state.env);
    const bounded = boundedUtf8(safe, Math.min(EDIT_TEXT_LIMIT, state.remaining));
    state.remaining -= Buffer.byteLength(bounded.text, "utf8");
    return { ...bounded, exists: true, truncated: bounded.truncated || opened.size > read, redacted: safe !== raw };
  } catch { return omitted("unreadable"); }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* no retained descriptor */ } }
}

export function captureEditEvidence({ workspaceRoot, paths = [], within = null, env = process.env }) {
  const state = { workspaceRoot, within, env, remaining: BATCH_TEXT_LIMIT, before: new Map() };
  for (const relative of [...new Set(paths)].slice(0, MAX_PATHS)) {
    if (typeof relative === "string" && relative) state.before.set(relative, readSide(state, relative));
  }
  return state;
}

export function completeEditEvidence(state, relative) {
  const before = state.before.get(relative);
  if (!before) return { text_omitted: "not-snapshotted" };
  const after = readSide(state, relative);
  if (before.omitted || after.omitted) return { text_omitted: before.omitted || after.omitted };
  return { old_text: before.text, new_text: after.text,
    ...(before.truncated || after.truncated ? { text_truncated: true } : {}),
    ...(before.redacted || after.redacted ? { text_redacted: true } : {}) };
}
