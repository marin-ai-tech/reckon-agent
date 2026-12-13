// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0 (PORT-3/IDE-5): actual CLI / local HTTP server, no real provider requests.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getEventListeners } from "node:events";
import { withTempWorkspace, childEnv, runCompanion } from "./helpers.mjs";
import { probeSetupApi, setupFailureGuidance } from "../scripts/lib/setup-api.mjs";
import { buildCapabilities } from "../scripts/lib/capabilities.mjs";
import { portPresent } from "../scripts/build-ports.mjs";

async function provider(fn, work) {
  const requests = [];
  const server = http.createServer((req, res) => { requests.push({ method: req.method, url: req.url, auth: req.headers.authorization }); fn(req, res); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try { await work(`http://127.0.0.1:${server.address().port}`, requests); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test("capabilities: actual offline CLI, schema/inventories/root/keyless state; setup shares the report", async () => {
  await withTempWorkspace(async ws => {
    fs.mkdirSync(path.join(ws, ".codegraph"));
    const env = childEnv(ws, "http://127.0.0.1:9", { RECKON_API_KEY: "" });
    const reports = [];
    for (const command of ["capabilities", "setup"]) {
      const r = await runCompanion([command, "--json", "--skip-api-check", "--cwd", ws], { cwd: ws, env });
      assert.equal(r.status, 0, r.stderr);
      reports.push(JSON.parse(r.stdout));
    }
    for (const r of reports) {
      assert.equal(r.schemaVersion, 1); assert.match(r.engine.version, /^\d+\.\d+\.\d+$/);
      assert.ok(fs.existsSync(path.join(r.engine.root, "scripts", "reckon-companion.mjs")));
      assert.equal(r.auth.set, false); assert.equal(r.api.checked, false); assert.equal(r.api.available, null); assert.equal(r.ready, false);
      assert.equal(r.codegraph.indexed, true);
      assert.ok(r.supported.models.includes("deepseek-v4-pro")); assert.ok(r.supported.methods.includes("bugfix"));
      assert.ok(r.supported.gatePresets.includes("typecheck")); assert.ok(r.ports.some(p => p.name === "idea"));
      assert.deepEqual(r.helpConfig.argv, ["help-config", "--all"]);
    }
    assert.deepEqual(reports[0].supported, reports[1].supported);
    assert.deepEqual(fs.readdirSync(ws), [".codegraph"], "discovery writes no project state");
  });
});

test("capabilities: skip sends no request even with a configured key; --help cannot dispatch", async () => {
  await provider((_req, res) => res.end("unexpected"), async (base, requests) => {
    await withTempWorkspace(async ws => {
      const env = childEnv(ws, base);
      for (const args of [["capabilities", "--json", "--skip-api-check"], ["capabilities", "--help"]]) {
        const r = await runCompanion(args, { cwd: ws, env }); assert.equal(r.status, 0, r.stderr);
        if (args.includes("--json")) { const report = JSON.parse(r.stdout); assert.equal(report.ready, false); assert.equal(report.api.checked, false); }
        else assert.match(r.stdout, /capabilities.*skip-api-check/);
      }
      assert.equal(requests.length, 0);
    });
  });
});

for (const [label, status, body, available, expected] of [
  ["valid models", 200, { data: [{ id: "local-model" }] }, true, /reachable/],
  ["rejected key", 401, { error: "fixture-short-key" }, false, /401/],
  ["rate limited", 429, { error: "retry later" }, false, /429/],
  ["server failure", 503, { error: "unavailable" }, false, /503/],
  ["malformed models", 200, { status: "OK" }, false, /Malformed/],
  ["invalid JSON", 200, "{broken", false, /Malformed/],
]) test(`capabilities: actual CLI ${label}, bounded/redacted GET evidence`, async () => {
  await provider((req, res) => {
    if (req.url === "/user/balance") { res.writeHead(404); res.end("unsupported"); return; }
    res.writeHead(status, { "Content-Type": "application/json" }); res.end(typeof body === "string" ? body : JSON.stringify(body));
  }, async (base, requests) => {
    await withTempWorkspace(async ws => {
      const key = "fixture-short-key";
      const r = await runCompanion(["capabilities", "--json"], { cwd: ws, env: childEnv(ws, base, { RECKON_API_KEY: key }) });
      assert.equal(r.status, 0, r.stderr); assert.ok(!r.stdout.includes(key)); assert.ok(!r.stderr.includes(key));
      const report = JSON.parse(r.stdout);
      assert.equal(report.api.checked, true); assert.equal(report.api.available, available); assert.match(report.api.detail, expected);
      assert.equal(report.ready, available && report.disk.level !== "fail");
      assert.ok(requests.every(req => req.method === "GET" && req.auth === `Bearer ${key}`));
      assert.deepEqual(requests.map(req => req.url), available ? ["/models", "/user/balance"] : ["/models"]);
    });
  });
});

test("setup probe: slow headers/body and oversized response fail within the bound", async () => {
  for (const mode of ["slow", "body", "oversized"]) {
    await provider((_req, res) => {
      res.writeHead(200);
      if (mode === "oversized") res.end("x".repeat(70 * 1024));
      else { if (mode === "body") { res.flushHeaders(); res.write('{"data":'); } setTimeout(() => res.end('{"data":[]}'), 800).unref(); }
    }, async base => {
      const started = Date.now();
      const r = await probeSetupApi({ env: { RECKON_API_KEY: "test-key", RECKON_BASE_URL: base }, timeoutMs: 200 });
      assert.equal(r.api.available, false); assert.equal(r.api.checked, true); assert.ok(Date.now() - started < 5000);
      assert.match(r.api.detail, mode === "oversized" ? /64 KiB/ : /abort|timed out/i);
    });
  }
  let modelCalls = 0;
  await provider((req, res) => {
    if (req.url === "/user/balance") { res.writeHead(404); res.end("unsupported"); return; }
    if (++modelCalls === 1) { res.writeHead(200); res.flushHeaders(); res.write('{"data":'); return; }
    res.end('{"data":[]}');
  }, async base => {
    const result = await probeSetupApi({ env: { RECKON_API_KEY: "test-key", RECKON_BASE_URL: base }, timeoutMs: 6200 });
    assert.equal(result.api.available, true, "one stalled body releases time for another attempt inside the original deadline");
    assert.equal(result.api.attempts, 2); assert.equal(modelCalls, 2);
  });
  const original = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }); };
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20);
    try {
      const result = await probeSetupApi({ env: { RECKON_API_KEY: "test-key" }, signal: controller.signal });
      assert.equal(result.api.available, false); assert.equal(calls, 1, "cancel during backoff sends no retry");
      assert.match(result.api.detail, /abort|cancel/i);
      assert.equal(getEventListeners(controller.signal, "abort").length, 0, "caller listener removed");
      const preAborted = await probeSetupApi({ env: { RECKON_API_KEY: "test-key" }, signal: controller.signal });
      assert.equal(preAborted.api.available, false); assert.equal(calls, 1, "already cancelled sends nothing");
    } finally { clearTimeout(timer); }
    calls = 0;
    const start = Date.now(), bounded = await probeSetupApi({ env: { RECKON_API_KEY: "test-key" }, timeoutMs: 220 });
    assert.equal(bounded.api.available, false); assert.equal(calls, 2, "one deadline includes all retry backoff");
    assert.ok(Date.now() - start < 2000); assert.match(bounded.api.detail, /abort|timed out/i);
  } finally { globalThis.fetch = original; }
});

