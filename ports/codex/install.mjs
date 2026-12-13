#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Installs the Reckon Codex CLI integration:
//   1. Registers the `reckon` MCP server via `codex mcp add` (Codex writes ~/.codex/config.toml itself —
//      merge-safe by construction). Falls back to printing the TOML block when the codex CLI is absent.
//   2. Appends a Reckon guidance section to <target>/AGENTS.md (marker-guarded, idempotent, backup first),
//      so the Codex agent knows when to delegate. Opt out with --no-agents.
//
//   node ports/codex/install.mjs [--target <project-dir>] [--write-key] [--no-agents] [--dry-run]
//
// --target     project whose AGENTS.md gets the guidance and the server's RECKON_WORKSPACE default (cwd)
// --write-key  embed the current $RECKON_API_KEY into the server env (otherwise the server inherits the
//              key from your shell environment at launch — the default and the safer choice)
// --no-agents  skip the AGENTS.md section
// --dry-run    print what would be done without doing it

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveEngineRoot, checkEngineCapabilities } from "./reckon/resolve-engine.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)); // ports/codex
const SERVER = path.join(HERE, "reckon", "mcp-server.mjs");
const AGENTS_SNIPPET = path.join(HERE, "AGENTS-reckon.md");
const MARKER_START = "<!-- reckon:start -->";
const MARKER_END = "<!-- reckon:end -->";

function parseArgs(argv) {
  const out = { target: process.cwd(), writeKey: false, agents: true, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--target") out.target = path.resolve(argv[++i] ?? out.target);
    else if (a === "--write-key") out.writeKey = true;
    else if (a === "--no-agents") out.agents = false;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stdout.write("Usage: node ports/codex/install.mjs [--target <dir>] [--write-key] [--no-agents] [--dry-run]\n");
  process.exit(0);
}
if (!fs.existsSync(SERVER)) {
  process.stderr.write(`MCP server not found at ${SERVER}\n`);
  process.exit(1);
}

// --- 1. Register the MCP server via the codex CLI --------------------------------------------------
checkEngineCapabilities(resolveEngineRoot(args.target), args.target);
const envPairs = [["RECKON_WORKSPACE", args.target]];
if (args.writeKey) {
  if (!process.env.RECKON_API_KEY) {
    process.stderr.write("--write-key given but $RECKON_API_KEY is not set in this shell.\n");
    process.exit(1);
  }
  envPairs.push(["RECKON_API_KEY", process.env.RECKON_API_KEY]);
}

const addArgs = [
  "mcp", "add", "reckon",
  ...envPairs.flatMap(([k, v]) => ["--env", `${k}=${v}`]),
  "--", process.execPath, SERVER
];

const tomlFallback = [
  "[mcp_servers.reckon]",
  `command = ${JSON.stringify(process.execPath)}`,
  `args = [${JSON.stringify(SERVER)}]`,
  "",
  "[mcp_servers.reckon.env]",
  ...envPairs.filter(([k]) => k !== "RECKON_API_KEY").map(([k, v]) => `${k} = ${JSON.stringify(v)}`),
  args.writeKey ? 'RECKON_API_KEY = "<your key>"' : "# RECKON_API_KEY is inherited from your shell environment"
].join("\n");

// Windows: `codex` on PATH is a .cmd shim, and spawning through a shell CONCATENATES args — a node
// path containing a space ("C:\Program Files\...") gets split and a broken command lands in
// ~/.codex/config.toml (caught live during this port's verification). Bypass the shim: locate the
// npm-installed codex.js next to it and run it with our own node, shell-free, so every arg is
// escaped properly. POSIX spawns `codex` directly (no shim problem).
function runCodex(codexArgs) {
  if (process.platform !== "win32") {
    return spawnSync("codex", codexArgs, { encoding: "utf8" });
  }
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    try {
      if (fs.existsSync(path.join(dir, "codex.cmd")) || fs.existsSync(path.join(dir, "codex"))) {
        const js = path.join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
        if (fs.existsSync(js)) {
          return spawnSync(process.execPath, [js, ...codexArgs], { encoding: "utf8" });
        }
      }
    } catch {
      /* keep scanning PATH */
    }
  }
  return { status: 1, stderr: "codex CLI not found on PATH (npm i -g @openai/codex)" };
}

let registered = false;
// v3.188.0 (PORT-3 audit): --dry-run --write-key used to print the registration credential verbatim.
const safeOutput = value => process.env.RECKON_API_KEY ? String(value).split(process.env.RECKON_API_KEY).join("***REDACTED***") : String(value);
if (args.dryRun) {
  // Mask the structured credential BEFORE quoting: JSON escaping can otherwise hide it from exact redaction.
  const printableArgs = addArgs.map(s => s.startsWith("RECKON_API_KEY=") ? "RECKON_API_KEY=***REDACTED***" : safeOutput(s));
  process.stdout.write(`[dry-run] would run: codex ${printableArgs.map(s => (/\s/.test(s) ? JSON.stringify(s) : s)).join(" ")}\n`);
} else {
  const r = runCodex(addArgs);
  registered = r.status === 0;
  if (!registered) {
    process.stderr.write(
      `\`codex mcp add\` failed or the codex CLI is not on PATH (${safeOutput((r.stderr || r.error?.message || "").trim() || "unknown").slice(0, 500)}).\n` +
        `Add this to ~/.codex/config.toml yourself:\n\n${tomlFallback}\n\n(See also mcp.example.toml in this folder.)\n`
    );
  }
}

// --- 2. AGENTS.md guidance section -----------------------------------------------------------------
let agentsAction = "skipped (--no-agents)";
if (args.agents) {
  const agentsPath = path.join(args.target, "AGENTS.md");
  const snippet = fs.readFileSync(AGENTS_SNIPPET, "utf8").trim();
  const section = `\n${MARKER_START}\n${snippet}\n${MARKER_END}\n`;
  const existing = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, "utf8") : null;
  if (existing != null && existing.includes(MARKER_START)) {
    agentsAction = `already present in ${agentsPath} (markers found) — left untouched`;
  } else if (args.dryRun) {
    agentsAction = `[dry-run] would ${existing != null ? "append to" : "create"} ${agentsPath}`;
  } else {
    if (existing != null) {
      fs.copyFileSync(agentsPath, `${agentsPath}.bak`);
      fs.writeFileSync(agentsPath, existing.replace(/\s*$/, "\n") + section, "utf8");
      agentsAction = `appended to ${agentsPath} (previous version backed up to AGENTS.md.bak)`;
    } else {
      fs.writeFileSync(agentsPath, `# Agent guidance\n${section}`, "utf8");
      agentsAction = `created ${agentsPath}`;
    }
  }
}

// --- report ---------------------------------------------------------------------------------------
process.stdout.write([
  "Reckon for Codex CLI:",
  `  MCP server : ${SERVER}`,
  `  Registered : ${args.dryRun ? "[dry-run]" : registered ? "via \`codex mcp add reckon\` (~/.codex/config.toml)" : "NO — add the TOML block above manually"}`,
  `  AGENTS.md  : ${agentsAction}`,
  `  Workspace  : ${args.target}`,
  "",
  "Next:",
  args.writeKey
    ? "  1. API key embedded in the server env."
    : "  1. Make sure RECKON_API_KEY is set in the environment Codex runs in.",
  "  2. Verify: `codex mcp list` shows `reckon`; in a Codex session ask it to run the reckon_setup tool.",
  "  3. Delegate: ask Codex to use reckon_rescue (long tasks: background:true, then reckon_status/result).",
  ""
].join("\n"));
