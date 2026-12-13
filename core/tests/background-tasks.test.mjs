// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.165.0 — a command that outlives its timeout is adopted, not killed (adopted from coddy-agent 1.1). The
// EE2.2 answer stays: nothing the model started outlives the run. Driven on real child processes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BackgroundPool, adoptionNote, findLeftBehind, LEFT_BEHIND_NOTE, parseElapsed, resolveBackgroundHardCapMs, WAIT_MAX_MS } from "../scripts/lib/background-tasks.mjs";
import { spawnSync } from "node:child_process";
import { _internals, runAgent, toolCountsForLoop } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, scaled, withTempWorkspace } from "./helpers.mjs";

const NODE = JSON.stringify(process.execPath);
// A script that prints a tick every 150 ms for `seconds`, then exits 0 — written to disk so no shell quoting is involved.
const ticker = (ws, name, seconds) => {
  const file = path.join(ws, name);
  fs.writeFileSync(file, `let n = 0; const t = setInterval(() => { n += 1; process.stdout.write("tick " + n + "\\n"); if (n * 150 >= ${seconds * 1000}) { clearInterval(t); process.stdout.write("done\\n"); } }, 150);\n`, "utf8");
  return `${NODE} ${JSON.stringify(file)}`;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Under a parallel suite, node's own start-up can take longer than a test's timeout: wait until the child has
// actually printed before asserting on what it printed or on killing it.
// v3.187.0 (chat-polish, TEST-1): test-side wait bound, stretched by RECKON_TEST_TIME_SCALE (helpers.mjs scaled).
async function untilPrinted(pool, id, { timeoutMs = scaled(8_000) } = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (/tick/.test(pool.output(id)?.stdout ?? "")) return;
    await sleep(100);
  }
  throw new Error(`task ${id} printed nothing within ${timeoutMs} ms`);
}

test("pool: a short foreground command finishes as before and leaves nothing behind", async () => {
  return withTempWorkspace(async (ws) => {
    const events = [];
    const pool = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m) });
    const res = await pool.runForeground(ticker(ws, "short.mjs", 0.3), { cwd: ws, timeoutMs: 10_000 });
    assert.equal(res.adopted, false);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /done/);
    assert.deepEqual(pool.list(), [], "a finished foreground command is not a background task");
    assert.deepEqual(events, []);
    pool.reapAll();
  });
});

test("pool: a command still running at the timeout is ADOPTED — it keeps running, the caller gets the output so far and the id", async () => {
  return withTempWorkspace(async (ws) => {
    const events = [];
    const pool = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m) });
    const res = await pool.runForeground(ticker(ws, "long.mjs", 4), { cwd: ws, timeoutMs: 600 });
    try {
      assert.equal(res.adopted, true);
      assert.equal(res.timedOut, false, "adoption is not a timeout");
      assert.match(res.taskId, /^bg-\d+$/);
      // What it printed before the timeout is whatever a child under suite load managed in 600 ms — possibly
      // nothing (node's own start-up can eat that under a parallel run); what it must NOT contain is the end.
      assert.doesNotMatch(res.stdout, /done/);
      assert.ok(events.some((m) => /Command still running after 1 s — adopted as background task/.test(m)));
      const task = pool.get(res.taskId);
      assert.equal(task.status, "running");
      const first = pool.output(res.taskId, { tailLines: 2 });
      await sleep(1200);
      const later = pool.output(res.taskId, { tailLines: 2 });
      assert.match(later.stdout, /tick \d+/, "readable while it runs");
      assert.notEqual(first.stdout, later.stdout, "…and it grows");
      const notYet = await pool.wait(res.taskId, { timeoutMs: 1_000 });
      assert.equal(notYet.finished, false);
      assert.equal(notYet.waitedMs, 1_000);
      // v3.187.0 (chat-polish, TEST-1): the post-condition wait is the test's bound (scaled); the 600 ms adoption timeout
      // and the 1 000 ms wait whose waitedMs is asserted above are product behaviour and stay as they are.
      const finished = await pool.wait(res.taskId, { timeoutMs: scaled(10_000) });
      assert.equal(finished.finished, true);
      assert.equal(finished.status, "exited");
      assert.equal(finished.exitCode, 0);
      assert.match(finished.stdout, /done/);
      assert.equal(pool.list()[0].status, "exited");
    } finally {
      pool.reapAll();
    }
  });
});

