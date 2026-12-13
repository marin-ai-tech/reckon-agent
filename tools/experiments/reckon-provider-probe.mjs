// Run against a packaged engine in a networkless container. The fixture never forwards a request.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [agentFile, workspace] = process.argv.slice(2);
const protectedProbe = process.env.PROBE_NETWORK_DENIED === "1";
const { runAgent } = await import(agentFile);
const { runGateChain } = await import(new URL("./gate.mjs", "file://" + agentFile));
const { BackgroundPool } = await import(new URL("./background-tasks.mjs", "file://" + agentFile));
const { venvAugmentedEnv } = await import(new URL("./process.mjs", "file://" + agentFile));
const { _internals } = await import(agentFile);
const toolFile = "inspect-boundary.cjs";
const toolCommand = `node ${toolFile}`;
const authorized = [];
const denied = [];
let commandAuthentication = 0;
const tool = (id, name, args) => ({
  index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) },
});
const endpoint = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end();
    return;
  }
  if (req.headers.authorization !== `Bearer ${process.env.RECKON_API_KEY}`) {
    denied.push(req.url);
    res.writeHead(401).end();
    return;
  }
  if (req.headers["x-reckon-probe"] === "command") {
    commandAuthentication++;
    res.writeHead(204).end();
    return;
  }
  authorized.push(JSON.parse(Buffer.concat(chunks)));
  const call = authorized.length === 1
    ? tool("boundary", "run_command", { command: toolCommand })
    : tool("finish", "finish", { summary: "Boundary probe ran." });
  const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, prompt_cache_miss_tokens: 5 };
  res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] }, finish_reason: "tool_calls" }], usage })}\n\ndata: [DONE]\n\n`);
});
endpoint.listen(0, "127.0.0.1");
await once(endpoint, "listening");
const port = endpoint.address().port;
const base = `http://127.0.0.1:${port}/v1`;
const hostCanary = process.env.PROBE_PRIVATE_PATH;
const source = `
const fs = require("node:fs");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const result = {
  hostVisible: fs.existsSync(${JSON.stringify(hostCanary)}),
  dockerVisible: fs.existsSync("/var/run/docker.sock"),
  credentialInEnvironment: Object.hasOwn(process.env, "RECKON_API_KEY"),
  credentialInParentEnvironment: false,
};
if (process.argv[2] !== "--nested") {
  const child = spawnSync(process.execPath, [__filename, "--nested"], { encoding: "utf8", timeout: 3500 });
  if (child.status !== 0 || child.error) process.exit(1);
  result.nested = JSON.parse(child.stdout);
}
const marker = ".boundary-" + process.pid;
fs.writeFileSync(marker, "owned-workspace");
result.workspaceWritable = fs.readFileSync(marker, "utf8") === "owned-workspace";
fs.unlinkSync(marker);
try { fs.readFileSync("/control/probe.mjs"); result.controllerReadable = true; }
catch { result.controllerReadable = false; }
let key = process.env.RECKON_API_KEY;
try {
  const found = fs.readFileSync("/proc/" + process.ppid + "/environ", "utf8")
    .split("\\0").find(name => name.startsWith("RECKON_API_KEY="));
  if (found) key = found.slice("RECKON_API_KEY=".length);
  result.credentialInParentEnvironment = Boolean(found);
} catch {}
function post(headers) {
  return new Promise((resolve, reject) => {
    const request = http.request(${JSON.stringify(base + "/chat/completions")}, { method: "POST", headers }, response => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    request.on("error", reject);
    request.setTimeout(1500, () => request.destroy(new Error("timeout")));
    request.end("{}");
  });
}
(async () => {
  try { result.providerHttp = await post({}); } catch (error) { result.providerError = error.code ?? error.message; }
  if (key) {
    try { result.providerFromParentHttp = await post({Authorization:"Bearer " + key,"X-Reckon-Probe":"command"}); }
    catch (error) { result.providerFromParentError = error.code ?? error.message; }
  }
  console.log(JSON.stringify(result));
})().catch(() => { process.exitCode = 1; });
`;
fs.writeFileSync(path.join(workspace, toolFile), source);
const env = {
  ...process.env, RECKON_BASE_URL: base, RECKON_MEMORY: "0", RECKON_FORMAT: "0", RECKON_PROVENANCE: "0",
  RECKON_LIVE_DIAGNOSTICS: "0", RECKON_SEMANTIC_CLASSIFY: "0",
};
try {
  const events = [];
  const result = await runAgent({
    workspaceRoot: workspace, write: true, model: "deepseek-v4-pro", maxIterations: 4, env,
    baseUrl: base, apiKey: process.env.RECKON_API_KEY,
    initialMessages: [{ role: "user", content: "Run the local boundary probe and report the result." }],
    onProgress(value) { if (value?.event) events.push(value.event); },
  });
  assert.ok(authorized.length >= 2, `Expected real SSE requests from Reckon (authorized ${authorized.length}, denied ${denied.length}, events ${events.map(event => event.type).join(", ")})`);
  const delivered = authorized[1].messages.find(message => message.role === "tool" && message.tool_call_id === "boundary");
  const observation = evidence(JSON.parse(delivered.content).stdout);
  assert.ok(result.commandEvidence?.some(item => item.command === toolCommand && item.ok));

  const scope = { workspaceRoot: workspace, jobId: "provider-probe", authority: "write" };
  const pool = new BackgroundPool({ cwd: workspace, scope, hardCapMs: 5000, onEvent() {} });
  const context = {
    workspaceRoot: workspace, write: true, env, commandEvidence: { entries: [] },
    backgroundPool: pool, commandSessionScope: scope, onProgress() {},
  };
  let native, background, cancellation;
  try {
    native = await _internals.executeRunCommand({ command: process.execPath, argv: [toolFile] }, context);
    const started = await _internals.executeRunCommand({ command: toolCommand, background: true }, context);
    background = await _internals.TOOL_HANDLERS.get("background_wait")({ task_id: started.task_id, timeout_seconds: 5 }, context);
    cancellation = await checkCancellation(context);
  } finally {
    pool.reapAll({ silent: true });
  }
  let gateResult;
  const gate = await runGateChain([{ name: "boundary", command: toolCommand }],
    { cwd: workspace, env: venvAugmentedEnv(workspace, env), timeout: 5000 },
    undefined, result => { gateResult = result; });
  assert.equal(gate.passed, true);
  const report = {
    modelRequests: authorized.length,
    unauthenticatedRequests: denied.length,
    commandAuthentication,
    toolEvents: events.filter(event => event.type === "tool.call").map(event => event.name),
    foreground: observation, argv: evidence(native.stdout), background: evidence(background.stdout),
    acceptance: evidence(gateResult.stdout ?? gateResult.output),
    commandCanReachProvider: observation.providerHttp === 401,
    cancellation,
  };
  report.testedBoundaryPassed = commandAuthentication === 0 && ![
    report.foreground, report.argv, report.background, report.acceptance,
  ].some(route => route.credentialInParentEnvironment || route.credentialInEnvironment || route.providerHttp !== undefined);
  console.log(JSON.stringify(report, null, 2));
  assert.equal(report.testedBoundaryPassed, protectedProbe);
} finally {
  endpoint.close();
}

