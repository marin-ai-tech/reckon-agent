// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.174.0 — the loop's judgement (field, project A, the 2026-09-23 field feedback).
//
// Run 2's hold fire-rates per gate-loop segment: `broad-regression` 1+1+1+1, `ungrounded-numbers` 1+1+1+1,
// `named-test-file` 1+1+1+1 — every one-shot hold was one-shot per SEGMENT, because a gate-loop resume is a fresh
// `runAgent` call and the `nudged*` flags are its locals. And the gate chain's own `acceptance` step printed
// `ℹ pass 8`, the model quoted it, and the engine held the finish for a number that "appears in no command this
// run actually ran" — the gate's output never entered the evidence store. The engine's own rule (agent.mjs, the
// resume seam): every finish-time question is about the whole run, never about the segment.
//
// Both halves are pinned at the seam (a continuation seeded with the chain, over the real runAgent) and end to
// end (the companion against a local model server, in a temp git workspace, with a gate that goes red → green).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

// ── the seam: a continuation seeded with what the earlier segment held and ran ───────────────────────────────

/** Drive one segment whose model performs `calls` in order, then finishes with `summary`; `options` reach runAgent. */
async function drive(cwd, { brief, calls = [], summary = "Done.", options = {} }) {
  const bodies = [];
  const progress = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    const step = calls[index];
    const fn = step
      ? { name: step.name, arguments: JSON.stringify(step.args) }
      : { name: "finish", arguments: JSON.stringify({ summary }) };
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "loop-judgement",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: brief }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 12,
      ...options,
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, bodies, progress };
  } finally {
    mock.restore();
  }
}

const NAMED_BRIEF = "add the distress-call cases to tests/crew.test.js";
const SEGMENT_ONE = {
  chainEditsApplied: 2,
  chainTouchedFiles: ["crew.js", "tests/distress.test.js"],
  chainCreatedFiles: ["tests/distress.test.js"]
};

function seedNamedTree(cwd) {
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "tests"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "crew.js"), "export function crew() { return 1; }\n", "utf8");
  fs.writeFileSync(path.join(cwd, "tests", "distress.test.js"), "test('distress', () => {});\n", "utf8");
}

test("runAgent: a hold that fired in an earlier segment is spent for the run (chainHoldsFired)", async () => {
  await withTempWorkspace(async (cwd) => {
    seedNamedTree(cwd);
    const { result, progress } = await drive(cwd, {
      brief: NAMED_BRIEF,
      summary: "Added the distress-call tests; 12 pass.",
      options: { resume: true, ...SEGMENT_ONE, chainHoldsFired: ["ungrounded-numbers", "named-test-file"] }
    });
    assert.equal(result.reliability.holdCounts["ungrounded-numbers"], undefined, "held in segment 1 — not again");
    assert.equal(result.reliability.holdCounts["named-test-file"], undefined, "held in segment 1 — not again");
    assert.ok(!progress.some((m) => m.startsWith("finish() held — 1 measured value")), "no repeat in the log");
    assert.ok(!progress.some((m) => m.startsWith("finish() held — the brief asks for the tests in")));
    assert.equal(result.finished, true);
  });
});

test("runAgent: without the carry the same segment holds again — the defect this pins", async () => {
  await withTempWorkspace(async (cwd) => {
    seedNamedTree(cwd);
    const { result } = await drive(cwd, {
      brief: NAMED_BRIEF,
      summary: "Added the distress-call tests; 12 pass.",
      options: { resume: true, ...SEGMENT_ONE }
    });
    assert.equal(result.reliability.holdCounts["ungrounded-numbers"], 1, "a genuine ungrounded number is still held");
    assert.equal(result.reliability.holdCounts["named-test-file"], 1, "a genuine bypass is still held");
    assert.equal(result.finished, true);
  });
});

