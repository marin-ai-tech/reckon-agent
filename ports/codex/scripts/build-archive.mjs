#!/usr/bin/env node
// Builds a self-contained Codex CLI install archive for the Reckon port.
//
// Bundles the dependency-free engine under reckon/engine/, so after extracting anywhere the user just
// runs `node install.mjs --target <project>` to register the MCP server (no RECKON_COMPANION_ROOT, no
// npm install). A TOOL FOLDER (not dropped into the project root): Codex registers the server by
// absolute path in ~/.codex/config.toml via `codex mcp add`.
//
// Output: ports/codex/dist/reckon-codex-v<version>.zip   (top-level folder: reckon-codex/)
//
// Usage: node ports/codex/scripts/build-archive.mjs

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { zipDirectory } from "../../../core/port-kit/zip.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));   // ports/codex/scripts
const PORT = path.resolve(HERE, "..");                        // ports/codex
const REPO = path.resolve(PORT, "..", "..");                  // repo root
const CORE = path.join(REPO, "core");                         // engine source
const DIST = path.join(PORT, "dist");
const STAGE = path.join(DIST, "reckon-codex");

const version = JSON.parse(fs.readFileSync(path.join(CORE, "package.json"), "utf8")).version;

function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function copyDir(src, dest, skip = () => false) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip(e.name)) continue;
    const s = path.join(src, e.name), d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d, skip); else fs.copyFileSync(s, d);
  }
}
function copyInto(srcFile, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(srcFile, path.join(destDir, path.basename(srcFile)));
}

rmrf(STAGE);
fs.mkdirSync(STAGE, { recursive: true });

// Glue: reckon/ (mcp-server + resolver), .clinerules/, install.mjs, mcp.example.json, smoke test.
copyDir(path.join(PORT, "reckon"), path.join(STAGE, "reckon"), (n) => n === "engine" || n === "engine-path.json");
copyInto(path.join(PORT, "install.mjs"), STAGE);
copyInto(path.join(PORT, "AGENTS-reckon.md"), STAGE);
copyInto(path.join(PORT, "mcp.example.toml"), STAGE);
copyInto(path.join(PORT, "DOCS.md"), STAGE);
// The Russian guide lives on the lang/ru branch; the archive carries it where the checkout has it.
if (fs.existsSync(path.join(PORT, "DOCS.ru.md"))) copyInto(path.join(PORT, "DOCS.ru.md"), STAGE);
copyInto(path.join(PORT, "scripts", "smoke-mcp.mjs"), path.join(STAGE, "scripts"));

// Bundle the dependency-free engine under reckon/engine/.
const engineDest = path.join(STAGE, "reckon", "engine");
fs.mkdirSync(path.join(engineDest, "scripts"), { recursive: true });
copyInto(path.join(CORE, "scripts", "reckon-companion.mjs"), path.join(engineDest, "scripts"));
copyDir(path.join(CORE, "scripts", "lib"), path.join(engineDest, "scripts", "lib"));
copyDir(path.join(CORE, "prompts"), path.join(engineDest, "prompts"));
copyDir(path.join(CORE, "schemas"), path.join(engineDest, "schemas"));
// Agent Skills (agentskills.io): the engine resolves its bundled skills relative to scripts/lib, so they must
// sit beside them in the archive too. Vendored skills carry their own LICENSE inside the skill directory.
copyDir(path.join(CORE, "skills"), path.join(engineDest, "skills"));
copyInto(path.join(CORE, "package.json"), engineDest);
for (const f of ["LICENSE", "LICENSE-APACHE-2.0", "NOTICE.md"]) {
  const src = path.join(REPO, f);
  if (fs.existsSync(src)) copyInto(src, engineDest);
}

fs.writeFileSync(path.join(STAGE, "INSTALL.md"), [
  `# Reckon for Codex CLI — install (v${version})`,
  "",
  "Self-contained: the Reckon engine is bundled (no npm install, no env path needed). Requires Node ≥18.18.",
  "",
  "## Install",
  "1. Extract this folder somewhere stable (e.g. `~/tools/reckon-codex`). It is registered by absolute path,",
  "   so don't move it afterward.",
  "2. Register the MCP server (runs `codex mcp add reckon`) and add the AGENTS.md guidance to your project:",
  "   ```",
  "   node install.mjs --target /path/to/your/project",
  "   ```",
  "   (--write-key embeds $RECKON_API_KEY into the server env; default inherits it from your shell.)",
  "3. Verify: `codex mcp list` shows `reckon`. No codex CLI on PATH? Add the block from `mcp.example.toml`",
  "   to ~/.codex/config.toml yourself.",
  "",
  "## Use (tools the Codex agent can call)",
  "`reckon_rescue` (delegate a task), `reckon_review`, `reckon_adversarial_review`,",
  "`reckon_status`, `reckon_result`, `reckon_cancel`, `reckon_setup`.",
  "Always pass `workspace` = your project's absolute path. For long tasks set `background: true` and poll.",
  "",
  "## Verify",
  "```",
  "node scripts/smoke-mcp.mjs    # drives the MCP handshake + a status call, no API",
  "```",
  "",
  `Bundled engine: Reckon core v${version} (zero dependencies).`,
  "",
].join("\n"), "utf8");

// Zip the whole folder (top-level reckon-cline/).
const zipPath = path.join(DIST, `reckon-codex-v${version}.zip`);
rmrf(zipPath);
let zipped = false;
try {
  // One spec-correct writer for every port. Compress-Archive wrote BACKSLASH entry names, which a Java zip
  // reader — the IntelliJ plugin installer among them — sees as one long filename rather than a path.
  zipDirectory(STAGE, zipPath, { entryRoot: "reckon-codex" });
  zipped = true;
} catch (err) {
  process.stderr.write(`${err.message}\n`);
}

const fileCount = (function count(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? count(path.join(dir, e.name)) : 1;
  return n;
})(STAGE);

process.stdout.write(`Staged ${fileCount} files in ${STAGE}\n`);
if (zipped) {
  process.stdout.write(`Archive: ${zipPath} (${Math.round(fs.statSync(zipPath).size / 1024)} KB)\n`);
} else {
  process.stdout.write(`Could not auto-zip. Stage ready at ${STAGE}.\n`);
  process.exit(1);
}
