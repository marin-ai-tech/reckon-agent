// SPDX-License-Identifier: AGPL-3.0-or-later
// Platform adapters for the Reckon serve installer: install path, key store, autostart, start and open.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const KEY_PATTERN = /^[A-Za-z0-9._-]{8,256}$/;

/** Refuse a key that is not 8-256 letters, numbers, dots, underscores or dashes. Never include the value. */
export function assertKey(key) {
  if (typeof key !== "string" || !KEY_PATTERN.test(key)) {
    throw new Error("the key was refused (use 8 to 256 letters, numbers, dots, underscores or dashes)");
  }
}

export function pluginDataDir(root) {
  return path.join(root, "data");
}

export function serveStateDir(root) {
  return path.join(root, "data", "state", "serve");
}

export function installedNode(root, version, nodeRel) {
  return path.join(root, "versions", version, ...String(nodeRel).split("/"));
}

export function installedCompanion(root, version) {
  return path.join(root, "versions", version, "program", "core", "scripts", "reckon-companion.mjs");
}

export function installedEnv(root, extra = {}) {
  return { ...process.env, ...extra, CLAUDE_PLUGIN_DATA: pluginDataDir(root) };
}

/** POST /api/shutdown when a previous install is running, then wait until /healthz stops answering. */
export async function shutdownServe(root, { timeoutMs = 10_000 } = {}) {
  const dir = serveStateDir(root);
  const infoFile = path.join(dir, "serve.json");
  const tokenFile = path.join(dir, "token");
  if (!fs.existsSync(infoFile) || !fs.existsSync(tokenFile)) return false;
  let port, token;
  try {
    const info = JSON.parse(fs.readFileSync(infoFile, "utf8"));
    port = info?.port;
    token = fs.readFileSync(tokenFile, "utf8").trim();
  } catch {
    return false;
  }
  if (!port || !token) return false;
  try {
    await fetch(`http://127.0.0.1:${port}/api/shutdown`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000)
    });
  } catch {
    /* already down, or not reachable */
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) });
      if (!res.ok) return true;
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

/** Wait until serve.json exists and GET /healthz returns 200. */
export async function waitForHealthz(root, { timeoutMs = 20_000 } = {}) {
  const infoFile = path.join(serveStateDir(root), "serve.json");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const info = JSON.parse(fs.readFileSync(infoFile, "utf8"));
      if (info?.port) {
        const res = await fetch(`http://127.0.0.1:${info.port}/healthz`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) return { ok: true, port: info.port };
      }
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return { ok: false };
}

export function runInstalled(root, version, nodeRel, args, { detached = false, extraEnv = {} } = {}) {
  const node = installedNode(root, version, nodeRel);
  const companion = installedCompanion(root, version);
  const env = installedEnv(root, extraEnv);
  if (detached) {
    const child = spawn(node, [companion, ...args], { detached: true, stdio: "ignore", windowsHide: true, env });
    child.unref();
    return { pid: child.pid, detached: true };
  }
  return spawnSync(node, [companion, ...args], { env, encoding: "utf8", windowsHide: true });
}

const linuxKey = { value: null };

function win32Adapters() {
  const nodeRel = "node/node.exe";
  const ps = (command, env = process.env) =>
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      env,
      encoding: "utf8",
      windowsHide: true
    });
  return {
    installRoot() {
      const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
      return path.join(base, "Programs", "Reckon");
    },
    nodeRel,
    storeKey(key) {
      assertKey(key);
      const result = ps("[Environment]::SetEnvironmentVariable('RECKON_API_KEY', $env:RECKON_INSTALL_KEY, 'User')", {
        ...process.env,
        RECKON_INSTALL_KEY: key
      });
      if (result.status !== 0) throw new Error("could not store the key in the user environment");
    },
    hasKey() {
      // Only a boolean leaves the child process, never the value.
      const result = ps("[bool][Environment]::GetEnvironmentVariable('RECKON_API_KEY', 'User')");
      return String(result.stdout ?? "").trim() === "True";
    },
    removeKey() {
      const result = ps("[Environment]::SetEnvironmentVariable('RECKON_API_KEY', $null, 'User')");
      if (result.status !== 0) throw new Error("could not remove the key from the user environment");
    },
    enableAutostart(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "autostart", "enable"]);
    },
    disableAutostart(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "autostart", "disable"]);
    },
    startService(ctx) {
      if (ctx.autostart) {
        const result = spawnSync("schtasks", ["/Run", "/TN", "Reckon\\Serve"], { encoding: "utf8", windowsHide: true });
        if (result.status === 0) return result;
      }
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve"], { detached: true, extraEnv: ctx.keyEnv ?? {} });
    },
    // The tray's logon task otherwise first runs at the next sign-in: start it now, as the service is.
    startTray(ctx) {
      if (!ctx.autostart) return { status: 1, reason: "start at logon is off" };
      return spawnSync("schtasks", ["/Run", "/TN", "Reckon\\Tray"], { encoding: "utf8", windowsHide: true });
    },
    openDashboard(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "open", "--next", "#/setup"]);
    },
    // Field (2026-12-02): a desktop icon that opens the dashboard. Field (2026-12-04): the first form ran
    // `conhost.exe --headless cmd.exe /c ...` minimised, the shape of a malicious shortcut, and Kaspersky reported it as
    // HEUR:Trojan.WinLNK.Agent.gen. It now runs this install's own node.exe on reckon-companion.mjs with plain
    // arguments; every install and upgrade writes it again for its version.
    createShortcut(ctx) {
      return ps(windowsShortcutScript("create"), { ...process.env, ...windowsShortcutEnv(ctx.root, ctx.version) });
    },
    removeShortcut(ctx) {
      return ps(windowsShortcutScript("remove"), { ...process.env, ...windowsShortcutEnv(ctx.root, ctx.version) });
    }
  };
}

