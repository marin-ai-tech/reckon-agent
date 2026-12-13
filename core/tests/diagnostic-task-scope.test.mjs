import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
// Field screenshot51f9f6dc: run/report-only was rejected as a success obligation, and refine missed the wrapper.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { withTempWorkspace, withModelServer, childEnv, runCompanion } from "./helpers.mjs";
import { spawnSync } from "node:child_process";
import { runGateChain, summarizeGateChain } from "../scripts/lib/gate.mjs";
import { captureDiagnosticEvidence, diagnosticMaterial } from "../scripts/lib/diagnostic-evidence.mjs";
import { runRefine, buildRefinePrompt } from "../scripts/lib/task-refine.mjs";
import { buildConsistencyPrompt, parseConsistencyReply, normalizeContract, assessResult, validateContract, contractFromCard, renderContractContext } from "../scripts/lib/task-result-contract.mjs";
import { lintCard } from "../scripts/lib/task-card.mjs";

const task = "Проверь тесты";
const answers = [{ question: "Что делать по итогам проверки тестов?", answer: "Только запустить и отчитаться, без изменений файлов" }, { question: "Если тесты падают из-за ошибки в production-коде, что делать?", answer: "Только описать причину в отчёте" }];
const facts = { gate: null, scripts: {}, tree: [], paths: [], directives: { allowed: [], forbidden: [], targeted: [], contested: [] } };
const card = { title: "Проверить тесты", kind: "review", risk: "low", result_type: "response", output_language: "ru", context: "Диагностика без исправлений", what_to_do: ["Запустить тесты и сообщить наблюдаемый результат"], acceptance: [{ text: "Запуск тестов", verification: "command", deliverable: "response", origin: "human", command: "mvn -q test", expected: "exit 0" }, { text: "Отчёт", verification: "response", expected: "Указать фактический результат; если Maven или JDK недоступны, сообщить об этом без изменения файлов" }], allowed_paths: [], forbidden_paths: [], checks: [], assumptions: [] };

test("diagnostic policy preserves the screenshot answers and separates reporting from success", () => {
  const contract = normalizeContract({ v: 1, result_type: "response", output_language: "ru", source: { task, answers }, criteria: card.acceptance.map((c, i) => ({ ...c, id: `AC${i + 1}` })) }).contract;
  for (const prompt of [buildRefinePrompt({ task, answers, facts, round: 2, maxQuestions: 3 }), buildConsistencyPrompt(contract, { write: false, checks: ["mvn -q test"] })]) {
    for (const a of answers) assert.ok(prompt.includes(a.answer));
    assert.ok(prompt.includes("A diagnostic failure is not a task-contract conflict"));
    assert.match(prompt, /explicit.*success|success.*explicit/i);
  }
  // The fixture's explicit exit-0 criterion stays RED. Diagnostic policy never changes captured evidence.
  assert.equal(assessResult({ contract, gate: { command: "mvn -q test", passed: false } }).criteria[0].outcome, "failed");
  const conflict = parseConsistencyReply(JSON.stringify({ compatible: false, conflicts: [{ criterion: "authority", reason: "writes forbidden", evidence: answers[0].answer }] }), contract.source);
  assert.equal(conflict.compatible, false, "genuine grounded conflicts remain refusals");
});

