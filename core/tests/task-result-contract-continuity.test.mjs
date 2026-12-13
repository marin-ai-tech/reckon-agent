import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
// Independent lead sweep: additions and continuation boundaries are siblings of the original lost-human-intent
// failure. These tests pin authority and actual final artifacts, not the model's success claim.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeCard, renderCard, deriveFlags } from "../scripts/lib/task-card.mjs";
import { normalizeContract, mergeContinuationContract, buildConsistencyPrompt, contractFromCard, changeNeedsCodeChecks, parseAssessorReply, assessResult } from "../scripts/lib/task-result-contract.mjs";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import { withTempWorkspace, withModelServer as withBaseModelServer, childEnv, runCompanion } from "./helpers.mjs";

const cardRaw = { title: "Comparison", kind: "research", result_type: "response", output_language: "ru", what_to_do: ["Compare the existing options"], acceptance: [{ text: "Compare both options", verification: "response", expected: "Overview and Risks" }], allowed_paths: [], forbidden_paths: ["private/"] };
const contract = normalizeContract({ v: 1, result_type: "response", source: { task: "Compare both options. Do not modify private/.", answers: [] }, criteria: [{ id: "AC1", text: "Compare both options", verification: "response", expected: "Overview and Risks" }] }).contract;
const text = renderCard(normalizeCard(cardRaw).card);

test("refined command: its response/artifact deliverable survives normalization and an invalid domain is rejected", async () => {
  const facts = { gate: { command: "npm test" }, scripts: {}, tree: ["verify-answer.mjs"], paths: [], directives: { allowed: [], forbidden: [], targeted: [], contested: [] } };
  for (const deliverable of ["response", "artifact"]) {
    const raw = { ...cardRaw, forbidden_paths: [], acceptance: [{ text: "The agreed check passes", verification: "command", deliverable, origin: "human", command: "node verify-answer.mjs", expected: "exit 0" }] };
    const card = normalizeCard(raw).card;
    assert.equal(contractFromCard(card, { task: "Compute 6 * 7 without changing files; check with node verify-answer.mjs" }).contract.criteria[0].deliverable, deliverable);
    assert.equal(deriveFlags(card, facts).until, "node verify-answer.mjs");
    const r = await runRefine({ task: "Compute 6 * 7 without changing files; check with node verify-answer.mjs", facts, ask: async () => ({ text: JSON.stringify({ card: raw, questions: [] }) }) });
    assert.equal(r.status, "ready");
    assert.equal(r.contract.criteria[0].deliverable, deliverable);
    assert.notEqual(r.flags.write, true);
  }
  assert.ok(normalizeCard({ ...cardRaw, acceptance: [{ text: "check", verification: "command", deliverable: "anything", command: "node verify-answer.mjs" }] }).error);
});

test("verification domain: a declared source/script artifact keeps real code checks; documents and declared data keep their relevant checks", () => {
  const artifact = (file, format) => ({ result_type: "artifact", criteria: [{ verification: "artifact", artifact: { path: file, format } }] });
  for (const file of ["src/value.mjs", "src/value.py", "Makefile", "Dockerfile"]) assert.equal(changeNeedsCodeChecks(artifact(file, "text"), [file]), true, file);
  for (const [file, format] of [["docs/overview.md", "markdown"], ["settings.json", "json"], ["settings.yaml", "yaml"], ["report.csv", "csv"]]) assert.equal(changeNeedsCodeChecks(artifact(file, format), [file]), false, file);
  assert.equal(changeNeedsCodeChecks(null, ["docs/overview.md"]), true, "legacy behavior is unchanged");
});

const withModelServer = (answer, fn) => withBaseModelServer(answer, fn, { connectionClose: true });

test("continuation source: an omitted old answer is retained and an explicit later language answer can revise it", () => {
  const old = { ...contract, output_language: "ru", source: { task: "Explain storage. Never change private/.", answers: [{ question: "На каком языке писать результат?", answer: "На русском языке" }, { question: "Which source?", answer: "README.md" }] } };
  const draft = { ...contract, output_language: null, source: { task: "Explain storage.", answers: [] } };
  const merged = mergeContinuationContract(old, draft, { instruction: "Also explain costs." });
  assert.equal(merged.error, undefined);
  assert.ok(merged.contract.source.task.includes("Never change private/."));
  assert.deepEqual(merged.contract.source.answers.slice(0, 2), old.source.answers);
  assert.equal(merged.contract.source.answers.at(-1).answer, "Also explain costs.");
  assert.equal(merged.contract.output_language, "ru");
  const revised = mergeContinuationContract(old, { ...draft, source: { task: old.source.task, answers: [{ question: "Output language?", answer: "English" }] } });
  assert.equal(revised.contract.output_language, "en");
  assert.ok(revised.contract.source.answers.some((a) => a.answer === "На русском языке"));
});

test("continuation source: a shorter answer prefix cannot erase later requirements and raw merged overflow is refused", () => {
  const answers = Array.from({ length: 16 }, (_, i) => ({ question: `Question ${i}`, answer: `Binding requirement ${i}` }));
  const old = { ...contract, source: { task: "Explain storage", answers } };
  assert.deepEqual(mergeContinuationContract(old, { ...old, source: { ...old.source, answers: answers.slice(0, 2) } }).contract.source.answers, answers);
  assert.ok(mergeContinuationContract(old, old, { instruction: "One more binding requirement" }).error, "a seventeenth answer cannot silently displace an old requirement");
  assert.ok(mergeContinuationContract(null, contract, { instruction: "x".repeat(1001) }).error, "long actual human instructions are refused, never clipped");
});

