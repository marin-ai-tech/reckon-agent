// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet: the IntelliJ port's pet in the service. The sprites and poses (pet-art.js), the brain that sums the service
// up (pet-brain.js), the service's pet settings, custom pets and tray icons (serve-pet.mjs), the /api/pet routes, and
// the page's strings and help for every control the pet adds.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { makeTempDir, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { GRID, FRAMES, KINDS, MOODS, BUBBLE_FOR, compose, customOverlay, badge, blocks, colours, overlayColours, validate, edge } from "../scripts/lib/serve-ui/pet-art.js";
import { PetBrain, serviceMood, normalizeLedger, unreadResults, markSeen, markAllSeen, normalizeLocalSettings, outcomeMood, synth, RESULT_LIMIT, budgetDecision, parseThreshold } from "../scripts/lib/serve-ui/pet-brain.js";
import { DEFAULT_PREFS, PetError, TRAY_STATES, desktopState, discoverCustomPets, encodePng, markResultsSeen, normalizePrefs, parsePetJson, petSound, petStrip, pngSize, readPetPrefs, readSeen, trayIcon, updatePetPrefs } from "../scripts/lib/serve-pet.mjs";
import { readOrCreateToken, resolveServeDir, startServe } from "../scripts/lib/serve-server.mjs";

const UI_DIR = path.join(RECKON_PLUGIN_ROOT, "scripts", "lib", "serve-ui");
const at = (canvas, x, y) => canvas[y * GRID + x];
const rows = (canvas) => [...new Set([...canvas.keys()].filter((i) => canvas[i]).map((i) => Math.floor(i / GRID)))];
const bbox = (canvas, x0 = 0, x1 = GRID - 1) => {
  let top = GRID;
  for (let y = 0; y < GRID; y += 1) for (let x = x0; x <= x1; x += 1) if (canvas[y * GRID + x] >>> 24 === 0xff) top = Math.min(top, y);
  return top;
};
/** A horizontal strip of `n` square frames of `size` px as PNG bytes (a coloured square per frame). */
const strip = (n, size, height = size) => {
  const w = n * size;
  const rgba = new Uint8ClampedArray(w * height * 4);
  for (let i = 0; i < w * height; i += 1) rgba.set([200, 80 + ((i % w) / size) * 30, 40, 255], i * 4);
  return encodePng(rgba, w, height);
};

test("pet art: the six pets are the IntelliJ sprites, every frame uses only their palettes and tiles in whole blocks", () => {
  assert.equal(validate(), null, "every sprite has its size and only palette characters");
  const overlay = overlayColours();
  for (const kind of KINDS) {
    const allowed = new Set([...colours(kind), ...overlay]);
    for (const mood of MOODS) {
      for (const pose of ["mood", "crashed", "sleeping"]) {
        for (let f = 0; f < FRAMES; f += 1) {
          const c = compose(kind, mood, f, pose);
          assert.equal(c.length, GRID * GRID);
          for (const v of c) if (v) assert.ok(allowed.has(v), `${kind} ${mood} ${pose} ${f}: ${v.toString(16)} is a palette colour`);
          assert.ok(c.some((v) => v >>> 24 === 0xff), `${kind} ${mood} ${pose} ${f} paints something`);
        }
      }
    }
  }
  // 96 px: every logical pixel is an exact 3 x 3 block; 72 px: blocks tile without gaps.
  const cat = compose("cat", "waiting", 3);
  for (const size of [72, 96]) {
    const px = blocks(cat, size);
    for (let y = 0; y < GRID; y += 1) {
      for (let x = 0; x < GRID; x += 1) {
        const v = at(cat, x, y);
        if (v >>> 24 !== 0xff) continue;
        for (let py = edge(y, size); py < edge(y + 1, size); py += 1) {
          for (let qx = edge(x, size); qx < edge(x + 1, size); qx += 1) {
            const i = (py * size + qx) * 4;
            assert.deepEqual([...px.subarray(i, i + 4)], [(v >>> 16) & 255, (v >>> 8) & 255, v & 255, 255], `${size}px block ${x},${y}`);
          }
        }
        if (size === 96) assert.equal(edge(x + 1, size) - edge(x, size), 3);
      }
    }
  }
  assert.deepEqual([...compose("dragon", "idle", 0)].filter(Boolean), [], "an unknown pet paints nothing");
  assert.deepEqual([...compose("cat", "party", 0)], [...compose("cat", "idle", 0)], "an unknown mood is idle");
});

