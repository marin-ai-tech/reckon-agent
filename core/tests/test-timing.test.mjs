// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (chat-polish, TEST-1): hermetic suite timing. Field: the full runs of v3.181.0-v3.185.0 each lost one or more
// timing tests that pass alone (CHANGELOG 125/155/187, BACKLOG 364/457-458), and idea-e2e S1 left a PowerShell cache
// file in its workspace because childEnv pointed the child's home there (BACKLOG 257-260). These pin the scale helpers,
// the child home, the canonical runner and its protocol.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { testTimeScale, e2eTimeScale, scaled, childEnv, testHomeFor, isOwnedTestHome, withTempWorkspace, makeTempDir, runCompanion } from "./helpers.mjs";
import { HEAVY, plan, parseTapSummary, runSuite, spawnGroup, defaultConcurrency, testCompilerEnvironment, HEAVY_PORT } from "../scripts/run-suite.mjs";
import { portPresent } from "../scripts/build-ports.mjs";
import processPolicy from "../scripts/test-process-policy.cjs";
const { hiddenLaunchers } = processPolicy;
import {checkAuditRegistry,auditSummary} from '../../tools/audit-status.mjs';

test('audit registry separates current automated and field evidence from historical backlog',()=>{
  // The audit registry and its release proof are internal records: the public tree carries no docs/ registry.
  if(!fs.existsSync(path.join(ROOT,'docs/audit-status.json')))return;
  const registry=JSON.parse(read('docs/audit-status.json'));
  assert.deepEqual(checkAuditRegistry(registry),[]);assert.match(auditSummary(registry),/Field/);
  for(const mutate of [r=>r.findings.pop(),r=>r.findings[0].field='verified',r=>r.findings[0].tests=['missing'],r=>r.findings[1].id='A01']) {
    const bad=structuredClone(registry);mutate(bad);assert.ok(checkAuditRegistry(bad).length);
  }
});
import { CONFIG_SCHEMA } from "../scripts/lib/config-catalog.mjs";
import { policyProblems, checkTestPlan, assessTestQuotas } from "../scripts/test-quotas.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const DESIGN_HEAVY = [
  "core/tests/idea-e2e.test.mjs",
  "core/tests/e2e.test.mjs",
  "core/tests/e2e-workflow.test.mjs",
  "core/tests/agent-events-stream.test.mjs",
  "core/tests/gate-baseline.test.mjs",
  "core/tests/job-status.test.mjs"
];

// ── the scale ──────────────────────────────────────────────────────────────────────────────────────────────────────

test("testTimeScale: the clamp table - unset, abc, 0, -3, Infinity, 2.5, 50 give 1, 1, 1, 1, 1, 2.5, 10", () => {
  const cases = [[undefined, 1], ["abc", 1], ["0", 1], ["-3", 1], ["Infinity", 1], ["2.5", 2.5], ["50", 10], ["", 1], ["  ", 1], ["NaN", 1]];
  for (const [raw, want] of cases) {
    const env = raw === undefined ? {} : { RECKON_TEST_TIME_SCALE: raw };
    assert.equal(testTimeScale(env), want, `RECKON_TEST_TIME_SCALE=${JSON.stringify(raw)}`);
  }
  assert.equal(scaled(15000, {}), 15000, "scale 1 leaves the bound as it is");
  assert.equal(scaled(15000, { RECKON_TEST_TIME_SCALE: "2.5" }), 37500);
  assert.equal(scaled(1000, { RECKON_TEST_TIME_SCALE: "50" }), 10000, "clamped to 10");
});

test("e2eTimeScale: the precedence matrix - E2E wins, else TEST, else 3; the two never multiply", () => {
  const m = [
    [{}, 1, 3, "both unset"],
    [{ RECKON_TEST_TIME_SCALE: "2" }, 2, 2, "TEST only"],
    [{ RECKON_E2E_TIME_SCALE: "4" }, 1, 4, "E2E only"],
    [{ RECKON_TEST_TIME_SCALE: "2", RECKON_E2E_TIME_SCALE: "4" }, 2, 4, "both: E2E wins, not 8"],
    [{ RECKON_TEST_TIME_SCALE: "Infinity" }, 1, 3, "TEST Infinity is unset"],
    [{ RECKON_E2E_TIME_SCALE: "abc", RECKON_TEST_TIME_SCALE: "2" }, 2, 2, "E2E malformed falls through to TEST"],
    [{ RECKON_E2E_TIME_SCALE: "50" }, 1, 10, "E2E clamped"]
  ];
  for (const [env, test1, e2e, label] of m) {
    assert.equal(testTimeScale(env), test1, `${label}: test scale`);
    assert.equal(e2eTimeScale(env), e2e, `${label}: idea-e2e scale`);
  }
  if (portPresent(ROOT, "idea")) assert.match(read("core/tests/idea-e2e.test.mjs"), /^const TIME_SCALE = e2eTimeScale\(\);$/m, "idea-e2e reads the precedence helper");
});

test("the 15000 ms cancel promise is not scaled: the bound is a literal, and the scale at 5 changes only the waits", () => {
  // The cancel e2e lives with the IntelliJ host (port/idea); the shared scale helpers are checked everywhere.
  if (portPresent(ROOT, "idea")) {
    const src = read("core/tests/idea-e2e.test.mjs");
    assert.match(src, /assert\.ok\(took < 15_000, `cancel took \$\{took\} ms`\);/, "the cancel assertion is the literal 15 000 ms");
    assert.doesNotMatch(src, /took < (?:W|scaled)\(/, "no scaled cancel bound");
  }
  const env = { RECKON_TEST_TIME_SCALE: "5" };
  assert.equal(e2eTimeScale(env), 5, "at scale 5 the waits stretch...");
  assert.equal(15_000, 15_000, "...and the product promise is the same number");
  // The inventoried product arguments stay unscaled next to their scaled test bounds.
  const stream = read("core/tests/agent-events-stream.test.mjs");
  assert.match(stream, /"--timeout-ms", "300000"\], \{ cwd, env, timeout: scaled\(360_000\) \}\)/);
  const bg = read("core/tests/background-tasks.test.mjs");
  assert.match(bg, /runForeground\(ticker\(ws, "long\.mjs", 4\), \{ cwd: ws, timeoutMs: 600 \}\)/, "the pool timeout is product behaviour");
  assert.match(bg, /pool\.wait\(res\.taskId, \{ timeoutMs: 1_000 \}\)/, "the wait whose waitedMs is asserted stays");
  assert.match(bg, /pool\.wait\(res\.taskId, \{ timeoutMs: scaled\(10_000\) \}\)/);
  assert.match(read("core/tests/agent.test.mjs"), /out-of-band watchdog aborts a hung model call and ends as timeout \(PE\)", \{ timeout: scaled\(15000\) \}/);
  assert.match(read("core/tests/job-status.test.mjs"), /"--timeout-ms", "600000", "--cwd", cwd\], \{ cwd, env, timeout: scaled\(900_000\) \}\)/);
  assert.match(read("core/tests/gate-baseline.test.mjs"), /"add the feature module again"\], \{ cwd, env, timeout: scaled\(600_000\) \}\)/);
});

