#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Codex now has a plugin package format, and this port predates it: it ships `AGENTS-reckon.md` plus a
// `codex mcp add` registration, which works but is not a distributable plugin.
//
// The format (developers.openai.com/plugins/build/plugins): `.codex-plugin/plugin.json` at the root, with
// `skills` and `mcpServers` pointing at `./skills` and `./.mcp.json`. That maps onto this port almost exactly,
// because the port is already MCP-only — the canonical server exposes all nine Reckon tools, so the plugin has
// nothing to shell out to and no path for the model to know.
//
// Usage: node ports/codex/scripts/build-plugin.mjs

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { zipDirectory } from "../../../core/port-kit/zip.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = path.resolve(HERE, "..");
const REPO = path.resolve(PORT, "..", "..");
const CORE = path.join(REPO, "core");
const DIST = path.join(PORT, "dist");
const ROOT = path.join(DIST, "reckon-codex-plugin");

const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
const version = pkg.version;

const rmrf = (p) => fs.rmSync(p, { recursive: true, force: true });
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

rmrf(ROOT);
fs.mkdirSync(path.join(ROOT, ".codex-plugin"), { recursive: true });

// The manifest. `name`, `version` and `description` are the required three; component references are relative
// paths starting with `./`.
const manifest = {
  name: "reckon",
  version,
  description:
    "Delegate coding tasks and code reviews to DeepSeek V4 — completion proven by an objective gate " +
    "(a passing command over the real diff) and structural scanners, not the model's word.",
  author: { name: "marin-ai technologies", email: "dante@marin-ai.tech", url: "https://github.com/marin-ai-tech" },
  homepage: pkg.homepage,
  repository: typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url,
  license: pkg.license,
  keywords: ["deepseek", "delegation", "code-review", "honest-gate", "agent"],
  skills: "./skills",
  mcpServers: "./.mcp.json"
};
fs.writeFileSync(path.join(ROOT, ".codex-plugin", "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

// The port's AGENTS file becomes the plugin's skill: same guidance, in the shape the standard asks for.
const guidance = fs.readFileSync(path.join(PORT, "AGENTS-reckon.md"), "utf8");
const skillDir = path.join(ROOT, "skills", "reckon-delegation");
fs.mkdirSync(skillDir, { recursive: true });
fs.writeFileSync(
  path.join(skillDir, "SKILL.md"),
  [
    "---",
    "name: reckon-delegation",
    "description: Delegate a coding task, review or background job to the Reckon engine through its MCP tools, with completion proven by an objective gate rather than the model's claim.",
    "---",
    "",
    guidance.replace(/^# .*\n/, "").trimStart()
  ].join("\n"),
  "utf8"
);

// The bundled MCP server, and the engine it drives. `resolveEngineRoot` walks up from the script's own
// directory, so this resolves wherever the plugin is installed.
const reckonDest = path.join(ROOT, "reckon");
copyDir(path.join(PORT, "reckon"), reckonDest);
const engineDest = path.join(reckonDest, "engine");
fs.mkdirSync(path.join(engineDest, "scripts"), { recursive: true });
fs.copyFileSync(path.join(CORE, "scripts", "reckon-companion.mjs"), path.join(engineDest, "scripts", "reckon-companion.mjs"));
copyDir(path.join(CORE, "scripts", "lib"), path.join(engineDest, "scripts", "lib"));
copyDir(path.join(CORE, "prompts"), path.join(engineDest, "prompts"));
copyDir(path.join(CORE, "schemas"), path.join(engineDest, "schemas"));
copyDir(path.join(CORE, "skills"), path.join(engineDest, "skills"));
fs.copyFileSync(path.join(CORE, "package.json"), path.join(engineDest, "package.json"));
for (const f of ["LICENSE", "LICENSE-APACHE-2.0", "NOTICE.md"]) {
  const src = path.join(REPO, f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(engineDest, f));
}

// Bundled MCP servers: a direct server map, per the format's `.mcp.json`. The path is relative to the plugin,
// which is the natural reading — confirm on a real Codex, and see README.md for the absolute-path fallback.
fs.writeFileSync(
  path.join(ROOT, ".mcp.json"),
  `${JSON.stringify({ reckon: { command: "node", args: ["reckon/mcp-server.mjs"] } }, null, 2)}\n`,
  "utf8"
);

fs.writeFileSync(
  path.join(ROOT, "README.md"),
  [
    `# Reckon — Codex plugin build (v${version})`,
    "",
    "The whole surface is MCP: the bundled server exposes `reckon_rescue`, `reckon_review`,",
    "`reckon_adversarial_review`, `reckon_status`, `reckon_result`, `reckon_cancel`, `reckon_setup`,",
    "`reckon_advise` and `reckon_skills`. Nothing here asks the agent to know a filesystem path.",
    "",
    "## What is here",
    "",
    "- `.codex-plugin/plugin.json` — the manifest, pointing at `./skills` and `./.mcp.json`.",
    "- `skills/reckon-delegation/SKILL.md` — when and how to delegate, in the Agent Skills shape.",
    "- `.mcp.json` — the bundled Reckon MCP server.",
    "- `reckon/` — that server and the engine it drives.",
    "",
    "## Requirements",
    "",
    "Node >= 18.18 on PATH, and `RECKON_API_KEY` in the environment Codex inherits.",
    "",
    "## If the relative server path is not resolved",
    "",
    "`.mcp.json` points at `reckon/mcp-server.mjs` relative to this plugin. Should your Codex resolve it against",
    "something else, register the server the way this port has always supported instead — the existing",
    "`mcp.example.toml` and `install.mjs` take an absolute path and are unchanged.",
    ""
  ].join(String.fromCharCode(10)),
  "utf8"
);

const zipPath = path.join(DIST, `reckon-codex-plugin-v${version}.zip`);
zipDirectory(ROOT, zipPath, { entryRoot: "reckon-codex-plugin" });
const files = (function count(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? count(path.join(dir, e.name)) : 1;
  return n;
})(ROOT);
process.stdout.write(`codex plugin: ${files} files -> ${ROOT}\n`);
process.stdout.write(`             archive -> ${zipPath} (${Math.round(fs.statSync(zipPath).size / 1024)} KB)\n`);