test("pet art: the poses read as in the IDE: hop, raised paw, bubbles, sleep, fall and the unread badge", () => {
  // WORKING hops three rows at its peak; WAITING raises the paw three rows; the bubble icons have their colours.
  const ground = bbox(compose("cat", "working", 0), 0, 17);
  assert.equal(ground - bbox(compose("cat", "working", 3), 0, 17), 3, "the hop lifts the body three rows");
  // The paw's highlight pixel: lowered at (18, 18), raised one column out and three rows up at (19, 15), over the dots.
  const highlight = 0xfffff0c8;
  assert.equal(at(compose("dog", "waiting", 0), 18, 18), highlight, "the lowered paw");
  assert.equal(at(compose("dog", "waiting", 2), 19, 15), highlight, "the raised paw, three rows higher");
  const red = 0xffe5484d;
  const green = 0xff30a46c;
  const icon = (mood) => [...compose("fox", mood, 0)].filter((v, i) => i % GRID >= 21 && i % GRID < 29 && Math.floor(i / GRID) < 10);
  assert.ok(icon("waiting").includes(red), "waiting: the red clock");
  assert.ok(icon("done").includes(green), "done: the green check");
  assert.ok(icon("failed").includes(red), "failed: the red cross");
  assert.ok(!icon("idle").some(Boolean), "idle: no bubble");
  for (const [mood, bubble] of Object.entries(BUBBLE_FOR)) assert.ok(MOODS.includes(mood) && typeof bubble === "string");
  const night = 0xff34405c;
  assert.ok(compose("owl", "idle", 0, "sleeping").includes(night), "asleep: the night-blue cloud");
  const crashed = compose("robot", "working", 2, "crashed");
  assert.ok(crashed.includes(0xffffd23f), "fallen over: the yellow stars");
  assert.ok(!crashed.includes(0xff30a46c) && !crashed.includes(0xffe5484d), "lying down: no lamp turns red or green");
  assert.ok(!rows(crashed).some((y) => y < 9 && [...crashed.slice(y * GRID + 18, y * GRID + 32)].includes(0xff4a5263)), "fallen over: no thought cloud");
  assert.equal(badge(0).filter(Boolean).length, 0, "no badge for nothing unread");
  assert.ok(badge(3).includes(0xffe5484d) && badge(12).includes(0xffffffff), "a red disc with white digits, 9+ above nine");
  assert.ok(customOverlay("waiting", 0).includes(red) && !customOverlay("idle", 0).some(Boolean), "a custom pet gets the same bubbles");
});

