// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (cost-cap, lead): --tier auto spent one request BEFORE rejecting RECKON_MAX_USD=-1, then claimed nothing
// was sent. Entry classification, foreground execution and a background worker must share the same measured account.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { budgetFromEnv } from "../scripts/lib/run-cost-budget.mjs";
import { readCostLedgerView } from "../scripts/lib/cost.mjs";
import { withTempWorkspace, withTempPluginData, withModelServer, childEnv, runCompanion } from "./helpers.mjs";

const PRICES = { RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "0" };
const FLAGS = { ...PRICES, RECKON_SEMANTIC_CLASSIFY: "1", RECKON_PLAN: "0", RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off" };
const priced = delta => [{ choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] },
  { usage: { prompt_tokens: 250000, completion_tokens: 0, total_tokens: 250000 } }];
function seed(ws) {
  for (const args of [["init", "-q"], ["config", "user.name", "Fixture"], ["config", "user.email", "fixture@example.invalid"]]) {
    assert.equal(spawnSync("git", args, { cwd: ws, windowsHide: true }).status, 0);
  }
  fs.writeFileSync(path.join(ws, "README.md"), "fixture\n");
  fs.writeFileSync(path.join(ws, ".gitignore"), ".plugin-data/\n");
  assert.equal(spawnSync("git", ["add", "."], { cwd: ws, windowsHide: true }).status, 0);
  assert.equal(spawnSync("git", ["commit", "-qm", "fixture"], { cwd: ws, windowsHide: true }).status, 0);
}
async function fixture(fn) {
  await withTempPluginData(data => withTempWorkspace(async ws => {
    seed(ws);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-entry-home-"));
    try { await fn({ ws, data, home }); }
    finally { assert.equal(path.dirname(home), os.tmpdir()); fs.rmSync(home, { recursive: true, force: true }); }
  }));
}

test("entry cap: an invalid cap refuses before automatic classification in foreground and background", async () => {
  await fixture(async ({ ws, data, home }) => withModelServer(() => priced({ content: '{"tier":"quick"}' }), async (base, seen) => {
    const env = childEnv(ws, base, { ...FLAGS, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: data, RECKON_MAX_USD: "-1" });
    for (const background of [false, true]) {
      const r = await runCompanion(["task", "--write", "--tier", "auto", ...(background ? ["--background"] : []), "--cwd", ws, "opaque fixture"], { cwd: ws, env, timeout: 60000 });
      assert.equal(r.timedOut, false); assert.notEqual(r.status, 0);
      assert.match(r.stdout + r.stderr, /cost-cap-invalid/);
    }
    assert.equal(seen.filter(s => /chat\/completions/.test(s.url)).length, 0);
  }));
});

for (const background of [false, true]) test(`entry cap: classifier and ${background ? "background worker" : "foreground agent"} share spend; reached-cap resume sends nothing`, async () => {
  await fixture(async ({ ws, data, home }) => {
    let classifiers = 0, agents = 0;
    await withModelServer(body => {
      const request = JSON.parse(body);
      if (!request.tools?.some(t => t.function?.name === "finish")) {
        classifiers++; return priced({ content: JSON.stringify({ tier: "quick", method: null }) });
      }
      agents++;
      return priced({ tool_calls: [{ index: 0, id: "crossing-edit", type: "function", function: {
        name: "write_file", arguments: JSON.stringify({ path: "crossing.txt", content: "must not be written\n" })
      } }] });
    }, async base => {
      const env = childEnv(ws, base, { ...FLAGS, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: data, RECKON_MAX_USD: "0.5" });
      const run = async resume => {
        const r = await runCompanion(["task", "--write", "--tier", "auto", "--max-iterations", "3", ...(background ? ["--background", "--json"] : []),
          ...(resume ? ["--resume-last"] : []), "--cwd", ws, resume ? "continue" : "opaque fixture"], { cwd: ws, env, timeout: 120000 });
        assert.equal(r.timedOut, false, r.stderr);
        if (background) {
          assert.equal(r.status, 0, r.stderr);
          const id = JSON.parse(r.stdout).jobId; assert.ok(id);
          const waited = await runCompanion(["status", id, "--json", "--wait", "--cwd", ws], { cwd: ws, env, timeout: 120000 });
          assert.equal(waited.timedOut, false, waited.stderr);
          assert.match(waited.stdout + waited.stderr, /cost-limit/);
        } else { assert.notEqual(r.status, 0); assert.match(r.stdout + r.stderr, /cost-limit/); }
      };
      await run(false);
      assert.equal(classifiers, 1, "the selected entry profile must not be paid for again in the worker");
      assert.equal(agents, 1, "the agent's crossing response is the second and last dispatch");
      assert.equal(fs.existsSync(path.join(ws, "crossing.txt")), false);
      const day = readCostLedgerView(ws).today;
      assert.equal(day.status, "known"); assert.equal(day.cost_usd, 0.5); assert.equal(day.runs, 1); assert.equal(day.calls, 2);
      await run(true);
      assert.equal(classifiers, 1, "a reached-cap resume refuses BEFORE entry classification"); assert.equal(agents, 1);
      assert.equal(readCostLedgerView(ws).today.runs, 1, "a zero-dispatch resume must not duplicate accounting");
    });
  });
});

test("entry transfer: current-run, prior-chain and unknown accounting survive a JSON worker boundary exactly", () => {
  for (const partial of [false, true]) {
    const env = partial ? {} : { ...PRICES, RECKON_MAX_USD: "1" };
    const original = budgetFromEnv(env);
    original.seed({ version: 1, currency: "USD", chainSpentUsd: 0.1, chainUnknownCalls: 0, chainCalls: 1, historyUnknown: false });
    original.record({ model: "deepseek-v4-flash", usage: { prompt_tokens: 200000, completion_tokens: 0 } });
    if (partial) original.record({ model: "custom-unpriced", usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const restored = budgetFromEnv(env).restoreEntry(JSON.parse(JSON.stringify(original.transfer())));
    assert.deepEqual(restored.snapshot(), original.snapshot());
    assert.deepEqual(restored.persisted().chainSpentUsd, original.persisted().chainSpentUsd);
  }
});

test("entry transfer: corrupt accounting refuses rather than becoming a fresh allowance", () => {
  const original = budgetFromEnv({ ...PRICES, RECKON_MAX_USD: "1" });
  original.record({ model: "deepseek-v4-flash", usage: { prompt_tokens: 1, completion_tokens: 0 } });
  const copy = () => JSON.parse(JSON.stringify(original.transfer()));
  const bad = [null, { version: 9 }, ...[
    x => { x.snapshot.runSpentUsd = -1; }, x => { x.persisted.currency = "EUR"; },
    x => { x.snapshot.models[0].calls = 0; }, x => { x.snapshot.capUsd = 2; },
    x => { x.snapshot.unknownCalls = 3; }, x => { x.snapshot.priorSpentUsd = 50; }
  ].map(mutate => { const x = copy(); mutate(x); return x; })];
  for (const transfer of bad) assert.throws(() => budgetFromEnv({ ...PRICES, RECKON_MAX_USD: "1" }).restoreEntry(transfer), /cost-accounting-invalid/);
});
