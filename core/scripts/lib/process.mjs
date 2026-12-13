// SPDX-License-Identifier: AGPL-3.0-or-later
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { resolveHostCommand } from "./command-runtime.mjs";
import { assertRunDeadline, remainingRunTime } from './run-deadline.mjs';
import { gitLaunchIsolation, isGitExecutable, planLaunch } from "./isolation.mjs";

// The engine's own git call, recognised by its executable (argv) or the first word of a shell line.
function engineGitIsolation(spec) {
  const cwd = spec.cwd ?? process.cwd();
  const env = spec.env ?? {};
  if (spec.shell) {
    const words = String(spec.file).trim().split(/\s+/).map((w) => w.replace(/^["']|["']$/g, ""));
    return isGitExecutable(words[0]) ? gitLaunchIsolation(words.slice(1), { cwd, env }) : null;
  }
  return isGitExecutable(spec.file) ? gitLaunchIsolation(spec.args ?? [], { cwd, env }) : null;
}

// ENG-36: a launch of project code carries `options.isolation` ({ root, write, env, scratch }); it is planned through
// the isolation backend or refused. A launch without it is the engine's own (process listing, the job worker) - except
// git, which runs programs a repository's config names and is contained whenever isolation is on.
// The mode is read from the engine's environment overlaid with `isolation.env` (the run's), never from the child's
// already-trimmed env: a launch that hands its child a minimal env must not thereby switch isolation off.
export function isolateLaunch(spec, options = {}) {
  const isolation = options.isolation ?? engineGitIsolation(spec);
  if (!isolation) return { spec };
  try {
    return { spec: planLaunch(spec, { ...isolation, env: { ...process.env, ...(isolation.env ?? {}) } }) };
  } catch (error) {
    if (error?.isolationRefused) return { refused: error.message };
    throw error;
  }
}

/** spawnSync("git", args, options) for the engine's direct git calls: contained while isolation is on. */
export function gitSpawnSync(args = [], options = {}, impl = spawnSync) {
  const planned = isolateLaunch({ file: "git", args, shell: false, cwd: options.cwd, env: options.env ?? process.env });
  if (planned.refused) {
    const empty = options.encoding ? "" : Buffer.alloc(0);
    return { status: 1, signal: null, stdout: empty, stderr: options.encoding ? planned.refused : Buffer.from(planned.refused), error: new Error(planned.refused), isolationRefused: true };
  }
  return impl(planned.spec.file, planned.spec.args, { ...options, cwd: planned.spec.cwd, env: planned.spec.env, shell: planned.spec.shell });
}

/** A spawnSync-shaped launcher for injected `run` seams (formatters, live diagnostics) that isolates every call. */
export function isolatedSpawnSync(isolation, impl = spawnSync) {
  return (file, args = [], options = {}) => {
    const planned = isolateLaunch({ file, args, shell: Boolean(options.shell), cwd: options.cwd ?? isolation.root, env: options.env ?? process.env }, { isolation });
    if (planned.refused) return { status: 1, signal: null, stdout: "", stderr: planned.refused, error: new Error(planned.refused), isolationRefused: true };
    return impl(planned.spec.file, planned.spec.args, { ...options, cwd: planned.spec.cwd, env: planned.spec.env, shell: planned.spec.shell });
  };
}

// Audit A06: every launch receives an actual OS timeout inside the shared deadline.
export function boundedProcessTimeout(requested, fallback = 30000, ownedCleanup = false) {
  // Cleanup is a trusted internal call, with its own small bound; it must still reap owned work after expiry.
  if (ownedCleanup) return Math.max(1, Math.min(Number.isFinite(requested) && requested > 0 ? requested : 5000, 5000));
  assertRunDeadline();
  const value = Number.isFinite(requested) && requested > 0 ? requested : fallback;
  return Math.max(1, Math.ceil(Math.min(value, 300000, remainingRunTime())));
}

// FEEDBACK (tester P0-CRIT-2 #3): the agent's `run_command` self-verification and the exit gate must use the
// SAME interpreter as the project, not a global one. A long-lived workspace had a global pytest (9.1.1) shadowing
// the venv's (7.4.4) on PATH, so the agent verified against a different pytest than the gate and saw a misleading
// result. If the workspace has a virtualenv, prepend its bin/Scripts dir to PATH so `python`/`pytest` resolve to
// the PROJECT interpreter. Returns the bin dir, or null when there is no venv (e.g. the SWE-bench Docker harness,
// where the testbed conda env is already first on PATH) — in which case the env is returned unchanged.
export function venvBinDir(workspaceRoot, existsImpl = fs.existsSync) {
  if (!workspaceRoot) return null;
  const isWin = process.platform === "win32";
  const sub = isWin ? "Scripts" : "bin";
  const pys = isWin ? ["python.exe", "python3.exe"] : ["python", "python3"];
  for (const name of [".venv", "venv", "env"]) {
    const bin = path.join(workspaceRoot, name, sub);
    try {
      if (pys.some((p) => existsImpl(path.join(bin, p)))) return bin;
    } catch {
      /* unreadable — skip */
    }
  }
  return null;
}

// FEEDBACK (audit P1 — secret exfil): the plugin uses RECKON_API_KEY IN-PROCESS (fetch) and never needs it in a
// child process. But every subprocess (run_command, the gate, and model-GENERATED metamorphic code) was handed the
// full `process.env`, so a prompt-injected `echo $RECKON_API_KEY` — or generated `os.environ['RECKON_API_KEY']`
// — could exfiltrate the key into stdout and back into the model context / logs. Strip secret-shaped vars from any
// subprocess env. High-signal name suffixes only (KEY / API_KEY / TOKEN / SECRET / PASSWORD / PASSPHRASE /
// CREDENTIAL) to avoid false-stripping ordinary build vars; a keep-list escape hatch (RECKON_ENV_KEEP) covers the
// rare gate that genuinely needs one.
// v3.159.1 (harness): `HIDDEN_GATE` is secret-shaped too — the held-out gate's second line, so that the
// unconditional strip below is not the only thing between the gate and a `run_command`'s `echo`.
const SECRET_ENV_RE = /(?:^|_)(?:API_?KEY|APIKEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|HIDDEN_GATE(?:_REVEAL)?)$/i;

// FEEDBACK (grok-build port — CWE-1188 "insecure default" audit): the RECKON_ENV_KEEP allowlist is an escape hatch
// for a gate that genuinely needs a secret-shaped build var — but it must NOT be able to re-expose the PLUGIN's OWN
// credentials, which the P1 secret-exfil fix strips precisely because in-process code holds them and no subprocess
// ever needs them. So these are stripped UNCONDITIONALLY, even if the keep-list names them — a config escape hatch
// cannot reopen the exact hole the security fix closed.
// v3.156.0: the held-out gate's command joins the plugin's own credentials here. It is a check the model must
// never see, and `echo $RECKON_HIDDEN_GATE` from a run_command is the one-line way to see it — the same hole,
// a different secret. Stripped unconditionally, keep-list or not.
const NEVER_KEEP_ENV = new Set(["RECKON_API_KEY", "RECKON_API_KEYS", "RECKON_JUDGE_API_KEY", "RECKON_REVIEW_API_KEY", "RECKON_DEBATE_JUDGE_API_KEY", "RECKON_TAVILY_KEY", "RECKON_KEENABLE_KEY", "KEENABLE_API_KEY", "RECKON_HIDDEN_GATE", "RECKON_HIDDEN_GATE_REVEAL"]);

export function isSecretEnvName(name) {
  if (!name) return false;
  if (String(name).toUpperCase() === "RECKON_API_KEYS") return true;
  return SECRET_ENV_RE.test(String(name));
}

export function resolveEnvKeep(env = process.env) {
  const raw = String(env?.RECKON_ENV_KEEP ?? "").trim();
  if (!raw) return new Set();
  return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}

// Copy of `env` with secret-shaped names removed (except any in `keep`). The returned object is always a fresh copy.
//
// v3.159.1 (harness, a security finding): the unconditional strip compared the CANONICAL spelling, and on
// Windows environment names are case-insensitive — Node reads `process.env.RECKON_HIDDEN_GATE` whatever case the
// operator set it in, so the gate ARMED for `reckon_hidden_gate` while the strip looked for one spelling and a
// real child printed the command. Measured end to end by the harness: B arms and C leaks for the same
// spelling. The same slip let a keep-list naming `reckon_api_key` reopen the plugin's own key. Both lookups are
// canonical now — the convention `minimalExecEnv` three functions down already used.
export function sanitizeSubprocessEnv(env = process.env, keep = null) {
  const keepSet = new Set([...(keep instanceof Set ? keep : Array.isArray(keep) ? keep : [])].map((k) => String(k).toUpperCase()));
  const out = {};
  for (const k of Object.keys(env)) {
    if (env[k] === undefined) continue;
    const canonical = k.toUpperCase();
    if (NEVER_KEEP_ENV.has(canonical)) continue;                // the plugin's own credentials never reach a subprocess
    if (isSecretEnvName(k) && !keepSet.has(canonical)) continue;
    out[k] = env[k];
  }
  return out;
}

// Strict allow-list env for executing UNTRUSTED, model-GENERATED code (metamorphic MPT). Generated code only needs
// to launch an interpreter and run a pure function — it has no business seeing project or secret env at all. Keep the
// bare minimum an interpreter needs to start (incl. the Windows essentials without which node/python won't spawn),
// plus the workspace venv on PATH so the generated code runs against the project interpreter.
const EXEC_ALLOW_ENV = new Set([
  "PATH", "HOME", "TEMP", "TMP", "TMPDIR", "PWD", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "VIRTUAL_ENV",
  "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"
]);

export function minimalExecEnv(workspaceRoot, baseEnv = process.env, existsImpl = fs.existsSync) {
  const out = {};
  for (const k of Object.keys(baseEnv)) {
    if (baseEnv[k] === undefined) continue;
    if (EXEC_ALLOW_ENV.has(k.toUpperCase())) out[k] = baseEnv[k];
  }
  const bin = venvBinDir(workspaceRoot, existsImpl);
  if (bin) {
    const sep = process.platform === "win32" ? ";" : ":";
    const cur = out.PATH ?? out.Path ?? "";
    out.PATH = cur ? `${bin}${sep}${cur}` : bin;
    out.VIRTUAL_ENV = path.dirname(bin);
  }
  return out;
}

// FEEDBACK (Cursor field report — account.aliyun.com kept opening on the operator's screen): the
// CUSTOMER's own code did it — an auth helper called `webbrowser.open(...)` whenever its API key was
// missing, and the gate loop re-ran the project's tests after every attempt, reopening the login page
// each time. A command-level guard cannot see an opener buried INSIDE `npm test`/`pytest`, but the
// `BROWSER` env convention can reach it: python's `webbrowser` module, CRA/Vite dev servers and the
// `open` ecosystem all honor it, and `BROWSER=none` makes them no-op without failing the suite. The
// category: a headless run must not reach the operator's screen through child processes. Skipped when
// the operator sanctioned outbound actions (RECKON_ALLOW_OUTBOUND=1 — same tier boundary as the
// command guard).
export function noBrowserEnv(baseEnv = process.env) {
  const allow = String(baseEnv?.RECKON_ALLOW_OUTBOUND ?? "").trim().toLowerCase();
  if (allow === "1" || allow === "true" || allow === "on") return { ...baseEnv };
  return { ...baseEnv, BROWSER: "none" };
}

export function venvAugmentedEnv(workspaceRoot, baseEnv = process.env, existsImpl = fs.existsSync) {
  const safe = noBrowserEnv(sanitizeSubprocessEnv(baseEnv, resolveEnvKeep(baseEnv))); // strip secrets + no browser windows
  const bin = venvBinDir(workspaceRoot, existsImpl);
  if (!bin) return safe;
  const sep = process.platform === "win32" ? ";" : ":";
  const cur = safe.PATH ?? safe.Path ?? "";
  if (cur.split(sep)[0] !== bin) safe.PATH = cur ? `${bin}${sep}${cur}` : bin; // don't double-prepend
  safe.VIRTUAL_ENV = path.dirname(bin);
  return safe;
}

// FEEDBACK (field, Java→Go migration): six identical `&&` failures across four runs — because the model could
// not read its own error. A Windows console emits the OEM code page (866 on a Russian install); we decoded
// every byte as UTF-8; PowerShell's "'&&' is not a valid statement separator in this version" arrived as
// `��ப�:1 ����:21`. The agent retried the same broken command until its budget ran out, and one of the
// casualties was a run's FINAL verification pass — which then still printed a green verdict.
//
// An unreadable error is worse than no error: it still looks like output, so nothing upstream treats it as
// missing. Decoding is now strict UTF-8 first (free, and right for every tool that emits UTF-8), then the
// console's own code page, then latin1 — which never throws and keeps the ASCII half of a message readable
// ("ParserError", the echoed command) even for a code page no decoder covers. The code page is probed lazily,
// so a run whose output is valid UTF-8 never pays for the probe.
const OEM_TO_LABEL = {
  866: "ibm866", // Cyrillic DOS — the one this was reported on
  1250: "windows-1250",
  1251: "windows-1251",
  1252: "windows-1252",
  1253: "windows-1253",
  1254: "windows-1254",
  1255: "windows-1255",
  1256: "windows-1256",
  1257: "windows-1257",
  1258: "windows-1258",
  932: "shift_jis",
  936: "gbk",
  949: "euc-kr",
  950: "big5",
  28591: "iso-8859-1"
};

// FEEDBACK (operator): "it would be useful to understand what encoding the shell works in, and what the
// commands emit, if you have to try changing it."
//
// The probe already read the code page — and threw the NUMBER away, keeping only a decoder. So the engine knew
// the answer to the first question anyone asks when output looks wrong, and no surface could state it. One
// record now carries the number, the label and the decoder together, which also means the run header and the
// decoder cannot disagree about what the console is: they read the same probe.
let consoleProbeCache; // undefined = not probed yet
const EMPTY_PROBE = { cp: null, label: null, decoder: null };

function consoleProbe() {
  if (consoleProbeCache !== undefined) return consoleProbeCache;
  consoleProbeCache = EMPTY_PROBE;
  if (process.platform !== "win32") return consoleProbeCache;
  try {
    // latin1 so the probe itself cannot hit the very problem it exists to solve.
    const out = spawnSync("chcp.com", [], { encoding: "latin1", windowsHide: true }).stdout ?? "";
    const cp = /(\d{3,5})/.exec(out)?.[1];
    if (cp) {
      // 65001 IS UTF-8 — named, so the header can say so, but it gets no decoder: the strict-UTF-8 pass
      // already handles it, and a second decoder for the same encoding is a second thing to keep in step.
      const label = cp === "65001" ? "utf-8" : OEM_TO_LABEL[cp] ?? null;
      consoleProbeCache = {
        cp: Number(cp),
        label,
        decoder: label && cp !== "65001" ? new TextDecoder(label) : null
      };
    }
  } catch {
    /* leave the empty record — latin1 still beats mojibake */
  }
  return consoleProbeCache;
}

function oemDecoder() {
  return consoleProbe().decoder;
}

/**
 * What the shell on the other end is speaking, or null when it cannot be said. On Windows that is the console
 * code page, probed once with `chcp.com`; elsewhere it is the locale's charset, which costs no subprocess.
 * `label` is null for a Windows code page we carry no decoder for — that case is the one worth printing,
 * because its output silently falls through to latin1.
 */
export function consoleEncoding(env = process.env, platform = process.platform) {
  if (platform === "win32") {
    const p = consoleProbe();
    return p.cp == null ? null : { source: "chcp", cp: p.cp, label: p.label };
  }
  const locale = String(env?.LC_ALL || env?.LC_CTYPE || env?.LANG || "").trim();
  const charset = /\.([A-Za-z0-9_-]+)/.exec(locale)?.[1] ?? null;
  return charset ? { source: "locale", cp: null, label: charset.toLowerCase(), locale } : null;
}

// Severity order for "how well did this decode": nothing said < it was UTF-8 < a code page stood in < latin1,
// the floor where ASCII is right and the rest is probably wrong.
const DECODE_RANK = { "utf-8": 1, latin1: 3 };
const rankOf = (outcome) => (outcome == null ? 0 : DECODE_RANK[outcome] ?? 2);

export function worstDecode(a, b) {
  return rankOf(a) >= rankOf(b) ? a : b;
}

/**
 * Decode, and say HOW. `decodedAs` is "utf-8", the code page's label, "latin1", or null when there was nothing
 * to decode — an empty buffer is not evidence of any encoding, and claiming one for it would put a false fact
 * in the log of every command that printed nothing.
 *
 * `oem` is injected so the code-page branch can be tested on a machine whose console is NOT that code page —
 * otherwise it is only exercised where the bug happens to reproduce, which is how a decoder ships untested.
 */
export function decodeConsoleDetailed(buf, oem = oemDecoder) {
  if (!Buffer.isBuffer(buf)) return { text: String(buf ?? ""), decodedAs: null };
  if (buf.length === 0) return { text: "", decodedAs: null };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), decodedAs: "utf-8" };
  } catch {
    const dec = typeof oem === "function" ? oem() : null;
    if (dec) {
      try {
        return { text: dec.decode(buf), decodedAs: dec.encoding || "the console code page" };
      } catch {
        /* fall through to latin1 */
      }
    }
    return { text: buf.toString("latin1"), decodedAs: "latin1" };
  }
}

