// SPDX-License-Identifier: AGPL-3.0-or-later
// Field screenshot 2026-10-22: content work asked to run mvn tests; fetch causes disappeared after a green setup GET.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import { chatCompletion, pingApi } from "../scripts/lib/llm.mjs";

const card = (over = {}) => ({ title: "Overview", kind: "research", risk: "low", result_type: "response", output_language: "ru",
  context: "Inspect actual files", what_to_do: ["Explain the project"],
  acceptance: [{ text: "Explains the purpose", verification: "response", expected: "A grounded explanation", command: "" }],
  checks: [], negative_cases: [], known_traps: [], allowed_paths: [], forbidden_paths: [], assumptions: [], ...over });
const questions = (list) => list.map((question) => ({ question, why: "Scope", kind: "text", options: [], suggested: "" }));
const refine = (over = {}, list = [], args = {}) => runRefine({ task: "Расскажи про проект", env: {},
  facts: { gate: { command: "mvn -q test" }, paths: [] }, ask: async () => JSON.stringify({ card: card(over), questions: questions(list) }), ...args });
const unnecessary = "Нужно ли фактически запускать mvn -q test при подготовке ответа?";
const depth = "Насколько подробным должен быть обзор проекта?";

for (const result_type of ["response", "artifact"]) test(`${result_type}: irrelevant test questions do not become questions or assumptions`, async () => {
  const over = result_type === "artifact" ? { result_type, allowed_paths: ["config.json (create)"], acceptance: [{ text: "Valid JSON", verification: "artifact", expected: "port8080", artifact: { path: "config.json", format: "json" } }] } : {};
  for (const gate of [null, { command: "mvn -q test" }]) for (const assume of [false, true]) {
    const task = result_type === "artifact" ? "Создай config.json с настройками сервиса" : "Расскажи про проект";
    const r = await refine(over, [depth, unnecessary, "Which command runs the tests?"], { task, assume, facts: { gate } });
    if (!assume && result_type === "artifact") assert.deepEqual(r.questions.map(q => q.question), [depth]);
    else { assert.equal(r.status, "ready"); assert.equal(r.flags.until, null); assert.ok(!r.assumptions.some(a => /mvn|Which command/.test(a))); }
  }
});

test("discussion of tests and format questions remain; change and legacy command selection remains", async () => {
  const content = ["Should the explanation cover how to run tests?", "Which test command should the report explain?", "Нужно ли объяснить, как запускать тесты?", "Какие поля включить в JSON?"];
  const r = await refine({}, content, { task: "Составь памятку по работе с проектом и его проверкам", facts: {} });
  assert.deepEqual(r.questions.map(q => q.question), content);
  for (const over of [{ result_type: "change" }, { result_type: "mixed" }, { result_type: undefined }]) {
    const q = "Which command runs the tests?";
    const found = await refine({ ...over, allowed_paths: ["src/a.mjs"], acceptance: [{ text: "Works", command: "npm test", expected: "exit0", verification: "command" }] }, [q], { task: "Исправь сбой разбора в src/a.mjs", facts: {} });
    assert.ok(found.questions.some(x => x.question === q));
  }
});

test("an explicitly agreed response command is retained without write authority", async () => {
  const r = await refine({ acceptance: [{ text: "Check answer", verification: "command", deliverable: "response", origin: "human", command: "node verify-answer.mjs", expected: "exit0" }] }, [], { task: "Compute and check with node verify-answer.mjs" });
  assert.equal(r.flags.write, false); assert.equal(r.contract.criteria[0].command, "node verify-answer.mjs");
});

