// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.176.0 (field, project A phase 3 — feedback §4.1): a card said «Доработать publish.ts» in one sentence and «НЕ менять
// publish.ts, paths.ts, …» in the next; the engine read only the prohibition, refused the run its own deliverable and told
// the model to "solve the task WITHOUT touching it". A path the brief forbids AND targets is CONTESTED now: it stays
// protected (the engine does not settle a self-contradicting brief on a guess), the refusal is a question, the run records
// it, and an operator's `ALLOW-PATH:` steer lifts it. `--forbidden` / RECKON_FORBIDDEN_PATHS is the machine channel — never
// lifted by prose, never contested.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runAgent } from "../scripts/lib/agent.mjs";
import { appendSteering } from "../scripts/lib/inbox.mjs";
import {
  contestedPaths,
  extractTargetedPaths,
  isContestedSource,
  resolveProtectedPatterns,
  resolveProtectedPatternsDetailed
} from "../scripts/lib/protected-paths.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

// The card, in the shape of the field's run 2.
const CARD = "Доработать publish.ts: добавить проверку digest. НЕ менять publish.ts, paths.ts, любые файлы в tests/.";

test("contestedPaths: the card's target is named in prose, forbidden in the next sentence — publish.ts is contested, paths.ts and tests/ are not", () => {
  const rows = contestedPaths(CARD);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].path, "publish.ts");
  assert.match(rows[0].targetedBy, /Доработать publish\.ts/);
  assert.match(rows[0].forbiddenBy, /НЕ менять publish\.ts/);
  assert.equal(rows[0].liftedByBrief, false);
  const { patterns, sources } = resolveProtectedPatternsDetailed({ env: {}, taskText: CARD });
  assert.deepEqual(patterns.sort(), ["paths.ts", "publish.ts", "tests/"]);
  assert.equal(isContestedSource(sources.get("publish.ts")), true);
  assert.equal(isContestedSource(sources.get("paths.ts")), false);
  assert.equal(isContestedSource(sources.get("tests/")), false);
});

test("contestedPaths: a read is not a target — the ordinary prohibition stays ordinary", () => {
  const brief = "Read publish.ts for the digest rule. НЕ менять publish.ts.";
  assert.deepEqual(contestedPaths(brief), []);
  assert.deepEqual(extractTargetedPaths(brief), []);
  // Files listed in a relative clause that describes the workspace are inventory, not targets of the work verb.
  assert.deepEqual(extractTargetedPaths("Fix `main.js`, where `config.js` holds the flag.").map((r) => r.path), ["main.js"]);
  assert.deepEqual(extractTargetedPaths("Доработай `game.js`, в котором `assets.json` уже описывает спрайты.").map((r) => r.path), ["game.js"]);
  assert.deepEqual(extractTargetedPaths("Fix `main.js` and `config.js`.").map((r) => r.path).sort(), ["config.js", "main.js"], "without the clause both stay targets");
  const { sources } = resolveProtectedPatternsDetailed({ env: {}, taskText: brief });
  assert.equal(isContestedSource(sources.get("publish.ts")), false);
});

test("contestedPaths: a negated verb is not a target («не изменяй x.ts» names no work)", () => {
  assert.deepEqual(extractTargetedPaths("Не изменяй publish.ts."), []);
});

test("contestedPaths: the shipped backticked allowance still lifts the prohibition (v3.168.0) — and is recorded as lifted by the brief", () => {
  const brief = "Update `publish.ts` to add a digest check. Do not edit `publish.ts` or `paths.ts`.";
  const rows = contestedPaths(brief);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].liftedByBrief, true);
  assert.deepEqual(resolveProtectedPatterns({ env: {}, taskText: brief }), ["paths.ts"]);
});

test("RECKON_FORBIDDEN_PATHS: the machine list beats a deliverable the prose names, and is never contested", () => {
  const brief = "Create `publish.ts` with the digest check.";
  const env = { RECKON_FORBIDDEN_PATHS: "publish.ts" };
  assert.deepEqual(resolveProtectedPatterns({ env, taskText: brief }), ["publish.ts"]);
  assert.deepEqual(resolveProtectedPatterns({ env: {}, taskText: brief }), [], "without the list the deliverable is writable");
  const { sources } = resolveProtectedPatternsDetailed({ env, taskText: `${CARD}` });
  assert.match(sources.get("publish.ts"), /--forbidden \/ RECKON_FORBIDDEN_PATHS/);
  assert.equal(isContestedSource(sources.get("publish.ts")), false, "a machine path is never contested");
  assert.deepEqual(contestedPaths(CARD, { machine: ["publish.ts"] }), []);
});

test("RECKON_FORBIDDEN_PATHS: both channels at once — the machine path and the brief's prose path are both protected", () => {
  const env = { RECKON_FORBIDDEN_PATHS: "alpha.ts,gamma.ts" };
  const { patterns, sources } = resolveProtectedPatternsDetailed({ env, taskText: "НЕ менять beta.ts." });
  assert.deepEqual(patterns.sort(), ["alpha.ts", "beta.ts", "gamma.ts"]);
  assert.match(sources.get("alpha.ts"), /--forbidden/);
  assert.match(sources.get("beta.ts"), /^the brief: «/);
});

