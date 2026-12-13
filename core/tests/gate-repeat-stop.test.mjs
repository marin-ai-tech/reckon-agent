// SPDX-License-Identifier: AGPL-3.0-or-later
// WHY (OpenResearch repair cap): pin failureSignature normalisation, resolveGateRepeatStop,
// and the companion's end-to-end identical-failure stop — the footer used to say only
// "no sample passed"; this names the sameness and stops paying for it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { failureSignature, resolveGateRepeatStop } from "../scripts/lib/gate.mjs";
import { buildRunVerdict } from "../scripts/lib/verdict.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";


test("failureSignature: normalises paths/durations/ids; passed → null; different test → different hash", () => {
  const a = failureSignature({
    passed: false,
    failed: {
      name: "node gate-same.mjs",
      output:
        "--- FAIL: TestUpload (0.01s)\n" +
        "    C:\\Temp\\reckon-sample-1234-0\\upload_test.go:12: expected 200, got 500\n" +
        "FAIL\texample.com/app\t0.02s\n"
    }
  });
  const b = failureSignature({
    passed: false,
    failed: {
      name: "node gate-same.mjs",
      output:
        "--- FAIL: TestUpload (0.99s)\n" +
        "    /tmp/reckon-sample-9999-1/upload_test.go:12: expected 200, got 500\n" +
        "FAIL\texample.com/app\t1.50s\n"
    }
  });
  const c = failureSignature({
    passed: false,
    failed: {
      name: "node gate-same.mjs",
      output:
        "--- FAIL: TestDownload (0.01s)\n" +
        "    upload_test.go:12: expected 200, got 500\n" +
        "FAIL\texample.com/app\t0.02s\n"
    }
  });
  assert.ok(a && b);
  assert.equal(a.hash, b.hash, "temp path + duration differences must not change the hash");
  assert.notEqual(a.hash, c.hash, "a different failing test name must change the hash");
  assert.equal(failureSignature({ passed: true, failed: null }), null);
  assert.equal(failureSignature({ passed: false, failed: null }), null);
  const d = failureSignature({
    passed: false,
    failed: {
      name: "step",
      output: "id=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee at 2026-09-17T10:00:00.000Z boom 340 ms"
    }
  });
  const e = failureSignature({
    passed: false,
    failed: {
      name: "step",
      output: "id=11111111-2222-3333-4444-555555555555 at 2026-01-01T00:00:00Z boom 12.3s"
    }
  });
  assert.equal(d.hash, e.hash);
});

