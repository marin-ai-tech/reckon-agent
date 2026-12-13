// GENERATED from core/port-kit/mcp-child.mjs — do NOT edit here.
// Edit the canonical file, then run: node core/port-kit/sync.mjs
// SPDX-License-Identifier: AGPL-3.0-or-later
// PORT-4: consume typed foreground events incrementally; never pipe project stdout into JSON-RPC.
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";

let children = 0;
export async function runChild(root, argv, { env = process.env, signal, progress = () => {}, events = false } = {}) {
  signal?.throwIfAborted();
  if (children >= 4) throw new Error("Engine child limit exceeded");
  children += 1;
  try {
    const { terminateProcessTree } = await import(pathToFileURL(path.join(root, "scripts/lib/process.mjs")));
    signal?.throwIfAborted();
    const childEnv = { ...env };
    // Windows environment names are case-insensitive; strip every accepted spelling before engine dispatch.
    for (const key of Object.keys(childEnv)) if (["RECKON_MCP_SOCKET_TOKEN", "RECKON_MCP_SOCKET_PORT"].includes(key.toUpperCase())) delete childEnv[key];
    if (events) childEnv.RECKON_EVENTS = "1"; // --events requires its writer even if file events were disabled.
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(root, "scripts/reckon-companion.mjs"), ...argv], {
        env: childEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32"
      });
      let out = "", err = "", frame = "", total = 0, count = 0, seq = 0, job = null, final = null, failure = null, exited = false;
      let escalation;
      const kill = () => {
        if (exited || !child.pid) return;
        try { terminateProcessTree(child.pid); } catch { child.kill("SIGKILL"); }
        escalation ??= setTimeout(() => {
          if (exited) return;
          try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL"); } catch { /* already stopped */ }
        }, 500);
        escalation.unref?.();
      };
      const stop = message => { failure ??= new Error(message); kill(); };
      const abort = () => stop("Request cancelled");
      signal?.addEventListener("abort", abort, { once: true });
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      const line = text => {
        if (!text.trim()) return;
        let event;
        try { event = JSON.parse(text); } catch { stop("Invalid engine event stream"); return; }
        if (!event || event.v !== 1 || event.seq !== seq + 1 || typeof event.job !== "string" ||
            job !== null && event.job !== job) {
          stop("Invalid engine event stream"); return;
        }
        seq = event.seq; job = event.job;
        if (final) { stop("Engine event after completion"); return; }
        if (event.type === "run.finished") {
          if (typeof event.report !== "string" || !Number.isInteger(event.exit_status)) { stop("Invalid engine completion"); return; }
          final = event;
        } else {
          // Fixed labels exclude raw logs, tool arguments/results, reasoning, answers and project output.
          const labels = { "run.started": "Run started", phase: "Run phase changed", "tool.call": "Tool started",
            "tool.result": "Tool finished", "gate.step": "Verification step updated", notice: "Run notice" };
          if (labels[event.type]) progress({ message: labels[event.type] });
        }
      };
      child.stdout.on("data", chunk => {
        if (failure) return;
        total += Buffer.byteLength(chunk);
        if (total > 67108864 || ++count > 1000000) { stop("Engine output limit exceeded"); return; }
        if (!events) {
          if (Buffer.byteLength(out) + Buffer.byteLength(chunk) > 1048576) stop("Engine output limit exceeded");
          else out += chunk;
          return;
        }
        frame += chunk;
        let nl;
        while (!failure && (nl = frame.indexOf("\n")) >= 0) {
          const text = frame.slice(0, nl); frame = frame.slice(nl + 1);
          if (Buffer.byteLength(text) > 1048576) { stop("Engine event limit exceeded"); return; }
          line(text);
        }
        if (Buffer.byteLength(frame) > 1048576) stop("Engine event limit exceeded");
      });
      child.stderr.on("data", chunk => {
        if (Buffer.byteLength(err) + Buffer.byteLength(chunk) > 1048576) stop("Engine stderr limit exceeded");
        else err += chunk;
      });
      child.once("error", () => { failure ??= new Error("Engine could not start"); });
      child.once("close", (code, exitSignal) => {
        exited = true; clearTimeout(escalation); signal?.removeEventListener("abort", abort);
        if (events && frame.trim() && !failure) line(frame);
        if (failure) { reject(failure); return; }
        if (events && !final) { reject(new Error("Engine ended before its completion event")); return; }
        if (events && code !== final?.exit_status) { reject(new Error("Engine completion disagrees with process exit")); return; }
        resolve({ code: code ?? (exitSignal ? 1 : 0), out: events ? final.report : out, err });
      });
      if (signal?.aborted) abort();
    });
  } finally { children -= 1; }
}
