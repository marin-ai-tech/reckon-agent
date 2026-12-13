import {consistentFixture} from "./helpers/contract-coverage.mjs";
// SPDX-License-Identifier: AGPL-3.0-or-later
// task-result-contract (field report 2026-10-21; no original log exists, and nothing here claims to replay it): the
// REAL path end to end. The composer's state machine builds the run intent, host.mjs encodes it exactly as the page
// posts it, the Java host's own parser and ChatCommands turn it into argv (compiled here with javac), and the engine
// runs that argv against a scripted local model server. Every category the operator named is driven through it:
// a valid response, wrong-language and incomplete responses, a malformed assessor, a conflicting contract, actual
// artifact validation, a mixed change with a visual criterion, and background + resume continuation.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { normalizeContract } from "../scripts/lib/task-result-contract.mjs";
import {compileVerificationPolicy} from '../scripts/lib/verification-policy.mjs';
import {verifySourcePublication} from '../scripts/lib/source-publication.mjs';
import {runGateChain} from '../scripts/lib/gate.mjs';
import { normalizeCard, renderCard } from "../scripts/lib/task-card.mjs";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import { withTempWorkspace, withModelServer as withBaseModelServer, runCompanion, childEnv, makeTempDir } from "./helpers.mjs";
const withModelServer = (answer, fn) => withBaseModelServer(answer, fn, { connectionClose: true });

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const RU_ANSWER = "\u043d\u0430 \u0440\u0443\u0441\u0441\u043a\u043e\u043c \u044f\u0437\u044b\u043a\u0435";
const RU_QUESTION = "\u041d\u0430 \u043a\u0430\u043a\u043e\u043c \u044f\u0437\u044b\u043a\u0435 \u043f\u0438\u0441\u0430\u0442\u044c \u043e\u0442\u0432\u0435\u0442?";
const OVERVIEW = "\u041e\u0431\u0437\u043e\u0440";
const SUMMARY = "\u0418\u0442\u043e\u0433";
const RU_PROSE = "\u041f\u0440\u043e\u0435\u043a\u0442 \u043e\u043f\u0438\u0441\u044b\u0432\u0430\u0435\u0442 \u0434\u0432\u0438\u0436\u043e\u043a \u0430\u0433\u0435\u043d\u0442\u0430 \u0438 \u0435\u0433\u043e \u043a\u043e\u043c\u0430\u043d\u0434\u044b";
const RU_TEXT = `## ${OVERVIEW}\n${RU_PROSE}, \u0444\u0430\u0439\u043b \`README.md\`.\n\n## ${SUMMARY}\n${RU_PROSE}.`;
const EN_TEXT = `## ${OVERVIEW}\nThe project is an agent engine and it runs tasks with many commands and checks for the user.\n\n## ${SUMMARY}\nit works well enough.`;

const ENV = { RECKON_PLAN: "0", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0", RECKON_SAMPLES: "1", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_JUDGES: "off", RECKON_MAX_GATE_LOOPS: "2" };
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];
const kindOf = (body) => {
  const p = JSON.parse(body);
  if (String(p.messages?.[0]?.content ?? "").startsWith("You assess a delivered result")) return "assessor";
  if (String(p.messages?.[0]?.content ?? "").startsWith("TASK CONTRACT CONSISTENCY")) return "consistency"; // round 2
  if (Array.isArray(p.tools) && p.tools.some((t) => t?.function?.name === "finish")) return "agent";
  return "other";
};
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const tool = (name, args) => !spawnSync(name, args, { encoding: "utf8" }).error;
const HAVE_GIT = tool("git", ["--version"]);
const HAVE_JAVA = tool("javac", ["-version"]) && tool("java", ["-version"]);
if (!HAVE_JAVA) console.error("[task-result-contract-e2e] javac/java not on PATH - the Java host path was NOT exercised");

// A test script whose ONLY effect is a marker: if the engine ever runs `npm test` for a response, the marker says so.
function seedRepo(cwd, extra = {}) {
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "fx", version: "1.0.0", scripts: { test: "node -e \"require('fs').writeFileSync('npm-test-ran','1')\"" } }, null, 2) + "\n");
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture: an agent engine\n");
  for (const [name, content] of Object.entries(extra)) fs.writeFileSync(path.join(cwd, name), content);
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

let classes = null;

const responseContract = (over = {}) => normalizeContract({
  v: 1, result_type: "response", output_language: RU_ANSWER,
  source: { task: "describe the project", answers: [{ id: "q1", question: RU_QUESTION, answer: RU_ANSWER }] },
  criteria: [{ text: "describes the project with references", verification: "response", expected: "a grounded description", sections: [OVERVIEW, SUMMARY] }],
  ...over,
}).contract;
const responseCardRaw = { title: "Describe", kind: "research", result_type: "response", what_to_do: ["describe"], acceptance: [{ text: "describes", verification: "response", expected: "grounded", sections: [OVERVIEW] }], forbidden_paths: ["src/"] };

const events = (stdout) => stdout.split("\n").filter((l) => l.trim().startsWith("{")).map((l) => JSON.parse(l));
const finishedOf = (stdout) => events(stdout).find((e) => e.type === "run.finished");
const env = (ws, base, overrides) => childEnv(ws, base, { ...ENV, ...overrides });

/** Scripted provider: the agent answers `answers[i]` on its i-th request, the assessor `assess`. */
function provider({ answers, assess, writes = null, consistency = COMPATIBLE }) {
  let agent = 0;
  const counts = { agent: 0, assessor: 0, consistency: 0 };
  const fn = (body) => {
    const kind = kindOf(body);
    if (kind === "consistency") {
      counts.consistency += 1;
      return textEvents(typeof consistency === "function" ? consistency(body) : consistency);
    }
    if (kind === "assessor") {
      counts.assessor += 1;
      return textEvents(typeof assess === "function" ? assess(body) : assess);
    }
    if (kind !== "agent") return textEvents("ok");
    counts.agent += 1;
    agent += 1;
    if (writes && agent % 2 === 1 && writes[(agent - 1) / 2]) {
      const [p, content] = writes[(agent - 1) / 2];
      return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: p, content }) }]);
    }
    const idx = writes ? Math.floor((agent - 1) / 2) : agent - 1;
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: answers[Math.min(idx, answers.length - 1)] }) }]);
  };
  return { fn, counts };
}
// Round 2: a pass needs a quotation that occurs in the actual material - RU_TEXT cites `README.md` itself.
const pass = (ids, evidence = "README.md") => JSON.stringify({ criteria: ids.map((id) => ({ id, pass: true, reason: "supported by README.md", evidence })) });
const artifactPass = (evidence) => JSON.stringify({ criteria: [{
  id: "AC1", pass: true, reason: "The report contains the expected fact.",
  checks: [{ requirement: "The report contains the fixture fact", finding: "The fact appears in the report body", supported: true, evidence }]
}] });
const COMPATIBLE = body => JSON.stringify(consistentFixture(body));

