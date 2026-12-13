// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (chat-polish, IDE-4): the operator's answer comes back on question.answered. Field (docs/BACKLOG.md IDE-4):
// question.answered carried no answer, so a replayed view (`events --from 1`), ACP and the event log could not see
// what the operator said. Pinned here: the schema bound (4000 passes, 4001 fails), the page's reconciliation by
// (job, question_id) through the actual bundled page, live and replay rows equal, and the steer command's redaction.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { finishNoQuestions } from "./helpers/task-contract-page-fixtures.mjs";
import { validateAgainstSchema, withTempWorkspace, runCompanion, childEnv, setEnv } from "./helpers.mjs";
import { redactSecrets } from "../scripts/lib/redact.mjs";
import { newQuestionId, ANSWER_ECHO_CAP } from "../scripts/lib/agent.mjs";
import { upsertJob, resolveJobLogFile, resolveInboxFile } from "../scripts/lib/state.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "core", "schemas", "agent-event.schema.json"), "utf8"));
const SECRET = "sk-test-secret";

// ---- the schema --------------------------------------------------------------------------------------------------

const answered = (over = {}) => ({ v: 1, seq: 3, at: "2026-10-21T00:00:00.000Z", job: "j1", type: "question.answered", question: "Which port?", ...over });

test("schema: question.answered answer of 4000 characters passes, 4001 fails; question_id is optional and bounded", () => {
  assert.equal(ANSWER_ECHO_CAP, 4000);
  assert.deepEqual(validateAgainstSchema(SCHEMA, answered({ question_id: "q-0123456789ab", answer: "x".repeat(4000) })), []);
  const over = validateAgainstSchema(SCHEMA, answered({ question_id: "q-0123456789ab", answer: "x".repeat(4001) }));
  assert.equal(over.length, 1, JSON.stringify(over));
  assert.match(over[0], /oneOf matched 0 branches/, "no branch accepts it");
  // ...and the reason, on the question.answered branch itself
  const branch = SCHEMA.oneOf.find((b) => b.properties?.type?.const === "question.answered");
  assert.deepEqual(validateAgainstSchema(branch, answered({ answer: "x".repeat(4000) })), []);
  const why = validateAgainstSchema(branch, answered({ answer: "x".repeat(4001) }));
  assert.equal(why.length, 1, JSON.stringify(why));
  assert.match(why[0], /answer.*length 4001 > maxLength 4000/);
  assert.deepEqual(validateAgainstSchema(SCHEMA, answered()), [], "a legacy event without question_id and answer still validates");
  assert.ok(validateAgainstSchema(SCHEMA, answered({ question_id: "" })).length > 0, "an empty id is not an id");
  assert.ok(validateAgainstSchema(SCHEMA, answered({ question_id: "q".repeat(65) })).length > 0, "the id is bounded");
  assert.ok(validateAgainstSchema(SCHEMA, answered({ answer: 5 })).length > 0, "answer is a string");
  const q = { v: 1, seq: 2, at: "2026-10-21T00:00:00.000Z", job: "j1", type: "question", question: "Which port?", question_id: "q-0123456789ab", options: [] };
  assert.deepEqual(validateAgainstSchema(SCHEMA, q), []);
});

