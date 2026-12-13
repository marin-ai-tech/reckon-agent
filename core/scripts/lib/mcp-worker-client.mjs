// SPDX-License-Identifier: AGPL-3.0-or-later
// PORT-4: synchronous project commands can block an in-process MCP server. Own an isolated worker
// per request so the parent can consume cancellation while the engine is blocked in a command/provider.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { terminateProcessTree } from "./process.mjs";
let active = 0;
export async function runMcpWorker(message, protocolVersion, { signal, progress }) {
  signal.throwIfAborted();
  if (active >= 4) throw new Error("Engine child limit exceeded");
  active += 1;
  try {
    return await new Promise((resolve, reject) => {
      const env = { ...process.env };
      delete env.RECKON_MCP_SOCKET_TOKEN; delete env.RECKON_MCP_SOCKET_PORT;
      const child = fork(fileURLToPath(new URL("./mcp-worker.mjs", import.meta.url)), [], {
        env, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true, detached: process.platform !== "win32"
      });
      let final, failure, exited = false, timer, events = 0;
      const abort = () => {
        if (exited) return;
        failure ??= new Error("Request cancelled");
        try { terminateProcessTree(child.pid); } catch { child.kill("SIGKILL"); }
        timer ??= setTimeout(() => {
          if (exited) return;
          try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL"); } catch { /* already stopped */ }
        }, 500);
        timer.unref?.();
      };
      signal.addEventListener("abort", abort, { once: true });
      child.on("message", value => {
        if (failure) return;
        if (++events > 1000000 || Buffer.byteLength(JSON.stringify(value)) > 1048576) { abort(); return; }
        if (value?.kind === "progress") progress({ message: value.message });
        else if (value?.kind === "result" && !final) final = value.response;
        else abort();
      });
      child.once("error", () => { failure ??= new Error("MCP engine worker could not start"); });
      child.once("close", code => {
        exited = true; clearTimeout(timer); signal.removeEventListener("abort", abort);
        if (failure) reject(failure);
        else if (code !== 0 || !final) reject(new Error("MCP engine worker ended before completion"));
        else if (final.error) { const error = new Error(final.error.message); error.code = final.error.code; reject(error); }
        else resolve(final.result);
      });
      child.send({ message, protocolVersion }, error => { if (error) abort(); });
      if (signal.aborted) abort();
    });
  } finally { active -= 1; }
}
