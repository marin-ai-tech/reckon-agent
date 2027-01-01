// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getEventListeners } from "node:events";
import { withRunDeadline } from '../scripts/lib/run-deadline.mjs';

import { runCommand, runCommandChecked, binaryAvailable, runShellLineTreeKill, isSecretEnvName, sanitizeSubprocessEnv, minimalExecEnv, resolveEnvKeep, noBrowserEnv, venvAugmentedEnv, shellArg, commandInvocation } from "../scripts/lib/process.mjs";
import { gitLaunchIsolation, isolationStatus, persistentKeyScopes, planLaunch, resolveIsolation } from "../scripts/lib/isolation.mjs";

test("Windows argv launches executables directly and reserves hidden shell dispatch for batch wrappers", () => {
  const env = { Path: 'C:\\tools', PATHEXT: '.EXE;.CMD;.BAT' };
  const args = ['rev-parse', 'space & literal'];
  const isFile = file => ['C:\\tools\\git.EXE', 'C:\\tools\\npm.CMD'].includes(file);
  const options = { platform: 'win32', env, cwd: 'C:\\work', isFile };
  assert.deepEqual(commandInvocation('git', args, options), { command: 'C:\\tools\\git.EXE', args, shell: false });
  assert.deepEqual(commandInvocation('C:\\tools\\node.exe', args, options), { command: 'C:\\tools\\node.exe', args, shell: false });
  for (const name of ['npm', 'C:\\tools\\mvn.cmd', 'C:\\tools\\gradle.bat']) {
    const invocation = commandInvocation(name, ['--version', 'space & literal'], options);
    assert.equal(invocation.shell, true); assert.deepEqual(invocation.args, []);
    assert.ok(invocation.command.endsWith('--version "space & literal"'));
  }
  assert.equal(commandInvocation('missing', args, options).shell, false, 'missing executable does not create a shell fallback');
  let captured;
  const result = runCommand('C:\\tools\\git.exe', args, { ...options, spawnSyncImpl: (...argv) => { captured=argv;return { status:0, stdout:Buffer.from('ok'), stderr:Buffer.alloc(0) }; } });
  assert.equal(result.stdout, 'ok');assert.equal(captured[0], 'C:\\tools\\git.exe');assert.deepEqual(captured[1], args);
  assert.equal(captured[2].shell, false);assert.equal(captured[2].windowsHide, true);
  assert.ok(captured[2].timeout > 0); assert.equal(captured[2].killSignal, 'SIGKILL');
  const probe = (options = {}) => runCommand(process.execPath, ['--version'], { ...options, spawnSyncImpl: (_cmd, _argv, received) => {
    captured = received; return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  } });
  probe({ timeout: 1234, killSignal: 'SIGKILL' }); assert.equal(captured.timeout, 1234);
  withRunDeadline(Date.now() + 1000, () => { probe({ timeout: 9000 }); assert.ok(captured.timeout > 0 && captured.timeout <= 1000); });
  const previous = captured;
  assert.throws(() => withRunDeadline(Date.now() - 1, () => probe()), /Whole-run time limit/); assert.equal(captured, previous);
  const aborted = new AbortController(); aborted.abort(); assert.throws(() => probe({ signal: aborted.signal }), { name: 'AbortError' }); assert.equal(captured, previous);
});

test('audit sync executor: an owned non-returning executable receives its native timeout without a shell', () => {
  const result = runCommand(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { timeout: 200 });
  assert.equal(result.error?.code, 'ETIMEDOUT'); assert.notEqual(result.status, 0);
});

// FEEDBACK (field, Cursor): a background review job exited 1 right after v3.112.0 put the git pathspec
// `:(exclude).reckon` into every review's diff command. On Windows runCommand goes through `shell: true`
// and builds the command line itself, and shellArg quoted only values containing WHITESPACE — its comment
// even stated the assumption out loud ("our args never carry quotes/`$`"). v3.112.0 broke that invariant with
// an argument full of shell metacharacters, and the assumption had nothing enforcing it. Quoting is now
// decided by what a shell can interpret, not by whether a value happens to contain a space.
test("shellArg: quotes anything a shell could interpret, not just whitespace", () => {
  // The literal argument that correlates with the field failure, plus its family.
  for (const hostile of [":(exclude).reckon", "a&b", "a|b", "a;b", "a>b", "a<b", "a^b", "a(b", "a)b", "a'b", "a`b", "a$b", "a b"]) {
    assert.equal(shellArg(hostile), `"${hostile}"`, `${hostile} must be quoted`);
  }
  // Ordinary arguments stay bare — quoting everything would be a different kind of change, and the
  // command lines an operator reads in a job log should still look like commands.
  for (const plain of ["git", "diff", "--shortstat", "--cached", "HEAD~1..HEAD", "C:/Projects/x", "./a/b.mjs", "--format=short"]) {
    assert.equal(shellArg(plain), plain, `${plain} must stay bare`);
  }
});