for (const via of ["wrapper", "MAVEN_HOME", "M2_HOME"]) test(`refine resolves Maven via ${via} without executing it`, () => withTempWorkspace(async cwd => {
  const platform = process.platform, name = platform === "win32" ? "mvn.cmd" : "mvn";
  const env = { PATH: "", PATHEXT: ".CMD;.EXE" };
  let file;
  if (via === "wrapper") file = path.join(cwd, platform === "win32" ? "mvnw.cmd" : "mvnw");
  else { env[via] = path.join(cwd, "configured tool"); fs.mkdirSync(path.join(env[via], "bin"), { recursive: true }); file = path.join(env[via], "bin", name); }
  fs.writeFileSync(file, "THIS FILE MUST NEVER BE EXECUTED");
  const before = fs.readFileSync(file, "utf8");
  const result = await runRefine({ task, answers, facts, env, workspaceRoot: cwd, ask: async () => JSON.stringify({ card: reportCard, questions: [] }) });
  assert.equal(result.status, "ready");
  assert.deepEqual(result.findings.filter(f => f.code === "command-not-runnable"), []);
  assert.equal(result.stats.findings_by_code["command-not-runnable"] ?? 0, 0);
  assert.equal(result.flags.write, false);
  assert.deepEqual(result.source.answers, answers);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.ok(!JSON.stringify(result.facts).includes("configured tool"), "no environment location in model facts");
}));

const reportCard = { ...card, acceptance: [{ ...card.acceptance[0], command_outcome: "report", expected: "Фактическая попытка запуска и достоверный отчёт без исправлений" }, card.acceptance[1]] };
test("diagnostic report mode preserves default success, actual RED and unattempted evidence", async () => {
  const contract = contractFromCard(reportCard, { task, answers }).contract;
  assert.equal(contract.criteria[0].command_outcome, "report"); assert.match(renderContractContext(contract), /report actual outcome/);
  assert.deepEqual(validateContract(contract, { write: false }), []);
  assert.ok(validateContract({ ...contract, criteria: contract.criteria.slice(0, 1) }).length);
  for (const patch of [{ result_type: "change" }, { criteria: [{ ...contract.criteria[0], deliverable: "change" }] }, { criteria: [{ ...contract.criteria[0], origin: "inferred" }] }, { criteria: [{ ...contract.criteria[0], command_outcome: "ignored" }] }]) assert.ok(normalizeContract({ ...contract, ...patch }).error);
  const measured = summarizeGateChain(await runGateChain([{ name: "diag", command: "mvn -q test" }], { recordAttempts: true }, async () => ({ status: 7, stdout: "real failure", stderr: "" })));
  assert.equal(measured.passed, false); assert.equal(measured.chain[0].executed, true);
  const attempted = assessResult({ contract, gate: measured }).criteria[0]; assert.equal(attempted.outcome, "checked"); assert.equal(attempted.evidence, "diagnostic attempted; exit 7; this does not assert test success");
  const success = structuredClone(contract); delete success.criteria[0].command_outcome;
  assert.equal(assessResult({ contract: success, gate: measured }).criteria[0].outcome, "failed");
  assert.equal(assessResult({ contract, gate: { chain: [{ command: "mvn -q test", passed: false, exitCode: 7 }] } }).criteria[0].outcome, "not-verified");
  assert.equal(assessResult({ contract, gate: measured }).status, "failed", "an empty report fails even after the diagnostic attempt");
});

test("actual CLI refine sees a workspace wrapper and preserves the diagnostic mode", () => withTempWorkspace(async cwd => {
  fs.writeFileSync(path.join(cwd, process.platform === "win32" ? "mvnw.cmd" : "mvnw"), "MUST NOT EXECUTE");
  await withModelServer(body => {
    assert.ok(JSON.parse(body).messages.some(m => m.content.includes("A diagnostic failure is not a task-contract conflict")));
    return [{ choices: [{ delta: { content: JSON.stringify({ card: reportCard, questions: [] }) }, finish_reason: "stop" }] }];
  }, async (base, seen) => {
    const r = await runCompanion(["refine", "--json", "--cwd", cwd, "--answers", JSON.stringify(answers), "--", task], { cwd, env: childEnv(cwd, base) });
    assert.equal(r.status, 0, r.stderr); const result = JSON.parse(r.stdout);
    assert.equal(seen.length, 1); assert.equal(result.flags.write, false); assert.equal(result.contract.criteria[0].command_outcome, "report"); assert.ok(!result.findings.some(f => f.code === "command-not-runnable"));
  });
}));

