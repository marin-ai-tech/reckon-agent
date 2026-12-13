// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-36 (key isolation): a command the agent or the project runs must not be able to read the provider key from
// the engine (its environment or memory) and use it past Reckon. Off by default; RECKON_ISOLATION=required runs
// every project process through a VERIFIED backend or not at all, =experimental also accepts an unverified one.
//
// Backends. Linux: isolation-linux.py applies Landlock (the workspace, a private temp directory, the runtime
// directories and operator-listed paths; /proc and the home directory are outside) and, unless the network is
// allowed, a seccomp filter on sockets. Verified on the release server. Windows (experimental): isolation-windows.ps1
// gives the engine process a protected DACL so a same-user command cannot open it for memory reads or rewrite the
// DACL; it does NOT protect the IDE's memory or any file the user can read, and no release pipeline runs Windows.
//
// What is never claimed: a key stored in a persistent environment scope (the Windows registry, /etc/environment)
// is readable by every process, so the modes refuse to start a command while one is there.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeSubprocessEnv } from "./process.mjs";

export const ISOLATION_MODES = ["off", "required", "experimental"];
// The provider credentials the engine holds; the persistent-scope check looks for exactly these names.
export const PROVIDER_KEY_NAMES = ["RECKON_API_KEY", "RECKON_API_KEYS", "DEEPSEEK_API_KEY", "RECKON_JUDGE_API_KEY", "RECKON_REVIEW_API_KEY", "RECKON_DEBATE_JUDGE_API_KEY"];
const LINUX_HELPER = fileURLToPath(new URL("./isolation-linux.py", import.meta.url));
const WINDOWS_HELPER = fileURLToPath(new URL("./isolation-windows.ps1", import.meta.url));

export class IsolationRefusal extends Error {
  constructor(message) {
    super(message);
    this.name = "IsolationRefusal";
    this.isolationRefused = true;
  }
}

function pathList(raw, delimiter) {
  return String(raw ?? "").split(delimiter).map((p) => p.trim()).filter(Boolean);
}

/** The operator's isolation settings. An unknown mode is a refusal, never a silent `off`. */
export function resolveIsolation(env = process.env, { delimiter = path.delimiter } = {}) {
  const raw = String(env?.RECKON_ISOLATION ?? "").trim().toLowerCase();
  const mode = raw === "" ? "off" : raw;
  const network = String(env?.RECKON_ISOLATION_NETWORK ?? "").trim().toLowerCase() || "deny";
  return {
    mode,
    valid: ISOLATION_MODES.includes(mode) && ["deny", "allow"].includes(network),
    network,
    readPaths: pathList(env?.RECKON_ISOLATION_PATHS, delimiter),
    writePaths: pathList(env?.RECKON_ISOLATION_WRITE_PATHS, delimiter)
  };
}

