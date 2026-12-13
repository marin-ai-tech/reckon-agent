// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (cost-cap, ENG-1 - the view PET-4's budget guard reads): the usage ledger keeps one row per UTC day, written
// in the same write as the run's totals (so a run is counted exactly once), for at most 90 days. An unpriced run adds no
// dollars and is counted as unpriced; a ledger written before per-day accounting keeps its totals as a legacy baseline
// with no invented dates. The view (`cost --json`) reads only: a missing or corrupt ledger is "unavailable", never a
// healthy $0, and reading creates no directory.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import { recordUsageLedger, readUsageLedger, readCostLedgerView, estimateBudgetCost } from "../scripts/lib/cost.mjs";
import { resolveStateDir } from "../scripts/lib/state.mjs";
import { withTempPluginData, withTempWorkspace, runCompanion } from "./helpers.mjs";

const USAGE = { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 };
const at = (iso) => new Date(iso);
const accounting = (spent, { calls = 1, unknownCalls = 0, model = "deepseek-v4-flash", provider = "api.deepseek.com" } = {}) => ({
  status: unknownCalls === 0 ? "known" : unknownCalls >= calls ? "unknown" : "partial",
  runSpentUsd: spent,
  calls,
  unknownCalls,
  models: [{ model, provider, provenance: unknownCalls >= calls ? null : "engine table (published DeepSeek rates, est.)", calls, unpriced_calls: unknownCalls, cost_usd: spent }]
});

test("ledger view: a missing ledger is unavailable (missing) and reading it creates no directory", async () => {
  await withTempPluginData(async (dataDir) => {
    await withTempWorkspace(async (cwd) => {
      const view = readCostLedgerView(cwd);
      assert.equal(view.schema, "reckon.cost-ledger/1");
      assert.equal(view.status, "unavailable");
      assert.equal(view.reason, "missing");
      assert.deepEqual(view.days, []);
      assert.equal(view.today, null);
      assert.equal(fs.existsSync(resolveStateDir(cwd)), false, "the state directory was created by a read");
      assert.equal(fs.existsSync(path.join(dataDir, "state")), false, "the state root was created by a read");
    });
  });
});

test("ledger view: a corrupt ledger is unavailable (corrupt), not a healthy $0", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(resolveStateDir(cwd), { recursive: true });
      fs.writeFileSync(path.join(resolveStateDir(cwd), "usage-ledger.json"), "{ not json", "utf8");
      const view = readCostLedgerView(cwd);
      assert.equal(view.status, "unavailable");
      assert.equal(view.reason, "corrupt");
      fs.writeFileSync(path.join(resolveStateDir(cwd), "usage-ledger.json"), "[1,2]", "utf8");
      assert.equal(readCostLedgerView(cwd).reason, "corrupt", "an array is not a ledger");
    });
  });
});

test("ledger view: one row per UTC day - a run just before midnight UTC and one just after land on two dates", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      recordUsageLedger(cwd, USAGE, 0.25, { iterations: 3, accounting: accounting(0.25), now: at("2026-10-20T23:59:30Z") });
      recordUsageLedger(cwd, USAGE, 0.5, { iterations: 3, accounting: accounting(0.5), now: at("2026-10-21T00:00:30Z") });
      const view = readCostLedgerView(cwd, { now: at("2026-10-21T12:00:00Z") });
      assert.equal(view.status, "available");
      assert.deepEqual(view.days.map((d) => d.date), ["2026-10-21", "2026-10-20"], "newest first");
      assert.equal(view.today.date, "2026-10-21");
      assert.equal(view.today.cost_usd, 0.5);
      assert.equal(view.days[1].cost_usd, 0.25);
      assert.equal(view.today.models[0].model, "deepseek-v4-flash");
      assert.equal(view.today.models[0].provider, "api.deepseek.com");
      assert.match(view.today.models[0].provenance, /engine table/);
    });
  });
});