for (const reportOnly of [true, false]) test(`actual CLI captures failed Maven and ${reportOnly ? "assesses a truthful report" : "retains required-success failure"} without writes`, () => withTempWorkspace(async cwd => {
  fs.writeFileSync(path.join(cwd, "diagnostic.mjs"), 'console.log("DIAG_ACTUAL_FAIL7"); process.exit(7);\n');
  fs.writeFileSync(path.join(cwd, "README.md"), "diagnostic fixture\n");
  const wrapper = path.join(cwd, process.platform === "win32" ? "mvnw.cmd" : "mvnw");
  fs.writeFileSync(wrapper, process.platform === "win32" ? `@"${process.execPath}" "${path.join(cwd, "diagnostic.mjs")}"\r\n` : `#!/bin/sh\nexec '${process.execPath}' '${path.join(cwd, "diagnostic.mjs")}'\n`, { mode: 0o755 });
  for (const args of [["init", "--initial-branch=main"], ["config", "user.email", "t@local"], ["config", "user.name", "Test"], ["add", "-A"], ["commit", "-m", "fixture"]]) assert.equal(spawnSync("git", args, { cwd, windowsHide: true }).status, 0);
  const contract = contractFromCard(reportOnly ? reportCard : card, { task, answers }).contract;
  const final = "Проверка завершилась с ошибкой: `DIAG_ACTUAL_FAIL7`, код возврата `7`. Причина отражена в отчёте; исходные файлы не изменялись, исправления не выполнялись.";
  let assessor = 0, agent = 0;
  const consistencyPrompts = [], assessmentPrompts = [], correctionPrompts = [];
  await withModelServer(body => {
    const request = JSON.parse(body), first = request.messages[0].content;
    let content;
    if (first.startsWith("TASK CONTRACT CONSISTENCY")) { consistencyPrompts.push(first); content = JSON.stringify(consistentFixture(first)); }
    else if (first.startsWith("You assess a delivered result")) {
      assessor++; assessmentPrompts.push(first);
      content = JSON.stringify({ criteria: [{ id: "AC2", pass: assessor > 1, reason: assessor > 1 ? "Отчёт соответствует захваченному результату запуска" : "Нужно отразить фактическую ошибку запуска", evidence: assessor > 1 ? "DIAG_ACTUAL_FAIL7" : "Проверка ещё не выполнена" }] });
    } else if (request.tools?.some(t => t.function?.name === "finish")) {
      agent++;
      if (agent > 1) correctionPrompts.push(request.messages.map(m => m.content ?? "").join("\n"));
      return [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "finish", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: agent === 1 ? "Проверка ещё не выполнена. Нужен фактический запуск и отчёт." : final }) } }] }, finish_reason: "tool_calls" }] }, { usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 } }];
    } else content = "ok";
    return [{ choices: [{ delta: { content }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 } }];
  }, async base => {
    const env = childEnv(cwd, base, { RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_AUTO_RETRY: "0" });
    const r = await runCompanion(["task", "--json", "--cwd", cwd, "--max-iterations", "5", "--result-contract", JSON.stringify(contract), "--", task], { cwd, env, timeout: 120000 });
    assert.equal(r.timedOut, false); const result = JSON.parse(r.stdout);
    assert.ok(result.diagnosticEvidence.length > 0, "the CLI must retain actual diagnostic evidence");
    assert.equal(result.diagnosticEvidence[0].exitCode, 7); assert.equal(result.diagnosticEvidence[0].passed, false);
    assert.equal(result.resultAssessment.criteria[0].outcome, reportOnly ? "checked" : "failed");
    assert.equal(result.resultAssessment.criteria[1].outcome, "assessed");
    assert.equal(result.executionSnapshot.source.task, task); assert.deepEqual(result.executionSnapshot.source.answers, answers);
    assert.ok(result.executionSnapshot.brief.includes(task)); assert.ok(Array.isArray(result.executionSnapshot.plan));
    assert.equal(result.executionSnapshot.configuration.provider, base);
    assert.equal(result.executionSnapshot.configuration.write, false); assert.equal(r.status, reportOnly ? 0 : 1, r.stderr);
    assert.ok(consistencyPrompts.every(p => p.includes(answers[0].answer) && p.includes("A diagnostic failure is not a task-contract conflict")));
    assert.ok(assessmentPrompts.every(p => p.includes("DIAG_ACTUAL_FAIL7") && p.includes('"exitCode":7')));
    assert.ok(correctionPrompts.every(p => p.includes('"exitCode":7')));
    assert.equal(assessor, 2); assert.equal(agent, 2); assert.equal(spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd, encoding: "utf8" }).stdout, "");
    if (reportOnly) {
      const exported = await runCompanion(["result", "--cwd", cwd, "--export", "field-result.json"], { cwd, env });
      assert.equal(exported.status, 0, exported.stderr);
      const evidence = JSON.parse(fs.readFileSync(path.join(cwd, "field-result.json"), "utf8"));
      assert.deepEqual(evidence.source, result.executionSnapshot.source); assert.deepEqual(evidence.configuration, result.executionSnapshot.configuration); assert.deepEqual(evidence.plan, result.executionSnapshot.plan); assert.deepEqual(evidence.verdict, result.verdict);
    }
  }, { connectionClose: true });
}));