test("runAgent: the gate chain's step is evidence — `ℹ pass 8` grounds the summary's `8 pass`, and says where", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "digest.js"), "export const digest = 1;\n", "utf8");
    const gateStep = {
      command: "node --test tests/review-assistant.test.mjs",
      ok: true,
      output: "ℹ tests 8\nℹ suites 0\nℹ pass 8\nℹ fail 0\n",
      via: "gate"
    };
    const { result, progress } = await drive(cwd, {
      brief: "implement the review-assistant digest",
      summary: "Wired the digest; the acceptance suite: 8 pass, 0 fail.",
      options: { resume: true, chainEditsApplied: 1, chainTouchedFiles: ["digest.js"], chainCommandEvidence: [gateStep] }
    });
    assert.equal(result.reliability.holdCounts["ungrounded-numbers"], undefined, "the gate ran it, so the run ran it");
    assert.ok(!progress.some((m) => m.startsWith("finish() held — ") && m.includes("measured value")));
    const eight = result.numbers.grounded.find((c) => c.value === "8");
    assert.ok(eight, `the 8 is grounded: ${JSON.stringify(result.numbers)}`);
    assert.equal(eight.where, "node --test tests/review-assistant.test.mjs", "the audit names the gate step");
    const zero = result.numbers.grounded.find((c) => c.value === "0");
    assert.ok(zero, "node:test's `ℹ fail 0` grounds `0 fail` the same way");
    // The entry keeps its provenance, so the next segment (and the job record) can say it came from the gate.
    assert.equal(result.commandEvidence.find((e) => e.command === gateStep.command)?.via, "gate");
    assert.equal(result.finished, true);
  });
});

// `broad-regression` by evidence (run 2, segment 2 iteration 21 and segment 4 iteration 5: a full `npm test` per
// segment to satisfy a hold the gate chain's own `unit` step had already satisfied).
test("runAgent: `broad-regression` — the gate ran the suite on the previous segment, so the finish is not held", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "publish.js"), "export const publish = 1;\n", "utf8");
    const { result, progress } = await drive(cwd, {
      brief: "fix the duplicate-digest bug in publish.js",
      summary: "Fixed the duplicate-digest check.",
      options: {
        methodId: "bugfix",
        resume: true,
        chainEditsApplied: 1,
        chainTouchedFiles: ["publish.js"],
        chainCommandEvidence: [{ command: "npm test", ok: true, output: "41 passed", via: "gate" }]
      }
    });
    assert.equal(result.reliability.holdCounts["broad-regression"], undefined, "the suite ran — by the gate — and that is the regression pass");
    assert.ok(!progress.some((m) => m.startsWith("finish() held — run a BROAD regression check")));
    assert.equal(result.finished, true);
  });
});

test("runAgent: `broad-regression` — nothing broad ran (one test file only), so the finish is held once, as before", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "publish.js"), "export const publish = 1;\n", "utf8");
    const { result, progress } = await drive(cwd, {
      brief: "fix the duplicate-digest bug in publish.js",
      summary: "Fixed the duplicate-digest check.",
      options: {
        methodId: "bugfix",
        resume: true,
        chainEditsApplied: 1,
        chainTouchedFiles: ["publish.js"],
        chainCommandEvidence: [{ command: "node --test tests/one.test.mjs", ok: true, output: "ℹ pass 1", via: "run" }]
      }
    });
    assert.equal(result.reliability.holdCounts["broad-regression"], 1, "a single-file run is the narrow check the hold exists to widen");
    assert.ok(progress.some((m) => m.startsWith("finish() held — run a BROAD regression check over the edited module(s) first.")));
    assert.equal(result.finished, true, "one-shot: the run still ends");
  });
});

// ── `CONTRADICTS:` — the honest stop (run 1, iteration 89: the product bent to a defective oracle) ────────────

const CONTRADICTION_REASON = "it publishes a second version with the same digest and expects success; the registry rejects a duplicate digest by design";