// FEEDBACK (Cursor field report — account.aliyun.com kept opening): the customer's own auth helper
// called webbrowser.open() from inside the project's scripts, and the gate loop re-ran them after
// every attempt. A command-level guard cannot see an opener INSIDE `npm test`/`pytest`; the BROWSER
// env convention can (python webbrowser, CRA/Vite, the `open` ecosystem all honor BROWSER=none).
test("noBrowserEnv: injects BROWSER=none for headless children; RECKON_ALLOW_OUTBOUND=1 lifts it", () => {
  assert.equal(noBrowserEnv({ PATH: "/bin" }).BROWSER, "none");
  // The operator's own BROWSER setting is overridden — a headless run must not reach the screen.
  assert.equal(noBrowserEnv({ BROWSER: "chrome" }).BROWSER, "none");
  // The sanctioned-outbound tier lifts it, same boundary as the command-level guard.
  assert.equal(noBrowserEnv({ BROWSER: "chrome", RECKON_ALLOW_OUTBOUND: "1" }).BROWSER, "chrome");
  assert.equal(noBrowserEnv({ RECKON_ALLOW_OUTBOUND: "1" }).BROWSER, undefined);
});

test("venvAugmentedEnv: run_command children get BROWSER=none (and secrets still stripped)", () => {
  const env = venvAugmentedEnv(os.tmpdir(), { PATH: "/bin", RECKON_API_KEY: "sk-secret" }, () => false);
  assert.equal(env.BROWSER, "none");
  assert.equal(env.RECKON_API_KEY, undefined, "secret stripping is unchanged");
});

// FEEDBACK (audit P1 — secret exfil): every subprocess (run_command, gate, model-generated MPT code) used to get the
// full process.env, incl. RECKON_API_KEY. A prompt-injected `echo $RECKON_API_KEY` or generated os.environ read
// could leak the key back into the model context. Subprocess env must strip secret-shaped names.
test("isSecretEnvName: flags key/token/secret/password shapes, not ordinary vars", () => {
  for (const n of ["RECKON_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN", "NPM_TOKEN", "DB_PASSWORD", "MY_PASSPHRASE", "SOME_CREDENTIAL", "API_KEY", "KEY"]) {
    assert.equal(isSecretEnvName(n), true, `${n} should be treated as secret`);
  }
  for (const n of ["PATH", "HOME", "FOO", "MONKEY", "NODE_ENV", "RECKON_COMPANION_SESSION_ID", "KEYBOARD_LAYOUT", "DISPLAY", ""]) {
    assert.equal(isSecretEnvName(n), false, `${n} should NOT be treated as secret`);
  }
});

test("sanitizeSubprocessEnv: strips secrets, keeps the rest, honours keep-set, returns a fresh copy", () => {
  const base = { PATH: "/usr/bin", RECKON_API_KEY: "sk-live", GITHUB_TOKEN: "gh", FOO: "x" };
  const out = sanitizeSubprocessEnv(base);
  assert.equal(out.RECKON_API_KEY, undefined);
  assert.equal(out.GITHUB_TOKEN, undefined);
  assert.equal(out.PATH, "/usr/bin");
  assert.equal(out.FOO, "x");
  assert.notEqual(out, base, "fresh copy, not the same reference");
  assert.equal(base.RECKON_API_KEY, "sk-live", "input not mutated");
  const kept = sanitizeSubprocessEnv(base, new Set(["GITHUB_TOKEN"]));
  assert.equal(kept.GITHUB_TOKEN, "gh", "keep-set preserves a named secret");
  assert.equal(kept.RECKON_API_KEY, undefined, "non-kept secret still stripped");
});

