#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Installs the Reckon OpenCode integration:
//   1. Registers the `reckon` local MCP server in opencode.json (mcp.servers.reckon, the documented V2 shape),
//      merging into an existing strict-JSON config after a backup. A config with comments (JSONC) is never
//      rewritten: the block to paste is printed instead.
//   2. Copies the /reckon-* commands into .opencode/commands/ and the reckon-rescue subagent into
//      .opencode/agents/ (an existing different file is backed up first).
//   3. Appends a marker-guarded Reckon section to <target>/AGENTS.md so the agent knows when to delegate.
//
//   node ports/opencode/install.mjs [--target <project-dir>] [--global] [--write-key] [--no-commands]
//                                   [--no-agents] [--dry-run]
//
// --target       project to configure (default: cwd); also the server's RECKON_WORKSPACE default
// --global       write ~/.config/opencode/opencode.json and ~/.config/opencode/{commands,agents}
// --write-key    embed the current $RECKON_API_KEY in the server environment (default: "{env:RECKON_API_KEY}",
//                which OpenCode substitutes from its own environment at launch - nothing secret is written)
// --no-commands  skip the commands and the subagent
// --no-agents    skip the AGENTS.md section
// --dry-run      print what would be done without doing it

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { resolveEngineRoot, checkEngineCapabilities } from "./reckon/resolve-engine.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)); // ports/opencode (or the extracted archive)
const SERVER = path.join(HERE, "reckon", "mcp-server.mjs");
const AGENTS_SNIPPET = path.join(HERE, "AGENTS-reckon.md");
const MARKER_START = "<!-- reckon:start -->";
const MARKER_END = "<!-- reckon:end -->";
const SCHEMA = "https://opencode.ai/config.json";

