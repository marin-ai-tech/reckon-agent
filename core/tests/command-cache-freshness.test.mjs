// v3.187.0 (command-cache-freshness): the integrated release baseline measured 3314 tests / 3301 pass / 9 fail /
// 4 skip, and the agent's BR1/BR2 RED-then-GREEN reproduction only SOMETIMES passed alone. The lead's frozen probes
// showed WHY: an existing timestamp-based __pycache__/mod.*.pyc whose embedded source size and mtime still match a
// corrected mod.py is trusted by Python, so every agent command path ran the OLD module (a=1) after the fix (a=2).
// A sleep would only hide that category, so these cases pin it deterministically with REAL child processes: real
// Python bytecode seeded at a fixed timestamp, a same-size rewrite with the timestamp restored, and every command
// launch site (sync content_command, direct foreground, pooled foreground, explicit background). They also pin
// what the correction must NOT change: existing cache files stay byte-identical, the project venv interpreter
// still wins, secret-shaped variables are still stripped, timeouts still kill the tree, non-Python output and
// evidence are unchanged, and blocked commands are still refused before anything spawns.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { _internals } from "../scripts/lib/agent.mjs";
import { BackgroundPool } from "../scripts/lib/background-tasks.mjs";

const STAMP = new Date("2020-01-01T00:00:00.000Z");
const PY_ENV_KEYS = new Set(["PYTHONPYCACHEPREFIX", "PYTHONDONTWRITEBYTECODE"]);
const tmpRoots = [];
const TMP_PREFIX = "reckon-ccf-test-";
const TMP_ROOT_NAME = /^reckon-ccf-test-[A-Za-z0-9]{6}$/;

// Cleanup guard (review round 2), not a product guarantee: every recursive removal target is re-validated right
// before fs.rmSync. A root is removed only when it is one of the recorded mkdtemp roots, keeps the expected basename,
// is a real directory (a symlink or junction root is refused, never followed), sits directly below the actual temp
// directory, and still has the realpath and dev/ino identity captured when it was created. Anything else stays put.
function samePath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function recordTmpRoot(ws) {
  const abs = path.resolve(ws);
  const st = fs.lstatSync(abs, { bigint: true });
  assert.ok(st.isDirectory() && !st.isSymbolicLink(), `mkdtemp root must be a real directory: ${abs}`);
  return { abs, real: fs.realpathSync.native(abs), dev: st.dev, ino: st.ino };
}

// Returns null when the root was removed (or is already gone), otherwise the reason it was refused.
function removeTmpRoot(rec, recorded = tmpRoots) {
  if (!recorded.includes(rec)) return "not a recorded mkdtemp root";
  const abs = path.resolve(rec.abs);
  if (!samePath(abs, rec.abs)) return "recorded path is not absolute and normalized";
  if (!TMP_ROOT_NAME.test(path.basename(abs))) return `basename is not ${TMP_PREFIX}XXXXXX`;
  const tmpLexical = path.resolve(os.tmpdir());
  const tmpReal = fs.realpathSync.native(tmpLexical);
  if (!samePath(path.dirname(abs), tmpLexical)) return "not directly below the temp directory";
  let st;
  try { st = fs.lstatSync(abs, { bigint: true }); } catch (e) { return e.code === "ENOENT" ? null : `lstat failed: ${e.code}`; }
  if (st.isSymbolicLink() || !st.isDirectory()) return "root is a link/junction or not a directory";
  if (st.dev !== rec.dev || st.ino !== rec.ino) return "root identity changed since creation";
  const real = fs.realpathSync.native(abs);
  if (!samePath(real, rec.real)) return "root realpath changed since creation";
  if (samePath(real, tmpReal) || !samePath(path.dirname(real), tmpReal)) return "realpath is not strictly below the actual temp directory";
  try { fs.rmSync(abs, { recursive: true, force: true }); } catch (e) { return `rmSync failed: ${e.code ?? e.message}`; }
  return null;
}

// A plain interpreter env for SEEDING the stale cache: the fixture must really write bytecode next to the source,
// whatever the developer's shell exports.
function seedEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (PY_ENV_KEYS.has(k.toUpperCase())) delete env[k];
  return env;
}