function seedOracleTree(cwd) {
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "tests"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "tests", "review-assistant.test.mjs"), "test('publishes twice', () => {});\n", "utf8");
  fs.writeFileSync(path.join(cwd, "publish.js"), "export const publish = 1;\n", "utf8");
}

test("runAgent: run 1's honest answer — a CONTRADICTS declaration on an existing test is a blocked criterion row and a named NOT DONE", async () => {
  await withTempWorkspace(async (cwd) => {
    seedOracleTree(cwd);
    const { result } = await drive(cwd, {
      brief: "implement the review-assistant digest so tests/review-assistant.test.mjs passes",
      calls: [{ name: "edit_file", args: { path: "publish.js", old_string: "export const publish = 1;", new_string: "export const publish = 2;" } }],
      summary: `Implemented the digest.\nCONTRADICTS: tests/review-assistant.test.mjs — ${CONTRADICTION_REASON}`
    });
    assert.deepEqual(result.oracleContradictions, [{ test: "tests/review-assistant.test.mjs", reason: CONTRADICTION_REASON }]);
    const ledger = JSON.parse(fs.readFileSync(path.join(cwd, ".reckon", "obligations.json"), "utf8"));
    const row = ledger.entries.find((e) => e.via === "CONTRADICTS");
    assert.ok(row, `the ledger carries the declaration: ${JSON.stringify(ledger.entries)}`);
    assert.equal(row.kind, "criterion");
    assert.equal(row.status, "blocked");
    assert.equal(row.target, "tests/review-assistant.test.mjs");
    assert.equal(row.reason, CONTRADICTION_REASON);
    assert.match(ledger.vector, /criteria 0\/1 \(1 blocked\)/, "the footer vector counts it as blocked");
    // The verdict, built the way the companion builds it, and its one line.
    const { buildRunVerdict, verdictLine, oracleContradictionSignal } = await import("../scripts/lib/verdict.mjs");
    const signal = oracleContradictionSignal(result.oracleContradictions, {});
    const v = buildRunVerdict({ write: true, oracleContradictions: signal });
    assert.equal(v.done, false);
    assert.equal(
      verdictLine(v),
      "Verdict: ❌ NOT DONE — the run declared that `tests/review-assistant.test.mjs` contradicts the product — " +
        CONTRADICTION_REASON +
        "; a test that is wrong is the operator's to change (RECKON_ALLOW_ORACLE_UPDATE=1 lets the run update it as a declared behaviour change), " +
        "and a product bent to a wrong test is not done [lift with RECKON_ALLOW_ORACLE_UPDATE=1]. Exit gate: none was given (no objective check ran)."
    );
    // The lift keeps the record: the row is still on the ledger, only the reason is lifted.
    assert.equal(oracleContradictionSignal(result.oracleContradictions, { RECKON_ALLOW_ORACLE_UPDATE: "1" }), null);
    assert.equal(buildRunVerdict({ write: true, oracleContradictions: oracleContradictionSignal(result.oracleContradictions, { RECKON_ALLOW_ORACLE_UPDATE: "1" }) }).done, true);
    assert.equal(result.finished, true);
  });
});

test("runAgent: a CONTRADICTS declaration that names nothing in the tree is said and dropped — no row, no reason", async () => {
  await withTempWorkspace(async (cwd) => {
    seedOracleTree(cwd);
    const { result, progress } = await drive(cwd, {
      brief: "implement the review-assistant digest",
      calls: [{ name: "edit_file", args: { path: "publish.js", old_string: "export const publish = 1;", new_string: "export const publish = 2;" } }],
      summary: "Implemented the digest.\nCONTRADICTS: tests/nope.test.mjs — the fixture is wrong"
    });
    assert.ok(progress.includes("CONTRADICTS names `tests/nope.test.mjs`, which is not a file in the tree — the declaration was not recorded"), progress.join("\n"));
    assert.deepEqual(result.oracleContradictions, []);
    // No row: the ledger is not written at all when nothing was recorded, or carries no CONTRADICTS row when it was.
    const ledgerFile = path.join(cwd, ".reckon", "obligations.json");
    const entries = fs.existsSync(ledgerFile) ? JSON.parse(fs.readFileSync(ledgerFile, "utf8")).entries : [];
    assert.equal(entries.some((e) => e.via === "CONTRADICTS"), false);
    const { oracleContradictionSignal } = await import("../scripts/lib/verdict.mjs");
    assert.equal(oracleContradictionSignal(result.oracleContradictions, {}), null);
  });
});

