// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.156.0 — THE HELD-OUT GATE (docs/completeness-proposal.md P3).
//
// The survey's third finding: an oracle the model can see gets built to, one level below where it looks.
// Every hold in this engine looks one level deeper than the last, and every one is visible, so the level below
// the newest is always open. A check the model never sees is the one mechanical answer. What has to be true,
// and is pinned here: the model sees nothing of it by default (the command is not in the prompt, not in the
// gate chain, not in a subprocess env, not fed back by a fix loop); a red result is a NOT DONE reason with no
// lift; the operator gets the output; and revealing it is the operator's explicit, recorded choice.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  resolveHiddenGate, resolveHiddenGateReveal, hiddenGateStep, summarizeHiddenGate, runHiddenGate,
  hiddenGateProgressLine, renderHiddenGateLines
} from "../scripts/lib/hidden-gate.mjs";
import { buildRunVerdict, verdictLine } from "../scripts/lib/verdict.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { sanitizeSubprocessEnv, isSecretEnvName } from "../scripts/lib/process.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const CMD = "npm run contract-tests -- --held-out";
const red = (output = "FAIL contract/put.test.js\n  expected 206, got 200\n2 failed") => ({
  passed: false,
  steps: [{ name: "held-out", command: CMD, exitCode: 1, passed: false, testsRan: 3, timedOut: false, hollow: false }],
  failed: { name: "held-out", command: CMD, timedOut: false, hollow: false, output }
});
const green = () => ({ passed: true, steps: [{ name: "held-out", command: CMD, exitCode: 0, passed: true, testsRan: 3, timedOut: false, hollow: false }], failed: null });

test("resolveHiddenGate: from the environment only, and blank is not set", () => {
  assert.equal(resolveHiddenGate({}), null);
  assert.equal(resolveHiddenGate({ RECKON_HIDDEN_GATE: "   " }), null);
  assert.deepEqual(resolveHiddenGate({ RECKON_HIDDEN_GATE: ` ${CMD} ` }), { command: CMD });
  assert.equal(resolveHiddenGateReveal({}), false);
  for (const v of ["1", "true", "YES", "on"]) assert.equal(resolveHiddenGateReveal({ RECKON_HIDDEN_GATE_REVEAL: v }), true, v);
  assert.equal(resolveHiddenGateReveal({ RECKON_HIDDEN_GATE_REVEAL: "0" }), false);
  assert.deepEqual(hiddenGateStep({ command: CMD }), { name: "held-out", command: CMD });
});

test("runHiddenGate: by default the model sees NOTHING — a red check never calls the fix loop", async () => {
  const calls = [];
  const fixLoop = async () => {
    calls.push("fixLoop");
    return true;
  };
  const summary = await runHiddenGate({ hidden: { command: CMD }, runChain: async () => red(), fixLoop, reveal: false });
  assert.deepEqual(calls, [], "the one path to the model was never taken");
  assert.equal(summary.passed, false);
  assert.equal(summary.exitCode, 1);
  assert.equal(summary.revealed, false);
  assert.equal(summary.loops, 0);
  assert.match(summary.output, /expected 206, got 200/, "the output is kept — for the operator");
  assert.equal("command" in summary, false, "the record carries the result, never the command");
  // And a check that is not configured runs nothing and judges nothing.
  assert.equal(await runHiddenGate({ hidden: null, runChain: async () => red() }), null);
});

test("runHiddenGate: revealing is the operator's choice — one loop, then the check reruns, and the record says so", async () => {
  const seen = [];
  let runs = 0;
  const summary = await runHiddenGate({
    hidden: { command: CMD },
    reveal: true,
    runChain: async () => (runs++ === 0 ? red() : green()),
    fixLoop: async (output) => {
      seen.push(output);
      return true;
    }
  });
  assert.equal(seen.length, 1, "exactly one loop");
  assert.match(seen[0], /expected 206, got 200/, "and it is the failing output that was shown");
  assert.equal(runs, 2, "the check reran after the loop made progress");
  assert.deepEqual([summary.passed, summary.revealed, summary.loops], [true, true, 1]);

  // A loop that changed nothing on disk does not earn a rerun — the record keeps the red result.
  let runs2 = 0;
  const still = await runHiddenGate({ hidden: { command: CMD }, reveal: true, runChain: async () => (runs2++, red()), fixLoop: async () => false });
  assert.equal(runs2, 1);
  assert.deepEqual([still.passed, still.revealed, still.loops], [false, true, 1]);
});

test("summarizeHiddenGate: the tail is bounded, and timeouts and hollow greens are named for what they are", () => {
  const long = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join("\n");
  const s = summarizeHiddenGate(red(long));
  assert.equal(s.output.split("\n").length, 30);
  assert.match(s.output, /line 80$/);
  const t = summarizeHiddenGate({ passed: false, steps: [{ name: "held-out", exitCode: 1, timedOut: true }], failed: { timedOut: true, output: "[timed out]" } });
  assert.equal(t.timedOut, true);
  assert.match(hiddenGateProgressLine(t), /timed out/);
  const h = summarizeHiddenGate({ passed: false, steps: [{ name: "held-out", exitCode: 0, hollow: true, testsRan: 0 }], failed: { hollow: true, output: "0 tests" } });
  assert.equal(h.hollow, true);
  assert.match(hiddenGateProgressLine(h), /0 tests/);
  assert.match(hiddenGateProgressLine(summarizeHiddenGate(green())), /GREEN — a check the model never saw passed/);
});

