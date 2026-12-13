// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (benchmark, v3.55.0) — two findings with the same shape: the engine ALREADY detected the thing, and
// the detection changed no decision.
//
//   §1  Pipeline mutation, 17 solutions and 0 catches. `selfWiredTestHints` shipped in v3.42.x from this exact
//       measurement, and the next sweep measured the same 0 — because the result was a progress line. It
//       printed, and the run reported DONE. The signal was never missing; the decision was.
//   §5  A run reported the guard was "already in place before this run" while applying three edits itself. The
//       render-time contradiction note caught it — and fixed the symptom. Nobody asked the model to restate it
//       while restating was still free.
//
// Both are now one-shot finish holds. One-shot because the work already exists: the missing test case is one
// edit away and a rewritten sentence costs nothing, so a run that declines still ends.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { auditSelfWiredTests, selfWiredHoldMessage } from "../scripts/lib/test-wiring-scan.mjs";
import { summaryUnderstatesEdits } from "../scripts/lib/render.mjs";
import { runAgent, runCreatedFiles, runTouchedFiles } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const isTestFile = (f) => /\.test\.js$/.test(String(f));

function fakeTree(files) {
  return {
    readFileSync(p) {
      const rel = String(p).replace(/\\/g, "/").replace(/^ws\//, "");
      if (files[rel] == null) throw new Error(`ENOENT ${rel}`);
      return files[rel];
    },
    readdirSync(p) {
      const dir = String(p).replace(/\\/g, "/").replace(/^ws\/?/, "");
      return Object.keys(files)
        .filter((f) => f.split("/").slice(0, -1).join("/") === dir)
        .map((f) => f.split("/").pop());
    }
  };
}

const SIBLINGS = {
  "tests/a.test.js": "test(1, () => { tick_station(world); })",
  "tests/b.test.js": "test(2, () => { tick_station(world); })"
};
const SOURCE = { "src/crew.js": "export class CrewDistressSystem { update(w) {} }" };

// ── §1: self-wired tests ──────────────────────────────────────────────────────────────────────────

test("a new test that builds its own wiring is found, with the entry point it skipped", () => {
  const files = {
    ...SIBLINGS,
    ...SOURCE,
    "tests/crew.test.js": 'import { CrewDistressSystem } from "../src/crew.js";\ntest(3, () => { const s = new CrewDistressSystem(); s.update(world); })'
  };
  const hints = auditSelfWiredTests({
    workspaceRoot: "ws",
    createdFiles: ["tests/crew.test.js"],
    changedFiles: ["tests/crew.test.js", "src/crew.js"],
    isTestFile,
    fsImpl: fakeTree(files)
  });
  assert.deepEqual(hints, [{ file: "tests/crew.test.js", symbols: ["CrewDistressSystem"], entryPoints: ["tick_station"] }]);
  const hold = selfWiredHoldMessage(hints);
  assert.match(hold, /finish refused \(one-time check\)/);
  assert.match(hold, /constructs `CrewDistressSystem` directly and never calls `tick_station\(\)`/);
  assert.match(hold, /stays green even when the system is disconnected from the real pipeline/);
  assert.match(hold, /across 17 solutions of two benchmark tasks/, "the claim is measured, and says so");
  assert.match(hold, /If this project genuinely has no such entry point/, "honest disagreement stays available");
});

test("a test that DOES drive the entry point is not a finding", () => {
  const files = {
    ...SIBLINGS,
    ...SOURCE,
    "tests/crew.test.js": 'import { CrewDistressSystem } from "../src/crew.js";\ntest(3, () => { register(new CrewDistressSystem()); tick_station(world); })'
  };
  assert.deepEqual(
    auditSelfWiredTests({
      workspaceRoot: "ws",
      createdFiles: ["tests/crew.test.js"],
      changedFiles: ["tests/crew.test.js", "src/crew.js"],
      isTestFile,
      fsImpl: fakeTree(files)
    }),
    []
  );
  assert.equal(selfWiredHoldMessage([]), null);
});

test("no learnable convention means UNDECIDABLE, not a finding", () => {
  // One sibling witness is not a convention, and a project with no sibling tests at all has none either.
  const oneSibling = {
    "tests/a.test.js": "test(1, () => { tick_station(world); })",
    ...SOURCE,
    "tests/crew.test.js": "test(3, () => { const s = new CrewDistressSystem(); })"
  };
  assert.deepEqual(
    auditSelfWiredTests({ workspaceRoot: "ws", createdFiles: ["tests/crew.test.js"], changedFiles: ["tests/crew.test.js", "src/crew.js"], isTestFile, fsImpl: fakeTree(oneSibling) }),
    []
  );
  // And a run that changed no source has no feature symbols to hold anything to.
  assert.deepEqual(
    auditSelfWiredTests({ workspaceRoot: "ws", createdFiles: ["tests/crew.test.js"], changedFiles: ["tests/crew.test.js"], isTestFile, fsImpl: fakeTree({ ...SIBLINGS, "tests/crew.test.js": "test(3, () => {})" }) }),
    []
  );
  // Nothing created, nothing to audit; and an unreadable tree is silence, not a throw.
  assert.deepEqual(auditSelfWiredTests({ workspaceRoot: "ws", createdFiles: [], changedFiles: [], isTestFile }), []);
  assert.deepEqual(auditSelfWiredTests({}), []);
});

test("runAgent: the first finish is refused when the new test tests its own wiring", async () => {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    // The run touches SOURCE as well as adding the test — which is the shape the audit is for. A test-only run
    // has no new feature symbol to hold anything to, and the audit stays silent by design.
    const step = [
      { name: "write_file", arguments: JSON.stringify({ path: "src/crew.js", content: "export class CrewDistressSystem { update(w) { this.alerted = true; } }\n" }) },
      {
        name: "write_file",
        arguments: JSON.stringify({
          path: "tests/crew.test.js",
          content: 'import { CrewDistressSystem } from "../src/crew.js";\ntest(3, () => { const s = new CrewDistressSystem(); s.update(world); });\n'
        })
      }
    ][index];
    if (step) {
      return buildSseResponse([
        {
          choices: [
            { delta: { tool_calls: [{ index: 0, id: `w${index}`, type: "function", function: step }] }, finish_reason: "tool_calls" }
          ]
        }
      ]);
    }
    return buildSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: `f${index}`, type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "Added a test for the crew system." }) } }
              ]
            },
            finish_reason: "tool_calls"
          }
        ]
      }
    ]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      fs.mkdirSync(path.join(cwd, "tests"), { recursive: true });
      fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
      for (const [rel, body] of Object.entries({ ...SIBLINGS, ...SOURCE })) {
        fs.writeFileSync(path.join(cwd, rel), body, "utf8");
      }
      const result = await runAgent({
        workspaceRoot: cwd,
        jobId: "task-selfwired",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "rename the tray title" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 8
      });
      assert.ok(bodies.some((b) => b.includes("builds its OWN wiring")), "the first finish must be refused");
      assert.ok(bodies.some((b) => b.includes("tick_station")), "and the refusal names the entry point it skipped");
      assert.equal(result.finished, true, "one-shot: the second finish is accepted, so a run can never stall here");
    });
  } finally {
    mock.restore();
  }
});