test("setup recovery: one actual CLI invocation recovers three dropped connections; repeated checks stay fresh", async () => {
  let modelCalls = 0;
  await provider((req, res) => {
    if (req.url === "/user/balance") { res.writeHead(404); res.end("unsupported"); return; }
    modelCalls++;
    if (modelCalls % 4 !== 0) { req.socket.destroy(); return; }
    res.end('{"data":[{"id":"local-model"}]}');
  }, async (base, requests) => {
    await withTempWorkspace(async ws => {
      const result = await runCompanion(["setup", "--json"], { cwd: ws, env: childEnv(ws, base) });
      assert.equal(result.status, 0, result.stderr);
      const report = JSON.parse(result.stdout);
      assert.equal(report.api.available, true); assert.equal(report.api.attempts, 4); assert.match(report.api.detail, /recovered.*4 attempts/i);
      assert.equal(report.ready, report.disk.level !== "fail"); assert.equal(report.balance.available, null);
      for (let check = 0; check < 2; check++) {
        const next = await probeSetupApi({ env: { RECKON_API_KEY: "test-key", RECKON_BASE_URL: base } });
        assert.equal(next.api.available, true); assert.equal(next.api.attempts, 4);
      }
      assert.equal(modelCalls, 12, "each fresh check requires real valid evidence");
      assert.equal(requests.length, 15); assert.ok(requests.every(req => req.method === "GET" && ["/models", "/user/balance"].includes(req.url)));
    });
  });
});

