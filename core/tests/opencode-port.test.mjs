// SPDX-License-Identifier: AGPL-3.0-or-later
// ports/opencode: the installer writes the documented OpenCode configuration (mcp.servers.reckon, type local, command
// as an array) without a secret, merges into an existing strict-JSON config, never rewrites a JSONC one, copies the
// commands and the subagent idempotently; every command names a tool the shared MCP server really exposes; and the
// port's own server copy answers the MCP handshake.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withTempWorkspace } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = path.join(ROOT, "ports", "opencode");
const INSTALL = path.join(PORT, "install.mjs");
const SERVER = path.join(PORT, "reckon", "mcp-server.mjs");
const KEY = "sk-opencode-port-fixture-key";

function install(target, args = [], env = {}) {
  return spawnSync(process.execPath, [INSTALL, "--target", target, ...args], {
    encoding: "utf8",
    env: { ...process.env, RECKON_API_KEY: KEY, XDG_CONFIG_HOME: path.join(target, ".xdg"), ...env },
    timeout: 60_000
  });
}

test("opencode install: the documented V2 MCP block, no secret, commands, subagent and AGENTS.md, idempotent", () => withTempWorkspace((ws) => {
  const dry = install(ws, ["--dry-run"]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.deepEqual(fs.readdirSync(ws).filter((n) => n !== ".xdg"), [], "a dry run writes nothing");
  const r = install(ws);
  assert.equal(r.status, 0, r.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(ws, "opencode.json"), "utf8"));
  assert.equal(config.$schema, "https://opencode.ai/config.json");
  const server = config.mcp.servers.reckon;
  assert.equal(server.type, "local");
  assert.ok(Array.isArray(server.command) && server.command.length === 2, "command is an array: executable and server");
  assert.equal(path.resolve(server.command[1]), SERVER);
  assert.ok(fs.existsSync(server.command[1]), "the registered server exists");
  assert.equal(server.environment.RECKON_WORKSPACE, ws);
  assert.equal(server.environment.RECKON_API_KEY, "{env:RECKON_API_KEY}", "the key is referenced, never written");
  assert.ok(!fs.readFileSync(path.join(ws, "opencode.json"), "utf8").includes(KEY));
  assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY));
  const commands = fs.readdirSync(path.join(ws, ".opencode", "commands")).sort();
  assert.deepEqual(commands, fs.readdirSync(path.join(PORT, "commands")).sort());
  assert.ok(fs.existsSync(path.join(ws, ".opencode", "agents", "reckon-rescue.md")));
  const agents = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
  assert.match(agents, /<!-- reckon:start -->[\s\S]*reckon_rescue[\s\S]*<!-- reckon:end -->/);
  const again = install(ws);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /Commands\s+: up to date/);
  assert.match(again.stdout, /already present/);
  assert.equal(fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8"), agents, "the AGENTS.md section is not added twice");
}));

test("opencode install: merges into a strict-JSON config with a backup; never rewrites a JSONC config", () => withTempWorkspace((ws) => {
  const before = { $schema: "https://opencode.ai/config.json", model: "provider/model", mcp: { servers: { other: { type: "local", command: ["x"] } } } };
  fs.writeFileSync(path.join(ws, "opencode.json"), JSON.stringify(before));
  const r = install(ws, ["--no-commands", "--no-agents"]);
  assert.equal(r.status, 0, r.stderr);
  const after = JSON.parse(fs.readFileSync(path.join(ws, "opencode.json"), "utf8"));
  assert.equal(after.model, "provider/model", "unrelated settings are kept");
  assert.deepEqual(after.mcp.servers.other, before.mcp.servers.other, "other servers are kept");
  assert.equal(after.mcp.servers.reckon.type, "local");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ws, "opencode.json.bak"), "utf8")), before);
  const jsonc = path.join(ws, "jsonc");
  fs.mkdirSync(jsonc);
  const original = "// keep this comment\n{ \"model\": \"provider/model\" }\n";
  fs.writeFileSync(path.join(jsonc, "opencode.jsonc"), original);
  const j = install(jsonc, ["--no-commands", "--no-agents"]);
  assert.equal(j.status, 0, j.stderr);
  assert.equal(fs.readFileSync(path.join(jsonc, "opencode.jsonc"), "utf8"), original, "a JSONC config is never rewritten");
  assert.ok(!fs.existsSync(path.join(jsonc, "opencode.json")));
  assert.match(j.stdout, /never rewritten[\s\S]*"servers"[\s\S]*"reckon"/);
  const k = install(path.join(ws, "keyed"), ["--write-key", "--no-commands", "--no-agents"]);
  assert.ok(!k.stdout.includes(KEY), "an embedded key is never printed");
}));

test("opencode commands: each has a description and names a tool the shared MCP server exposes", () => {
  const src = fs.readFileSync(path.join(ROOT, "core", "port-kit", "mcp-server.mjs"), "utf8");
  const tools = new Set([...src.matchAll(/name: "(reckon_[a-z_]+)"/g)].map((m) => m[1]));
  const files = fs.readdirSync(path.join(PORT, "commands")).filter((n) => n.endsWith(".md"));
  assert.equal(files.length, 10);
  for (const name of files) {
    const body = fs.readFileSync(path.join(PORT, "commands", name), "utf8");
    assert.match(body, /^---\ndescription: \S[^\n]*\n---\n/, `${name}: frontmatter with a description`);
    const named = [...body.matchAll(/`(reckon_[a-z_]+)`/g)].map((m) => m[1]).filter((t) => !t.startsWith("reckon_reckon_"));
    assert.ok(named.length > 0 && named.every((t) => tools.has(t)), `${name}: names a real tool (${named.join(", ")})`);
    assert.match(body, /\$ARGUMENTS|reckon_setup/, `${name}: passes the user's arguments`);
  }
  const agent = fs.readFileSync(path.join(PORT, "agents", "reckon-rescue.md"), "utf8");
  assert.match(agent, /^---\ndescription: [^\n]+\nmode: subagent\n/);
  assert.match(agent, /action: edit\n\s+resource: "\*"\n\s+effect: deny/, "the subagent never edits itself");
});

test("opencode server: the port's generated copy answers initialize and lists the reckon tools", async () => {
  const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, RECKON_API_KEY: "" }, windowsHide: true });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => { out += d; });
  const responses = () => out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const waitFor = async (id) => {
    for (let i = 0; i < 300; i++) {
      const hit = responses().find((m) => m.id === id);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no response ${id}: ${out.slice(-400)}`);
  };
  try {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "opencode-test", version: "0" } } }) + "\n");
    const init = await waitFor(1);
    assert.ok(init.result?.serverInfo, JSON.stringify(init));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
    const list = await waitFor(2);
    const names = list.result.tools.map((t) => t.name);
    for (const t of ["reckon_rescue", "reckon_review", "reckon_status", "reckon_result", "reckon_setup"]) assert.ok(names.includes(t), t);
  } finally {
    child.kill();
  }
});
