// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.182.0 (deepseek-recipe-alignment, D2): A/B the reasoning passback on REAL engine runs before its default changes. Run by hand
// (REAL API, real money - capped):
//
//   node core/tests/tools/ab-reasoning-passback.mjs [--reps 2] [--start-usd <balance at the card's start>] [--stop-usd 0.50]
//                                                     [--cap-usd 0.60] [--max-wall-min 45] [--only T1,T2,T3] [--resume]
//
// Not a suite test: it spends balance. Each run is the companion itself - `task --write --events --until "node --test tests/<file>"
// --effort high --max-iterations 12` - in a fresh temp git repo seeded like core/tests/tools/record-chat-fixtures.mjs, but against
// the real API (the operator's key resolution and base URL as they are). Arms: OFF (RECKON_REASONING_PASSBACK unset) and ON (=on);
// everything else is the engine's defaults, so the measurement reflects normal runs. RECKON_BRIEF_JUDGE is already off by default
// and RECKON_JUDGES needs RECKON_SAMPLES>1, so neither is set. CLAUDE_PLUGIN_DATA points at a per-run temp folder only so the
// runs do not share a state root (usage ledger, memory, episodes) - one run's state must not warm-start the next.
// Arms are interleaved (T1-off, T1-on, T2-off, ...) so a budget stop leaves comparable pairs. The balance is read before every
// run; the A/B stops when the spend (the larger of the balance drop and the engine's own cost estimates) reaches --stop-usd, or
// when the next run could cross --cap-usd. Never the key: error text is redacted, and the file is checked before it is written.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { getApiKey, getBalance } from "../../scripts/lib/llm.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const COMPANION = path.join(ROOT, "core", "scripts", "reckon-companion.mjs");
const OUT = path.join(ROOT, "docs", "measurements", "2026-10-20-reasoning-passback-ab.json");
// Each task's gate names its test FILE: on Node 24 `node --test tests/` loads `tests/` as a module and fails ("Cannot find module")
// whatever the tree holds, and a glob that matches nothing exits 0 - measured on this machine, so neither is a deterministic gate.
const RUN_TIMEOUT_MS = 15 * 60 * 1000;

function argValue(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}
const REPS = Math.max(1, Number(argValue("reps", "2")) || 2);
const STOP_USD = Number(argValue("stop-usd", "0.50"));
const CAP_USD = Number(argValue("cap-usd", "0.60"));
const MAX_WALL_MS = Number(argValue("max-wall-min", "45")) * 60 * 1000;
const ONLY = String(argValue("only", "")).split(",").map((s) => s.trim()).filter(Boolean);
// --resume keeps the runs already in the JSON (an interrupted A/B) and skips their schedule slots, so no paid run is lost.
const RESUME = process.argv.includes("--resume");

const apiKey = getApiKey();
if (!apiKey) {
  console.error("ab-reasoning-passback: RECKON_API_KEY is not set - nothing run.");
  process.exit(2);
}

