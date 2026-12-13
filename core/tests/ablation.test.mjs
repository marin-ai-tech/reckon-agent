// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (Boris Cherny interview): "you delete the entire system prompt and then you bring it back line by
// line to figure out what is the impact of each individual line… an ablation essentially is an eval where you
// delete things to figure out the impact." Claude Code ships `CLAUDE_CODE_SIMPLE=1` for exactly this, and the
// reported finding is that the model is slightly MORE intelligent without the prompts.
//
// Measured against this engine that is an indictment, not an idea: a field run injects ≈6198 tokens of
// directive into its prefix, and no part of it had ever been tested by removal — because there was no way to
// remove it. v3.66.0 counted the holds and said outright that nothing yet acts on the counts; counting is the
// weaker half, since a directive that fires often can still be worthless. This is the missing switch.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveAblation, isAblated, ablatePreamble, ablationNote, ablationSummary, ABLATION_GROUPS } from "../scripts/lib/ablation.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

test("resolveAblation: named groups, the two aliases, and an unset flag", () => {
  assert.deepEqual(ablationSummary(resolveAblation({})), { ablated: [], unknown: [], active: false });
  assert.deepEqual(ablationSummary(resolveAblation({ RECKON_ABLATE: "  " })).ablated, []);

  assert.deepEqual(ablationSummary(resolveAblation({ RECKON_ABLATE: "rules,method" })).ablated, ["method", "rules"]);
  assert.deepEqual(ablationSummary(resolveAblation({ RECKON_ABLATE: "RULES  method" })).ablated, ["method", "rules"], "case and spaces");
  assert.deepEqual(ablationSummary(resolveAblation({ RECKON_ABLATE: "all" })).ablated, Object.keys(ABLATION_GROUPS).sort());
  assert.equal(resolveAblation({ RECKON_ABLATE: "prompts" }).groups.has("rules"), true);

  assert.equal(isAblated(resolveAblation({ RECKON_ABLATE: "rules" }), "rules"), true);
  assert.equal(isAblated(resolveAblation({ RECKON_ABLATE: "rules" }), "method"), false);
  assert.equal(isAblated(undefined, "rules"), false);
});

test("a typo is REPORTED, because a silent no-op would read as evidence about the directive", () => {
  const a = resolveAblation({ RECKON_ABLATE: "rulez,method" });
  assert.deepEqual(a.unknown, ["rulez"]);
  assert.deepEqual([...a.groups], ["method"], "the valid half still applies");
  assert.match(ablationNote(a), /unknown group\(s\) rulez/);
  assert.match(ablationNote(a), /Valid: rules, method/, "and it says what would have worked");
});

test("`holds` is answered honestly rather than silently accepted", () => {
  // The eighteen finish holds are NOT ablatable by this flag: each site is heldFinish(...) plus its own
  // tool-result push and `continue`, and the guards are not uniform. An instrument that reported removing
  // something it did not remove would manufacture the exact false measurement it exists to prevent.
  const a = resolveAblation({ RECKON_ABLATE: "holds" });
  assert.deepEqual([...a.groups], [], "nothing is removed");
  assert.deepEqual(a.unsupported, ["holds"]);
  assert.match(ablationNote(a), /cannot be ablated by a flag yet/);
  assert.match(ablationNote(a), /Nothing was removed for "holds"/);
  assert.equal(ablationSummary(a).active, false, "and the provenance record does not claim an ablation happened");
  // `all` must not quietly include it either.
  assert.equal(resolveAblation({ RECKON_ABLATE: "all" }).groups.has("holds"), false);
});

test("an ablated run says so, loudly — its output must not be read as the product's behaviour", () => {
  assert.equal(ablationNote(resolveAblation({})), "");
  const note = ablationNote(resolveAblation({ RECKON_ABLATE: "rules,skills" }));
  assert.match(note, /ABLATION RUN/);
  assert.match(note, /2 directive group\(s\) REMOVED: rules, skills/);
  assert.match(note, /compare it against an un-ablated run/);
});

test("ablatePreamble blanks only its own group", () => {
  const a = resolveAblation({ RECKON_ABLATE: "rules" });
  assert.equal(ablatePreamble(a, "rules", "DRY. KISS. YAGNI."), "");
  assert.equal(ablatePreamble(a, "method", "TDD directive"), "TDD directive");
  assert.equal(ablatePreamble(resolveAblation({}), "rules", "kept"), "kept");
});

// ── the wiring: the text must actually leave the request ─────────────────────────────────────────

async function runWithPreambles(cwd, env) {
  const bodies = [];
  const progress = [];
  const mock = installFetchMock((url, init) => {
    bodies.push(String(init?.body ?? ""));
    return buildSseResponse([
      {
        choices: [
          { delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "done" }) } }] }, finish_reason: "tool_calls" }
        ]
      }
    ]);
  });
  const restore = [];
  for (const [k, v] of Object.entries(env)) {
    restore.push([k, process.env[k]]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "ablation",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "rename the tray title" }
      ],
      model: "deepseek-v4-pro",
      write: false,
      maxIterations: 3,
      rulesPreamble: "PROJECT RULES SENTINEL — DRY, KISS, YAGNI.",
      methodPreamble: "METHODOLOGY SENTINEL — write the failing test first.",
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, bodies, progress };
  } finally {
    mock.restore();
    for (const [k, v] of restore) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("runAgent: an ablated preamble is absent from the actual request, and the run reports the ablation", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });

    // Baseline: both sentinels reach the model.
    const base = await runWithPreambles(cwd, { RECKON_ABLATE: undefined });
    assert.ok(base.bodies.some((b) => b.includes("PROJECT RULES SENTINEL")), "the rules preamble is sent normally");
    assert.ok(base.bodies.some((b) => b.includes("METHODOLOGY SENTINEL")), "and so is the methodology one");
    assert.deepEqual(base.result.reliability.ablation, []);
    assert.equal(base.progress.some((m) => m.includes("ABLATION RUN")), false);

    // Ablated: the named group is GONE from the wire, and the other one is untouched. Asserting on the request
    // body rather than on a flag is the point — this is the class where a switch flips and the text still ships.
    const cut = await runWithPreambles(cwd, { RECKON_ABLATE: "rules" });
    assert.equal(cut.bodies.some((b) => b.includes("PROJECT RULES SENTINEL")), false, "the ablated preamble never left");
    assert.ok(cut.bodies.some((b) => b.includes("METHODOLOGY SENTINEL")), "and only the named group was removed");
    assert.deepEqual(cut.result.reliability.ablation, ["rules"], "the result records what was measured");
    assert.ok(cut.progress.some((m) => m.includes("ABLATION RUN")), "and the run says so out loud");

    // The injection meter must price what was SENT, or an ablated run reports the cost of text it never sent.
    assert.ok(
      cut.result.contextInjection.directives < base.result.contextInjection.directives,
      `ablated directives (${cut.result.contextInjection.directives}) must cost less than baseline (${base.result.contextInjection.directives})`
    );
  });
});
