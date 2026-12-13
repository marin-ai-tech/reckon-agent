#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0 (PORT-5): MCP hosts may pass ${APPDATA} literally; expand known operator install locations here.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export function resolveCodegraphShim(env = process.env) {
  const prefixes = [env.APPDATA && path.join(env.APPDATA, "npm"),
    ...(env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean)];
  for (const prefix of prefixes) {
    if (typeof prefix !== "string" || !path.isAbsolute(prefix)) continue;
    // Unix global npm installs put the executable in <prefix>/bin and the shim in <prefix>/lib.
    const roots = [prefix, path.join(prefix, "lib"), ...(path.basename(prefix).toLowerCase() === "bin" ? [path.join(path.dirname(prefix), "lib")] : [])];
    for (const root of roots) {
      const shim = path.join(root, "node_modules", "@colbymchenry", "codegraph", "npm-shim.js");
      try { if (fs.statSync(shim).isFile()) return shim; } catch { /* next installed prefix */ }
    }
  }
  return null;
}

export function launchCodegraph(args = process.argv.slice(2), env = process.env) {
  const shim = resolveCodegraphShim(env);
  if (!shim) {
    process.stderr.write("CodeGraph launcher: installed npm shim not found. Install CodeGraph or put its npm prefix on PATH, then restart the MCP host.\n");
    process.exitCode = 1; return null;
  }
  const child = spawn(process.execPath, [shim, ...args], { env, stdio: "inherit", shell: false, windowsHide: true });
  const signals = ["SIGINT", "SIGTERM"];
  const handlers = signals.map(signal => () => child.kill(signal));
  signals.forEach((signal, i) => process.on(signal, handlers[i]));
  child.on("error", () => { process.stderr.write("CodeGraph launcher: failed to start installed shim.\n"); process.exitCode = 1; });
  child.on("close", (code, signal) => {
    signals.forEach((name, i) => process.removeListener(name, handlers[i]));
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
  });
  return child;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) launchCodegraph();