test("successful health GET and failed actual POST remain separate; the safe socket cause survives", async () => {
  let posts = 0;
  const server = http.createServer((req, res) => { if (req.url === "/models") { res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"data":[]}'); } else { posts++; req.socket.destroy(); } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await pingApi({ baseUrl, apiKey: "fixture-not-real" })).available, true);
    const r = await refine({}, [], { ask: () => chatCompletion({ baseUrl, apiKey: "fixture-not-real", model: "fixture", maxRetries: 0, timeoutMs: 3000, messages: [{ role: "user", content: "overview" }] }) });
    assert.equal(r.status, "error"); assert.match(r.reason, /UND_ERR_SOCKET|ECONNRESET/); assert.equal(posts, 1);
    assert.ok(!r.reason.includes(baseUrl));
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test("nested causes are bounded, cycle-safe and allowlisted; no nested messages or credential URLs leak", async () => {
  const secret = "private-fixture-token-9842";
  const nested = Object.assign(new Error(`https://user:${secret}@host.invalid/?api_key=${secret}`), { code: "ECONNREFUSED" });
  const aggregate = new AggregateError([nested, { code: secret }], secret); aggregate.cause = aggregate;
  const e = new TypeError(`fetch failed https://user:${secret}@host.invalid`, { cause: aggregate });
  const r = await refine({}, [], { ask: async () => { throw e; } });
  assert.match(r.reason, /ECONNREFUSED/); assert.ok(r.reason.length < 800);
  for (const s of [secret, "host.invalid", "user:", "Error:"]) assert.ok(!r.reason.includes(s));
  const ordinary = await refine({}, [], { ask: async () => { throw new Error("connect ECONNREFUSED"); } });
  assert.equal(ordinary.reason, "model call failed: connect ECONNREFUSED");
  const token = "local-secret-a923898124";
  const redacted = await refine({}, [], { env: { RECKON_API_KEY: token }, ask: async () => { throw new Error(`key ${token}`); } });
  assert.ok(!redacted.reason.includes(token));
  const hostile = Object.defineProperty({}, "cause", { get() { throw new Error("getter"); } });
  assert.equal((await refine({}, [], { ask: async () => { throw hostile; } })).status, "error");
});


test("failure and retry without questions preserve human source and typed refinement", async () => {
  const frozen=JSON.parse(fs.readFileSync(new URL('./fixtures/arcade-preparation-field-v1.json',import.meta.url),'utf8'));
  assert.equal(frozen.provenance.operatorCodeIncluded,false);assert.equal(Object.keys(frozen.frozenFiles).length,3);
  const original=frozen.result;
  assert.equal(original.status,'ready');assert.equal(original.contract,null);assert.ok(original.findings.some(f=>f.severity==='blocking'));
  const replay=await runRefine({task:original.task,answers:original.source.answers,facts:original.facts,env:{},ask:async()=>JSON.stringify({card:original.card,questions:[]})});
  assert.equal(replay.status,'error','verbatim bad field card is blocked without a paid call or operator code');
  assert.equal(replay.contract,null);assert.equal(replay.flags,null);assert.equal(replay.source.task,original.source.task);
  assert.deepEqual(replay.source.answers,original.source.answers);assert.ok(replay.findings.some(f=>f.severity==='blocking'));
  // Arcade field: ready + blocking findings + null contract was offered as runnable.
  for(const args of [{assume:true},{answers:[{id:'q1',question:'Сборка?',answer:'Создать Gradle wrapper'}]}]) {
    const blocked=await refine({result_type:'change',allowed_paths:['gradlew (create)'],acceptance:[{text:'Manifest',verification:'artifact',artifact:{path:'/artifacts/hash-manifest.sha256 (create)',format:'text'}}]},[],{task:'Подготовь сборку и манифест',...args});
    assert.equal(blocked.status,'error','invalid typed acceptance can never be offered as ready');
    assert.equal(blocked.contract,null);assert.equal(blocked.flags,null);
    assert.equal(blocked.source.task,'Подготовь сборку и манифест');
    assert.ok(blocked.findings.some(f=>f.severity==='blocking'),'the actionable conflict survives');
  }
  let recoveryCalls=0;
  const artifactCard=card({result_type:'artifact',allowed_paths:['build/manifest.sha256 (create)'],acceptance:[{text:'Manifest',verification:'artifact',artifact:{path:'build/manifest.sha256',format:'text'},expected:'Actual SHA256 values'}]});
  const repaired=await refine({},[],{task:'Создай manifest.sha256 в build',assume:true,ask:async prompt=>{
    recoveryCalls++;
    if(recoveryCalls===2){assert.match(prompt,/SCHEMA RECOVERY/);assert.match(prompt,/Создай manifest.sha256 в build/);}
    return JSON.stringify({card:recoveryCalls===1?{...artifactCard,acceptance:[{...artifactCard.acceptance[0],artifact:{path:'/artifacts/manifest.sha256 (create)',format:'text'}}]}:artifactCard,questions:[]});
  }});
  assert.equal(recoveryCalls,2);assert.equal(repaired.status,'ready');assert.equal(repaired.contract.criteria[0].artifact.path,'build/manifest.sha256');assert.equal(repaired.stats.recovery_attempts,1);
});