/** Names of provider keys stored where every process of the user can read them. */
export function persistentKeyScopes({ platform = process.platform, run = spawnSync, read = (p) => fs.readFileSync(p, "utf8") } = {}) {
  const found = [];
  const names = new Set(PROVIDER_KEY_NAMES);
  if (platform === "win32") {
    for (const [scope, key] of [["user", "HKCU\\Environment"], ["machine", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"]]) {
      const r = run("reg", ["query", key], { encoding: "utf8", windowsHide: true, timeout: 10000 });
      for (const line of String(r?.stdout ?? "").split(/\r?\n/)) {
        const name = line.trim().split(/\s+/)[0]?.toUpperCase();
        if (names.has(name)) found.push(`${name} (${scope} environment)`);
      }
    }
  } else {
    let text = "";
    try { text = read("/etc/environment"); } catch { /* absent is fine */ }
    for (const line of text.split(/\r?\n/)) {
      const name = line.replace(/^\s*export\s+/, "").split("=")[0]?.trim().toUpperCase();
      if (names.has(name)) found.push(`${name} (/etc/environment)`);
    }
  }
  return found;
}

// The launcher's interpreter comes from system directories by absolute path: a `python3` found through the command's
// PATH could be the project's own (a workspace venv is first on it) and would simply not apply the boundary.
const SYSTEM_PYTHONS = ["/usr/bin/python3", "/usr/local/bin/python3", "/bin/python3"];

let linuxProbe = null;
/** Landlock ABI and network-filter support of this host, measured once per engine process by the helper itself. */
export function probeLinux({ run = spawnSync, exists = fs.existsSync } = {}) {
  if (linuxProbe) return linuxProbe;
  const python = SYSTEM_PYTHONS.find((p) => exists(p));
  if (!python) {
    linuxProbe = { available: false, python: null, landlock: null, networkFilter: false, reason: "no system python3 for the Linux launcher (looked in /usr/bin, /usr/local/bin, /bin)" };
    return linuxProbe;
  }
  const r = run(python, ["-I", "-S", LINUX_HELPER, "--probe"], { encoding: "utf8", timeout: 10000, env: { PATH: "/usr/bin:/bin" } });
  try {
    const parsed = r?.status === 0 ? JSON.parse(String(r.stdout).trim()) : null;
    linuxProbe = parsed && Number.isInteger(parsed.landlock)
      ? { available: parsed.landlock >= 3, python, landlock: parsed.landlock, networkFilter: parsed.network_filter === true,
        reason: parsed.landlock >= 3 ? null : `Landlock ABI ${parsed.landlock} is older than 3` }
      : { available: false, python, landlock: null, networkFilter: false, reason: `the Linux launcher could not run (${String(r?.stderr || r?.error?.message || "python3 missing").trim().slice(0, 200)})` };
  } catch {
    linuxProbe = { available: false, python, landlock: null, networkFilter: false, reason: "the Linux launcher returned no readable probe" };
  }
  return linuxProbe;
}

let windowsHardening = null;
/** Protect this engine process once; the helper verifies the result as a same-user process. */
export function hardenWindowsEngine({ run = spawnSync, pid = process.pid } = {}) {
  if (windowsHardening) return windowsHardening;
  const r = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", WINDOWS_HELPER, "-TargetPid", String(pid)],
    { encoding: "utf8", windowsHide: true, timeout: 60000 });
  let parsed = null;
  try { parsed = JSON.parse(String(r?.stdout ?? "").trim().split(/\r?\n/).pop()); } catch { /* unreadable is a failure */ }
  windowsHardening = parsed?.hardened === true
    ? { available: true, reason: null }
    : { available: false, reason: parsed?.reason ? `the engine process could not be protected: ${parsed.reason}` : "the Windows helper returned no result" };
  return windowsHardening;
}

/** For tests: forget the measured backends. */
export function resetIsolationProbes() {
  linuxProbe = null;
  windowsHardening = null;
}

/**
 * Where isolation stands for this engine: { mode, backend, verified, available, reason, limits }. `available`
 * false with a mode other than `off` means every project command is refused.
 */
export function isolationStatus(env = process.env, { platform = process.platform, probe = probeLinux, harden = hardenWindowsEngine, scopes = persistentKeyScopes } = {}) {
  const settings = resolveIsolation(env);
  const base = { mode: settings.mode, network: settings.network, backend: null, verified: false, available: false, reason: null, limits: [] };
  if (!settings.valid) return { ...base, reason: `RECKON_ISOLATION must be off, required or experimental and RECKON_ISOLATION_NETWORK deny or allow` };
  if (settings.mode === "off") return { ...base, available: true, reason: "isolation is off: commands inherit the user's file and network access" };
  const stored = scopes({ platform });
  if (stored.length) {
    return { ...base, reason: `a provider key is stored where every process can read it: ${stored.join(", ")}. Move it into the IDE settings or the launching environment` };
  }
  if (platform === "linux") {
    const p = probe();
    if (!p.available) return { ...base, backend: "linux-landlock", verified: true, reason: p.reason };
    if (settings.network === "deny" && !p.networkFilter) {
      return { ...base, backend: "linux-landlock", verified: true, reason: "the network filter needs x86_64; set RECKON_ISOLATION_NETWORK=allow to run without it" };
    }
    const limits = ["a descendant that outlives a successfully exiting command is not reaped", "MCP servers from the operator's own configuration are not isolated"];
    if (settings.network === "allow") limits.push("network access is allowed");
    return { ...base, backend: "linux-landlock", verified: true, available: true, python: p.python, limits };
  }
  if (platform === "win32") {
    if (settings.mode !== "experimental") {
      return { ...base, backend: "windows-process-dacl", reason: "no verified Windows backend; RECKON_ISOLATION=experimental enables the unverified one" };
    }
    const h = harden();
    return {
      ...base, backend: "windows-process-dacl", available: h.available, reason: h.reason,
      limits: ["unverified by the release pipeline", "protects the engine process only: the IDE's memory and the user's files stay readable", "the network is not filtered", "MCP servers from the operator's own configuration are not isolated"]
    };
  }
  return { ...base, reason: `no isolation backend for ${platform}` };
}

let privateTemp = null;
function engineTemp() {
  if (privateTemp && fs.existsSync(privateTemp)) return privateTemp;
  privateTemp = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-isolated-"));
  fs.chmodSync(privateTemp, 0o700);
  process.once("exit", () => { try { fs.rmSync(privateTemp, { recursive: true, force: true }); } catch { /* best effort */ } });
  return privateTemp;
}

// A linked worktree keeps its git directory in the main repository: the command needs it to run git at all.
function gitDirsOf(root) {
  const dotGit = path.join(root, ".git");
  try {
    if (!fs.statSync(dotGit).isFile()) return [];
    const gitdir = path.resolve(root, fs.readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m)?.[1]?.trim() ?? "");
    const common = fs.existsSync(path.join(gitdir, "commondir"))
      ? path.resolve(gitdir, fs.readFileSync(path.join(gitdir, "commondir"), "utf8").trim())
      : gitdir;
    return [...new Set([gitdir, common])].filter((p) => fs.existsSync(p));
  } catch {
    return [];
  }
}

