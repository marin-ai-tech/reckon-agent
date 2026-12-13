// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-10: real CLI/local HTTP provider, not an attested helper verdict. No paid traffic or external QA.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { withTempWorkspace, withModelServer, childEnv, runCompanion } from "./helpers.mjs";

const human = "Подробно опиши назначение проекта из README.md на русском языке, без изменений файлов и запуска проверок.";
const repeated = "The requested project overview must preserve the human language and permissions while describing the actual source files and their documented behavior. ";
const answer = "Проект содержит демонстрационный движок. Его назначение описано в файле `README.md`: это небольшой пример для изучения поведения агента и проверки взаимодействия с локальным источником данных. Описание опирается на прочитанный документ.\n\nДокумент не содержит сведений о производственном развёртывании, внешних интеграциях или требованиях к реальным сервисам. По нему нельзя сделать вывод о готовности приложения к эксплуатации или об успешности тестов.\n\nВ рамках запроса выполнено чтение описания проекта. Исходные файлы не изменялись, команды тестирования и сборки не запускались. Сведения о результатах таких запусков отсутствуют, поэтому успешное прохождение проверок не утверждается.\n\nГраница этого обзора — содержание предоставленного описания. Для анализа реализации понадобились бы исходные файлы и отдельная постановка задачи; текущий ответ сохраняет согласованный объём работы и запрет на изменения.";
const events = delta => [{ choices: [{ delta, finish_reason: "stop" }] }, { usage: { prompt_tokens: 12, completion_tokens: 12, total_tokens: 24 } }];

for (const recover of [true, false]) test(`CLI provider repetition ${recover ? "recovers once with human constraints" : "stops as incomplete without third dispatch or write"}`, () => withTempWorkspace(async cwd => {
  fs.writeFileSync(path.join(cwd, "README.md"), "Проект содержит демонстрационный движок. Это небольшой пример для изучения поведения агента и проверки взаимодействия с локальным источником данных. Производственное развёртывание, внешние интеграции и реальные сервисы здесь не описаны.\n");
  for (const args of [["init", "--initial-branch=main"], ["config", "user.email", "t@local"], ["config", "user.name", "Test"], ["add", "-A"], ["commit", "-m", "fixture"]]) assert.equal(spawnSync("git", args, { cwd, windowsHide: true }).status, 0);
  const agentRequests = [];
  await withModelServer(body => {
    const request = JSON.parse(body);
    if (!request.tools?.some(t => t.function?.name === "finish")) return events({ content: "ok" });
    agentRequests.push(request);
    if (recover && agentRequests.length === 2) return events({ tool_calls: [{ index: 0, id: "read", type: "function", function: { name: "read_file", arguments: '{"path":"README.md"}' } }] });
    return recover && agentRequests.length > 1 ? events({ content: answer, tool_calls: [{ index: 0, id: "finish", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: answer }) } }] }) : events({ content: repeated.repeat(6), tool_calls: [{ index: 0, id: "unwanted", type: "function", function: { name: "write_file", arguments: '{"path":"unwanted.txt","content":"not authorized"}' } }] });
  }, async base => {
    const env = childEnv(cwd, base, { RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_AUTO_RETRY: "0" });
    const r = await runCompanion(["task", "--json", "--max-iterations", "4", "--cwd", cwd, "--", human], { cwd, env, timeout: 120000 });
    assert.equal(r.timedOut, false); assert.equal(r.status, recover ? 0 : 1, r.stderr);
    const result = JSON.parse(r.stdout);
    assert.equal(agentRequests.length, recover ? 3 : 2, agentRequests.map(req => req.messages.filter(m => m.role === "user").at(-1)?.content?.slice(-1800)).join("\nNEXT REQUEST\n")); assert.ok(agentRequests[1].messages.some(m => m.content === human));
    assert.ok(agentRequests[1].messages.some(m => m.content?.includes("Preserve the human's exact language, constraints, permissions and acceptance criteria")));
    assert.equal(result.executionSnapshot.configuration.write, false);
    assert.equal(result.verdict.done, recover);
    if (recover) assert.equal(result.rawOutput, answer);
    else { assert.equal(result.stopReason, "repeated-output"); assert.ok(result.verdict.reasons.some(row => row.code === "provider-error")); }
    assert.equal(fs.existsSync(path.join(cwd, "unwanted.txt")), false);
    assert.equal(spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd, encoding: "utf8" }).stdout, "");
  }, { connectionClose: true });
}));