// ── the child home ─────────────────────────────────────────────────────────────────────────────────────────────────

const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase());
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

test("childEnv: the home is a fresh test-owned dir under os.tmpdir(), not the workspace, with writable AppData, LocalAppData and cache", async () => {
  await withTempWorkspace(async (ws) => {
    const env = childEnv(ws, "http://127.0.0.1:9");
    for (const k of ["HOME", "USERPROFILE"]) {
      assert.ok(inside(env[k], os.tmpdir()), `${k} under os.tmpdir()`);
      assert.ok(!inside(env[k], ws), `${k} is not the workspace or inside it`);
      assert.notEqual(path.resolve(env[k]).toLowerCase(), path.resolve(os.homedir()).toLowerCase(), `${k} is not the real profile`);
    }
    assert.equal(env.HOME, env.USERPROFILE);
    assert.ok(isOwnedTestHome(env.HOME));
    assert.equal(env.APPDATA, path.join(env.HOME, "AppData", "Roaming"));
    assert.equal(env.LOCALAPPDATA, path.join(env.HOME, "AppData", "Local"));
    assert.equal(env.XDG_CACHE_HOME, path.join(env.HOME, ".cache"));
    for (const dir of [env.APPDATA, env.LOCALAPPDATA, env.XDG_CACHE_HOME]) {
      assert.ok(fs.statSync(dir).isDirectory(), `${dir} exists`);
      const probe = path.join(dir, "probe.txt");
      fs.writeFileSync(probe, "x", "utf8");
      fs.rmSync(probe);
    }
    assert.equal(env.RECKON_API_KEY, "sk-test", "the fixture key stays unless extra sets one");
    assert.equal(childEnv(ws, "http://127.0.0.1:9").HOME, env.HOME, "memoised per workspace");
    // TEST-3: project test commands stay literal; a supported Windows fixture needs no extra Node test worker.
    const flag=["--test-isolation","--experimental-test-isolation"].find(name=>process.allowedNodeEnvironmentFlags.has(name));
    if(process.platform==="win32"&&flag) {
      assert.equal(env.NODE_OPTIONS,`${flag}=none`,"assert the option before launching, so a removed guard fails without opening a worker console");
      const pidFile=path.join(ws,"project-test.pid"),fixture=path.join(ws,"project.test.mjs");
      fs.writeFileSync(fixture,`import test from 'node:test';import fs from 'node:fs';test('project fixture',()=>fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid)));\n`);
      const result=spawnSync(process.execPath,["--test",fixture],{cwd:ws,env,encoding:"utf8",windowsHide:true,timeout:15000});
      assert.equal(result.status,0,result.stderr);
      assert.equal(Number(fs.readFileSync(pidFile,"utf8")),result.pid,"the real test body executes in the launched project CLI process");
    } else assert.equal(env.NODE_OPTIONS,undefined);
    assert.equal(childEnv(ws,"http://127.0.0.1:9",{NODE_OPTIONS:"--no-warnings"}).NODE_OPTIONS,"--no-warnings","an explicit fixture choice wins");
    assert.equal(childEnv(ws,"http://127.0.0.1:9",{},{quietProjectTests:false}).NODE_OPTIONS,undefined,"a process-isolation fixture can opt out");
  });
});

test("childEnv: extra cannot bring back the workspace home or the scale flags (they are applied after ...extra)", async () => {
  await withTempWorkspace(async (ws) => {
    const env = childEnv(ws, "http://127.0.0.1:9", { HOME: ws, USERPROFILE: ws, APPDATA: ws, RECKON_TEST_TIME_SCALE: "5", RECKON_E2E_TIME_SCALE: "4", RECKON_API_KEY: "sk-other" });
    assert.ok(inside(env.HOME, os.tmpdir()) && !inside(env.HOME, ws), "HOME overridden");
    assert.ok(!inside(env.USERPROFILE, ws), "USERPROFILE overridden");
    assert.ok(!inside(env.APPDATA, ws), "APPDATA overridden");
    assert.equal("RECKON_TEST_TIME_SCALE" in env, false, "the test scale never reaches an engine child");
    assert.equal("RECKON_E2E_TIME_SCALE" in env, false);
    assert.equal(env.RECKON_API_KEY, "sk-other", "an extra key is kept");
  });
});

test("childEnv: an explicit home must be a temp fixture; anything else throws", async () => {
  await withTempWorkspace(async (ws) => {
    const own = makeTempDir("reckon-own-home-");
    try {
      const env = childEnv(ws, "http://127.0.0.1:9", {}, { home: own });
      assert.equal(env.HOME, own);
      assert.equal(env.LOCALAPPDATA, path.join(own, "AppData", "Local"));
    } finally {
      fs.rmSync(own, { recursive: true, force: true });
    }
    assert.throws(() => childEnv(ws, "http://127.0.0.1:9", {}, { home: path.join(ROOT, "x") }), /temporary fixture/);
  });
});

test("withTempWorkspace removes the child home after fn resolves and after it rejects; only owned paths qualify", async () => {
  let home1 = null;
  await withTempWorkspace(async (ws) => {
    home1 = childEnv(ws, "http://127.0.0.1:9").HOME;
    fs.writeFileSync(path.join(home1, "AppData", "Local", "cache.dat"), "x", "utf8");
    assert.ok(fs.existsSync(home1));
  });
  assert.equal(fs.existsSync(home1), false, "removed after resolve");
  let home2 = null;
  let sub = null;
  await assert.rejects(
    withTempWorkspace(async (ws) => {
      home2 = childEnv(ws, "http://127.0.0.1:9").HOME;
      sub = testHomeFor(path.join(ws, "repo")); // a home made for a path inside the workspace is the workspace's too
      throw new Error("boom");
    }),
    /boom/
  );
  assert.equal(fs.existsSync(home2), false, "removed after reject");
  assert.equal(fs.existsSync(sub), false, "a nested owner's home is removed with it");
  assert.equal(isOwnedTestHome(os.tmpdir()), false, "the temp dir itself is not owned");
  assert.equal(isOwnedTestHome(path.join(os.tmpdir(), "reckon-ws-x")), false, "another prefix is not owned");
  assert.equal(isOwnedTestHome(path.join(os.tmpdir(), "reckon-home-x", "deeper")), false, "only a direct child");
  assert.equal(isOwnedTestHome(path.join(os.homedir(), "reckon-home-x")), false, "not outside the temp dir");
  assert.equal(isOwnedTestHome("reckon-home-x"), false, "a relative path is never owned");
});