test("pool: stop kills the tree; reapAll kills every running task and says so; the hard cap kills on its own", async () => {
  return withTempWorkspace(async (ws) => {
    const events = [];
    const pool = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m) });
    const a = pool.start(ticker(ws, "a.mjs", 20), { cwd: ws });
    const b = pool.start(ticker(ws, "b.mjs", 20), { cwd: ws });
    await untilPrinted(pool, a.id);
    await untilPrinted(pool, b.id);
    assert.equal(pool.stop(a.id).status, "stopping");
    await a.done;
    assert.equal(a.status, "stopped");
    assert.equal(pool.list().find((t) => t.id === b.id).status, "running");
    const reaped = pool.reapAll();
    assert.deepEqual(reaped, [b.id]);
    await b.done;
    assert.equal(b.status, "stopped");
    assert.ok(events.some((m) => /Reaped 1 background task\(s\) still running at the end of the run/.test(m)));
    // The hard cap: a task nobody waits for is killed at the cap, and the operator is told.
    const capped = new BackgroundPool({ cwd: ws, hardCapMs: 700, onEvent: (m) => events.push(m) });
    const c = capped.start(ticker(ws, "c.mjs", 20), { cwd: ws });
    await c.done;
    assert.equal(c.status, "timed-out");
    assert.ok(events.some((m) => /Background task bg-\d+ hit the hard cap \(1 s\) and was killed/.test(m)), JSON.stringify(events));
    assert.equal(resolveBackgroundHardCapMs({}), 3_600_000);
    assert.equal(resolveBackgroundHardCapMs({ RECKON_BACKGROUND_MAX_MS: "1" }), 10_000, "floored");
    capped.reapAll();
  });
});

test("pool: the output window is bounded — the newest 256 KiB stay, the count of what fell out is honest", async () => {
  return withTempWorkspace(async (ws) => {
    const file = path.join(ws, "flood.mjs");
    fs.writeFileSync(file, `const line = "x".repeat(1023) + "\\n"; for (let i = 0; i < 400; i += 1) process.stdout.write(String(i).padStart(4, "0") + line);\n`, "utf8");
    const pool = new BackgroundPool({ cwd: ws });
    const task = pool.start(`${NODE} ${JSON.stringify(file)}`, { cwd: ws });
    await task.done;
    assert.equal(task.out.total, 400 * 1028, "every byte counted");
    assert.ok(task.out.bytes <= 256 * 1024 + 1028, "the window holds the newest 256 KiB");
    assert.ok(task.out.dropped > 0);
    const out = pool.output(task.id, { tailLines: 1 });
    assert.match(out.stdout, /^0399x/, "the newest line is the last one written");
    assert.ok(out.droppedBytes > 0);
    pool.reapAll();
  });
});

