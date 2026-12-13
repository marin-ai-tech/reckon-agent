// SPDX-License-Identifier: AGPL-3.0-or-later
// Per-user installer for Reckon serve: verify the package, copy it, ask for workspaces and a key, start the service.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { verifyManifest } from "./lib/manifest.mjs";
import { createPlatformAdapters, assertKey, pluginDataDir, serveStateDir, shutdownServe, waitForHealthz, installedNode, installedCompanion, installedEnv } from "./lib/platform.mjs";
import { ask, askHidden } from "./lib/prompt.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const EXEC_MODE = 0o755;

function say(line) {
  process.stdout.write(`${line}\n`);
}

function packageDirFromThisFile() {
  // This file lives at Reckon/program/installer/install.mjs - two levels up is the package root.
  return path.resolve(here, "..", "..");
}

function readManifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
}

function flag(options, ...names) {
  for (const name of names) {
    if (options[name] !== undefined) return options[name];
  }
  return undefined;
}

export function parseInstallArgs(argv) {
  const options = {
    yes: false,
    root: null,
    workspace: [],
    noKey: false,
    noAutostart: false,
    noStart: false,
    noOpen: false
  };
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--yes") options.yes = true;
    else if (a === "--root") options.root = args[++i];
    else if (a === "--workspace") options.workspace.push(args[++i]);
    else if (a === "--no-key") options.noKey = true;
    else if (a === "--no-autostart") options.noAutostart = true;
    else if (a === "--no-start") options.noStart = true;
    else if (a === "--no-open") options.noOpen = true;
    else throw new Error(`unknown flag: ${a}`);
  }
  return options;
}

// `serve autostart enable` prints its steps as JSON; the first failed step carries the OS's own reason
// (schtasks: "Access is denied"). Its stderr is empty, so reading only that left "exit 1".
export function autostartFailure(result) {
  try {
    const failed = JSON.parse(String(result?.stdout ?? "")).steps?.find((s) => !s.ok);
    if (failed?.output) return failed.output;
  } catch {}
  return String(result?.stderr ?? "").trim().split(/\r?\n/)[0] || `exit ${result?.status}`;
}

function formatProblems(problems) {
  return problems.map((p) => `${p.path} (${p.reason})`).join(", ");
}

function writeText(file, text, { mode, crlf = false } = {}) {
  const body = crlf ? text.replace(/\r?\n/g, "\r\n") : text.replace(/\r\n/g, "\n");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { encoding: "utf8", mode });
  if (mode !== undefined) {
    try { fs.chmodSync(file, mode); } catch { /* windows */ }
  }
}

function writeShim(root, version, { windows }) {
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  if (windows) {
    const body = [
      "@echo off",
      "set \"CLAUDE_PLUGIN_DATA=%~dp0..\\data\"",
      `"%~dp0..\\versions\\${version}\\node\\node.exe" "%~dp0..\\versions\\${version}\\program\\core\\scripts\\reckon-companion.mjs" %*`,
      ""
    ].join("\r\n");
    writeText(path.join(binDir, "reckon.cmd"), body, { crlf: true });
  } else {
    const body = [
      "#!/bin/sh",
      'ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)',
      "export CLAUDE_PLUGIN_DATA=\"$ROOT/data\"",
      `exec "$ROOT/versions/${version}/node/bin/node" "$ROOT/versions/${version}/program/core/scripts/reckon-companion.mjs" "$@"`,
      ""
    ].join("\n");
    writeText(path.join(binDir, "reckon"), body, { mode: EXEC_MODE });
  }
}

function fillTemplate(src, dest, version, { executable = false, crlf = false } = {}) {
  const raw = fs.readFileSync(src, "utf8").replaceAll("{{VERSION}}", version);
  writeText(dest, raw, { mode: executable ? EXEC_MODE : undefined, crlf });
}

function recordAndPrune(root, version) {
  const file = path.join(root, "versions.json");
  let order = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(parsed?.order)) order = parsed.order.map(String);
  } catch {
    order = [];
  }
  order = order.filter((v) => v !== version);
  order.push(version);
  const keep = new Set(order.slice(-2));
  const versionsDir = path.join(root, "versions");
  if (fs.existsSync(versionsDir)) {
    for (const name of fs.readdirSync(versionsDir)) {
      if (!keep.has(name)) fs.rmSync(path.join(versionsDir, name), { recursive: true, force: true });
    }
  }
  order = order.filter((v) => keep.has(v));
  writeText(file, `${JSON.stringify({ v: 1, order }, null, 2)}\n`);
}

function isYes(answer, defaultYes) {
  const t = String(answer ?? "").trim().toLowerCase();
  if (!t) return defaultYes;
  return t === "y" || t === "yes";
}