// ENG-36: the engine's OWN git calls run through the boundary too while isolation is on. An isolated command may
// write the repository's .git/config (core.fsmonitor, a filter or diff driver with .gitattributes, hooks), and git
// runs those programs - outside the boundary, next to the key - the next time the engine asks for a status or a
// diff. Landlock cannot carve .git/config out of a writable workspace, so the git process is contained instead.
const GIT_NETWORK = new Set(["fetch", "ls-remote", "push", "pull", "clone", "remote"]);
const GIT_GLOBAL_WITH_VALUE = new Set(["-c", "-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);

export function isGitExecutable(command) {
  return /^git(?:\.exe)?$/i.test(path.basename(String(command ?? "").trim()));
}

function repositoryRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(start);
    dir = parent;
  }
}

/** The isolation context of one engine git call, or null while isolation is off. */
export function gitLaunchIsolation(args = [], { cwd = process.cwd(), env = {} } = {}) {
  if (resolveIsolation({ ...process.env, ...env }).mode === "off") return null;
  let dir = cwd;
  let subcommand = null;
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === "-C" && args[i + 1] !== undefined) { dir = path.resolve(dir, String(args[i + 1])); i++; continue; }
    if (GIT_GLOBAL_WITH_VALUE.has(a)) { i++; continue; }
    if (a.startsWith("-")) continue;
    subcommand = a;
    break;
  }
  const root = repositoryRoot(dir);
  // Engine-built absolute paths (a worktree target, --output=, --pathspec-from-file=, GIT_INDEX_FILE) are the call's
  // own scratch: their existing parent directory is writable for this one launch.
  const candidates = [...args.map(String).map((a) => a.includes("=") && !a.startsWith("-c") ? a.slice(a.indexOf("=") + 1) : a), env.GIT_INDEX_FILE]
    .filter((p) => typeof p === "string" && path.isAbsolute(p));
  const scratch = [...new Set(candidates.map((p) => {
    let d = fs.existsSync(p) && fs.statSync(p).isDirectory() ? p : path.dirname(p);
    while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
    return d;
  }))].filter((d) => d !== path.parse(d).root && !(d === root || d.startsWith(root + path.sep)));
  return { root, write: true, env, scratch, ...(GIT_NETWORK.has(subcommand) ? { network: "allow" } : {}) };
}