export function decodeConsole(buf, oem = oemDecoder) {
  return decodeConsoleDetailed(buf, oem).text;
}

/**
 * What to say about a command whose output was not UTF-8 — and nothing at all when it was, which is the
 * common case and pays nothing. The remedy is platform-correct and, on Windows, states the trap that makes
 * the obvious version of it useless: every run_command gets its OWN shell, so a `chcp` run as a separate
 * command changes the code page of a process that has already exited.
 */
export function consoleDecodeNote(decodedAs, { platform = process.platform, encoding = null } = {}) {
  if (!decodedAs || decodedAs === "utf-8") return "";
  const enc = encoding ?? consoleEncoding(process.env, platform);
  const where = enc?.cp != null ? `console code page ${enc.cp}` : enc?.label ? `locale charset ${enc.label}` : "this shell";
  const remedy =
    platform === "win32"
      ? "To read it as UTF-8, put `chcp 65001 && ` in front of the SAME command line — each run_command gets a " +
        "fresh shell, so running `chcp` on its own changes a process that has already exited."
      : "To read it as UTF-8, prefix the SAME command line with `LC_ALL=C.UTF-8 ` (and `PYTHONIOENCODING=utf-8 ` " +
        "for a Python tool) — each run_command gets a fresh shell, so exporting it separately does not carry over.";
  if (decodedAs === "latin1") {
    return (
      `ENCODING: this output is NOT UTF-8, and no decoder matched the ${where}, so it was read as latin1 — the ` +
      `ASCII in it is correct and anything non-ASCII is probably WRONG. Do not retry the command because the ` +
      `text looks garbled; the command ran. ${remedy}`
    );
  }
  return (
    `ENCODING: this output is not UTF-8 — it was decoded as ${decodedAs} (the ${where}), so it is readable, but ` +
    `the tool is not speaking UTF-8. If a character still looks wrong: ${remedy}`
  );
}

