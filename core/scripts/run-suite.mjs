#!/usr/bin/env node
// v3.187.0 (chat-polish, TEST-1): the canonical deterministic suite command, `node core/scripts/run-suite.mjs`.
// Field: the full runs of v3.181.0-v3.185.0 each lost one or more timing tests that pass alone, because the e2e files
// that spawn the real engine competed with ~260 other files for the same CPU. This runner discovers every
// core/tests/*.test.mjs, runs all files outside HEAVY at the bounded default concurrency, then - always, whatever the first group's
// outcome - the HEAVY files at --test-concurrency=1. Every file runs exactly once; nothing is retried or skipped.
// Protocol (read by tools/routines/parity-lib.mjs suiteVerdict): `SUITE start groups 2` before either group, then one
// `SUITE tests N pass P fail F skipped S` after both groups reported a TAP summary. A group without a summary is named
// as incomplete and no aggregate is manufactured. The exit code is nonzero when either child exits nonzero, is killed,
// or printed no summary.
// v3.187.0 (chat-polish, TEST-1, correction round 2; field: the lead's fixture with only the six HEAVY files present):
// an empty parallel list made `node --test` run WITHOUT file arguments, so Node discovered every test file itself and
// the heavy group then ran the same six again - 12 invocations, an aggregate of 12 passes for 6 tests. A child is now
// never started without explicit files: an empty group is reported as `empty, not spawned` with an explicit zero
// result, `spawnGroup` refuses an empty or non-file argument list, and an invalid plan (no files array, a file twice or
// in both groups, no files at all), a thrown spawn, or a spawned group that reports 0 tests for its files fails the run.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readQuotaPolicy, checkTestPlan, assessTestQuotas, readQuotaEvents, readResourceReport } from "./test-quotas.mjs";
import { portPresent } from "./build-ports.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const GROUP_RUNNER = fileURLToPath(new URL("./run-test-group.mjs", import.meta.url));
export const TESTS_DIR = path.join(ROOT, "core", "tests");

// v3.195.0 (field): concurrent CLI/Git/native fixtures slowed the operator's Windows desktop.
// Shared2CPU server runs also lost different native timing ceilings under two
// competing file workers. Lower admission within existing quotas on every host;
// preserve every assertion/file and the historical two-group protocol/names.
export const defaultConcurrency = (_platform = process.platform) => 1;

/** The exact serial set (design.md, TEST-1). A name here that does not exist fails the run. */
export const HEAVY = Object.freeze([
  "idea-e2e.test.mjs",
  "e2e.test.mjs",
  "e2e-workflow.test.mjs",
  "agent-events-stream.test.mjs",
  "gate-baseline.test.mjs",
  "job-status.test.mjs"
]);

// A HEAVY file that belongs to a port lives on that port's branch (port/<name>): absent with its port, it is not missing.
export const HEAVY_PORT = Object.freeze({ "idea-e2e.test.mjs": "idea" });

/** { parallel, heavy } as repo-relative posix paths, every discovered file in exactly one set. */
export function plan(dir = TESTS_DIR, heavy = HEAVY) {
  if (new Set(heavy).size !== heavy.length) throw new Error("run-suite: HEAVY lists a file twice");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".test.mjs")).sort();
  const withPort = (h) => !HEAVY_PORT[h] || portPresent(ROOT, HEAVY_PORT[h]);
  const missing = heavy.filter((h) => !files.includes(h) && withPort(h));
  if (missing.length) throw new Error(`run-suite: HEAVY file(s) missing: ${missing.join(", ")}`);
  const rel = (f) => `core/tests/${f}`;
  return {
    parallel: files.filter((f) => !heavy.includes(f)).map(rel),
    heavy: files.filter((f) => heavy.includes(f)).map(rel)
  };
}

/** The node TAP reporter's top-level summary, or null when the child never printed one. */
export function parseTapSummary(out) {
  const text = String(out ?? "");
  const last = (name) => {
    const all = [...text.matchAll(new RegExp(`^# ${name} (\\d+)\\s*$`, "gm"))];
    return all.length ? Number(all.at(-1)[1]) : null;
  };
  const tests = last("tests");
  const pass = last("pass");
  const fail = last("fail");
  if (tests === null || pass === null || fail === null) return null;
  // A cancelled test (a timeout, a hung subtest) is not a pass; it is counted with the failures.
  return { tests, pass, fail: fail + (last("cancelled") ?? 0), skipped: last("skipped") ?? 0 };
}