test("diagnostic material retains all identities/outcomes and labels bounded/redacted output excerpts", () => {
  const secret = "diagnostic-secret-value-local";
  const evidence = Array.from({ length: 20 }, (_, i) => captureDiagnosticEvidence({ command: `node check-${i}.mjs ` + "x".repeat(250), executed: true, exitCode: i, passed: i === 0, stdout: "START " + secret + "x".repeat(5000) + " THE FAILURE TAIL", stderr: "", timedOut: false }, { LOCAL_TOKEN: secret }));
  assert.ok(evidence.every(row => row.outputTruncated && row.output.startsWith("START ") && row.output.endsWith("THE FAILURE TAIL\n")));
  assert.doesNotMatch(JSON.stringify(evidence), /diagnostic-secret-value-local/);
  const text = diagnosticMaterial(evidence), rows = JSON.parse(text); assert.ok(text.length <= 12000); assert.equal(rows.length, 20);
  for (let i = 0; i < 20; i++) { assert.equal(rows[i].command, evidence[i].command); assert.equal(rows[i].exitCode, i); assert.equal(rows[i].outputTruncated, true); }
});

test("missing Maven and a different command stay missing; no root is guessed", () => withTempWorkspace(cwd => {
  fs.writeFileSync(path.join(cwd, process.platform === "win32" ? "mvnw.cmd" : "mvnw"), "not executed");
  const opts = { env: { PATH: "" }, workspaceRoot: cwd };
  assert.equal(lintCard(card, undefined, facts, { env: { PATH: "" } }).filter(f => f.code === "command-not-runnable").length, 1);
  const other = { ...card, acceptance: [{ ...card.acceptance[0], command: "nonexistent-tool -q test" }] };
  assert.equal(lintCard(other, undefined, facts, opts).filter(f => f.code === "command-not-runnable").length, 1);
}));

test("a real missing-tool question follows the agreed Russian result language", async () => {
  const result = await runRefine({ task: "Проверь тесты без правок. Тесты должны пройти.", facts, env: { PATH: "" }, ask: async () => JSON.stringify({ card, questions: [] }) });
  assert.equal(result.status, "questions"); assert.match(result.questions[0].question, /^Как проверить AC1 в этом окружении\?/);
  assert.match(result.questions[0].question, /программа "mvn" не найдена/); assert.doesNotMatch(result.questions[0].question, /How is|runs the program/);
});