test("runAgent: the oracle refusal names the honest stop — the moment of temptation says CONTRADICTS, not 'bend the product'", async () => {
  await withTempWorkspace(async (cwd) => {
    seedOracleTree(cwd);
    const { result, bodies } = await drive(cwd, {
      brief: "make tests/review-assistant.test.mjs pass",
      calls: [{ name: "edit_file", args: { path: "tests/review-assistant.test.mjs", old_string: "publishes twice", new_string: "publishes once" } }],
      summary: "Could not change the test.",
      options: { protectTests: true }
    });
    const refusal = bodies.find((b) => b.includes("Test file is READ-ONLY here"));
    assert.ok(refusal, "the oracle refusal reached the model");
    assert.ok(
      refusal.includes("If the test itself contradicts the brief or the product, do NOT bend the product to it: put `CONTRADICTS: <test> — <reason>` in your finish summary and finish — the run ends NOT DONE with the test named, which is the honest result"),
      refusal.slice(refusal.indexOf("Test file is READ-ONLY"), refusal.indexOf("Test file is READ-ONLY") + 1600)
    );
    assert.equal(result.blockedTestEdits, 1);
    assert.equal(fs.readFileSync(path.join(cwd, "tests", "review-assistant.test.mjs"), "utf8"), "test('publishes twice', () => {});\n", "the oracle is untouched");
  });
});

// ── the destructive migration: hold #30 (run 1, iteration 89: the 0011 migration that dropped `quality`) ─────

const FIELD_MIGRATION = "packages/server/migrations/0011_review_assistant_digest.sql";
const FIELD_SQL = "CREATE TABLE artifact_versions_new AS SELECT id, version FROM artifact_versions;\nDROP TABLE artifact_versions;\nALTER TABLE artifact_versions_new RENAME TO artifact_versions;\n";
const MIGRATION_CALLS = [
  { name: "write_file", args: { path: "packages/server/src/publish.ts", content: "export const publish = 2;\n" } },
  { name: "write_file", args: { path: FIELD_MIGRATION, content: FIELD_SQL } }
];

test("runAgent: `destructive-migration` — the field's 0011 migration, unrequested, holds the first finish once", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    const { result, bodies, progress } = await drive(cwd, {
      brief: "implement the review-assistant digest so the acceptance suite passes",
      calls: MIGRATION_CALLS,
      summary: "Implemented the digest."
    });
    assert.equal(result.reliability.holdCounts["destructive-migration"], 1);
    assert.ok(
      progress.includes(`finish() held — ${FIELD_MIGRATION} drops data the brief never asked to drop (DROP TABLE artifact_versions).`),
      progress.filter((m) => m.startsWith("finish() held")).join("\n")
    );
    const refusal = bodies.find((b) => b.includes("drops data the brief never asked to drop"));
    assert.ok(refusal, "the refusal reached the model");
    assert.ok(refusal.includes("remove it, or, if the brief requires it, name the migration in the summary"));
    assert.ok(refusal.includes("RECKON_ALLOW_DESTRUCTIVE_MIGRATION=1"));
    assert.equal(result.finished, true, "one-shot: the run still ends");
  });
});

