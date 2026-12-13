// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.193.0 (ENG-10): an export is the selected job's recorded evidence, never today's workspace diff.
import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "./redact.mjs";
import { buildTerminalDiagnostics } from "./terminal-diagnostics.mjs";

const MAX_BYTES = 2 * 1024 * 1024;
const PRIVATE = /^(?:\.reckon|\.git|\.codegraph|\.ssh|\.aws|\.azure|\.gnupg|\.env(?:\..*)?)$/i;
const SECRET = /(?:api_?key|(?:access|auth|refresh|session)_?token|client_?secret|authorization|password|passwd|credentials?|access_?key(?:_id)?)(?:$|_)|(?:^|_)(?:token|secret)(?:$|_)/i;

function safeValue(value, env, depth = 0) {
  if (depth > 40) throw new Error("result export nesting limit exceeded");
  if (typeof value === "string") return redactSecrets(value, env).replace(/https?:\/\/[^\s<>"']+/g, raw => {
    try { const url = new URL(raw); if (url.username || url.password || url.search) return `${url.origin}${url.pathname}[REDACTED URL DETAILS]`; } catch { /* ordinary prose */ }
    return raw;
  });
  if (Array.isArray(value)) return value.map(v => safeValue(v, env, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET.test(k) ? "***REDACTED***" : safeValue(v, env, depth + 1)]));
  return value ?? null;
}

export function safeExecutionConfig({ model, thinking, write, maxIterations, deadline, baseUrl } = {}) {
  let provider = null;
  try { provider = new URL(baseUrl || "https://api.deepseek.com").origin; } catch { /* invalid config is not a safe URL */ }
  return { model: model ?? null, thinking: thinking ?? null, write: Boolean(write), maxIterations: maxIterations ?? null, deadline: deadline ?? null, provider };
}

function capturedDiffs(eventsFile, jobId) {
  if (!eventsFile) return null;
  let fd;
  try {
    const before = fs.lstatSync(eventsFile);
    if (before.isSymbolicLink() || !before.isFile() || before.size > MAX_BYTES) return null;
    fd = fs.openSync(eventsFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = fs.fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.size > MAX_BYTES) return null;
    const data = Buffer.alloc(MAX_BYTES + 1); let length = 0;
    while (length < data.length) { const n = fs.readSync(fd, data, length, data.length - length, length); if (!n) break; length += n; }
    if (length > MAX_BYTES) return null;
    const rows = data.subarray(0, length).toString("utf8").split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    const selected = rows.filter(row => row.job === jobId);
    if (!selected.length) return null; // a foreign/empty log is missing evidence, not proof of zero captured edits
    return selected.filter(row => row.type === "file.edit").map(row => ({
      path: row.path ?? null, seq: row.seq ?? null,
      old_text: row.old_text ?? null, new_text: row.new_text ?? null,
      text_truncated: Boolean(row.text_truncated), text_redacted: Boolean(row.text_redacted),
      text_omitted: row.text_omitted ?? (!Object.hasOwn(row, "old_text") || !Object.hasOwn(row, "new_text") ? "not-recorded" : null)
    }));
  } catch { return null; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function buildResultExport({ job, storedJob, eventsFile, env = process.env } = {}) {
  const result = storedJob?.result ?? {}, snapshot = result.executionSnapshot ?? {};
  const fields = { brief: snapshot.brief ?? null, source: snapshot.source ?? null, configuration: snapshot.configuration ?? null, plan: snapshot.plan ?? null, obligations: snapshot.obligations ?? result.obligations ?? null, verdict: result.verdict ?? null, diff: capturedDiffs(eventsFile, job?.id), terminal:result.terminal??buildTerminalDiagnostics({payload:result,exitStatus:Number.isInteger(result.status)?result.status:null,env}) };
  const payload = safeValue({ v: 1, job: { id: job?.id ?? null, status: storedJob?.status ?? job?.status ?? null, completedAt: storedJob?.completedAt ?? null }, ...fields, unavailable: Object.keys(fields).filter(key => fields[key] === null) }, env);
  if (Buffer.byteLength(JSON.stringify(payload)) > MAX_BYTES) throw new Error("result export exceeds 2 MiB; no partial export was written");
  return payload;
}

export function writeResultExport(workspaceRoot, destination, payload) {
  const root = fs.realpathSync(workspaceRoot), absolute = path.resolve(root, String(destination ?? ""));
  const relative = path.relative(root, absolute), parts = relative.split(path.sep);
  if (!String(destination ?? "").trim() || !relative || path.isAbsolute(relative) || parts.some(p => p === ".." || PRIVATE.test(p.replace(/[. ]+$/, "")) || PRIVATE.test(p)) || parts.some(p => /[:\x00-\x1f]/.test(p))) throw new Error("result export requires a contained non-private file");
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part);
    if (fs.lstatSync(dir).isSymbolicLink() || !fs.statSync(dir).isDirectory()) throw new Error("result export refuses linked parents");
  }
  const data = JSON.stringify(payload, null, 2) + "\n";
  if (Buffer.byteLength(data) > MAX_BYTES) throw new Error("result export exceeds 2 MiB");
  // Exclusive create refuses existing files, final links and accidental overwrites; don't create missing parents.
  const fd = fs.openSync(absolute, "wx", 0o600);
  try { fs.writeFileSync(fd, data, "utf8"); }
  catch (error) { fs.closeSync(fd); fs.unlinkSync(absolute); throw error; }
  fs.closeSync(fd);
  return absolute;
}