// CWE-1188 audit (grok-build port): the keep-list escape hatch must NOT be able to re-expose the plugin's OWN
// credentials — the exact hole the P1 secret-exfil fix closed. These are stripped even when explicitly kept.
test("sanitizeSubprocessEnv: RECKON_API_KEY / RECKON_TAVILY_KEY are NEVER kept, even via the keep-set", () => {
  const base = { PATH: "/usr/bin", RECKON_API_KEY: "sk-live", RECKON_TAVILY_KEY: "tv", GITHUB_TOKEN: "gh" };
  const out = sanitizeSubprocessEnv(base, new Set(["RECKON_API_KEY", "RECKON_TAVILY_KEY", "GITHUB_TOKEN"]));
  assert.equal(out.RECKON_API_KEY, undefined, "the plugin's own key is stripped despite being in the keep-set");
  assert.equal(out.RECKON_TAVILY_KEY, undefined, "the plugin's Tavily key is stripped despite being in the keep-set");
  assert.equal(out.GITHUB_TOKEN, "gh", "an ordinary secret is still keepable via the escape hatch");

  // ENG-36: an env strip cannot stop a child reading the ENGINE's environment or memory; the isolation modes can.
  assert.equal(resolveIsolation({}).mode, "off");
  assert.equal(resolveIsolation({ RECKON_ISOLATION: "Required" }).mode, "required");
  assert.equal(resolveIsolation({ RECKON_ISOLATION: "maybe" }).valid, false, "an unknown mode is not a silent off");
  const linuxOk = () => ({ available: true, python: "/usr/bin/python3", landlock: 4, networkFilter: true });
  const noScopes = () => [];
  const statusOf = (env, platform, extra = {}) => isolationStatus(env, { platform, probe: linuxOk, harden: () => ({ available: true }), scopes: noScopes, ...extra });
  assert.equal(statusOf({ RECKON_ISOLATION: "required" }, "linux").available, true);
  assert.equal(statusOf({ RECKON_ISOLATION: "required" }, "linux").python, "/usr/bin/python3", "the launcher is a system python by absolute path");
  assert.equal(statusOf({ RECKON_ISOLATION: "required" }, "win32").available, false, "required never accepts the unverified Windows backend");
  assert.equal(statusOf({ RECKON_ISOLATION: "experimental" }, "win32").available, true);
  assert.equal(statusOf({ RECKON_ISOLATION: "experimental" }, "win32", { harden: () => ({ available: false, reason: "elevated" }) }).available, false);
  assert.equal(statusOf({ RECKON_ISOLATION: "required" }, "linux", { probe: () => ({ available: false, reason: "Landlock ABI 2 is older than 3" }) }).available, false);
  assert.equal(statusOf({ RECKON_ISOLATION: "required" }, "linux", { probe: () => ({ ...linuxOk(), networkFilter: false }) }).available, false, "no network filter, network deny: refused");
  assert.equal(statusOf({ RECKON_ISOLATION: "required", RECKON_ISOLATION_NETWORK: "allow" }, "linux", { probe: () => ({ ...linuxOk(), networkFilter: false }) }).available, true);
  assert.equal(statusOf({ RECKON_ISOLATION: "required" }, "darwin").available, false);
  assert.match(statusOf({ RECKON_ISOLATION: "required" }, "linux", { scopes: () => ["RECKON_API_KEY (machine environment)"] }).reason, /every process can read/);
  // A key stored where every process reads it is found in either platform's persistent scope.
  const reg = (out) => () => ({ stdout: out });
  assert.deepEqual(persistentKeyScopes({ platform: "win32", run: reg("HKEY\n    RECKON_API_KEY    REG_SZ    sk-x\n    PATH    REG_SZ    C:\\x\n") }),
    ["RECKON_API_KEY (user environment)", "RECKON_API_KEY (machine environment)"]);
  assert.deepEqual(persistentKeyScopes({ platform: "linux", read: () => "PATH=/usr/bin\nexport DEEPSEEK_API_KEY=sk\n" }), ["DEEPSEEK_API_KEY (/etc/environment)"]);
  assert.deepEqual(persistentKeyScopes({ platform: "linux", read: () => { throw new Error("absent"); } }), []);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "iso-plan-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "iso-outside-"));
  try {
    const spec = { file: "npm test", args: [], shell: true, cwd: ws, env: { PATH: "/usr/bin", RECKON_API_KEY: "sk-live" } };
    assert.equal(planLaunch(spec, { root: ws, env: {} }), spec, "off: the launch is untouched");
    const on = { RECKON_ISOLATION: "required" };
    const live = { platform: "linux", status: () => ({ available: true, backend: "linux-landlock", python: "/usr/bin/python3", limits: [] }) };
    const plan = planLaunch(spec, { root: ws, write: true, env: on }, live);
    assert.equal(plan.file, "/usr/bin/python3");
    assert.equal(plan.shell, false);
    assert.deepEqual(plan.args.slice(plan.args.indexOf("--") + 1), ["/bin/sh", "-c", "npm test"]);
    assert.equal(plan.args[3], "write");
    assert.equal(plan.args[5], "deny");
    assert.equal(plan.env.RECKON_API_KEY, undefined, "the key never reaches the launcher");
    assert.notEqual(plan.env.HOME, process.env.HOME, "HOME is the private temp, not the user's");
    assert.equal(planLaunch(spec, { root: ws, write: false, env: on }, live).args[3], "read");
    assert.throws(() => planLaunch({ ...spec, cwd: outside }, { root: ws, env: on }, live), /outside the workspace/);
    assert.ok(planLaunch({ ...spec, cwd: outside }, { root: ws, env: on, scratch: [outside] }, live).args.includes(fs.realpathSync(outside)), "engine scratch is writable");
    assert.throws(() => planLaunch(spec, { root: ws, env: on }, { platform: "linux", status: () => ({ available: false, reason: "no Landlock" }) }), (e) => e.isolationRefused && /no Landlock/.test(e.message));
    assert.throws(() => planLaunch(spec, { root: ws, env: { ...on, RECKON_ISOLATION_PATHS: "relative/dir" } }, live), /RECKON_ISOLATION_PATHS/);
    assert.equal(planLaunch(spec, { root: ws, env: on, network: "allow" }, live).args[5], "allow");
    // The engine's own git: contained while isolation is on, remotes get the network, engine-built paths are scratch.
    fs.mkdirSync(path.join(ws, ".git"));
    fs.mkdirSync(path.join(ws, "sub"));
    assert.equal(gitLaunchIsolation(["status"], { cwd: ws, env: { RECKON_ISOLATION: "off" } }), null);
    const g = gitLaunchIsolation(["-c", "core.fsmonitor=false", "status"], { cwd: path.join(ws, "sub"), env: on });
    assert.equal(g.root, path.resolve(ws), "the repository root, found from a subdirectory");
    assert.equal(g.network, undefined);
    assert.equal(gitLaunchIsolation(["ls-remote", "origin"], { cwd: ws, env: on }).network, "allow");
    assert.deepEqual(gitLaunchIsolation(["worktree", "add", "-b", "x", path.join(outside, "wt"), "HEAD"], { cwd: ws, env: on }).scratch, [outside]);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }

  // Every process launch in the engine is classified: isolated (an `isolation` option, or git, which is contained
  // automatically), or one of the engine's own launches below, each with its reason. A launch added later that is
  // neither fails here - the class of route this change exists to close is the one somebody forgets.
  const TRUSTED = [
    ["lib/background-tasks.mjs", /taskkill|powershell\.exe|"wmic"|"ps"/, "process listing and tree kill of the engine's own tasks"],
    ["lib/background-tasks.mjs", /spawn\(launch\.file/, "the pool's launch, planned by isolateLaunch just above"],
    ["lib/process.mjs", /taskkill|chcp\.com|spawn\(planned\.spec|spawnSync\(planned\.spec|runCommand\(command/, "the launchers themselves (planned) and console probes"],
    ["lib/mcp.mjs", /spawn\(cmdline|taskkill/, "operator-configured MCP servers; workspace ones are not started under isolation"],
    ["lib/mcp-worker-client.mjs", /fork\(/, "the engine's own MCP worker"],
    ["lib/task-jobs.mjs", /process\.execPath/, "the engine's own job worker"],
    ["lib/review-repro.mjs", /spawn\(executable/, "the docker CLI that runs the reproduction in a container"],
    ["lib/differential-recipe.mjs", /spawn\(launch\.file/, "planned by isolateLaunch just above"],
    ["lib/agent.mjs", /spawnSync\(planned\.spec|runShellLineTreeKill\(trimmed, spawnOptions\)|"codegraph"/, "planned launches; the codegraph index reader"],
    ["lib/gate.mjs", /defaultRun = /, "forwards runGateChain's isolation"],
    ["lib/field-authoring.mjs", /runCommand\(BUILD/, "the operator's build broker of the field experiment"],
    ["reckon-companion.mjs", /binaryAvailable\(("go"|c,)/, "interpreter version probes"],
    ["reckon-companion.mjs", /spawn\(opener\[0\], opener\[1\]/, "serve open: the OS's own link opener with a loopback sign-in link, no shell"],
    ["lib/board-git.mjs", /spawn\(command, args/, "the service's own git and gh, with the operator's login; a run never chooses the program, and its worktree is read only after the configuration seal matched"],
    ["run-e2e.mjs", /process\.execPath/, "the test runner"],
    ["build-ports.mjs", /process\.execPath/, "the port builders of this repository (npm run build:ports)"],
    ["stop-review-gate-hook.mjs", /process\.execPath/, "the engine's own review hook"],
    ["analysis/autorevert-live-check.mjs", /spawnSync\(cmd, args/, "an offline analysis tool"]
  ];
  const LAUNCH = /\b(spawn|spawnSync|fork|execFile|execFileSync|runShellLineTreeKill|runShellLine|runCommand|runCommandChecked|binaryAvailable)\s*\(/g;
  const scan = (rel, source) => {
    const offenders = [];
    let offset = 0;
    for (const line of source.split("\n")) {
      const t = line.trim();
      if (!(t.startsWith("//") || t.startsWith("*") || t.startsWith("import"))) {
        LAUNCH.lastIndex = 0;
        let m;
        while ((m = LAUNCH.exec(line))) {
          const before = line.slice(0, m.index);
          if (/function\s*$/.test(before) || /\.\s*$/.test(before)) continue;
          const call = source.slice(offset + m.index, offset + m.index + 600).split(/\)\s*;|\)\s*\n/)[0];
          const isolated = /isolation/.test(call) || /^\w+\s*\(\s*["'`]git["'`\s]/.test(call);
          const trusted = TRUSTED.some(([file, re]) => rel === file && re.test(line));
          if (!isolated && !trusted) offenders.push(`${rel}: ${t.slice(0, 120)}`);
        }
      }
      offset += line.length + 1;
    }
    return offenders;
  };
  const scripts = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "scripts");
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".mjs") ? [path.join(dir, e.name)] : []);
  const offenders = walk(scripts).flatMap((abs) => scan(path.relative(scripts, abs).split(path.sep).join("/"), fs.readFileSync(abs, "utf8")));
  assert.deepEqual(offenders, [], "classify these launches: pass `isolation`, or add the engine's own launch to TRUSTED with its reason");
  // …and the scan fails on the shape it exists to catch (no file is mutated).
  assert.equal(scan("lib/new.mjs", 'const r = spawnSync("npm", ["test"], { cwd });\n').length, 1);
  assert.equal(scan("lib/new.mjs", 'const r = runShellLineTreeKill(cmd, { cwd, isolation: { root } });\n').length, 0);
});

test("resolveEnvKeep: parses RECKON_ENV_KEEP comma list; garbled input never widens the strip (deny-by-default)", () => {
  assert.deepEqual([...resolveEnvKeep({ RECKON_ENV_KEEP: "A, B ,C" })].sort(), ["A", "B", "C"]);
  assert.equal(resolveEnvKeep({}).size, 0);
  // garbled / wildcard-looking values become literal names that match no real secret → secrets still stripped
  const base = { RECKON_API_KEY: "sk", GITHUB_TOKEN: "gh", PATH: "/b" };
  const garbled = sanitizeSubprocessEnv(base, resolveEnvKeep({ RECKON_ENV_KEEP: "*, , !!!" }));
  assert.equal(garbled.RECKON_API_KEY, undefined);
  assert.equal(garbled.GITHUB_TOKEN, undefined, "a junk keep-list keeps nothing — fails safe");
  assert.equal(garbled.PATH, "/b");
});

test("minimalExecEnv: strict allow-list for untrusted generated code — no secrets, no project vars", () => {
  const base = { PATH: "/usr/bin", RECKON_API_KEY: "sk-live", MY_PROJECT_VAR: "leaky", HOME: "/home/u", LANG: "C" };
  const out = minimalExecEnv("/nope", base, () => false); // no venv
  assert.equal(out.RECKON_API_KEY, undefined, "secret excluded");
  assert.equal(out.MY_PROJECT_VAR, undefined, "arbitrary project var excluded (allow-list, not deny-list)");
  assert.equal(out.PATH, "/usr/bin", "interpreter PATH kept");
  assert.equal(out.HOME, "/home/u");
  assert.equal(out.LANG, "C");
});

// FEEDBACK AH1: on Windows, runCommand must route through cmd.exe (shell:true), never
// through process.env.SHELL. Under Git Bash, SHELL points at bash.exe, which mangles the
// quoting/escaping of Windows-style path arguments (backslashes get stripped, e.g.
// "C:\Users\...\file.mjs" became "Users...file.mjs" and `node --check` reported
// "Cannot find module"). That silently broke verify-then-finish on the whole platform.
// These tests exercise the real binary; on POSIX they pass trivially.

test("runCommand: returns clean stdout/status for a successful command", () => {
  const r = runCommand("node", ["--version"]);
  assert.equal(r.error, null);
  assert.equal(r.status, 0);
  assert.match(r.stdout.trim(), /^v\d+\./);
});

test("runCommand: passes a Windows-style path argument without shell mangling (AH1)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ah1-"));
  const file = path.join(dir, "valid.mjs");
  fs.writeFileSync(file, "export const x = 1;\n");
  try {
    const r = runCommand("node", ["--check", file]);
    assert.equal(r.error, null);
    // Pre-fix on Windows: bash stripped the backslashes from `file`, so node could not
    // find the module and exited non-zero. cmd.exe preserves the path verbatim.
    assert.equal(r.status, 0, `node --check failed; stderr: ${r.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runCommand: an argument containing a space is quoted, not split (FEEDBACK CA)", () => {
  // CA: under shell:true we build the command line ourselves with shellArg + empty args (no DEP0190).
  // A path with a space must survive as ONE argument — `node --check "<dir with space>/valid.mjs"`.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ca fix-")); // note the space
  const file = path.join(dir, "valid.mjs");
  fs.writeFileSync(file, "export const x = 1;\n");
  try {
    const r = runCommand("node", ["--check", file]);
    assert.equal(r.error, null);
    assert.equal(r.status, 0, `node --check failed on a spaced path; stderr: ${r.stderr}`);
    // The reported args still reflect the original array (for display/formatCommandFailure).
    assert.deepEqual(r.args, ["--check", file]);
    if(process.platform==='win32') {
      const wrapper=path.join(dir,'check wrapper.cmd');
      fs.writeFileSync(wrapper,`@"${process.execPath}" --check "%~1"\r\n`);
      const batch=runCommand(wrapper,[file]);
      assert.equal(batch.error,null);assert.equal(batch.status,0,batch.stderr);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runCommandChecked: resolves for a successful command", () => {
  // TEST-3: this is result interpretation; real argv/spaced-path/batch behavior is checked above.
  const r = runCommandChecked("node", ["--version"], { spawnSyncImpl: () => ({ status: 0, stdout: Buffer.from("v24.0.0\n"), stderr: Buffer.alloc(0) }) });
  assert.match(r.stdout.trim(), /^v\d+\./);
});

test("binaryAvailable: detects an available binary on PATH", () => {
  const r = binaryAvailable("node", ["--version"], { spawnSyncImpl: () => ({ status: 0, stdout: Buffer.from("v24.0.0\n"), stderr: Buffer.alloc(0) }) });
  assert.equal(r.available, true);
  assert.match(r.detail, /^v\d+\./);
});

test("binaryAvailable: reports a missing binary as unavailable", () => {
  const r = binaryAvailable("definitely-not-a-real-binary-ah1", ["--version"], { spawnSyncImpl: () => ({ status: null, error: Object.assign(new Error("missing fixture binary"), { code: "ENOENT" }) }) });
  assert.equal(r.available, false);
});

// FEEDBACK EE2: a gate/agent test that hangs (infinite loop, wedged server) must be killed as a whole
// process TREE on timeout, not leak zombies and block the cycle. These exercise the real spawner.
test("runShellLineTreeKill: captures stdout and a 0 exit for a quick command", async () => {
  const node = JSON.stringify(process.execPath);
  // TEST-3: retains process-abort-cleanup's completed-child regression in this same successful round trip.
  const controller = new AbortController();
  const r = await runShellLineTreeKill(`${node} -e "process.stdout.write('hi-tree')"`, { timeout: 30_000, signal: controller.signal });
  assert.equal(r.status, 0);
  assert.equal(r.timedOut, false);
  assert.match(r.stdout, /hi-tree/);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0, "later abort must not retain the completed child's PID");
  controller.abort();
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("runShellLineTreeKill: a non-returning command times out and is killed (no hang)", async () => {
  const node = JSON.stringify(process.execPath);
  // a process that never exits on its own — must be force-killed by the timeout, not block forever.
  const r = await runShellLineTreeKill(`${node} -e "setInterval(() => {}, 1000)"`, { timeout: 600 });
  assert.equal(r.timedOut, true, "the watchdog fired");
  assert.notEqual(r.status, 0, "a timed-out run is a non-zero (failed) result");
});