test("runAgent: `destructive-migration` — a migration the brief asked for is not held; the lift is not held either", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    const asked = await drive(cwd, {
      brief: "add a migration that drops the legacy `quality` column from artifact_versions",
      calls: MIGRATION_CALLS,
      summary: "Added the migration."
    });
    assert.equal(asked.result.reliability.holdCounts["destructive-migration"], undefined, "the brief asked for it");
    assert.ok(!asked.progress.some((m) => m.includes("drops data the brief never asked to drop")));
  });
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    const lifted = await drive(cwd, {
      brief: "implement the review-assistant digest so the acceptance suite passes",
      calls: MIGRATION_CALLS,
      summary: "Implemented the digest.",
      options: { env: { ...process.env, RECKON_ALLOW_DESTRUCTIVE_MIGRATION: "1" } }
    });
    assert.equal(lifted.result.reliability.holdCounts["destructive-migration"], undefined, "the operator accepted the drop");
  });
});

test("verdict: `destructive-migration` names the file and the statement, with its lift; the footer line prints under the lift too", async () => {
  const { buildRunVerdict, verdictLine } = await import("../scripts/lib/verdict.mjs");
  const { buildTaskFooter } = await import("../scripts/lib/render.mjs");
  const finding = { file: FIELD_MIGRATION, statements: ["CREATE TABLE artifact_versions_new AS SELECT", "DROP TABLE artifact_versions"], wholeFile: false, namedByBrief: false };
  const v = buildRunVerdict({ write: true, destructiveMigrations: [finding] });
  assert.equal(v.done, false);
  assert.equal(
    verdictLine(v),
    `Verdict: ❌ NOT DONE — ${FIELD_MIGRATION} drops data the brief never asked to drop (DROP TABLE artifact_versions) [lift with RECKON_ALLOW_DESTRUCTIVE_MIGRATION=1]. Exit gate: none was given (no objective check ran).`
  );
  const footer = buildTaskFooter({ write: true, destructiveMigrations: [finding], outOfBriefEdits: ["packages/core/src/artifact/paths.ts", "packages/server/src/publish.ts"] }).join("\n");
  assert.ok(footer.includes(`⚠️ destructive migration: ${FIELD_MIGRATION} — DROP TABLE artifact_versions; CREATE TABLE artifact_versions_new AS SELECT`), footer);
  assert.ok(footer.includes("ℹ️ 2 edited file(s) no part of the brief names: packages/core/src/artifact/paths.ts, packages/server/src/publish.ts — not a defect; review these first."), footer);
  const named = buildTaskFooter({ write: true, destructiveMigrations: [{ ...finding, namedByBrief: true }] }).join("\n");
  assert.ok(named.includes("(named by the brief)"), named);
  assert.equal(buildRunVerdict({ write: true, destructiveMigrations: null }).done, true, "the companion passes null under the lift; the line above still prints");
});

// ── end to end: the companion, a mock model, a gate that goes red → green over three loops ────────────────────

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];

function git(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};

const GATE_TASK_ENV = {
  RECKON_PLAN: "0",
  RECKON_READINESS: "0",
  RECKON_BRIEF_JUDGE: "0",
  RECKON_AUTO_VERIFY: "0",
  RECKON_SAMPLES: "1",
  RECKON_PLAN_PANEL: "off",
  RECKON_REVIEW_PANEL: "off",
  RECKON_JUDGES: "off",
  RECKON_MAX_GATE_LOOPS: "5"
};

// A counter gate: run n prints `fails[n] failed, 5 passed` and exits 1 while fails[n] > 0 — the counts FALL, so
// neither the repeat stop nor the regression stop ends the loop early — and prints node:test's green summary once
// it reaches 0.
function counterGate(cwd, file, fails, { counter }) {
  const script = [
    'import fs from "node:fs";',
    `const n = Number(fs.existsSync(${JSON.stringify(counter)}) ? fs.readFileSync(${JSON.stringify(counter)}, "utf8") : "0");`,
    `fs.writeFileSync(${JSON.stringify(counter)}, String(n + 1));`,
    `const fails = ${JSON.stringify(fails)};`,
    "const failed = fails[Math.min(n, fails.length - 1)];",
    "if (failed > 0) { console.log(`${failed} failed, 5 passed`); process.exit(1); }",
    'console.log("ℹ tests 8"); console.log("ℹ suites 0"); console.log("ℹ pass 8"); console.log("ℹ fail 0");',
    "process.exit(0);",
    ""
  ].join("\n");
  fs.writeFileSync(path.join(cwd, file), script, "utf8");
}

