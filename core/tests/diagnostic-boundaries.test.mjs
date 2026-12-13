import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
// Final boundary review: known diagnostic unavailability is a reportable outcome, not another scope question.
import test from "node:test";
import assert from "node:assert/strict";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import { writeResultExport } from "../scripts/lib/result-export.mjs";
import { writeJobFile, upsertJob } from "../scripts/lib/state.mjs";
import { withTempWorkspace, childEnv, runCompanion, setEnv, withModelServer } from "./helpers.mjs";
import { contractFromCard } from "../scripts/lib/task-result-contract.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { _internals } from "../scripts/lib/agent.mjs";
import { runGateChain, summarizeGateChain } from "../scripts/lib/gate.mjs";
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";

const facts = { gate: null, scripts: {}, tree: [], paths: [], directives: { allowed: [], forbidden: [], targeted: [], contested: [] } };
const card = { title: "Диагностика тестов", kind: "review", risk: "low", result_type: "response", output_language: "ru", what_to_do: ["Попытаться запустить тесты и сообщить фактический результат без исправлений"], acceptance: [{ text: "Попытка запуска", verification: "command", deliverable: "response", origin: "human", command: "mvn -q test", command_outcome: "report", expected: "Зафиксированная попытка, включая недоступный Maven/JDK" }, { text: "Достоверный отчёт", verification: "response", expected: "Фактический результат по захваченному выводу; не утверждать, что недоступные тесты прошли" }], allowed_paths: [], forbidden_paths: [], assumptions: [], checks: [] };

test("an unavailable report-only diagnostic remains visible without an extra clarification", () => withTempWorkspace(async cwd => {
  const result = await runRefine({ task: "Только запусти тесты и отчитайся. Не исправляй файлы и не устанавливай инструменты.", facts, env: { PATH: "" }, workspaceRoot: cwd, ask: async () => JSON.stringify({ card, questions: [] }) });
  assert.equal(result.status, "ready"); assert.deepEqual(result.questions, []);
  const missing = result.findings.find(f => f.code === "command-not-runnable"); assert.ok(missing); assert.equal(missing.severity, "warning");
  assert.equal(result.flags.write, false); assert.equal(result.contract.criteria[0].command_outcome, "report");
}));

test("missing required-success and malformed change diagnostics remain blocking", () => withTempWorkspace(async cwd => {
  for (const variant of [{ ...card, acceptance: [{ ...card.acceptance[0], command_outcome: "success" }, card.acceptance[1]] }, { ...card, result_type: "change", allowed_paths: ["source.mjs (create)"] }]) {
    const result = await runRefine({ task: "Тесты должны пройти.", facts, env: { PATH: "" }, workspaceRoot: cwd, ask: async () => JSON.stringify({ card: variant, questions: [] }) });
    assert.equal(result.status, "questions"); assert.ok(result.findings.some(f => f.code === "command-not-runnable" && f.severity === "blocking"));
  }
}));

test("an explicitly empty CLI export destination fails rather than silently showing the normal result", () => withTempWorkspace(async cwd => {
  const env = childEnv(cwd, "http://127.0.0.1:9"), restore = setEnv("CLAUDE_PLUGIN_DATA", env.CLAUDE_PLUGIN_DATA);
  try {
    const job = { id: "task-empty-export", workspaceRoot: cwd, kind: "task", title: "Fixture", status: "completed", result: { rawOutput: "recorded report" }, rendered: "recorded report" };
    writeJobFile(cwd, job.id, job); upsertJob(cwd, job);
    const result = await runCompanion(["result", job.id, "--cwd", cwd, "--export="], { cwd, env });
    assert.equal(result.status, 1); assert.match(result.stderr, /contained non-private file/);
    assert.throws(() => writeResultExport(cwd, " ", { recorded: true }));
  } finally { restore(); }
}));

test("actual unavailable diagnostic can complete a truthful report without asserting test success", () => withTempWorkspace(async cwd => {
  fs.writeFileSync(path.join(cwd, "README.md"), "isolated diagnostic fixture\n");
  for (const args of [["init", "--initial-branch=main"], ["config", "user.email", "t@local"], ["config", "user.name", "Test"], ["add", "-A"], ["commit", "-m", "fixture"]]) assert.equal(spawnSync("git", args, { cwd, windowsHide: true }).status, 0);
  const command = "reckon_missing_diagnostic_probe", task = `Только попытайся запустить ${command} и опиши недоступность. Не исправляй файлы и не устанавливай инструменты.`;
  const diagnostic = { ...card, acceptance: [{ ...card.acceptance[0], command }, card.acceptance[1]] };
  const contract = contractFromCard(diagnostic, { task }).contract;
  const report = "Запрошенная программа недоступна в текущем окружении. Попытка запуска зафиксирована, но сами тесты не выполнялись и успешное прохождение не подтверждается. Установка инструментов и исправление файлов не выполнялись.";
  let agent = 0, assessed = 0;
  await withModelServer(body => {
    const request = JSON.parse(body), first = request.messages[0].content;
    let content = "ok";
    if (first.startsWith("TASK CONTRACT CONSISTENCY")) content = JSON.stringify(consistentFixture(first));
    else if (first.startsWith("You assess a delivered result")) { assessed++; content = JSON.stringify({ criteria: [{ id: "AC2", pass: assessed > 1, reason: assessed > 1 ? "Отчёт отражает фактическую недоступность команды" : "Сначала нужен фактический результат", evidence: assessed > 1 ? "Запрошенная программа недоступна" : "Ожидаю результат" }] }); }
    else if (request.tools?.some(t => t.function?.name === "finish")) {
      agent++; const summary = agent === 1 ? "Ожидаю результат фактической попытки запуска." : report;
      return [{ choices: [{ delta: { content: summary, tool_calls: [{ index: 0, id: "finish", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary }) } }] }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 } }];
    }
    return [{ choices: [{ delta: { content }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 } }];
  }, async base => {
    const env = childEnv(cwd, base, { RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_AUTO_RETRY: "0" });
    const r = await runCompanion(["task", "--json", "--max-iterations", "4", "--cwd", cwd, "--result-contract", JSON.stringify(contract), "--", task], { cwd, env, timeout: 120000 });
    assert.equal(r.status, 0, r.stderr); const result = JSON.parse(r.stdout);
    assert.equal(result.diagnosticEvidence[0].executed, true); assert.notEqual(result.diagnosticEvidence[0].exitCode, 0); assert.equal(result.diagnosticEvidence[0].passed, false);
    assert.equal(result.diagnosticEvidence[0].testsRan, null); assert.equal(result.resultAssessment.criteria[0].outcome, "checked"); assert.equal(result.resultAssessment.criteria[1].outcome, "assessed");
    assert.equal(result.rawOutput, report); assert.equal(agent, 2); assert.equal(assessed, 2);
    assert.equal(spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd, encoding: "utf8" }).stdout, "");
  }, { connectionClose: true });
}));

