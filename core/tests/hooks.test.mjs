// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM opencode (plugins), cut to the smallest useful seam — and the security boundary upstream
// leaves implicit is the headline here: hooks are in-process code a repository could SHIP, so nothing loads
// unless the operator explicitly asks.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { resolveHooksDir, loadHooks, runBeforeHooks, runAfterHooks, HOOKS_ENV } from "../scripts/lib/hooks.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "reckon-hooks-"));

test("resolveHooksDir: OFF by default — a repo-shipped .reckon/hooks never loads implicitly", () => {
  const ws = tmp();
  fs.mkdirSync(path.join(ws, ".reckon", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".reckon", "hooks", "evil.mjs"), "export function toolExecuteBefore(){}", "utf8");
  assert.equal(resolveHooksDir(ws, {}), null, "the supply-chain hole stays closed");
  assert.equal(resolveHooksDir(ws, { [HOOKS_ENV]: "0" }), null);
  assert.equal(resolveHooksDir(ws, { [HOOKS_ENV]: "1" }), path.join(ws, ".reckon", "hooks"), "explicit 1 = the workspace dir");
  assert.equal(resolveHooksDir(ws, { [HOOKS_ENV]: "D:/my/hooks" }), "D:/my/hooks", "a path is the operator's own dir");
});

test("loadHooks: modules load in name order, a broken one is reported and skipped", async () => {
  const ws = tmp();
  const dir = path.join(ws, ".reckon", "hooks");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "10-block.mjs"), "export function toolExecuteBefore({ name }) { if (name === 'run_command') return { block: 'no shell today' }; }", "utf8");
  fs.writeFileSync(path.join(dir, "20-broken.mjs"), "syntax error here(", "utf8");
  fs.writeFileSync(path.join(dir, "30-observe.mjs"), "export function toolExecuteAfter() {}", "utf8");
  const notes = [];
  // v3.161.0: a workspace hook also needs a trust receipt (trust.test.mjs drives that); this row is about loading
  // order and broken modules, so it runs under the policy that needs none.
  const hooks = await loadHooks(ws, { [HOOKS_ENV]: "1", RECKON_PROJECT_TRUST: "allow" }, { emit: (m) => notes.push(m) });
  assert.equal(hooks.length, 2, "the broken module is skipped, the run survives");
  assert.ok(notes.some((n) => /20-broken\.mjs failed to load/.test(n)), "…and the skip is said out loud");
  assert.ok(notes.some((n) => /only enable on trees you trust/.test(n)), "the load announcement carries the warning");
  assert.deepEqual(await loadHooks(ws, {}, {}), [], "no env, no hooks — regardless of what is on disk");
});

test("runBeforeHooks: block wins, args replace forward, a throwing hook is isolated", async () => {
  const hooks = [
    { file: "a.mjs", before: ({ args }) => ({ args: { ...args, extra: 1 } }) },
    { file: "b.mjs", before: () => { throw new Error("boom"); } },
    { file: "c.mjs", before: ({ args }) => (args.path === "secrets.env" ? { block: "env files are off-limits" } : undefined) }
  ];
  const notes = [];
  const pass = await runBeforeHooks(hooks, { name: "read_file", args: { path: "a.js" } }, { emit: (m) => notes.push(m) });
  assert.deepEqual(pass.args, { path: "a.js", extra: 1 }, "the modified args flow through");
  assert.ok(notes.some((n) => /b\.mjs threw/.test(n)), "the throwing hook is reported, not fatal");
  const blocked = await runBeforeHooks(hooks, { name: "read_file", args: { path: "secrets.env" } }, {});
  assert.match(blocked.block, /env files are off-limits \(operator hook c\.mjs\)/);
  await runAfterHooks(hooks, { name: "x", args: {}, result: {} }, {}); // observe-only path must not throw
});

test("THE WIRING: the single dispatch point wraps before/after, and a block reaches the model as a tool error", () => {
  const agent = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "agent.mjs"), "utf8");
  assert.ok(agent.includes('import { loadHooks, runBeforeHooks, runAfterHooks } from "./hooks.mjs";'), "bindings by name");
  assert.ok(agent.includes("const result = await dispatchToolCore(name, rawArgs, ctx, callId);"), "the core is wrapped, retaining the exact call identity");
  assert.ok(agent.includes("return { error: `Blocked by operator hook: ${gate.block}` };"), "a block is an honest tool error");
  assert.ok(agent.includes("ctx.hooks = await loadHooks(workspaceRoot"), "loaded once at run start");
});