test("ledger: a run is counted exactly once - one run, one row increment, totals and day agree", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      recordUsageLedger(cwd, USAGE, 0.3, { iterations: 4, accounting: accounting(0.3, { calls: 4 }), now: at("2026-10-21T08:00:00Z") });
      const ledger = readUsageLedger(cwd);
      assert.equal(ledger.runs, 1);
      assert.equal(ledger.cost_usd, 0.3);
      const day = ledger.daily["2026-10-21"];
      assert.equal(day.runs, 1, "the day row counted the run once");
      assert.equal(day.known_cost_usd, 0.3, "the day row counted the dollars once");
      assert.equal(day.calls, 4);
      const view = readCostLedgerView(cwd, { now: at("2026-10-21T09:00:00Z") });
      assert.equal(view.today.runs, 1);
      assert.equal(view.today.models[0].calls, 4);
    });
  });
});

test("ledger: an unpriced run adds no dollars, is counted as unpriced, and its day reads unknown (never $0)", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      recordUsageLedger(cwd, USAGE, 0.2, { iterations: 2, accounting: accounting(0.2), now: at("2026-10-21T08:00:00Z") });
      recordUsageLedger(cwd, USAGE, null, {
        iterations: 5,
        accounting: accounting(0, { calls: 3, unknownCalls: 3, model: "local-llama", provider: "127.0.0.1:9" }),
        now: at("2026-10-22T08:00:00Z")
      });
      const ledger = readUsageLedger(cwd);
      assert.equal(ledger.cost_usd, 0.2, "the unpriced run added no dollars");
      assert.equal(ledger.unpriced_runs, 1);
      assert.equal(ledger.stepped_unpriced_iterations, 5);
      const view = readCostLedgerView(cwd, { now: at("2026-10-22T09:00:00Z") });
      assert.equal(view.today.status, "unknown");
      assert.equal(view.today.cost_usd, null, "an unknown day has no dollar figure");
      assert.equal(view.today.unpriced_calls, 3);
      assert.equal(view.today.models[0].cost_usd, null);
      // The per-step estimate is priced from the PRICED steps only - the unpriced run's steps do not dilute it.
      const estimate = estimateBudgetCost(10, ledger);
      assert.ok(estimate, "a priced step history gives an estimate");
      assert.equal(Number(estimate.perStep.toFixed(6)), 0.1, JSON.stringify(estimate));
    });
  });
});

test("ledger: at most 90 days are kept - the oldest dates are dropped as new ones arrive", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      const start = Date.parse("2026-07-01T12:00:00Z");
      for (let i = 0; i < 95; i += 1) {
        recordUsageLedger(cwd, USAGE, 0.01, { iterations: 1, accounting: accounting(0.01), now: new Date(start + i * 86_400_000) });
      }
      const ledger = readUsageLedger(cwd);
      const keys = Object.keys(ledger.daily).sort();
      assert.equal(keys.length, 90);
      assert.equal(keys[0], new Date(start + 5 * 86_400_000).toISOString().slice(0, 10));
      assert.equal(ledger.runs, 95, "the all-time totals keep every run");
    });
  });
});

test("ledger: a ledger written before per-day accounting keeps its totals as a legacy baseline - no invented dates", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(resolveStateDir(cwd), { recursive: true });
      const legacy = { runs: 3, prompt_tokens: 3000, completion_tokens: 300, total_tokens: 3300, cost_usd: 1.5, stepped_runs: 3, stepped_iterations: 30, stepped_cost_usd: 1.5, stepped_ms: 30_000 };
      fs.writeFileSync(path.join(resolveStateDir(cwd), "usage-ledger.json"), JSON.stringify(legacy), "utf8");
      const before = readCostLedgerView(cwd);
      assert.equal(before.status, "available");
      assert.deepEqual(before.days, [], "no dates are invented for the old totals");
      assert.equal(before.legacy.runs, 3);
      assert.equal(before.legacy.cost_usd, 1.5);
      recordUsageLedger(cwd, USAGE, 0.1, { iterations: 1, accounting: accounting(0.1), now: at("2026-10-21T10:00:00Z") });
      recordUsageLedger(cwd, USAGE, 0.1, { iterations: 1, accounting: accounting(0.1), now: at("2026-10-21T11:00:00Z") });
      const ledger = readUsageLedger(cwd);
      assert.deepEqual(ledger.legacy_baseline, { runs: 3, cost_usd: 1.5, unpriced_runs: 0 }, "captured once, not re-captured");
      assert.equal(ledger.runs, 5);
      const after = readCostLedgerView(cwd, { now: at("2026-10-21T12:00:00Z") });
      assert.equal(after.days.length, 1);
      assert.equal(after.today.runs, 2, "only the runs recorded with dates are on the day");
      assert.equal(after.legacy.runs, 3);
      assert.match(after.legacy.note, /before per-day accounting/);
    });
  });
});