test("interrupted commands never become GREEN or successful evidence even with exit zero", () => withTempWorkspace(async cwd => {
  const output = Array.from({ length: 300 }, (_, i) => `# Subtest: measured ${i}\nok ${i + 1} - measured ${i}\n  ---\n  duration_ms: 0.1\n  ...`).join("\n") + "\n# tests 300\n# pass 300\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n";
  const context = () => ({ workspaceRoot: cwd, write: true, allowOutbound: false, protectedPaths: [], touchedFiles: new Set(), createdFiles: new Set(), commandEvidence: { entries: [] }, onProgress: () => {} });
  for (const status of ["running", "stopped", "timed-out", "exited"]) {
    const task = { id: "owned-fixture", command: "node --test", status, exitCode: 0 };
    const ctx = context(); ctx.backgroundPool = { get: () => task, output: () => ({ id: task.id, status, exitCode: 0, elapsedMs: 1, stdout: output, stderr: "", stdoutLinesCut: 0, stderrLinesCut: 0, droppedBytes: 0 }) };
    const result = await _internals.TOOL_HANDLERS.get("background_output")({ task_id: task.id, tail_lines: 5000 }, ctx);
    if (status === "exited") { assert.match(result.stdout, /^\[GREEN /); assert.ok(ctx.commandEvidence.entries.some(e => e.ok)); }
    else { assert.doesNotMatch(result.stdout, /^\[GREEN /, status); assert.ok(!ctx.commandEvidence.entries.some(e => e.ok), status); }
  }
  const ctx = context(); ctx.backgroundPool = { runForeground: async () => ({ status: 0, timedOut: true, stdout: output, stderr: "" }) };
  const interrupted = await _internals.executeRunCommand({ command: "node --test" }, ctx);
  assert.equal(interrupted.timed_out, true); assert.doesNotMatch(interrupted.stdout, /^\[GREEN /); assert.ok(!ctx.commandEvidence.entries.some(e => e.ok));
  const gate = await runGateChain([{ name: "interrupted", command: "node --test" }], { allowZeroTests: true }, async () => ({ status: 0, timedOut: true, stdout: output, stderr: "" }));
  assert.equal(gate.passed, false); assert.equal(gate.steps[0].exitCode, 0); assert.equal(gate.steps[0].timedOut, true);
}));

test("a gate requires a recorded normal completion and explains interruption instead of trusting an exit zero", async () => {
  for (const measured of [{ status: 0, timedOut: true }, { status: 0, signal: "SIGTERM" }, { status: null }, { status: null, signal: "SIGKILL" }]) {
    const gate = await runGateChain([{ name: "measured", command: "node --test" }], { allowZeroTests: true }, async () => ({ ...measured, stdout: "captured partial output", stderr: "" }));
    assert.equal(gate.passed, false, JSON.stringify(measured));
    assert.equal(gate.steps[0].exitCode, measured.status);
    const verdict = buildRunVerdict({ gate: summarizeGateChain(gate) }); assert.equal(verdict.done, false);
    if (measured.signal) assert.ok(verdict.reasons[0].text.includes(measured.signal));
    else if (measured.timedOut) assert.match(verdict.reasons[0].text, /timed out/);
    else assert.match(verdict.reasons[0].text, /exit status not recorded/);
  }
});

test("an allowance for a failing test cannot waive an interrupted or unknown command completion", async () => {
  const stdout = "# Subtest: known_failure\nnot ok 1 - known_failure\n  ---\n  error: failure\n  ...\n1..1\n# tests 1\n# pass 0\n# fail 1\n";
  const run = result => runGateChain([{ name: "measured", command: "node --test" }], { allowZeroTests: true, allowFail: ["known_failure"] }, async () => ({ stdout, stderr: "", ...result }));
  assert.equal((await run({ status: 1 })).passed, true, "control: the explicitly allowed known failure normally completes");
  assert.equal((await run({ status: 1, signal: "SIGTERM" })).passed, false);
  assert.equal((await run({ status: null })).passed, false);
});
