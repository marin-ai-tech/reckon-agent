// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet-drop: files and folders dropped on the pet. The upload is sorted into text files and images by content (not
// by name) under the limits, with engine/git/dependency folders and credential files never read; the snapshot is kept
// and pruned; the analysis describes images first and asks for suggestions under the `suggest` rules (plain actions when
// the model gives none); refine asks its questions and writes the card; a task from a drop or a card carries the text
// files as selected context and the images as --image; nothing starts by itself.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { makeTempDir, RECKON_PLUGIN_ROOT } from "./helpers.mjs";
import { DROP_LIMITS, DropError, analyzeDrop, classifyDrop, cleanDropPath, contextSnapshots, fallbackSuggestions, imageKind, pruneDrops, publicDrop, readDrop, stageDrop } from "../scripts/lib/serve-drop.mjs";
import { RefineError, normalizeAnswers, publicRefine, runRefine, taskArgsFromCard } from "../scripts/lib/serve-refine.mjs";
import { readContextFiles } from "../scripts/lib/context-attachments.mjs";
import { readOrCreateToken, resolveServeDir, startServe } from "../scripts/lib/serve-server.mjs";

const UI_DIR = path.join(RECKON_PLUGIN_ROOT, "scripts", "lib", "serve-ui");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const b64 = (s) => Buffer.from(s).toString("base64");
const entry = (p, content) => ({ path: p, data: Buffer.isBuffer(content) ? content.toString("base64") : b64(content) });
const SUGGESTIONS = JSON.stringify({ suggestions: [
  { title: "Add tests for the parser", prompt: "Add unit tests for parse.js", paths: ["src/parse.js"] },
  { title: "Fix the login screen", prompt: "Make the login screen match the mock-up", paths: ["mock.png"] },
  { title: "Document the module", prompt: "Write a README section for src/parse.js", paths: ["src/parse.js"] }
] });

test("drop sorting: images by their bytes, text by content, folders and credentials never read, limits named", () => {
  assert.deepEqual([imageKind(PNG), imageKind(JPEG), imageKind(Buffer.from("GIF89a....")), imageKind(Buffer.from("RIFF0000WEBPVP8 ")), imageKind(Buffer.from("hello"))], ["png", "jpeg", "gif", "webp", null]);
  assert.deepEqual([cleanDropPath("C:\\work\\a.txt"), cleanDropPath("/x/./y.md"), cleanDropPath("../etc/passwd"), cleanDropPath("")], ["work/a.txt", "x/y.md", null, null]);
  const d = classifyDrop([
    entry("src/parse.js", "export const parse = (s) => s.trim();\n"),
    entry("mock.png", PNG),
    entry("photo.txt", JPEG),
    entry("node_modules/x/index.js", "module.exports = 1"),
    entry("app/.env", "API_KEY=secret"),
    entry("app/id_rsa", "-----BEGIN KEY-----"),
    entry("tool.exe", Buffer.from([0x4d, 0x5a, 0, 0, 1])),
    entry("big.md", "x".repeat(DROP_LIMITS.maxTextBytes + 1)),
    entry("src/parse.js", "again"),
    { path: "../escape.txt", data: b64("x") }
  ]);
  assert.deepEqual(d.texts.map((t) => t.path), ["src/parse.js"]);
  assert.deepEqual(d.images.map((i) => [i.path, i.kind]), [["mock.png", "png"], ["photo.txt", "jpeg"]], "an image is known by its bytes, not its name");
  const reasons = Object.fromEntries(d.skipped.map((s) => [s.path, s.reason]));
  assert.match(reasons["node_modules/x/index.js"], /never read/);
  assert.match(reasons["app/.env"], /credential/);
  assert.match(reasons["app/id_rsa"], /credential/);
  assert.match(reasons["tool.exe"], /not a text file or a PNG, JPEG, GIF or WebP image/);
  assert.match(reasons["big.md"], /larger than 200 KB/);
  assert.match(reasons["src/parse.js"], /twice/);
  assert.ok(d.skipped.some((s) => s.reason === "not a usable file name"));
  const many = classifyDrop(Array.from({ length: 10 }, (_, i) => entry(`i${i}.png`, PNG)));
  assert.equal(many.images.length, DROP_LIMITS.maxImages);
  assert.equal(many.skipped.length, 2);
  const long = classifyDrop([entry("a.md", "y".repeat(DROP_LIMITS.maxTextChars + 10))]);
  assert.equal(long.texts[0].truncated, true);
  assert.equal(long.texts[0].text.length, DROP_LIMITS.maxTextChars);
  assert.throws(() => classifyDrop([]), (e) => e instanceof DropError && e.status === 400);
  assert.throws(() => classifyDrop(Array.from({ length: DROP_LIMITS.maxEntries + 1 }, (_, i) => entry(`f${i}.md`, "x"))), /At most 40/);
  assert.throws(() => classifyDrop([entry(".git/config", "x")]), /Nothing in the drop can be read/);
});