/** Drive a run whose model performs `calls` in order, then finishes. */
async function drive(cwd, { brief, calls, jobId = "contested-paths", steer = null, env = {} }) {
  const bodies = [];
  const progress = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    const step = calls[index];
    const fn = step ? { name: step.name, arguments: JSON.stringify(step.args) } : { name: "finish", arguments: JSON.stringify({ summary: "Done." }) };
    return buildSseResponse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }]);
  });
  try {
    if (steer) appendSteering(cwd, jobId, steer);
    const runEnv = { ...process.env, RECKON_PROTECT_PATHS: "", ...env };
    const detailed = resolveProtectedPatternsDetailed({ env: runEnv, taskText: brief });
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId,
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: brief }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 12,
      env: runEnv,
      protectedPaths: resolveProtectedPatterns({ env: runEnv, taskText: brief }),
      protectedSources: detailed.sources,
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, bodies, progress };
  } finally {
    mock.restore();
  }
}

const edit = (file) => ({ name: "write_file", args: { path: file, content: "export const x = 1;\n" } });
const refusalIn = (bodies, marker) =>
  bodies
    .flatMap((b) => {
      try {
        return JSON.parse(b).messages ?? [];
      } catch {
        return [];
      }
    })
    .map((m) => String(m?.content ?? ""))
    .find((c) => c.includes(marker));

test("runAgent: a contested path is refused with a QUESTION, not the ordinary «solve it WITHOUT touching it»; a plain prohibition keeps the ordinary refusal", async () => {
  await withTempWorkspace(async (cwd) => {
    const { bodies } = await drive(cwd, { brief: CARD, calls: [edit("publish.ts"), edit("paths.ts")] });
    const contested = refusalIn(bodies, "the brief forbids AND targets it");
    assert.ok(contested, "the contested refusal reached the model");
    assert.match(contested, /QUESTION: publish\.ts/);
    assert.match(contested, /ALLOW-PATH: publish\.ts/);
    assert.doesNotMatch(contested, /solve the task WITHOUT touching it/);
    const plain = refusalIn(bodies, "marks it OFF-LIMITS");
    assert.ok(plain, "paths.ts got the ordinary refusal");
    assert.match(plain, /Refusing to edit \\"paths\.ts\\"/);
    assert.equal(fs.existsSync(path.join(cwd, "publish.ts")), false, "the contested edit did not land");
    assert.equal(fs.existsSync(path.join(cwd, "paths.ts")), false);
  });
});

test("runAgent: an `ALLOW-PATH:` steer lifts that ONE contested path — publish.ts lands, paths.ts stays refused, the lift is recorded", async () => {
  await withTempWorkspace(async (cwd) => {
    const { result, bodies, progress } = await drive(cwd, {
      brief: CARD,
      calls: [edit("publish.ts"), edit("paths.ts")],
      steer: "Да, правь publish.ts.\nALLOW-PATH: publish.ts"
    });
    assert.equal(fs.existsSync(path.join(cwd, "publish.ts")), true, "the lifted path was written");
    assert.equal(fs.existsSync(path.join(cwd, "paths.ts")), false, "the plain prohibition still holds");
    assert.ok(refusalIn(bodies, "marks it OFF-LIMITS"), "paths.ts was refused");
    assert.deepEqual(result.liftedPaths, ["publish.ts"]);
    assert.ok(progress.some((m) => /Operator lifted the protection of publish\.ts through steer/.test(m)), progress.join("\n"));
  });
});

test("runAgent: an `ALLOW-PATH:` steer for a path that is NOT contested changes nothing — it is announced as ignored", async () => {
  await withTempWorkspace(async (cwd) => {
    const { result, progress } = await drive(cwd, {
      brief: CARD,
      calls: [edit("paths.ts")],
      steer: "ALLOW-PATH: paths.ts"
    });
    assert.equal(fs.existsSync(path.join(cwd, "paths.ts")), false, "a plain prohibition is not the operator's to lift by this line");
    assert.deepEqual(result.liftedPaths, []);
    assert.ok(progress.some((m) => /ALLOW-PATH: paths\.ts ignored/.test(m)), progress.join("\n"));
  });
});

test("runAgent: RECKON_FORBIDDEN_PATHS refuses a path the prose asks to create — the ordinary refusal names the machine list", async () => {
  await withTempWorkspace(async (cwd) => {
    const { bodies } = await drive(cwd, {
      brief: "Create `publish.ts` with the digest check.",
      calls: [edit("publish.ts")],
      env: { RECKON_FORBIDDEN_PATHS: "publish.ts" }
    });
    const refusal = refusalIn(bodies, "marks it OFF-LIMITS");
    assert.ok(refusal);
    assert.match(refusal, /--forbidden \/ RECKON_FORBIDDEN_PATHS marks it OFF-LIMITS/);
    assert.equal(fs.existsSync(path.join(cwd, "publish.ts")), false);
  });
});