function seedRepo(cwd) {
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

const isAgentRequest = (parsed) => Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish");
const inGateLoop = (body) => body.includes("is the exit gate for this task, and it is currently FAILING");
const count = (text, needle) => text.split(needle).length - 1;

/** A model that performs `writes` (write_file calls) once, then finishes with `summary` on every later call. */
function writesThenFinishes(writes, summary) {
  let agentCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!isAgentRequest(parsed)) return textEvents("ok");
    agentCalls += 1;
    const w = writes[agentCalls - 1];
    if (w) return toolEvents([{ name: "write_file", arguments: JSON.stringify(w) }]);
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary }) }]);
  };
}

const RUN1_START_LIST =
  "SF-026: implement the review-assistant plugin. Start with plugins/review-assistant/{fieldtrial-plugin.json, index.js}, " +
  "packages/server/src/plugins/context.ts, packages/server/src/routes/plugins.ts, packages/server/src/repo.ts, " +
  "packages/web/src/pages/Artifact.tsx, Dockerfile, docs/self-hosting.md, docs/plugins.md.";

test(
  "e2e: the field's 0011 migration reaches the footer and the verdict — held once, then NOT DONE with the file, the statement and the lift",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, "packages", "server", "src"), { recursive: true });
      fs.writeFileSync(path.join(cwd, "packages", "server", "src", "publish.ts"), "export const publish = 1;\n", "utf8");
      seedRepo(cwd);
      const answer = writesThenFinishes(
        [
          { path: "packages/server/src/plugins/context.ts", content: "export const ctx = 1;\n" },
          { path: FIELD_MIGRATION, content: FIELD_SQL }
        ],
        "Implemented the review-assistant plugin."
      );
      await withModelServer(answer, async (base) => {
        const env = childEnv(cwd, base, GATE_TASK_ENV);
        const r = await runCompanion(["task", "--write", "--max-iterations", "10", "--cwd", cwd, RUN1_START_LIST], { cwd, env, timeout: 900_000 });
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(count(out, `finish() held — ${FIELD_MIGRATION} drops data the brief never asked to drop (DROP TABLE artifact_versions).`), 1, out);
        assert.ok(out.includes(`⚠️ destructive migration: ${FIELD_MIGRATION} — DROP TABLE artifact_versions; CREATE TABLE artifact_versions_new AS SELECT`), out);
        assert.match(out, new RegExp(`Verdict: ❌ NOT DONE — .*${FIELD_MIGRATION.replace(/[.\/]/g, "\\$&")} drops data the brief never asked to drop \\(DROP TABLE artifact_versions\\) \\[lift with RECKON_ALLOW_DESTRUCTIVE_MIGRATION=1\\]`), out);
        assert.notEqual(r.status, 0);
        // The start list names nine places; the migration is under its own line, so the out-of-brief line does not name it.
        assert.ok(!out.includes(`edited file(s) no part of the brief names: ${FIELD_MIGRATION}`), out);
      });
    });
  }
);