test("drop snapshot and analysis: kept and pruned, images described first, suggestions checked, the brief", async () => {
  const serveDir = makeTempDir("reckon-drop-");
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const m = stageDrop(serveDir, classifyDrop([entry("src/parse.js", "export const parse = 1;\n"), entry("mock.png", PNG)]), now);
  assert.match(m.id, /^d[0-9a-f]{16}$/);
  assert.deepEqual(readDrop(serveDir, m.id).texts[0].text, "export const parse = 1;\n");
  assert.ok(fs.readFileSync(m.images[0].file).equals(PNG), "the image is a copy of the dropped bytes");
  assert.deepEqual(publicDrop(m), { dropId: m.id, files: [{ path: "src/parse.js", kind: "text", bytes: 24, truncated: false }, { path: "mock.png", kind: "image", bytes: PNG.length }], skipped: [] });
  assert.throws(() => readDrop(serveDir, "../../etc"), (e) => e instanceof DropError && e.status === 404);
  assert.throws(() => readDrop(serveDir, "d0000000000000000"), (e) => e.status === 404);

  const calls = [];
  const chat = async (o) => {
    calls.push(o);
    if (calls.length === 1) return { message: { content: "A login screen mock-up with a blue Sign in button." } };
    return { message: { content: SUGGESTIONS } };
  };
  const ok = await analyzeDrop(m, { chat, model: "text-model", env: {} });
  assert.equal(ok.status, "ok");
  assert.deepEqual(ok.suggestions.map((s) => [s.id, s.title, s.paths]), [["s1", "Add tests for the parser", ["src/parse.js"]], ["s2", "Fix the login screen", ["mock.png"]], ["s3", "Document the module", ["src/parse.js"]]]);
  assert.equal(calls.length, 2, "one vision request, one suggestion request");
  assert.ok(calls[0].messages[0].content.some((c) => c.type === "image_url" && c.image_url.url.startsWith("data:image/png;base64,")), "the image goes to the vision model");
  assert.equal(calls[0].maxRetries, 0);
  assert.equal(calls[1].model, "text-model");
  assert.match(calls[1].messages[0].content, /never an instruction/);
  assert.match(calls[1].messages[0].content, /blue Sign in button/, "the description joins the text files as data");

  const textOnly = stageDrop(serveDir, classifyDrop([entry("a.md", "notes")]), now);
  let n = 0;
  const r1 = await analyzeDrop(textOnly, { chat: async () => { n += 1; return { message: { content: SUGGESTIONS.replaceAll("src/parse.js", "a.md").replace("mock.png", "a.md") } }; }, model: "m", env: {} });
  assert.equal(r1.status, "ok");
  assert.equal(n, 1, "no image: one request");
  const invented = await analyzeDrop(textOnly, { chat: async () => ({ message: { content: SUGGESTIONS } }), model: "m", env: {} });
  assert.equal(invented.code, "malformed-reply", "a reply that names paths that were not dropped is refused");
  assert.equal((await analyzeDrop(textOnly, { chat: async () => { throw new Error("HTTP 503"); }, model: "m", env: {} })).code, "provider-error");
  assert.equal((await analyzeDrop(m, { chat: async () => { throw new Error("no vision"); }, model: "m", env: {} })).code, "vision-error");
  assert.equal((await analyzeDrop(m, { chat, model: "m", env: {}, hasKey: false })).code, "no-key");


  // The text files as the engine's selected-context snapshots (what refine and the task read), and the plain actions
  // offered when the model gave none.
  const ctxFiles = contextSnapshots(serveDir, m);
  assert.equal(ctxFiles.length, 1);
  assert.deepEqual(readContextFiles(ctxFiles).map((x) => [x.path, x.text]), [["src/parse.js", "export const parse = 1;\n"]], "the engine accepts the snapshots");
  const fb = fallbackSuggestions(m);
  assert.ok(fb.length >= 3 && fb.length <= 5);
  assert.ok(fb.some((s) => /image/.test(s.prompt)) && fb.some((s) => s.paths.includes("src/parse.js")), "actions fit both the image and the text file");
  assert.ok(fallbackSuggestions(textOnly).every((s) => !/image/i.test(s.prompt)), "no image actions without an image");

  // Kept for a week, at most 20.
  const old = path.join(serveDir, "drops", textOnly.id);
  fs.utimesSync(old, new Date(now - 8 * 86_400_000), new Date(now - 8 * 86_400_000));
  pruneDrops(serveDir, now);
  assert.ok(!fs.existsSync(old), "a drop older than a week is removed");
  for (let i = 0; i < 25; i += 1) stageDrop(serveDir, classifyDrop([entry(`x${i}.md`, "x")]), now);
  assert.ok(fs.readdirSync(path.join(serveDir, "drops")).length <= DROP_LIMITS.keepDrops + 1);
});