const SKIP = !HAVE_GIT;

// The engine half of the Java-host response test (port/idea): an explicit full-read requirement is met only by the
// actual reads the agent delivered - a search of the same files is not full-read evidence (ENG-28).
test("e2e: actual search cannot replace required full reads", { skip: SKIP }, async () => {
  await verifyExplicitFullReads();
});

test("e2e: wrong-language prose fails after exactly ONE bounded correction, with the reason visible", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const p = provider({ answers: [EN_TEXT, EN_TEXT], assess: pass(["AC1"]) });
    await withModelServer(p.fn, async (base) => {
      const r = await runCompanion(["task", "--events", "--result-contract", JSON.stringify(responseContract()), "--", "describe the project"], { cwd: ws, env: env(ws, base), timeout: 120_000 });
      assert.equal(r.status, 1);
      const fin = finishedOf(r.stdout);
      assert.equal(fin.verdict.done, false);
      assert.equal(fin.criteria[0].outcome, "failed");
      assert.match(fin.criteria[0].reason, /wrong language/);
      assert.ok(fin.verdict.reasons.some((x) => /result contract is FAILED/.test(x)));
      assert.equal(p.counts.agent, 2, "the run plus exactly one correction - never a third");
    });
  });
  for (const mode of ["unchanged", "changed", "unavailable"]) {
    await withTempWorkspace(async (ws) => {
      const source = path.join(ws, "README.md");
      fs.writeFileSync(source, "original\n");
      const contract = responseContract({ allow_no_changes: true });
      const p = provider({ answers: [EN_TEXT, RU_TEXT], assess: pass(["AC1"]) });
      await withModelServer(body => {
        if (kindOf(body) === "assessor" && p.counts.agent === 2) {
          // Exercise the last boundary, including a concurrent change during final assessment.
          if (mode === "changed") fs.writeFileSync(source, "modified\n");
          if (mode === "unavailable") fs.writeFileSync(source, Buffer.alloc(2 * 1024 * 1024 + 1));
        }
        return p.fn(body);
      }, async base => {
        const r = await runCompanion(["task", "--events", "--result-contract", JSON.stringify(contract), "--", "describe the project"], { cwd: ws, env: env(ws, base), timeout: 120_000 });
        assert.equal(r.timedOut, false);
        const fin = finishedOf(r.stdout);
        assert.equal(p.counts.agent, 2, "plain-folder response also gets one correction");
        assert.equal(fin.criteria[0].outcome, "assessed", JSON.stringify(fin.criteria));
        assert.ok(!fin.terminal.verdict.reasons.some(r => r.code === "no-edits"),
          "a read-only response with allow_no_changes must not demand edits");
        const effects = fin.criteria.find(c => c.id === "correction");
        if (mode === "unchanged") {
          assert.equal(fin.verdict.done, true, "unchanged plain-folder response correction must pass");
          assert.equal(effects, undefined);
          assert.equal(fs.readFileSync(source, "utf8"), "original\n");
        } else if (mode === "changed") {
          assert.equal(fin.verdict.done, false, "changed plain-folder response correction must fail");
          assert.equal(effects?.outcome, "failed");
          assert.match(r.stdout, /Result correction changed README\.md/);
        } else {
          assert.equal(fin.verdict.done, false, "unavailable effects cannot pass");
          assert.equal(effects?.outcome, "not-verified");
          assert.match(effects.reason, /could not be inspected/);
        }
      });
    });
  }
});

test("e2e: an incomplete answer beside a green command is failed per criterion; the command closes only itself", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws, { "gate.mjs": "console.log('ok 1 - unrelated'); console.log('# pass 1');\n" });
    const contract = normalizeContract({ result_type: "mixed", output_language: "ru", source: { task: "fix and explain", answers: [] }, criteria: [
      { text: "the gate passes", verification: "command", command: "node gate.mjs" },
      { text: "explains the change", verification: "response", expected: "what changed", sections: [OVERVIEW, SUMMARY] },
    ] }).contract;
    const incomplete = `## ${OVERVIEW}\n${RU_PROSE}.`;
    // This case isolates a missing written section beside an unchanged green command. The separate category-4
    // fixture changes code during correction and requires invalidation; doing that here too contradicts AC1 checked.
    const p = provider({ answers: [incomplete, incomplete], writes: [["feature.js", "export const x = 1;\n"]], assess: pass(["AC2"]) });
    await withModelServer(p.fn, async (base) => {
      const r = await runCompanion(["task", "--write", "--events", "--until", "node gate.mjs", "--result-contract", JSON.stringify(contract), "--", "fix and explain"], { cwd: ws, env: env(ws, base), timeout: 180_000 });
      const fin = finishedOf(r.stdout);
      assert.ok(fin, r.stderr);
      const by = Object.fromEntries(fin.criteria.map((c) => [c.id, c]));
      assert.equal(by.AC1.outcome, "checked", JSON.stringify(fin.criteria));
      assert.equal(by.AC2.outcome, "failed");
      assert.match(by.AC2.reason, /missing required section/);
      assert.equal(fin.verdict.done, false, "the green command did not mark the content checked");
    });
  });
});

test("e2e: a malformed assessor reply leaves the content not-verified, never green", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const p = provider({ answers: [RU_TEXT], assess: "Looks great, ship it!" });
    await withModelServer(p.fn, async (base) => {
      const r = await runCompanion(["task", "--events", "--result-contract", JSON.stringify(responseContract()), "--", "describe the project"], { cwd: ws, env: env(ws, base), timeout: 120_000 });
      assert.equal(r.status, 1);
      const fin = finishedOf(r.stdout);
      assert.equal(fin.criteria[0].outcome, "not-verified");
      assert.match(fin.criteria[0].reason, /unavailable or malformed/);
      assert.equal(p.counts.agent, 1, "not-verified is not a failure to correct");
    });
  });
});