test("adoptionNote: their wording — not cancelled, do not re-run with a larger timeout, wait or read or stop — and the exception (v3.167.1)", () => {
  const note = adoptionNote("bg-7", { timeoutMs: 60_000, hardCapMs: 3_600_000 });
  assert.match(note, /Command still running after 60 s\. It was NOT cancelled: it now runs as background task bg-7 \(hard cap 60 min/);
  assert.match(note, /Do NOT run this command again with a larger timeout_ms/);
  assert.match(note, /background_wait\(task_id="bg-7"\)/);
  assert.equal(WAIT_MAX_MS, 300_000);
  // The harness measured a daemonizer outliving the run while the note said the opposite; the exception is
  // said where the model reads it, with the way that does not leave one.
  assert.ok(note.endsWith(LEFT_BEHIND_NOTE));
  assert.match(LEFT_BEHIND_NOTE, /starts a server and then EXITS .* leaves a process this run can stop only if it can see it/);
  assert.match(LEFT_BEHIND_NOTE, /Start a server with `background: true` instead/);
});

// ── what a command left behind (v3.167.1) ────────────────────────────────────────────────────────────────────
// The harness re-ran the EE2.2 zombie pin against the OS: adopted work is dead after the reap; a daemonizer's
// detached grandchild is not, because its task is `exited` and reapAll skipped it by construction. "Nothing
// outlives the run" is scoped to what the pool can see, and what it can see is wider: a direct child of one of
// the run's shells, created while that shell lived.

test("findLeftBehind: a direct child of a run's shell created in its lifetime — not another parent's child, not one born after, not the shell itself", () => {
  const spawned = [
    { id: "bg-1", pid: 100, label: "start /b node server.js", startedAt: 10_000, endedAt: 12_000 },
    { id: "bg-2", pid: 200, label: "npm test", startedAt: 20_000, endedAt: null } // still running at the reap
  ];
  const procs = [
    { pid: 100, ppid: 1, pgid: 100, createdAt: 10_050, name: "cmd.exe", commandLine: "cmd /c start /b node server.js" },
    { pid: 101, ppid: 100, pgid: 100, createdAt: 10_400, name: "node.exe", commandLine: "node server.js" }, // left behind
    { pid: 102, ppid: 100, pgid: 100, createdAt: 30_000, name: "other.exe", commandLine: "other" }, // the shell's pid reused, later
    { pid: 103, ppid: 999, pgid: 999, createdAt: 10_500, name: "unrelated.exe", commandLine: "x" },
    { pid: 201, ppid: 200, pgid: 200, createdAt: 21_000, name: "node.exe", commandLine: "node test.js" }, // the running task's own child
    { pid: 202, ppid: 200, pgid: 200, createdAt: null, name: "node.exe", commandLine: "no creation date — kept" }
  ];
  const win = findLeftBehind(spawned, procs, { now: 40_000, platform: "win32" });
  assert.deepEqual(win.map((f) => [f.pid, f.taskId]), [[101, "bg-1"], [201, "bg-2"], [202, "bg-2"]]);
  assert.equal(win[0].label, "start /b node server.js");
  // POSIX: the shell was the group leader, and the group outlives it.
  const posix = findLeftBehind(spawned, [
    { pid: 100, ppid: null, pgid: 100, createdAt: 10_050, name: "sh", commandLine: "sh -c …" }, // the leader itself, still in the table
    { pid: 101, ppid: null, pgid: 100, createdAt: 10_400, name: "node", commandLine: "node server.js" },
    { pid: 105, ppid: null, pgid: 100, createdAt: 5_000, name: "node", commandLine: "older than the shell — a reused group id, not ours" },
    { pid: 106, ppid: null, pgid: 555, createdAt: 10_400, name: "node", commandLine: "another group" }
  ], { now: 40_000, platform: "linux" });
  assert.deepEqual(posix.map((f) => f.pid), [101]);
  assert.deepEqual(findLeftBehind([], procs), []);
  assert.deepEqual(findLeftBehind(spawned, null), []);
  assert.equal(parseElapsed("05:07"), 307_000);
  assert.equal(parseElapsed("1-02:03:04"), ((26 * 60 + 3) * 60 + 4) * 1000);
  assert.equal(parseElapsed("x"), null);
});

test("pool: the reap scans once, only when something was spawned, and says when the host gave no table", async () => {
  return withTempWorkspace(async (ws) => {
    let calls = 0;
    const events = [];
    const idle = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m), listProcesses: () => { calls += 1; return []; } });
    idle.reapAll();
    assert.equal(calls, 0, "nothing spawned — no scan");
    assert.deepEqual(idle.lastReap, { tasks: [], scanned: false, found: [], killed: [] });
    const blind = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m), listProcesses: () => { calls += 1; return null; } });
    await blind.runForeground(`${NODE} -e "process.exit(0)"`, { cwd: ws, timeoutMs: 10_000 });
    blind.reapAll();
    assert.equal(calls, 1);
    assert.equal(blind.lastReap.scanned, false);
    assert.ok(events.some((m) => /Could not scan for processes left behind \(the host gave no process table\)/.test(m)), JSON.stringify(events));
    // A table with the shell's child on it, on a platform that reports rather than kills: the event names it.
    const spied = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m), listProcesses: () => spied.spawned.map((s) => ({ pid: s.pid + 100_000, ppid: s.pid, pgid: s.pid, createdAt: s.startedAt + 10, name: "node", commandLine: "node server.js" })) });
    await spied.runForeground(`${NODE} -e "process.exit(0)"`, { cwd: ws, timeoutMs: 10_000 });
    spied.reapAll();
    assert.equal(spied.lastReap.found.length, 1);
    if (process.platform !== "win32") {
      assert.deepEqual(spied.lastReap.killed, []);
      assert.ok(events.some((m) => /1 process\(es\) a command left behind are still running after the run — NOT reaped on/.test(m)), JSON.stringify(events));
    }
  });
});