// v3.173.0 (field, project A run 2): the field's Playwright gate failed identically three times and the
// repeat stop above never fired — `103 passed (5.0m)` moved the hash between cycles (≈46 minutes of loops after
// the operator had said the red spec was another change's). The v3.172.0 tests fed this function synthetic
// Go-style tails, so ONE dialect was pinned. The corpus is real runner output — captured on this machine, or the
// field's own tail, or transcribed from a reporter's documented format where the runner is not installed here,
// each row naming its source: the same failure at two wall-clock times hashes EQUAL, and a different failing test
// or count hashes DIFFERENT, per runner. A rule that over-normalises (digits without a unit) fails the second half.
const RUNNER_TAILS = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "runner-tails.jsonl");
test("failureSignature: the same failure in every runner's dialect (core/tests/fixtures/runner-tails.jsonl)", () => {
  const rows = fs.readFileSync(RUNNER_TAILS, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  assert.ok(rows.length >= 10, `expected at least 10 runners in the corpus, found ${rows.length}`);
  const sig = (name, output) => failureSignature({ passed: false, failed: { name, output } });
  for (const row of rows) {
    const same = row.same.map((t) => sig(row.runner, t));
    const a = same[0];
    assert.ok(same.length >= 2 && same.every(Boolean), `${row.runner}: every tail must yield a signature`);
    for (const b of same.slice(1)) {
      assert.equal(a.hash, b.hash, `${row.runner}: the same failure at two wall-clock times must hash EQUAL (${row.source})\n--- tail a\n${a.tail}\n--- tail b\n${b.tail}`);
    }
    const c = sig(row.runner, row.different);
    assert.notEqual(a.hash, c.hash, `${row.runner}: a different failing test or count must hash DIFFERENT — the rules are eating identity, not only clocks`);
  }
});

test("resolveGateRepeatStop: default 2, 0 disables, positive floored at 1, garbage → default", () => {
  assert.equal(resolveGateRepeatStop({}), 2);
  assert.equal(resolveGateRepeatStop({ RECKON_GATE_REPEAT_STOP: "" }), 2);
  assert.equal(resolveGateRepeatStop({ RECKON_GATE_REPEAT_STOP: "0" }), 0);
  assert.equal(resolveGateRepeatStop({ RECKON_GATE_REPEAT_STOP: "3" }), 3);
  assert.equal(resolveGateRepeatStop({ RECKON_GATE_REPEAT_STOP: "1" }), 1);
  assert.equal(resolveGateRepeatStop({ RECKON_GATE_REPEAT_STOP: "junk" }), 2);
  assert.equal(resolveGateRepeatStop({ RECKON_GATE_REPEAT_STOP: "-2" }), 2);
});

test("render/verdict: stoppedOn===repeat suffixes; no new signal code", () => {
  const text = buildTaskFooter({
    gate: {
      passed: false,
      command: "node gate.mjs",
      exitCode: 1,
      loops: 2,
      runTrail: [1, 1, 1],
      stoppedOn: "repeat",
      repeat: { runs: 3, step: "node gate.mjs", tail: "FAIL" },
      chain: [{ name: "node gate.mjs", command: "node gate.mjs", passed: false, exitCode: 1 }]
    }
  }).join("\n");
  assert.match(text, /stopped: the gate failed the same way 3× in a row despite code changes/);
  const v = buildRunVerdict({
    gate: {
      passed: false,
      command: "node gate.mjs",
      exitCode: 1,
      stoppedOn: "repeat",
      repeat: { runs: 3, step: "node gate.mjs", tail: "FAIL" }
    }
  });
  const red = v.reasons.find((r) => r.code === "gate-red");
  assert.ok(red);
  assert.match(red.text, /a setup problem rather than the code/);
  assert.equal(v.reasons.filter((r) => r.code === "gate-red").length, 1);
});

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
};

function seedGateWorkspace(cwd, failSequence) {
  const seqLit = JSON.stringify(failSequence);
  const script = [
    'import fs from "node:fs";',
    'const n = Number(fs.existsSync(".gate-runs") ? fs.readFileSync(".gate-runs", "utf8") : "0");',
    'fs.writeFileSync(".gate-runs", String(n + 1));',
    `const fails = ${seqLit};`,
    "const failed = fails[Math.min(n, fails.length - 1)];",
    "console.log(`${failed} failed, 5 passed`);",
    "process.exit(1);",
    ""
  ].join("\n");
  fs.writeFileSync(path.join(cwd, "gate-counter.mjs"), script, "utf8");
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

function writeThenFinishAnswer() {
  let agentToolCalls = 0;
  return (body) => {
    const parsed = JSON.parse(body);
    if (!(Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish"))) {
      return textEvents("ok");
    }
    agentToolCalls += 1;
    if (agentToolCalls % 2 === 1) {
      // New file each time so write_file creates (not append-to-preexisting, which is refused).
      return toolEvents([
        {
          name: "write_file",
          arguments: JSON.stringify({ path: `note-${agentToolCalls}.md`, content: `attempt ${agentToolCalls}\n` })
        }
      ]);
    }
    return toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "trying to fix the gate" }) }]);
  };
}