test("pet brain: one mood for the whole service, results seen once, sleep, the fall and the effects", async () => {
  const { LANGS: LANGS_ALL } = await import("../scripts/lib/serve-ui/help.js");
  const { DICT: DICT_ALL } = await import("../scripts/lib/serve-ui/i18n.js");
  const status = { paused: false, queue: { running: 0, submitted: 0 } };
  const q = { jobId: "j1", title: "fix it", question: "Which file?", options: ["a", "b"] };
  const done = { jobId: "j2", status: "completed", completedAt: "2026-12-03T10:00:00.000Z", title: "t2" };
  const failed = { jobId: "j3", status: "completed", notDone: "the gate is red", completedAt: "2026-12-03T10:05:00.000Z" };
  assert.equal(serviceMood({ status, attention: { questions: [q] }, jobs: [{ status: "running" }] }).mood, "waiting", "a question comes first");
  assert.equal(serviceMood({ status, attention: { questions: [] }, jobs: [{ status: "running" }], unread: [done] }).mood, "working", "then work");
  assert.equal(serviceMood({ status: { ...status, queue: { running: 0, submitted: 2 } }, attention: { questions: [] } }).mood, "thinking", "then tasks about to start");
  assert.equal(serviceMood({ status, attention: { questions: [] }, unread: [failed, done] }).mood, "failed", "then the newest unread result");
  assert.equal(serviceMood({ status, attention: { questions: [] }, setupFails: 2 }).mood, "needs-setup", "then setup");
  assert.equal(serviceMood({ status: { ...status, paused: true }, attention: { questions: [] } }).label.key, "pet.say.paused");
  assert.deepEqual([outcomeMood(done), outcomeMood(failed), outcomeMood({ status: "failed" }), outcomeMood({ status: "cancelled" })], ["done", "failed", "failed", "cancelled"]);
  // v3.231.3 (field: "the pet does not say the short result"): the result's headline, as one plain line.
  const summed = serviceMood({ status, attention: { questions: [] }, unread: [{ ...done, brief: "Meeting", outcome: "## **Итоги**: 3 решения, `5` задач" }] });
  assert.deepEqual(summed.label, { key: "pet.say.doneResult", values: { title: "Meeting", result: "Итоги: 3 решения, 5 задач" } });
  assert.equal(serviceMood({ status, attention: { questions: [] }, unread: [done] }).label.key, "pet.say.done", "no headline, no result part");
  const { plainLine, renderMarkdown } = await import("../scripts/lib/serve-ui/markdown.js");
  assert.equal(plainLine("```\ncode\n```\n> - [Report](http://x) | **ok**"), "Report · ok");
  const tree = (tag, attrs, ...kids) => ({ tag, attrs, kids });
  const md = renderMarkdown(tree, "# Title\n\n- one **two**\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\n<b>raw</b>\n```\n[link](file:///etc/passwd)");
  assert.deepEqual(md.map((n) => n.tag), ["h3", "ul", "div", "pre", "p"]);
  assert.equal(md[3].kids[0].kids[0], "<b>raw</b>", "code stays text");
  assert.deepEqual(md[4].kids, ["link"], "only an http(s) link is a link");
  for (const l of LANGS_ALL) for (const key of ["pet.say.doneResult", "pet.say.failedResult", "pet.say.cancelledResult", "outcome.reportRaw", "outcome.reportFormatted"]) assert.ok(DICT_ALL[l][key] != null, `${key} in ${l}`);
  assert.ok(!/innerHTML/.test(fs.readFileSync(path.join(UI_DIR, "markdown.js"), "utf8")), "the report is never HTML");

  // History does not create unread results; opening the job's page marks its result seen; the ledger is bounded.
  let ledger = normalizeLedger(null, Date.parse("2026-12-03T10:02:00.000Z"));
  assert.deepEqual(unreadResults([failed, done], ledger).map((r) => r.jobId), ["j3"], "the run that ended before the pet looked does not count");
  ledger = markSeen(ledger, "j3", failed.completedAt);
  assert.deepEqual(unreadResults([failed, done], ledger), []);
  const again = { ...failed, completedAt: "2026-12-03T11:00:00.000Z" };
  assert.equal(unreadResults([again], ledger).length, 1, "a later end of the same job is unread again");
  for (let i = 0; i < RESULT_LIMIT + 10; i += 1) ledger = markSeen(ledger, `x${i}`, "2026-12-03T12:00:00.000Z");
  assert.equal(Object.keys(ledger.seen).length, RESULT_LIMIT);
  assert.equal(unreadResults([again], markAllSeen(ledger, [again])).length, 0);
  assert.deepEqual(normalizeLedger({ primedAt: "yesterday", seen: [] }, 0).seen, {}, "a broken ledger starts afresh");

  // Effects: sounds only when on, notifications only while the page is hidden, the same mood twice is no transition.
  const quiet = new PetBrain({});
  quiet.onMood("done", null, 0);
  assert.deepEqual(quiet.drainEffects(), [], "sounds are off by default");
  const brain = new PetBrain({ sounds: true, sleepMinutes: 1 });
  brain.onMood("done", null, 0);
  brain.onMood("done", null, 10);
  brain.onFocus(false);
  brain.onMood("waiting", null, 20);
  assert.deepEqual(brain.drainEffects(), [{ type: "sound", name: "done" }, { type: "sound", name: "waiting" }, { type: "notify", name: "waiting" }]);
  assert.equal(brain.view().hop, true, "waiting while away: the attention hop");
  brain.onFocus(true);
  assert.equal(brain.view().hop, false, "seen again: no hop");
  brain.onMood("idle", null, 100);
  brain.onTick(100);
  brain.onTick(100 + 59_000);
  assert.equal(brain.view().pose, "mood");
  brain.onTick(100 + 61_000);
  assert.equal(brain.view().pose, "sleeping", "asleep after the sleep time in idle");
  brain.onUserInteraction(200_000);
  assert.equal(brain.view().pose, "mood", "a touch wakes it");
  brain.drainEffects();
  brain.onReachable(false, 300_000);
  brain.onReachable(false, 305_000);
  assert.equal(brain.view().pose, "crashed");
  assert.equal(brain.view().label.key, "pet.say.down");
  assert.deepEqual(brain.drainEffects(), [{ type: "sound", name: "failed" }], "one thud per fall");
  brain.onReachable(true, 310_000);
  assert.equal(brain.view().pose, "mood", "up again when the service answers");
  brain.onUnread(150);
  assert.equal(brain.view().unread, 99);
  assert.deepEqual(normalizeLocalSettings({ sleepMinutes: "0", sounds: "yes" }), { sounds: false, notify: true, sleepMinutes: 1, reducedMotion: false });

  for (const name of ["done", "waiting", "failed"]) {
    const s = synth(name, 22050, 0.5);
    assert.ok(s.length > 0 && s.length <= 22050 * 0.4, `${name}: a short sound`);
    assert.ok(s.every((v) => Math.abs(v) <= 0.5), `${name}: never louder than the volume`);
    assert.ok(Math.abs(s[s.length - 1]) < 1e-3, `${name}: ends at zero (no click)`);
  }
  assert.equal(synth("party").length, 0);
});