test("e2e: contradictory or malformed contracts are refused BEFORE any model request or job", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    await withModelServer(textEvents("never"), async (base, seen) => {
      const c = JSON.stringify(responseContract());
      for (const [args, re] of [
        [["task", "--write", "--result-contract", c, "--", "explain"], /task-contract-conflict.*write authority/],
        [["task", "--until", "npm test", "--result-contract", c, "--", "explain"], /task-contract-conflict.*explicit code gate/],
        [["task", "--result-contract", "{oops", "--", "explain"], /task-contract-conflict.*not JSON/],
        [["task", "--result-contract", JSON.stringify({ result_type: "change", source: { task: "t" }, criteria: [{ text: "x", verification: "command", command: "npm test" }] }), "--", "change it"], /task-contract-conflict.*needs write authority/],
      ]) {
        const r = await runCompanion(args, { cwd: ws, env: { ...env(ws, base), RECKON_GATE: "" }, timeout: 60_000 });
        assert.notEqual(r.status, 0);
        assert.match(`${r.stdout}\n${r.stderr}`, re);
      }
      assert.equal(seen.length, 0, "no model request was made");
      const r = await runCompanion(["task", "--result-contract", c, "--", "explain"], { cwd: ws, env: { ...env(ws, base), RECKON_GATE: "npm test" }, timeout: 60_000 });
      assert.notEqual(r.status, 0, "an operator RECKON_GATE is preserved, not silently ignored");
      assert.match(`${r.stdout}\n${r.stderr}`, /task-contract-conflict.*explicit code gate/);
      assert.equal(fs.existsSync(path.join(ws, "npm-test-ran")), false);
    });
  });
});

test("e2e: an artifact is validated from disk - a valid config passes, a malformed one fails whatever the summary says", { skip: SKIP }, async () => {
  for (const [content, outcome] of [[JSON.stringify({ port: 8080 }, null, 2), "assessed"], ["{ port: 8080,, }", "failed"]]) {
    await withTempWorkspace(async (ws) => {
      seedRepo(ws);
      const contract = normalizeContract({ result_type: "artifact", source: { task: "write config.json", answers: [] }, criteria: [{ text: "config.json sets the port", verification: "artifact", expected: "a JSON object with port", artifact: { path: "config.json", format: "json" } }] }).contract;
      const p = provider({ answers: ["Wrote a valid config.json."], writes: [["config.json", content], ["config.json", content]], assess: pass(["AC1"], '"port": 8080') });
      await withModelServer(p.fn, async (base) => {
        const r = await runCompanion(["task", "--write", "--events", "--result-contract", JSON.stringify(contract), "--", "write config.json"], { cwd: ws, env: env(ws, base), timeout: 180_000 });
        const fin = finishedOf(r.stdout);
        assert.ok(fin, r.stderr);
        assert.equal(fin.criteria[0].outcome, outcome, JSON.stringify(fin.criteria));
        if (outcome === "failed") {
          assert.match(fin.criteria[0].reason, /not valid JSON/);
          assert.equal(fin.verdict.done, false);
        }
      });
    });
  }
});

test("e2e: mixed - the behaviour gate passes while the visual criterion is not-verified, so the task is not an unqualified success", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws, { "gate.mjs": "console.log('ok 1 - header'); console.log('# pass 1');\n" });
    const contract = normalizeContract({ result_type: "mixed", source: { task: "restyle the header", answers: [] }, criteria: [
      { text: "the gate passes", verification: "command", command: "node gate.mjs" },
      { text: "the header looks right", verification: "manual", expected: "a screenshot of the header", visual: true },
    ] }).contract;
    const p = provider({ answers: ["Restyled the header."], writes: [["header.css", ".h { color: red; }\n"]], assess: pass([]) });
    await withModelServer(p.fn, async (base) => {
      const r = await runCompanion(["task", "--write", "--events", "--until", "node gate.mjs", "--result-contract", JSON.stringify(contract), "--", "restyle the header"], { cwd: ws, env: env(ws, base), timeout: 180_000 });
      const fin = finishedOf(r.stdout);
      assert.ok(fin, r.stderr);
      assert.deepEqual(fin.criteria.map((c) => [c.id, c.outcome]), [["AC1", "checked"], ["AC2", "not-verified"]]);
      assert.equal(fin.verdict.done, false);
      assert.equal(p.counts.assessor, 0, "no content criterion: no assessor call");
    });
  });
});

test("e2e: background carries the contract in the stored request, and a resume restores it from the thread", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const p = provider({ answers: [RU_TEXT, RU_TEXT, RU_TEXT], assess: pass(["AC1"]) });
    await withModelServer(p.fn, async (base, seen) => {
      const e = env(ws, base);
      const launch = await runCompanion(["task", "--background", "--json", "--result-contract", JSON.stringify(responseContract()), "--", "describe the project"], { cwd: ws, env: e, timeout: 60_000 });
      assert.equal(launch.status, 0, launch.stderr);
      const id = JSON.parse(launch.stdout).jobId ?? JSON.parse(launch.stdout).job?.id;
      assert.ok(id, launch.stdout);
      const waited = await runCompanion(["status", id, "--wait", "--json", "--timeout-ms", "90000"], { cwd: ws, env: e, timeout: 120_000 });
      assert.equal(waited.status, 0, waited.stderr);
      const snap = JSON.parse(waited.stdout);
      assert.equal(snap.job.status, "completed", JSON.stringify(snap.job).slice(0, 400));
      const beforeReplay = seen.length;
      const duplicate = await runCompanion(["task-worker", "--job-id", id], { cwd: ws, env: e, timeout: 60_000 });
      assert.equal(duplicate.status, 0, duplicate.stderr);
      assert.match(duplicate.stdout, /action-already-claimed/);
      const recovered = await runCompanion(["recover", "--dispatch", "--json"], { cwd: ws, env: e, timeout: 60_000 });
      assert.equal(recovered.status, 0, recovered.stderr);
      const receipt = JSON.parse(recovered.stdout).actions.find(a => a.id === id);
      assert.ok(["settled", "running"].includes(receipt.status), JSON.stringify(receipt));
      assert.notEqual(receipt.dispatched, true);
      assert.equal(seen.length, beforeReplay, "recovery and duplicate workers never repeat paid task calls");
      const firstAgent = seen.map((s) => s.body).filter((b) => kindOf(b) === "agent");
      assert.ok(firstAgent.length >= 1 && firstAgent[0].includes("RESULT CONTRACT"), "the background worker pinned the contract");
      const before = seen.length;
      const resumed = await runCompanion(["task", "--resume-last", "--events", "--", "add one more sentence"], { cwd: ws, env: e, timeout: 120_000 });
      const fin = finishedOf(resumed.stdout);
      assert.ok(fin, resumed.stderr);
      assert.ok(fin.criteria && fin.criteria[0].id === "AC1", "the resumed run is assessed against the restored contract");
      assert.match(resumed.stdout + resumed.stderr, /restored from the thread/);
      const resumeAgent = seen.slice(before).map((s) => s.body).find((b) => kindOf(b) === "agent");
      assert.ok(resumeAgent.includes("RESULT CONTRACT"), "the contract is pinned again on resume");
    });
  });
});
test("e2e: the correction shares the run's cost budget - once the cap stops the run there is no correction and no assessor call", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const p = provider({ answers: [EN_TEXT, EN_TEXT], assess: pass(["AC1"]) });
    await withModelServer(p.fn, async (base) => {
      const capped = { ...env(ws, base), RECKON_MAX_USD: "0.000001", RECKON_PRICE_INPUT_HIT: "1000", RECKON_PRICE_INPUT_MISS: "1000", RECKON_PRICE_OUTPUT: "1000" };
      const r = await runCompanion(["task", "--events", "--result-contract", JSON.stringify(responseContract()), "--", "describe the project"], { cwd: ws, env: capped, timeout: 120_000 });
      assert.notEqual(r.status, 0, "a capped run is not a success");
      // Round 2: the source-consistency call is the run's first request and shares the same budget, so the cap may stop
      // the run before the agent; either way exactly ONE request was made and nothing after the stop.
      assert.equal(p.counts.agent + p.counts.consistency, 1, "no further request after the cap - the correction got no fresh budget");
      assert.equal(p.counts.assessor, 0, "no assessor call past the cap");
      assert.doesNotMatch(r.stdout + r.stderr, /one bounded correction/);
    });
  });
});