test("newQuestionId: opaque, fresh per question - the same question text twice gets two ids", () => {
  const a = newQuestionId();
  const b = newQuestionId();
  assert.match(a, /^q-[0-9a-f]{12}$/);
  assert.notEqual(a, b);
});
function allOf(node, pred, out = []) {
  if (pred(node)) out.push(node);
  for (const c of node.children) allOf(c, pred, out);
  return out;
}
const oneOf = (page, pred) => allOf(page.html, pred)[0] || null;
const byAction = (page, action) => oneOf(page, (n) => n.attrs["data-action"] === action);
const byClass = (page, cls) => oneOf(page, (n) => String(n.attrs.class || "").split(" ").includes(cls));
const rowByKey = (page, key) => oneOf(page, (n) => n.attrs["data-key"] === key && typeof n.html === "string");
const rowsWith = (page, text) => allOf(page.html, (n) => typeof n.html === "string" && n.html.includes(text));
const intentsOf = (page) => page.posted.map((s) => JSON.parse(s)).filter((m) => m.type !== "petState");
const clickOn = (page, el) => page.byId("app").fire("click", { target: el });
const pills = (page) => rowsWith(page, 'class="row row-user"');
const rowKeys = (page) => byClass(page, "rows").children.map((c) => c.attrs["data-key"]).filter((k) => k !== "local:wait");
const rowHtml = (page) => byClass(page, "rows").children.filter((c) => c.attrs["data-key"] !== "local:wait").map((c) => c.html);
const READY_HEALTH = {
  ready: true,
  node: { available: true, detail: "v24" },
  auth: { set: true, detail: "set" },
  api: { available: true, detail: "ok" },
  balance: { available: true, detail: "5 USD", balances: [{ currency: "USD", total: 5 }] },
  nextSteps: []
};
function typeAndEnter(page, text) {
  const before = page.posted.length;
  const prompt = page.byId("prompt");
  prompt.value = text;
  page.byId("app").fire("keydown", { key: "Enter", target: prompt, preventDefault() {} });
  finishNoQuestions(page, before);
}
const ev = (seq, type, extra = {}) => JSON.stringify({ v: 1, seq, at: "2026-10-21T00:00:00.000Z", type, ...extra }) + "\n";
const Q1 = "q-aaaaaaaaaaaa";
const Q2 = "q-bbbbbbbbbbbb";
const started = (seq = 1, job = "j1") => ev(seq, "run.started", { job, title: "go", kind: "task" });
const question = (seq, id, job = "j1", text = "Which port?") => ev(seq, "question", { job, question: text, ...(id ? { question_id: id } : {}), options: ["8080", "9090"] });
const echo = (seq, id, answer, job = "j1", text = "Which port?") =>
  ev(seq, "question.answered", { job, question: text, ...(id ? { question_id: id } : {}), ...(answer === undefined ? {} : { answer }) });
const localSent = (page) => rowKeys(page).filter((k) => /^local:sent:/.test(k));

// ---- the steer command -------------------------------------------------------------------------------------------

test("handleSteer: with RECKON_API_KEY=sk-test-secret the job log and stdout lack it; the inbox line keeps it", async () => {
  await withTempWorkspace(async (ws) => {
    const restore = setEnv("CLAUDE_PLUGIN_DATA", path.join(ws, ".plugin-data"));
    try {
      const id = "task-steer-secret";
      const logFile = resolveJobLogFile(ws, id);
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.writeFileSync(logFile, "", "utf8");
      upsertJob(ws, { id, status: "running", kind: "task", title: "x", logFile, createdAt: new Date().toISOString() });
      const env = childEnv(ws, "http://127.0.0.1:9", { RECKON_API_KEY: SECRET });
      const text = `the key is ${SECRET} use it`;
      for (const json of [true, false]) {
        const r = await runCompanion(["steer", id, text, "--cwd", ws, ...(json ? ["--json"] : [])], { cwd: ws, env, timeout: 120_000 });
        assert.equal(r.status, 0, r.stderr);
        assert.ok(!r.stdout.includes(SECRET), r.stdout);
        assert.ok(!r.stderr.includes(SECRET));
        if (json) assert.equal(JSON.parse(r.stdout).text, redactSecrets(text, { RECKON_API_KEY: SECRET }));
      }
      const log = fs.readFileSync(logFile, "utf8");
      assert.match(log, /Operator steering queued: /);
      assert.ok(!log.includes(SECRET), log);
      const inbox = fs.readFileSync(resolveInboxFile(ws, id), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assert.equal(inbox.length, 2);
      assert.ok(inbox.every((m) => m.text === text), "the run reads what the operator wrote");
    } finally {
      restore();
    }
  });
});