function checkedPaths(list, what) {
  return list.map((p) => {
    const real = path.isAbsolute(p) && fs.existsSync(p) ? fs.realpathSync(p) : null;
    if (!real || !fs.statSync(real).isDirectory() || real === path.parse(real).root || real === "/proc" || real.startsWith("/proc/")) {
      throw new IsolationRefusal(`${what} lists "${p}", which is not an absolute, existing directory that may be exposed`);
    }
    return real;
  });
}

/**
 * Turn one launch into its isolated form. `spec` is { file, args, shell, cwd, env } as spawn would take it (a shell
 * launch is { file: commandLine, args: [], shell: true }); `ctx` is { root, write, env, scratch }. Returns a spec to spawn, or
 * throws IsolationRefusal - never an unprotected spec when a mode is on.
 */
export function planLaunch(spec, ctx = {}, { platform = process.platform, status = isolationStatus } = {}) {
  const runEnv = ctx.env ?? process.env;
  const settings = resolveIsolation(runEnv);
  if (settings.valid && settings.mode === "off") return spec;
  const state = status(runEnv, { platform });
  if (!state.available) throw new IsolationRefusal(`Reckon isolation (${settings.mode}) refused to start the command: ${state.reason}`);
  const env = sanitizeSubprocessEnv(spec.env ?? runEnv);
  if (platform === "win32") return { ...spec, env };
  const root = ctx.root ? fs.realpathSync(ctx.root) : null;
  if (!root) throw new IsolationRefusal("Reckon isolation refused to start the command: no workspace root was given");
  const cwd = fs.realpathSync(spec.cwd ?? root);
  const tmp = engineTemp();
  const write = ctx.write !== false;
  const readPaths = checkedPaths(settings.readPaths, "RECKON_ISOLATION_PATHS");
  // `scratch`: directories the ENGINE created for this launch (a generated script's temp dir) - writable, cwd allowed.
  const scratch = (ctx.scratch ?? []).map((p) => fs.realpathSync(p));
  const writePaths = [...scratch, ...(write ? [...checkedPaths(settings.writePaths, "RECKON_ISOLATION_WRITE_PATHS"), ...gitDirsOf(root)] : [])];
  if (!write) readPaths.push(...gitDirsOf(root));
  const inside = (p) => p === root || p.startsWith(root + path.sep) || p === tmp || p.startsWith(tmp + path.sep) ||
    [...readPaths, ...writePaths].some((x) => p === x || p.startsWith(x + path.sep));
  if (!inside(cwd)) throw new IsolationRefusal(`Reckon isolation refused to start the command: its directory ${cwd} is outside the workspace`);
  const command = spec.shell ? ["/bin/sh", "-c", String(spec.file)] : [spec.file, ...(spec.args ?? [])];
  // A launch may only WIDEN the network for itself when it is an engine git call that needs a remote.
  const network = ctx.network === "allow" ? "allow" : settings.network;
  const args = ["-I", "-S", LINUX_HELPER, write ? "write" : "read", root, network, tmp,
    ...readPaths.flatMap((p) => ["--ro", p]), ...writePaths.flatMap((p) => ["--rw", p]), "--", ...command];
  return {
    ...spec, file: state.python, args, shell: false, cwd,
    env: { ...env, HOME: tmp, TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CACHE_HOME: path.join(tmp, ".cache") },
    isolated: state.backend
  };
}