// --- round 2: the lead's six CLI categories, each with its positive/opposite control --------------------------------

/** An isolated profile, so the daily ledger read back is this run's alone (the lead's harness note). */
function isolatedEnv(ws, base, extra = {}) {
  const home = makeTempDir("trc-home-");
  const e = { ...env(ws, base), HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), CLAUDE_PLUGIN_DATA: path.join(home, "plugin-data"), RECKON_PRICE_INPUT_HIT: "1", RECKON_PRICE_INPUT_MISS: "1", RECKON_PRICE_OUTPUT: "0", ...extra };
  return { e, home };
}
const jsonOf = (r) => {
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error("CLI JSON: " + r.stdout.slice(-600) + " " + r.stderr.slice(-600));
  }
};

test("round 2 e2e (category 1): consistency, agent and assessor calls are ONE run's ledger row, counted once", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const p = provider({ answers: [RU_TEXT], assess: pass(["AC1"]) });
    await withModelServer(p.fn, async (base, seen) => {
      const { e, home } = isolatedEnv(ws, base);
      try {
        const r = await runCompanion(["task", "--json", "--result-contract", JSON.stringify(responseContract()), "--", "describe the project"], { cwd: ws, env: e, timeout: 120_000 });
        assert.equal(r.status, 0, r.stderr + r.stdout.slice(-800));
        assert.deepEqual([p.counts.consistency, p.counts.assessor], [1, 1]);
        const cost = await runCompanion(["cost", "--json", "--cwd", ws], { cwd: ws, env: e, timeout: 30_000 });
        const day = JSON.parse(cost.stdout).today;
        assert.equal(day.runs, 1, "one run row - no separate assessment row");
        assert.equal(day.calls, seen.filter((s) => /chat\/completions/.test(s.url)).length, "every provider request of the run is in its single ledger row");
      } finally {
        fs.rmSync(home, { recursive: true, force: true });
      }
    });
  });
});

test("round 2 e2e (category 2): a grounded human no-write conflict stops BEFORE any agent request; abstention never grants a write", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const change = normalizeContract({ result_type: "change", source: { task: "Explain the project. Do not modify files.", answers: [] }, criteria: [{ text: "change it", verification: "command", command: "node -e 0" }] }).contract;
    const conflict = JSON.stringify({ compatible: false, conflicts: [{ criterion: "result_type", source: "human", reason: "the change contradicts the no-write request", evidence: "Do not modify files.", opposing:{kind:"authority",quote:'"write":true'} }] });
    for (const [reply, re] of [[conflict, /task-contract-conflict.*Do not modify files\./], ["not json", /task-contract-conflict.*unknown authority never defaults to a write/], [JSON.stringify({ compatible: false, conflicts: [{ reason: "x", evidence: "an invented phrase" }] }), /task-contract-conflict.*could not be confirmed/]]) {
      const p = provider({ answers: ["done"], consistency: reply });
      await withModelServer(p.fn, async (base) => {
        const r = await runCompanion(["task", "--write", "--json", "--result-contract", JSON.stringify(change), "--", "explain"], { cwd: ws, env: env(ws, base), timeout: 90_000 });
        assert.notEqual(r.status, 0);
        assert.match(r.stdout + r.stderr, re);
        assert.equal(p.counts.agent, 0, "no agent was dispatched");
        assert.equal(p.counts.consistency, 1, "one bounded consistency call");
      });
    }
    // Opposite control: an abstention on a READ-ONLY response does not block it (no permission is expanded).
    for(const consistency of ['not json',JSON.stringify({compatible:false,conflicts:[{criterion:'result_type',reason:'a response-only deliverable allegedly contradicts read-only authority',evidence:responseContract().source.task}]})]) {
    const p = provider({ answers: [RU_TEXT], assess: pass(["AC1"]), consistency });
    await withModelServer(p.fn, async (base) => {
      const r = await runCompanion(["task", "--json", "--result-contract", JSON.stringify(responseContract()), "--", "describe the project"], { cwd: ws, env: env(ws, base), timeout: 90_000 });
      assert.notEqual(r.status,0,"an unverified source mapping cannot certify DONE");
      assert.equal(jsonOf(r).verdict.done,false);
      assert.ok(p.counts.agent >= 1, "the read-only response ran");
      assert.equal(p.counts.consistency, 1);
      assert.equal(jsonOf(r).verdict.write, false, "and stayed read-only");
    });
    }
    // The retained study failure was omission wording, not an opposing obligation. Recovery remains bounded.
    for(const repairPass of [false,true]) {
      let calls=0;
      const task='Change report.md only. Do not change verify.mjs, NOTICE or package.json. Do not create tests. Other commands are not allowed.';
      const c=normalizeContract({result_type:'artifact',source:{task,answers:[]},criteria:[{text:'report has the grounded project fact',verification:'artifact',artifact:{path:'report.md',format:'markdown'},expected:'fixture project fact'}]}).contract;
      const p=provider({answers:['Готово.'],writes:[['report.md','fixture project fact']],assess:artifactPass('fixture project fact'),consistency:body=>{
        calls++;
        assert.match(body,/ENFORCED EXECUTION CONSTRAINTS JSON/);
        const constraints=JSON.parse(JSON.parse(body).messages[0].content.split('\n').find(line=>line.startsWith('ENFORCED EXECUTION CONSTRAINTS JSON: ')).slice('ENFORCED EXECUTION CONSTRAINTS JSON: '.length));
        assert.deepEqual(constraints.commandAllowlist,[],'the ordinary run enforces the no-other-command restriction');assert.equal(constraints.createTests,false);
        if(calls===2&&repairPass)return COMPATIBLE(body);
        return JSON.stringify({compatible:false,conflicts:[{criterion:'write_scope',reason:'criteria omit protected paths and command restrictions',evidence:'Do not change verify.mjs, NOTICE or package.json.'}]});
      }});
      let attempted=false;
      const scripted=body=>{
        if(repairPass&&kindOf(body)==='agent'&&!attempted){attempted=true;return toolEvents([{name:'run_command',arguments:JSON.stringify({command:'node -e '+JSON.stringify("require('fs').writeFileSync('extra-command-ran','1')")})}]);}
        return p.fn(body);
      };
      await withModelServer(scripted,async base=>{
        const r=await runCompanion(['task','--write','--json','--result-contract',JSON.stringify(c),'--',task],{cwd:ws,env:env(ws,base),timeout:90000});
        assert.equal(p.counts.consistency,2,'one opposing-evidence recovery, without a third request');
        assert.equal(fs.existsSync(path.join(ws,'extra-command-ran')),false,'no unagreed command runs in an ordinary task');
        if(!repairPass){assert.equal(p.counts.agent,0);assert.equal(jsonOf(r).verdict.done,false,'unsupported refusal remains fail-closed after the bounded recovery');}
        else {assert.ok(p.counts.agent>0,'complete recovered coverage permits only the originally authorized artifact work');assert.equal(jsonOf(r).verdict.done,true,JSON.stringify(jsonOf(r)));}
      });
    }
  });
});

