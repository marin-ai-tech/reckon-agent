#!/usr/bin/env node
// Smoke test for the Reckon MCP server: drives the JSON-RPC handshake over stdio and a safe
// tools/call (reckon_status — no API/model run), asserting the protocol shapes. No the MCP host needed.
//
// Usage: node ports/codex/scripts/smoke-mcp.mjs

import path from "node:path";
import process from "node:process";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, "..", "reckon", "mcp-server.mjs");

const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "inherit"], env: process.env });

let buf = "";
const pending = new Map();
let failures = 0;

function send(id, method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
}

function expect(label, cond) {
  process.stdout.write(`${cond ? "PASS" : "FAIL"}  ${label}\n`);
  if (!cond) failures += 1;
}

function onResponse(msg) {
  const handler = pending.get(msg.id);
  if (handler) {
    pending.delete(msg.id);
    handler(msg);
  }
}

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    try { onResponse(JSON.parse(line)); } catch { /* ignore */ }
  }
});

function rpc(id, method, params) {
  return new Promise((resolve) => {
    pending.set(id, resolve);
    send(id, method, params);
  });
}

(async () => {
  // 1. initialize
  const init = await rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
  expect("initialize returns protocolVersion", typeof init.result?.protocolVersion === "string");
  expect("initialize advertises tools capability", !!init.result?.capabilities?.tools);
  expect("initialize serverInfo.name === deepseek", init.result?.serverInfo?.name === "reckon");

  // notifications/initialized (no response expected)
  send(undefined, "notifications/initialized", {});

  // 2. tools/list
  const list = await rpc(2, "tools/list", {});
  const tools = list.result?.tools || [];
  const names = tools.map((t) => t.name);
  const expected = ["reckon_review", "reckon_adversarial_review", "reckon_rescue", "reckon_status", "reckon_result", "reckon_cancel", "reckon_steer", "reckon_memory", "reckon_refine", "reckon_advise", "reckon_skills", "reckon_setup"];
  expect(`tools/list has all 12 tools (${names.length})`, expected.every((n) => names.includes(n)));
  expect("reckon_rescue requires task", tools.find((t) => t.name === "reckon_rescue")?.inputSchema?.required?.includes("task"));
  const rescueProps = tools.find((t) => t.name === "reckon_rescue")?.inputSchema?.properties || {};
  expect("reckon_rescue exposes auto + config_answers", !!rescueProps.auto && !!rescueProps.config_answers);
  expect("reckon_rescue exposes tier + patch_only (engine 3.2+)", !!rescueProps.tier && !!rescueProps.patch_only);
  const advProps = tools.find((t) => t.name === "reckon_adversarial_review")?.inputSchema?.properties || {};
  expect("reckon_adversarial_review exposes panel (engine 3.2+)", !!advProps.panel);

  // 2b. tools/call reckon_advise (pure recommender — no API, no workspace)
  const advise = await rpc(20, "tools/call", { name: "reckon_advise", arguments: {} });
  const adviseText = advise.result?.content?.[0]?.text || "";
  let interviewOk = false;
  try { const q = JSON.parse(adviseText); interviewOk = Array.isArray(q) && q.length > 0 && !!q[0].question; } catch {}
  expect("advise returns interview questions JSON", interviewOk && advise.result?.isError !== true);

  // 2c. tools/call reckon_skills list (reads .reckon/skills, no API)
  const skills = await rpc(21, "tools/call", { name: "reckon_skills", arguments: { workspace: process.cwd() } });
  const skillsText = skills.result?.content?.[0]?.text || "";
  let skillsOk = false;
  try { skillsOk = Array.isArray(JSON.parse(skillsText)); } catch {}
  expect("skills list returns JSON array", skillsOk && skills.result?.isError !== true);
  const skillsBad = await rpc(22, "tools/call", { name: "reckon_skills", arguments: { action: "promote" } });
  expect("skills promote without name is rejected", skillsBad.result?.isError === true);
  const prune = await rpc(23, "tools/call", { name: "reckon_skills", arguments: { action: "prune", workspace: process.cwd() } });
  expect("skills prune runs without name", prune.result?.isError !== true && (prune.result?.content?.[0]?.text || "").length > 0);

  // 3. tools/call reckon_status (safe — reads the job registry, no API)
  const status = await rpc(3, "tools/call", { name: "reckon_status", arguments: { workspace: process.cwd() } });
  expect("status call returns content array", Array.isArray(status.result?.content));
  expect("status content is text", status.result?.content?.[0]?.type === "text");
  expect("status not an error", status.result?.isError !== true);

  // 4. unknown method -> error
  const unknown = await rpc(4, "no/such/method", {});
  expect("unknown method returns JSON-RPC error", unknown.error?.code === -32601);

  child.stdin.end();
  child.kill();
  process.stdout.write(failures === 0 ? "\nALL PASS\n" : `\n${failures} FAILURE(S)\n`);
  process.exit(failures === 0 ? 0 : 1);
})();

setTimeout(() => {
  process.stdout.write("TIMEOUT — server did not respond in 60s\n");
  child.kill();
  process.exit(1);
}, 60000);
