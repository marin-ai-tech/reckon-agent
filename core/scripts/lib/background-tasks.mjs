// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM coddy-agent 1.1 (MIT) — background tasks, and the rule that matters: a foreground command that
// outlives its timeout is ADOPTED, not killed. Theirs: "Command still running after 30s. It was NOT cancelled:
// it now runs as background task <id> … Do NOT run this command again with a larger timeout_seconds: it is
// already running." With `background_output` (a sanitized tail, readable while it runs), `background_wait`
// (blocks up to 300 s), `background_stop`, and a reap of everything the session spawned.
//
// Why this engine needs it, measured: `run_command` was `spawnSync`-shaped — default 60 s, a hard maximum of
// 300 s, the whole process tree killed at the limit (FEEDBACK EE2.2, and rightly: the zombies were real). A
// gate step's timeout is configurable. So a suite that takes six minutes could prove the run at the gate and
// could never be run by the model — it ran a subset, and the verification it reported was narrower than the
// one the gate did. Adoption keeps EE2.2's answer: nothing the pool can see outlives the run (reap at the end,
// and a hard cap while it runs), and the only thing that changed is WHEN a long command is killed — at the
// run's end or the cap, not at the model's guess.
//
// v3.167.1 — "nothing outlives the run", re-measured by the harness against the OS: an adopted command, an
// adopted parent with a running grandchild and the hard cap were all dead after the reap; a DAEMONIZER — a
// command that spawns a detached grandchild and exits 0 — was not. Its task was `exited`, `reapAll` skipped it by
// construction, and the claim had been stated without that exception. Not new to adoption (a daemonizing
// run_command always left its daemon), and the commonest daemonizer there is: a model starting a dev server to
// test against. So the claim is scoped to what the pool can see, and what it can see got wider — see
// `reapLeftBehind`: every process whose parent was one of the run's shells (Windows keeps the parent's pid on
// the child after the parent dies) and that was created while that shell lived is killed with its tree at the
// end of the run — `start /b node server.js`, `Start-Process`, a shell that `&`-ed a server and holds its pipe.
// What it cannot see is named, not hidden: a grandchild whose own parent has exited (a double fork, node → node)
// hangs off a pid the pool never had — the shape the harness measured — and stays open. On POSIX the run's
// shells are session leaders whose groups outlive them, so a member is found by pgid; it is REPORTED and not
// killed there: the leader that anchored the group id is gone, and a reused id could be another's.
//
// Output is a bounded window (the last 256 KiB per stream, as theirs), chunks kept as bytes and decoded once,
// so a multi-byte character split across a pipe boundary is never corrupted (the process.mjs rule).
import { spawn, spawnSync } from "node:child_process";
import process from "node:process";

import { decodeConsoleDetailed, isolateLaunch, worstDecode } from "./process.mjs";
import { createHash } from "node:crypto";
import { redactSecrets } from "./redact.mjs";

export const BACKGROUND_MAX_MS_ENV = "RECKON_BACKGROUND_MAX_MS";
const DEFAULT_HARD_CAP_MS = 60 * 60 * 1000; // theirs: 3600 s
const OUTPUT_WINDOW_BYTES = 256 * 1024; // theirs: output_buffer_bytes 262144
export const WAIT_MAX_MS = 300_000; // theirs: background_wait caps at 300 s
export const WAIT_DEFAULT_MS = 60_000;

export function resolveBackgroundHardCapMs(env = process.env) {
  const raw = Number(env?.[BACKGROUND_MAX_MS_ENV]);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_HARD_CAP_MS;
  return Math.max(10_000, Math.min(raw, 24 * 60 * 60 * 1000));
}

function treeKill(child) {
  const pid = child?.pid;
  if (!pid) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true });
    else process.kill(-pid, "SIGKILL"); // detached on POSIX: the negative pid is the whole group
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

