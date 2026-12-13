// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-user uninstaller for Reckon serve: stop autostart and the service, remove the program, ask before key and data.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createPlatformAdapters, pluginDataDir, shutdownServe } from "./lib/platform.mjs";
import { ask } from "./lib/prompt.mjs";

function say(line) {
  process.stdout.write(`${line}\n`);
}

function flag(options, ...names) {
  for (const name of names) {
    if (options[name] !== undefined) return options[name];
  }
  return undefined;
}

export function parseUninstallArgs(argv) {
  const options = { yes: false, root: null, removeKey: false, removeData: false, keepLauncher: false };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--yes") options.yes = true;
    else if (a === "--root") options.root = args[++i];
    else if (a === "--remove-key") options.removeKey = true;
    else if (a === "--remove-data") options.removeData = true;
    else if (a === "--keep-launcher") options.keepLauncher = true;
    else throw new Error(`unknown flag: ${a}`);
  }
  return options;
}

function isYes(answer, defaultYes) {
  const t = String(answer ?? "").trim().toLowerCase();
  if (!t) return defaultYes;
  return t === "y" || t === "yes";
}

function readCurrentVersion(root) {
  try {
    return fs.readFileSync(path.join(root, "current.txt"), "utf8").trim();
  } catch {
    return "";
  }
}

function removePath(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

/**
 * Uninstall Reckon from `options.root` (or the platform install folder).
 * `--yes` keeps the key and the data folder unless `--remove-key` / `--remove-data` are set.
 */
export async function uninstall(options = {}, adapters = createPlatformAdapters()) {
  const yes = Boolean(flag(options, "yes"));
  const root = path.resolve(options.root || adapters.installRoot());
  const version = readCurrentVersion(root);
  const nodeRel = adapters.nodeRel;
  const ctx = { root, version, nodeRel, autostart: true, pluginData: pluginDataDir(root) };

  if (!fs.existsSync(root)) throw new Error(`Nothing to uninstall: ${root} does not exist.`);

  say("Turning off start at logon...");
  try {
    if (version) adapters.disableAutostart(ctx);
  } catch (error) {
    say(`Could not disable start at logon: ${error.message}`);
  }

  say("Stopping the service...");
  await shutdownServe(root);

  say("Removing the program...");
  removePath(path.join(root, "versions"));
  removePath(path.join(root, "bin"));
  removePath(path.join(root, "current.txt"));
  if (typeof adapters.removeShortcut === "function") {
    try { adapters.removeShortcut(ctx); } catch (error) { say(`Could not remove the desktop shortcut: ${error.message}`); }
  }
  removePath(path.join(root, "reckon.ico"));
  removePath(path.join(root, "versions.json"));
  // A running Uninstall.cmd deletes itself as its very last command (cmd.exe reads the batch file line by line).
  if (!flag(options, "keepLauncher", "keep-launcher")) removePath(path.join(root, "Uninstall.cmd"));
  removePath(path.join(root, "Uninstall.command"));

  let key = "kept";
  const removeKeyFlag = Boolean(flag(options, "removeKey", "remove-key"));
  if (removeKeyFlag) {
    try { adapters.removeKey(); key = "removed"; } catch (error) { say(`Could not remove the key: ${error.message}`); }
  } else if (!yes) {
    const answer = await ask("Remove the API key? [y/N]", { default: "N" });
    if (isYes(answer, false)) {
      try { adapters.removeKey(); key = "removed"; } catch (error) { say(`Could not remove the key: ${error.message}`); }
    }
  }

  let data = "kept";
  const removeDataFlag = Boolean(flag(options, "removeData", "remove-data"));
  const dataDir = pluginDataDir(root);
  if (removeDataFlag) {
    removePath(dataDir);
    data = "removed";
  } else if (!yes) {
    const answer = await ask("Remove jobs, tokens and clients (the data folder)? [y/N]", { default: "N" });
    if (isYes(answer, false)) {
      removePath(dataDir);
      data = "removed";
    }
  }

  say("Done.");
  return { root, key, data };
}

async function main() {
  const options = parseUninstallArgs(process.argv);
  try {
    await uninstall(options, createPlatformAdapters());
  } catch (error) {
    process.stderr.write(`${error?.message ?? error}\n`);
    process.exitCode = 1;
  }
}

// Compared after realpath and, on Windows, without case: the loader reports the real path of the main module.
const sameFile = (x, y) => (process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y);
const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && sameFile(fs.realpathSync(process.argv[1]), fs.realpathSync(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
})();
if (isMain) main();