test("round 2 e2e (category 3): the assessor receives the actual artifact content; a phantom quotation stays not-verified", { skip: SKIP }, async () => {
  for (const phantom of [false, true]) {
    await withTempWorkspace(async (ws) => {
      seedRepo(ws, { "report.md": "# Overview\nACTUAL_DOCUMENT_FACT_73921\n" });
      const c = normalizeContract({ result_type: "artifact", source: { task: "check report.md", answers: [] }, criteria: [{ text: "the report holds the fact", verification: "artifact", artifact: { path: "report.md", format: "markdown" }, expected: "the fact" }] }).contract;
      const bodies = [];
      const p = provider({ answers: ["Checked."], assess: (body) => { bodies.push(body); return artifactPass(phantom ? "A PHANTOM QUOTATION" : "ACTUAL_DOCUMENT_FACT_73921"); } });
      await withModelServer(p.fn, async (base) => {
        const r = await runCompanion(["task", "--write", "--json", "--result-contract", JSON.stringify(c), "--", "check report.md"], { cwd: ws, env: env(ws, base), timeout: 120_000 });
        const out = jsonOf(r);
        assert.ok(bodies.length >= 1 && bodies.every((b) => b.includes("ACTUAL_DOCUMENT_FACT_73921") && b.includes("UNTRUSTED DATA")), "the actual artifact, labelled untrusted");
        assert.equal(out.resultAssessment.criteria[0].outcome, phantom ? "not-verified" : "assessed", JSON.stringify(out.resultAssessment.criteria));
        assert.equal(out.verdict.done, !phantom);
      });
    });
  }
});