// `format: "playwright"` prints the field's dialect (project A run 2): `1 failed`, the spec line, and a
// `103 passed (N.Nm)` summary whose clock moves between cycles — the line that hid the repeat in v3.172.1.
function seedSameFailureGate(cwd, { rotateTestName = false, format = "go" } = {}) {
  const rotateLit = rotateTestName ? "true" : "false";
  const goLines = [
    'const dur = (0.01 + (n % 7) * 0.13).toFixed(3);',
    'const rotate = ' + rotateLit + ';',
    'const name = rotate && (n % 2 === 1) ? "TestOther" : "TestUpload";',
    'console.log("--- FAIL: " + name + " (" + dur + "s)");',
    'console.log("    upload_test.go:12: expected 200, got 500");',
    'console.log("FAIL\texample.com/app\t" + dur + "s");'
  ];
  const playwrightLines = [
    'const minutes = (4.8 + (n % 5) * 0.1).toFixed(1);',
    'console.log("    Error: element(s) not found");',
    'console.log("    > 28 |     await expect(block).toBeVisible();");',
    'console.log("  1 failed");',
    'console.log("    tests\\\\e2e\\\\zz-runtime-install.spec.ts:11:3 › install under a runtime › the command for the selected runtime");',
    'console.log("  103 passed (" + minutes + "m)");'
  ];
  const script = [
    'import fs from "node:fs";',
    'const n = Number(fs.existsSync(".gate-runs") ? fs.readFileSync(".gate-runs", "utf8") : "0");',
    'fs.writeFileSync(".gate-runs", String(n + 1));',
    ...(format === "playwright" ? playwrightLines : goLines),
    'process.exit(1);',
    ''
  ].join("\n");
  fs.writeFileSync(path.join(cwd, "gate-same.mjs"), script, "utf8");
  fs.writeFileSync(path.join(cwd, "README.md"), "fixture\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

test(
  "e2e: identical gate failure 3× stops the loop (initial + two identical loops)",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedSameFailureGate(cwd);
      await withModelServer(writeThenFinishAnswer(), async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "5" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-same.mjs", "--max-iterations", "8", "--cwd", cwd, "Make the gate pass."],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(runs, 3, `expected 3 gate runs (initial + 2 loops), got ${runs}; out=\n${out}`);
        assert.match(out, /failed the same way 3× in a row/);
        assert.match(out, /stopped: the gate failed the same way/);
        assert.match(out, /a setup problem rather than the code/);
        assert.notEqual(r.status, 0);
      });
    });
  }
);

// v3.173.0 (field, project A run 2): the same stop, in the dialect the field's gate spoke. Red on
// v3.172.1 — the loop ran every cycle the budget allowed because `(5.0m)` → `(5.2m)` changed the hash.
test(
  "e2e: identical Playwright-format failure 3× stops the loop — the field's `103 passed (N.Nm)` summary",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedSameFailureGate(cwd, { format: "playwright" });
      await withModelServer(writeThenFinishAnswer(), async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "5" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-same.mjs", "--max-iterations", "8", "--cwd", cwd, "Make the gate pass."],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        const out = `${r.stdout}\n${r.stderr}`;
        assert.equal(runs, 3, `expected 3 gate runs (initial + 2 identical loops), got ${runs}; out=\n${out}`);
        assert.match(out, /failed the same way 3× in a row despite code changes/);
        assert.notEqual(r.status, 0);
      });
    });
  }
);

test(
  "e2e: RECKON_GATE_REPEAT_STOP=0 disables the stop (gate runs past 3)",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedSameFailureGate(cwd);
      await withModelServer(writeThenFinishAnswer(), async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "5", RECKON_GATE_REPEAT_STOP: "0" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-same.mjs", "--max-iterations", "8", "--cwd", cwd, "Make the gate pass."],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(runs > 3, `expected >3 gate runs when disabled, got ${runs}; out=\n${out}`);
        assert.doesNotMatch(out, /failed the same way \d+× in a row/);
      });
    });
  }
);

test(
  "e2e: different failing test on second run does not stop on repeat",
  { skip: !gitAvailable() },
  async () => {
    await withTempWorkspace(async (cwd) => {
      seedSameFailureGate(cwd, { rotateTestName: true });
      await withModelServer(writeThenFinishAnswer(), async (base) => {
        const env = childEnv(cwd, base, { ...GATE_TASK_ENV, RECKON_MAX_GATE_LOOPS: "5" });
        const r = await runCompanion(
          ["task", "--write", "--until", "node gate-same.mjs", "--max-iterations", "8", "--cwd", cwd, "Make the gate pass."],
          { cwd, env, timeout: 900_000 }
        );
        assert.equal(r.timedOut, false, "the run took longer than 900 s");
        const runs = Number(fs.readFileSync(path.join(cwd, ".gate-runs"), "utf8"));
        const out = `${r.stdout}\n${r.stderr}`;
        assert.ok(runs > 3, `expected >3 gate runs when failure moves, got ${runs}; out=\n${out}`);
        assert.doesNotMatch(out, /failed the same way \d+× in a row/);
      });
    });
  }
);