test("serve pet: settings, custom pets under the IntelliJ rules, and the tray's icons", () => {
  const serveDir = makeTempDir("reckon-pet-serve-");
  const root = makeTempDir("reckon-pet-root-");
  const env = { RECKON_PETS_DIR: root };
  assert.deepEqual(readPetPrefs(serveDir), DEFAULT_PREFS, "nothing stored: the cat, 72 px, shown");
  assert.deepEqual(normalizePrefs({ kind: "dragon", size: 80, shown: "no" }), DEFAULT_PREFS);
  assert.deepEqual(updatePetPrefs(serveDir, { kind: "owl", size: 96 }, { env }), { ...DEFAULT_PREFS, kind: "owl", size: 96 });
  assert.deepEqual(readPetPrefs(serveDir), { ...DEFAULT_PREFS, kind: "owl", size: 96 }, "kept in the service");
  assert.deepEqual(updatePetPrefs(serveDir, { desktop: true, budgetUsd: 2.5 }, { env }), { ...DEFAULT_PREFS, kind: "owl", size: 96, desktop: true, budgetUsd: 2.5 });
  assert.equal(updatePetPrefs(serveDir, { budgetUsd: null }, { env }).budgetUsd, null, "the budget can be cleared");
  for (const bad of [{ desktop: "yes" }, { budgetUsd: -1 }, { budgetUsd: "3" }, { budgetUsd: 2e6 }]) assert.throws(() => updatePetPrefs(serveDir, bad, { env }), (e) => e instanceof PetError && e.status === 400, JSON.stringify(bad));
  for (const [bad, why] of [[{ kind: "dragon" }, /Unknown pet/], [{ size: 80 }, /72 or 96/], [{ shown: "no" }, /true or false/], [{ colour: "red" }, /Unknown field/], [[], /JSON object/], [{ kind: "custom:ghost" }, /No custom pet/]]) {
    assert.throws(() => updatePetPrefs(serveDir, bad, { env }), (e) => e instanceof PetError && e.status === 400 && why.test(e.message));
  }

  const add = (name, files) => {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    for (const [file, bytes] of Object.entries(files)) fs.writeFileSync(path.join(root, name, file), bytes);
  };
  add("hamster", { "idle.png": strip(4, 32), "waiting.png": strip(2, 32), "pet.json": JSON.stringify({ name: "Hammy" }) });
  add("big", { "idle.png": Buffer.alloc(3 * 1024 * 1024) });
  add("notpng", { "idle.png": Buffer.from("hello, not an image") });
  add("tall", { "idle.png": strip(1, 32, 40), "pet.json": JSON.stringify({ frameSize: 32 }) });
  add("many", { "idle.png": strip(17, 16) });
  add("tiny", { "idle.png": strip(1, 8) });
  add("nojson", { "idle.png": strip(1, 32), "pet.json": "{ name: hammy" });
  add("noidle", { "done.png": strip(1, 32) });
  add("bad.name", { "idle.png": strip(1, 32) });
  const found = Object.fromEntries(discoverCustomPets(root).map((p) => [p.id, p]));
  assert.deepEqual(found["custom:hamster"], { id: "custom:hamster", name: "Hammy", folder: "hamster", frameSize: null, moods: { idle: 4, waiting: 2 } });
  const reasons = {
    big: /file too large/, notpng: /not a PNG image: idle\.png/, tall: /height 40 is not the frame size 32/, many: /17 frames, max 16/,
    tiny: /frame size 8 not in 16\.\.256/, nojson: /malformed pet\.json/, noidle: /no idle\.png/, "bad.name": /bad folder name/
  };
  for (const [name, why] of Object.entries(reasons)) assert.match(found[`custom:${name}`]?.error ?? "", why, name);
  assert.deepEqual(updatePetPrefs(serveDir, { kind: "custom:hamster" }, { env }).kind, "custom:hamster");
  assert.throws(() => updatePetPrefs(serveDir, { kind: "custom:big" }, { env }), /cannot be used: file too large/);
  if (process.platform !== "win32") {
    const outside = makeTempDir("reckon-pet-outside-");
    fs.writeFileSync(path.join(outside, "idle.png"), strip(1, 32));
    fs.symlinkSync(outside, path.join(root, "linked"));
    assert.match(discoverCustomPets(root).find((p) => p.id === "custom:linked").error, /outside the pets root/, "a link out of the root is refused");
  }
  assert.deepEqual(parsePetJson('﻿{"name":"A","frameSize":16,"extra":1}'), { name: "A", frameSize: 16 });
  assert.match(parsePetJson('{"frameSize": 300}').error, /bad frameSize 300/);
  assert.deepEqual(discoverCustomPets(path.join(root, "missing")), [], "no pets folder: no custom pets");

  for (const state of Object.keys(TRAY_STATES)) {
    const png = trayIcon({ kind: "fox" }, state, 32);
    assert.deepEqual(pngSize(png), { width: 32, height: 32 }, state);
  }
  assert.deepEqual(pngSize(trayIcon({ kind: "custom:hamster" }, "down", 1000)), { width: 256, height: 256 }, "a custom pet's tray icon is the cat, sizes are capped");
  assert.notDeepEqual(trayIcon({ kind: "fox" }, "waiting"), trayIcon({ kind: "fox" }, "idle"), "each state has its own picture");
});