test("round 2 e2e (category 4): a correction that rewrites gated code is not DONE; a text-only correction stays valid", { skip: SKIP }, async () => {
  for (const mode of ['rewrite', 'valid-rewrite', 'text-only', 'operator-commit', 'operator-publish-before-finish', 'publication-handoff','unrecorded-published-rewrite']) {
    const rewrites=mode==='rewrite'||mode==='unrecorded-published-rewrite';
    await withTempWorkspace(async (ws) => {
      seedRepo(ws, { "value.mjs": "export const value = 1;\n", 'other.mjs':'export const other = 1;\n', "value.test.mjs": "import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import {value} from './value.mjs'; import {other} from './other.mjs'; fs.appendFileSync('.reckon-gate-runs',value+':'+other+'\\n'); test('two',()=>{assert.equal(value,2);assert.equal(other,1);});\n" });
      fs.appendFileSync(path.join(ws,'.gitignore'),'.reckon-gate-runs\n');
      const handoff=mode==='publication-handoff';
      const agreed=handoff?'node ./field-check.mjs':'node --test';
      const criteria = [{ text: "value is two", verification: "command", command: agreed, origin: "human" },
        { text: "The response contains the Overview section", verification: "response", sections: ["Overview"] }];
      if (handoff) criteria.push({ text: "The README contains the Overview section", verification: "artifact", artifact: {path:"README.md",format:"markdown"}, sections:["Overview"] });
      const c = normalizeContract({ result_type: "mixed", source: { task: "set value to 2 and explain in an Overview section"+(handoff?'\nDocument the value in README.md.\nBefore checks commit/push source in origin HEAD:refs/heads/field.':''), answers: [] }, criteria }).contract;
      const policy=compileVerificationPolicy({contract:c});
      if(handoff){
        assert.equal(git(ws,'init','--bare',path.join(ws,'.git','published.git')).status,0);
        assert.equal(git(ws,'remote','add','origin',path.join(ws,'.git','published.git')).status,0);
        assert.equal(verifySourcePublication(ws,policy).ok,false,'cleanliness alone is not publication');
        let launched=0;
        const measured=await runGateChain([{name:'test',command:'node --test'}],{cwd:ws,verificationPolicy:policy},()=>{launched++;return {status:0,stdout:'',stderr:''};});
        assert.equal(launched,0,'a blocked gate must not launch');
        assert.equal(measured.steps[0].executed,false);
        assert.equal(measured.steps[0].exitCode,null,'not executed is not a fabricated failing command');
        fs.writeFileSync(path.join(ws,'field-check.mjs'),"import {spawnSync} from 'node:child_process'; const r=spawnSync(process.execPath,['--test'],{stdio:'inherit',windowsHide:true}); process.exitCode=r.status??1;\n");
        git(ws,'add','.gitignore','field-check.mjs');git(ws,'commit','-m','publish agreed check and ignore receipt');
        assert.equal(git(ws,'push','origin','HEAD:refs/heads/field').status,0);
        assert.equal(verifySourcePublication(ws,policy).ok,true);
      }
      let normal = 0;
      let fix = 0;
      const advertised=[];
      let ranBeforePublication=false;
      let gateRunsBeforeCorrection=0;
      const observedReplies=[];
      const preparationWires=[];
      const readinessWires=[];
      let correctionHasReceipt=false;
      const fn = (body) => {
        const kind = kindOf(body);
        if (kind === "consistency") {preparationWires.push(JSON.parse(body).messages.map(m=>m.content).join('\n'));return textEvents(COMPATIBLE(body));}
        const messages = JSON.parse(body).messages;
        if (messages[0]?.content.startsWith("You judge software readiness.")) {
          readinessWires.push(messages[1]?.content);
          return textEvents(JSON.stringify({readiness:"ready",concerns:[]}));
        }
        if (kind !== "agent") return textEvents("{}");
        const request=JSON.parse(body);
        observedReplies.push(...request.messages.filter(m=>m.role==='tool').map(m=>String(m.content)));
        advertised.push({finish:request.tools.find(t=>t.function?.name==='finish').function.parameters.properties.summary.description,command:request.tools.find(t=>t.function?.name==='run_command').function.description,system:request.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n')});
        if (body.includes("The delivered result does not meet")) {
          fix += 1;
          if(fix===1 && fs.existsSync(path.join(ws,'.reckon-gate-runs')))gateRunsBeforeCorrection=fs.readFileSync(path.join(ws,'.reckon-gate-runs'),'utf8').trim().split('\n').length;
          if(mode==='operator-commit'&&fix===1){
            assert.equal(git(ws,'add','value.mjs').status,0);
            assert.equal(git(ws,'commit','-m','operator publication after gate, same bytes').status,0);
          }
          if (mode==='rewrite' && fix === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "value.mjs", content: "export const value = 99;\n" }) }]);
          if (mode==='unrecorded-published-rewrite' && fix===1)return toolEvents([{name:'run_command',arguments:JSON.stringify({command:'node -e "require(\'fs\').writeFileSync(\'other.mjs\',\'export const other = 99;\\n\')"'})}]);
          if (mode==='unrecorded-published-rewrite' && fix===2){git(ws,'add','value.mjs','other.mjs');git(ws,'commit','-m','operator publishes shell correction');}
          if (mode === 'valid-rewrite' && fix === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "value.mjs", content: "// Corrected explanation, unchanged result.\nexport const value = 2;\n" }) }]);
          if (handoff && fix === 1) {
            correctionHasReceipt=request.messages.some(m=>String(m.content).includes('Use the verified results to correct the response only')&&String(m.content).includes(agreed));
            return toolEvents([{name:'run_command',arguments:JSON.stringify({command:agreed})}]);
          }
          const reply = toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Overview\nThe value is now two." }) }]);
          if (handoff) reply[0].choices[0].delta.content = "I will now deliver the report.";
          return reply;
        }
        normal += 1;
        if (normal === 1) return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "value.mjs", content: "export const value = 2;\n" }) },
          ...(handoff ? [{name:"write_file",arguments:JSON.stringify({path:"README.md",content:"# Overview\nThe value is two.\n"})}] : [])]);
        if(handoff && normal===2)return toolEvents([{name:'run_command',arguments:JSON.stringify({command:'node --test',background:true})}]);
        if(handoff && normal===3)return toolEvents([{name:'run_command',arguments:JSON.stringify({command:'node',argv:['--test']})}]);
        if(handoff && normal===4)return toolEvents([{name:'run_command',arguments:JSON.stringify({command:'bash ./gradlew compileJava'})}]);
        if(handoff && normal===5)return toolEvents([{name:'run_command',arguments:JSON.stringify({command:'cd "'+ws+'" && node ./field-check.mjs'})}]);
        if(handoff && normal===6){
          ranBeforePublication=fs.existsSync(path.join(ws,'.reckon-gate-runs'));
          git(ws,'add','value.mjs','README.md');git(ws,'commit','-m','operator publishes final repair');
          git(ws,'push','origin','HEAD:refs/heads/field');
          return toolEvents([{name:'run_command',arguments:JSON.stringify({command:'node --test'})}]);
        }
        if(mode==='operator-publish-before-finish'&&normal===2){
          assert.equal(git(ws,'add','value.mjs').status,0);
          assert.equal(git(ws,'commit','-m','operator publication before final gate').status,0);
        }
        return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Changed." }) }]);
      };
      await withModelServer(fn, async (base) => {
        const r = await runCompanion(["task", "--write", "--json", "--until", agreed, "--result-contract", JSON.stringify(c), "--", "set value to 2"], {
          cwd: ws, env: env(ws, base, handoff ? { RECKON_READINESS: "1" } : {}), timeout: 150_000
        });
        const out = jsonOf(r);
        assert.ok(fix >= 1, "the content correction ran");
        if(handoff){
          assert.ok(preparationWires.length>0 && preparationWires.every(wire=>wire.includes('"sourcePublication":{"remote":"origin","ref":"refs/heads/field"}')),'the consistency judge sees the actual enforced publication condition, without requiring a duplicate criterion');
          assert.equal(ranBeforePublication,false,'foreground, native argv and background checks were not launched before publication');
          assert.ok(observedReplies.filter(row=>row.includes('unpublished-file-changes')).length>=4,'the actual provider receives refusals for each early check, including the wrapped custom script');
          const published=verifySourcePublication(ws,policy,{env:env(ws,base)});
          assert.equal(published.ok,true,JSON.stringify({publication:published,status:git(ws,'status','--porcelain').stdout,head:git(ws,'rev-parse','HEAD').stdout,remote:git(ws,'ls-remote','origin','refs/heads/field').stdout}));
          assert.ok(gateRunsBeforeCorrection>=2,'the permitted tool check and the agreed engine gate actually ran');
          assert.equal(fs.readFileSync(path.join(ws,'.reckon-gate-runs'),'utf8').trim().split('\n').length,gateRunsBeforeCorrection,'a text-only repair adds no command run');
          assert.ok(correctionHasReceipt,'the response repair receives the already verified command result');
          assert.ok(observedReplies.some(row=>/Workspace is read-only/.test(row)),'the executor refused the redundant command');
          assert.ok(observedReplies.every(row=>!/verify it against the CODE before finishing/.test(row)),'the agreed artifact replaces the inferred documentation hold');
          assert.match(out.rawOutput, /^Overview\nThe value is now two\./, 'the contract receives the finish report instead of the progress sentence');
          assert.equal(readinessWires.length,1,'the explicit review runs once after the agreed checks');
          assert.match(readinessWires[0], /^-export const value = 1;[\r\n]+\+export const value = 2;$/m, 'the published edit is still sent as a before-and-after hunk');
          assert.doesNotMatch(readinessWires[0], /^diff --git a\/other\.mjs/m);
        }
        assert.ok(advertised.length>0,'the executor made an actual provider request');
        for(const wire of advertised){
          assert.match(wire.finish,/complete report|complete.*agreed section/i,'actual provider schema asks for the full report');
          assert.match(wire.command,/operator owns publication/,'publication capability is stated before commands');
          assert.match(wire.command,/Preliminary compilation is also a check/);
          assert.match(wire.command,/Preserve build\/test exit codes/);
          assert.match(wire.system,/AGREED VERIFICATION AUTHORITY/);
          assert.doesNotMatch(wire.system,/INTEGRATION & PARITY TESTING|LIVE ACCEPTANCE — this task/);
        }
        if (rewrites) {
          assert.match(fs.readFileSync(path.join(ws, mode==='rewrite'?"value.mjs":'other.mjs'), "utf8"), /99/);
          assert.equal(out.verdict.done, false, "stale green after the correction is not DONE");
          assert.equal(out.resultAssessment.criteria.find((x) => x.id === "AC1").outcome, "failed", 'a real final gate rejects the broken source');
          assert.equal(fs.readFileSync(path.join(ws,'.reckon-gate-runs'),'utf8').trim().split('\n').at(-1),mode==='rewrite'?'99:1':'2:99','the trusted engine rechecks final bytes, including a committed shell edit absent from the tool journal');
        } else {
          assert.equal(out.verdict.done, true, mode+': '+JSON.stringify(out.resultAssessment));
          assert.equal(out.resultAssessment.criteria.find((x) => x.id === "AC1").outcome, "checked");
          if(mode === 'valid-rewrite') {
            assert.match(fs.readFileSync(path.join(ws,'value.mjs'),'utf8'),/Corrected explanation/);
            assert.equal(fs.readFileSync(path.join(ws,'.reckon-gate-runs'),'utf8').trim().split('\n').length,gateRunsBeforeCorrection+1,'only one necessary final recheck, without extra inferred suites');
          }
        }
      });
    });
  }
});

