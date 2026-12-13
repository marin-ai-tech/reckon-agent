// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-dashboard-tray (D4-D6): what `serve autostart enable` would install on each OS, read as text and never
// applied here — quoted paths, the allow-list and the state folder present, no API key anywhere — and the two tray
// scripts: the Linux one says when it cannot run, and neither writes the token. Also the per-user installer (ENG-41).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

import { withTempWorkspace, runCompanion, childEnv, makeTempDir, scaled, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { terminateProcessTree } from "../scripts/lib/process.mjs";
import { zipDirectory } from "../port-kit/zip.mjs";
import { buildPackages, buildPackageTree } from "../../installer/build.mjs";
import { verifyManifest } from "../../installer/lib/manifest.mjs";
import { askHidden } from "../../installer/lib/prompt.mjs";
import { windowsShortcutEnv, windowsShortcutScript } from "../../installer/lib/platform.mjs";
import { install, autostartFailure } from "../../installer/install.mjs";
import { uninstall } from "../../installer/uninstall.mjs";
import { autostartPlan, applyAutostart, renderLinux, renderMac, renderWindows, WINDOWS_TASKS, SYSTEMD_UNIT } from "../scripts/lib/serve-autostart.mjs";

const REPO = path.resolve(RECKON_PLUGIN_ROOT, "..");
const KEY = "sk-autostart-0123456789abcdef";
const all = (plan) => [...plan.files.map((f) => `${f.path}\n${f.text}`), ...plan.enable.map((c) => c.join(" ")), ...plan.disable.map((c) => c.join(" ")), ...plan.status.map((c) => c.join(" "))].join("\n");

test("serve autostart: Windows renders a hidden logon task for the service and the tray, with quoted paths and no key", () => {
  const previous = process.env.RECKON_API_KEY;
  process.env.RECKON_API_KEY = KEY;
  try {
    const plan = renderWindows({ node: "C:\\Program Files\\nodejs\\node.exe", companion: "C:\\Users\\O'Neil\\reckon\\core\\scripts\\reckon-companion.mjs", workspaces: ["C:\\work\\app one", "D:\\b"], pluginData: "C:\\Users\\O'Neil\\data", stateRoot: "C:\\Users\\O'Neil\\data\\state", tray: "C:\\reckon\\tray\\windows\\reckon-tray.ps1", user: "PC&1\\O'Neil" });
    const launcher = plan.files[0].text;
    assert.match(launcher, /\$env:RECKON_SERVE_WORKSPACES = 'C:\\work\\app one;D:\\b'/);
    assert.match(launcher, /\$env:CLAUDE_PLUGIN_DATA = 'C:\\Users\\O''Neil\\data'/, "a quote in a path is doubled");
    assert.match(launcher, /& 'C:\\Program Files\\nodejs\\node\.exe' 'C:\\Users\\O''Neil\\reckon\\core\\scripts\\reckon-companion\.mjs' serve/);
    assert.deepEqual(plan.enable.map((c) => c[4]), [WINDOWS_TASKS.serve, WINDOWS_TASKS.tray]);
    const xmls = plan.files.filter((f) => f.encoding === "utf16le");
    assert.equal(xmls.length, 2, "one task XML per task, written as UTF-16");
    for (const [i, c] of plan.enable.entries()) {
      // Field: /SC ONLOGON without /RU is an any-user trigger, refused outside an elevated prompt ("Access is denied").
      assert.ok(!c.includes("ONLOGON"), "no any-user logon trigger");
      assert.deepEqual(c, ["schtasks", "/Create", "/F", "/TN", c[4], "/XML", xmls[i].path]);
      const x = xmls[i].text;
      assert.match(x, /<LogonTrigger><Enabled>true<\/Enabled><UserId>PC&amp;1\\O'Neil<\/UserId><\/LogonTrigger>/, "the trigger names the signed-in user, escaped");
      assert.match(x, /<LogonType>InteractiveToken<\/LogonType><RunLevel>LeastPrivilege<\/RunLevel>/, "runs as that user, not elevated");
      assert.match(x, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/, "no 72-hour stop");
      assert.match(x, /<Command>conhost\.exe<\/Command><Arguments>--headless powershell\.exe /, "no console window, even with Windows Terminal as the default console");
      assert.match(x, /<Arguments>--headless powershell\.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File &quot;/);
    }
    assert.match(xmls[1].text, /-StateRoot &quot;C:\\Users\\O'Neil\\data\\state&quot;<\/Arguments>/);
    // The desktop shortcut: the install's own node.exe on reckon-companion.mjs with plain arguments (quoted, a path may
    // hold spaces). Field (2026-12-04): `conhost --headless cmd.exe /c` was reported as HEUR:Trojan.WinLNK.Agent.gen, so
    // no console host, shell or PowerShell is its target or in its arguments. Paths reach PowerShell through the
    // environment; uninstall removes only our shortcut (this install's node.exe, or the first form's shim line).
    const winRoot = "C:\\Users\\A B\\AppData\\Local\\Programs\\Reckon";
    const lnk = windowsShortcutEnv(winRoot, "3.230.0");
    assert.equal(lnk.RECKON_LNK_TARGET, path.join(winRoot, "versions", "3.230.0", "node", "node.exe"));
    assert.equal(lnk.RECKON_LNK_ARGS, `"${path.join(winRoot, "versions", "3.230.0", "program", "core", "scripts", "reckon-companion.mjs")}" serve open --plugin-data "${path.join(winRoot, "data")}"`);
    assert.ok(!/conhost|cmd\.exe|powershell|--headless|\/c /i.test(lnk.RECKON_LNK_TARGET + " " + lnk.RECKON_LNK_ARGS), "no console host, shell or hidden-window trick");
    assert.match(lnk.RECKON_LNK_ICON, /reckon\.ico,0$/);
    assert.ok(!/Users/.test(windowsShortcutScript("create")) && !/Users/.test(windowsShortcutScript("remove")), "no path inside the script text");
    assert.match(windowsShortcutScript("remove"), /\$env:RECKON_LNK_ROOT/);
    assert.match(windowsShortcutScript("remove"), /\$env:RECKON_LNK_LEGACY/, "the first form's shortcut is removed too");
    assert.equal(autostartPlan({ platform: "win32", node: "C:\\n.exe", workspaces: [], stateRoot: "C:\\s", tray: null, requireWorkspaces: false, env: { USERDOMAIN: "BOX", USERNAME: "artem" } }).files[1].text.match(/<UserId>([^<]+)<\/UserId>/)[1], "BOX\\artem", "the plan takes the user from the environment");

    // enable writes the XML as UTF-16 with a BOM; a refused step reports the OS's reason, and the installer shows it.
    const dir = makeTempDir("reckon-autostart-win-");
    try {
      const real = autostartPlan({ platform: "win32", node: "C:\\n.exe", workspaces: [], stateRoot: dir, tray: null, requireWorkspaces: false, env: { USERNAME: "artem" } });
      const denied = applyAutostart(real, "enable", { runProcess: () => ({ status: 1, stdout: "", stderr: "ERROR: Access is denied.\r\n" }) });
      const bytes = fs.readFileSync(real.files[1].path);
      assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xfe], "UTF-16LE byte-order mark");
      assert.match(bytes.toString("utf16le"), /<UserId>artem<\/UserId>/);
      assert.equal(denied.steps[0].output, "ERROR: Access is denied.");
      assert.equal(autostartFailure({ status: 1, stdout: JSON.stringify(denied), stderr: "" }), "ERROR: Access is denied.");
      assert.equal(autostartFailure({ status: 2, stdout: "not json", stderr: "" }), "exit 2");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.ok(!all(plan).includes(KEY), "the API key is in no artifact or command");
    assert.ok(!/RECKON_API_KEY\s*=/.test(launcher), "the launcher sets no key");
  } finally {
    if (previous === undefined) delete process.env.RECKON_API_KEY;
    else process.env.RECKON_API_KEY = previous;
  }
});

test("serve autostart: Linux renders a systemd user unit (and an XDG entry for the tray) with escaped paths and no key; macOS a launchd agent", () => {
  const previous = process.env.RECKON_API_KEY;
  process.env.RECKON_API_KEY = KEY;
  try {
    const linux = renderLinux({ node: "/opt/node 24/bin/node", companion: "/home/o/re\"ckon/core/scripts/reckon-companion.mjs", workspaces: ["/home/o/app one", "/srv/50%"], pluginData: null, home: "/home/o", tray: "/home/o/reckon/tray/linux/reckon-tray.py", stateRoot: "/tmp/reckon-companion" });
    const unit = linux.files.find((f) => f.path.endsWith(SYSTEMD_UNIT));
    assert.equal(unit.path, path.join("/home/o", ".config", "systemd", "user", SYSTEMD_UNIT));
    assert.match(unit.text, /^ExecStart="\/opt\/node 24\/bin\/node" "\/home\/o\/re\\"ckon\/core\/scripts\/reckon-companion\.mjs" serve$/m);
    assert.match(unit.text, /^Environment="RECKON_SERVE_WORKSPACES=\/home\/o\/app one:\/srv\/50%%"$/m, "% is doubled for systemd");
    assert.match(unit.text, /^EnvironmentFile=-%h\/\.config\/reckon\/serve\.env$/m, "the key comes from a file the user owns, never from this unit");
    assert.match(unit.text, /^WantedBy=default\.target$/m);
    const desktop = linux.files.find((f) => f.path.endsWith("reckon-tray.desktop"));
    assert.match(desktop.text, /^Exec="python3" "\/home\/o\/reckon\/tray\/linux\/reckon-tray\.py" --state-root "\/tmp\/reckon-companion"$/m);
    assert.deepEqual(linux.enable.at(-1), ["systemctl", "--user", "enable", "--now", SYSTEMD_UNIT]);
    assert.ok(!all(linux).includes(KEY), "no key in the unit or the entry");

    const mac = renderMac({ node: "/usr/local/bin/node", companion: "/Users/o/r&d/core/scripts/reckon-companion.mjs", workspaces: ["/Users/o/<app>"], pluginData: "/Users/o/data", home: "/Users/o", uid: 501 });
    const plist = mac.files[0].text;
    assert.match(plist, /<string>\/Users\/o\/r&amp;d\/core\/scripts\/reckon-companion\.mjs<\/string>/, "XML-escaped");
    assert.match(plist, /<key>RECKON_SERVE_WORKSPACES<\/key>\s*<string>\/Users\/o\/&lt;app&gt;<\/string>/);
    assert.match(plist, /<key>CLAUDE_PLUGIN_DATA<\/key>/);
    assert.deepEqual(mac.enable[0], ["launchctl", "bootstrap", "gui/501", mac.files[0].path]);
    assert.ok(!all(mac).includes(KEY), "no key in the plist");
    // serve-installer: the launch agent reads the key from the login Keychain when the session lacks it.
    assert.match(plist, /<string>\/bin\/sh<\/string>\s*<string>-c<\/string>\s*<string>if \[ -z &quot;\$RECKON_API_KEY&quot; \]; then RECKON_API_KEY=&quot;\$\(\/usr\/bin\/security find-generic-password -s reckon -a RECKON_API_KEY -w/, "the Keychain launcher");
    assert.match(plist, /<string>reckon-serve<\/string>\s*<string>\/usr\/local\/bin\/node<\/string>/, "then the service itself");
    assert.throws(() => autostartPlan({ platform: "linux", workspaces: [], stateRoot: "/tmp/x" }), /at least one workspace/);
  } finally {
    if (previous === undefined) delete process.env.RECKON_API_KEY;
    else process.env.RECKON_API_KEY = previous;
  }
});

test("serve autostart --print shows the artifact for this OS with the allow-list and without the key, and writes nothing", async () => {
  await withTempWorkspace(async (ws) => {
    const home = makeTempDir("reckon-autostart-home-");
    try {
      const env = childEnv(ws, "http://127.0.0.1:9", { RECKON_API_KEY: KEY }, { home });
      const r = await runCompanion(["serve", "autostart", "enable", "--print", "--json", "--workspace", ws], { cwd: ws, env, timeout: scaled(60_000) });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY), "the key is not in the rendered artifact");
      const shown = JSON.parse(r.stdout);
      assert.equal(shown.platform, process.platform);
      const text = shown.files.map((f) => f.text).join("\n");
      assert.ok(text.includes(fs.realpathSync.native(ws)) || text.includes(fs.realpathSync.native(ws).replace(/%/g, "%%")), "the allow-list is in the artifact");
      assert.ok(text.includes(env.CLAUDE_PLUGIN_DATA), "the state folder the CLI uses");
      for (const f of shown.files) assert.ok(!fs.existsSync(f.path), `--print writes nothing: ${f.path}`);
      // serve-installer: with no workspace anywhere, enable still renders and says where to add one.
      const noWorkspace = await runCompanion(["serve", "autostart", "enable", "--print"], { cwd: ws, env: { ...env, RECKON_SERVE_WORKSPACES: "" }, timeout: scaled(60_000) });
      assert.equal(noWorkspace.status, 0, noWorkspace.stderr);
      assert.match(noWorkspace.stdout, /no workspace is allowed yet: add one on the dashboard's Setup page/);
      // status and disable need no list: the tray asks for the status before it knows the service's workspaces.
      const status = await runCompanion(["serve", "autostart", "status", "--print", "--json"], { cwd: ws, env: { ...env, RECKON_SERVE_WORKSPACES: "" }, timeout: scaled(60_000) });
      assert.equal(status.status, 0, `status without a workspace list: ${status.stderr}`);
      assert.equal(JSON.parse(status.stdout).platform, process.platform);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

test("serve trays: the Linux tray says when it cannot run, and neither tray writes, prints or logs the token", () => {
  const py = path.join(REPO, "tray", "linux", "reckon-tray.py");
  const ps = path.join(REPO, "tray", "windows", "reckon-tray.ps1");
  const pyText = fs.readFileSync(py, "utf8");
  const psText = fs.readFileSync(ps, "utf8");
  const python = ["python3", "python"].find((cmd) => !spawnSync(cmd, ["--version"], { encoding: "utf8" }).error);
  if (python) {
    const r = spawnSync(python, ["-I", py, "--check", "--state-root", makeTempDir("reckon-tray-check-")], { encoding: "utf8", timeout: 30_000 });
    const report = JSON.parse(r.stdout);
    if (report.tray === "unavailable") {
      assert.equal(r.status, 3, "no bindings: a distinct exit code");
      assert.match(report.reason, /serve open/, "it names the way in instead");
    } else {
      assert.equal(r.status, 0);
    }
  }
  // The token is read into one variable and used only in the Authorization header.
  const psUses = psText.split("\n").filter((l) => /\$secret|\.Secret\b/.test(l));
  assert.ok(psUses.length >= 2, "the Windows tray reads the token");
  for (const line of psUses) assert.ok(/\$secret = |Secret = \$secret|Authorization = \("Bearer " \+ \$svc\.Secret\)/.test(line), `only read and sent as a header: ${line.trim()}`);
  assert.ok(!/(Out-File|Set-Content|Add-Content|Write-Host|Write-Output|Export-Clixml)[^\n]*(secret|token)/i.test(psText), "nothing writes or prints it");
  assert.ok(/[\x00-\x7f]*/.test(psText) && ![...psText].some((c) => c.charCodeAt(0) > 127), "ASCII only: PowerShell 5.1 reads a BOM-less script in the ANSI code page");
  const pyUses = pyText.split("\n").filter((l) => /\bsecret\b/.test(l));
  for (const line of pyUses) assert.ok(/secret = f\.read\(\)\.strip\(\)|return port, secret|port, secret = found|"Bearer " \+ secret/.test(line), `only read and sent as a header: ${line.trim()}`);
  assert.ok(!/(print|write|log)[^\n]*secret/i.test(pyText), "the Linux tray never prints it");
});

test("ENG-44: no tray entry with --no-tray or on a Linux without a desktop (unless --tray); disable removes only what enable generated", () => {
  const home = makeTempDir("reckon-autostart-eng44-");
  try {
    const common = { node: "/usr/bin/node", workspaces: ["/srv/repo"], stateRoot: "/tmp/state", home, uid: 1000, tray: "/opt/reckon/tray/linux/reckon-tray.py" };
    const desktopOf = (plan) => plan.files.find((f) => f.path.endsWith("reckon-tray.desktop"));
    const headless = autostartPlan({ ...common, platform: "linux", env: {} });
    assert.equal(desktopOf(headless), undefined, "a Linux without DISPLAY or WAYLAND_DISPLAY gets no tray entry");
    assert.ok(headless.notes.some((n) => /DISPLAY and WAYLAND_DISPLAY are unset/.test(n)), "and the plan says why");
    assert.ok(desktopOf(autostartPlan({ ...common, platform: "linux", env: { DISPLAY: ":0" } })), "a desktop session gets it");
    assert.ok(desktopOf(autostartPlan({ ...common, platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" } })), "Wayland too");
    assert.ok(desktopOf(autostartPlan({ ...common, platform: "linux", env: {}, forceTray: true })), "--tray installs it anyway");
    const noTray = autostartPlan({ ...common, platform: "linux", env: { DISPLAY: ":0" }, noTray: true });
    assert.equal(desktopOf(noTray), undefined, "--no-tray: no tray entry");
    assert.ok(noTray.notes.includes("tray: not installed (--no-tray)"));
    const win = autostartPlan({ ...common, platform: "win32", stateRoot: "C:\\state", tray: "C:\\reckon\\tray\\windows\\reckon-tray.ps1", noTray: true });
    assert.deepEqual(win.enable.map((c) => c[4]), [WINDOWS_TASKS.serve], "--no-tray on Windows: no tray task");
    assert.deepEqual(win.disableOptional, [["schtasks", "/Delete", "/F", "/TN", WINDOWS_TASKS.tray]], "but disable still removes one an earlier enable made");
    assert.throws(() => autostartPlan({ ...common, platform: "linux", noTray: true, forceTray: true }), /--tray or --no-tray/);

    // disable: the unit and a generated tray entry go; a hand-written file under the same name stays.
    const withTray = autostartPlan({ ...common, platform: "linux", env: { DISPLAY: ":0" } });
    const quiet = () => ({ status: 0, stdout: "" });
    applyAutostart(withTray, "enable", { runProcess: quiet });
    const desktopPath = desktopOf(withTray).path;
    assert.ok(fs.existsSync(desktopPath));
    const off = applyAutostart(headless, "disable", { runProcess: quiet });
    assert.ok(!fs.existsSync(desktopPath), "a tray entry an earlier enable wrote is removed by a later disable without a tray");
    assert.ok(!fs.existsSync(headless.files[0].path), "the unit is removed");
    assert.ok(off.files.includes(desktopPath));
    fs.mkdirSync(path.dirname(desktopPath), { recursive: true });
    fs.writeFileSync(desktopPath, "[Desktop Entry]\nName=My own tray\n", "utf8");
    applyAutostart(headless, "disable", { runProcess: quiet });
    assert.ok(fs.existsSync(desktopPath), "a file the operator wrote is left alone");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── serve-installer (ENG-41): the package builder, install / upgrade / uninstall, a tampered package refused, no
// secret in any file. Kept in this file: the process-protocol category holds its file count.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const NODE_VERSION = "24.22.2";
const TEST_KEY = "sk-test-installer-key-24charsX";
const PROMPT_URL = pathToFileURL(path.join(REPO_ROOT, "installer", "lib", "prompt.mjs")).href;

const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};

function sha256File(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

function seedRepo(cwd) {
  writeFile(path.join(cwd, "README.md"), "fixture\n");
  writeFile(path.join(cwd, ".gitignore"), ".plugin-data/\n");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

function walkFiles(dir, rel = "", out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    const full = path.join(dir, rel, entry.name);
    if (entry.isDirectory()) walkFiles(dir, child, out);
    else out.push({ rel: child, full });
  }
  return out;
}

function assertNoKeyInTree(dir, label) {
  for (const { rel, full } of walkFiles(dir)) {
    let text = "";
    try { text = fs.readFileSync(full, "utf8"); } catch { continue; }
    assert.ok(!text.includes(TEST_KEY), `${label}: ${rel} must not contain the test key`);
  }
}

function makeFakeRuntimes(dir) {
  const winName = `node-v${NODE_VERSION}-win-x64`;
  const winDir = path.join(dir, winName);
  writeFile(path.join(winDir, "node.exe"), "fake-node-exe\n");
  writeFile(path.join(winDir, "LICENSE"), "Node.js LICENSE fixture\n");
  const winZip = path.join(dir, `${winName}.zip`);
  zipDirectory(winDir, winZip, { entryRoot: winName });

  for (const arch of ["arm64", "x64"]) {
    const prefix = `node-v${NODE_VERSION}-darwin-${arch}`;
    const tree = path.join(dir, "trees", prefix);
    writeFile(path.join(tree, "bin", "node"), "#!/bin/sh\necho fake\n");
    writeFile(path.join(tree, "LICENSE"), "Node.js LICENSE fixture\n");
    const tar = path.join(dir, `${prefix}.tar.gz`);
    const result = spawnSync("tar", ["-czf", tar, "-C", path.join(dir, "trees"), `${prefix}/bin/node`, `${prefix}/LICENSE`], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr || result.stdout || "tar -czf failed");
  }

  const files = [
    `node-v${NODE_VERSION}-win-x64.zip`,
    `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    `node-v${NODE_VERSION}-darwin-x64.tar.gz`
  ].map((name) => ({ name, sha256: sha256File(path.join(dir, name)) }));
  writeFile(path.join(dir, "node-receipt.json"), `${JSON.stringify({ version: NODE_VERSION, files }, null, 2)}\n`);
  return dir;
}

function unzipPackage(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const result = spawnSync("unzip", ["-q", zip, "-d", dest], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout || "unzip failed");
  return path.join(dest, "Reckon");
}

// The test package's node is a two-line wrapper around this Node: a real binary copied three times (package, two
// installed versions) would take more than the sandbox's /tmp holds.
function nodeWrapper(dir) {
  const file = path.join(dir, "node-wrapper.sh");
  writeFile(file, `#!/bin/sh
exec ${JSON.stringify(process.execPath)} "$@"
`);
  fs.chmodSync(file, 0o755);
  return file;
}

function executable(file) {
  return (fs.statSync(file).mode & 0o111) !== 0;
}

function createFakeAdapters() {
  let key = null;
  const calls = [];
  let child = null;
  return {
    calls,
    installRoot() {
      throw new Error("tests must pass root");
    },
    nodeRel: "node/bin/node",
    storeKey(value) {
      calls.push("storeKey");
      key = value;
    },
    hasKey() {
      calls.push("hasKey");
      return typeof key === "string" && key.length > 0;
    },
    removeKey() {
      calls.push("removeKey");
      key = null;
    },
    enableAutostart() { calls.push("enableAutostart"); },
    disableAutostart() { calls.push("disableAutostart"); },
    startService(ctx) {
      calls.push("startService");
      const node = path.join(ctx.root, "versions", ctx.version, "node", "bin", "node");
      const companion = path.join(ctx.root, "versions", ctx.version, "program", "core", "scripts", "reckon-companion.mjs");
      child = spawn(node, [companion, "serve", "--port", "0"], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, CLAUDE_PLUGIN_DATA: path.join(ctx.root, "data") }
      });
      child.unref();
      return { pid: child.pid };
    },
    createShortcut() {
      calls.push("createShortcut");
      return { status: 0 };
    },
    removeShortcut() { calls.push("removeShortcut"); },
    startTray() {
      calls.push("startTray");
      return { status: 0 };
    },
    openDashboard() { calls.push("openDashboard"); },
    getKey() { return key; },
    async stop() {
      if (!child?.pid) return;
      await terminateProcessTree(child.pid, { graceMs: 2000 });
      child = null;
    }
  };
}

async function waitForServe(root, timeoutMs) {
  const infoFile = path.join(root, "data", "state", "serve", "serve.json");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const info = JSON.parse(fs.readFileSync(infoFile, "utf8"));
      if (info?.port) {
        const res = await fetch(`http://127.0.0.1:${info.port}/healthz`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) return info;
      }
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("service did not become ready");
}

test("buildPackages: three zips, manifest, modes, tray only on Windows, receipt mismatch throws", { timeout: scaled(120_000) }, async () => {
  const runtimes = makeTempDir("reckon-runtimes-");
  const outDir = makeTempDir("reckon-pkg-out-");
  try {
    makeFakeRuntimes(runtimes);
    const built = await buildPackages({ repoRoot: REPO_ROOT, runtimesDir: runtimes, outDir, version: "0.0.0-test" });
    assert.equal(built.length, 3);
    const byTarget = Object.fromEntries(built.map((b) => [b.target, b]));
    for (const target of ["windows-x64", "macos-arm64", "macos-x64"]) {
      assert.ok(byTarget[target], `missing ${target}`);
      assert.ok(fs.existsSync(byTarget[target].file));
      assert.ok(byTarget[target].bytes > 0);
      assert.match(byTarget[target].sha256, /^[0-9a-f]{64}$/);
      const unpack = makeTempDir(`reckon-unpack-${target}-`);
      const tree = unzipPackage(byTarget[target].file, unpack);
      const checked = verifyManifest(tree);
      assert.equal(checked.ok, true, JSON.stringify(checked.problems));
      assert.ok(fs.existsSync(path.join(tree, "program", "core", "scripts", "reckon-companion.mjs")));
      if (target === "windows-x64") {
        assert.ok(fs.existsSync(path.join(tree, "Install.cmd")));
        assert.ok(fs.existsSync(path.join(tree, "node", "node.exe")));
        assert.ok(fs.existsSync(path.join(tree, "program", "tray", "windows", "reckon-tray.ps1")));
        assert.ok(fs.existsSync(path.join(tree, "program", "tray", "windows", "reckon.ico")), "the desktop shortcut's icon ships");
        assert.ok(!fs.existsSync(path.join(tree, "Install.command")));
      } else {
        assert.ok(fs.existsSync(path.join(tree, "Install.command")));
        assert.ok(fs.existsSync(path.join(tree, "node", "bin", "node")));
        assert.ok(executable(path.join(tree, "node", "bin", "node")), "node/bin/node is executable");
        assert.ok(executable(path.join(tree, "Install.command")), "Install.command is executable");
        assert.ok(!fs.existsSync(path.join(tree, "program", "tray")));
      }
      assertNoKeyInTree(tree, `package ${target}`);
      fs.rmSync(unpack, { recursive: true, force: true });
    }

    const bad = makeTempDir("reckon-runtimes-bad-");
    makeFakeRuntimes(bad);
    const receipt = JSON.parse(fs.readFileSync(path.join(bad, "node-receipt.json"), "utf8"));
    receipt.files[0].sha256 = "0".repeat(64);
    writeFile(path.join(bad, "node-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
    await assert.rejects(
      () => buildPackages({ repoRoot: REPO_ROOT, runtimesDir: bad, outDir: makeTempDir("reckon-pkg-bad-"), version: "0.0.0-test" }),
      /hash mismatch|does not match|mismatch/i
    );
    fs.rmSync(bad, { recursive: true, force: true });
  } finally {
    fs.rmSync(runtimes, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("install, upgrade and uninstall on a linux-like package; tampered package is refused", { skip: !gitAvailable(), timeout: scaled(180_000) }, async () => {
  const pkg = makeTempDir("reckon-linux-pkg-");
  const root = makeTempDir("reckon-install-root-");
  const repo = makeTempDir("reckon-workspace-");
  const adapters = createFakeAdapters();
  seedRepo(repo);
  const tree = path.join(pkg, "Reckon");
  try {
    await buildPackageTree({ repoRoot: REPO_ROOT, destDir: tree, version: "0.0.0-test", target: "linux-x64", nodeBinary: nodeWrapper(pkg) });
    assert.equal(verifyManifest(tree).ok, true);

    const first = await install({ yes: true, root, workspace: [repo], noOpen: true, packageDir: tree }, adapters);
    assert.equal(first.version, "0.0.0-test");
    // The tray starts with the install, not only at the next sign-in (field test, 2026-12-01).
    assert.equal(first.tray, "started");
    assert.ok(adapters.calls.indexOf("startTray") > adapters.calls.indexOf("startService"), "the tray starts after the service");
    // A desktop icon that opens the dashboard (field request, 2026-12-02).
    assert.equal(first.shortcut, "created");
    assert.ok(fs.existsSync(path.join(root, "versions", "0.0.0-test", "program", "core", "scripts", "reckon-companion.mjs")));
    assert.equal(fs.readFileSync(path.join(root, "current.txt"), "utf8").trim(), "0.0.0-test");
    const shim = path.join(root, "bin", "reckon");
    assert.ok(fs.existsSync(shim));
    const doctorShim = spawnSync(shim, ["serve", "doctor", "--quick", "--json"], { encoding: "utf8" });
    assert.ok(doctorShim.status === 0 || doctorShim.status === 1, `shim doctor exit ${doctorShim.status}\n${doctorShim.stderr}`);
    const shimJsonStart = String(doctorShim.stdout).indexOf("{");
    const shimReport = JSON.parse(String(doctorShim.stdout).slice(shimJsonStart));
    assert.ok(Array.isArray(shimReport.checks));
    const persisted = JSON.parse(fs.readFileSync(path.join(root, "data", "state", "serve", "workspaces.json"), "utf8"));
    const resolvedRepo = fs.realpathSync.native(repo);
    assert.ok(persisted.roots.some((r) => fs.existsSync(r) && fs.realpathSync.native(r) === resolvedRepo), "workspaces.json holds the repo");
    const workspacesCheck = first.doctor?.checks?.find((c) => c.id === "workspaces");
    assert.equal(workspacesCheck?.status, "pass", JSON.stringify(workspacesCheck));
    await waitForServe(root, scaled(20_000));

    const nextVersion = "0.0.1-test";
    const manifestPath = path.join(tree, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.reckonVersion = nextVersion;
    writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const second = await install({ yes: true, root, noOpen: true, noKey: true, packageDir: tree }, adapters);
    assert.equal(second.version, nextVersion);
    assert.ok(fs.existsSync(path.join(root, "versions", "0.0.0-test")));
    assert.ok(fs.existsSync(path.join(root, "versions", nextVersion)));
    assert.equal(fs.readFileSync(path.join(root, "current.txt"), "utf8").trim(), nextVersion);
    const afterUpgrade = JSON.parse(fs.readFileSync(path.join(root, "data", "state", "serve", "workspaces.json"), "utf8"));
    assert.deepEqual(afterUpgrade.roots, persisted.roots);
    assert.ok(fs.existsSync(path.join(root, "data")));

    adapters.storeKey(TEST_KEY);
    const removed = await uninstall({ yes: true, root }, adapters);
    assert.equal(removed.key, "kept");
    assert.equal(removed.data, "kept");
    assert.ok(!fs.existsSync(path.join(root, "versions")));
    assert.ok(!fs.existsSync(path.join(root, "bin")));
    assert.ok(!fs.existsSync(path.join(root, "current.txt")));
    assert.ok(adapters.calls.includes("removeShortcut"), "uninstall removes the desktop shortcut");
    assert.ok(fs.existsSync(path.join(root, "data")));
    assert.equal(adapters.getKey(), TEST_KEY);
    assertNoKeyInTree(root, "install root after uninstall");
    assertNoKeyInTree(tree, "linux package tree");
  } finally {
    try { await adapters.stop(); } catch { /* already gone */ }
    const infoFile = path.join(root, "data", "state", "serve", "serve.json");
    try {
      if (fs.existsSync(infoFile)) {
        const info = JSON.parse(fs.readFileSync(infoFile, "utf8"));
        const token = fs.readFileSync(path.join(root, "data", "state", "serve", "token"), "utf8").trim();
        await fetch(`http://127.0.0.1:${info.port}/api/shutdown`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
      }
    } catch { /* already down */ }
    fs.rmSync(pkg, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("a tampered file in the package makes install refuse and copy nothing", { skip: !gitAvailable(), timeout: scaled(60_000) }, async () => {
  const pkg = makeTempDir("reckon-tamper-pkg-");
  const root = makeTempDir("reckon-tamper-root-");
  const tree = path.join(pkg, "Reckon");
  try {
    await buildPackageTree({ repoRoot: REPO_ROOT, destDir: tree, version: "0.0.0-tamper", target: "linux-x64", nodeBinary: nodeWrapper(pkg) });
    const marker = path.join(tree, "README.txt");
    fs.appendFileSync(marker, "tampered\n");
    const adapters = createFakeAdapters();
    await assert.rejects(
      () => install({ yes: true, root, noOpen: true, noStart: true, noAutostart: true, noKey: true, packageDir: tree }, adapters),
      (error) => {
        assert.match(String(error.message), /README\.txt/);
        return true;
      }
    );
    assert.ok(!fs.existsSync(path.join(root, "versions")));
    assert.ok(!fs.existsSync(path.join(root, "current.txt")));
    assert.ok(!fs.existsSync(path.join(root, "bin")));
  } finally {
    fs.rmSync(pkg, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("askHidden returns null without a TTY and does not echo the input", async () => {
  const script = `import { askHidden } from ${JSON.stringify(PROMPT_URL)}; const v = await askHidden("secret: "); process.stdout.write(JSON.stringify(v));`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    input: "should-not-be-read\n",
    timeout: 10_000
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout || "null"), null);
  assert.ok(!String(result.stdout).includes("should-not-be-read"));
  assert.ok(!String(result.stderr).includes("should-not-be-read"));
  if (!process.stdin.isTTY) {
    const direct = await askHidden("secret: ");
    assert.equal(direct, null);
  }
});