// --- the process table, for what a command left behind (v3.167.1) ----------------------------------------------
// `[{ pid, ppid, pgid, createdAt (ms epoch, or null when the host does not say), name, commandLine }]`, or null
// when the host cannot list its processes — undecidable is not evidence, and the caller says the scan did not run.
function parseWin32Rows(text) {
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^(\d+)\|(\d+)\|(\d+)\|([^|]*)\|(.*)$/.exec(line.trim());
    if (!m) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: null, createdAt: Number(m[3]) > 0 ? Number(m[3]) : null, name: m[4], commandLine: m[5] });
  }
  return out;
}

function listProcessesWin32() {
  // PowerShell first (present on every supported Windows); wmic when it is not, while it still ships.
  const script =
    "Get-CimInstance Win32_Process | ForEach-Object { $c = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }; " +
    "'{0}|{1}|{2}|{3}|{4}' -f $_.ProcessId, $_.ParentProcessId, $c, $_.Name, $_.CommandLine }";
  try {
    const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      encoding: "utf8", windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024 * 1024
    });
    if (r.status === 0 && r.stdout) {
      const rows = parseWin32Rows(r.stdout);
      if (rows.length > 0) return rows;
    }
  } catch {
    /* fall through to wmic */
  }
  try {
    const r = spawnSync("wmic", ["process", "get", "ProcessId,ParentProcessId,CreationDate,Name,CommandLine", "/format:csv"], {
      encoding: "utf8", windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024 * 1024
    });
    if (r.status !== 0 || !r.stdout) return null;
    // CSV columns (alphabetical): Node,CommandLine,CreationDate,Name,ParentProcessId,ProcessId — the command line
    // may carry commas and is not quoted, so the fixed fields are read from the right.
    const out = [];
    for (const line of r.stdout.split(/\r?\n/)) {
      const cells = line.trim().split(",");
      if (cells.length < 6 || cells[0] === "Node") continue;
      const [pidText, ppidText, name, created] = [cells.at(-1), cells.at(-2), cells.at(-3), cells.at(-4)];
      const pid = Number(pidText);
      const ppid = Number(ppidText);
      if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
      const d = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(created ?? "");
      const createdAt = d ? new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(d[4]), Number(d[5]), Number(d[6])).getTime() : null;
      out.push({ pid, ppid, pgid: null, createdAt, name: name ?? "", commandLine: cells.slice(1, -4).join(",") });
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/** `[[dd-]hh:]mm:ss` (ps etime) → milliseconds, or null. */
export function parseElapsed(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(String(text ?? "").trim());
  if (!m) return null;
  const [, days, hours, minutes, seconds] = m;
  return (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

function listProcessesPosix(now) {
  try {
    const r = spawnSync("ps", ["-A", "-o", "pid=,pgid=,etime=,args="], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout) return null;
    const out = [];
    for (const line of r.stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
      if (!m) continue;
      const elapsed = parseElapsed(m[3]);
      out.push({ pid: Number(m[1]), ppid: null, pgid: Number(m[2]), createdAt: elapsed === null ? null : now - elapsed, name: (m[4] ?? "").split(/\s+/)[0] ?? "", commandLine: m[4] ?? "" });
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function listProcesses(now = Date.now()) {
  return process.platform === "win32" ? listProcessesWin32() : listProcessesPosix(now);
}

/**
 * The processes the run's shells left behind: each was a direct child of one of them (Windows: ParentProcessId,
 * kept after the parent dies; POSIX: the shell's process group, which outlives its leader) and was created
 * while that shell lived. `spawned` is the pool's ledger `[{ id, pid, label, startedAt, endedAt }]`. Pure, so the
 * filter is pinned without a process table: `slackMs` is the clock tolerance between two clocks.
 */
export function findLeftBehind(spawned, procs, { now = Date.now(), platform = process.platform, slackMs = 2_000 } = {}) {
  const found = [];
  const seen = new Set();
  for (const s of spawned ?? []) {
    if (!s?.pid) continue;
    const from = s.startedAt - slackMs;
    const to = (s.endedAt ?? now) + slackMs;
    for (const p of procs ?? []) {
      if (p.pid === s.pid || seen.has(p.pid)) continue;
      const belongs = platform === "win32" ? p.ppid === s.pid : p.pgid === s.pid;
      if (!belongs) continue;
      if (p.createdAt !== null && p.createdAt !== undefined && (p.createdAt < from || p.createdAt > to)) continue;
      seen.add(p.pid);
      found.push({ pid: p.pid, name: p.name, commandLine: p.commandLine, taskId: s.id, label: s.label });
    }
  }
  return found;
}

/** A sliding byte window over a stream: keeps the newest OUTPUT_WINDOW_BYTES, counts everything. */
class Window {
  constructor(limit = OUTPUT_WINDOW_BYTES) {
    this.limit = limit;
    this.chunks = [];
    this.bytes = 0;
    this.total = 0;
    this.dropped = 0;
  }
  push(buf) {
    this.chunks.push(buf);
    this.bytes += buf.length;
    this.total += buf.length;
    while (this.bytes > this.limit && this.chunks.length > 1) {
      const gone = this.chunks.shift();
      this.bytes -= gone.length;
      this.dropped += gone.length;
    }
    if (this.bytes > this.limit) {
      const excess = this.bytes - this.limit;
      this.chunks[0] = this.chunks[0].subarray(excess);
      this.bytes -= excess;
      this.dropped += excess;
    }
  }
  decode() {
    return decodeConsoleDetailed(Buffer.concat(this.chunks));
  }
  readFrom(offset, maxBytes = 6000) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > this.total) return { error: "invalid-output-cursor" };
    const truncated = offset < this.dropped;
    let begin = Math.max(offset, this.dropped);
    const retained = Buffer.concat(this.chunks);
    if (truncated) {
      while (begin < this.total && (retained[begin - this.dropped] & 0xc0) === 0x80) begin += 1;
    }
    let bytes = retained.subarray(begin - this.dropped, begin - this.dropped + maxBytes);
    // Keep a partial UTF-8 code point for the next read. Every returned cursor is a safe boundary.
    let complete = bytes.length;
    if (complete) {
      let lead = complete - 1;
      while (lead >= 0 && complete - lead <= 4 && (bytes[lead] & 0xc0) === 0x80) lead -= 1;
      if (lead >= 0 && complete - lead <= 4) {
        const byte = bytes[lead];
        const width = byte >= 0xf0 && byte <= 0xf4 ? 4 : byte >= 0xe0 && byte <= 0xef ? 3 : byte >= 0xc2 && byte <= 0xdf ? 2 : 1;
        if (width > complete - lead) complete = lead;
      }
    }
    bytes = bytes.subarray(0, complete);
    const decoded = decodeConsoleDetailed(bytes);
    return { text: decoded.text, cursor: begin + complete, droppedBefore: this.dropped, truncated, encoding: decoded.decodedAs };
  }
}

function scopeDigest(scope) {
  if (!scope || typeof scope !== "object") return null;
  const sorted = Object.fromEntries(Object.entries(scope).sort(([a], [b]) => a.localeCompare(b)));
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

let nextId = 1;
const livePools = new Set();
// Belt and braces beside the run's own reap: if the process goes down with tasks still running, they go too.
// A synchronous kill is all an `exit` handler may do, and taskkill / process.kill are synchronous.
process.on("exit", () => {
  for (const pool of livePools) pool.reapAll({ silent: true });
});

/**
 * One pool per run. `start` launches a task; `runForeground` launches one and waits up to `timeoutMs`, and on
 * the timeout ADOPTS it (the child keeps running, the caller gets what was captured so far and the task id).
 */
export class BackgroundPool {
  constructor({ env = process.env, cwd = process.cwd(), scope = null, hardCapMs = null, onEvent = null, now = Date.now, listProcesses: lister = null, isolation = null } = {}) {
    this.env = env;
    this.isolation = isolation; // ENG-36: { root, write, env } - every task of this pool is project code
    this.cwd = cwd;
    this.scope = scopeDigest(scope ?? { cwd: String(cwd), env: scopeDigest(env) });
    this.hardCapMs = hardCapMs ?? resolveBackgroundHardCapMs(env);
    this.onEvent = onEvent;
    this.now = now;
    this.tasks = new Map();
    this.completed = new Map();
    // v3.167.1: every shell the pool ever spawned, kept after the task record is dropped — the left-behind scan
    // at the end of the run needs the pid and the lifetime of a foreground command that finished long ago.
    this.spawned = [];
    this.listProcesses = lister ?? ((now) => listProcesses(now));
    this.lastReap = null;
    livePools.add(this);
  }

  /** Launch `command` detached from the caller's wait. Returns the task record. */
  start(command, { cwd = this.cwd, env = this.env, label = null, maxBuffer = null } = {}) {
    const native = command && typeof command === "object" && !Array.isArray(command);
    if (native && (typeof command.file !== "string" || !command.file.trim() || !Array.isArray(command.args) || command.args.length > 64 || command.args.some((arg) => typeof arg !== "string" || arg.includes("\0") || arg.length > 8192))) {
      throw new TypeError("Explicit command requires a file and at most 64 literal string arguments");
    }
    if (native && process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command.file)) {
      throw new TypeError("Windows batch files require the existing shell command backend");
    }
    const backend = native ? "native-argv" : "platform-shell";
    const described = native ? [command.file, ...command.args].map((part) => JSON.stringify(part)).join(" ") : String(command);
    const id = `bg-${nextId++}`;
    const task = {
      id,
      command: described,
      backend,
      cwd: String(cwd),
      envIdentity: scopeDigest(env),
      scope: this.scope,
      argv: native ? [command.file, ...command.args] : null,
      label: label ?? described.slice(0, 80),
      startedAt: this.now(),
      endedAt: null,
      status: "running", // running | exited | stopped | timed-out
      exitCode: null,
      signal: null,
      adopted: false,
      lastOutputAt: this.now(),
      out: new Window(),
      err: new Window(),
      overflow: maxBuffer,
      child: null,
      done: null,
      error: null
    };
    let resolveDone;
    task.done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    const settle = (status, code, signal, error = null) => {
      if (task.status !== "running") return;
      task.status = status;
      task.exitCode = code ?? (error || signal ? 1 : 0);
      task.signal = signal ?? null;
      task.error = error;
      task.endedAt = this.now();
      if (task.capTimer) clearTimeout(task.capTimer);
      resolveDone(task);
    };
    const planned = isolateLaunch(native ? { file: command.file, args: command.args, shell: false, cwd, env } : { file: task.command, args: [], shell: true, cwd, env }, { isolation: this.isolation });
    if (planned.refused) {
      task.err.push(Buffer.from(planned.refused + "\n"));
      settle("exited", 1, null, new Error(planned.refused));
      this.tasks.set(id, task);
      return task;
    }
    let child;
    try {
      const launch = planned.spec;
      child = spawn(launch.file, launch.args, { cwd: launch.cwd, env: launch.env, shell: launch.shell, windowsHide: true, detached: process.platform !== "win32" });
    } catch (error) {
      task.child = null;
      settle("exited", 1, null, error);
      this.tasks.set(id, task);
      return task;
    }
    task.child = child;
    const ledger = { id, pid: child.pid ?? null, label: task.label, startedAt: task.startedAt, endedAt: null };
    this.spawned.push(ledger);
    task.done.then(() => {
      ledger.endedAt = task.endedAt ?? this.now();
    });
    const collect = (window) => (buf) => {
      window.push(buf);
      task.lastOutputAt = this.now();
      // A FOREGROUND overflow (maxBuffer) kills, as the tree-kill runner always did; a background task only slides.
      if (task.overflow && !task.adopted && task.out.total + task.err.total > task.overflow) {
        task.overflowed = true;
        treeKill(child);
      }
    };
    child.stdout?.on("data", collect(task.out));
    child.stderr?.on("data", collect(task.err));
    child.on("error", (error) => settle("exited", 1, null, error));
    child.on("close", (code, signal) => settle(task.stopRequested ? "stopped" : task.capHit ? "timed-out" : "exited", code, signal));
    task.capTimer = setTimeout(() => {
      if (task.status !== "running") return;
      task.capHit = true;
      treeKill(child);
      this.onEvent?.(`Background task ${id} hit the hard cap (${Math.round(this.hardCapMs / 1000)} s) and was killed: ${task.label}`);
    }, this.hardCapMs);
    task.capTimer.unref?.();
    this.tasks.set(id, task);
    return task;
  }

  /**
   * Run `command` and wait up to `timeoutMs`. Resolves with the runner's shape — { commandLine, status, signal,
   * stdout, stderr, encoding, error, timedOut } — plus `adopted` and `taskId` when the timeout passed and the
   * command was handed to the pool instead of killed.
   */
  async runForeground(command, { cwd, env, timeoutMs, maxBuffer = 8 * 1024 * 1024 } = {}) {
    const task = this.start(command, { cwd, env, maxBuffer });
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
    let timer = null;
    const expired = new Promise((resolve) => {
      if (timeout > 0) {
        timer = setTimeout(() => resolve("timeout"), timeout);
        timer.unref?.();
      }
    });
    const outcome = await Promise.race([task.done.then(() => "done"), expired]);
    if (timer) clearTimeout(timer);
    if (outcome === "done") {
      this.tasks.delete(task.id); // a foreground command that finished leaves nothing behind
      this.completed.set(task.id, task);
      while (this.completed.size > 16) this.completed.delete(this.completed.keys().next().value);
      return { ...snapshot(task), adopted: false, taskId: null, sessionId: task.id, backend: task.backend, timedOut: task.overflowed ? true : false, overflowed: Boolean(task.overflowed) };
    }
    task.adopted = true;
    task.adoptedAt = this.now();
    this.onEvent?.(`Command still running after ${Math.round(timeout / 1000)} s — adopted as background task ${task.id}: ${task.label}`);
    return { ...snapshot(task), adopted: true, taskId: task.id, sessionId: task.id, backend: task.backend, timedOut: false, overflowed: false };
  }

  get(id) {
    const key = String(id ?? "");
    return this.tasks.get(key) ?? this.completed.get(key) ?? null;
  }
  /** An owned command's immutable launch identity plus its latest terminal state. No process is started by a read. */
  receipt(id, scope) {
    const task = this.get(id);
    if (!task) return null;
    if (scopeDigest(scope) !== task.scope) return { error: "session-scope-mismatch" };
    return {
      sessionId: task.id,
      backend: task.backend,
      requestedCommand: redactSecrets(task.requestedCommand ?? task.command, this.env),
      executedCommand: redactSecrets(task.command, this.env),
      argv: task.argv?.map((arg) => redactSecrets(arg, this.env)) ?? null,
      cwd: task.cwd,
      envIdentity: task.envIdentity,
      status: task.status,
      exitCode: task.exitCode,
      signal: task.signal,
      startedAt: task.startedAt,
      endedAt: task.endedAt,
      outputBytes: { stdout: task.out.total, stderr: task.err.total }
    };
  }
  /** Byte cursors are stable across reads; dropped output is marked rather than silently replayed as complete. */
  readSession(id, { scope, cursor = { stdout: 0, stderr: 0 } } = {}) {
    const task = this.get(id);
    if (!task) return { error: "unknown-session" };
    if (scopeDigest(scope) !== task.scope) return { error: "session-scope-mismatch" };
    if (!cursor || typeof cursor !== "object") return { error: "invalid-output-cursor" };
    const stdout = task.out.readFrom(cursor.stdout ?? 0, 6000);
    const stderr = task.err.readFrom(cursor.stderr ?? 0, 3000);
    if (stdout.error || stderr.error) return { error: "invalid-output-cursor" };
    return {
      id: task.id,
      sessionId: task.id,
      status: task.status,
      exitCode: task.exitCode,
      elapsedMs: (task.endedAt ?? this.now()) - task.startedAt,
      cursor: { stdout: stdout.cursor, stderr: stderr.cursor },
      more: { stdout: stdout.cursor < task.out.total, stderr: stderr.cursor < task.err.total },
      stdout: stdout.text,
      stderr: stderr.text,
      stdoutLinesCut: cursor.stdout > 0 ? 1 : 0,
      stderrLinesCut: cursor.stderr > 0 ? 1 : 0,
      droppedBytes: stdout.droppedBefore + stderr.droppedBefore,
      truncated: stdout.truncated || stderr.truncated,
      droppedBefore: { stdout: stdout.droppedBefore, stderr: stderr.droppedBefore },
      encoding: worstDecode(stdout.encoding, stderr.encoding)
    };
  }

  list() {
    return [...this.tasks.values()].map((t) => ({
      id: t.id,
      command: t.label,
      status: t.status,
      exitCode: t.exitCode,
      elapsedMs: (t.endedAt ?? this.now()) - t.startedAt,
      silentMs: t.status === "running" ? this.now() - t.lastOutputAt : 0,
      adopted: t.adopted,
      outputBytes: t.out.total + t.err.total
    }));
  }

  /** The captured output, readable while the task runs; `tailLines` keeps the newest lines of each stream. */
  output(id, { tailLines = 100 } = {}) {
    const task = this.get(id);
    if (!task) return null;
    const snap = snapshot(task);
    const tail = (text) => {
      const lines = String(text ?? "").replace(/\r?\n$/, "").split(/\r?\n/); // a trailing newline is not an empty last line
      const kept = tailLines > 0 && lines.length > tailLines ? lines.slice(-tailLines) : lines;
      return { text: kept.join("\n"), cut: lines.length - kept.length };
    };
    const out = tail(snap.stdout);
    const err = tail(snap.stderr);
    return {
      id: task.id,
      status: task.status,
      exitCode: task.exitCode,
      elapsedMs: (task.endedAt ?? this.now()) - task.startedAt,
      stdout: out.text,
      stderr: err.text,
      stdoutLinesCut: out.cut,
      stderrLinesCut: err.cut,
      droppedBytes: task.out.dropped + task.err.dropped,
      encoding: snap.encoding
    };
  }

  /** Block until the task ends or `timeoutMs` (≤ WAIT_MAX_MS) passes. */
  async wait(id, { timeoutMs = WAIT_DEFAULT_MS } = {}) {
    const task = this.get(id);
    if (!task) return null;
    const bounded = Math.max(1_000, Math.min(Number(timeoutMs) || WAIT_DEFAULT_MS, WAIT_MAX_MS));
    let timer = null;
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), bounded);
      timer.unref?.();
    });
    const outcome = await Promise.race([task.done.then(() => "done"), expired]);
    if (timer) clearTimeout(timer);
    return { ...this.output(id), finished: outcome === "done", waitedMs: bounded };
  }

  stop(id) {
    const task = this.get(id);
    if (!task) return null;
    if (task.status === "running") {
      task.stopRequested = true;
      treeKill(task.child);
    }
    return { id: task.id, status: task.status === "running" ? "stopping" : task.status };
  }

  /**
   * What the run's shells left behind, found and — on Windows — killed with their trees. `{ scanned, found,
   * killed, notScanned? }`; the process table is read once, only when something was spawned. See the header.
   */
  reapLeftBehind() {
    const spawned = this.spawned.filter((s) => s.pid);
    if (spawned.length === 0) return { scanned: false, found: [], killed: [] };
    const now = this.now();
    let procs = null;
    try {
      procs = this.listProcesses(now);
    } catch {
      procs = null;
    }
    if (!procs) return { scanned: false, found: [], killed: [], notScanned: "the host gave no process table" };
    const found = findLeftBehind(spawned, procs, { now });
    const killed = [];
    if (process.platform === "win32") {
      for (const f of found) {
        try {
          spawnSync("taskkill", ["/F", "/T", "/PID", String(f.pid)], { windowsHide: true });
          killed.push(f.pid);
        } catch {
          /* gone between the scan and the kill */
        }
      }
    }
    return { scanned: true, found, killed };
  }

  /**
   * Kill every task still running, then what their shells left behind (v3.167.1). Returns the ids of the tasks
   * reaped; `lastReap` carries the whole record. Called at the end of the run, and on process exit.
   */
  reapAll({ silent = false } = {}) {
    const reaped = [];
    for (const task of this.tasks.values()) {
      if (task.status !== "running") continue;
      task.stopRequested = true;
      treeKill(task.child);
      reaped.push(task.id);
    }
    let left = { scanned: false, found: [], killed: [] };
    try {
      left = this.reapLeftBehind();
    } catch {
      /* best effort — a reap that throws would hide the record below */
    }
    this.lastReap = { tasks: reaped, ...left };
    if (!silent) {
      if (reaped.length) this.onEvent?.(`Reaped ${reaped.length} background task(s) still running at the end of the run: ${reaped.join(", ")}.`);
      const describe = (f) => `pid ${f.pid} ${f.name || f.commandLine || "?"} (from ${f.taskId} "${String(f.label).slice(0, 60)}")`;
      if (left.killed.length) {
        this.onEvent?.(`Reaped ${left.killed.length} process(es) a command left behind after its shell exited: ${left.found.filter((f) => left.killed.includes(f.pid)).map(describe).join("; ")}.`);
      } else if (left.found.length) {
        this.onEvent?.(
          `${left.found.length} process(es) a command left behind are still running after the run — NOT reaped on ${process.platform}: ` +
            `the shell that anchored their group is gone, and a reused group id could be another's. ${left.found.map(describe).join("; ")}.`
        );
      }
      if (left.notScanned && this.spawned.length) this.onEvent?.(`Could not scan for processes left behind (${left.notScanned}).`);
    }
    livePools.delete(this);
    return reaped;
  }
}