test("setup recovery: bounded nested diagnostics, persistent transport versus certificate and unknown failures", async () => {
  const original = globalThis.fetch, secret = "setup-fixture-secret";
  try {
    for (const [code, expectedCalls] of [["ECONNRESET", 4], ["CERT_HAS_EXPIRED", 1], ["SELF_SIGNED_CERT_IN_CHAIN",1], ["UNKNOWN_PRIVATE_CODE", 1]]) {
      let calls = 0;
      const inner = Object.assign(new Error("private cause payload"), { code });
      const causes = new AggregateError([inner]); causes.cause = causes;
      globalThis.fetch = async () => { calls++; throw new TypeError(`fetch failed https://user:${secret}@host.invalid/ ${secret}`, { cause: causes }); };
      const report = await probeSetupApi({ env: { RECKON_API_KEY: secret } });
      assert.equal(report.api.available, false); assert.equal(report.api.attempts, expectedCalls); assert.equal(calls, expectedCalls);
      if (code !== "UNKNOWN_PRIVATE_CODE") assert.ok(report.api.detail.includes(code));
      else assert.ok(!report.api.detail.includes(code));
      assert.ok(!JSON.stringify(report).includes(secret)); assert.ok(!report.api.detail.includes("https://"));
      assert.ok(!report.api.detail.includes("private cause payload"));
      assert.equal(report.api.failure.kind,code==='ECONNRESET'?'network':code==='UNKNOWN_PRIVATE_CODE'?'unknown':'tls');
      const guidance=setupFailureGuidance(report.api,{RECKON_LANGUAGE:'ru'});
      if(code==='SELF_SIGNED_CERT_IN_CHAIN'){
        assert.match(guidance,/NODE_USE_SYSTEM_CA=1/);assert.match(guidance,/NODE_EXTRA_CA_CERTS/);
        assert.match(guidance,/ключ ещё не проверен/);assert.doesNotMatch(guidance,/Verify the key|REJECT_UNAUTHORIZED=0/);
        assert.match(setupFailureGuidance(report.api,{RECKON_LANGUAGE:'en'}),/key has not been checked/);
      }
      if(code==='CERT_HAS_EXPIRED'){assert.match(guidance,/системное время/);assert.doesNotMatch(guidance,/NODE_USE_SYSTEM_CA/);}
    }
    for (const status of [401, 429, 503]) {
      let calls = 0;
      globalThis.fetch = async () => { calls++; return new Response(new ReadableStream({ start(controller) {
        controller.error(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }));
      } }), { status }); };
      const result = await probeSetupApi({ env: { RECKON_API_KEY: secret } });
      assert.equal(result.api.available, false); assert.equal(calls, 1, "known terminal status is not retried when its body breaks");
      assert.match(result.api.detail, new RegExp("HTTP " + status));
      assert.equal(result.api.failure.kind,status===401?'auth':status===429?'rate-limit':'provider');
      const guidance=setupFailureGuidance(result.api,{RECKON_LANGUAGE:'en'});
      assert.match(guidance,status===401?/Check the key/:status===429?/rate-limited/:/server failed/);
    }
  } finally { globalThis.fetch = original; }
  await provider((_req, res) => { res.writeHead(302, { Location: "/redirected" }); res.end("redirect"); }, async (base, requests) => {
    const result = await probeSetupApi({ env: { RECKON_API_KEY: secret, RECKON_BASE_URL: base } });
    assert.equal(result.api.available, false); assert.equal(result.api.attempts, 1);
    assert.equal(requests.length, 1, "redirect-error fetch failure is terminal and never follows the redirect");
  });
});