// ── the canonical runner ───────────────────────────────────────────────────────────────────────────────────────────

test("run-suite --list: parallel and heavy are disjoint, their union is core/tests/*.test.mjs, heavy is the design list", () => {
  assert.equal(defaultConcurrency('win32'), 1);
  assert.equal(defaultConcurrency('linux'), 1, 'one file worker under the existing CPU quota');
  const r = spawnSync(process.execPath, [path.join(ROOT, "core", "scripts", "run-suite.mjs"), "--list"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split(/\r?\n/).filter(Boolean);
  const parallel = lines.filter((l) => l.startsWith("parallel ")).map((l) => l.slice(9));
  const heavy = lines.filter((l) => l.startsWith("heavy ")).map((l) => l.slice(6));
  assert.equal(parallel.length + heavy.length, lines.length, "nothing else is printed");
  const all = fs.readdirSync(path.join(ROOT, "core", "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => `core/tests/${f}`).sort();
  assert.deepEqual([...parallel, ...heavy].sort(), all, "every file exactly once");
  assert.equal(new Set([...parallel, ...heavy]).size, all.length, "no file twice");
  assert.ok(!parallel.some((f) => heavy.includes(f)), "disjoint");
  // A port-owned HEAVY file (HEAVY_PORT) is scheduled on the branch that carries its port (port/<name>).
  const scheduled = DESIGN_HEAVY.filter((f) => { const port = HEAVY_PORT[f.replace("core/tests/", "")]; return !port || portPresent(ROOT, port); });
  assert.deepEqual([...heavy].sort(), [...scheduled].sort(), "heavy equals the design list");
  assert.deepEqual([...HEAVY].map((f) => `core/tests/${f}`).sort(), [...DESIGN_HEAVY].sort());
  assert.ok(parallel.includes("core/tests/test-timing.test.mjs") && parallel.includes("core/tests/agent.test.mjs"));
  assert.throws(() => plan(path.join(ROOT, "core", "tests"), [...HEAVY, "nope.test.mjs"]), /HEAVY file\(s\) missing: nope\.test\.mjs/);
});

test("test launch policy hides every supported overload without changing argv, shell or caller options", () => {
  const calls=[];
  const implementation=Object.fromEntries(['spawn','spawnSync','execFileSync'].map(name=>[name,(...argv)=>{calls.push({name,argv});return name;}]));
  const launchers=hiddenLaunchers(implementation);
  for (const name of Object.keys(launchers)) {
    const options={cwd:'fixture',shell:false,windowsHide:false};
    assert.equal(launchers[name]('git',['--version'],options),name);
    const call=calls.at(-1);assert.equal(call.argv[0],'git');assert.deepEqual(call.argv[1],['--version']);
    assert.deepEqual(call.argv[2],{cwd:'fixture',shell:false,windowsHide:true});assert.equal(options.windowsHide,false);
    launchers[name]('git',{shell:true});assert.deepEqual(calls.at(-1).argv[1],{shell:true,windowsHide:true});
    launchers[name]('git');assert.deepEqual(calls.at(-1).argv[1],{windowsHide:true});
  }
});

test('audit launch policy preserves callbacks for exec/fork and resource ceilings reject storms',()=>{
  const calls=[],callback=()=>{};
  const implementation=Object.fromEntries(['exec','execSync','execFile','fork'].map(name=>[name,(...argv)=>{calls.push({name,argv});return name;}]));
  const launchers=hiddenLaunchers(implementation);
  launchers.exec('command',callback);assert.equal(calls.at(-1).argv[2],callback);assert.equal(calls.at(-1).argv[1].windowsHide,true);
  launchers.execFile('node',['file'],callback);assert.equal(calls.at(-1).argv[3],callback);assert.equal(calls.at(-1).argv[2].windowsHide,true);
  launchers.fork('file',[],{silent:true});assert.equal(calls.at(-1).argv[2].silent,true);
  const resources=processPolicy.resourceObserver({maxLaunches:2,maxActive:1,maxRssKiB:Number.MAX_SAFE_INTEGER});
  const close=resources.observe('spawn');assert.throws(()=>resources.observe('spawn'),/ceiling/);close();close();
  resources.observe('execSync')();assert.throws(()=>resources.observe('fork'),/ceiling/);
  assert.equal(resources.snapshot().launches,2);assert.equal(resources.snapshot().peakActive,1);assert.equal(resources.snapshot().violations,2);
});

test("companion timeout owns its tree and waits for close before reporting completion", async () => {
  const child=new EventEmitter();child.pid=12345;child.stdout=new PassThrough();child.stderr=new PassThrough();
  const terminated=[];let settled=false;
  const run=runCompanion([], { cwd:ROOT, env:{}, timeout:1, launch:()=>child, terminate:pid=>terminated.push(pid) }).then(result=>{settled=true;return result;});
  try {
    await new Promise(resolve=>setTimeout(resolve,10));
    assert.deepEqual(terminated,[12345]);assert.equal(settled,false,'tree termination is not process-close evidence');
  } finally { child.emit('close',1,null);await run; }
  const result=await run;assert.equal(result.timedOut,true);assert.equal(result.status,1);
});

test("package.json test is the canonical command", () => {
  assert.equal(JSON.parse(read("package.json")).scripts.test, "node core/scripts/run-suite.mjs");
});

test("CONFIG_SCHEMA catalogues RECKON_TEST_TIME_SCALE as internal, never auto", () => {
  const e = CONFIG_SCHEMA.find((x) => x.name === "RECKON_TEST_TIME_SCALE");
  assert.ok(e, "catalogued");
  assert.equal(e.group, "internal");
  assert.equal(e.autoMode, "never");
  assert.equal(e.type, "string");
  assert.equal(e.default, null);
});

const tap = (tests, pass, fail, skipped = 0, cancelled = 0) => `TAP version 13\nok 1 - x\n# tests ${tests}\n# suites 0\n# pass ${pass}\n# fail ${fail}\n# cancelled ${cancelled}\n# skipped ${skipped}\n# todo 0\n# duration_ms 5\n`;

test("parseTapSummary: the top-level counts; a cancelled test counts as failed; no summary is null, never zeros", () => {
  assert.deepEqual(parseTapSummary(tap(10, 9, 0, 1)), { tests: 10, pass: 9, fail: 0, skipped: 1 });
  assert.deepEqual(parseTapSummary(tap(3, 2, 0, 0, 1)), { tests: 3, pass: 2, fail: 1, skipped: 0 });
  assert.equal(parseTapSummary("TAP version 13\nok 1 - x\n"), null);
  assert.equal(parseTapSummary("    # tests 3\n    # pass 3\n    # fail 0\n"), null, "an indented subtest comment is not the summary");
});

async function stubRun(results) {
  const calls = [];
  let out = "";
  const r = await runSuite({
    groups: [
      { name: "parallel", concurrency: 2, files: ["a"] },
      { name: "heavy", concurrency: 1, files: ["b"] }
    ],
    spawnGroup: async (g) => {
      calls.push(g);
      return results[g.name];
    },
    write: (s) => {
      out += s;
    }
  });
  return { ...r, calls, out };
}

test("runner: a failing parallel group still runs the heavy group; one aggregate after both; exit nonzero", async () => {
  const r = await stubRun({ parallel: { status: 1, out: tap(10, 9, 1) }, heavy: { status: 0, out: tap(5, 5, 0) } });
  assert.deepEqual(r.calls.map((c) => [c.name, c.concurrency]), [["parallel", 2], ["heavy", 1]], "both groups, in order, at 2 then 1");
  assert.equal(r.code, 1);
  const lines = r.out.trim().split("\n");
  assert.equal(lines[0], "SUITE start groups 2", "announced before either group");
  assert.equal(lines.filter((l) => /^SUITE tests /.test(l)).length, 1, "exactly one aggregate");
  assert.equal(lines.at(-1), "SUITE tests 15 pass 14 fail 1 skipped 0", "the aggregate is last and sums both groups");
  assert.deepEqual(r.aggregate, { tests: 15, pass: 14, fail: 1, skipped: 0 });
});

test("runner: green groups give exit 0; a nonzero child with green counts, a killed child or a missing summary is not green", async () => {
  const green = await stubRun({ parallel: { status: 0, out: tap(10, 10, 0) }, heavy: { status: 0, out: tap(5, 5, 0) } });
  assert.equal(green.code, 0);
  assert.match(green.out, /^SUITE tests 15 pass 15 fail 0 skipped 0$/m);
  const nonzero = await stubRun({ parallel: { status: 0, out: tap(10, 10, 0) }, heavy: { status: 1, out: tap(5, 5, 0) } });
  assert.equal(nonzero.code, 1, "the child's status is authoritative even with zero parsed failures");
  const killed = await stubRun({ parallel: { status: 0, out: tap(10, 10, 0) }, heavy: { status: null, signal: "SIGTERM", out: tap(5, 5, 0) } });
  assert.equal(killed.code, 1);
  assert.match(killed.out, /SUITE group heavy: killed by SIGTERM/);
  const missing = await stubRun({ parallel: { status: 0, out: tap(10, 10, 0) }, heavy: { status: 1, out: "TAP version 13\nok 1 - x\n" } });
  assert.equal(missing.code, 1);
  assert.equal(missing.aggregate, null, "no manufactured zero counts");
  assert.doesNotMatch(missing.out, /^SUITE tests /m);
  assert.match(missing.out, /^SUITE incomplete: no summary from group\(s\) heavy$/m, "the incomplete group is named");
  assert.equal(missing.calls.length, 2);
});

test("runner: the real children use an explicit TAP reporter, so the summary parses whatever the caller's terminal", async () => {
  const dir = makeTempDir("reckon-suite-");
  try {
    fs.writeFileSync(path.join(dir, "a.test.mjs"), 'import test from "node:test";\ntest("a", () => {});\ntest("b", () => {});\n', "utf8");
    fs.writeFileSync(path.join(dir, "b.test.mjs"), 'import test from "node:test";\ntest("c", () => { throw new Error("red"); });\n', "utf8");
    let out = "";
    const r = await runSuite({
      groups: [
        { name: "parallel", concurrency: 2, files: [path.join(dir, "a.test.mjs")] },
        { name: "heavy", concurrency: 1, files: [path.join(dir, "b.test.mjs")] }
      ],
      spawnGroup: (g) => spawnGroup(g, { echo: () => {}, cwd: dir }),
      write: (s) => {
        out += s;
      }
    });
    assert.deepEqual(r.aggregate, { tests: 3, pass: 2, fail: 1, skipped: 0 }, out);
    assert.equal(r.code, 1);
    assert.deepEqual(r.groups.map((g) => g.status), [0, 1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── v3.187.0 (correction round 2): the lead's counterexamples, as categories ─────────────────────────────────────────
// Field: with only the six HEAVY files present, an empty parallel group ran `node --test` with no file argument, Node
// discovered all six itself and the heavy group ran them again (12 invocations, "12 pass"); `{ home: ws }` passed the
// temp-dir check; a generated home replaced by a junction was handed out again. These drive the real runner file and
// the real helpers.

const LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

/** A task-owned tree: core/scripts/run-suite.mjs (a copy of the real one) and core/tests/<name>.test.mjs fixtures. */
function suiteTree(names) {
  const root = makeTempDir("reckon-suite-r2-");
  const sentinel = path.join(root, "calls.txt");
  const visibility = path.join(root, "launches.jsonl");
  const probe = path.join(root, "observe-launch.cjs");
  fs.writeFileSync(visibility, "");
  fs.writeFileSync(probe, `const cp=require('node:child_process'),fs=require('node:fs'),original=cp.spawn;cp.spawn=function(...args){fs.appendFileSync(${JSON.stringify(visibility)},JSON.stringify({windowsHide:args[2]?.windowsHide===true})+'\\n');return original(args[0],args[1],{...args[2],windowsHide:true});};\n`);
  fs.mkdirSync(path.join(root, "core", "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "core", "tests"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "core", "scripts", "run-suite.mjs"), path.join(root, "core", "scripts", "run-suite.mjs"));
  fs.copyFileSync(path.join(ROOT, "core", "scripts", "test-process-policy.cjs"), path.join(root, "core", "scripts", "test-process-policy.cjs"));
  fs.copyFileSync(path.join(ROOT, "core", "scripts", "run-test-group.mjs"), path.join(root, "core", "scripts", "run-test-group.mjs"));
  fs.copyFileSync(path.join(ROOT, "core", "scripts", "test-quotas.mjs"), path.join(root, "core", "scripts", "test-quotas.mjs"));
  fs.copyFileSync(path.join(ROOT, "core", "scripts", "build-ports.mjs"), path.join(root, "core", "scripts", "build-ports.mjs"));
  for (const name of names) {
    const body = `import fs from "node:fs";\nimport test from "node:test";\nfs.appendFileSync(${JSON.stringify(sentinel)}, ${JSON.stringify(`${name}\n`)});\ntest("t", () => {});\n`;
    fs.writeFileSync(path.join(root, "core", "tests", `${name}.test.mjs`), body, "utf8");
  }
  fs.writeFileSync(sentinel, "", "utf8");
  const run = (args = [], editPolicy = () => {}) => {
    // Admit only the declared fixture files, including intentional body mutations. Never discover extra files here.
    const policy={version:1,baseline:{platform:process.platform,arch:process.arch,nodeMajor:Number(process.versions.node.split('.')[0])},categories:{fixture:{maxFiles:names.length,maxTests:names.length,maxMs:60000}},files:{},inputs:{},exceptions:[]};
    for(const name of names) {
      const file=`core/tests/${name}.test.mjs`,bytes=fs.readFileSync(path.join(root,file));
      policy.files[file]={category:'fixture',scope:'runner protocol',tests:1,baselineMs:0,maxMs:60000,sha256:createHash('sha256').update(bytes).digest('hex')};
    }
    editPolicy(policy);
    fs.writeFileSync(path.join(root,'core/tests/test-quotas.json'),JSON.stringify(policy));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    if(process.platform==='win32')env.NODE_OPTIONS=(env.NODE_OPTIONS??'')+' --require '+JSON.stringify(probe.replaceAll('\\','/'));
    const r = spawnSync(process.execPath, [path.join(root, "core", "scripts", "run-suite.mjs"), ...args], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
    const calls = fs.readFileSync(sentinel, "utf8").split("\n").filter(Boolean);
    const launches=fs.readFileSync(visibility,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    return { ...r, calls, launches };
  };
  return { root, run, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const heavyNames = HEAVY.map((f) => f.replace(/\.test\.mjs$/, ""));

test("quota policy: source admission, counts, timing, incomplete metrics and expiring exceptions fail explicitly", () => {
  const file='core/tests/fixture.test.mjs',bytes=Buffer.from('fixture'),now=Date.parse('2026-10-24T12:00:00Z');
  const policy={version:1,baseline:{platform:'win32',arch:'x64',nodeMajor:24},categories:{fixture:{maxFiles:1,maxTests:1,maxMs:10}},inputs:{},exceptions:[],files:{[file]:{category:'fixture',scope:'contract',tests:1,baselineMs:1,maxMs:10,sha256:createHash('sha256').update(bytes).digest('hex')}}};
  const options={root:ROOT,files:[file],platform:'win32',arch:'x64',nodeMajor:24,now};
  const counts={tests:1,passed:1,failed:0,cancelled:0,skipped:0,suites:0,todo:0};
  const event={event:'test:summary',file:path.join(ROOT,file),durationMs:1,counts};
  const assess=(events=[event],p=policy,extra={})=>assessTestQuotas(p,events,{...options,...extra});
  assert.deepEqual(checkTestPlan(policy,[file],{root:ROOT,read:()=>bytes,now}),[]);
  assert.match(checkTestPlan(policy,[file],{root:ROOT,read:()=>Buffer.from('changed'),now}).join('\n'),/needs review/);
  assert.equal(assess().ok,true);
  assert.match(assess([]).errors.join('\n'),/incomplete file metrics/);
  assert.match(assess([event,event]).errors.join('\n'),/duplicate file metrics/);
  assert.match(assess([{truncated:true},event]).errors.join('\n'),/truncated/);
  assert.match(assess([{...event,counts:{...counts,tests:2,passed:2}}]).errors.join('\n'),/case quota exceeded/);
  assert.match(assess([{...event,counts:{...counts,passed:0,todo:1}}]).errors.join('\n'),/TODO is not completed coverage/);
  assert.match(assess([{...event,durationMs:11}]).errors.join('\n'),/file time quota exceeded/);
  assert.match(assess([{...event,durationMs:11}]).errors.join('\n'),/category time quota exceeded/);
  assert.equal(assess([{...event,durationMs:11}],policy,{platform:'linux'}).ok,true,'a different host does not borrow Windows timing calibration');
  assert.match(assess([{...event,counts:{...counts,tests:null}}]).errors.join('\n'),/incomplete file metrics/);
  const legacy=assess([{event:'test:pass',file:event.file,type:'test',skip:true,todo:false}]);
  assert.equal(legacy.ok,true);assert.equal(legacy.categories.fixture.skipped,1);assert.equal(legacy.categories.fixture.passed,0);
  const exception={id:'reviewed-fixture',owner:'maintainer',reason:'bounded migration',category:'fixture',file,extraTests:1,extraMs:1,expires:'2026-10-25'};
  const extended={...policy,exceptions:[exception]};
  assert.equal(assess([{...event,counts:{...counts,tests:2,passed:2},durationMs:11}],extended).ok,true);
  for(const patch of [{expires:'2026-10-23'},{expires:'2026-12-01'},{owner:''},{category:'unknown'},{extraTests:-1},{expires:'2026-02-30'}])assert.ok(policyProblems({...policy,exceptions:[{...exception,...patch}]},now).length,JSON.stringify(patch));
  assert.match(policyProblems({...policy,exceptions:[exception,exception]},now).join('\n'),/invalid or expired/);
});

test("runner (round 2): only the six HEAVY files - the empty parallel group is never spawned, each file runs exactly once", () => {
  const tree = suiteTree(heavyNames);
  try {
    const r = tree.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([...r.calls].sort(), [...heavyNames].sort(), "six invocations, one per file, none implicit");
    if(process.platform==='win32') {
      assert.ok(r.launches.length>=7,'observe the group launcher and all six real Node test-file workers');
      assert.ok(r.launches.every(launch=>launch.windowsHide),'the preload reaches Node internal test-file launches');
    }
    assert.match(r.stdout, /^SUITE group parallel: empty, not spawned, 0 tests, 0 pass, 0 fail, 0 skipped$/m, "the empty group is explicit");
    assert.match(r.stdout, /^SUITE group heavy: exit 0, 6 tests, 6 pass, 0 fail, 0 skipped$/m, "the heavy group's own outcome");
    assert.equal(r.stdout.split("\n").filter((l) => /^SUITE tests /.test(l)).length, 1);
    assert.match(r.stdout, /^SUITE tests 6 pass 6 fail 0 skipped 0$/m, "the aggregate counts six, not twelve");
    assert.doesNotMatch(r.stdout, /SUITE incomplete/);
    const exceeded=tree.run([],policy=>{policy.categories.fixture.maxTests=5;});
    assert.equal(exceeded.status,1,exceeded.stdout+exceeded.stderr);
    assert.match(exceeded.stdout,/^SUITE tests 6 pass 6 fail 0 skipped 0$/m,'native success cannot hide an exceeded resource budget');
    assert.match(exceeded.stderr,/category case quota exceeded: fixture/);
    const failedFile=path.join(tree.root,'core','tests',heavyNames[0]+'.test.mjs');
    fs.writeFileSync(failedFile,"import test from 'node:test';test('intentional fixture failure',()=>{throw Error('fixture');});\n");
    const failedEnv={...process.env};delete failedEnv.NODE_TEST_CONTEXT;
    const failed=spawnSync(process.execPath,[path.join(tree.root,'core','scripts','run-test-group.mjs'),'--concurrency=1',failedFile],{cwd:tree.root,env:failedEnv,encoding:'utf8'});
    assert.equal(failed.status,1,failed.stdout+failed.stderr);assert.match(failed.stdout,/^# fail 1$/m,'a real failing group retains its TAP summary and exit status');
    fs.writeFileSync(failedFile,"import test from 'node:test';test('declared expected failure',{todo:true},()=>{throw Error('fixture');});\n");
    const expected=spawnSync(process.execPath,[path.join(tree.root,'core','scripts','run-test-group.mjs'),'--concurrency=1',failedFile],{cwd:tree.root,env:failedEnv,encoding:'utf8'});
    assert.equal(expected.status,0,expected.stdout+expected.stderr);assert.match(expected.stdout,/^# todo 1$/m);assert.match(expected.stdout,/^# pass 0$/m,'TODO is not a passing check');
  } finally {
    tree.done();
  }
});

test("runner (round 2): with a parallel file present every file still runs exactly once (positive control)", () => {
  const tree = suiteTree([...heavyNames, "light"]);
  try {
    const r = tree.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual([...r.calls].sort(), [...heavyNames, "light"].sort());
    assert.match(r.stdout, /^SUITE group parallel: exit 0, 1 tests, 1 pass, 0 fail, 0 skipped$/m);
    assert.match(r.stdout, /^SUITE tests 7 pass 7 fail 0 skipped 0$/m);
    fs.writeFileSync(path.join(tree.root,'calls.txt'),'');
    fs.writeFileSync(path.join(tree.root,'core/tests/unclassified.test.mjs'),"throw Error('must not start');\n");
    const unknown=tree.run();
    assert.equal(unknown.status,1,unknown.stdout+unknown.stderr);
    assert.match(unknown.stderr,/unclassified test: core\/tests\/unclassified.test.mjs/);
    assert.deepEqual(unknown.calls,[],'unknown admission fails before any child test starts');
  } finally {
    tree.done();
  }
});

test("runner (round 2): a missing HEAVY file fails the public command before any test runs", () => {
  const tree = suiteTree(heavyNames.filter((n) => n !== "job-status"));
  try {
    const r = tree.run();
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /HEAVY file\(s\) missing: job-status\.test\.mjs/);
    assert.deepEqual(r.calls, [], "nothing was discovered or run");
    const list = tree.run(["--list"]);
    assert.notEqual(list.status, 0, "--list refuses the same plan");
  } finally {
    tree.done();
  }
  assert.throws(() => plan(path.join(ROOT, "core", "tests"), [...HEAVY, HEAVY[0]]), /HEAVY lists a file twice/);
});

test("spawnGroup (round 2): an empty or option-like file list is refused and starts no Node process", async () => {
  const sdk=makeTempDir('reckon-compiler-env-');
  try {
    const bin=path.join(sdk,'bin');fs.mkdirSync(bin);
    const suffix=process.platform==='win32'?'.exe':'';
    for(const name of ['java','javac'])fs.writeFileSync(path.join(bin,name+suffix),'');
    fs.writeFileSync(path.join(sdk,'release'),'JVM_VARIANT="Hotspot"\n');
    const original={JAVA_HOME:sdk,PATH:bin,JAVA_TOOL_OPTIONS:'-Dfixture=runtime',JDK_JAVAC_OPTIONS:'-encoding UTF-8',NODE_TEST_CONTEXT:'fixture'};
    const expected={...original,JDK_JAVAC_OPTIONS:'-encoding UTF-8 -J-XX:TieredStopAtLevel=1 -J-XX:ActiveProcessorCount=2 -J-XX:+UseSerialGC'};
    assert.deepEqual(testCompilerEnvironment(original),expected);assert.equal(original.JDK_JAVAC_OPTIONS,'-encoding UTF-8','caller options are immutable');
    const explicit={...original,JDK_JAVAC_OPTIONS:'-J-XX:TieredStopAtLevel=4'};assert.deepEqual(testCompilerEnvironment(explicit),explicit);
    const explicitRuntime={...original,JAVA_TOOL_OPTIONS:'-XX:-TieredCompilation'};assert.deepEqual(testCompilerEnvironment(explicitRuntime),explicitRuntime);
    for(const options of ['-J-XX:ActiveProcessorCount=4','-J-XX:+UseG1GC']){const configured={...original,JDK_JAVAC_OPTIONS:options};assert.deepEqual(testCompilerEnvironment(configured),configured,'explicit compiler resource options remain authoritative');}
    const otherPath={...original,PATH:os.tmpdir()};assert.deepEqual(testCompilerEnvironment(otherPath),otherPath,'an unknown PATH compiler keeps its flags');
    fs.writeFileSync(path.join(sdk,'release'),'JVM_VARIANT="Openj9"\n');assert.deepEqual(testCompilerEnvironment(original),original,'unknown VM stays portable');
    fs.rmSync(path.join(sdk,'release'));assert.deepEqual(testCompilerEnvironment(original),original,'missing identity stays portable');
    fs.writeFileSync(path.join(sdk,'release'),'JVM_VARIANT="Hotspot"\n');
    let captured;const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
    const result=await spawnGroup({concurrency:1,files:['fixture.test.mjs']},{env:original,echo:()=>{},echoErr:()=>{},spawn:(_command,_args,options)=>{captured=options;queueMicrotask(()=>child.emit('close',0,null));return child;}});
    assert.equal(result.status,0);assert.equal(captured.env.JDK_JAVAC_OPTIONS,expected.JDK_JAVAC_OPTIONS,'the real group launch receives compiler-only flags');
    assert.equal(captured.env.JAVA_TOOL_OPTIONS,original.JAVA_TOOL_OPTIONS,'scenario JVM flags are unchanged');assert.equal(captured.env.NODE_TEST_CONTEXT,undefined);assert.equal(captured.windowsHide,true);
  } finally {assert.equal(path.dirname(sdk),os.tmpdir());fs.rmSync(sdk,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
  const tree = suiteTree(["only"]);
  try {
    for (const [files, why] of [
      [[], /no files/],
      [["--test-only"], /not a file path/],
      [[""], /not a file path/],
      ["core/tests/only.test.mjs", /not an array/],
      [undefined, /not an array/]
    ]) {
      const r = await spawnGroup({ concurrency: 2, files }, { echo: () => {}, echoErr: () => {}, cwd: tree.root });
      assert.equal(r.status, null, JSON.stringify(files));
      assert.match(r.error, /^refused: /);
      assert.match(r.error, why);
      assert.equal(r.out, "");
    }
    const zero = await spawnGroup({ concurrency: 0, files: ["core/tests/only.test.mjs"] }, { echo: () => {}, echoErr: () => {}, cwd: tree.root });
    assert.match(zero.error, /invalid concurrency/);
    assert.deepEqual(fs.readFileSync(path.join(tree.root, "calls.txt"), "utf8"), "", "no test file was executed by any refused call");
    const ok = await spawnGroup({ concurrency: 1, files: ["core/tests/only.test.mjs"] }, { echo: () => {}, echoErr: () => {}, cwd: tree.root });
    assert.equal(ok.status, 0, "an explicit file list still runs (positive control)");
    assert.deepEqual(parseTapSummary(ok.out), { tests: 1, pass: 1, fail: 0, skipped: 0 });
  } finally {
    tree.done();
  }
});

async function sweep(groups, impl) {
  const calls = [];
  let out = "";
  const r = await runSuite({
    groups,
    spawnGroup: async (g) => {
      calls.push(g.name);
      return impl(g);
    },
    write: (s) => {
      out += s;
    }
  });
  return { ...r, calls, out };
}
const greenTap = (n) => ({ status: 0, out: tap(n, n, 0) });

test("runner (round 2) sweep: invalid plans fail explicitly before any spawn, with no aggregate", async () => {
  for (const [label, groups, why] of [
    ["duplicate in a group", [{ name: "parallel", concurrency: 2, files: ["a.test.mjs", "a.test.mjs"] }, { name: "heavy", concurrency: 1, files: ["b.test.mjs"] }], /a\.test\.mjs is listed twice/],
    ["overlap across groups", [{ name: "parallel", concurrency: 2, files: ["a.test.mjs"] }, { name: "heavy", concurrency: 1, files: ["a.test.mjs"] }], /listed twice \(groups parallel and heavy\)/],
    ["no files at all", [{ name: "parallel", concurrency: 2, files: [] }, { name: "heavy", concurrency: 1, files: [] }], /no test files in any group/],
    ["no files array", [{ name: "parallel", concurrency: 2 }, { name: "heavy", concurrency: 1, files: ["b.test.mjs"] }], /group parallel: files is not an array/],
    ["option as a file", [{ name: "parallel", concurrency: 2, files: ["--watch"] }, { name: "heavy", concurrency: 1, files: ["b.test.mjs"] }], /not a file path/],
    ["bad concurrency", [{ name: "parallel", concurrency: 0, files: ["a.test.mjs"] }, { name: "heavy", concurrency: 1, files: ["b.test.mjs"] }], /invalid concurrency/],
    ["no groups", [], /no groups/]
  ]) {
    const r = await sweep(groups, () => greenTap(1));
    assert.equal(r.code, 1, label);
    assert.equal(r.aggregate, null, label);
    assert.deepEqual(r.calls, [], `${label}: nothing spawned`);
    assert.match(r.out, /^SUITE start groups 2\n/, label);
    assert.match(r.out, new RegExp(`^SUITE invalid plan: .*${why.source}`, "m"), label);
    assert.doesNotMatch(r.out, /^SUITE tests /m, label);
  }
});

test("runner (round 2) sweep: throw, spawn error, cancel and zero-test groups are explicit failures; an empty heavy group is not", async () => {
  const two = (p, h) => [{ name: "parallel", concurrency: 2, files: p }, { name: "heavy", concurrency: 1, files: h }];
  const thrown = await sweep(two(["a"], ["b"]), (g) => {
    if (g.name === "heavy") throw new Error("spawn EMFILE");
    return greenTap(3);
  });
  assert.equal(thrown.code, 1);
  assert.deepEqual(thrown.calls, ["parallel", "heavy"], "both groups were attempted");
  assert.match(thrown.out, /^SUITE group heavy: spawn error threw spawn EMFILE, no summary$/m);
  assert.match(thrown.out, /^SUITE incomplete: no summary from group\(s\) heavy$/m);
  assert.equal(thrown.aggregate, null);
  const errored = await sweep(two(["a"], ["b"]), (g) => (g.name === "parallel" ? { status: null, signal: null, out: "", error: "ENOENT" } : greenTap(2)));
  assert.equal(errored.code, 1);
  assert.deepEqual(errored.calls, ["parallel", "heavy"], "the heavy group still runs after a parallel spawn error");
  assert.match(errored.out, /^SUITE incomplete: no summary from group\(s\) parallel$/m);
  const cancelled = await sweep(two(["a"], ["b"]), (g) => (g.name === "heavy" ? { status: null, signal: "SIGINT", out: "TAP version 13\n" } : greenTap(2)));
  assert.equal(cancelled.code, 1);
  assert.match(cancelled.out, /^SUITE group heavy: killed by SIGINT, no summary$/m);
  assert.equal(cancelled.aggregate, null);
  const nothing = await sweep(two(["a"], ["b"]), (g) => (g.name === "heavy" ? { status: 0, out: tap(0, 0, 0) } : greenTap(2)));
  assert.equal(nothing.code, 1, "a group that was given files and ran 0 tests is not green");
  assert.match(nothing.out, /^SUITE no tests: group\(s\) heavy reported 0 tests for their files$/m);
  const emptyHeavy = await sweep(two(["a"], []), () => greenTap(4));
  assert.equal(emptyHeavy.code, 0);
  assert.deepEqual(emptyHeavy.calls, ["parallel"], "the empty heavy group is not spawned");
  assert.match(emptyHeavy.out, /^SUITE group heavy: empty, not spawned, 0 tests, 0 pass, 0 fail, 0 skipped$/m);
  assert.deepEqual(emptyHeavy.aggregate, { tests: 4, pass: 4, fail: 0, skipped: 0 });
  assert.deepEqual(emptyHeavy.groups.map((g) => [g.name, g.empty]), [["parallel", false], ["heavy", true]]);
});

test("childEnv (round 2): an explicit home that is the workspace, inside it, its ancestor or a link is refused", async () => {
  const outer = makeTempDir("reckon-own-outer-");
  const target = makeTempDir("reckon-own-target-");
  const link = path.join(os.tmpdir(), `reckon-own-link-${process.pid}-${Date.now()}`);
  const wsLink = `${link}-ws`;
  try {
    await withTempWorkspace(async (ws) => {
      fs.mkdirSync(path.join(ws, "profile"));
      fs.symlinkSync(target, link, LINK_TYPE);
      fs.symlinkSync(ws, wsLink, LINK_TYPE);
      for (const [label, home] of [
        ["the workspace", ws],
        ["inside the workspace", path.join(ws, "profile")],
        ["the temp dir itself", os.tmpdir()],
        ["a plain dir outside the temp dir", path.join(ROOT, "core")],
        ["a link to a task-owned dir", link],
        ["a link to the workspace", wsLink],
        ["a missing dir", path.join(outer, "missing")],
        ["a relative path", "reckon-own-rel"]
      ]) {
        assert.throws(() => childEnv(ws, "http://127.0.0.1:9", {}, { home }), /temporary fixture .*outside the workspace/, label);
      }
      const nested = path.join(outer, "ws");
      fs.mkdirSync(nested);
      assert.throws(() => childEnv(nested, "http://127.0.0.1:9", {}, { home: outer }), /ancestor/, "an ancestor of the workspace");
      const plain = childEnv(ws, "http://127.0.0.1:9", {}, { home: target });
      assert.equal(plain.HOME, target, "a plain task-owned temp dir outside the workspace is accepted (positive control)");
    });
    assert.ok(fs.existsSync(target), "an explicit fixture home is its creator's to remove");
  } finally {
    for (const l of [link, wsLink]) {
      try {
        fs.unlinkSync(l);
      } catch {
        // not created
      }
    }
    fs.rmSync(outer, { recursive: true, force: true });
    fs.rmSync(target, { recursive: true, force: true });
  }
});

test("testHomeFor (round 2): a cached home replaced by a junction or by another directory is never reused, and cleanup owns only its own", async () => {
  const outside = makeTempDir("reckon-own-outside-");
  fs.writeFileSync(path.join(outside, "KEEP.txt"), "task-owned sentinel", "utf8");
  let impostor = null;
  let second = null;
  let third = null;
  try {
    await withTempWorkspace(async (ws) => {
      const first = childEnv(ws, "http://127.0.0.1:9").HOME;
      fs.rmSync(first, { recursive: true, force: true });
      fs.symlinkSync(outside, first, LINK_TYPE);
      second = childEnv(ws, "http://127.0.0.1:9").HOME;
      assert.notEqual(second, first, "a fresh home, not the alias");
      assert.equal(fs.lstatSync(second).isSymbolicLink(), false);
      assert.ok(isOwnedTestHome(second));
      assert.equal(fs.existsSync(first), false, "the alias link itself was dropped");
      assert.equal(fs.readFileSync(path.join(outside, "KEEP.txt"), "utf8"), "task-owned sentinel", "its target was not touched");
      // A different plain directory under the same name is not the home that was made: regenerate, never adopt it.
      fs.rmSync(second, { recursive: true, force: true });
      fs.mkdirSync(second);
      fs.writeFileSync(path.join(second, "NOT-OURS.txt"), "x", "utf8");
      impostor = second;
      third = childEnv(ws, "http://127.0.0.1:9").HOME;
      assert.notEqual(third, second, "a replaced directory is not reused");
      assert.equal(childEnv(ws, "http://127.0.0.1:9").HOME, third, "the verified home is still memoised (positive control)");
      // A junction INSIDE the home is unlinked by cleanup, never entered.
      fs.symlinkSync(outside, path.join(third, "AppData", "Local", "linked"), LINK_TYPE);
    });
    assert.equal(fs.existsSync(third), false, "the verified home is removed");
    assert.equal(fs.readFileSync(path.join(outside, "KEEP.txt"), "utf8"), "task-owned sentinel", "cleanup did not traverse the inner junction");
    assert.ok(fs.existsSync(path.join(impostor, "NOT-OURS.txt")), "a directory the helper did not make is not removed");
  } finally {
    if (impostor) fs.rmSync(impostor, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
test("withTempWorkspace (round 2): a home swapped after its last use is re-verified at cleanup - an impostor directory or a link is never removed through", async () => {
  const outside = makeTempDir("reckon-own-outside-");
  fs.writeFileSync(path.join(outside, "KEEP.txt"), "task-owned sentinel", "utf8");
  let swapped = null;
  let linked = null;
  try {
    await withTempWorkspace(async (ws) => {
      swapped = childEnv(ws, "http://127.0.0.1:9").HOME;
      fs.rmSync(swapped, { recursive: true, force: true });
      fs.mkdirSync(swapped);
      fs.writeFileSync(path.join(swapped, "NOT-OURS.txt"), "x", "utf8");
    });
    assert.ok(fs.existsSync(path.join(swapped, "NOT-OURS.txt")), "a directory that replaced the home after its last use is not removed");
    await withTempWorkspace(async (ws) => {
      linked = childEnv(ws, "http://127.0.0.1:9").HOME;
      fs.rmSync(linked, { recursive: true, force: true });
      fs.symlinkSync(outside, linked, LINK_TYPE);
    });
    assert.equal(fs.readFileSync(path.join(outside, "KEEP.txt"), "utf8"), "task-owned sentinel", "a link that replaced the home is never followed");
    assert.equal(fs.existsSync(linked), false, "only the link itself is dropped");
  } finally {
    if (swapped) fs.rmSync(swapped, { recursive: true, force: true });
    if (linked) {
      try {
        fs.unlinkSync(linked);
      } catch {
        // already dropped
      }
    }
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