const alive = (pid) => {
  if (!pid) return false;
  if (process.platform === "win32") return new RegExp(`\\b${pid}\\b`).test(spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8", windowsHide: true }).stdout ?? "");
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const killHard = (pid) => {
  if (!pid) return;
  try {
    if (process.platform === "win32") spawnSync("taskkill", ["/F", "/T", "/PID", String(pid)], { windowsHide: true });
    else process.kill(pid, "SIGKILL");
  } catch {
    /* gone */
  }
};
// A long-runner that writes its pid to a file, so liveness is asked of the OS by pid — not of task.status.
const pidRunner = (ws, name) => {
  const file = path.join(ws, `${name}.js`);
  const pidFile = path.join(ws, `${name}.pid`);
  fs.writeFileSync(file, `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`, "utf8");
  return { file, pidFile };
};
async function waitPid(pidFile) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const n = Number(fs.readFileSync(pidFile, "utf8").trim());
      if (n > 0) return n;
    } catch {
      /* not yet */
    }
    await sleep(100);
  }
  return null;
}

test("pool (Windows, against the OS): a server a command started and left — `start /b` — is DEAD after the reap; a double-fork daemon is the named residual", { skip: process.platform !== "win32" ? "the Windows shell idiom and ParentProcessId — no POSIX rig here; POSIX reports and does not kill" : false }, async () => {
  return withTempWorkspace(async (ws) => {
    const events = [];
    const pids = []; // everything this test starts dies in the finally, whatever the assertions do
    try {
      // `start /b`: the server inherits the shell's pipe, so the task never closes and is ADOPTED at the
      // timeout — while the shell itself is already gone, so v3.165.0's tree kill had no root to kill from and
      // the server outlived the run. It is a direct child of the shell, created while the shell lived, and the
      // scan reaches it. (Measured while writing this: `start /min` cannot spawn from a hidden console here —
      // EPERM — and a child closing its own stdio does not release the inherited pipe; the pipe-held, root-dead
      // shape is the one a model's `start /b node server.js` produces.)
      const pool = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m) });
      const held = pidRunner(ws, "held");
      const res = await pool.runForeground(`start /b "" ${NODE} ${JSON.stringify(held.file)}`, { cwd: ws, timeoutMs: 2_000 });
      const pid = await waitPid(held.pidFile);
      pids.push(pid);
      assert.ok(pid, "the server started");
      assert.equal(res.adopted, true, "the pipe keeps the task open, so it is adopted");
      assert.equal(alive(pool.spawned[0].pid), false, "…while the shell that started it is already dead — no root for a tree kill");
      assert.equal(alive(pid), true, "and the server is alive after the command returned");
      pool.reapAll();
      assert.ok(pool.lastReap.scanned, "the process table was read");
      // conhost.exe, the hidden console's host, is the shell's other child and goes with it.
      assert.ok(pool.lastReap.found.some((f) => f.pid === pid && f.name === "node.exe"), JSON.stringify(pool.lastReap));
      assert.ok(pool.lastReap.killed.includes(pid));
      assert.ok(events.some((m) => /Reaped \d process\(es\) a command left behind after its shell exited: .*pid \d+ node\.exe \(from bg-\d+ "start \/b/.test(m)), JSON.stringify(events));
      await sleep(1_000);
      assert.equal(alive(pid), false, "dead by the OS's account, not by task.status");

      // The residual, pinned as the harness pins it: a command that spawns a DETACHED grandchild and exits 0 —
      // the grandchild's parent is the exited command, not the shell, so it hangs off a pid the pool never had.
      const daemon = pidRunner(ws, "daemon");
      const forker = path.join(ws, "forker.js");
      fs.writeFileSync(forker, `const c = require("child_process").spawn(process.execPath, [${JSON.stringify(daemon.file)}], { detached: true, stdio: "ignore", windowsHide: true }); c.unref(); process.exit(0);\n`, "utf8");
      const again = new BackgroundPool({ cwd: ws, onEvent: (m) => events.push(m) });
      await again.runForeground(`${NODE} ${JSON.stringify(forker)}`, { cwd: ws, timeoutMs: 15_000 });
      const dpid = await waitPid(daemon.pidFile);
      pids.push(dpid);
      assert.ok(dpid, "the daemon started");
      again.reapAll();
      assert.deepEqual(again.lastReap.found, [], "RESIDUAL: a double fork is outside what the pool can see — red here means it is not");
      await sleep(500);
      assert.equal(alive(dpid), true, "…and it outlives the run, as the note the model reads says");
    } finally {
      for (const pid of pids) killHard(pid);
    }
  });
});