function snapshot(task) {
  const out = task.out.decode();
  const err = task.err.decode();
  return {
    commandLine: task.command,
    status: task.status === "running" ? null : task.exitCode,
    signal: task.signal,
    stdout: out.text,
    stderr: err.text,
    encoding: worstDecode(out.decodedAs, err.decodedAs),
    error: task.error
  };
}

/**
 * v3.167.1: the exception to "killed at the end of this run", said where the model reads it. A command that
 * starts a server and exits leaves a process the run can stop only when it can see it; the pool's own tasks it
 * can always stop.
 */
export const LEFT_BEHIND_NOTE =
  "A command that starts a server and then EXITS (`start /b …`, `… &`, `nohup …`) leaves a process this run can stop only " +
  "if it can see it — a direct child of that command's shell; a process that detached itself twice outlives the run. " +
  "Start a server with `background: true` instead, and it is stopped with background_stop or at the end of the run.";

/** The note the model reads when its command was adopted — their wording, because it is the right wording. */
export function adoptionNote(taskId, { timeoutMs, hardCapMs }) {
  const secs = Math.round(timeoutMs / 1000);
  const cap = Math.round(hardCapMs / 60_000);
  return (
    `Command still running after ${secs} s. It was NOT cancelled: it now runs as background task ${taskId} ` +
    `(hard cap ${cap} min; it is killed at the end of this run in any case). The output below is what it printed so far. ` +
    `Do NOT run this command again with a larger timeout_ms — it is already running. Call background_wait(task_id="${taskId}") ` +
    `to block for up to 300 s until it finishes, background_output(task_id="${taskId}") to read its latest output, ` +
    `or background_stop(task_id="${taskId}") to kill it. ${LEFT_BEHIND_NOTE}`
  );
}