async function collectWorkspaces({ yes, flags, versionDir, serveDir }) {
  const { checkAddableWorkspace, writePersistedWorkspaces, readPersistedWorkspaces } = await import(
    pathToFileURL(path.join(versionDir, "program", "core", "scripts", "lib", "serve-workspaces.mjs")).href
  );
  fs.mkdirSync(serveDir, { recursive: true });
  const roots = readPersistedWorkspaces(serveDir);
  const add = (dir) => {
    const result = checkAddableWorkspace(dir);
    if (!result.ok) {
      say(`That folder was not added: ${result.reason}`);
      return false;
    }
    if (!roots.includes(result.root)) roots.push(result.root);
    return true;
  };
  for (const dir of flags) add(path.resolve(dir));
  if (!yes) {
    say("Optional: add a git repository as a workspace. Leave blank when you are done.");
    for (;;) {
      const answer = await ask("Workspace folder:");
      if (!answer) break;
      add(path.resolve(answer));
    }
  }
  writePersistedWorkspaces(serveDir, roots);
  return roots;
}

async function collectKey({ yes, noKey, adapters }) {
  // The value stays in this process's memory only, to hand to the service it starts (through the environment,
  // never argv): a key just stored is not yet in this session's environment.
  if (noKey) return { state: "skipped", value: null };
  if (adapters.hasKey()) {
    if (yes) return { state: "kept", value: null };
    const answer = await ask("Keep the existing key? [Y/n]", { default: "Y" });
    if (isYes(answer, true)) return { state: "kept", value: null };
  }
  if (yes) return { state: "skipped", value: null };
  const value = await askHidden("API key (leave blank to skip):");
  if (value === null || value === "") return { state: "skipped", value: null };
  try {
    assertKey(value);
    adapters.storeKey(value);
    return { state: "stored", value };
  } catch (error) {
    say(error.message);
    return { state: "skipped", value: null };
  }
}

function runDoctor(root, version, nodeRel, keyEnv = {}) {
  const node = installedNode(root, version, nodeRel);
  const companion = installedCompanion(root, version);
  const result = spawnSync(node, [companion, "serve", "doctor", "--quick", "--json"], {
    env: installedEnv(root, keyEnv),
    encoding: "utf8",
    windowsHide: true
  });
  const text = String(result.stdout ?? "").trim();
  let report = null;
  try {
    report = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { report = JSON.parse(text.slice(start, end + 1)); } catch { report = null; }
    }
  }
  return { report, status: result.status };
}

function printDoctorSummary(report) {
  if (!report || !Array.isArray(report.checks)) {
    say("Needs attention: the self-check did not return a report.");
    return;
  }
  const failing = report.checks.filter((c) => c.status === "fail");
  if (report.ok && failing.length === 0) {
    say("Ready.");
    return;
  }
  const parts = failing.map((c) => {
    const title = c.title || c.id || "check";
    const fix = c.fix ? `: ${c.fix}` : "";
    return `${title}${fix}`;
  });
  say(`Needs attention${parts.length ? " - " + parts.join("; ") : "."}`);
}

/**
 * Install or upgrade Reckon into a per-user folder.
 * @returns {{ root, version, workspaces, key: "stored"|"kept"|"skipped", autostart, started, doctor }}
 */