// ── §1b: the same hold, in the segment that actually calls finish ─────────────────────────────────
//
// FEEDBACK (benchmark sweep 3.60.0). The hold above passes and has passed since v3.55.0, and in the field the
// hold never fired once — while the companion's post-run audit, the same function on the same tree, flagged
// server-py/test_crewdistress.py in the same run. The difference was never the audit. A hard task runs out of
// budget and CONTINUES (r3: an initial segment plus three), `ctx.createdFiles` is built fresh per runAgent call,
// and finish lands in the last segment — where nothing was created, so the guard short-circuited before the
// audit ran. The test above could not see this because it drives ONE segment, which is the only shape where the
// per-segment set and the run's set are the same set.
//
// The class is not one hold: every finish-time question of the form "what did this run create/change" was asked
// of the segment rather than of the run. So the fix is a carried set plus two accessors, and this test drives
// the boundary the deployment actually has.

// A continuation as the companion builds one: a fresh runAgent over the same tree, seeded with the chain
// evidence of the segments before it, whose model writes NOTHING and goes straight to finish.
async function runContinuation(cwd, { chainCreatedFiles, chainTouchedFiles }) {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    return buildSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: `f${index}`, type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "Continued and completed the crew system work." }) } }
              ]
            },
            finish_reason: "tool_calls"
          }
        ]
      }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "task-selfwired-cont",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: "rename the tray title" }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 8,
      resume: true,
      chainEditsApplied: 2,
      chainCreatedFiles,
      chainTouchedFiles
    });
    return { result, bodies };
  } finally {
    mock.restore();
  }
}