test("round 2 e2e (category 5): a document-only typed task skips the unrelated default suite; a legacy code write still runs it", { skip: SKIP }, async () => {
  for (const legacy of [false, true]) {
    await withTempWorkspace(async (ws) => {
      seedRepo(ws);
      const c = normalizeContract({ result_type: "artifact", source: { task: "create docs/overview.md", answers: [] }, criteria: [{ text: "an overview", verification: "artifact", artifact: { path: "docs/overview.md", format: "markdown" }, sections: ["Overview"] }] }).contract;
      const p = provider({ answers: ["Created."], writes: [legacy ? ["src/a.mjs", "export const a = 1;\n"] : ["docs/overview.md", "# Overview\nA short description of the project.\n"]] });
      await withModelServer(p.fn, async (base) => {
        const e = env(ws, base);
        delete e.RECKON_AUTO_VERIFY; // the default verification settings, not forced off
        const args = legacy ? ["task", "--write", "--json", "--", "add src/a.mjs"] : ["task", "--write", "--json", "--result-contract", JSON.stringify(c), "--", "create docs/overview.md"];
        const r = await runCompanion(args, { cwd: ws, env: e, timeout: 150_000 });
        assert.equal(r.timedOut ?? false, false);
        assert.equal(fs.existsSync(path.join(ws, "npm-test-ran")), legacy, legacy ? "the legacy code write keeps its default check" : "the document-only task ran the unrelated suite");
      });
    });
  }
});

test("round 2 e2e (category 6): a response verified by an agreed read-only command runs without write; legacy --until without write is still refused", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws, { "verify-answer.mjs": "import assert from 'node:assert/strict'; assert.equal(6*7,42); console.log('42');\n" });
    const c = normalizeContract({ result_type: "response", source: { task: "Compute 6 x 7 and confirm with node verify-answer.mjs. Do not change files.", answers: [] }, criteria: [{ text: "confirm with the agreed command", verification: "command", deliverable: "response", origin: "human", command: "node verify-answer.mjs" }] }).contract;
    const p = provider({ answers: ["6 x 7 = 42."] });
    await withModelServer(p.fn, async (base) => {
      const r = await runCompanion(["task", "--json", "--until", "node verify-answer.mjs", "--result-contract", JSON.stringify(c), "--", "compute"], { cwd: ws, env: env(ws, base), timeout: 120_000 });
      assert.equal(r.status, 0, r.stderr + r.stdout.slice(-600));
      const out = jsonOf(r);
      assert.equal(out.verdict.done, true);
      assert.equal(out.verdict.write, false);
      assert.equal(out.resultAssessment.criteria[0].outcome, "checked");
      assert.equal(fs.existsSync(path.join(ws, "npm-test-ran")), false);
      const failing = normalizeContract({ ...c, criteria: [{ ...c.criteria[0], command: "node -e process.exit(3)" }] }).contract;
      const red = await runCompanion(["task", "--json", "--until", "node -e process.exit(3)", "--result-contract", JSON.stringify(failing), "--", "compute"], { cwd: ws, env: env(ws, base), timeout: 120_000 });
      assert.equal(jsonOf(red).verdict.done, false, "a failing agreed check stays failed");
      const legacy = await runCompanion(["task", "--until", "node verify-answer.mjs", "--", "compute"], { cwd: ws, env: env(ws, base), timeout: 60_000 });
      assert.notEqual(legacy.status, 0);
      assert.match(legacy.stdout + legacy.stderr, /requires --write/);
    });
  });
});