function parseArgs(argv) {
  const out = { target: process.cwd(), global: false, writeKey: false, commands: true, agents: true, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--target") out.target = path.resolve(argv[++i] ?? out.target);
    else if (a === "--global") out.global = true;
    else if (a === "--write-key") out.writeKey = true;
    else if (a === "--no-commands") out.commands = false;
    else if (a === "--no-agents") out.agents = false;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`Unknown option: ${a}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stdout.write("Usage: node install.mjs [--target <dir>] [--global] [--write-key] [--no-commands] [--no-agents] [--dry-run]\n");
  process.exit(0);
}
if (!fs.existsSync(SERVER)) {
  process.stderr.write(`MCP server not found at ${SERVER}\n`);
  process.exit(1);
}
if (args.writeKey && !process.env.RECKON_API_KEY) {
  process.stderr.write("--write-key given but $RECKON_API_KEY is not set in this shell.\n");
  process.exit(1);
}
checkEngineCapabilities(resolveEngineRoot(args.target), args.target);

const configHome = process.env.XDG_CONFIG_HOME ? path.join(process.env.XDG_CONFIG_HOME, "opencode") : path.join(os.homedir(), ".config", "opencode");
const configDir = args.global ? configHome : args.target;
const dotDir = args.global ? configHome : path.join(args.target, ".opencode");
const redact = (value) => process.env.RECKON_API_KEY ? String(value).split(process.env.RECKON_API_KEY).join("***REDACTED***") : String(value);

// --- 1. The MCP server in opencode.json -----------------------------------------------------------------
const server = {
  type: "local",
  command: [process.execPath, SERVER],
  environment: { RECKON_WORKSPACE: args.target, RECKON_API_KEY: args.writeKey ? process.env.RECKON_API_KEY : "{env:RECKON_API_KEY}" }
};
const block = JSON.stringify({ $schema: SCHEMA, mcp: { servers: { reckon: server } } }, null, 2);
let mcpAction;
const jsonPath = path.join(configDir, "opencode.json");
const jsoncPath = path.join(configDir, "opencode.jsonc");
if (fs.existsSync(jsoncPath) && !fs.existsSync(jsonPath)) {
  mcpAction = `not written: ${jsoncPath} may hold comments, so it is never rewritten - add this block yourself:\n\n${redact(block)}\n`;
} else {
  let config = {};
  let readable = true;
  if (fs.existsSync(jsonPath)) {
    try {
      config = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    } catch {
      readable = false;
    }
  }
  if (!readable || typeof config !== "object" || config === null || Array.isArray(config)) {
    mcpAction = `not written: ${jsonPath} is not plain JSON (comments?) - add this block yourself:\n\n${redact(block)}\n`;
  } else if (args.dryRun) {
    mcpAction = `[dry-run] would ${fs.existsSync(jsonPath) ? "update" : "create"} ${jsonPath} with mcp.servers.reckon`;
  } else {
    config.$schema ??= SCHEMA;
    config.mcp = typeof config.mcp === "object" && config.mcp !== null ? config.mcp : {};
    config.mcp.servers = typeof config.mcp.servers === "object" && config.mcp.servers !== null ? config.mcp.servers : {};
    config.mcp.servers.reckon = server;
    fs.mkdirSync(configDir, { recursive: true });
    if (fs.existsSync(jsonPath)) fs.copyFileSync(jsonPath, `${jsonPath}.bak`);
    fs.writeFileSync(jsonPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    mcpAction = `mcp.servers.reckon in ${jsonPath}${fs.existsSync(`${jsonPath}.bak`) ? " (previous version: opencode.json.bak)" : ""}`;
  }
}

// --- 2. Commands and the subagent -----------------------------------------------------------------------
const copied = [];
function install(kind) {
  const src = path.join(HERE, kind);
  if (!fs.existsSync(src)) return;
  for (const name of fs.readdirSync(src).filter((n) => n.endsWith(".md")).sort()) {
    const dest = path.join(dotDir, kind, name);
    const body = fs.readFileSync(path.join(src, name), "utf8");
    if (fs.existsSync(dest) && fs.readFileSync(dest, "utf8") === body) continue;
    copied.push(path.relative(args.global ? configHome : args.target, dest));
    if (args.dryRun) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest)) fs.copyFileSync(dest, `${dest}.bak`);
    fs.writeFileSync(dest, body, "utf8");
  }
}
if (args.commands) {
  install("commands");
  install("agents");
}

// --- 3. AGENTS.md guidance --------------------------------------------------------------------------------
let agentsAction = "skipped (--no-agents)";
if (args.agents) {
  const agentsPath = args.global ? path.join(configHome, "AGENTS.md") : path.join(args.target, "AGENTS.md");
  const section = `\n${MARKER_START}\n${fs.readFileSync(AGENTS_SNIPPET, "utf8").trim()}\n${MARKER_END}\n`;
  const existing = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, "utf8") : null;
  if (existing != null && existing.includes(MARKER_START)) agentsAction = `already present in ${agentsPath} (markers found) - left untouched`;
  else if (args.dryRun) agentsAction = `[dry-run] would ${existing != null ? "append to" : "create"} ${agentsPath}`;
  else if (existing != null) {
    fs.copyFileSync(agentsPath, `${agentsPath}.bak`);
    fs.writeFileSync(agentsPath, existing.replace(/\s*$/, "\n") + section, "utf8");
    agentsAction = `appended to ${agentsPath} (previous version backed up to AGENTS.md.bak)`;
  } else {
    fs.mkdirSync(path.dirname(agentsPath), { recursive: true });
    fs.writeFileSync(agentsPath, `# Agent guidance\n${section}`, "utf8");
    agentsAction = `created ${agentsPath}`;
  }
}

process.stdout.write([
  "Reckon for OpenCode:",
  `  MCP server : ${SERVER}`,
  `  Config     : ${redact(mcpAction)}`,
  `  Commands   : ${!args.commands ? "skipped (--no-commands)" : copied.length ? `${args.dryRun ? "[dry-run] would write " : ""}${copied.join(", ")}` : "up to date"}`,
  `  AGENTS.md  : ${agentsAction}`,
  `  Workspace  : ${args.target}`,
  "",
  "Next:",
  args.writeKey ? "  1. API key embedded in the server environment." : "  1. Make sure RECKON_API_KEY is set in the environment OpenCode runs in.",
  "  2. Verify: `opencode mcp list` shows `reckon`; then run /reckon-setup in OpenCode.",
  "  3. Delegate: /reckon-rescue <task>, /reckon-review, /reckon-status, /reckon-result.",
  ""
].join("\n"));