// ── through the tools ─────────────────────────────────────────────────────────────────────────────────────────
test("run_command with a pool: adoption returns task_id + note; background_wait finishes it and records the command as evidence; unknown ids name what exists", async () => {
  return withTempWorkspace(async (ws) => {
    const events = [];
    const scope = { workspaceRoot: ws, jobId: "owned-fixture", authority: "write" };
    const pool = new BackgroundPool({ cwd: ws, scope, onEvent: (m) => events.push(m) });
    const ctx = { workspaceRoot: ws, write: true, touchedFiles: new Set(), commandEvidence: { entries: [] }, commandSessionScope: scope, backgroundPool: pool, onProgress: (e) => events.push(typeof e === "string" ? e : e.message) };
    try {
      const res = await _internals.executeRunCommand({ command: ticker(ws, "t.mjs", 2), timeout_ms: 500 }, ctx);
      assert.equal(res.adopted, true, JSON.stringify(res));
      assert.equal(res.timed_out, false);
      assert.equal(res.exit_code, null);
      assert.match(res.note, /NOT cancelled/);
      await untilPrinted(pool, res.task_id);
      assert.match((await _internals.dispatchTool("background_output", JSON.stringify({ task_id: res.task_id }), ctx)).stdout, /tick/, "readable while it runs");
      assert.equal(ctx.commandEvidence.entries.length, 1);
      assert.equal(ctx.commandEvidence.entries[0].ok, false, "an unfinished command is not evidence of anything");
      const waited = await _internals.dispatchTool("background_wait", JSON.stringify({ task_id: res.task_id, timeout_seconds: 30 }), ctx);
      assert.equal(waited.finished, true, JSON.stringify(waited));
      assert.equal(waited.exit_code, 0);
      assert.match(waited.stdout, /done/);
      const evidence = ctx.commandEvidence.entries.at(-1);
      assert.equal(evidence.ok, true, "once it finished green, the command IS evidence — recorded once");
      await _internals.dispatchTool("background_output", JSON.stringify({ task_id: res.task_id }), ctx);
      assert.equal(ctx.commandEvidence.entries.filter((e) => e.ok).length, 1, "…and only once");
      const unknown = await _internals.dispatchTool("background_output", JSON.stringify({ task_id: "bg-999" }), ctx);
      assert.match(unknown.error, /No background task "bg-999"\. Known: bg-\d+ \(exited\)/);
      const started = await _internals.executeRunCommand({ command: ticker(ws, "srv.mjs", 30), background: true }, ctx);
      assert.equal(started.started, true);
      assert.match(started.task_id, /^bg-/);
      await untilPrinted(pool, started.task_id);
      const listed = await _internals.dispatchTool("background_list", "{}", ctx);
      assert.equal(listed.tasks.find((t) => t.id === started.task_id).status, "running");
      const stopped = await _internals.dispatchTool("background_stop", JSON.stringify({ task_id: started.task_id }), ctx);
      assert.equal(stopped.status, "stopping");
      await pool.get(started.task_id).done;
      assert.equal(pool.get(started.task_id).status, "stopped");
      const literal = path.join(ws, "literal arguments.mjs");
      fs.writeFileSync(literal, 'process.stdout.write(JSON.stringify(process.argv.slice(2)) + "\\nсовa\\n");\n', "utf8");
      const argv = [literal, "a b", '"quoted"', "$HOME", "&", "|"];
      const native = await _internals.executeRunCommand({ command: process.execPath, argv }, ctx);
      assert.equal(native.exit_code, 0, JSON.stringify(native));
      assert.equal(native.backend, "native-argv");
      assert.ok(native.session_id);
      const receipt = pool.receipt(native.session_id, scope);
      assert.deepEqual(receipt.argv, [process.execPath, ...argv]);
      assert.equal(receipt.backend, "native-argv");
      assert.equal(pool.readSession(native.session_id, { scope: { ...scope, jobId: "foreign" } }).error, "session-scope-mismatch");
      const first = await _internals.dispatchTool("background_output", JSON.stringify({ task_id: native.session_id, cursor: { stdout: 0, stderr: 0 } }), ctx);
      assert.deepEqual(JSON.parse(first.stdout.split("\n")[0]), argv.slice(1));
      assert.match(first.stdout, /совa/);
      const second = await _internals.dispatchTool("background_output", JSON.stringify({ task_id: native.session_id, cursor: first.cursor }), ctx);
      assert.equal(second.stdout, "");
      assert.equal(second.stderr, "");
      assert.deepEqual(second.cursor, first.cursor, "polling did not restart the process or replay bytes");
    } finally {
      pool.reapAll();
    }
  });
});

