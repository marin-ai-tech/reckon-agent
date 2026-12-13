// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.193.0 (ENG-2): disclose actual dispatch loss, never promise recovery from a failed/truncated archive.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { redactSecrets } from "./redact.mjs";
import { engineProgress } from "./engine-progress.mjs";

export function discloseContinuity(original, replay, { resume = false, workspaceRoot = null, onProgress = null, fsImpl = fs, recoveryEnabled = true, env = process.env } = {}) {
  const compacted = resume && JSON.stringify(original) !== JSON.stringify(replay);
  const dropped = Math.max(0, original.length - replay.length);
  let recovery = null;
  if (compacted && workspaceRoot && recoveryEnabled) {
    try {
      const root = fsImpl.realpathSync(workspaceRoot);
      // Redact string values BEFORE JSON escaping, including multiline/quoted env secrets, without corrupting JSON.
      const data = JSON.stringify({ v: 1, messages: original }, (_key, value) => typeof value === "string" ? redactSecrets(value, env) : value, 2) + "\n";
      if (Buffer.byteLength(data) <= 512 * 1024) {
        let dir = root;
        for (const part of [".reckon", "compaction"]) {
          dir = path.join(dir, part);
          try { fsImpl.mkdirSync(dir); } catch (e) { if (e.code !== "EEXIST") throw e; }
          if (fsImpl.lstatSync(dir).isSymbolicLink() || !fsImpl.statSync(dir).isDirectory()) throw new Error("linked archive");
        }
        const name = `resume-${randomUUID()}.json`;
        fsImpl.writeFileSync(path.join(dir, name), data, { encoding: "utf8", flag: "wx", mode: 0o600 });
        recovery = `.reckon/compaction/${name}`;
      }
    } catch { /* Compaction still proceeds; observability cannot grant recovery that didn't happen. */ }
  }
  const mode = !resume ? "fresh" : compacted ? "compacted" : "full replay";
  const message = `continuity: ${mode}${compacted ? `; dropped ${dropped} message(s); ${recovery ? `recoverable at ${recovery}` : "recovery unavailable"}` : ""}`;
  engineProgress(onProgress, "run-continuity", { message, phase: "starting" });
  return { mode, dropped, recovery, message };
}