test("serve pet: /api/pet, the custom strips and the tray icon over HTTP", async () => {
  const stateRoot = makeTempDir("reckon-pet-http-");
  const root = makeTempDir("reckon-pet-http-root-");
  fs.mkdirSync(path.join(root, "hamster"));
  const idle = strip(3, 24);
  fs.writeFileSync(path.join(root, "hamster", "idle.png"), idle);
  const svc = await startServe({ port: 0, stateRoot, env: { RECKON_PETS_DIR: root, RECKON_SERVE_ASSISTANT: "off" }, version: "test" });
  try {
    const token = readOrCreateToken(resolveServeDir(stateRoot));
    const call = (p, init = {}) => fetch(`${svc.url}${p}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) } });
    const pet = await (await call("/api/pet")).json();
    assert.deepEqual(pet.prefs, DEFAULT_PREFS);
    assert.deepEqual(pet.kinds, KINDS);
    assert.equal(pet.custom[0].id, "custom:hamster");
    assert.equal(pet.petsRoot, path.resolve(root));
    const set = await call("/api/pet", { method: "POST", body: JSON.stringify({ kind: "robot", shown: false }) });
    assert.equal(set.status, 200);
    assert.deepEqual((await set.json()).prefs, { ...DEFAULT_PREFS, kind: "robot", shown: false });
    const state = await (await call("/api/pet/state")).json();
    assert.equal(state.mood, "idle");
    assert.equal(state.kind, "robot");
    assert.equal(state.desktop, false);
    assert.equal(state.label, "Nothing to do");
    const stripRes0 = await call("/api/pet/strip?mood=working&size=48&flat=1");
    assert.equal(stripRes0.headers.get("content-type"), "image/png");
    assert.deepEqual(pngSize(Buffer.from(await stripRes0.arrayBuffer())), { width: 48 * FRAMES, height: 48 });
    assert.equal((await call("/api/pet/strip?mood=party")).status, 400);
    assert.equal((await call("/api/pet/strip?pose=flying")).status, 400);
    assert.equal(state.unread, 0);
    const post = (p, body) => call(p, { method: "POST", body: JSON.stringify(body) });
    assert.equal((await post("/api/tasks", { text: "Tidy the README" })).status, 409, "no workspace allowed: no task");
    assert.equal((await post("/api/tasks", { text: "" })).status, 400);
    assert.equal((await post("/api/tasks", { text: "x", workspace: "/elsewhere" })).status, 409);
    assert.ok((await (await call("/api/pet/seen")).json()).primedAt, "the service's ledger is primed");
    assert.equal((await post("/api/pet/seen", { all: true })).status, 200);
    assert.equal((await post("/api/pet/seen", { all: "yes" })).status, 400);
    const sound = await call("/api/pet/sound?name=waiting");
    assert.equal(sound.headers.get("content-type"), "audio/wav");
    assert.equal(Buffer.from(await sound.arrayBuffer()).toString("latin1", 0, 4), "RIFF");
    assert.equal((await call("/api/pet/sound?name=party")).status, 400);
    const refused = await call("/api/pet", { method: "POST", body: JSON.stringify({ kind: "<script>" }) });
    assert.equal(refused.status, 400);
    const icon = await call("/api/pet/icon?state=down&size=48");
    assert.equal(icon.headers.get("content-type"), "image/png");
    assert.deepEqual(pngSize(Buffer.from(await icon.arrayBuffer())), { width: 48, height: 48 });
    assert.equal((await call("/api/pet/icon?state=party")).status, 400);
    const stripRes = await call("/api/pets/hamster/waiting.png");
    assert.equal(stripRes.status, 200, "a mood without its own strip gets idle's");
    assert.deepEqual(Buffer.from(await stripRes.arrayBuffer()), idle);
    for (const p of ["/api/pets/ghost/idle.png", "/api/pets/hamster/party.png", "/api/pets/hamster/idle.gif", "/api/pets/%E0%A4%A/idle.png", "/api/pets/..%2F..%2Fetc/idle.png"]) assert.equal((await call(p)).status, 404, p);
    assert.equal((await fetch(`${svc.url}/api/pet`)).status, 401, "no token, no pet");
    for (const file of ["pet.js", "pet-art.js", "pet-brain.js"]) {
      const r = await call(`/${file}`);
      assert.equal(r.status, 200, file);
      assert.match(r.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    }
  } finally {
    await svc.close();
  }
});

test("serve pet: the daily budget guard and the desktop pet's state and strips", () => {
  // The threshold as typed; worried only on sufficient known spend; anything else is below or unknown, never $0.
  assert.deepEqual([parseThreshold("2.50"), parseThreshold("0"), parseThreshold(" 10 "), parseThreshold("-1"), parseThreshold("1e3"), parseThreshold("ten"), parseThreshold("2000000")], [2.5, 0, 10, null, null, null, null]);
  const day = "2026-12-04";
  assert.equal(budgetDecision({ status: "known", knownUsd: 3 }, 2.5, day).worried, true);
  assert.equal(budgetDecision({ status: "known", knownUsd: 1 }, 2.5, day).level, "below");
  assert.equal(budgetDecision({ status: "partial", knownUsd: 3 }, 2.5, day).worried, true, "the priced part alone reaches it");
  assert.equal(budgetDecision({ status: "partial", knownUsd: 1 }, 2.5, day).level, "unknown", "a partial day below is unknown, not below");
  assert.equal(budgetDecision({ status: "unknown", knownUsd: null }, 2.5, day).level, "unknown");
  assert.equal(budgetDecision(null, null, day).level, "off");
  assert.match(budgetDecision({ status: "known", knownUsd: 0.004 }, 0, day).text, /\$0\.004 recorded today \(UTC 2026-12-04\), threshold \$0\.00; an estimate/);

  // The worried drawing adds the brows and the sweat drop and nothing else changes.
  const calm = compose("cat", "idle", 0);
  const worried = compose("cat", "idle", 0, "mood", true);
  assert.notDeepEqual([...worried], [...calm]);
  assert.ok(worried.includes(0xff5db8f5), "the sweat drop");
  assert.deepEqual([...compose("cat", "idle", 0, "sleeping", true)], [...compose("cat", "idle", 0, "sleeping")], "asleep: no worry drawn");
  const brain = new PetBrain({});
  brain.onBudget(budgetDecision({ status: "known", knownUsd: 3 }, 2.5, day));
  assert.equal(brain.view().worried, true);
  brain.onReachable(false, 0);
  assert.equal(brain.view().worried, false, "fallen over: not worried");
  brain.onBudget(null);
  assert.equal(brain.view().budget, null);

  // The desktop pet: the dashboard's order over the service's own seen ledger, the job a click opens.
  const now = Date.parse("2026-12-04T10:00:00.000Z");
  const status = { paused: false, queue: { running: 0, submitted: 0 } };
  const recent = [{ jobId: "j9", status: "completed", completedAt: "2026-12-04T09:55:00.000Z", title: "tidy" }, { jobId: "j8", status: "failed", completedAt: "2026-12-04T09:00:00.000Z" }];
  const prefs = { ...DEFAULT_PREFS, kind: "fox", size: 96, desktop: true, budgetUsd: 1, desktopSounds: true };
  const ledger = normalizeLedger({ primedAt: "2026-12-04T09:30:00.000Z", seen: {} });
  const s1 = desktopState({ status, attention: { questions: [], recent }, cost: { status: "known", knownUsd: 2 }, prefs, ledger, now });
  assert.deepEqual({ mood: s1.mood, jobId: s1.jobId, worried: s1.worried, size: s1.size, kind: s1.kind, desktop: s1.desktop, unread: s1.unread, sounds: s1.sounds, shown: s1.shown }, { mood: "done", jobId: "j9", worried: true, size: 96, kind: "fox", desktop: true, unread: 1, sounds: true, shown: true });
  assert.match(s1.label, /^Done: tidy - budget: \$2\.00 recorded today/);
  const s2 = desktopState({ status, attention: { questions: [{ jobId: "q1", title: "pick" }], recent }, prefs: { ...prefs, kind: "custom:hamster" }, ledger, now });
  assert.deepEqual([s2.mood, s2.jobId, s2.kind, s2.label], ["waiting", "q1", "cat", "Waiting for your answer: pick"]);
  assert.equal(desktopState({ status, attention: { questions: [], recent }, prefs, ledger: markSeen(ledger, "j9", recent[0].completedAt), now }).mood, "idle", "a result seen anywhere is not new on the desktop");

  // The service's ledger: primed on first read, one result or all of them marked seen, bad bodies refused.
  const serveDir = makeTempDir("reckon-pet-seen-");
  const first = readSeen(serveDir, now);
  assert.equal(first.primedAt, new Date(now).toISOString());
  assert.deepEqual(readSeen(serveDir, now + 1000), first, "kept, not primed again");
  assert.deepEqual(markResultsSeen(serveDir, { jobId: "j9", completedAt: recent[0].completedAt }, recent).seen, { j9: recent[0].completedAt });
  assert.deepEqual(Object.keys(markResultsSeen(serveDir, { all: true }, recent).seen).sort(), ["j8", "j9"]);
  for (const bad of [[], { jobId: 1 }, { all: "yes" }]) assert.throws(() => markResultsSeen(serveDir, bad, recent), (e) => e instanceof PetError && e.status === 400);

  // The sounds as WAV for the desktop pet.
  const wav = petSound("done");
  assert.equal(wav.toString("latin1", 0, 4), "RIFF");
  assert.equal(wav.toString("latin1", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(24), 22050);
  assert.equal(wav.length, 44 + synth("done", 22050, 0.5).length * 2);
  assert.throws(() => petSound("party"), (e) => e instanceof PetError && e.status === 400);

  // A strip: eight frames side by side; flat keeps only opaque pixels (the soft shadow goes).
  const strip = petStrip({ kind: "blob" }, { mood: "working", size: 32 });
  assert.deepEqual(pngSize(strip), { width: 32 * FRAMES, height: 32 });
  assert.notDeepEqual(petStrip({ kind: "blob" }, { mood: "working", size: 32, flat: true }), strip);
  assert.throws(() => petStrip({}, { mood: "party" }), (e) => e instanceof PetError && e.status === 400);
  assert.notDeepEqual(petStrip({ kind: "blob" }, { mood: "working", size: 32, unread: 3 }), strip, "the unread badge is drawn into the frames");
});

test("serve pet: every control has a hint and every string exists in each language; the trays use the service's pet", async () => {
  const { HELP_BY_LANG, HELP_FOR_VIEW, LANGS, dataActionIds, tKeysInSource } = await import("../scripts/lib/serve-ui/help.js");
  const { DICT } = await import("../scripts/lib/serve-ui/i18n.js");
  const src = fs.readFileSync(path.join(UI_DIR, "pet.js"), "utf8");
  const app = fs.readFileSync(path.join(UI_DIR, "app.js"), "utf8");
  const ids = [...dataActionIds(src), ...dataActionIds(app).filter((id) => id.includes("pet"))];
  assert.ok(ids.length >= 20, "the pet's controls are labelled");
  const keys = [...tKeysInSource(src), ...KINDS.map((k) => `pet.kind.${k}`), ...["idle", "thinking", "working", "waiting", "done", "failed", "cancelled", "needs-setup"].map((m) => `pet.mood.${m}`),
    ...["idle", "paused", "waiting", "working", "queued", "done", "failed", "cancelled", "setup", "down"].map((s) => `pet.say.${s}`), ...["answer", "steer", "task"].map((m) => `pet.chat.mode.${m}`)];
  for (const l of LANGS) {
    const { TOPICS, ACTIONS } = HELP_BY_LANG[l];
    for (const id of ids) assert.ok(ACTIONS[id]?.hint, `action ${id} has a hint in ${l}`);
    for (const key of keys) assert.ok(DICT[l][key] != null, `dictionary key ${key} in ${l}`);
    const topic = TOPICS.find((x) => x.id === "pet");
    assert.ok(topic?.summary, `the pet topic in ${l}`);
    assert.ok(TOPICS.find((x) => x.id === "tray").related.includes("pet"));
  }
  assert.equal(HELP_FOR_VIEW.pet, "pet");
  assert.ok(/name === "pet"/.test(app) && /petUi\.start\(\)/.test(app), "the page routes #/pet and starts the pet");
  assert.ok(!/innerHTML/.test(src), "the pet never writes HTML");
  assert.ok(/root\.hidden = !prefs\.shown \|\| prefs\.desktop/.test(src), "on the desktop, the pet leaves the browser");
  assert.ok(/"\/api\/tasks"/.test(src) && /pet\.chat\.mode\./.test(src), "Quick Chat can always write: answer, steer or a new task");
  for (const tray of [path.join("tray", "windows", "reckon-tray.ps1"), path.join("tray", "linux", "reckon-tray.py")]) {
    const text = fs.readFileSync(path.join(RECKON_PLUGIN_ROOT, "..", tray), "utf8");
    assert.ok(text.includes("/api/pet/icon?state="), `${tray} draws the service's pet`);
    assert.ok(text.includes("/api/pet/state") && text.includes("/api/pet/strip?flat=1") && text.includes("Pet on the desktop") && text.includes("desktop-pet.json"), `${tray} has the desktop pet`);
    // The desktop pet offers what the dashboard pet offers: the same menu, Quick Chat with all three ways to write.
    for (const item of ["Quick Chat", "Open the job", "Cancel the run", "Mark results as seen", "Turn sounds on", "Pet settings", "Move the pet to the browser", "Tuck the pet away", "Needs your answer", "Running", "New task", "Next", "Start task", "Drag to move", "Ctrl+Enter", "/api/tasks", "/api/pet/seen", "/api/pet/sound?name=", "unread="]) assert.ok(text.includes(item), `${tray}: ${item}`);
  }
  // Field report 3.231.0: under StrictMode a missing member of the service's answer (or of the panel's own records)
  // ended a click with PropertyNotFoundException, and a topmost status note took the focus from the text being typed.
  const win = fs.readFileSync(path.join(RECKON_PLUGIN_ROOT, "..", "tray", "windows", "reckon-tray.ps1"), "utf8");
  for (const fn of ["ConvertTo-ChatRefine", "ConvertTo-ChatDrop", "ConvertTo-ChatQuestion", "ConvertTo-ChatBusy"]) assert.ok(win.includes(`function ${fn}(`), `the Windows tray normalises what it reads: ${fn}`);
  assert.ok(!/\$c\.(refine|drop) = \$R\.data/.test(win) && !/refine = \$null/.test(win), "the panel never reads the service's answer raw, and its card record is never null");
  assert.ok(/cp\.ExStyle \|= 0x08000000 \| 0x00000008/.test(win) && /\$b\.TopMost = -not \$script:ui/.test(win), "a status note is topmost through its style, never activated");
  // Field report 3.231.1: the focus was still lost (the old tray kept running after an install; the browser chat was
  // redrawn and refocused on every poll) and a long card did not fit.
  assert.ok(/WaitOne\(10000\)/.test(win) && /Stop-Process -Id \$old\.ProcessId/.test(win) && /-notmatch "reckon-tray\\\.ps1"/.test(win), "a starting tray replaces the running one in its session");
  assert.ok(/\$script:deskSize -eq \$Size/.test(win), "the desktop pet is not recreated on every poll");
  assert.ok(/function Add-ChatFold\(/.test(win) && /\$scroll\.AutoScroll = \$true/.test(win), "the Windows card folds and scrolls in its own frame");
  const lin = fs.readFileSync(path.join(RECKON_PLUGIN_ROOT, "..", "tray", "linux", "reckon-tray.py"), "utf8");
  assert.ok(/Gtk\.Expander\(/.test(lin) && /set_max_content_height\(/.test(lin), "the Linux card folds and scrolls in its own frame");
  assert.ok(/function refreshChat\(\)/.test(src) && /if \(chat\) refreshChat\(\);/.test(src) && /if \(quiet && !inside\) return;/.test(src), "a poll refreshes the browser chat quietly, never taking the focus");
  assert.ok(/class: "pet-fold"/.test(src) && /\.pet-chat \.pet-cardview \{ max-height/.test(fs.readFileSync(path.join(UI_DIR, "styles.css"), "utf8")), "the browser card folds and scrolls in its own frame");
});