test("run_command WITHOUT a pool: the tree-kill runner behaves as it always did — timed_out, killed", async () => {
  return withTempWorkspace(async (ws) => {
    const ctx = { workspaceRoot: ws, write: true, touchedFiles: new Set(), commandEvidence: { entries: [] } };
    const res = await _internals.executeRunCommand({ command: ticker(ws, "t.mjs", 5), timeout_ms: 400 }, ctx);
    assert.equal(res.timed_out, true);
    assert.equal(res.adopted, undefined);
    const bg = await _internals.executeRunCommand({ command: "node --version", background: true }, ctx);
    assert.match(bg.error, /not available in this context/);
  });
});

test("the tool surface: four background tools and the `background` flag are offered; waiting is loop-transparent, polling is not", () => {
  const defs = _internals.buildToolDefinitions({});
  const names = defs.map((d) => d.function.name);
  for (const n of ["background_wait", "background_output", "background_stop", "background_list"]) assert.ok(names.includes(n), n);
  const run = defs.find((d) => d.function.name === "run_command");
  assert.equal(run.function.parameters.properties.background.type, "boolean");
  assert.match(run.function.description, /NOT killed: it is adopted as a background task/);
  assert.equal(toolCountsForLoop("background_wait"), false);
  assert.equal(toolCountsForLoop("background_list"), false);
  assert.equal(toolCountsForLoop("background_output"), true, "polling the same id counts — the guard steers the model to wait");
});

// ── through the real runAgent ─────────────────────────────────────────────────────────────────────────────────
function drive(cwd, turns) {
  const events = [];
  let i = 0;
  const mock = installFetchMock(() => {
    const calls = turns[Math.min(i++, turns.length - 1)];
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: calls.map((fn, index) => ({ index, id: `c${index}${i}`, type: "function", function: fn })) }, finish_reason: "tool_calls" }] }
    ]);
  });
  return runAgent({
    workspaceRoot: cwd,
    jobId: "background",
    env: { ...process.env },
    initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "Run the long suite." }],
    model: "deepseek-v4-pro",
    write: true,
    maxIterations: 8,
    onProgress: (e) => events.push(typeof e === "string" ? e : e.message)
  })
    .then((result) => ({ result, events }))
    .finally(() => mock.restore());
}
const call = (name, args) => ({ name, arguments: JSON.stringify(args) });

test("runAgent: a command adopted mid-run is waited on, and a task still running when the run ends is REAPED — nothing outlives the run", async () => {
  await withTempWorkspace(async (cwd) => {
    const { events } = await drive(cwd, [
      [call("run_command", { command: ticker(cwd, "suite.mjs", 60), timeout_ms: 500 })],
      [call("run_command", { command: ticker(cwd, "server.mjs", 60), background: true })],
      [call("finish", { summary: "The suite is still running in the background; the server is up." })]
    ]);
    const bg = events.filter((m) => /background/i.test(m));
    assert.ok(events.some((m) => /adopted as background task bg-\d+: /.test(m)), `adopted — saw ${JSON.stringify(bg)}`);
    assert.ok(events.some((m) => /Background task bg-\d+ started/.test(m)));
    assert.ok(events.some((m) => /Reaped 2 background task\(s\) still running at the end of the run: bg-\d+, bg-\d+\./.test(m)), `reaped — saw ${JSON.stringify(bg)}`);
  });
});
