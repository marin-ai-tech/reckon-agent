import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
// Fresh delegation contexts must retain the human answers even when the engine replaces its user/system messages.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { childRunOptions } from "../scripts/lib/child-authority.mjs";
import { normalizeContract, renderContractContext } from "../scripts/lib/task-result-contract.mjs";
import { withTempWorkspace, withModelServer, childEnv, runCompanion } from "./helpers.mjs";

const source = { task: "Создай docs/result.md на русском языке.\n"+"Контекст задачи. ".repeat(180)+"\nTAIL_REQUIREMENT_ENG32: preserve the agreed language and read-only scope of children.", answers: [{ id: "lang", question: "Язык результата?", answer: "На русском языке. HUMAN_CHILD_CONSTRAINT_7419" }] };
const contract = normalizeContract({ v: 1, result_type: "artifact", output_language: "ru", source, criteria: [{ id: "AC1", text: "Документ на русском", verification: "artifact", artifact: { path: "docs/result.md", format: "markdown" }, sections: ["Обзор"] }] }).contract;
const reminder = renderContractContext(contract);
const system = Object.freeze({ role: "system", content: "original task system" });
const parent = Object.freeze({ write: false, resultContract: contract, runDeadline: 123456, initialMessages: Object.freeze([system, Object.freeze({ role: "system", content: reminder })]) });

for (const kind of ["decomposition", "slice", "evolution mutation"]) test(`child contract: fresh ${kind} retains source, criteria, authority and absolute deadline`, () => {
  const messages = Object.freeze([system, Object.freeze({ role: "user", content: kind })]);
  const child = childRunOptions(parent, Object.freeze({ write: true, initialMessages: messages }));
  assert.equal(child.resultContract, contract);
  assert.equal(child.write, false);
  assert.ok(child.initialMessages.some(m=>m.content?.includes("TAIL_REQUIREMENT_ENG32")),"fresh contexts preserve requirements after the former reminder boundary");
  assert.equal(child.runDeadline, parent.runDeadline);
  assert.equal(child.initialMessages.filter((m) => m.role === "system" && m.content === reminder).length, 1);
  assert.equal(messages.length, 2, "the caller's context is not mutated");
  assert.equal(parent.initialMessages.length, 2);
});
test("child contract: inherited and nested reminders are not duplicated", () => {
  const child = childRunOptions(parent);
  assert.equal(child.initialMessages, parent.initialMessages);
  const nested = childRunOptions(child);
  assert.equal(nested.initialMessages.filter((m) => m.content === reminder).length, 1);
});
test("child contract: an override cannot erase or replace the reviewed human contract", () => {
  for (const replacement of [null, { ...contract, source: { task: "Replacement draft", answers: [] }, output_language: "en" }]) {
    const child = childRunOptions(parent, { resultContract: replacement, initialMessages: [{ role: "user", content: "New child draft" }] });
    assert.equal(child.resultContract, contract);
    assert.equal(child.initialMessages.at(-1).content, reminder);
  }
});
test("child contract: legacy contexts keep their original shape and identity", () => {
  const messages = [{ role: "user", content: "legacy" }];
  assert.deepEqual(childRunOptions({ write: true }, { initialMessages: messages }), { write: true, initialMessages: messages });
  assert.equal(childRunOptions({}, { initialMessages: messages }).initialMessages, messages);
});

test("child contract CLI: actual decomposition and both fresh slices retain Russian answers in one account", async () => {
  await withTempWorkspace(async (ws) => {
    const git = (args) => { const r = spawnSync("git", args, { cwd: ws, encoding: "utf8", windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
    fs.writeFileSync(path.join(ws, "README.md"), "fixture\n");
    git(["init", "--initial-branch=main"]); git(["add", "."]); git(["-c", "user.name=T", "-c", "user.email=t@t.local", "commit", "-qm", "seed"]);
    const text = "# Обзор\nПроект сохраняет исходные требования человека и проверяет результат по согласованным критериям.\n";
    const events = (content) => [{ choices: [{ delta: { content }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
    const tool = (name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
    const seen = []; let decompositions = 0, requests = 0;
    await withModelServer((body) => {
      requests++;
      const p = JSON.parse(body), first = String(p.messages?.[0]?.content ?? "");
      if (first.startsWith("TASK CONTRACT CONSISTENCY")) return events(JSON.stringify(consistentFixture(first)));
      const user = p.messages?.findLast((m) => m.role === "user")?.content ?? "";
      const decomposition = String(user).startsWith("Decompose the task below");
      if (decomposition) decompositions++;
      seen.push({ decomposition, kept: p.messages.some((m) => m.role === "system" && String(m.content).includes("HUMAN_CHILD_CONSTRAINT_7419")) });
      if (decomposition) return events("1. Создать документ.\n2. Проверить и закончить документ.");
      if (p.messages.at(-1)?.role === "tool") return tool("finish", { summary: "Документ создан на русском языке." });
      return tool("write_file", { path: "docs/result.md", content: text });
    }, async (base) => {
      const env = childEnv(ws, base, { RECKON_SUBTASKS: "2", RECKON_MAX_USD: "1", RECKON_SEMANTIC_CLASSIFY: "0", RECKON_TIER_DEFAULT: "quick", RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "0" });
      const r = await runCompanion(["task", "--write", "--max-iterations", "3", "--result-contract", JSON.stringify(contract), "--json", "--cwd", ws, source.task], { cwd: ws, env, timeout: 180000 });
      assert.equal(r.timedOut, false); assert.equal(r.status, 0, r.stderr);
      assert.equal(decompositions, 1); assert.ok(seen.length >= 3);
      assert.ok(seen.every((s) => s.kept), "every real child request keeps the human clarification");
      assert.equal(fs.readFileSync(path.join(ws, "docs/result.md"), "utf8"), text);
      const result = JSON.parse(r.stdout);
      assert.equal(result.costBudget.calls, requests, "all consistency and child requests use the same run account");
      assert.equal(result.costBudget.persisted.chainCalls, requests);
      assert.equal(result.costBudget.capUsd, 1);
      assert.equal(result.verdict.done, true);
      const listed = await runCompanion(["status", "--all", "--json", "--cwd", ws], { cwd: ws, env, timeout: 30000 });
      assert.equal(listed.status, 0, listed.stderr);
      const latest = JSON.parse(listed.stdout).latestFinished;
      assert.ok(latest?.id, "the actual status snapshot must contain the completed task");
      const id = latest.id;
      const status = await runCompanion(["status", id, "--json", "--cwd", ws], { cwd: ws, env, timeout: 30000 });
      assert.equal(status.status, 0, status.stderr);
      assert.deepEqual(JSON.parse(status.stdout).job.criteria.map((c) => [c.id, c.outcome]), [["AC1", "checked"]]);
      const report = await runCompanion(["result", id, "--json", "--cwd", ws], { cwd: ws, env, timeout: 30000 });
      assert.equal(report.status, 0, report.stderr);
      const rendered = JSON.parse(report.stdout).storedJob.rendered;
      assert.match(rendered, /Criterion AC1 \[deterministic\]: checked/);
      assert.doesNotMatch(rendered, /Nothing objective proves|add `--until/, "an accepted document must not request an unrelated test");
      assert.equal(requests, result.costBudget.calls, "status and result make no extra model requests");
    }, { connectionClose: true });
  });
});
