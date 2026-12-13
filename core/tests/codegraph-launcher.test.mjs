// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveCodegraphShim } from "../../scripts/codegraph-launcher.mjs";

const root = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const launcher = path.join(root, "scripts", "codegraph-launcher.mjs");
function run(args, env, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true });
    let stdout = "", stderr = "";
    child.stdout.on("data", b => stdout += b); child.stderr.on("data", b => stderr += b);
    const timer = setTimeout(() => { child.kill(); reject(new Error("launcher fixture timeout")); }, 10_000);
    child.once("error", reject); child.once("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}

test("CodeGraph: literal MCP configuration resolves APPDATA with spaces, forwards exact argv and stdio", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-codegraph spaces-"));
  try {
    const shim = path.join(temp, "npm/node_modules/@colbymchenry/codegraph/npm-shim.js");
    fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, 'let input=""; process.stdin.on("data", b=>input+=b); process.stdin.on("end",()=>console.log(JSON.stringify({args:process.argv.slice(2),input})));');
    // The operator's .mcp.json is intentionally ignored; ship and exercise the portable merge template.
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "codegraph.mcp.json"))).mcpServers.codegraph;
    assert.equal(cfg.command, "node"); assert.equal(cfg.args[0], "scripts/codegraph-launcher.mjs");
    assert.ok(!JSON.stringify(cfg).includes("${"));
    const r = await run([...cfg.args, "literal space", 'x"y', "$(literal)"], { ...process.env, APPDATA: temp, PATH: "" }, "hello\n");
    assert.equal(r.code, 0, r.stderr); assert.match(r.stdout, /"args"/);
    assert.deepEqual(JSON.parse(r.stdout), { args: ["serve", "--mcp", "literal space", 'x"y', "$(literal)"], input: "hello\n" });
    assert.equal(resolveCodegraphShim({ PATH: path.join(temp, "npm") }), shim);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("CodeGraph: missing install is actionable; child exit and cancellation propagate", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-codegraph-exit-"));
  try {
    const env = { ...process.env, APPDATA: temp, PATH: "" };
    const missing = await run([launcher, "serve", "--mcp"], env);
    assert.equal(missing.code, 1); assert.match(missing.stderr, /CodeGraph launcher:.*not found/);
    const shim = path.join(temp, "npm/node_modules/@colbymchenry/codegraph/npm-shim.js");
    fs.mkdirSync(path.dirname(shim), { recursive: true }); fs.writeFileSync(shim, "process.exit(7);\n");
    assert.equal((await run([launcher, "serve", "--mcp"], env)).code, 7);
    fs.writeFileSync(shim, "setInterval(()=>{},1000);\n");
    // Emit the actual Node signal event; Windows cannot send POSIX SIGTERM to a console parent.
    const script = `import {launchCodegraph} from ${JSON.stringify(pathToFileURL(launcher).href)}; launchCodegraph(['serve','--mcp']); setTimeout(()=>process.emit('SIGTERM'),500);`;
    assert.equal((await run(["--input-type=module", "-e", script], env)).code, 143);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test("CodeGraph: a Unix-style npm prefix is resolved from its bin directory on PATH", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-codegraph-prefix-"));
  try {
    const prefix = path.join(temp, "npm prefix"), bin = path.join(prefix, "bin");
    const shim = path.join(prefix, "lib/node_modules/@colbymchenry/codegraph/npm-shim.js");
    fs.mkdirSync(bin, { recursive: true }); fs.mkdirSync(path.dirname(shim), { recursive: true });
    fs.writeFileSync(shim, "console.log('prefix-ok');\n");
    assert.equal(resolveCodegraphShim({ PATH: bin }), shim);
    const r = await run([launcher, "serve", "--mcp"], { ...process.env, APPDATA: "", PATH: bin });
    assert.equal(r.code, 0, r.stderr); assert.match(r.stdout, /prefix-ok/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
