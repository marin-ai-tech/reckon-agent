// SPDX-License-Identifier: AGPL-3.0-or-later
// port-kit: the canonical engine locator + the sync/check machinery that keeps every port's shipped
// copy byte-identical to it. A drifted copy fails here, in the repo's own suite.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { normalizeEngineRoot, isEngineRoot, companionPath, engineVersion } from "../port-kit/resolve-engine.mjs";
import { checkCopies, generatedContent, COPIES } from "../port-kit/sync.mjs";
import { withTempWorkspace } from "./helpers.mjs";

function makeEngine(root, version = "9.9.9") {
  fs.mkdirSync(path.join(root, "core", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "core", "scripts", "reckon-companion.mjs"), "// stub\n", "utf8");
  fs.writeFileSync(path.join(root, "core", "package.json"), JSON.stringify({ version }), "utf8");
}

test("normalizeEngineRoot: accepts the engine root itself AND a repo root carrying core/", () => {
  return withTempWorkspace((cwd) => {
    makeEngine(cwd);
    const core = path.join(cwd, "core");
    assert.equal(normalizeEngineRoot(core), core, "engine root accepted as-is");
    assert.equal(normalizeEngineRoot(cwd), core, "repo root resolves to its core/");
    assert.equal(normalizeEngineRoot(path.join(cwd, "nope")), null);
    assert.equal(isEngineRoot(core), true);
    assert.equal(engineVersion(core), "9.9.9");
    assert.match(companionPath(core), /reckon-companion\.mjs$/);
  });
});

test("sync --check: every shipped port copy is byte-identical to the canonical file", () => {
  assert.deepEqual(checkCopies(), [], "run `node core/port-kit/sync.mjs` to regenerate drifted copies");
  assert.ok(COPIES.length >= 3, "cursor, cline, and cli copies are tracked");
  assert.match(generatedContent(), /^\/\/ GENERATED from core\/port-kit\/resolve-engine\.mjs/);
});

// v3.149.0: engine-path.json is an absolute path written at install time — the workspace drop's sibling of the
// plugin's materialized `${PLUGIN_ROOT}`. On the machine that wrote it, true; on the next, silently false, and
// the not-found message did not mention that a pin existed. A stale pin is skipped (a bundled engine must still
// win) and NAMED when nothing else resolves either.
test("a stale engine-path.json is named in the not-found message, and does not stop a bundled engine", () => {
  return withTempWorkspace((cwd) => {
    const reckon = path.join(cwd, "reckon");
    fs.mkdirSync(reckon, { recursive: true });
    fs.copyFileSync(fileURLToPath(new URL("../port-kit/resolve-engine.mjs", import.meta.url)), path.join(reckon, "resolve-engine.mjs"));
    const gone = path.join(cwd, "moved-away", "reckon-agent").replace(/\\/g, "/");
    fs.writeFileSync(path.join(reckon, "engine-path.json"), JSON.stringify({ root: gone }), "utf8");
    fs.writeFileSync(
      path.join(cwd, "probe.mjs"),
      "import { resolveEngineRoot, engineNotFoundMessage } from './reckon/resolve-engine.mjs';\n" +
        "process.stdout.write(JSON.stringify({ root: resolveEngineRoot(process.cwd()), msg: engineNotFoundMessage() }));\n",
      "utf8"
    );
    const probe = () => {
      const r = spawnSync(process.execPath, [path.join(cwd, "probe.mjs")], { cwd, encoding: "utf8", env: { ...process.env, RECKON_COMPANION_ROOT: "" } });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const stale = probe();
    assert.equal(stale.root, null, "nothing resolves: the pin is stale and there is no engine above the workspace");
    assert.match(stale.msg, new RegExp(`engine-path\\.json beside this launcher pins ${esc(gone)}`), "the pin is named, with its path");
    assert.match(stale.msg, /not an engine root on this machine/);

    // A bundled engine beside the launcher still wins over the stale pin — the plugin build's case.
    fs.mkdirSync(path.join(reckon, "engine", "scripts"), { recursive: true });
    fs.writeFileSync(path.join(reckon, "engine", "scripts", "reckon-companion.mjs"), "// stub\n", "utf8");
    const bundled = probe();
    assert.equal(bundled.root, path.join(reckon, "engine"), "the stale pin is skipped, not fatal");
  });
});
// Drive the canonical port MCP server over its real stdio transport (initialize + tools/list only —
// no engine spawn) and pin the tool catalog the MCP-host ports actually expose.
test("port MCP server: reckon_rescue exposes the per-call feature args (tier, patch_only, parity)", async () => {
  const server = fileURLToPath(new URL("../port-kit/mcp-server.mjs", import.meta.url));
  const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("port MCP server: no tools/list reply in 10s")), 10_000);
    const poll = setInterval(() => {
      if (lines.some((m) => m.id === 2)) {
        clearTimeout(timer);
        clearInterval(poll);
        resolve();
      }
    }, 25);
  }).finally(() => child.kill());
  const list = lines.find((m) => m.id === 2);
  const rescue = list.result.tools.find((t) => t.name === "reckon_rescue");
  assert.ok(rescue, "reckon_rescue tool present");
  const fields = Object.keys(rescue.inputSchema.properties);
  for (const f of ["tier", "patch_only", "parity", "until", "gate_preset", "resume"]) {
    assert.ok(fields.includes(f), `reckon_rescue schema has field: ${f}`);
  }
  assert.match(rescue.inputSchema.properties.parity.description, /RECKON_PARITY_CHECK|parity oracle/i);
});

test("port MCP server: reckon_steer, reckon_memory, review background + review_gate", async () => {
  const server = fileURLToPath(new URL("../port-kit/mcp-server.mjs", import.meta.url));
  const child = spawn(process.execPath, [server], { stdio: ["pipe", "pipe", "pipe"] });
  const lines = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("port MCP server: no tools/list reply in 10s")), 10_000);
    const poll = setInterval(() => {
      if (lines.some((m) => m.id === 2)) {
        clearTimeout(timer);
        clearInterval(poll);
        resolve();
      }
    }, 25);
  }).finally(() => child.kill());
  const list = lines.find((m) => m.id === 2);
  const byName = Object.fromEntries(list.result.tools.map((t) => [t.name, t]));
  assert.ok(byName.reckon_steer, "reckon_steer present");
  assert.ok(byName.reckon_memory, "reckon_memory present");
  assert.deepEqual(byName.reckon_steer.inputSchema.required, ["message"]);
  assert.ok(byName.reckon_review.inputSchema.properties.background, "reckon_review.background");
  assert.ok(byName.reckon_adversarial_review.inputSchema.properties.background, "adversarial background");
  assert.equal(byName.reckon_setup.inputSchema.properties.review_gate.enum.join(","), "on,off");
  assert.deepEqual(byName.reckon_memory.inputSchema.properties.action.enum, ["list", "search", "why", "forget", "prune"]);
});