// ENG-24: the unchanged host-contract fixture spent15.5s in a cold javac VM.
// Only a known HotSpot javac gets C1; scenario JVMs and explicit options stay intact.
export function testCompilerEnvironment(source = process.env) {
  const env = { ...source }, home = source.JAVA_HOME;
  if (typeof home !== "string" || !home.trim() || !path.isAbsolute(home)) return env;
  const key = Object.keys(source).find(name => name.toLowerCase() === "path");
  const first = String(source[key] ?? "").split(path.delimiter)[0];
  const normalize = value => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  if (!first || normalize(first) !== normalize(path.join(home, "bin"))) return env;
  try {
    const suffix = process.platform === "win32" ? ".exe" : "";
    if (!fs.existsSync(path.join(home, "bin", "javac" + suffix)) || !fs.existsSync(path.join(home, "bin", "java" + suffix))) return env;
    if (!/JVM_VARIANT="Hotspot"/.test(fs.readFileSync(path.join(home, "release"), "utf8"))) return env;
    const explicit = String(source.JDK_JAVAC_OPTIONS ?? "") + " " + String(source.JAVA_TOOL_OPTIONS ?? "");
    if (/(?:-J)?-XX:(?:TieredStopAtLevel=|[+-]TieredCompilation\b|ActiveProcessorCount=|[+-]Use[A-Za-z0-9]*GC\b)/.test(explicit)) return env;
    env.JDK_JAVAC_OPTIONS = (String(source.JDK_JAVAC_OPTIONS ?? "") + " -J-XX:TieredStopAtLevel=1 -J-XX:ActiveProcessorCount=2 -J-XX:+UseSerialGC").trim();
  } catch { /* unknown compiler keeps its original portable environment */ }
  return env;
}

/** One group as a child `node --test --test-reporter=tap`; its stdout is streamed through `echo` and kept for parsing. */
export function spawnGroup({ concurrency, files }, { echo = (d) => process.stdout.write(d), echoErr = (d) => process.stderr.write(d), cwd = ROOT, metricsPath, env: sourceEnv = process.env, spawn: spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    // Without a file argument `node --test` discovers test files by itself; an option-looking "file" changes the run.
    const bad = fileListProblem(files) ?? (Number.isInteger(concurrency) && concurrency > 0 ? null : `invalid concurrency ${concurrency}`);
    if (bad) {
      resolve({ status: null, signal: null, out: "", error: `refused: ${bad}` });
      return;
    }
    const args = [GROUP_RUNNER, `--concurrency=${concurrency}`, ...(metricsPath?[`--metrics-file=${metricsPath}`]:[]), ...files];
    // A runner started from inside a node test process inherits NODE_TEST_CONTEXT, which would turn the child into a
    // subtest reporter with no TAP summary on stdout; the child is always a top-level run.
    const env = testCompilerEnvironment(sourceEnv);
    delete env.NODE_TEST_CONTEXT;
    const child = spawnImpl(process.execPath, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      echo(d);
    });
    child.stderr.on("data", (d) => echoErr(d));
    child.on("error", (err) => resolve({ status: null, signal: null, out, error: err.message }));
    child.on("close", (status, signal) => resolve({ status, signal, out }));
  });
}

/**
 * Runs both groups, in order, always both. `spawnGroup` is injectable so a test can stub the children.
 * Returns { code, aggregate, groups }.
 */
export async function runSuite({ groups, spawnGroup: spawnFn = spawnGroup, write = (s) => process.stdout.write(s) } = {}) {
  write("SUITE start groups 2\n");
  const invalid = planProblem(groups);
  if (invalid) {
    write(`SUITE invalid plan: ${invalid}\n`);
    return { code: 1, aggregate: null, groups: [] };
  }
  const results = [];
  for (const g of groups) {
    if (g.files.length === 0) {
      // Explicitly empty: nothing is spawned (an argument-less `node --test` would discover files on its own).
      const summary = { tests: 0, pass: 0, fail: 0, skipped: 0 };
      write(`SUITE group ${g.name}: empty, not spawned, 0 tests, 0 pass, 0 fail, 0 skipped\n`);
      results.push({ name: g.name, status: 0, signal: null, summary, empty: true });
      continue;
    }
    let r;
    try {
      r = await spawnFn(g);
    } catch (err) {
      r = { status: null, signal: null, out: "", error: `threw ${err?.message ?? err}` };
    }
    r = r && typeof r === "object" ? r : { status: null, signal: null, out: "", error: "no result" };
    const summary = parseTapSummary(r.out);
    const how = r.signal ? `killed by ${r.signal}` : r.error ? `spawn error ${r.error}` : `exit ${r.status ?? "?"}`;
    write(`SUITE group ${g.name}: ${how}, ${summary ? `${summary.tests} tests, ${summary.pass} pass, ${summary.fail} fail, ${summary.skipped} skipped` : "no summary"}\n`);
    results.push({ name: g.name, status: r.status ?? null, signal: r.signal ?? null, summary, empty: false });
  }
  const incomplete = results.filter((r) => !r.summary).map((r) => r.name);
  const failedExit = results.filter((r) => r.status !== 0).map((r) => r.name);
  if (incomplete.length) {
    write(`SUITE incomplete: no summary from group(s) ${incomplete.join(", ")}\n`);
    return { code: 1, aggregate: null, groups: results };
  }
  // A group given files that reports no test at all ran nothing it was asked to (e.g. an unmatched explicit file).
  const ranNothing = results.filter((r) => !r.empty && r.summary.tests === 0).map((r) => r.name);
  const sum = (k) => results.reduce((n, r) => n + r.summary[k], 0);
  const aggregate = { tests: sum("tests"), pass: sum("pass"), fail: sum("fail"), skipped: sum("skipped") };
  if (ranNothing.length) write(`SUITE no tests: group(s) ${ranNothing.join(", ")} reported 0 tests for their files\n`);
  write(`SUITE tests ${aggregate.tests} pass ${aggregate.pass} fail ${aggregate.fail} skipped ${aggregate.skipped}\n`);
  const code = failedExit.length || ranNothing.length || aggregate.fail > 0 ? 1 : 0;
  return { code, aggregate, groups: results };
}