/**
 * What the desktop shortcut runs: this install's node.exe with reckon-companion.mjs, `serve open` and the install's
 * data folder as plain arguments; no shell, no console host, no hidden-window trick. Paths go to PowerShell through
 * the environment, never inside the script text. RECKON_LNK_ROOT lets removal recognise our shortcut of any version.
 */
export function windowsShortcutEnv(root, version) {
  const versionDir = path.join(root, "versions", String(version));
  return {
    RECKON_LNK_TARGET: path.join(versionDir, "node", "node.exe"),
    RECKON_LNK_ARGS: `"${path.join(versionDir, "program", "core", "scripts", "reckon-companion.mjs")}" serve open --plugin-data "${pluginDataDir(root)}"`,
    RECKON_LNK_DIR: root,
    RECKON_LNK_ICON: `${path.join(root, "reckon.ico")},0`,
    RECKON_LNK_ROOT: root,
    RECKON_LNK_LEGACY: `"${path.join(root, "bin", "reckon.cmd")}" serve open`
  };
}

export function windowsShortcutScript(action) {
  const file = "$f = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Reckon.lnk'";
  if (action === "remove") {
    // Only our own shortcut: one that runs this install's node.exe (any version), or the first form's shim line.
    return `${file}; if (Test-Path -LiteralPath $f) { $s = (New-Object -ComObject WScript.Shell).CreateShortcut($f); if ($s.TargetPath.StartsWith($env:RECKON_LNK_ROOT + '\\versions\\', [StringComparison]::OrdinalIgnoreCase) -or $s.Arguments.Contains($env:RECKON_LNK_LEGACY)) { Remove-Item -LiteralPath $f } }`;
  }
  return `${file}; $s = (New-Object -ComObject WScript.Shell).CreateShortcut($f); $s.TargetPath = $env:RECKON_LNK_TARGET; $s.Arguments = $env:RECKON_LNK_ARGS; $s.WorkingDirectory = $env:RECKON_LNK_DIR; $s.IconLocation = $env:RECKON_LNK_ICON; $s.Description = 'Open the Reckon dashboard'; $s.WindowStyle = 7; $s.Save()`;
}

function darwinAdapters() {
  const nodeRel = "node/bin/node";
  const security = (args, opts = {}) =>
    spawnSync("/usr/bin/security", args, { encoding: "utf8", stdio: opts.stdio ?? ["pipe", "pipe", "pipe"], input: opts.input });
  return {
    installRoot() {
      return path.join(os.homedir(), "Library", "Application Support", "Reckon");
    },
    nodeRel,
    storeKey(key) {
      assertKey(key);
      const result = security(["-i"], { input: `add-generic-password -U -s reckon -a RECKON_API_KEY -w "${key}"\n` });
      if (result.status !== 0) throw new Error("could not store the key in the login Keychain");
    },
    hasKey() {
      const result = security(["find-generic-password", "-s", "reckon", "-a", "RECKON_API_KEY"], {
        stdio: ["ignore", "ignore", "ignore"]
      });
      return result.status === 0;
    },
    removeKey() {
      const result = security(["delete-generic-password", "-s", "reckon", "-a", "RECKON_API_KEY"], {
        stdio: ["ignore", "ignore", "ignore"]
      });
      if (result.status !== 0) throw new Error("could not remove the key from the login Keychain");
    },
    enableAutostart(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "autostart", "enable"]);
    },
    disableAutostart(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "autostart", "disable"]);
    },
    startService(ctx) {
      // launchctl bootstrap (from autostart enable) already starts the service when autostart is on.
      if (ctx.autostart) return { status: 0, via: "launchctl" };
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve"], { detached: true, extraEnv: ctx.keyEnv ?? {} });
    },
    openDashboard(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "open", "--next", "#/setup"]);
    }
  };
}

function linuxAdapters() {
  const nodeRel = "node/bin/node";
  return {
    installRoot() {
      return path.join(os.homedir(), ".local", "share", "reckon-serve");
    },
    nodeRel,
    storeKey(key) {
      assertKey(key);
      linuxKey.value = key;
    },
    hasKey() {
      return typeof linuxKey.value === "string" && linuxKey.value.length > 0;
    },
    removeKey() {
      linuxKey.value = null;
    },
    enableAutostart(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "autostart", "enable"]);
    },
    disableAutostart(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "autostart", "disable"]);
    },
    startService(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve"], { detached: true, extraEnv: ctx.keyEnv ?? {} });
    },
    openDashboard(ctx) {
      return runInstalled(ctx.root, ctx.version, nodeRel, ["serve", "open", "--next", "#/setup"]);
    }
  };
}

/** Real adapters for `process.platform`. Linux exists for tests and local development only. */
export function createPlatformAdapters(platform = process.platform) {
  if (platform === "win32") return win32Adapters();
  if (platform === "darwin") return darwinAdapters();
  return linuxAdapters();
}