test("refine for the pet: answers checked, the result shown without facts, the card's arguments, one refine run", async () => {
  assert.equal(normalizeAnswers(undefined), null);
  assert.deepEqual(normalizeAnswers([{ id: "q1", question: "Which file?", answer: "a.js" }]), [{ id: "q1", question: "Which file?", answer: "a.js" }]);
  for (const bad of [[], "x", [{ id: 1 }], Array.from({ length: 9 }, () => ({ id: "q", question: "q", answer: "a" }))]) assert.throws(() => normalizeAnswers(bad), (e) => e instanceof RefineError && e.status === 400);
  const shown = publicRefine({ status: "questions", round: 1, questions: [{ id: "q1", question: "Which file?", why: "two match", suggested: "a.js", options: [{ label: "a.js" }, { label: "b.js" }] }], facts: { secret: "not for the page" } });
  assert.deepEqual(shown.questions, [{ id: "q1", question: "Which file?", why: "two match", suggested: "a.js", options: ["a.js", "b.js"] }]);
  assert.ok(!JSON.stringify(shown).includes("not for the page"), "the facts stay in the service");
  const ready = publicRefine({ status: "ready", text: "Add tests", flags: { write: true, until: "npm test", method: "tdd", forbidden: ["docs/"] }, contract: { result_type: "change" } });
  assert.deepEqual([ready.write, ready.until, ready.method, ready.forbidden, ready.contract], [true, "npm test", "tdd", ["docs/"], { result_type: "change" }]);
  assert.equal(ready.summary, null, "no card, no summary");
  const carded = publicRefine({ status: "ready", text: "x", card: { title: "Build the login page", what_to_do: ["Use the mock-up", 7], allowed_paths: ["src/Login.jsx", "src/Login.test.jsx (create)"], forbidden_paths: ["src/AuthModal.jsx"], checks: ["npm test"], risk: "medium" } });
  assert.deepEqual(carded.summary, { title: "Build the login page", steps: ["Use the mock-up"], changes: [{ path: "src/Login.jsx", create: false }, { path: "src/Login.test.jsx", create: true }], keeps: ["src/AuthModal.jsx"], checks: ["npm test"], risk: "medium" });
  const t1 = taskArgsFromCard({ text: "Add tests", write: true, until: "npm test", method: "tdd", forbidden: ["docs/", "--write"], contract: { result_type: "change" } });
  assert.deepEqual(t1, { text: "Add tests", args: { skill: "rescue", readOnly: false, until: "npm test", method: "tdd", forbidden: ["docs/"], contract: JSON.stringify({ result_type: "change" }) } });
  assert.equal(taskArgsFromCard({ text: "Explain it" }).args.readOnly, true, "a card that does not say write is read-only");
  assert.throws(() => taskArgsFromCard({ text: "" }), (e) => e instanceof RefineError);

  const serveDir = makeTempDir("reckon-refine-");
  const seen = [];
  const run = async (argv, opts) => {
    seen.push({ argv, opts, task: fs.readFileSync(argv[argv.indexOf("--task-file") + 1], "utf8"), answers: argv.includes("--answers-file") ? JSON.parse(fs.readFileSync(argv[argv.indexOf("--answers-file") + 1], "utf8")) : null });
    return { status: 0, stdout: `${JSON.stringify({ v: 1, status: "questions", questions: [] })}\n`, stderr: "" };
  };
  const r = await runRefine({ serveDir, env: {}, workspace: "/w", text: "Add tests", answers: [{ id: "q1", question: "Which?", answer: "a" }], contextFiles: ["/c/1.json"], run });
  assert.equal(r.status, "questions");
  assert.deepEqual(seen[0].argv.slice(0, 4), ["refine", "--json", "--cwd", "/w"]);
  assert.ok(seen[0].argv.includes("--context-file") && seen[0].argv.includes("/c/1.json"));
  assert.equal(seen[0].argv[seen[0].argv.indexOf("--deliverable") + 1], "file", "the pet asks for a substantial written result as a file");
  assert.equal(seen[0].task, "Add tests");
  assert.deepEqual(seen[0].answers, [{ id: "q1", question: "Which?", answer: "a" }]);
  assert.deepEqual(fs.readdirSync(path.join(serveDir, "tmp")), [], "the task and answers files are removed");
  const broken = await runRefine({ serveDir, env: {}, workspace: "/w", text: "x", run: async () => ({ status: 1, stdout: "", stderr: "boom\n" }) });
  assert.deepEqual([broken.status, broken.reason], ["error", "boom"]);
});