function redact(text) {
  let out = String(text ?? "");
  out = out.split(apiKey).join("[redacted]");
  return out.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

async function balanceUsd() {
  const b = await getBalance();
  const usd = b?.balances?.find((x) => x.currency === "USD");
  return usd && Number.isFinite(usd.total) ? usd.total : null;
}

const PKG = '{\n  "name": "demo",\n  "version": "1.0.0",\n  "type": "module"\n}\n';
const TASKS = [
  {
    id: "T1",
    kind: "new module + tests",
    gate: "node --test tests/slug.test.mjs",
    prompt:
      "Add src/slug.js exporting slugify(s): lowercase, spaces and underscores to '-', strip other non-alphanumerics, collapse repeated '-'; add tests/slug.test.mjs with node:test covering 5 cases",
    files: {}
  },
  {
    id: "T2",
    kind: "bug fix, failing seeded test",
    gate: "node --test tests/stats.test.mjs",
    prompt: "tests/stats.test.mjs fails. Find and fix the bug in src/stats.js so the tests pass. Do not change the tests.",
    files: {
      "src/stats.js":
        "export function median(values) {\n  const sorted = [...values].sort();\n  const mid = Math.floor(sorted.length / 2);\n  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;\n}\n\nexport function mean(values) {\n  return values.reduce((a, b) => a + b, 0) / values.length;\n}\n",
      "tests/stats.test.mjs":
        "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { median, mean } from \"../src/stats.js\";\n\ntest(\"median of an odd list\", () => assert.equal(median([3, 1, 2]), 2));\ntest(\"median sorts numerically\", () => assert.equal(median([10, 9, 2, 1]), 5.5));\ntest(\"median of one\", () => assert.equal(median([5]), 5));\ntest(\"mean\", () => assert.equal(mean([1, 2, 3, 4]), 2.5));\n"
    }
  },
  {
    id: "T3",
    kind: "two-file refactor",
    gate: "node --test tests/format.test.mjs",
    prompt:
      "Refactor: the padLeft helper is duplicated in src/report.js and src/table.js. Move it into a new src/strings.js that exports padLeft, import it in both files, and keep their behaviour unchanged. tests/format.test.mjs must pass.",
    files: {
      "src/report.js":
        "function padLeft(s, n) {\n  s = String(s);\n  while (s.length < n) s = \" \" + s;\n  return s;\n}\n\nexport function reportLine(name, value) {\n  return `${name}:${padLeft(value, 6)}`;\n}\n",
      "src/table.js":
        "function padLeft(s, n) {\n  s = String(s);\n  while (s.length < n) s = \" \" + s;\n  return s;\n}\n\nexport function row(cells, width) {\n  return cells.map((c) => padLeft(c, width)).join(\"|\");\n}\n",
      "tests/format.test.mjs":
        "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport fs from \"node:fs\";\nimport { reportLine } from \"../src/report.js\";\nimport { row } from \"../src/table.js\";\n\ntest(\"reportLine pads the value\", () => assert.equal(reportLine(\"a\", 42), \"a:    42\"));\ntest(\"row pads every cell\", () => assert.equal(row([1, 22], 3), \"  1| 22\"));\ntest(\"padLeft lives in src/strings.js\", async () => {\n  const { padLeft } = await import(\"../src/strings.js\");\n  assert.equal(padLeft(\"x\", 3), \"  x\");\n  assert.equal(padLeft(\"long\", 2), \"long\");\n});\ntest(\"no copy is left behind\", () => {\n  for (const f of [\"src/report.js\", \"src/table.js\"]) assert.doesNotMatch(fs.readFileSync(new URL(`../${f}`, import.meta.url), \"utf8\"), /function padLeft/);\n});\n"
    }
  }
].filter((t) => ONLY.length === 0 || ONLY.includes(t.id));

const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });

function seedRepo(cwd, files) {
  fs.writeFileSync(path.join(cwd, "README.md"), "# demo\n\nA small project.\n", "utf8");
  fs.writeFileSync(path.join(cwd, "package.json"), PKG, "utf8");
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), content, "utf8");
  }
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "demo@example.com");
  git(cwd, "config", "user.name", "Demo");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

function gateExit(cwd, gate) {
  return spawnSync(gate, { cwd, shell: true, encoding: "utf8", timeout: 120_000, windowsHide: true }).status;
}

function runCompanion(args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [COMPANION, ...args], { cwd, env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, RUN_TIMEOUT_MS);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    });
  });
}