test("cli: `cost --json` is read-only - a fresh workspace reads unavailable and nothing is created", async () => {
  await withTempWorkspace(async (cwd) => {
    const dataDir = path.join(cwd, ".plugin-data");
    const env = { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, HOME: cwd, USERPROFILE: cwd, CLAUDE_PLUGIN_DATA: dataDir };
    const r = await runCompanion(["cost", "--json", "--cwd", cwd], { cwd, env, timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    const view = JSON.parse(r.stdout);
    assert.equal(view.schema, "reckon.cost-ledger/1");
    assert.equal(view.status, "unavailable");
    assert.equal(view.reason, "missing");
    assert.equal(fs.existsSync(path.join(dataDir, "state")), false, "`cost --json` created the state directory");
  });
});

// ── v3.187.0 (cost-cap, round 2): ledger structure is validated; corrupt history is unknown, never a healthy $0 ─────

const ledgerFile = (cwd) => path.join(resolveStateDir(cwd), "usage-ledger.json");
const writeLedger = (cwd, value) => {
  fs.mkdirSync(resolveStateDir(cwd), { recursive: true });
  fs.writeFileSync(ledgerFile(cwd), typeof value === "string" ? value : JSON.stringify(value), "utf8");
};
const validRow = (extra = {}) => ({ runs: 1, known_cost_usd: 0.25, unpriced_runs: 0, partial_runs: 0, calls: 2, unpriced_calls: 0, models: { "api.deepseek.com|deepseek-v4-flash": { model: "deepseek-v4-flash", provider: "api.deepseek.com", provenance: "engine table (published DeepSeek rates, est.)", calls: 2, unpriced_calls: 0, cost_usd: 0.25 } }, first_at: "2026-10-21T01:00:00.000Z", last_at: "2026-10-21T02:00:00.000Z", ...extra });
const NOW = at("2026-10-21T12:00:00Z");

test("ledger view: a structurally corrupt day row is unknown - {} and every invalid field shape is never today's known $0", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      const corrupt = [
        {},
        { runs: 1 },
        validRow({ runs: 0 }),
        validRow({ runs: -1 }),
        validRow({ runs: "1" }),
        validRow({ runs: 1.5 }),
        validRow({ known_cost_usd: -0.5 }),
        validRow({ known_cost_usd: null }),
        validRow({ known_cost_usd: "0.25" }),
        validRow({ calls: null }),
        validRow({ unpriced_calls: 3 }),
        validRow({ unpriced_runs: 1, partial_runs: 1 }),
        validRow({ models: [] }),
        validRow({ models: { x: { model: "m", provider: "p", calls: 1, unpriced_calls: 0, cost_usd: -1 } } }),
        validRow({ models: { x: { model: "m", provider: "p", calls: 1, unpriced_calls: 2, cost_usd: 0 } } }),
        validRow({ models: { x: null } }),
        validRow({ first_at: "yesterday" }),
        validRow({ integrity: "fine" }),
        [],
        "0",
        null
      ];
      for (const row of corrupt) {
        writeLedger(cwd, { daily: { "2026-10-21": row } });
        const view = readCostLedgerView(cwd, { now: NOW });
        const label = JSON.stringify(row);
        assert.equal(view.status, "available", label);
        assert.equal(view.today?.status, "unknown", label);
        assert.equal(view.today.cost_usd, null, label);
        assert.equal(view.today.known_cost_usd, null, label);
        assert.equal(view.today.integrity, "corrupt", label);
      }
    });
  });
});