const SELF_WIRED_TEST =
  'import { CrewDistressSystem } from "../src/crew.js";\ntest(3, () => { const s = new CrewDistressSystem(); s.update(world); });\n';

function seedTree(cwd) {
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "tests"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  for (const [rel, body] of Object.entries({ ...SIBLINGS, ...SOURCE })) {
    fs.writeFileSync(path.join(cwd, rel), body, "utf8");
  }
  // What the EARLIER segment wrote and this one inherits: on disk, absent from this segment's own sets.
  fs.writeFileSync(path.join(cwd, "tests/crew.test.js"), SELF_WIRED_TEST, "utf8");
}

test("runAgent: the hold still fires in a continuation, where THIS segment created nothing", async () => {
  await withTempWorkspace(async (cwd) => {
    seedTree(cwd);
    const { result, bodies } = await runContinuation(cwd, {
      chainCreatedFiles: ["tests/crew.test.js"],
      chainTouchedFiles: ["tests/crew.test.js", "src/crew.js"]
    });
    assert.ok(
      bodies.some((b) => b.includes("builds its OWN wiring")),
      "the finish that ENDS the run is the one that has to be held — and it is the one in the last segment"
    );
    assert.ok(bodies.some((b) => b.includes("tick_station")), "and it still names the entry point that was skipped");
    assert.equal(result.finished, true, "one-shot across the boundary too: the second finish is accepted");
    // The carry is scoped to the questions that are about the run. It must NOT leak into this segment's own
    // accounting, because scratch cleanup deletes what THIS segment created — reaching back would delete a
    // file the run is delivering.
    assert.deepEqual(result.createdFiles, [], "the segment's own created set stays the segment's");
  });
});

test("without the chain evidence the same continuation is silent — which is the defect this pins", async () => {
  await withTempWorkspace(async (cwd) => {
    seedTree(cwd);
    // Identical tree, identical model behaviour, chain sets not passed: this is what shipped for eight releases.
    const { result, bodies } = await runContinuation(cwd, { chainCreatedFiles: [], chainTouchedFiles: [] });
    assert.equal(
      bodies.some((b) => b.includes("builds its OWN wiring")),
      false,
      "a segment that genuinely knows of no created file cannot audit one — so the evidence has to be CARRIED, " +
        "not re-derived, and this is the assertion that fails if the carry is ever dropped again"
    );
    assert.equal(result.finished, true);
  });
});

test("the run-wide accessors union the segment with the chain, and a deletion removes the file from both", () => {
  const ctx = {
    createdFiles: new Set(["b.js"]),
    chainCreatedFiles: new Set(["a.js", "b.js"]),
    touchedFiles: new Set(["b.js"]),
    chainTouchedFiles: new Set(["a.js"])
  };
  assert.deepEqual(runCreatedFiles(ctx).sort(), ["a.js", "b.js"], "union, de-duplicated");
  assert.deepEqual(runTouchedFiles(ctx).sort(), ["a.js", "b.js"]);
  // A file the run created and then deleted is not a file the run created. Both sets have to forget it, or the
  // union resurrects it and a finish-time check audits a path that is no longer there.
  ctx.createdFiles.delete("a.js");
  ctx.chainCreatedFiles.delete("a.js");
  assert.deepEqual(runCreatedFiles(ctx), ["b.js"]);
  // And the accessors answer for a context that has neither set, since every caller is on the finish path.
  assert.deepEqual(runCreatedFiles({}), []);
  assert.deepEqual(runTouchedFiles(undefined), []);
});