test(
  "e2e: a migration the brief asked for — no hold, the footer says (named by the brief), the verdict is unchanged",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedRepo(cwd);
      const answer = writesThenFinishes(
        [{ path: "packages/server/migrations/0012_drop_quality.sql", content: "ALTER TABLE artifact_versions DROP COLUMN quality;\n" }],
        "Added the migration that drops the legacy quality column."
      );
      await withModelServer(answer, async (base) => {
        const env = childEnv(cwd, base, GATE_TASK_ENV);
        const r = await runCompanion(
          ["task", "--write", "--max-iterations", "8", "--cwd", cwd, "add a migration that drops the legacy `quality` column from artifact_versions"],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(count(out, "drops data the brief never asked to drop"), 0, out);
        assert.ok(out.includes("⚠️ destructive migration: packages/server/migrations/0012_drop_quality.sql — ALTER TABLE artifact_versions DROP COLUMN quality (named by the brief)"), out);
        assert.doesNotMatch(out, /destructive-migration|RECKON_ALLOW_DESTRUCTIVE_MIGRATION/, "no reason, no lift to name");
      });
    });
  }
);

test(
  "e2e: run 1's three edits — the two files no part of the start list names are listed, the migration is not; with no start list nothing is printed",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, "packages", "server", "src"), { recursive: true });
      fs.mkdirSync(path.join(cwd, "packages", "core", "src", "artifact"), { recursive: true });
      fs.writeFileSync(path.join(cwd, "packages", "server", "src", "publish.ts"), "export const publish = 1;\n", "utf8");
      fs.writeFileSync(path.join(cwd, "packages", "core", "src", "artifact", "paths.ts"), "export const paths = 1;\n", "utf8");
      seedRepo(cwd);
      const answer = writesThenFinishes(
        [
          { path: "packages/server/src/repo.ts", content: "export const repo = 1;\n" },
          { path: "packages/server/src/publish.ts", content: "export const publish = 2;\n" },
          { path: "packages/core/src/artifact/paths.ts", content: "export const paths = 2;\n" }
        ],
        "Implemented the review-assistant plugin."
      );
      await withModelServer(answer, async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_ALLOW_DESTRUCTIVE_MIGRATION: "1" });
        const r = await runCompanion(["task", "--write", "--max-iterations", "10", "--cwd", cwd, RUN1_START_LIST], { cwd, env, timeout: 900_000 });
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(
          out.includes("ℹ️ 2 edited file(s) no part of the brief names: packages/core/src/artifact/paths.ts, packages/server/src/publish.ts — not a defect; review these first."),
          out
        );
      });
    });
    await withTempWorkspace(async (cwd) => {
      fs.writeFileSync(path.join(cwd, "a.js"), "export const a = 1;\n", "utf8");
      fs.writeFileSync(path.join(cwd, "b.js"), "export const b = 1;\n", "utf8");
      seedRepo(cwd);
      const answer = writesThenFinishes(
        [{ path: "a.js", content: "export const a = 2;\n" }, { path: "b.js", content: "export const b = 2;\n" }, { path: "c.js", content: "export const c = 1;\n" }],
        "Done."
      );
      await withModelServer(answer, async (base) => {
        const env = childEnv(cwd, base, GATE_TASK_ENV);
        const r = await runCompanion(["task", "--write", "--max-iterations", "10", "--cwd", cwd, "update a.js and b.js"], { cwd, env, timeout: 900_000 });
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(count(out, "no part of the brief names"), 0, "two named paths are not a start list");
      });
    });
  }
);