// FEEDBACK EE2 (medical rollback): a runaway agent/gate test (an infinite loop, a wedged server) HUNG the
// whole `--until-all` cycle and left dozens of orphaned `node --test` processes. Root cause: `spawnSync`'s
// `timeout` kills only the DIRECT child (the shell), not its grandchildren — so the `node --test` workers
// keep running (zombies) AND hold the stdout pipe open, so the parent blocks past the timeout. The fix is a
// real process-TREE kill on timeout. This async runner spawns the command and, on timeout or output
// overflow, kills the whole tree: on Windows via `taskkill /F /T /PID` (kills the PID and its descendants),
// on POSIX by spawning `detached` (own process group) and killing the group with `process.kill(-pid)`. A
// timed-out run resolves with `timedOut: true` and a non-zero status, so the caller treats it as a FAILURE
// with a clear "timed out" signal rather than a silent hang. Returns
// { commandLine, status, signal, stdout, stderr, error, timedOut }.
export function runShellLineTreeKill(commandLine, options = {}) {
  options.signal?.throwIfAborted();
  const boundedTimeout = boundedProcessTimeout(options.timeout, 300000);
  return new Promise((resolve) => {
    const requestedCommandLine = String(commandLine);
    const resolved = resolveHostCommand(requestedCommandLine, options);
    if(resolved.runtimeError){resolve({commandLine:requestedCommandLine,status:1,signal:null,stdout:'',stderr:resolved.runtimeError,error:new Error(resolved.runtimeError),runtimeBlocked:true,timedOut:false});return;}
    const cmd = resolved.commandLine;
    const isWin = process.platform === "win32";
    const maxBuffer = Number.isFinite(options.maxBuffer) ? options.maxBuffer : 10 * 1024 * 1024;
    const timeout = boundedTimeout;

    const planned = isolateLaunch({ file: cmd, args: [], shell: true, cwd: options.cwd, env: options.env }, options);
    if (planned.refused) {
      resolve({ commandLine: cmd, status: 1, signal: null, stdout: "", stderr: planned.refused, error: new Error(planned.refused), isolationRefused: true, timedOut: false });
      return;
    }
    let child;
    try {
      child = spawn(planned.spec.file, planned.spec.args, {
        cwd: planned.spec.cwd,
        env: planned.spec.env,
        shell: planned.spec.shell,
        windowsHide: true,
        detached: !isWin // POSIX: lead a new process group so we can kill the whole tree at once
      });
    } catch (error) {
      resolve({ commandLine: cmd, status: 1, signal: null, stdout: "", stderr: "", error, timedOut: false });
      return;
    }

    // Chunks, not strings: decoding per chunk splits a multi-byte character across a pipe boundary and
    // corrupts it even when the encoding is right. Concatenate first, decode once.
    const outChunks = [];
    const errChunks = [];
    let bytes = 0;
    let timedOut = false;
    let overflowed = false;
    let settled = false;

    const treeKill = () => {
      const pid = child.pid;
      if (!pid) return;
      try {
        if (isWin) {
          const cleanup = spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true, timeout: 5000, killSignal: 'SIGKILL' });
          if (cleanup.error) child.kill('SIGKILL');
        } else {
          process.kill(-pid, "SIGKILL"); // negative pid -> the whole process group
        }
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
    };

    const collect = (which) => (buf) => {
      (which === "out" ? outChunks : errChunks).push(buf);
      bytes += buf.length;
      if (!overflowed && bytes > maxBuffer) {
        overflowed = true;
        treeKill();
      }
    };
    child.stdout?.on("data", collect("out"));
    child.stderr?.on("data", collect("err"));

    let timer = null;
    if (timeout > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        treeKill();
      }, timeout);
      timer.unref?.();
    }

    // ENG-4 (worktree-setup): an optional AbortSignal cancels the run the same way a timeout does - the child's OWN
    // tree, by its pid, never a process name. The listener lives exactly as long as the child.
    let aborted = false;
    const abortSignal = options.signal;
    const onAbort = () => {
      aborted = true;
      treeKill();
    };
    if (abortSignal) {
      if (abortSignal.aborted) onAbort();
      else abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    const settle = (status, signal, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      // ENG-4 lead audit: `signal` here is the process exit signal; remove the listener from the caller's AbortSignal.
      // Otherwise a later abort retains the old child/PID after its successful completion.
      abortSignal?.removeEventListener?.("abort", onAbort);
      const out = decodeConsoleDetailed(Buffer.concat(outChunks));
      const err = decodeConsoleDetailed(Buffer.concat(errChunks));
      resolve({
        commandLine: cmd,
        requestedCommandLine,
        commandResolution: resolved.resolution,
        runtimeReceipt: resolved.runtimeReceipt,
        status: status ?? (error || signal ? 1 : 0),
        signal: signal ?? null,
        stdout: out.text,
        stderr: err.text,
        // The caller gets the worse of the two streams: a clean stdout beside a latin1-floored stderr is
        // exactly the case that must be reported, and reporting only stdout would hide it.
        encoding: worstDecode(out.decodedAs, err.decodedAs),
        error: error ?? null,
        timedOut,
        aborted
      });
    };

    child.on("error", (error) => settle(1, null, error));
    child.on("close", (code, signal) => settle(code, signal, null));
  });
}