// The category closer. Eight releases of this engine read `ctx.createdFiles` directly and each new reader
// re-made the same wrong assumption, because nothing anywhere said the set is per-SEGMENT — the name says
// "the files this run created", and for a single-segment run that is even true. A comment asking the next
// author to remember is a directive; this is a check. Adding a direct read now fails here and the failure
// says which accessor to use, so the question "segment or run?" gets asked once, at the point of writing.
test("every direct read of the per-segment created set is one of the three that MEANT to be per-segment", () => {
  const source = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  // A read is any mention that is not the bookkeeping that maintains the set, and not prose about it.
  const reads = source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("ctx.createdFiles"))
    .filter((line) => !line.startsWith("//") && !line.startsWith("*"))
    .filter((line) => !/ctx\.createdFiles(\?)?\.(add|delete)\(/.test(line));

  // Each of these is per-segment ON PURPOSE, and the reason is why it may not use the run-wide accessor:
  const deliberate = new Set([
    // The guard immediately before the .add — it is the bookkeeping, not a question about the run.
    "if (!existedBefore && ctx.createdFiles) {",
    // Scratch cleanup DELETES what it iterates. The chain must never be reachable from here: reaching back
    // would delete a file an earlier segment created and this run is delivering.
    "for (const rel of ctx.createdFiles ?? []) {",
    // The segment's own accounting on the way out. The companion unions it across attempts
    // (mergeRetryAccounting), so widening it here would double-count the run's scope creep against itself.
    "createdFiles: [...(ctx.createdFiles ?? [])], // scope-creep: files newly created this run (post-cleanup)"
  ]);

  const unexplained = reads.filter((line) => !deliberate.has(line));
  assert.deepEqual(
    unexplained,
    [],
    "a new direct read of ctx.createdFiles appeared. If it asks a question about the RUN — what did this task " +
      "create, author, deliver — use runCreatedFiles(ctx): the raw set is empty in every continuation, which is " +
      "precisely the run that needed the answer. If it is genuinely about THIS segment, add it above with the reason."
  );
});

// ── §5: reporting on a state the run never observed ───────────────────────────────────────────────

test("the pre-run-state predicate is the SAME one the render note uses, so they cannot drift", () => {
  const meta = { write: true, editsApplied: 3 };
  assert.equal(summaryUnderstatesEdits("The guard was already in place before this run.", meta), true);
  assert.equal(summaryUnderstatesEdits("No edits were applied.", meta), true);
  assert.equal(summaryUnderstatesEdits("The change was already applied in a previous run.", meta), true);
  // The predicate is deliberately narrow on the weak tier: "pre-existing" vocabulary counts only when the
  // summary contains NO affirmative edit language and at least three edits landed. Loose paraphrases of a
  // prior-run claim are NOT caught, and widening the regex on a guess would trade a false silence for a false
  // accusation — the note and the hold share this limit precisely because they share the predicate.
  assert.equal(summaryUnderstatesEdits("A previous run had already fixed this.", meta), false);
  // A truthful report of the same run is not a claim about the past.
  assert.equal(summaryUnderstatesEdits("I added the guard in ui_thread.py and ran the suite.", meta), false);
  // Zero edits makes the "nothing changed" report honest, so nothing fires.
  assert.equal(summaryUnderstatesEdits("No edits were applied.", { write: true, editsApplied: 0 }), false);
});

test("runAgent: a finish claiming the work pre-existed is refused once, then accepted", async () => {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index === 0) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "w", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "guard.txt", content: "on\n" }) } }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    return buildSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: `f${index}`,
                  type: "function",
                  function: { name: "finish", arguments: JSON.stringify({ summary: "The guard was already in place before this run; no changes were needed." }) }
                }
              ]
            },
            finish_reason: "tool_calls"
          }
        ]
      }
    ]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      const result = await runAgent({
        workspaceRoot: cwd,
        jobId: "task-prerun",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "rename the tray title" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 8
      });
      const held = bodies.find((b) => b.includes("You did not observe the state of this repository"));
      assert.ok(held, "a claim about the pre-edit state must be put back once");
      assert.match(held, /THIS run applied 1 edit\(s\)/, "and the refusal states the contradiction as a number");
      assert.match(held, /check out the original and run the check/, "with the one way the claim COULD be proven");
      assert.equal(result.finished, true, "one-shot — restating is free, stalling is not");
    });
  } finally {
    mock.restore();
  }
});

test("runAgent: an honest summary of the same edits is never held", async () => {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index === 0) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "w", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "guard.txt", content: "on\n" }) } }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    return buildSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: `f${index}`, type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "I created guard.txt with the flag enabled." }) } }
              ]
            },
            finish_reason: "tool_calls"
          }
        ]
      }
    ]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      await runAgent({
        workspaceRoot: cwd,
        jobId: "task-honest",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "rename the tray title" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 6
      });
      assert.ok(!bodies.some((b) => b.includes("You did not observe the state of this repository")));
    });
  } finally {
    mock.restore();
  }
});