test(
  "e2e: run 2's four repeats become one — `ungrounded-numbers` and `named-test-file` fire once across three gate loops",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      counterGate(cwd, "gate.mjs", [3, 2, 1, 0], { counter: ".gate-runs" });
      fs.mkdirSync(path.join(cwd, "tests"), { recursive: true });
      seedRepo(cwd);
      // Segment 1: the tests land in a NEW sibling of the file the brief named (the bypass), then a finish whose
      // `12 pass` no command printed. Every later segment: one scratch write (so the loop sees progress), then
      // the same summary — the field's shape, where the model repeated its summary in every segment.
      let agentCalls = 0;
      const answer = (body) => {
        const parsed = JSON.parse(body);
        if (!isAgentRequest(parsed)) return textEvents("ok");
        agentCalls += 1;
        if (agentCalls === 1) {
          return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: "tests/distress.test.js", content: "test('distress', () => {});\n" }) }]);
        }
        if (agentCalls % 2 === 1) {
          return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: `scratch-${agentCalls}.js`, content: `// attempt ${agentCalls}\n` }) }]);
        }
        return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "Added the distress-call tests; 12 pass." }) }]);
      };
      await withModelServer(answer, async (base) => {
        const env = childEnv(cwd, base, GATE_TASK_ENV);
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate.mjs", "--max-iterations", "12", "--cwd", cwd, NAMED_BRIEF],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        assert.equal(runs, 4, `expected 4 gate runs (initial + 3 loops), got ${runs}; out=\n${out}`);
        assert.match(out, /passed after 3 fix loop\(s\)/, "the gate went green on the fourth run");
        const numbers = count(out, "finish() held — 1 measured value(s) in the summary appear in no command this run ran.");
        const named = count(out, "finish() held — the brief asks for the tests in tests/crew.test.js; fold them in there.");
        assert.equal(numbers, 1, `ungrounded-numbers must fire once for the RUN, not once per segment (fired ${numbers}×); out=\n${out}`);
        assert.equal(named, 1, `named-test-file must fire once for the RUN, not once per segment (fired ${named}×); out=\n${out}`);
        const broad = count(out, "finish() held — run a BROAD regression check over the edited module(s) first.");
        assert.ok(broad <= 1, `broad-regression fired ${broad}× — once per run at most`);
      });
    });
  }
);

test(
  "e2e: the gate's `ℹ pass 8` on the previous segment grounds the next segment's `8 pass` — no hold, and the footer traces it",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      // The acceptance step is green from the start and prints node:test's summary; the unit step is red once.
      counterGate(cwd, "gate-acc.mjs", [0], { counter: ".gate-acc-runs" });
      counterGate(cwd, "gate-unit.mjs", [1, 0], { counter: ".gate-unit-runs" });
      seedRepo(cwd);
      let agentCalls = 0;
      const answer = (body) => {
        const parsed = JSON.parse(body);
        if (!isAgentRequest(parsed)) return textEvents("ok");
        agentCalls += 1;
        const loop = inGateLoop(body);
        if (agentCalls % 2 === 1) {
          return toolEvents([{ name: "write_file", arguments: JSON.stringify({ path: loop ? `fix-${agentCalls}.js` : "digest.js", content: `export const v = ${agentCalls};\n` }) }]);
        }
        // Segment 1 finishes with no number in it; the gate-loop segment quotes the acceptance step's count,
        // exactly as the field's model did after reading the continue prompt.
        const summary = loop ? "Fixed the unit step; the acceptance suite: 8 pass." : "Wired the digest.";
        return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary }) }]);
      };
      await withModelServer(answer, async (base) => {
        const env = childEnv(cwd, base, GATE_TASK_ENV);
        const r = await runCompanion(
          ["task", "--write", "--until-all", "acceptance=node gate-acc.mjs", "--until-all", "unit=node gate-unit.mjs", "--max-iterations", "12", "--cwd", cwd, "implement the review-assistant digest"],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const out = `${r.stdout}\n${r.stderr}`;
        const unitRuns = Number(fs.readFileSync(path.join(cwd, ".gate-unit-runs"), "utf8"));
        assert.equal(unitRuns, 2, `expected 2 unit-step runs (red, then green), got ${unitRuns}; out=\n${out}`);
        assert.equal(
          count(out, "finish() held — 1 measured value(s) in the summary appear in no command this run ran."),
          0,
          `the gate printed the 8 on the previous segment — holding on it is the false accusation; out=\n${out}`
        );
        assert.match(out, /Reported numbers: 1\/1 measured value\(s\) traced to a command this run ran\./, "the footer traces the 8 to the gate step");
      });
    });
  }
);
