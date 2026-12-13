// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.189.0: October22 IDE diagnostics reject acceptance[0].artifact after depth/audience answers.
// The raw provider card was not captured. Null is a measured reproduction, never a claimed live payload.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import { normalizeCard } from "../scripts/lib/task-card.mjs";
import { normalizeContract } from "../scripts/lib/task-result-contract.mjs";

const task = "Расскажи о чем проект";
const answers = [
  { id: "q1", question: "Насколько подробным должен быть рассказ о проекте?", answer: "Поверхностный" },
  { id: "q2", question: "Для кого ответ?", answer: "РП" },
  { id: "q3", question: "На каком языке писать результат?", answer: "Русский" },
];
const criterion = { text: "Объяснить назначение по файлам проекта", verification: "response", expected: "Краткое описание назначения для руководителя проекта", command: "" };
const card = (acceptance = [{ ...criterion, artifact: null }], over = {}) => ({
  title: "Описание проекта", kind: "research", risk: "low", result_type: "response", output_language: "ru",
  context: "Опирайтесь на реальные файлы", what_to_do: ["Дать краткий ответ по-русски"], acceptance,
  checks: [], negative_cases: [], known_traps: [], allowed_paths: [], forbidden_paths: [], assumptions: [], ...over,
});
async function refine(raw, options = {}) {
  let calls = 0;
  const result = await runRefine({ task, answers, env: {}, facts: { gate: { command: "mvn -q test" }, scripts: {} },
    ask: async prompt => { calls++; assert.ok(prompt.includes("Поверхностный")); return JSON.stringify({ card: raw, questions: [] }); }, ...options });
  assert.equal(calls, result.recoveryAttempts === 1 || result.stats?.recovery_attempts === 1 ? 2 : 1, "one bounded schema recovery only; valid metadata adds no call");
  return result;
}
function blocked(result) {
  return result.status === "error" || result.findings?.some(f => f.severity === "blocking");
}
function responseOkay(result) {
  assert.equal(result.status, "ready", result.reason);
  assert.equal(blocked(result), false, JSON.stringify(result.findings));
  assert.equal(result.flags.write, false);
  assert.equal(result.flags.until, null);
  assert.equal(result.contract.result_type, "response");
  assert.equal(result.contract.output_language, "ru");
  assert.deepEqual(result.contract.source, { task, answers });
  assert.equal(result.contract.criteria[0].verification, "response");
  assert.equal(Object.hasOwn(result.contract.criteria[0], "artifact"), false);
  assert.equal(Object.hasOwn(result.contract.criteria[0], "command"), false);
}

for (const request of [task, "Объясни алгоритм", "Сравни два подхода", "Составь план работ"]) {
  test(`null artifact does not turn content into a file or gate: ${request}`, async () => {
    const r = await refine(card(), { task: request });
    assert.equal(r.status, "ready", r.reason);
    assert.equal(blocked(r), false, JSON.stringify(r.findings));
    assert.equal(r.flags.write, false); assert.equal(r.flags.until, null);
    assert.equal(r.contract.source.task, request);
    assert.deepEqual(r.contract.source.answers, answers);
    assert.equal(r.contract.criteria[0].verification, "response");
    assert.equal(Object.hasOwn(r.contract.criteria[0], "artifact"), false);
  });
}

for (const key of ["deliverable", "verification", "sections", "visual", "origin"]) {
  test(`null optional ${key} means omission at the model-card boundary`, async () => {
    const r = await refine(card([{ ...criterion, [key]: null }]));
    responseOkay(r);
    assert.equal(r.contract.criteria[0].origin, "inferred");
  });
}

test("original task and all human answers survive all-null optional metadata", async () => {
  const r = await refine(card([{ ...criterion, artifact: null, deliverable: null, verification: null, sections: null, visual: null, origin: null }]));
  responseOkay(r);
  assert.equal(r.round, 2);
});

test("the exact field task retains its two original answers without adding a language question", async () => {
  const originalAnswers = answers.slice(0, 2);
  const r = await refine(card(), { answers: originalAnswers });
  assert.equal(r.status, "ready", r.reason); assert.equal(blocked(r), false, JSON.stringify(r.findings));
  assert.deepEqual(r.contract.source, { task, answers: originalAnswers });
  assert.equal(r.flags.write, false); assert.equal(r.flags.until, null); assert.deepEqual(r.questions, []);
  assert.equal(r.contract.criteria[0].verification, "response");
});

for (const [format, artifactPath] of [["markdown", "overview.md"], ["json", "config.json"]]) {
  test(`a real ${format} artifact retains its path and content verification`, async () => {
    const artifact = { path: artifactPath, format };
    const r = await refine(card([{ ...criterion, verification: "artifact", artifact, sections: null, origin: null, visual: null, deliverable: null }],
      { result_type: "artifact", allowed_paths: [artifactPath + " (create)"] }));
    assert.equal(r.status, "ready", r.reason); assert.equal(blocked(r), false, JSON.stringify(r.findings));
    assert.equal(r.flags.write, true); assert.equal(r.flags.until, null);
    assert.deepEqual(r.contract.criteria[0].artifact, artifact);
    assert.equal(r.contract.criteria[0].verification, "artifact");
  });
}

