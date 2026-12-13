// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (cost-cap, lead recovery): the read refused a stable state junction, then the write followed it and
// overwrote a fixture-owned outside sentinel. Contradictory unpriced counts also read as a healthy zero. Pin the real
// writer/view with disposable native links; atomic replacement protects a regular destination's other hard-link name.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordUsageLedger, readCostLedgerView, buildRunCostLine } from "../scripts/lib/cost.mjs";
import { resolveStateDir } from "../scripts/lib/state.mjs";

const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
const now = new Date("2026-10-21T12:00:00Z");
function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-ledger-write-"));
  const previous = process.env.CLAUDE_PLUGIN_DATA;
  try {
    process.env.CLAUDE_PLUGIN_DATA = path.join(root, "data");
    const ws = path.join(root, "workspace"), outside = path.join(root, "outside");
    fs.mkdirSync(ws); fs.mkdirSync(outside);
    const state = resolveStateDir(ws);
    assert.ok(state.startsWith(root + path.sep));
    fs.mkdirSync(path.dirname(state), { recursive: true });
    return fn({ ws, state, outside });
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = previous;
    assert.equal(path.dirname(root), os.tmpdir());
    assert.ok(path.basename(root).startsWith("reckon-ledger-write-"));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("ledger writer: ordinary private writes accumulate once and leave no temporary files", () => fixture(({ ws, state }) => {
  assert.equal(recordUsageLedger(ws, usage, 0.25, { now }).runs, 1);
  assert.equal(recordUsageLedger(ws, usage, 0.5, { now }).runs, 2);
  const view = readCostLedgerView(ws, { now });
  assert.equal(view.today.status, "known");
  assert.equal(view.today.cost_usd, 0.75);
  assert.equal(view.today.runs, 2);
  assert.ok(fs.readdirSync(state).every(n => n === "usage-ledger.json" || n === "jobs"));
}));

test("ledger writer: stable state-directory alias preserves outside bytes and creates no outside child state", () => fixture(({ ws, state, outside }) => {
  fs.symlinkSync(outside, state, process.platform === "win32" ? "junction" : "dir");
  const file = path.join(outside, "usage-ledger.json"), original = "outside sentinel\n";
  fs.writeFileSync(file, original);
  assert.equal(readCostLedgerView(ws).status, "unavailable");
  const result = recordUsageLedger(ws, usage, 0.25, { now });
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(fs.existsSync(path.join(outside, "jobs")), false);
  assert.equal(result.ledgerUnavailable, true);
  const line = buildRunCostLine(ws, usage);
  assert.doesNotMatch(line.costLine ?? "", /across .* runs/);
}));

test("ledger writer: atomic replacement preserves another hard-link name", () => fixture(({ ws, state, outside }) => {
  fs.mkdirSync(state);
  const other = path.join(outside, "original.json"), ledger = path.join(state, "usage-ledger.json");
  const original = JSON.stringify({ runs: 1, cost_usd: 1 });
  fs.writeFileSync(other, original); fs.linkSync(other, ledger);
  const next = recordUsageLedger(ws, usage, 0.25, { now });
  assert.equal(next.runs, 2);
  assert.equal(fs.readFileSync(other, "utf8"), original);
  assert.equal(readCostLedgerView(ws, { now }).today.cost_usd, 0.25);
}));

test("ledger view: contradictory day or model unknown-call evidence never becomes a known daily zero", () => fixture(({ ws, state }) => {
  fs.mkdirSync(state);
  const row = { runs: 1, known_cost_usd: 0, unpriced_runs: 0, partial_runs: 0, calls: 1, unpriced_calls: 1,
    models: { m: { model: "custom", provider: "local-fixture", calls: 1, unpriced_calls: 1, cost_usd: 0 } } };
  for (const unpriced of [1, 0]) {
    row.unpriced_calls = unpriced;
    fs.writeFileSync(path.join(state, "usage-ledger.json"), JSON.stringify({ daily: { "2026-10-21": row } }));
    const today = readCostLedgerView(ws, { now }).today;
    assert.equal(today.status, "unknown");
    assert.equal(today.cost_usd, null);
  }
}));
