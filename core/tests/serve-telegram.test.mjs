// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-telegram: the IntelliJ port's Telegram notices in the service. Only a safe title, a status and a short result
// line leave; the settings never show the token; a bounded queue sends through a local fake Bot API without following a
// redirect; the notifier announces only what changes after it first looked, and the budget once a UTC day; the routes
// and the Setup card's strings and hints.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { makeTempDir, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { MAX_QUEUE, NO_SUMMARY, TELEGRAM_FILE, TEST_MESSAGE, apiOrigin, applyChange, createTelegramNotifier, messageText, readTelegram, safeSummary, safeTitle, sendMessage } from "../scripts/lib/serve-telegram.mjs";
import { readOrCreateToken, resolveServeDir, startServe } from "../scripts/lib/serve-server.mjs";

const TOKEN = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";
const UI_DIR = path.join(RECKON_PLUGIN_ROOT, "scripts", "lib", "serve-ui");

/** A local Bot API: records each sendMessage; `mode` "ok", "refuse" (ok:false) or "redirect". */
async function withBotApi(fn, mode = "ok") {
  const got = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (d) => chunks.push(d));
    req.on("end", () => {
      got.push({ url: req.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") });
      if (mode === "redirect") { res.writeHead(302, { location: "http://127.0.0.1:9/elsewhere" }); return res.end(); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(mode === "refuse" ? { ok: false, description: "Bad Request: chat not found" } : { ok: true, result: {} }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await fn({ got, base: `http://127.0.0.1:${server.address().port}` });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("telegram text: titles and results without code, links or keys; the message has four lines at most", () => {
  assert.equal(safeTitle("Fix the failing login test", "task", []), "Fix the failing login test");
  assert.equal(safeTitle("Run `npm test` and fix parseConfig()", "task", []), "Reckon task", "code anywhere: the generic title");
  assert.equal(safeTitle("Review the release", "review", null), "Reckon review", "secrets unreadable: fail closed");
  assert.equal(safeTitle("x".repeat(200), "task", []).length, 80);
  assert.equal(safeTitle("Deploy with key sk-abcdef1234 now", "task", []), "Deploy with key now");
  assert.equal(safeTitle("Use the bot 123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ", "task", []), "Use the bot");
  assert.equal(safeTitle("Look at https://example.com/x?token=1 please", "task", []), "Look at please");
  assert.equal(safeTitle("The secret word is hunter2", "task", ["hunter2"]), "The secret word is");
  assert.equal(safeSummary("```js\nconst a = 1;\n```", []), NO_SUMMARY);
  assert.equal(safeSummary("Traceback (most recent call last):\n  File \"a.py\", line 3", []), NO_SUMMARY);
  assert.equal(safeSummary("Added the feature and the tests pass.", []), "Added the feature and the tests pass.");
  assert.equal(messageText({ kind: "received", title: "T" }), "Reckon: task received\nTask: T");
  assert.equal(messageText({ kind: "done", title: "T", status: "completed", summary: "S" }), "Reckon: done\nTask: T\nStatus: completed\nSummary: S");
  assert.equal(messageText({ kind: "waiting", title: "T" }), "Reckon: waiting for your answer\nTask: T\nOpen the dashboard to answer.");
  assert.equal(messageText({ kind: "budget", summary: "$3.00 recorded today" }), "Reckon: daily budget reached\n$3.00 recorded today");
});

test("telegram settings: off by default, checked fields, the token kept but never shown", () => {
  const dir = makeTempDir("reckon-tg-");
  const cfg = readTelegram(dir);
  assert.deepEqual({ enabled: cfg.enabled, token: cfg.token, chatId: cfg.chatId }, { enabled: false, token: "", chatId: "" });
  const n = createTelegramNotifier({ serveDir: dir, fetchImpl: () => { throw new Error("no network while off"); } });
  const shown = n.update({ enabled: true, token: TOKEN, chatId: "-1001234567890", events: { received: false } });
  assert.deepEqual(shown, { enabled: true, chatId: "-1001234567890", tokenSet: true, events: { received: false, done: true, failed: true, waiting: true, budget: true }, lastSentAt: null, lastError: null, dropped: 0 });
  assert.ok(!JSON.stringify(shown).includes(TOKEN), "the API never shows the token");
  assert.equal(readTelegram(dir).token, TOKEN, "kept in the service folder");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, TELEGRAM_FILE)).mode & 0o777, 0o600);
  assert.equal(n.update({ chatId: "@reckon_news" }).tokenSet, true, "an omitted token keeps the stored one");
  assert.equal(n.update({ token: "" }).tokenSet, false, "an empty token forgets it");
  for (const [bad, why] of [[{ token: "abc" }, /BotFather/], [{ chatId: "me" }, /chat ID/], [{ enabled: "yes" }, /true or false/], [{ events: { sms: true } }, /Unknown event/], [{ colour: 1 }, /Unknown field/], [[], /JSON object/]]) {
    assert.throws(() => applyChange(cfg, bad), (e) => e.status === 400 && why.test(e.message), JSON.stringify(bad));
  }
  assert.equal(apiOrigin({}), "https://api.telegram.org");
  assert.equal(apiOrigin({ RECKON_TELEGRAM_API_BASE: "http://127.0.0.1:9000/x" }), "http://127.0.0.1:9000");
  assert.equal(apiOrigin({ RECKON_TELEGRAM_API_BASE: "http://example.com" }), "https://api.telegram.org", "plain http only on this machine");
  assert.equal(apiOrigin({ RECKON_TELEGRAM_API_BASE: "https://u:p@example.com" }), "https://api.telegram.org");
});

test("telegram sending: sendMessage only, no redirect followed, errors without the token", async () => {
  await withBotApi(async ({ got, base }) => {
    const env = { RECKON_TELEGRAM_API_BASE: base };
    assert.deepEqual(await sendMessage({ token: TOKEN, chatId: "42", text: "hi", env }), { ok: true });
    assert.equal(got[0].url, `/bot${TOKEN}/sendMessage`);
    assert.deepEqual(got[0].body, { chat_id: "42", text: "hi", link_preview_options: { is_disabled: true } });
  });
  await withBotApi(async ({ base }) => {
    const r = await sendMessage({ token: TOKEN, chatId: "42", text: "hi", env: { RECKON_TELEGRAM_API_BASE: base } });
    assert.equal(r.ok, false);
    assert.match(r.error, /chat not found/);
  }, "refuse");
  await withBotApi(async ({ got, base }) => {
    const r = await sendMessage({ token: TOKEN, chatId: "42", text: "hi", env: { RECKON_TELEGRAM_API_BASE: base } });
    assert.equal(r.ok, false, "a redirect is an error, never followed");
    assert.equal(got.length, 1);
    assert.ok(!r.error.includes(TOKEN));
  }, "redirect");
});

test("telegram notifier: only what changes after the first look, each once; the budget once a day; a bounded queue", async () => {
  await withBotApi(async ({ got, base }) => {
    const dir = makeTempDir("reckon-tg-n-");
    const n = createTelegramNotifier({ serveDir: dir, env: { RECKON_TELEGRAM_API_BASE: base } });
    n.update({ enabled: true, token: TOKEN, chatId: "42" });
    const worried = { worried: true, text: "$3.00 recorded today", day: "2026-12-04" };
    n.scan({ jobs: [{ id: "old", status: "running", title: "Old work" }], questions: [{ jobId: "old", questionId: "q0" }], budget: worried });
    await n.idle();
    assert.equal(got.length, 0, "the first look only primes: nothing already there is announced");
    n.scan({ jobs: [{ id: "old", status: "completed", title: "Old work", outcome: "Added the feature." }, { id: "new", status: "running", title: "Fix parseConfig() now" }], questions: [{ jobId: "new", questionId: "q1", title: "Fix it" }], budget: worried });
    n.scan({ jobs: [{ id: "old", status: "completed", title: "Old work" }, { id: "new", status: "completed", notDone: "the gate is red", title: "Fix parseConfig() now", outcome: "NOT DONE" }], questions: [{ jobId: "new", questionId: "q1", title: "Fix it" }], budget: { ...worried, day: "2026-12-05" } });
    n.scan({ jobs: [], questions: [], budget: { ...worried, day: "2026-12-05" } });
    await n.idle();
    assert.deepEqual(got.map((g) => g.body.text), [
      "Reckon: done\nTask: Old work\nStatus: completed\nSummary: Added the feature.",
      "Reckon: task received\nTask: Reckon task",
      "Reckon: waiting for your answer\nTask: Fix it\nOpen the dashboard to answer.",
      "Reckon: failed\nTask: Reckon task\nStatus: not done\nSummary: NOT DONE",
      "Reckon: daily budget reached\n$3.00 recorded today"
    ]);
    n.update({ events: { done: false } });
    n.scan({ jobs: [{ id: "x", status: "completed", title: "Quiet" }], questions: [] });
    await n.idle();
    assert.equal(got.length, 6, "done switched off: only the received notice");
    n.update({ enabled: false });
    n.scan({ jobs: [{ id: "y", status: "running", title: "Silent" }], questions: [] });
    await n.idle();
    assert.equal(got.length, 6, "off: nothing is sent");
  });
  // The queue holds at most 16 waiting messages; the rest are counted as dropped.
  const dir = makeTempDir("reckon-tg-q-");
  let release;
  const held = new Promise((r) => { release = r; });
  const n = createTelegramNotifier({ serveDir: dir, fetchImpl: async () => { await held; return new Response(JSON.stringify({ ok: true })); } });
  n.update({ enabled: true, token: TOKEN, chatId: "42" });
  n.scan({ jobs: [], questions: [] });
  n.scan({ jobs: Array.from({ length: MAX_QUEUE + 5 }, (_, i) => ({ id: `j${i}`, status: "running", title: `Task ${i}` })), questions: [] });
  assert.equal(n.config().dropped, 4, "one in flight, sixteen waiting, four dropped");
  release();
  await n.idle();
});

test("telegram over HTTP: settings without the token, a test message, and the Setup card's strings", async () => {
  await withBotApi(async ({ got, base }) => {
    const stateRoot = makeTempDir("reckon-tg-http-");
    const svc = await startServe({ port: 0, stateRoot, env: { RECKON_TELEGRAM_API_BASE: base, RECKON_SERVE_ASSISTANT: "off" }, version: "test" });
    try {
      const token = readOrCreateToken(resolveServeDir(stateRoot));
      const call = (p, body) => fetch(`${svc.url}${p}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
      assert.equal((await (await call("/api/telegram")).json()).enabled, false);
      assert.deepEqual(await (await call("/api/telegram/test", { chatId: "42" })).json(), { ok: false, message: "Turn on Telegram notifications first." });
      assert.deepEqual(await (await call("/api/telegram/test", { enabled: true })).json(), { ok: false, message: "Set the bot token and the chat ID first." });
      assert.equal(got.length, 0, "nothing sent before it is set up");
      const tested = await (await call("/api/telegram/test", { enabled: true, token: TOKEN, chatId: "42" })).json();
      assert.deepEqual(tested, { ok: true, message: "Test message sent." });
      assert.equal(got[0].body.text, TEST_MESSAGE);
      assert.equal((await (await call("/api/telegram")).json()).tokenSet, false, "a test saves nothing");
      const saved = await call("/api/telegram", { enabled: true, token: TOKEN, chatId: "42" });
      const text = await saved.text();
      assert.equal(saved.status, 200);
      assert.ok(!text.includes(TOKEN) && JSON.parse(text).tokenSet === true);
      assert.equal((await call("/api/telegram", { token: "nope" })).status, 400);
    } finally {
      await svc.close();
    }
  });
  const { HELP_BY_LANG, LANGS, dataActionIds, tKeysInSource } = await import("../scripts/lib/serve-ui/help.js");
  const { DICT } = await import("../scripts/lib/serve-ui/i18n.js");
  const src = fs.readFileSync(path.join(UI_DIR, "telegram.js"), "utf8");
  const keys = [...tKeysInSource(src), ...["received", "done", "failed", "waiting", "budget"].map((e) => `tg.event.${e}`)];
  for (const l of LANGS) {
    for (const id of dataActionIds(src)) assert.ok(HELP_BY_LANG[l].ACTIONS[id]?.hint, `action ${id} has a hint in ${l}`);
    for (const key of keys) assert.ok(DICT[l][key] != null, `dictionary key ${key} in ${l}`);
    assert.ok(HELP_BY_LANG[l].TOPICS.find((x) => x.id === "telegram")?.summary, `the telegram topic in ${l}`);
  }
  assert.ok(!/innerHTML/.test(src));
  assert.ok(/telegramCard\(/.test(fs.readFileSync(path.join(UI_DIR, "app.js"), "utf8")), "the Setup page shows the card");
});