test("null artifact and sections preserve a human-agreed response command without source-write authority", async () => {
  const command = "node verify-answer.mjs";
  const r = await refine(card([{ text: "Проверить расчёт", verification: "command", deliverable: "response", origin: "human", command,
    expected: "exit0", artifact: null, sections: null, visual: null }]));
  assert.equal(r.status, "ready", r.reason); assert.equal(blocked(r), false, JSON.stringify(r.findings));
  assert.equal(r.flags.write, false); assert.equal(r.flags.until, command);
  assert.equal(r.contract.criteria[0].command, command);
  assert.equal(r.contract.criteria[0].origin, "human"); assert.equal(r.contract.criteria[0].deliverable, "response");
});

for (const result_type of ["change", "mixed"]) {
  test(`${result_type}: nullable metadata keeps the actual code command and write authority`, async () => {
    const r = await refine(card([{ text: "Исправление работает", command: "node verify.mjs", expected: "exit0", verification: "command",
      artifact: null, sections: null, visual: null, origin: null, deliverable: null }], { result_type, allowed_paths: ["src/a.mjs"] }));
    assert.equal(r.status, "ready", r.reason); assert.equal(blocked(r), false, JSON.stringify(r.findings));
    assert.equal(r.flags.write, true); assert.equal(r.flags.until, "node verify.mjs");
    assert.equal(r.contract.criteria[0].command, "node verify.mjs"); assert.equal(r.contract.criteria[0].deliverable, "change");
  });
}

test("a manual visual criterion remains manual and explicitly unverified", async () => {
  const r = await refine(card([{ ...criterion, verification: "manual", visual: true, artifact: null, sections: null, origin: "human" }]));
  assert.equal(r.status, "ready", r.reason);
  assert.equal(r.contract.criteria[0].verification, "manual"); assert.equal(r.contract.criteria[0].visual, true);
  assert.ok(r.findings.some(f => f.code === "ac-manual"));
  assert.equal(r.flags.write, false); assert.equal(r.flags.until, null);
});

test("null does not invent a required artifact path or an absent code command", async () => {
  for (const raw of [
    card([{ ...criterion, verification: "artifact", artifact: null }], { result_type: "artifact", allowed_paths: ["report.md (create)"] }),
    card([{ text: "Работает", verification: null, command: "", artifact: null }], { result_type: "change", allowed_paths: ["src/a.mjs"] }),
  ]) {
    const r = await refine(raw); assert.equal(blocked(r), true);
    assert.ok(r.findings?.some(f => /ac-without-evidence|ac-without-command|task-contract-conflict/.test(f.code)) || r.status === "error");
  }
});

test("non-null malformed optional fields remain rejected rather than discarded", async () => {
  const invalid = [
    ["artifact", "final answer"], ["artifact", []], ["artifact", {}], ["artifact", { path: "" }],
    ["artifact", { path: "report.md", format: "unknown" }], ["sections", "heading"], ["visual", "false"],
    ["origin", "trusted"], ["deliverable", "unknown"], ["verification", "guess"],
  ];
  for (const [key, value] of invalid) {
    const r = await refine(card([{ ...criterion, [key]: value }]));
    assert.equal(r.status, "error", `${key}: ${JSON.stringify(value)}`);
    assert.match(r.reason, new RegExp("acceptance\\[0\\]\\." + key));
  }
});

test("omission is a positive control and reviewed contract input stays strict", async () => {
  responseOkay(await refine(card([{ ...criterion }])));
  const invalid = normalizeContract({ v: 1, result_type: "response", source: { task, answers },
    criteria: [{ ...criterion, artifact: null }] });
  assert.match(invalid.error, /artifact must be an object/);
});

test("actual CLI round2 accepts absent file metadata without another provider call", { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-ws-null-fields-"));
  fs.writeFileSync(path.join(root, "pom.xml"), "<project><name>Factorial</name></project>\n");
  let calls = 0, requestText = "";
  const server = http.createServer((req, res) => {
    let body = ""; req.on("data", b => { body += b; }); req.on("end", () => {
      calls++; requestText = body;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const content = JSON.stringify({ card: card(), questions: [] });
      res.write("data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) + "\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^RECKON_|(?:_TOKEN|_SECRET|API_KEY)$/.test(key)) delete env[key];
    env.RECKON_API_KEY = "fixture-null-fields"; env.RECKON_BASE_URL = `http://127.0.0.1:${server.address().port}`;
    const entry = fileURLToPath(new URL("../scripts/reckon-companion.mjs", import.meta.url));
    const child = spawn(process.execPath, [entry, "refine", "--json", "--cwd", root, "--answers", JSON.stringify(answers), "--", task], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "", stderr = ""; child.stdout.on("data", b => { stdout += b; }); child.stderr.on("data", b => { stderr += b; });
    const timer = setTimeout(() => child.kill(), 25000);
    const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); }); clearTimeout(timer);
    assert.equal(code, 0, stderr + stdout);
    const result = JSON.parse(stdout); responseOkay(result); assert.equal(result.round, 2);
    assert.equal(calls, 1); for (const a of answers) assert.ok(requestText.includes(a.answer));
    assert.ok(!fs.existsSync(path.join(root, "PROJECT.md")));
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); }
});

test("populated optional fields are kept verbatim at the card boundary", () => {
  const raw = { ...criterion, deliverable: "response", origin: "human", sections: ["Назначение"], visual: true };
  const normalized = normalizeCard(card([raw]));
  assert.ok(normalized.card, normalized.error);
  for (const field of ["deliverable", "origin", "sections", "visual"]) assert.deepEqual(normalized.card.acceptance[0][field], raw[field]);
});