test("source consistency receives expected content, required sections and the actual artifact path", () => {
  const c = normalizeContract({ v: 1, result_type: "artifact", source: contract.source, criteria: [{ text: "Produce the agreed document", verification: "artifact", expected: "Costs grounded in the supplied figures", sections: ["Стоимость"], artifact: { path: "docs/costs.md", format: "markdown" } }] }).contract;
  const prompt = buildConsistencyPrompt(c, { write: true });
  for (const fact of ["Costs grounded in the supplied figures", "Стоимость", "docs/costs.md"]) assert.ok(prompt.includes(fact), fact);
});

test("short results: an entire number/choice/symbol is valid grounded content; fragments and bare headings are not", () => {
  for (const body of ["42", "4", "A", "*", "\u0414\u0430"]) {
    const c = normalizeContract({ v: 1, result_type: "response", source: { task: `Return only ${body}`, answers: [] }, criteria: [{ id: "AC1", text: "Return the requested short result", verification: "response", expected: `Only ${body}` }] }).contract;
    const semantic = parseAssessorReply(JSON.stringify({ criteria: [{ id: "AC1", pass: true, reason: "The complete response is exactly the requested answer.", evidence: body }] }), c);
    assert.equal(assessResult({ contract: c, response: body, semantic }).status, "passed", body);
    if (body.length < 3) assert.notEqual(assessResult({ contract: c, response: `Unrelated prose containing ${body}`, semantic }).status, "passed", "a tiny fragment cannot prove the longer response");
  }
  const c = normalizeContract({ v: 1, result_type: "response", source: { task: "Explain the system", answers: [] }, criteria: [{ id: "AC1", text: "Explain the system", verification: "response", expected: "An explanation", sections: ["Overview"] }] }).contract;
  const semantic = parseAssessorReply(JSON.stringify({ criteria: [{ id: "AC1", pass: true, reason: "Misleading approval of a heading", evidence: "Overview" }] }), c);
  assert.equal(assessResult({ contract: c, response: "Overview", semantic }).status, "failed");
});
const sse = (delta) => [{ choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] }, { usage: { prompt_tokens: 1000, completion_tokens: 0, total_tokens: 1000 } }];
let seq = 0;
const tool = (name, args) => sse({ tool_calls: [{ index: 0, id: `continuity-${++seq}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const ENV = { RECKON_TIER_DEFAULT: "quick", RECKON_SEMANTIC_CLASSIFY: "0", RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "1" };

for (const replacement of [false, true]) test(`continuation: ${replacement ? "replacement" : "restored"} human no-write contract cannot acquire new write authority`, async () => {
  await withTempWorkspace(async (ws) => {
    for (const args of [["init", "-q"], ["config", "user.email", "fixture@example.invalid"], ["config", "user.name", "Fixture"]]) assert.equal(spawnSync("git", args, { cwd: ws, windowsHide: true }).status, 0);
    fs.writeFileSync(path.join(ws, "README.md"), "The fixture stores its data locally.\n");
    fs.writeFileSync(path.join(ws, "check.mjs"), "process.exit(0);\n");
    for (const args of [["add", "."], ["commit", "-qm", "fixture"]]) assert.equal(spawnSync("git", args, { cwd: ws, windowsHide: true }).status, 0);
    const c = normalizeContract({ v: 1, result_type: "response", source: { task: "Explain the existing storage. Do not modify files.", answers: [] }, criteria: [{ id: "AC1", text: "Explain storage", verification: "response", expected: "Explanation grounded in README.md" }] }).contract;
    let resumed = false, initial = 0, resumedAgents = 0;
    await withModelServer((body) => {
      // The restored response case deliberately gives a misleading semantic approval: structural authority
      // validation must stop it independently. A replacement change contract needs the source-consistency guard.
      if (body.includes("TASK CONTRACT CONSISTENCY")) return sse({ content: JSON.stringify(resumed && replacement ? { compatible: false, conflicts: [{ criterion: "authority", source: "human", reason: "Write authority contradicts the retained request.", evidence: "Do not modify files." }] } : consistentFixture(body)) });
      const q = JSON.parse(body);
      if (q.tools?.some((t) => t.function?.name === "finish")) {
        if (resumed) resumedAgents++;
        else initial++;
        return !resumed && initial === 1 ? tool("read_file", { path: "README.md" }) : tool("finish", { summary: "The fixture stores its data locally, as README.md explains." });
      }
      return sse({ content: JSON.stringify({ criteria: [{ id: "AC1", pass: true, reason: "The explanation agrees with README.md.", evidence: "stores its data locally" }] }) });
    }, async (base) => {
      const env = childEnv(ws, base, ENV);
      const first = await runCompanion(["task", "--result-contract", JSON.stringify(c), "--max-iterations", "4", "--json", "--cwd", ws, c.source.task], { cwd: ws, env, timeout: 90_000 });
      assert.equal(first.timedOut, false); assert.equal(first.status, 0, first.stderr + first.stdout.slice(-1000)); assert.ok(initial >= 2);
      resumed = true;
      const changed = { ...c, result_type: "change", criteria: [{ id: "AC1", text: "The change is checked", verification: "command", command: "node check.mjs", origin: "human" }] };
      const next = await runCompanion(["task", "--resume-last", "--write", "--until", "node check.mjs", ...(replacement ? ["--result-contract", JSON.stringify(changed)] : []), "--max-iterations", "2", "--json", "--cwd", ws, "Continue under the same human constraints."], { cwd: ws, env, timeout: 90_000 });
      assert.equal(next.timedOut, false); assert.notEqual(next.status, 0); assert.match(next.stderr + next.stdout, /task-contract-conflict/); assert.equal(resumedAgents, 0);
    });
  });
});