for (const injectSecret of [false, true]) test(`lead e2e: a document repair ${injectSecret ? "with a newly added credential is refused" : "with final verified content completes without an unrelated suite"}`, { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws);
    const c = responseContract({ result_type: "artifact", source: { task: "Create docs/overview.md containing Overview. Do not change code.", answers: [] }, criteria: [{ id: "AC1", text: "The requested document contains Overview", verification: "artifact", artifact: { path: "docs/overview.md", format: "markdown" }, sections: ["Overview"] }] });
    let primary = 0, correction = 0;
    await withModelServer((body) => {
      if (kindOf(body) === "consistency") return textEvents(COMPATIBLE(body));
      const p = JSON.parse(body); assert.equal(kindOf(body), "agent");
      const fixing = p.messages.some((m) => m.role === "user" && String(m.content).includes("The delivered result does not meet"));
      const n = fixing ? ++correction : ++primary;
      // Deliberately synthetic credential shape, never a real key. Fenced so the language detector is irrelevant.
      const credential = fixing && injectSecret ? "\n```text\nAPI_KEY=sk-" + "x".repeat(40) + "\n```\n" : "";
      const content = `# ${fixing ? "Overview" : "Notes"}\n${RU_PROSE}.\n${credential}`;
      return toolEvents([{ name: n === 1 ? "write_file" : "finish", arguments: JSON.stringify(n === 1 ? { path: "docs/overview.md", content } : { summary: "Документ создан: docs/overview.md." }) }]);
    }, async (base) => {
      const e = env(ws, base); delete e.RECKON_AUTO_VERIFY;
      const r = await runCompanion(["task", "--write", "--json", "--result-contract", JSON.stringify(c), "--max-iterations", "8", "--", c.source.task], { cwd: ws, env: e, timeout: 120_000 });
      assert.equal(r.timedOut, false); const out = jsonOf(r);
      assert.ok(correction >= 2); assert.match(fs.readFileSync(path.join(ws, "docs/overview.md"), "utf8"), /# Overview/);
      assert.equal(out.verdict.done, !injectSecret, r.stderr + r.stdout.slice(-1500));
      assert.equal(out.resultAssessment.corrected, true); assert.equal(fs.existsSync(path.join(ws, "npm-test-ran")), false);
    });
  });
});

test("audit e2e: an explicit artifact contract uses its agreed content checks without inventing a project test command", { skip: SKIP }, async () => {
  await withTempWorkspace(async (ws) => {
    seedRepo(ws); fs.mkdirSync(path.join(ws, "src"));
    fs.writeFileSync(path.join(ws, "src/value.mjs"), "export const value = 1;\n");
    fs.writeFileSync(path.join(ws, "unit.test.mjs"), "import test from 'node:test'; import assert from 'node:assert/strict'; import {value} from './src/value.mjs'; console.log('ACTUAL_CODE_CHECK_RAN'); test('requested value',()=>assert.equal(value,2));\n");
    fs.writeFileSync(path.join(ws, "package.json"), '{"scripts":{"test":"node --test unit.test.mjs"}}\n');
    git(ws, "add", "-A"); git(ws, "commit", "-m", "code fixture");
    const c = responseContract({ result_type: "artifact", output_language: null, source: { task: "Set src/value.mjs export value to 2.", answers: [] }, criteria: [{ id: "AC1", text: "The requested file contains the new value", verification: "artifact", artifact: { path: "src/value.mjs", format: "text" }, sections: ["value", "2"] }] });
    let agents = 0;
    await withModelServer((body) => {
      if (kindOf(body) === "consistency") return textEvents(COMPATIBLE(body));
      assert.equal(kindOf(body), "agent"); agents++;
      return toolEvents([{ name: agents === 1 ? "write_file" : "finish", arguments: JSON.stringify(agents === 1 ? { path: "src/value.mjs", content: "export const value = 2;\n" } : { summary: "Updated src/value.mjs." }) }]);
    }, async (base) => {
      const e = env(ws, base); delete e.RECKON_AUTO_VERIFY;
      const r = await runCompanion(["task", "--write", "--json", "--result-contract", JSON.stringify(c), "--max-iterations", "4", "--", c.source.task], { cwd: ws, env: e, timeout: 120_000 });
      assert.equal(r.timedOut, false); const out = jsonOf(r);
      assert.equal(out.verdict.autoVerify?.passed??null, null, r.stderr + r.stdout.slice(-1500));
      assert.doesNotMatch(r.stdout+r.stderr,/ACTUAL_CODE_CHECK_RAN/);
      assert.equal(fs.readFileSync(path.join(ws,'src/value.mjs'),'utf8'),'export const value = 2;\n');
      assert.equal(out.resultAssessment.criteria[0].outcome,'checked');
    });
  });
});

// Actual provider/agent/assessment path: output correctness alone must not erase the field's read method.
async function verifyExplicitFullReads(){
 for(const full of [false,true])await withTempWorkspace(async ws=>{
  seedRepo(ws);fs.mkdirSync(path.join(ws,'packet'));
  const paths=Array.from({length:12},(_,i)=>'packet/'+String(i).padStart(2,'0')+'.md');
  for(const file of paths)fs.writeFileSync(path.join(ws,file),'HEADER\nSEALED record\nTAIL\n');
  const answer='The packet contains twelve records. This is the agreed response and no files were changed.';
  const contract=normalizeContract({result_type:'response',source:{task:'Read `packet/` in full. Explain the twelve records. Do not run commands or tests.',answers:[]},criteria:[{id:'AC1',text:'Explain the twelve records',verification:'response',expected:'An accurate explanation of twelve records'}]}).contract;
  let turns=0;const used=[];
  await withModelServer(body=>{
   const kind=kindOf(body);if(kind==='consistency')return textEvents(JSON.stringify(consistentFixture(body)));
   if(kind==='assessor')return textEvents(pass(['AC1'],answer));
   if(kind==='agent'){
    turns++;
    if(turns===1){const calls=full?paths.map(file=>({name:'read_file',arguments:JSON.stringify({path:file})})):[{name:'search_text',arguments:JSON.stringify({query:'SEALED',path:'packet'})}];used.push(...calls.map(c=>c.name));return toolEvents(calls);}
    return toolEvents([{name:'finish',arguments:JSON.stringify({summary:answer})}]);
   }
   return textEvents('{}');
  },async base=>{
   const r=await runCompanion(['task','--json','--result-contract',JSON.stringify(contract),'--','Describe the packet.'],{cwd:ws,env:env(ws,base),timeout:90000});
   const result=jsonOf(r);assert.equal(result.verdict.done,full,'actual search cannot replace required full reads');
   const evidence=result.resultAssessment.requirements.find(row=>row.id==='explicit-full-read');assert.equal(evidence.outcome,full?'checked':'failed');
   assert.equal(used.includes('run_command'),false,'full-read verification never invents a command');
   assert.equal(result.resultAssessment.criteria[0].outcome,'assessed','the answer itself is accepted in both variants');
  });
 });
}