/** Why `files` cannot be handed to `node --test` as explicit file arguments, or null when it can. */
function fileListProblem(files) {
  if (!Array.isArray(files)) return "files is not an array";
  if (files.length === 0) return "no files (node --test would discover files implicitly)";
  const bad = files.find((f) => typeof f !== "string" || f.trim() === "" || f.startsWith("-"));
  if (bad !== undefined) return `not a file path: ${JSON.stringify(bad)}`;
  return null;
}

/** Why `groups` is not a runnable plan, or null. Empty groups are allowed; a file twice or no file at all is not. */
function planProblem(groups) {
  if (!Array.isArray(groups) || groups.length === 0) return "no groups";
  const seen = new Map();
  let total = 0;
  for (const g of groups) {
    if (!g || typeof g !== "object" || typeof g.name !== "string" || g.name === "") return "a group without a name";
    if (!Number.isInteger(g.concurrency) || g.concurrency < 1) return `group ${g.name}: invalid concurrency ${g.concurrency}`;
    if (!Array.isArray(g.files)) return `group ${g.name}: files is not an array`;
    if (g.files.length) {
      const why = fileListProblem(g.files);
      if (why) return `group ${g.name}: ${why}`;
    }
    for (const f of g.files) {
      const key = process.platform === "win32" ? path.resolve(f).toLowerCase() : path.resolve(f);
      if (seen.has(key)) return `${f} is listed twice (groups ${seen.get(key)} and ${g.name})`;
      seen.set(key, g.name);
    }
    total += g.files.length;
  }
  if (total === 0) return "no test files in any group";
  return null;
}

async function main(argv) {
  const p = plan();
  if (argv.includes("--list")) {
    for (const f of p.parallel) process.stdout.write(`parallel ${f}\n`);
    for (const f of p.heavy) process.stdout.write(`heavy ${f}\n`);
    return 0;
  }
  // TEST-3: classification changes are reviewed before launch, never inferred silently from new files.
  const files=[...p.parallel,...p.heavy],policy=readQuotaPolicy(ROOT);
  const admission=checkTestPlan(policy,files,{root:ROOT});
  if(admission.length){process.stderr.write(admission.map(message=>'TEST BUDGET: '+message).join('\n')+'\n');return 1;}
  if (process.env.RECKON_TEST_TIME_SCALE !== undefined) {
    process.stderr.write(`run-suite: RECKON_TEST_TIME_SCALE=${process.env.RECKON_TEST_TIME_SCALE} (test-side wait bounds only)\n`);
  }
  const metricsRoot=path.join(ROOT,'.reckon','test-runs',`${Date.now()}-${process.pid}`);
  fs.mkdirSync(metricsRoot,{recursive:true});
  const { code } = await runSuite({
    spawnGroup: group=>spawnGroup(group,{metricsPath:path.join(metricsRoot,group.name+'.jsonl')}),
    groups: [
      { name: "parallel", concurrency: defaultConcurrency(), files: p.parallel },
      { name: "heavy", concurrency: 1, files: p.heavy }
    ]
  });
  const report=assessTestQuotas(policy,readQuotaEvents(metricsRoot),{root:ROOT,files});
  report.resources=readResourceReport(metricsRoot,{files,root:ROOT});
  if(report.resources.violations>0){report.ok=false;report.errors.push('test process resource safety ceiling exceeded');}
  if(!report.resources.complete){report.ok=false;report.errors.push('missing test worker resource observations');}
  fs.writeFileSync(path.join(metricsRoot,'quotas.json'),JSON.stringify(report,null,2)+'\n');
  process.stdout.write(`TEST BUDGET: ${report.ok?'within limits':'exceeded or incomplete'}; ${report.timing}\n`);
  for(const error of report.errors)process.stderr.write('TEST BUDGET: '+error+'\n');
  return code||!report.ok?1:0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`${err?.message ?? err}\n`);
      process.exitCode = 1;
    }
  );
}