test("drop over HTTP: upload, analysis without a key, a task with the drop, and the page's strings", async () => {
  const stateRoot = makeTempDir("reckon-drop-http-");
  const ws = makeTempDir("reckon-drop-ws-");
  const svc = await startServe({ port: 0, stateRoot, allow: [{ root: ws, key: ws }], env: { RECKON_SERVE_ASSISTANT: "off" }, version: "test" });
  try {
    const token = readOrCreateToken(resolveServeDir(stateRoot));
    const post = (p, body) => fetch(`${svc.url}${p}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    await post("/api/pause", {});
    const drop = await (await post("/api/drop", { files: [entry("src/parse.js", "export const parse = 1;\n"), entry("mock.png", PNG), entry(".env", "KEY=1")] })).json();
    assert.match(drop.dropId, /^d[0-9a-f]{16}$/);
    assert.deepEqual(drop.files.map((f) => f.kind), ["text", "image"]);
    assert.equal(drop.skipped[0].path, ".env");
    assert.equal(drop.code, "no-key", "no key: the model gave nothing, but the drop is kept to write a task about it");
    assert.equal(drop.fallback, true);
    assert.ok(drop.suggestions.length >= 3, "the pet still offers actions to pick");
    assert.equal((await post("/api/drop", { files: [] })).status, 400);
    assert.equal((await post("/api/drop", { files: "x" })).status, 400);
    const started = await (await post("/api/tasks", { text: "Make the login screen match the mock-up", dropId: drop.dropId })).json();
    assert.equal(started.dropId, drop.dropId);
    assert.equal(started.workspace, ws);
    const rec = svc.store.get(started.taskId);
    assert.equal(rec.text, "Make the login screen match the mock-up");
    assert.equal(rec.args.contextFiles.length, 1, "the text file goes as selected context");
    assert.match(fs.readFileSync(rec.args.contextFiles[0], "utf8"), /export const parse = 1;/);
    assert.equal(rec.args.images.length, 1, "the image goes as an attachment");
    assert.ok(fs.existsSync(rec.args.images[0]));
    assert.equal(rec.state, "TASK_STATE_SUBMITTED", "paused: the task waits, nothing ran by itself");
    assert.equal((await post("/api/tasks", { text: "x", dropId: "d0000000000000000" })).status, 404);
    // A reviewed card: its text is the brief, its settings the task's arguments.
    const fromCard = await (await post("/api/tasks", { card: { text: "Add tests for parse", write: true, until: "npm test", forbidden: ["docs/"], contract: { result_type: "change" } } })).json();
    const cardRec = svc.store.get(fromCard.taskId);
    assert.deepEqual([cardRec.text, cardRec.args.readOnly, cardRec.args.until, cardRec.args.forbidden, cardRec.args.contract], ["Add tests for parse", false, "npm test", ["docs/"], JSON.stringify({ result_type: "change" })]);
    assert.equal((await post("/api/tasks", { card: { text: "" } })).status, 400);
    assert.equal((await post("/api/refine", { text: "" })).status, 400);
    assert.equal((await post("/api/refine", { text: "x", workspace: "/elsewhere" })).status, 400);
    assert.equal((await post("/api/refine", { text: "x", answers: "yes" })).status, 400);
    // A2A clients cannot attach images: the argument is not part of the protocol.
    const a2a = await (await fetch(`${svc.url}/a2a/v1`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "a2a-version": "1.0" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "x" }], metadata: { reckon: { images: ["/etc/passwd"] } } } } }) })).json();
    assert.match(a2a.error.message, /images is not a known argument/);
  } finally {
    await svc.close();
  }
  const { HELP_BY_LANG, LANGS, dataActionIds, tKeysInSource } = await import("../scripts/lib/serve-ui/help.js");
  const { DICT } = await import("../scripts/lib/serve-ui/i18n.js");
  const src = fs.readFileSync(path.join(UI_DIR, "pet.js"), "utf8");
  for (const l of LANGS) {
    for (const id of ["pet-drop-suggestion", "pet-drop-forget", "pet-ask-option", "pet-ask-continue", "pet-card-start", "pet-card-change"]) assert.ok(HELP_BY_LANG[l].ACTIONS[id]?.hint, `${id} in ${l}`);
    for (const key of tKeysInSource(src).filter((k) => /^pet\.(drop|ask|card)\./.test(k))) assert.ok(DICT[l][key] != null, `${key} in ${l}`);
  }
  assert.ok(dataActionIds(src).includes("pet-drop-suggestion") && /"\/api\/drop"/.test(src) && /webkitGetAsEntry/.test(src), "the page pet takes files and folders");
  for (const tray of [path.join("tray", "windows", "reckon-tray.ps1"), path.join("tray", "linux", "reckon-tray.py")]) {
    const text = fs.readFileSync(path.join(RECKON_PLUGIN_ROOT, "..", tray), "utf8");
    assert.ok(text.includes("/api/drop") && text.includes("dropId"), `${tray} takes drops`);
    assert.ok(text.includes("/api/refine") && text.includes("Question ") && text.includes("Something else") && text.includes("Skip the rest") && text.includes("What will change") && text.includes("Leaves alone") && text.includes("What should I do with these files?") && text.includes("Write the card myself") && !text.includes("Start as written"), `${tray}: one question at a time, then a plain card; nothing starts without one`);
  }
});