export async function install(options = {}, adapters = createPlatformAdapters()) {
  const yes = Boolean(flag(options, "yes"));
  const noKey = Boolean(flag(options, "noKey", "no-key"));
  const noAutostart = Boolean(flag(options, "noAutostart", "no-autostart"));
  const noStart = Boolean(flag(options, "noStart", "no-start"));
  const noOpen = Boolean(flag(options, "noOpen", "no-open"));
  const workspaceFlags = flag(options, "workspace") ?? [];
  const pkg = options.packageDir ? path.resolve(options.packageDir) : packageDirFromThisFile();
  const root = path.resolve(options.root || adapters.installRoot());
  const windows = process.platform === "win32";

  say("Checking the package...");
  const checked = verifyManifest(pkg);
  if (!checked.ok) {
    const named = formatProblems(checked.problems);
    throw new Error(`The package is not intact: ${named}. Nothing was installed.`);
  }
  const manifest = readManifest(pkg);
  const version = String(manifest.reckonVersion ?? "").trim();
  if (!version) throw new Error("The package manifest has no reckonVersion. Nothing was installed.");

  say("Stopping a previous service if it is running...");
  await shutdownServe(root);

  say(`Copying Reckon ${version}...`);
  fs.mkdirSync(root, { recursive: true });
  const versionDir = path.join(root, "versions", version);
  fs.rmSync(versionDir, { recursive: true, force: true });
  fs.mkdirSync(versionDir, { recursive: true });
  fs.cpSync(path.join(pkg, "program"), path.join(versionDir, "program"), { recursive: true, force: true });
  fs.cpSync(path.join(pkg, "node"), path.join(versionDir, "node"), { recursive: true, force: true });
  writeText(path.join(root, "current.txt"), `${version}\n`);
  writeShim(root, version, { windows });
  const unSrcCmd = path.join(pkg, "program", "installer", "Uninstall.cmd");
  const unSrcCommand = path.join(pkg, "program", "installer", "Uninstall.command");
  if (windows && fs.existsSync(unSrcCmd)) fillTemplate(unSrcCmd, path.join(root, "Uninstall.cmd"), version, { crlf: true });
  else if (fs.existsSync(unSrcCommand)) fillTemplate(unSrcCommand, path.join(root, "Uninstall.command"), version, { executable: true });
  recordAndPrune(root, version);

  // Windows: a desktop icon that opens the dashboard (field request, 2026-12-02). The icon lives next to the shim, so it
  // outlives an upgrade; a failure here is reported and the install goes on.
  let shortcut = null;
  if (typeof adapters.createShortcut === "function") {
    say("Adding a desktop shortcut...");
    const ico = path.join(versionDir, "program", "tray", "windows", "reckon.ico");
    try {
      if (fs.existsSync(ico)) fs.copyFileSync(ico, path.join(root, "reckon.ico"));
      const result = adapters.createShortcut({ root, version });
      shortcut = !result || result.status === 0 ? "created" : "not created";
      if (shortcut !== "created") say(`Could not add the desktop shortcut: ${String(result.stderr ?? "").trim().split(/\r?\n/)[0] || `exit ${result.status}`}`);
    } catch (error) {
      shortcut = "not created";
      say(`Could not add the desktop shortcut: ${error.message}`);
    }
  }

  const nodeRel = adapters.nodeRel;
  const ctx = { root, version, nodeRel, autostart: !noAutostart, pluginData: pluginDataDir(root) };

  say("Saving workspaces...");
  const workspaces = await collectWorkspaces({
    yes,
    flags: Array.isArray(workspaceFlags) ? workspaceFlags : [workspaceFlags].filter(Boolean),
    versionDir,
    serveDir: serveStateDir(root)
  });

  const keyResult = await collectKey({ yes, noKey, adapters });
  const key = keyResult.state;
  const keyEnv = keyResult.value ? { RECKON_API_KEY: keyResult.value } : {};

  let autostart = false;
  if (!noAutostart) {
    say("Turning on start at logon...");
    try {
      const result = adapters.enableAutostart(ctx);
      autostart = !result || result.status === 0 || result.status === undefined;
      if (!autostart) say(`Could not turn on start at logon: ${autostartFailure(result)}`);
    } catch (error) {
      say(`Could not turn on start at logon: ${error.message}`);
    }
  }

  let started = false;
  if (!noStart) {
    say("Starting the service...");
    try {
      adapters.startService({ ...ctx, autostart, keyEnv });
      const health = await waitForHealthz(root);
      started = health.ok;
      if (!started) say("The service did not become ready in time. You can start it later from the install folder.");
    } catch (error) {
      say(`Could not start the service: ${error.message}`);
    }
  }

  // Only Windows has a tray icon; its logon task is started now rather than at the next sign-in.
  let tray = null;
  if (started && typeof adapters.startTray === "function") {
    say("Starting the tray icon...");
    try {
      const result = adapters.startTray({ ...ctx, autostart });
      tray = result?.status === 0 ? "started" : "not started";
      if (tray !== "started") say(`The tray icon did not start${result?.reason ? ` (${result.reason})` : ""}; it appears at the next sign-in when start at logon is on.`);
    } catch (error) {
      tray = "not started";
      say(`Could not start the tray icon: ${error.message}`);
    }
  }

  say("Running the self-check...");
  const doctorRun = runDoctor(root, version, nodeRel, keyEnv);
  printDoctorSummary(doctorRun.report);

  if (!noOpen) {
    say("Opening the dashboard...");
    try { adapters.openDashboard(ctx); } catch (error) { say(`Could not open the dashboard: ${error.message}`); }
  }

  say("Done.");
  return { root, version, workspaces, key, autostart, started, tray, shortcut, doctor: doctorRun.report };
}

async function main() {
  const options = parseInstallArgs(process.argv);
  try {
    await install(options, createPlatformAdapters());
  } catch (error) {
    process.stderr.write(`${error?.message ?? error}\n`);
    process.exitCode = 1;
  }
}

// Compared after realpath and, on Windows, without case: the loader reports the real path of the main module.
const sameFile = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && sameFile(fs.realpathSync(process.argv[1]), fs.realpathSync(fileURLToPath(import.meta.url)));
  } catch {
    return false;
  }
})();
if (isMain) main();
