#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Builds a self-contained OpenCode install archive for the Reckon port.
//
// Bundles the dependency-free engine under reckon/engine/, so after extracting anywhere the user just
// runs `node install.mjs --target <project>` to register the MCP server in opencode.json and copy the
// /reckon-* commands (no RECKON_COMPANION_ROOT, no npm install). A TOOL FOLDER (not dropped into the
// project root): OpenCode starts the server by absolute path.
//
// Output: ports/opencode/dist/reckon-opencode-v<version>.zip   (top-level folder: reckon-opencode/)
//
// Usage: node ports/opencode/scripts/build-archive.mjs

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { zipDirectory } from "../../../core/port-kit/zip.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));   // ports/opencode/scripts
const PORT = path.resolve(HERE, "..");                        // ports/opencode
const REPO = path.resolve(PORT, "..", "..");                  // repo root
const CORE = path.join(REPO, "core");                         // engine source
const DIST = path.join(PORT, "dist");
const STAGE = path.join(DIST, "reckon-opencode");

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

// Glue: reckon/ (mcp-server + resolver), install.mjs, the commands and the subagent, opencode.example.json, docs.
copyDir(path.join(PORT, "reckon"), path.join(STAGE, "reckon"), (n) => n === "engine" || n === "engine-path.json");
copyInto(path.join(PORT, "install.mjs"), STAGE);
copyInto(path.join(PORT, "AGENTS-reckon.md"), STAGE);
copyInto(path.join(PORT, "opencode.example.json"), STAGE);
copyInto(path.join(PORT, "README.md"), STAGE);
copyInto(path.join(PORT, "DOCS.md"), STAGE);
// The Russian guide lives on the lang/ru branch; the archive carries it where the checkout has it.
if (fs.existsSync(path.join(PORT, "DOCS.ru.md"))) copyInto(path.join(PORT, "DOCS.ru.md"), STAGE);
copyDir(path.join(PORT, "commands"), path.join(STAGE, "commands"));
copyDir(path.join(PORT, "agents"), path.join(STAGE, "agents"));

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
  `# Reckon for OpenCode - install (v${version})`,
  "",
  "Self-contained: the Reckon engine is bundled (no npm install, no env path needed). Requires Node 18.18 or newer.",
  "",
  "1. Extract this folder somewhere stable (e.g. `~/tools/reckon-opencode`); OpenCode starts the server by",
  "   absolute path, so do not move it afterwards.",
  "2. Configure a project (opencode.json, the /reckon-* commands, the @reckon-rescue subagent, AGENTS.md guidance):",
  "   ```",
  "   node install.mjs --target /path/to/your/project",
  "   ```",
  "   `--global` writes ~/.config/opencode instead; `--dry-run` shows what would change.",
  "3. Set RECKON_API_KEY in the environment OpenCode runs in; `opencode mcp list` then shows `reckon`.",
  "   Run /reckon-setup in OpenCode to check the key, the API and the balance.",
  "",
  `Bundled engine: Reckon core v${version} (zero dependencies).`,
  "",
].join("\n"), "utf8");

// Zip the whole folder (top-level reckon-opencode/) with the one spec-correct writer every port uses.
const zipPath = path.join(DIST, `reckon-opencode-v${version}.zip`);
rmrf(zipPath);
let zipped = false;
try {
  zipDirectory(STAGE, zipPath, { entryRoot: "reckon-opencode" });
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