test("buildRunVerdict: a red held-out check is NOT DONE with no lift flag; green adds nothing", () => {
  const redVerdict = buildRunVerdict({ write: true, hiddenGate: summarizeHiddenGate(red()) });
  assert.equal(redVerdict.done, false);
  const reason = redVerdict.reasons.find((r) => r.code === "held-out-red");
  assert.ok(reason, "the reason is named");
  assert.equal(reason.flag, undefined, "no lift: an operator who wants the run accepted unsets the gate");
  assert.match(reason.text, /the model never saw/);
  assert.match(buildRunVerdict({ write: true, hiddenGate: summarizeHiddenGate(red(), { revealed: true, loops: 1 }) }).reasons[0].text, /until it was revealed for one loop/);
  assert.equal(buildRunVerdict({ write: true, hiddenGate: summarizeHiddenGate(green()) }).done, true);
  assert.equal(buildRunVerdict({ write: true, hiddenGate: null }).done, true);
});

test("verdictLine + footer: the result is printed, the command never is, and a green held-out check is objective proof", () => {
  const g = summarizeHiddenGate(green());
  const doneLine = verdictLine(buildRunVerdict({ write: true, hiddenGate: g }), { gate: null, hiddenGate: g });
  assert.match(doneLine, /Held-out check: ✅ GREEN \(never shown to the model\)/);
  assert.doesNotMatch(doneLine, /Nothing objective proves this run/, "a green check the model never saw is the most objective proof there is");
  assert.doesNotMatch(doneLine, /contract-tests/, "the command is not in the line");

  const r = summarizeHiddenGate(red());
  const footer = [].concat(buildTaskFooter({ write: true, verdict: buildRunVerdict({ write: true, hiddenGate: r }), gate: null, hiddenGate: r })).join("\n");
  assert.match(footer, /Verdict: ❌ NOT DONE — the held-out check is RED \(exit 1\)/);
  assert.match(footer, /⚠️ Held-out check \(never shown to the model\): RED \(exit 1\)/);
  assert.match(footer, /expected 206, got 200/, "the operator gets the tail");
  assert.doesNotMatch(footer, /contract-tests/, "and never the command");
  assert.deepEqual(renderHiddenGateLines(null), []);
  const revealed = [].concat(buildTaskFooter({ write: true, verdict: buildRunVerdict({ write: true, hiddenGate: summarizeHiddenGate(green(), { revealed: true }) }), hiddenGate: summarizeHiddenGate(green(), { revealed: true }) })).join("\n");
  assert.match(revealed, /except for the one revealed loop/, "a held-out check that was shown says so");
});

test("process.mjs: the command is stripped from every subprocess env, keep-list or not", () => {
  const env = { PATH: "/bin", RECKON_HIDDEN_GATE: CMD, RECKON_HIDDEN_GATE_REVEAL: "1", BUILD_MODE: "x" };
  const clean = sanitizeSubprocessEnv(env);
  assert.equal(clean.RECKON_HIDDEN_GATE, undefined);
  assert.equal(clean.RECKON_HIDDEN_GATE_REVEAL, undefined);
  assert.equal(clean.BUILD_MODE, "x");
  const kept = sanitizeSubprocessEnv(env, new Set(["RECKON_HIDDEN_GATE"]));
  assert.equal(kept.RECKON_HIDDEN_GATE, undefined, "a keep-list cannot reopen the hole");
});

// v3.159.1 (harness, a security finding): on Windows the environment is case-insensitive and Node reads the
// gate whatever case it was set in — so the gate ARMED for `reckon_hidden_gate` while the strip looked for the
// canonical spelling, and a real child printed the command. The harness's table A, pinned row by row, plus the
// key's own row: a keep-list naming `reckon_api_key` used to reopen the plugin's credential.
test("process.mjs: the strip is by CANONICAL name — every spelling the OS accepts is stripped, keep-list or not", () => {
  for (const spelling of ["RECKON_HIDDEN_GATE", "Reckon_Hidden_Gate", "reckon_hidden_gate"]) {
    const env = { PATH: "/bin", [spelling]: CMD, [`${spelling}_REVEAL`]: "1" };
    const clean = sanitizeSubprocessEnv(env);
    assert.equal(clean[spelling], undefined, `${spelling} stripped`);
    assert.equal(clean[`${spelling}_REVEAL`], undefined, `${spelling}_REVEAL stripped`);
    const kept = sanitizeSubprocessEnv(env, new Set([spelling]));
    assert.equal(kept[spelling], undefined, `a keep-list naming ${spelling} cannot reopen it`);
  }
  for (const spelling of ["RECKON_API_KEY", "reckon_api_key"]) {
    const env = { PATH: "/bin", [spelling]: "sk-live" };
    assert.equal(sanitizeSubprocessEnv(env)[spelling], undefined, `${spelling} stripped`);
    assert.equal(sanitizeSubprocessEnv(env, new Set([spelling]))[spelling], undefined, `the keep-list cannot reopen ${spelling}`);
  }
  // The keep-list itself is canonical too, in BOTH directions: an operator keeping MY_BUILD_TOKEN on a machine
  // that spells it my_build_token keeps it — and one who typed the keep-list in lowercase keeps the canonical
  // variable. (The first row alone could not tell "canonicalised" from "as typed"; calibration said so.)
  assert.equal(sanitizeSubprocessEnv({ my_build_token: "t" }, new Set(["MY_BUILD_TOKEN"])).my_build_token, "t");
  assert.equal(sanitizeSubprocessEnv({ MY_BUILD_TOKEN: "t" }, new Set(["my_build_token"])).MY_BUILD_TOKEN, "t");
  // …and the gate has the second line the keys have: it is secret-shaped now, so even a strip that missed
  // the canonical set would drop it.
  assert.equal(isSecretEnvName("RECKON_HIDDEN_GATE"), true);
  assert.equal(isSecretEnvName("reckon_hidden_gate_reveal"), true);
});