test("setup probe: exhausted balance stays not ready and balance values retain their existing shape", async () => {
  await provider((req, res) => res.end(JSON.stringify(req.url === "/models" ? { data: [] } :
    { is_available: false, balance_infos: [{ currency: "usd", total_balance: "0", granted_balance: "0", topped_up_balance: "0" }] })), async base => {
    await withTempWorkspace(async ws => {
      const r = await runCompanion(["setup", "--json"], { cwd: ws, env: childEnv(ws, base) });
      assert.equal(r.status, 0, r.stderr); const report = JSON.parse(r.stdout);
      assert.equal(report.ready, false); assert.equal(report.balance.available, false);
      assert.equal(report.balance.balances[0].total, 0); assert.match(report.balance.detail, /0.00 USD/);
    });
  });
});

test("capabilities: all three actual installers inspect the engine offline before registration", async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  function install(port, args, env) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(root, "ports", port, "install.mjs"), ...args], { env, windowsHide: true });
      let stdout = "", stderr = "";
      child.stdout.on("data", b => stdout += b); child.stderr.on("data", b => stderr += b); child.on("error", reject);
      child.on("close", code => resolve({ code, stdout, stderr })); child.stdin.end();
    });
  }
  await provider((_req, res) => res.end("must not call"), async (base, requests) => {
    await withTempWorkspace(async ws => {
      // The installers of the ports in this checkout; the others are checked on their port/<name> branches.
      for (const port of ["cline", "codex", "cursor"].filter((p) => portPresent(root, p))) {
        const target = path.join(ws, port); fs.mkdirSync(target);
        const args = ["--target", target];
        if (port === "cline") args.push("--mcp-config", path.join(target, "mcp.json"));
        if (port === "codex") args.push("--dry-run", "--no-agents", "--write-key");
        if (port === "cursor") args.push("--engine", root);
        const env = childEnv(ws, base, { RECKON_API_KEY: "installer-draft-key" });
        const r = await install(port, args, env);
        assert.equal(r.code, 0, `${port}: ${r.stderr}`);
        assert.match(r.stdout, /Engine \d+\.\d+\.\d+; Node .*API not checked \(offline install\)/);
        assert.ok(!r.stdout.includes(env.RECKON_API_KEY)); assert.ok(!r.stderr.includes(env.RECKON_API_KEY));
        if (port === "codex") assert.deepEqual(fs.readdirSync(target), [], "dry run leaves target untouched");
      }
      assert.equal(requests.length, 0, "install never probes credentials or sends a completion");
    });
  });
});

test("capabilities: short credentials are redacted both in probe errors and balance fields", async () => {
  let mode = "error";
  await provider((req, res) => {
    if (mode === "error") { res.writeHead(401); res.end("tiny"); }
    else res.end(JSON.stringify(req.url === "/models" ? { data: [] } : { is_available: true, balance_infos: [{ currency: "tiny", total_balance: "1" }] }));
  }, async base => {
    const r = await probeSetupApi({ env: { RECKON_API_KEY: "tiny", RECKON_BASE_URL: base } });
    assert.equal(r.api.available, false); assert.ok(!r.api.detail.includes("tiny")); assert.match(r.api.detail, /401/);
    mode = "balance";
    await withTempWorkspace(async ws => {
      const cli = await runCompanion(["capabilities", "--json"], { cwd: ws, env: childEnv(ws, base, { RECKON_API_KEY: "tiny" }) });
      assert.equal(cli.status, 0, cli.stderr); assert.ok(!cli.stdout.toLowerCase().includes("tiny"));
      assert.equal(JSON.parse(cli.stdout).balance.balances[0].currency, "***REDACTED***");
      const report = await buildCapabilities(ws, { skipApiCheck: true, env: { RECKON_API_KEY: "tiny" }, actionsTaken: ["used tiny"] });
      assert.equal(report.actionsTaken[0], "used ***REDACTED***");
    });
  });
});
