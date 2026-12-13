#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Build every port present in this checkout. The trunk carries the core and the Claude Code, Codex and OpenCode
// ports; every other port lives on its own branch (port/<name>) and brings its builders with it. One list, read by
// `npm run build:ports` and by port-bundle-parity.test.mjs, so a port's builder is never a second place to remember.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// In build order: plugin folders first, then the archives that bundle the engine, then the IntelliJ bundles.
export const PORT_BUILDERS = [
  { port: "cursor", script: "ports/cursor/scripts/build-plugin.mjs", engine: "cursor-plugin" },
  { port: "codex", script: "ports/codex/scripts/build-plugin.mjs", engine: "codex-plugin" },
  { port: "cline", script: "ports/cline/scripts/build-plugin.mjs", engine: "cline-plugin" },
  { port: "cursor", script: "ports/cursor/scripts/build-archive.mjs", engine: "cursor" },
  { port: "cline", script: "ports/cline/scripts/build-archive.mjs", engine: "cline" },
  { port: "codex", script: "ports/codex/scripts/build-archive.mjs", engine: "codex" },
  { port: "cli", script: "ports/cli/scripts/build-archive.mjs", engine: "cli" },
  { port: "acp", script: "ports/acp/scripts/build-archive.mjs", engine: "acp" },
  { port: "opencode", script: "ports/opencode/scripts/build-archive.mjs", engine: "opencode" },
  { port: "idea", script: "ports/idea/scripts/bundle-engine.mjs", engine: "idea" },
  { port: "idea", script: "ports/idea/scripts/bundle-ui.mjs", engine: null }
];

// Build output left behind by an earlier build (a gitignored dist/ or build/) does not make a port present: a port
// is in this checkout when its directory holds anything else.
const BUILD_OUTPUT = new Set(["dist", "build", "node_modules", ".gradle"]);
export function portPresent(root, port) {
  const dir = path.join(root, "ports", port);
  try {
    return fs.readdirSync(dir).some((name) => !BUILD_OUTPUT.has(name));
  } catch {
    return false;
  }
}

/** The builders whose port is in `root`. */
export function presentBuilders(root = ROOT) {
  return PORT_BUILDERS.filter((b) => portPresent(root, b.port));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  for (const { script } of presentBuilders()) {
    const r = spawnSync(process.execPath, [path.join(ROOT, script)], { cwd: ROOT, stdio: "inherit" });
    if (r.status !== 0) {
      process.stderr.write(`build:ports: ${script} failed (exit ${r.status ?? r.signal})\n`);
      process.exit(r.status || 1);
    }
  }
}