function sha(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function snapshotCache(ws) {
  const dir = path.join(ws, "__pycache__");
  return fs.readdirSync(dir).sort().map((n) => ({ name: n, sha: sha(path.join(dir, n)) }));
}

// Seed mod.py a=1 at a fixed mtime, compile it through a real interpreter run (writes __pycache__/mod.*.pyc), then
// rewrite it to a=2 with the SAME size and the SAME mtime: the deliberately stale .pyc still validates.
function staleWorkspace({ venv = false } = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
  tmpRoots.push(recordTmpRoot(ws));
  const mod = path.join(ws, "mod.py");
  fs.writeFileSync(mod, "a = 1\n");
  fs.utimesSync(mod, STAMP, STAMP);
  fs.writeFileSync(path.join(ws, "repro_issue.py"), "import mod\nassert mod.a == 2, str(mod.a)\n");
  const warm = spawnSync("python", ["repro_issue.py"], { cwd: ws, env: seedEnv(), encoding: "utf8", windowsHide: true });
  assert.equal(warm.status, 1, warm.stderr);
  assert.match(warm.stderr, /AssertionError: 1/);
  const cache = snapshotCache(ws);
  assert.ok(cache.some((f) => f.name.startsWith("mod.")), "the fixture must really seed timestamp-based bytecode");
  if (venv) makeProjectInterpreter(ws);
  const fix = () => {
    fs.writeFileSync(mod, "a = 2\n");
    fs.utimesSync(mod, STAMP, STAMP);
    const st = fs.statSync(mod);
    assert.equal(st.size, 6);
    assert.equal(st.mtimeMs, STAMP.getTime());
  };
  return { ws, cache, fix };
}

// A workspace interpreter that venvAugmentedEnv must put FIRST on PATH. Built from the real interpreter's own files
// (the measured machine runs an embeddable Python without the venv module), so the command really executes it:
// win32 links/copies the top-level runtime files into .venv/Scripts, POSIX symlinks .venv/bin/python.
function makeProjectInterpreter(ws) {
  const real = spawnSync("python", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8", windowsHide: true }).stdout.trim();
  assert.ok(real && fs.existsSync(real), `real interpreter not found: ${real}`);
  if (process.platform === "win32") {
    const bin = path.join(ws, ".venv", "Scripts");
    fs.mkdirSync(bin, { recursive: true });
    for (const ent of fs.readdirSync(path.dirname(real), { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const src = path.join(path.dirname(real), ent.name);
      const dst = path.join(bin, ent.name);
      try { fs.linkSync(src, dst); } catch { fs.copyFileSync(src, dst); }
    }
    return path.join(bin, "python.exe");
  }
  const bin = path.join(ws, ".venv", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(real, path.join(bin, "python"));
  return path.join(bin, "python");
}

function makeCtx(ws, extra = {}) {
  return {
    workspaceRoot: ws,
    write: true,
    methodId: "reproduce",
    allowOutbound: false,
    protectedPaths: [],
    createdFiles: new Set(["repro_issue.py"]),
    touchedFiles: new Set(),
    commandEvidence: { entries: [] },
    onProgress: () => {},
    ...extra
  };
}

function assertCacheIntact(ws, cache) {
  assert.deepEqual(snapshotCache(ws), cache, "existing __pycache__ files must stay byte-identical and nothing may be added");
}

before(() => {
  // No silent skip: this regression exists only for Python, so a missing interpreter is a FAILURE here.
  const v = spawnSync("python", ["--version"], { encoding: "utf8", windowsHide: true });
  assert.equal(v.status, 0, `python must be on PATH for command-cache-freshness: ${v.error?.message ?? v.stderr}`);
});

process.on("exit", () => {
  for (const rec of tmpRoots) {
    const refused = removeTmpRoot(rec);
    if (refused) process.stderr.write(`command-cache-freshness cleanup refused ${rec.abs}: ${refused}\n`);
  }
});

test("direct foreground run_command reads corrected source despite a stale same-size same-mtime .pyc", async () => {
  const { ws, cache, fix } = staleWorkspace();
  const ctx = makeCtx(ws);
  const red = await _internals.executeRunCommand({ command: "python repro_issue.py" }, ctx);
  assert.equal(red.exit_code, 1, JSON.stringify(red));
  fix();
  const green = await _internals.executeRunCommand({ command: "python repro_issue.py" }, ctx);
  assert.equal(green.exit_code, 0, `direct foreground ran stale bytecode: ${JSON.stringify(green)}`);
  assert.equal(ctx.reproRedThenGreen, true);
  assertCacheIntact(ws, cache);
});

test("pooled foreground run_command reads corrected source despite a stale same-size same-mtime .pyc", async () => {
  const { ws, cache, fix } = staleWorkspace();
  const pool = new BackgroundPool({ cwd: ws, hardCapMs: 60_000, onEvent: () => {} });
  const ctx = makeCtx(ws, { backgroundPool: pool });
  try {
    const red = await _internals.executeRunCommand({ command: "python repro_issue.py" }, ctx);
    assert.equal(red.exit_code, 1, JSON.stringify(red));
    fix();
    const green = await _internals.executeRunCommand({ command: "python repro_issue.py" }, ctx);
    assert.equal(green.exit_code, 0, `pooled foreground ran stale bytecode: ${JSON.stringify(green)}`);
    assert.equal(ctx.reproRedThenGreen, true);
    assertCacheIntact(ws, cache);
  } finally {
    pool.reapAll({ silent: true });
  }
});

test("explicit background run_command + background_wait reads corrected source despite a stale .pyc", async () => {
  const { ws, cache, fix } = staleWorkspace();
  const pool = new BackgroundPool({ cwd: ws, hardCapMs: 60_000, onEvent: () => {} });
  const ctx = makeCtx(ws, { backgroundPool: pool });
  const wait = _internals.TOOL_HANDLERS.get("background_wait");
  const runBg = async () => {
    const started = await _internals.executeRunCommand({ command: "python repro_issue.py", background: true }, ctx);
    assert.ok(started.task_id, JSON.stringify(started));
    return wait({ task_id: started.task_id, timeout_seconds: 20 }, ctx);
  };
  try {
    const red = await runBg();
    assert.equal(red.exit_code, 1, JSON.stringify(red));
    fix();
    const green = await runBg();
    assert.equal(green.exit_code, 0, `explicit background ran stale bytecode: ${JSON.stringify(green)}`);
    assertCacheIntact(ws, cache);
  } finally {
    pool.reapAll({ silent: true });
  }
});

test("sync content_command (write_file) reads corrected source despite a stale .pyc", async () => {
  const { ws, cache, fix } = staleWorkspace();
  const ctx = makeCtx(ws);
  fix();
  const res = await _internals.TOOL_HANDLERS.get("write_file")({ path: "out.txt", content_command: "python -c \"import mod; print(mod.a)\"" }, ctx);
  assert.ok(!res?.error, JSON.stringify(res));
  assert.equal(fs.readFileSync(path.join(ws, "out.txt"), "utf8").trim(), "2", "content_command ran stale bytecode");
  assertCacheIntact(ws, cache);
});

test("no bytecode is written into the user's tree for a module first imported by a command", async () => {
  const { ws, cache } = staleWorkspace();
  fs.writeFileSync(path.join(ws, "fresh_mod.py"), "b = 3\n");
  const ctx = makeCtx(ws);
  const r = await _internals.executeRunCommand({ command: "python -c \"import fresh_mod; print(fresh_mod.b)\"" }, ctx);
  assert.equal(r.exit_code, 0, JSON.stringify(r));
  assert.match(r.stdout, /3/);
  assertCacheIntact(ws, cache);
});

test("project venv interpreter keeps precedence and still reads corrected source", async () => {
  const { ws, cache, fix } = staleWorkspace({ venv: true });
  fix();
  const ctx = makeCtx(ws);
  const r = await _internals.executeRunCommand({ command: "python -c \"import sys, mod; print(sys.executable); print('A=' + str(mod.a))\"" }, ctx);
  assert.equal(r.exit_code, 0, JSON.stringify(r));
  const lines = r.stdout.trim().split(/\r?\n/);
  const venvBin = path.join(ws, ".venv", process.platform === "win32" ? "Scripts" : "bin");
  assert.equal(path.dirname(path.resolve(lines[0])).toLowerCase(), path.resolve(venvBin).toLowerCase(), "the workspace venv interpreter must run");
  assert.equal(lines[1], "A=2");
  assertCacheIntact(ws, cache);
});

test("non-Python allowed command keeps output, exit status and evidence; secrets stay stripped", async () => {
  const { ws } = staleWorkspace();
  const prev = { k: process.env.CCF_PROBE_API_KEY, r: process.env.RECKON_API_KEY };
  process.env.CCF_PROBE_API_KEY = "ccf-dummy-value";
  process.env.RECKON_API_KEY = "ccf-dummy-value";
  try {
    const ctx = makeCtx(ws);
    const script = "const e=process.env;process.stdout.write(['out',e.CCF_PROBE_API_KEY===undefined,e.RECKON_API_KEY===undefined,e.PYTHONDONTWRITEBYTECODE].join(':'));process.exit(3)";
    const r = await _internals.executeRunCommand({ command: `node -e "${script}"` }, ctx);
    assert.equal(r.exit_code, 3, JSON.stringify(r));
    assert.equal(r.stdout, "out:true:true:1");
    // Evidence is recorded exactly as before: a failed (non-zero) run with its captured output.
    assert.ok(ctx.commandEvidence.entries.some((e) => e.ok === false && e.via === "run" && /out:true:true:1/.test(e.output)), JSON.stringify(ctx.commandEvidence));
  } finally {
    if (prev.k === undefined) delete process.env.CCF_PROBE_API_KEY; else process.env.CCF_PROBE_API_KEY = prev.k;
    if (prev.r === undefined) delete process.env.RECKON_API_KEY; else process.env.RECKON_API_KEY = prev.r;
  }
});

test("blocked commands are still refused before spawning (outbound and read-only policy)", async () => {
  const { ws } = staleWorkspace();
  const marker = path.join(ws, "spawned.txt");
  const writer = `python -c "open('spawned.txt','w').write('x')"`;
  const outbound = await _internals.executeRunCommand({ command: `git push origin main && ${writer}` }, makeCtx(ws));
  assert.ok(outbound.error, JSON.stringify(outbound));
  const readOnly = await _internals.executeRunCommand({ command: writer }, makeCtx(ws, { write: false }));
  assert.ok(readOnly.error, JSON.stringify(readOnly));
  assert.equal(fs.existsSync(marker), false, "a refused command must not spawn");
});

test("a foreground timeout still kills the command tree", async () => {
  const { ws } = staleWorkspace();
  const t0 = Date.now();
  const r = await _internals.executeRunCommand({ command: "python -c \"import time; time.sleep(60)\"", timeout_ms: 1500 }, makeCtx(ws));
  assert.equal(r.timed_out, true, JSON.stringify(r));
  assert.ok(Date.now() - t0 < 30_000, "the timed-out command must not run to completion");
});