function findFile(dir, name) {
  if (!fs.existsSync(dir)) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return p;
    if (entry.isDirectory()) {
      const found = findFile(p, name);
      if (found) return found;
    }
  }
  return null;
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// What the engine itself reports: the run.finished event (status, stop_reason, verdict, the rendered report), the last counters
// event (iteration, edits, cost_usd, elapsed_ms) and the run's usage ledger (tokens in / out / cached). The report's `tokens:`
// line is the fallback when the ledger is absent. Cost is the engine's estimate at its price table, never derived here.
function measure(stdout, stderr, dataDir) {
  const events = [];
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      events.push(JSON.parse(t));
    } catch {
      // not an event line
    }
  }
  const started = events.find((e) => e.type === "run.started") ?? null;
  const finished = [...events].reverse().find((e) => e.type === "run.finished") ?? null;
  // The counters stream also carries gate-only objects ({ gate: { step, status, loop } }), so the run's own counters are the last
  // event that has an iteration; the iteration restarts at 1 on each gate loop, so every loop's last value is summed as well.
  const iterationCounters = events.filter((e) => e.type === "counters" && Number.isFinite(e.counters?.iteration)).map((e) => e.counters);
  const counters = iterationCounters[iterationCounters.length - 1] ?? null;
  let iterationsTotal = 0;
  for (let i = 0; i < iterationCounters.length; i += 1) {
    const next = iterationCounters[i + 1];
    if (!next || next.iteration < iterationCounters[i].iteration) iterationsTotal += iterationCounters[i].iteration;
  }
  const gateLoops = Math.max(0, ...events.filter((e) => e.type === "counters" && Number.isFinite(e.counters?.gate?.loop)).map((e) => e.counters.gate.loop));
  const report = typeof finished?.report === "string" ? finished.report : "";
  const tok = report.match(/tokens: (\d+) in \/ (\d+) out(?: \((\d+) cached)?/);
  const reasoningTok = report.match(/(\d+) reasoning/);
  const costLine = report.match(/\$([0-9.]+) this run/);
  let ledger = null;
  const ledgerFile = findFile(dataDir, "usage-ledger.json");
  if (ledgerFile) {
    try {
      ledger = JSON.parse(fs.readFileSync(ledgerFile, "utf8"));
    } catch {
      ledger = null;
    }
  }
  const httpErrors = [...new Set([...`${stdout}\n${stderr}`.matchAll(/HTTP (4\d\d|5\d\d)[^\n"]{0,240}/g)].map((m) => redact(m[0]).slice(0, 300)))];
  const gateSteps = events.filter((e) => e.type === "gate.step");
  return {
    model: typeof started?.model === "string" ? started.model : null,
    effort: typeof started?.effort === "string" ? started.effort : null,
    events: events.length,
    status: finished?.status ?? null,
    exit_status: finished?.exit_status ?? null,
    stop_reason: finished?.stop_reason ?? null,
    verdict_done: typeof finished?.verdict?.done === "boolean" ? finished.verdict.done : null,
    verdict_reasons: Array.isArray(finished?.verdict?.reasons) ? finished.verdict.reasons.map((r) => redact(r).slice(0, 200)) : [],
    iterations: iterationCounters.length ? iterationsTotal : null,
    iterations_last_loop: num(counters?.iteration),
    gate_loops: gateLoops,
    budget: num(counters?.budget),
    edits: num(counters?.edits),
    files: num(counters?.files),
    tokens_in: num(ledger?.prompt_tokens) ?? num(tok?.[1]),
    tokens_out: num(ledger?.completion_tokens) ?? num(tok?.[2]),
    tokens_cached: num(ledger?.cache_hit_tokens) ?? num(tok?.[3]) ?? (tok ? 0 : null),
    tokens_reasoning: num(ledger?.reasoning_tokens) ?? num(reasoningTok?.[1]),
    tokens_source: ledger ? "usage-ledger" : tok ? "report tokens line" : "none",
    cost_usd: num(counters?.cost_usd) ?? num(ledger?.cost_usd) ?? num(costLine?.[1]),
    cost_source: counters?.cost_usd != null ? "counters.cost_usd (engine estimate)" : ledger?.cost_usd != null ? "usage-ledger (engine estimate)" : costLine ? "report cost line (engine estimate)" : "none",
    engine_elapsed_ms: num(counters?.elapsed_ms),
    gate_steps: gateSteps.length,
    http_errors: httpErrors
  };
}

const stats = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.length === 0) return { n: 0, mean: null, median: null };
  const s = [...v].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return { n: v.length, mean: Number(mean.toFixed(6)), median: Number(median.toFixed(6)) };
};
const rate = (xs) => {
  const v = xs.filter((x) => typeof x === "boolean");
  return v.length ? { n: v.length, true: v.filter(Boolean).length, rate: Number((v.filter(Boolean).length / v.length).toFixed(3)) } : { n: 0, true: 0, rate: null };
};

function aggregate(runs, arm) {
  const r = runs.filter((x) => x.arm === arm);
  return {
    arm,
    runs: r.length,
    verdict_done: rate(r.map((x) => x.verdict_done)),
    gate_passed: rate(r.map((x) => x.gate_passed)),
    iterations: stats(r.map((x) => x.iterations)),
    edits: stats(r.map((x) => x.edits)),
    tokens_in: stats(r.map((x) => x.tokens_in)),
    tokens_out: stats(r.map((x) => x.tokens_out)),
    tokens_cached: stats(r.map((x) => x.tokens_cached)),
    cost_usd: stats(r.map((x) => x.cost_usd)),
    wall_s: stats(r.map((x) => x.wall_ms / 1000)),
    runs_with_http_errors: r.filter((x) => x.http_errors.length > 0).length
  };
}

const schedule = [];
for (let rep = 1; rep <= REPS; rep += 1) for (const t of TASKS) for (const arm of ["off", "on"]) schedule.push({ task: t, arm, rep });

const startedAt = Date.now();
const balanceAtStart = await balanceUsd();
if (balanceAtStart == null) {
  console.error("ab-reasoning-passback: the balance could not be read - the budget cannot be enforced, nothing run.");
  process.exit(2);
}
const cardStartUsd = num(argValue("start-usd", null)) ?? balanceAtStart;
const runs = [];
let resumedAbStartUsd = null;
if (RESUME && fs.existsSync(OUT)) {
  try {
    const prior = JSON.parse(fs.readFileSync(OUT, "utf8"));
    runs.push(...(prior.runs ?? []));
    resumedAbStartUsd = num(prior.budget?.ab_start_usd);
  } catch {
    // an unreadable file resumes nothing
  }
}
let stop = { reason: "completed", detail: `${schedule.length} runs scheduled` };
// A resumed A/B carries its earlier runs' estimates, so the stop rule and the report count every paid run.
let estimatedSpend = runs.reduce((sum, r) => sum + (Number.isFinite(r.cost_usd) ? r.cost_usd : 0), 0);
let maxRunSpend = 0;

function writeResult(balanceNow) {
  const result = {
    generatedAt: new Date().toISOString(),
    script: "core/tests/tools/ab-reasoning-passback.mjs",
    model: "the companion's task default (no --model); per run: runs[].model",
    models_seen: [...new Set(runs.map((r) => r.model).filter(Boolean))],
    effort: "high",
    thinking_requested: "--effort high (the engine maps it to thinking enabled, reasoning_effort high)",
    max_iterations: 12,
    gate: "per task: tasks[].gate",
    tasks: TASKS.map((t) => ({ id: t.id, kind: t.kind, gate: t.gate })),
    env_note: "engine defaults except RECKON_REASONING_PASSBACK; CLAUDE_PLUGIN_DATA per run (isolation only)",
    repetitions_planned: REPS,
    budget: {
      card_start_usd: cardStartUsd,
      ab_start_usd: resumedAbStartUsd ?? balanceAtStart,
      now_usd: balanceNow,
      card_spent_by_balance_usd: balanceNow == null ? null : Number((cardStartUsd - balanceNow).toFixed(4)),
      ab_estimated_spend_usd: Number(estimatedSpend.toFixed(6)),
      stop_usd: STOP_USD,
      cap_usd: CAP_USD,
      balance_granularity_note: "the provider reports the balance to 0.01 USD"
    },
    stop,
    runs,
    arms: [aggregate(runs, "off"), aggregate(runs, "on")]
  };
  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  if (serialized.includes(apiKey) || /sk-/.test(serialized)) throw new Error("the result contains a key-shaped string - not written");
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, serialized, "utf8");
  return result;
}

for (const { task, arm, rep } of schedule) {
  if (runs.some((r) => r.task === task.id && r.arm === arm && r.rep === rep)) continue;
  const balanceNow = await balanceUsd();
  // The balance moves in 0.01 USD steps (and may lag), so the engine's own estimates are summed beside it and the larger wins.
  const priorSpend = Math.max(0, cardStartUsd - balanceAtStart);
  const spent = Math.max(balanceNow == null ? 0 : cardStartUsd - balanceNow, priorSpend + estimatedSpend);
  if (Date.now() - startedAt > MAX_WALL_MS) {
    stop = { reason: "wall-clock", detail: `--max-wall-min reached before ${task.id}-${arm} rep ${rep}` };
    break;
  }
  if (spent >= STOP_USD) {
    stop = { reason: "budget", detail: `spend ${spent.toFixed(4)} USD reached --stop-usd before ${task.id}-${arm} rep ${rep}` };
    break;
  }
  if (spent + Math.max(maxRunSpend * 1.5, 0.02) > CAP_USD) {
    stop = { reason: "cap-headroom", detail: `spend ${spent.toFixed(4)} USD + the next run could cross --cap-usd before ${task.id}-${arm} rep ${rep}` };
    break;
  }
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-ab-"));
  const repo = path.join(base, "repo");
  const dataDir = path.join(base, "plugin-data");
  fs.mkdirSync(repo, { recursive: true });
  try {
    seedRepo(repo, task.files);
    const seedGate = gateExit(repo, task.gate);
    const env = { ...process.env, CLAUDE_PLUGIN_DATA: dataDir };
    delete env.RECKON_REASONING_PASSBACK;
    if (arm === "on") env.RECKON_REASONING_PASSBACK = "on";
    const t0 = Date.now();
    const r = await runCompanion(
      ["task", "--write", "--events", "--until", task.gate, "--effort", "high", "--max-iterations", "12", "--cwd", repo, "--", task.prompt],
      { cwd: repo, env }
    );
    const wallMs = Date.now() - t0;
    const m = measure(r.stdout, r.stderr, dataDir);
    const after = await balanceUsd();
    const run = {
      task: task.id,
      arm,
      rep,
      companion_exit: r.status,
      timed_out: r.timedOut,
      seed_gate_exit: seedGate,
      gate_passed: gateExit(repo, task.gate) === 0,
      ...m,
      wall_ms: wallMs,
      balance_before_usd: balanceNow,
      balance_after_usd: after,
      stderr_tail: m.events === 0 ? redact(r.stderr).slice(-300) : null
    };
    runs.push(run);
    estimatedSpend += Number.isFinite(run.cost_usd) ? run.cost_usd : 0;
    const runSpend = Math.max(Number.isFinite(run.cost_usd) ? run.cost_usd : 0, balanceNow != null && after != null ? balanceNow - after : 0);
    maxRunSpend = Math.max(maxRunSpend, runSpend);
    writeResult(after);
    console.log(
      `${task.id}-${arm} rep ${rep}: exit ${r.status} done ${run.verdict_done} gate ${run.gate_passed} stop ${run.stop_reason} it ${run.iterations} edits ${run.edits} ` +
        `in ${run.tokens_in} out ${run.tokens_out} cached ${run.tokens_cached} cost ${run.cost_usd} wall ${(wallMs / 1000).toFixed(0)}s balance ${after}`
    );
  } finally {
    try {
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    } catch {
      console.error(`ab-reasoning-passback: left behind a temp folder (${path.basename(base)})`);
    }
  }
}

const final = writeResult(await balanceUsd());
const f = (v, d = 1) => (v == null ? "-" : Number(v).toFixed(d));
console.log("");
console.log("arm | runs | done | gate | iter mean/med | edits mean | in mean | out mean | cached mean | cost mean/med USD | wall mean s | http-err runs");
for (const a of final.arms) {
  console.log(
    [
      a.arm.padEnd(3),
      a.runs,
      `${a.verdict_done.true}/${a.verdict_done.n}`,
      `${a.gate_passed.true}/${a.gate_passed.n}`,
      `${f(a.iterations.mean)}/${f(a.iterations.median)}`,
      f(a.edits.mean),
      f(a.tokens_in.mean, 0),
      f(a.tokens_out.mean, 0),
      f(a.tokens_cached.mean, 0),
      `${f(a.cost_usd.mean, 4)}/${f(a.cost_usd.median, 4)}`,
      f(a.wall_s.mean, 0),
      a.runs_with_http_errors
    ].join(" | ")
  );
}
console.log(`stop: ${final.stop.reason} (${final.stop.detail}); card spend by balance ${final.budget.card_spent_by_balance_usd} USD; engine-estimated A/B spend ${final.budget.ab_estimated_spend_usd} USD`);
console.log(`written to ${path.relative(ROOT, OUT)}`);