test("ledger view: positive controls - a valid known-zero row is a known $0, and a really recorded day is known with its amount", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      writeLedger(cwd, { daily: { "2026-10-21": validRow({ known_cost_usd: 0, models: { "127.0.0.1:1|local": { model: "local", provider: "127.0.0.1:1", provenance: "RECKON_PRICE_* (operator rates, est.)", calls: 2, unpriced_calls: 0, cost_usd: 0 } } }) } });
      const zero = readCostLedgerView(cwd, { now: NOW });
      assert.equal(zero.today.status, "known");
      assert.equal(zero.today.cost_usd, 0, "an explicitly priced zero day is a measured $0");
      assert.equal(zero.today.integrity, undefined);
    });
    await withTempWorkspace(async (cwd) => {
      recordUsageLedger(cwd, USAGE, 0.25, { iterations: 2, accounting: accounting(0.25), now: at("2026-10-21T01:00:00Z") });
      const real = readCostLedgerView(cwd, { now: NOW });
      assert.equal(real.today.status, "known");
      assert.equal(real.today.cost_usd, 0.25);
      assert.equal(real.today.runs, 1);
    });
  });
});

test("ledger: a later write does not launder a corrupt row or an unreadable ledger into a healthy total - it says so", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      writeLedger(cwd, { runs: 1, cost_usd: 0.1, daily: { "2026-10-21": {} } });
      recordUsageLedger(cwd, USAGE, 0.25, { iterations: 2, accounting: accounting(0.25), now: at("2026-10-21T03:00:00Z") });
      const view = readCostLedgerView(cwd, { now: NOW });
      assert.equal(view.today.integrity, "corrupt-history");
      assert.notEqual(view.today.status, "known", "the corrupt row's spend was laundered into a known day");
      assert.equal(view.today.cost_usd, null);
      assert.equal(view.today.known_cost_usd, 0.25, "the priced part is still shown");
    });
    await withTempWorkspace(async (cwd) => {
      writeLedger(cwd, "{ not json");
      recordUsageLedger(cwd, USAGE, 0.25, { iterations: 2, accounting: accounting(0.25), now: at("2026-10-21T03:00:00Z") });
      const view = readCostLedgerView(cwd, { now: NOW });
      assert.equal(view.integrity, "corrupt-history", "an unreadable history must stay visible after the next write");
      assert.notEqual(view.today.status, "known");
      assert.equal(JSON.parse(fs.readFileSync(ledgerFile(cwd), "utf8")).integrity, "corrupt-history");
    });
    await withTempWorkspace(async (cwd) => {
      writeLedger(cwd, { runs: 1, cost_usd: -40, daily: {} });
      const next = recordUsageLedger(cwd, USAGE, 0.25, { iterations: 2, accounting: accounting(0.25), now: at("2026-10-21T03:00:00Z") });
      assert.equal(next.cost_usd, 0.25, "a negative total was added to");
      assert.equal(next.integrity, "corrupt-history");
    });
    await withTempWorkspace(async (cwd) => {
      // An invalid run account (negative or non-finite spend) is unknown, never a number.
      recordUsageLedger(cwd, USAGE, -1, { iterations: 2, now: at("2026-10-21T03:00:00Z") });
      recordUsageLedger(cwd, USAGE, null, { iterations: 2, accounting: { ...accounting(NaN), status: "known" }, now: at("2026-10-21T04:00:00Z") });
      const view = readCostLedgerView(cwd, { now: NOW });
      assert.equal(view.today.status, "unknown");
      assert.equal(view.today.known_cost_usd, 0);
      assert.equal(view.today.unpriced_runs, 2);
    });
  });
});