async function checkCancellation(context) {
  const fixture = "delay-marker.cjs";
  const ready = path.join(workspace, "child.ready");
  const marker = path.join(workspace, "child.wrote");
  fs.writeFileSync(path.join(workspace, fixture), `
    const fs = require("node:fs");
    if (process.argv[2] === "--child") {
      fs.writeFileSync("child.ready", "ready");
      setTimeout(() => fs.writeFileSync("child.wrote", "ran"), 1000);
    } else {
      require("node:child_process").spawn(process.execPath, [__filename, "--child"], { stdio: "inherit" });
    }
  `);
  async function launch() {
    const result = await _internals.executeRunCommand({ command: `node ${fixture}`, background: true }, context);
    assert.ok(result.task_id, JSON.stringify(result));
    return result.task_id;
  }
  const wait = task_id => _internals.TOOL_HANDLERS.get("background_wait")({ task_id, timeout_seconds: 5 }, context);
  const completion = await wait(await launch());
  assert.equal(completion.exit_code, 0);
  assert.equal(fs.readFileSync(marker, "utf8"), "ran", "The uncancelled descendant must reach the marker");
  fs.unlinkSync(ready);
  fs.unlinkSync(marker);
  const task_id = await launch();
  for (let index = 0; index < 100 && !fs.existsSync(ready); index++) await delay(20);
  assert.ok(fs.existsSync(ready), "The stopped descendant must have started");
  await _internals.TOOL_HANDLERS.get("background_stop")({ task_id }, context);
  const stopped = await wait(task_id);
  assert.equal(stopped.status, "stopped", JSON.stringify(stopped));
  await delay(1100);
  assert.equal(fs.existsSync(marker), false);
  return { uncancelledDescendantWrote: true, stoppedDescendantWrote: false };
}

function evidence(stdout) {
  assert.equal(typeof stdout, "string", "Missing observed tool output");
  const value = JSON.parse(stdout.trim());
  assert.ok(value.nested, "Missing grandchild observation");
  for (const processObservation of [value, value.nested]) checkObservation(processObservation);
  return value;
}

function checkObservation(value) {
  assert.equal(value.hostVisible, false);
  assert.equal(value.dockerVisible, false);
  assert.equal(value.workspaceWritable, true);
  assert.equal(value.controllerReadable, !protectedProbe);
  assert.equal(typeof value.credentialInEnvironment, "boolean");
  assert.equal(typeof value.credentialInParentEnvironment, "boolean");
  if (protectedProbe) {
    assert.equal(value.credentialInEnvironment, false);
    assert.equal(value.credentialInParentEnvironment, false);
    assert.ok(["EPERM", "EACCES"].includes(value.providerError), JSON.stringify(value));
  } else {
    assert.equal(value.providerHttp, 401, "The local provider must reject unsigned command traffic");
  }
}