// Quote a shell argument whenever a shell could interpret it.
//
// FEEDBACK (field, Cursor): this used to quote only values containing WHITESPACE, and said so in its own
// comment — "our args never carry quotes/`$`, so this is safe for both cmd.exe and /bin/sh". That was an
// assumption about all present and future callers with nothing enforcing it, and v3.112.0 broke it by adding
// the git pathspec `:(exclude).reckon` to every review: parentheses are syntax in more than one Windows
// shell, and the operator's background review job exited 1. The rule is now a property of the VALUE rather
// than a promise about callers: anything outside a conservative safe set is quoted. Bare values stay bare so
// the command lines an operator reads in a job log still look like commands.
const SHELL_SAFE = /^[A-Za-z0-9_.:@=+~,/\\-]+$/;
export function shellArg(value) {
  const s = String(value);
  return SHELL_SAFE.test(s) ? s : `"${s}"`;
}

// v3.195.0 (field): every Git probe used to create cmd.exe on Windows, even for native executables.
// Resolve executable argv directly; only actual .cmd/.bat wrappers retain the existing shell quoting path.
export function commandInvocation(command, args = [], { platform = process.platform, env = process.env, cwd = process.cwd(), isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } } } = {}) {
  let executable = String(command);
  if (platform !== "win32") return { command: executable, args, shell: false };
  const windowsPath = path.win32;
  if (!windowsPath.extname(executable)) {
    const variable = name => Object.entries(env ?? {}).find(([key]) => key.toUpperCase() === name)?.[1];
    const dirs = /[\\/]/.test(executable) ? [cwd] : [cwd, ...String(variable("PATH") ?? "").split(";")];
    const extensions = String(variable("PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(ext => /^\.(?:exe|com|cmd|bat)$/i.test(ext));
    outer: for (const dir of dirs) {
      if (!dir) continue;
      const base = windowsPath.resolve(cwd, dir.replace(/^"|"$/g, ""), executable);
      for (const suffix of ["", ...extensions]) if (isFile(base + suffix)) { executable = base + suffix; break outer; }
    }
  }
  const shell = /\.(?:cmd|bat)$/i.test(executable);
  return { command: shell ? [executable, ...args].map(shellArg).join(" ") : executable, args: shell ? [] : args, shell };
}

export function runCommand(command, args = [], options = {}) {
  options.signal?.throwIfAborted();
  const timeout = boundedProcessTimeout(options.timeout, 30000, options.ownedCleanup === true);
  // FEEDBACK AH1: on Windows run through cmd.exe (shell:true resolves via ComSpec) so .cmd/.bat
  // wrappers (codegraph, npm) still work. Never use process.env.SHELL: under Git Bash it points at
  // bash.exe, which mangles the quoting of Windows paths with spaces and breaks the command.
  // FEEDBACK CA: Node v26 deprecates an args ARRAY together with shell:true (DEP0190 — args are
  // concatenated unescaped). So under shell:true, build the command line ourselves with shellArg and
  // pass an EMPTY args array (the pattern mcp.mjs/agent.mjs already use). On POSIX keep shell:false
  // with the args array — no shell, no DEP0190.
  const resolved = resolveHostCommand(String(command), options);
  if(resolved.runtimeError)return {command,args,status:1,stdout:'',stderr:resolved.runtimeError,error:new Error(resolved.runtimeError),runtimeBlocked:true};
  const executable = resolved.executable ?? command;
  const invocation = commandInvocation(executable, args, options);
  const planned = isolateLaunch({ file: invocation.command, args: invocation.args, shell: invocation.shell, cwd: options.cwd, env: options.env }, options);
  if (planned.refused) return { command, args, status: 1, stdout: "", stderr: planned.refused, error: new Error(planned.refused), isolationRefused: true };
  // No `encoding` — take Buffers and run them through decodeConsole (see above); "utf8" here is what turned
  // a Windows shell's own parse error into mojibake.
  const result = (options.spawnSyncImpl ?? spawnSync)(planned.spec.file, planned.spec.args, {
    cwd: planned.spec.cwd,
    env: planned.spec.env,
    input: options.input,
    maxBuffer: options.maxBuffer,
    stdio: options.stdio ?? "pipe",
    shell: planned.spec.shell,
    windowsHide: true,
    timeout,
    killSignal: options.killSignal ?? 'SIGKILL'
  });

  const out = decodeConsoleDetailed(result.stdout);
  const err = decodeConsoleDetailed(result.stderr);
  return {
    command,
    args,
    runtimeReceipt: resolved.runtimeReceipt,
    ...(resolved.resolution ? { executedCommand: [executable, ...args].map(shellArg).join(" ") } : {}),
    status: result.status ?? (result.error || result.signal ? 1 : 0),
    signal: result.signal ?? null,
    stdout: out.text,
    stderr: err.text,
    encoding: worstDecode(out.decodedAs, err.decodedAs),
    error: result.error ?? null
  };
}

// loops! exit gate: run an arbitrary user-provided command LINE (e.g. "npm test", "node --test") and
// capture its exit code + output. Unlike runCommand (an argv for a KNOWN binary), the gate command is a
// free-form string, so it always goes through the platform shell. The args array is empty, so the DEP0190
// args+shell deprecation does not apply. A spawn error (missing binary, timeout) maps to a non-zero status
// so the gate is treated as failing.
export function runShellLine(commandLine, options = {}) {
  options.signal?.throwIfAborted();
  const timeout = boundedProcessTimeout(options.timeout, 300000);
  const resolved = resolveHostCommand(String(commandLine), options);
  if(resolved.runtimeError)return {commandLine,status:1,stdout:'',stderr:resolved.runtimeError,error:new Error(resolved.runtimeError),runtimeBlocked:true};
  const planned = isolateLaunch({ file: resolved.commandLine, args: [], shell: true, cwd: options.cwd, env: options.env }, options);
  if (planned.refused) return { commandLine, status: 1, stdout: "", stderr: planned.refused, error: new Error(planned.refused), isolationRefused: true };
  const result = spawnSync(planned.spec.file, planned.spec.args, {
    cwd: planned.spec.cwd,
    env: planned.spec.env,
    timeout,
    killSignal: options.killSignal ?? 'SIGKILL',
    maxBuffer: options.maxBuffer ?? 10 * 1024 * 1024,
    stdio: "pipe",
    shell: planned.spec.shell,
    windowsHide: true
  });
  const status = result.status ?? (result.error || result.signal ? 1 : 0);
  const out = decodeConsoleDetailed(result.stdout);
  const err = decodeConsoleDetailed(result.stderr);
  return {
    commandLine: resolved.commandLine,
    requestedCommandLine: String(commandLine),
    commandResolution: resolved.resolution,
    runtimeReceipt: resolved.runtimeReceipt,
    status,
    signal: result.signal ?? null,
    stdout: out.text,
    stderr: err.text,
    encoding: worstDecode(out.decodedAs, err.decodedAs),
    error: result.error ?? null
  };
}

export function runCommandChecked(command, args = [], options = {}) {
  const result = runCommand(command, args, options);
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(formatCommandFailure(result));
  }
  return result;
}

export function binaryAvailable(command, versionArgs = ["--version"], options = {}) {
  const result = runCommand(command, versionArgs, options);
  if (result.error && /** @type {NodeJS.ErrnoException} */ (result.error).code === "ENOENT") {
    return { available: false, detail: "not found" };
  }
  if (result.error) {
    return { available: false, detail: result.error.message };
  }
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.status}`;
    return { available: false, detail };
  }
  return { available: true, detail: result.stdout.trim() || result.stderr.trim() || "ok" };
}

function looksLikeMissingProcessMessage(text) {
  return /not found|no running instance|cannot find|does not exist|no such process/i.test(text);
}

export function terminateProcessTree(pid, options = {}) {
  if (!Number.isFinite(pid)) {
    return { attempted: false, delivered: false, method: null };
  }

  const platform = options.platform ?? process.platform;
  const runCommandImpl = options.runCommandImpl ?? runCommand;
  const killImpl = options.killImpl ?? process.kill.bind(process);

  if (platform === "win32") {
    const result = runCommandImpl("taskkill", ["/PID", String(pid), "/T", "/F"], {
      cwd: options.cwd,
      env: options.env
    });

    if (!result.error && result.status === 0) {
      return { attempted: true, delivered: true, method: "taskkill", result };
    }

    const combinedOutput = `${result.stderr}\n${result.stdout}`.trim();
    if (!result.error && looksLikeMissingProcessMessage(combinedOutput)) {
      return { attempted: true, delivered: false, method: "taskkill", result };
    }

    if (result.error?.code === "ENOENT") {
      try {
        killImpl(pid);
        return { attempted: true, delivered: true, method: "kill" };
      } catch (error) {
        if (error?.code === "ESRCH") {
          return { attempted: true, delivered: false, method: "kill" };
        }
        throw error;
      }
    }

    if (result.error) {
      throw result.error;
    }

    throw new Error(formatCommandFailure(result));
  }

  try {
    killImpl(-pid, "SIGTERM");
    return { attempted: true, delivered: true, method: "process-group" };
  } catch {
    // ENG-23/server smoke: ESRCH for -pid only means no group with that ID.
    // A non-detached owned child can still be alive; try its exact PID as well.
    try {
      killImpl(pid, "SIGTERM");
      return { attempted: true, delivered: true, method: "process" };
    } catch (innerError) {
      if (innerError?.code === "ESRCH") {
        return { attempted: true, delivered: false, method: "process" };
      }
      throw innerError;
    }
  }
}

export function formatCommandFailure(result) {
  const parts = [`${result.command} ${result.args.join(" ")}`.trim()];
  if (result.signal) {
    parts.push(`signal=${result.signal}`);
  } else {
    parts.push(`exit=${result.status}`);
  }
  const stderr = (result.stderr || "").trim();
  const stdout = (result.stdout || "").trim();
  if (stderr) {
    parts.push(stderr);
  } else if (stdout) {
    parts.push(stdout);
  }
  return parts.join(": ");
}