test("ledger view: bounded and contained - oversized, too many days, non-date keys, a non-file and a junctioned state dir are unavailable", async () => {
  await withTempPluginData(async (dataDir) => {
    await withTempWorkspace(async (cwd) => {
      writeLedger(cwd, "{" + " ".repeat(4 * 1024 * 1024 + 16) + "}");
      assert.equal(readCostLedgerView(cwd, { now: NOW }).reason, "oversized");
      const many = {};
      for (let i = 0; i < 401; i += 1) many[new Date(Date.UTC(2020, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)] = validRow();
      writeLedger(cwd, { daily: many });
      assert.equal(readCostLedgerView(cwd, { now: NOW }).reason, "oversized");
      writeLedger(cwd, { daily: { "not-a-date": validRow() } });
      assert.equal(readCostLedgerView(cwd, { now: NOW }).reason, "corrupt");
      writeLedger(cwd, { daily: [] });
      assert.equal(readCostLedgerView(cwd, { now: NOW }).reason, "corrupt");
      fs.rmSync(ledgerFile(cwd), { force: true });
      fs.mkdirSync(ledgerFile(cwd));
      assert.equal(readCostLedgerView(cwd, { now: NOW }).status, "unavailable", "a directory is not a ledger");
      fs.rmSync(ledgerFile(cwd), { recursive: true, force: true });
    });
    await withTempWorkspace(async (cwd) => {
      // The state directory is a junction (Windows) / symlink pointing outside the state root: not ours to report.
      const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-ws-elsewhere-"));
      try {
        fs.writeFileSync(path.join(elsewhere, "usage-ledger.json"), JSON.stringify({ daily: { "2026-10-21": validRow() } }), "utf8");
        fs.mkdirSync(path.dirname(resolveStateDir(cwd)), { recursive: true });
        fs.symlinkSync(elsewhere, resolveStateDir(cwd), process.platform === "win32" ? "junction" : "dir");
        const view = readCostLedgerView(cwd, { now: NOW });
        assert.equal(view.status, "unavailable");
        assert.equal(view.reason, "untrusted");
      } finally {
        fs.rmSync(resolveStateDir(cwd), { recursive: false, force: true });
        fs.rmSync(elsewhere, { recursive: true, force: true });
      }
      assert.ok(fs.existsSync(dataDir));
    });
  });
});

test("ledger: retention is exactly 90 UTC days - boundary, rollover from an idle ledger, and migration of a pre-daily ledger", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace(async (cwd) => {
      // Day 1 of 90 is today; day 90 (89 days back) is kept, day 91 (90 days back) is not.
      const daily = { "2026-07-23": validRow(), "2026-07-24": validRow(), "2026-10-20": validRow() };
      writeLedger(cwd, { daily });
      const view = readCostLedgerView(cwd, { now: NOW });
      assert.deepEqual(view.days.map((d) => d.date), ["2026-10-20", "2026-07-24"], "the view shows only the retained 90 days");
      // A write on a later date prunes relative to TODAY, even when nothing was written for months.
      writeLedger(cwd, { daily: { "2026-01-01": validRow(), "2026-07-24": validRow() } });
      const next = recordUsageLedger(cwd, USAGE, 0.25, { iterations: 1, accounting: accounting(0.25), now: at("2026-10-21T00:00:01Z") });
      assert.deepEqual(Object.keys(next.daily).sort(), ["2026-07-24", "2026-10-21"]);
      const rolled = recordUsageLedger(cwd, USAGE, 0.25, { iterations: 1, accounting: accounting(0.25), now: at("2026-10-22T00:00:01Z") });
      assert.deepEqual(Object.keys(rolled.daily).sort(), ["2026-10-21", "2026-10-22"], "rollover by one UTC day drops day 91");
    });
    await withTempWorkspace(async (cwd) => {
      writeLedger(cwd, { runs: 3, cost_usd: 1.5, unpriced_runs: 0, prompt_tokens: 10 });
      const before = readCostLedgerView(cwd, { now: NOW });
      assert.deepEqual([before.legacy?.runs, before.legacy?.cost_usd], [3, 1.5]);
      assert.deepEqual(before.days, []);
      recordUsageLedger(cwd, USAGE, 0.25, { iterations: 1, accounting: accounting(0.25), now: at("2026-10-21T05:00:00Z") });
      const after = readCostLedgerView(cwd, { now: NOW });
      assert.deepEqual([after.legacy?.runs, after.legacy?.cost_usd], [3, 1.5], "migration keeps the legacy baseline");
      assert.equal(after.today.cost_usd, 0.25, "and adds only the new run to today");
      writeLedger(cwd, { runs: "3", cost_usd: -1 });
      assert.equal(readCostLedgerView(cwd, { now: NOW }).legacy?.status, "unknown", "invalid legacy totals are not coerced");
    });
  });
});
