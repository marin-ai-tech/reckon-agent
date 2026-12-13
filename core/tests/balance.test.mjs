// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.164.0 — the account balance beside the estimate (adopted from coddy-agent's usage panel). One free GET,
// three readers: `setup`, `task --dry-run`, and — opt-in — the run footer. Never the key, never thrown.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getBalance, formatBalance, listModels } from "../scripts/lib/llm.mjs";
import { renderSetupReport } from "../scripts/lib/render.mjs";
import { preflightTaskRun } from "../scripts/lib/preflight.mjs";
import { buildJsonResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEEPSEEK_SHAPE = { is_available: true, balance_infos: [{ currency: "USD", total_balance: "12.40", granted_balance: "0.00", topped_up_balance: "12.40" }] };

function withApiKey(fn) {
  const restore = setEnv("RECKON_API_KEY", "sk-test");
  const restoreBase = setEnv("RECKON_BASE_URL", "https://api.example.com");
  return Promise.resolve().then(fn).finally(() => { restoreBase(); restore(); });
}

test("getBalance: reads DeepSeek's shape, numbers the strings, and asks the right route with the key in the header only", async () => {
  await withApiKey(async () => {
    const mock = installFetchMock(async () => buildJsonResponse(DEEPSEEK_SHAPE));
    try {
      const b = await getBalance();
      assert.equal(mock.calls[0].url, "https://api.example.com/user/balance");
      assert.equal(mock.calls[0].init.method, "GET");
      assert.equal(mock.calls[0].init.headers.Authorization, "Bearer sk-test");
      assert.equal(b.available, true);
      assert.deepEqual(b.balances, [{ currency: "USD", total: 12.4, granted: 0, toppedUp: 12.4 }]);
      assert.equal(formatBalance(b), "12.40 USD", "granted 0 → the plain figure");
      assert.equal(formatBalance({ balances: [{ currency: "CNY", total: 110, granted: 10, toppedUp: 100 }, { currency: "USD", total: 3, granted: 0, toppedUp: 3 }] }), "110.00 CNY (topped up 100.00, granted 10.00) · 3.00 USD");
    } finally {
      mock.restore();
    }
  });
});

test("getBalance: a provider without the route, a network failure, and no key are facts, not throws", async () => {
  await withApiKey(async () => {
    const notOffered = installFetchMock(async () => new Response("not found; credential=do-not-echo", { status: 404 }));
    try {
      const b = await getBalance();
      assert.equal(b.balances, null);
      assert.equal(b.detail, "API error from api.example.com: HTTP 404 (not found)", "retain endpoint/status/fixed cause without relaying arbitrary response bodies");
      assert.equal(formatBalance(b), null);
    } finally {
      notOffered.restore();
    }
    const down = installFetchMock(async () => { throw new Error("ECONNREFUSED"); });
    try {
      assert.match((await getBalance()).detail, /ECONNREFUSED/);
    } finally {
      down.restore();
    }
  });
  const noKey = setEnv("RECKON_API_KEY", undefined);
  try {
    assert.match((await getBalance()).detail, /RECKON_API_KEY/);
  } finally {
    noKey();
  }
});

test("renderSetupReport: the balance line sits beside reachability; an exhausted account is named; no line when the endpoint has none", () => {
  const base = { ready: true, node: { detail: "v24" }, auth: { detail: "set" }, api: { detail: "reachable" }, sessionRuntime: { label: "x" }, reviewGateEnabled: false, actionsTaken: [], nextSteps: [] };
  assert.match(renderSetupReport({ ...base, balance: { available: true, detail: "12.40 USD" } }), /- API reachability: reachable\n- balance: 12\.40 USD\n/);
  assert.match(renderSetupReport({ ...base, balance: { available: false, detail: "0.00 USD" } }), /- balance: 0\.00 USD — EXHAUSTED, every call would be refused/);
  assert.doesNotMatch(renderSetupReport({ ...base, balance: null }), /balance/);
});

test("the dry run shows the balance, and an exhausted one is an error — the first call would be refused", async () => {
  return withTempWorkspace(async (ws) => {
    const env = { PATH: process.env.PATH, Path: process.env.Path, PATHEXT: process.env.PATHEXT, HOME: ws, USERPROFILE: ws, CLAUDE_PLUGIN_DATA: ws, RECKON_API_KEY: "sk-test", RECKON_BASE_URL: "https://api.example.com" };
    let exhausted = false;
    const mock = installFetchMock(async (url) => {
      if (/\/models$/.test(String(url))) return buildJsonResponse({ data: [{ id: "deepseek-v4-pro" }] });
      if (/\/user\/balance$/.test(String(url))) return buildJsonResponse({ ...DEEPSEEK_SHAPE, is_available: !exhausted, balance_infos: [{ ...DEEPSEEK_SHAPE.balance_infos[0], total_balance: exhausted ? "0.00" : "12.40" }] });
      throw new Error(`unexpected ${url}`);
    });
    try {
      const fine = await preflightTaskRun({ cwd: ws, workspaceRoot: ws, prompt: "x", write: false }, { env, probeApi: true });
      assert.ok(fine.findings.some((f) => f.area === "api" && f.level === "ok" && /balance 12\.40 USD/.test(f.text)), JSON.stringify(fine.findings.filter((f) => f.area === "api")));
      assert.deepEqual(mock.calls.map((c) => c.url.replace(/^.*\/\/[^/]+/, "")), ["/models", "/user/balance"], "two free GETs, nothing else");
      exhausted = true;
      const broke = await preflightTaskRun({ cwd: ws, workspaceRoot: ws, prompt: "x", write: false }, { env, probeApi: true });
      assert.equal(broke.ok, false);
      assert.ok(broke.findings.some((f) => f.area === "api" && f.level === "error" && /EXHAUSTED/.test(f.text)));
    } finally {
      mock.restore();
    }
  });
});

test("THE WIRING: setup reads it only when the endpoint answered; the footer line is opt-in and never fatal; listModels shares the client", () => {
  const companion = fs.readFileSync(path.join(ROOT, "core", "scripts", "reckon-companion.mjs"), "utf8");
  // v3.188.0 (PORT-3): setup now shares the bounded capability probe; capabilities.test drives the actual GET order.
  const capabilities = fs.readFileSync(path.join(ROOT, "core/scripts/lib/capabilities.mjs"), "utf8");
  assert.match(companion, /return buildCapabilities\(cwd, \{ actionsTaken, skipApiCheck \}\)/);
  assert.match(capabilities, /const balance = probe\.balance/);
  assert.match(capabilities, /balance\?\.available === false/, "setup: an exhausted account gets a next step");
  assert.match(capabilities, /balance\?\.available !== false/, "setup: exhaustion keeps ready false");
  assert.match(companion, /if \(resolveBoolFlag\(runEnv, "RECKON_SHOW_BALANCE"\)\) \{/, "the footer line is opt-in");
  assert.match(companion, /a balance line is never worth failing a run over/);
  assert.equal(typeof listModels, "function");
});
