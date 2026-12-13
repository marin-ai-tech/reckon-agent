import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
// The final evidence must include command side effects, including paths dirty before the task started.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const sse = (delta) => [{ choices: [{ delta, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] }, { usage: { prompt_tokens: 1000, completion_tokens: 0, total_tokens: 1000 } }];
let seq = 0;
const tool = (name, args) => sse({ tool_calls: [{ index: 0, id: `effects-${++seq}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const ENV = { RECKON_TIER_DEFAULT: "quick", RECKON_SEMANTIC_CLASSIFY: "0", RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "1" };

for (const mode of ["unchanged", "create", "dirty-edit", "delete", "bad-answer", "artifact", "unavailable"]) test(`agreed check effects: ${mode}`, async () => {
  await withTempWorkspace(async (ws) => {
    const git = (args) => assert.equal(spawnSync("git", args, { cwd: ws, windowsHide: true }).status, 0);
    if (mode !== "unavailable") { git(["init", "-q"]); git(["config", "user.email", "fixture@example.invalid"]); git(["config", "user.name", "Fixture"]); }
    fs.writeFileSync(path.join(ws, "README.md"), "Original human content.\n");
    fs.writeFileSync(path.join(ws, "data.json"), '{"n":21}\n');
    const command = mode === "unchanged" || mode === "unavailable" ? "console.log(42);" : mode === "dirty-edit" ? "fs.writeFileSync('README.md','Overwritten human content.');" : mode === "delete" ? "fs.unlinkSync('README.md');" : mode === "artifact" ? "fs.writeFileSync('data.json','{\"n\":42}');" : "fs.writeFileSync('unexpected-write.txt','side effect');";
    fs.writeFileSync(path.join(ws, "verify-answer.mjs"), `import fs from 'node:fs';${command}\n`);
    fs.writeFileSync(path.join(ws, "package.json"), '{"scripts":{"test":"node unrelated.mjs"}}\n');
    fs.writeFileSync(path.join(ws, "unrelated.mjs"), "import fs from 'node:fs';fs.writeFileSync('unrequested-test','yes');process.exit(1);\n");
    if (mode !== "unavailable") { git(["add", "."]); git(["commit", "-qm", "fixture"]); }
    if (mode === "dirty-edit") fs.writeFileSync(path.join(ws, "README.md"), "Unsaved human edit present before the task.\n");
    const task = "Check the computed result. Keep every file unchanged. Verify with node verify-answer.mjs.";
    const artifact = mode === "artifact";
    const contract = { v: 1, result_type: artifact ? "artifact" : "response", source: { task, answers: [] }, criteria: [{ id: "AC1", text: "The agreed result check passes", verification: "command", deliverable: artifact ? "artifact" : "response", origin: "human", command: "node verify-answer.mjs" }, artifact ? { id: "AC2", text: "The supplied data holds the computed number", verification: "artifact", expected: "A numeric value of 42", artifact: { path: "data.json", format: "json" } } : { id: "AC2", text: "State the correct number", verification: "response", expected: "The result is 42." }] };
    let agents = 0, corrections = 0;
    await withModelServer((body) => {
      if (body.includes("TASK CONTRACT CONSISTENCY")) return sse({ content: JSON.stringify(consistentFixture(body)) });
      const q = JSON.parse(body);
      if (q.tools?.some((t) => t.function?.name === "finish")) {
        agents++;
        if (body.includes("The delivered result does not meet these criteria")) corrections++;
        return agents === 1 ? tool("read_file", { path: "verify-answer.mjs" }) : tool("finish", { summary: mode === "bad-answer" ? "The result is 41." : "The result is 42." });
      }
      return sse({ content: JSON.stringify({ criteria: [{ id: "AC2", pass: mode !== "bad-answer", reason: mode === "bad-answer" ? "The response has the wrong value." : "The actual delivered value agrees with the calculation.", evidence: artifact ? '{"n":42}' : mode === "bad-answer" ? "The result is 41." : "The result is 42." }] }) });
    }, async (base) => {
      const r = await runCompanion(["task", "--result-contract", JSON.stringify(contract), "--until", "node verify-answer.mjs", "--max-iterations", "4", "--json", "--cwd", ws, task], { cwd: ws, env: childEnv(ws, base, ENV), timeout: 90_000 });
      assert.equal(r.timedOut, false); const result = JSON.parse(r.stdout);
      assert.equal(fs.existsSync(path.join(ws, "unrequested-test")), false);
      assert.equal(corrections, 0, "a read-only authority violation must not trigger another agent correction");
      if (mode === "unchanged") {
        assert.equal(r.status, 0, r.stderr + r.stdout.slice(-1000));
        assert.equal(result.verdict.done, true);
        assert.equal(result.resultAssessment.criteria.some((c) => c.id === "read_only_effects"), false);
      } else if (mode === "unavailable") {
        assert.notEqual(r.status, 0); assert.equal(result.verdict.done, false);
        const effect = result.resultAssessment.criteria.find((c) => c.id === "read_only_effects");
        assert.equal(effect?.outcome, "not-verified", r.stdout.slice(-2000));
        assert.match(effect.reason, /could not be inspected/);
      } else {
        assert.notEqual(r.status, 0);
        assert.equal(result.verdict.done, false);
        const effect = result.resultAssessment.criteria.find((c) => c.id === "read_only_effects");
        assert.equal(effect?.outcome, "failed", r.stdout.slice(-2000));
        const file = mode === "dirty-edit" || mode === "delete" ? "README.md" : artifact ? "data.json" : "unexpected-write.txt";
        assert.ok(effect.evidence.includes(file));
        assert.ok(result.diskChangedFiles.includes(file), "actual late effects reach the stored disk evidence");
        assert.ok(result.touchedFiles.includes(file), "the final user-facing file list includes measured late edits/deletions");
        assert.match(effect.reason, /read-only.*write authority/);
      }
    }, { connectionClose: true });
  });
});