// The end-to-end form of the same invariant: the model's own run_command asks the environment for the gate
// and gets nothing, and no request that reached the model carried the command.
test("runAgent: a run_command that asks the environment for the held-out gate sees nothing, and no prompt carried it", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "a.js"), "export const a = 1;\n", "utf8");
    const bodies = [];
    const toolResults = [];
    const calls = [
      { name: "run_command", args: { command: "node -e \"console.log('gate=' + (process.env.RECKON_HIDDEN_GATE || 'unset'))\"" } },
      { name: "edit_file", args: { path: "a.js", old_string: "export const a = 1;", new_string: "export const a = 2;" } }
    ];
    const mock = installFetchMock((url, init, index) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      try {
        for (const m of JSON.parse(body).messages ?? []) if (m.role === "tool") toolResults.push(String(m.content ?? ""));
      } catch {
        // not JSON — nothing to collect
      }
      const step = calls[index];
      const fn = step ? { name: step.name, arguments: JSON.stringify(step.args) } : { name: "finish", arguments: JSON.stringify({ summary: "Done." }) };
      return buildSseResponse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }]);
    });
    try {
      await runAgent({
        workspaceRoot: cwd,
        jobId: "hidden-gate",
        initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "bump a" }],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 8,
        env: { ...process.env, RECKON_HIDDEN_GATE: CMD, RECKON_HIDDEN_GATE_REVEAL: "1" }
      });
    } finally {
      mock.restore();
    }
    // The child has to PRINT the sentinel: a crashed spawn has empty output, and empty output does not include
    // a secret either — the harness's own first spelling of this row (`!includes(secret)`) passed on a dead
    // child for one run. A sealed gate and a dead child must never read the same.
    assert.ok(toolResults.some((t) => t.includes("gate=unset")), `the subprocess saw no gate — tool results: ${JSON.stringify(toolResults.slice(0, 3))}`);
    assert.ok(!bodies.some((b) => b.includes("contract-tests")), "no request to the model carried the command");
  });
});

// The wiring, pinned on the source the way anchor-authority pins its seam: the companion resolves the gate from
// the ENVIRONMENT (never from the request the prompt was built from), runs it after the visible gate, feeds it
// to the verdict, carries it to both report sites — and the agent and the prompt builders never name it.
test("the seam: env-only, after the visible gate, into the verdict and both report sites; unknown to the agent", () => {
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.match(companion, /const hidden = resolveHiddenGate\(runEnv\);/, "resolved from the environment");
  // v3.188.0: per-run worktree profiles preserve the operator environment; hidden checks stay outside argv/prompts.
  assert.match(companion, /const baseEnv = request\.env \?\? process\.env;/);
  assert.doesNotMatch(companion, /request\.hiddenGate|request\.gateChain[^\n]*hidden/i, "never from the request");
  assert.ok(companion.indexOf("let gate = null;") < companion.indexOf("let hiddenGate = null;"), "after the visible gate");
  assert.ok(companion.indexOf("let hiddenGate = null;") < companion.indexOf("const verdictSignals = {"), "before the verdict");
  assert.match(companion, /const verdictSignals = \{[\s\S]{0,200}hiddenGate,/, "a verdict signal");
  assert.equal((companion.match(/^\s+hiddenGate,$/gm) ?? []).length, 3, "the signal and both report sites");
  const agent = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(agent, /HIDDEN_GATE/, "the agent loop never names it — there is nothing for a prompt to quote");
  const prompts = fs.readdirSync(new URL("../prompts", import.meta.url), { recursive: true })
    .filter((f) => String(f).endsWith(".md"))
    .map((f) => fs.readFileSync(new URL(`../prompts/${f}`, import.meta.url), "utf8"));
  assert.ok(prompts.every((p) => !p.includes("HIDDEN_GATE")), "no directive describes it to the model");
});
