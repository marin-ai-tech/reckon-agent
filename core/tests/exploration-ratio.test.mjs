// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (benchmark T02 collapse analysis, v3.54.0). T02 is the only task in the corpus that ever collapses,
// and the collapses are not budget exhaustion: the failing run had MORE iterations than the passing one and spent
// them reading. The numbers are the calibration, so they are the test.
//
// WHY NOTHING CAUGHT IT. `stuckWindow` aborts after ~10 iterations with no edit; the localization-budget nudge
// fires only while `editsApplied === 0`; the loop detector counts consecutive identical calls. All three measure
// something that RESETS. The failing run applied two edits across 58 iterations and reset every one of them, so a
// run at 37:1 never tripped any of them once.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  explorationRatio,
  explorationStalled,
  explorationDirective,
  resolveExplorationRatio,
  DEFAULT_EXPLORATION_RATIO,
  EXPLORATION_FLOOR,
  EXPLORATION_FLOOR_VERIFY_FIRST
} from "../scripts/lib/exploration-ratio.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

// The measured corpus, verbatim from the benchmark report.
const CORPUS = [
  { name: "3.42.1 r1", score: "6/7", reads: 8, searches: 2, edits: 14, collapsed: false },
  { name: "3.31.0", score: "6/7", reads: 3, searches: 3, edits: 36, collapsed: false },
  { name: "3.42.1 r3", score: "6/7", reads: 19, searches: 12, edits: 30, collapsed: false },
  { name: "3.42.1 r2", score: "1/7", reads: 50, searches: 24, edits: 2, collapsed: true },
  { name: "3.32.0 r3", score: "1/7", reads: 4, searches: 9, edits: 0, collapsed: true }
];

test("the guard separates the measured corpus exactly: every collapse caught, every success silent", () => {
  for (const run of CORPUS) {
    assert.equal(
      explorationStalled({ ...run, limit: DEFAULT_EXPLORATION_RATIO }),
      run.collapsed,
      `${run.name} (${run.score}) at ${explorationRatio(run).toFixed(2)}:1`
    );
  }
  // The separation is what licenses the threshold: passing runs top out at 1.03, failures start at 13.
  const worstPass = Math.max(...CORPUS.filter((r) => !r.collapsed).map(explorationRatio));
  const bestFail = Math.min(...CORPUS.filter((r) => r.collapsed).map(explorationRatio));
  assert.ok(worstPass < 1.1, `worst passing ratio ${worstPass}`);
  assert.ok(bestFail > 12, `best failing ratio ${bestFail}`);
  assert.ok(
    DEFAULT_EXPLORATION_RATIO > worstPass * 5 && DEFAULT_EXPLORATION_RATIO < bestFail,
    "the default sits far from BOTH edges — tuning it to the boundary would be fitting five points"
  );
});

test("zero edits scores, rather than dividing by zero", () => {
  assert.equal(explorationRatio({ reads: 4, searches: 9, edits: 0 }), 13);
  assert.equal(explorationRatio({ reads: 0, searches: 0, edits: 0 }), 0);
  assert.equal(explorationRatio({}), 0);
});

test("below the volume floor the ratio is noise and the guard says nothing", () => {
  // 4 reads and 1 edit is 4:1 and completely healthy — the floor is what stops the guard being a nuisance on
  // small work. Both corpus successes with few calls (r1 at 10, 3.31.0 at 6) never reach it.
  assert.equal(explorationStalled({ reads: 4, searches: 0, edits: 0, limit: 8 }), false);
  assert.equal(explorationStalled({ reads: 11, searches: 0, edits: 0, limit: 8 }), false, `floor is ${EXPLORATION_FLOOR}`);
  assert.equal(explorationStalled({ reads: 12, searches: 0, edits: 0, limit: 8 }), true, "one call over the floor, and 12:1");
  // reproduce / tdd / bugfix legitimately read and run a repro before the first source edit — a higher floor,
  // not a disabled check, exactly as stuckWindow widens for them.
  assert.equal(explorationStalled({ reads: 12, searches: 0, edits: 0, limit: 8, verifyFirst: true }), false);
  assert.equal(explorationStalled({ reads: EXPLORATION_FLOOR_VERIFY_FIRST, searches: 0, edits: 0, limit: 8, verifyFirst: true }), true);
});

test("the limit is tunable and switchable off", () => {
  assert.equal(resolveExplorationRatio({}), DEFAULT_EXPLORATION_RATIO);
  assert.equal(resolveExplorationRatio({ RECKON_EXPLORATION_RATIO: "3" }), 3);
  assert.equal(resolveExplorationRatio({ RECKON_EXPLORATION_RATIO: "0" }), 0);
  assert.equal(resolveExplorationRatio({ RECKON_EXPLORATION_RATIO: "nonsense" }), DEFAULT_EXPLORATION_RATIO);
  assert.equal(explorationStalled({ reads: 500, searches: 500, edits: 0, limit: 0 }), false, "0 disables it entirely");
});

test("the directive states the measurement and names its own exit", () => {
  const text = explorationDirective({ reads: 50, searches: 24, edits: 2, limit: 8 });
  assert.match(text, /37:1 on exploration/);
  assert.match(text, /50 file read\(s\) and 24 search\(es\) for 2 applied edit\(s\)/);
  assert.match(text, /Apply the SMALLEST edit you believe is correct NOW/);
  assert.match(text, /Range reads \(start_line\/end_line\) and code_search still return verbatim text/,
    "a constraint with no exit is how a run stalls — the way out must be in the message");
  assert.match(text, /If you genuinely cannot name a target, say so and finish/, "and honest failure stays available");
});

// ── the lock actually bites, and actually lifts ────────────────────────────────────────────────────

// "fix the bug" resolves to the `bugfix` methodology, which is verify-first — so the floor is the WIDER one, the
// same widening `stuckWindow` applies for the same reason. The first version of this test read 14 files and
// (correctly) never tripped; keeping both sides pins the widening rather than hiding it.
test("runAgent: a verify-first run is given the wider floor before anything fires", async () => {
  const bodies = [];
  const big = `${Array.from({ length: 400 }, (_, i) => `function helper_${i}() { return ${i}; }`).join("\n")}\n`;
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index < 14) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: `r${index}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `mod_${index}.js` }) } }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    return buildSseResponse([{ choices: [{ delta: { content: "read enough" }, finish_reason: "stop" }] }]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      for (let i = 0; i < 14; i += 1) fs.writeFileSync(path.join(cwd, `mod_${i}.js`), big, "utf8");
      await runAgent({
        workspaceRoot: cwd,
        jobId: "task-verify-first",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "fix the bug" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 18
      });
      assert.ok(
        !bodies.some((b) => b.includes("STOP RESEARCHING")),
        `14 reads is under the verify-first floor of ${EXPLORATION_FLOOR_VERIFY_FIRST} — reading before the first fix is the method`
      );
    });
  } finally {
    mock.restore();
  }
});

// The REAL r2 shape, which is the whole point: the run DOES apply edits, so the consecutive-streak guards keep
// resetting and never fire. Three edits interleaved with bursts of nine whole-file reads - 27 reads to 3 edits,
// 9:1 - with no burst long enough to reach the stall abort. Only a ratio can see this.
// The REAL r2 shape, which is the whole point: the run DOES apply edits, so every consecutive-streak guard
// keeps resetting and none of them ever fires. Three edits interleaved with bursts of nine whole-file reads —
// 27 reads to 3 edits, 9:1 — with no burst long enough to reach the stall abort. Only a ratio can see this.
test("runAgent: a run that edits AND floods is caught, where every streak guard resets", async () => {
  const bodies = [];
  const big = `${Array.from({ length: 400 }, (_, i) => `function helper_${i}() { return ${i}; }`).join("\n")}\n`;
  const EDIT_AT = new Set([0, 10, 20]);
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index > 30) {
      return buildSseResponse([{ choices: [{ delta: { content: "I have read enough." }, finish_reason: "stop" }] }]);
    }
    const call = EDIT_AT.has(index)
      ? { name: "write_file", arguments: JSON.stringify({ path: `out_${index}.txt`, content: "x\n" }) }
      : { name: "read_file", arguments: JSON.stringify({ path: `mod_${index}.js` }) };
    return buildSseResponse([
      {
        choices: [
          { delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: call }] }, finish_reason: "tool_calls" }
        ]
      }
    ]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      for (let i = 0; i <= 30; i += 1) fs.writeFileSync(path.join(cwd, `mod_${i}.js`), big, "utf8");
      await runAgent({
        workspaceRoot: cwd,
        jobId: "task-explore",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "rename the tray title" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 40
      });

      assert.ok(bodies.some((b) => b.includes("STOP RESEARCHING")), "a run researching at this ratio must be told");
      const last = bodies.at(-1);
      const fired = (last.match(/STOP RESEARCHING/g) ?? []).length;
      // An applied edit lifts the lock and RE-ARMS the guard, deliberately: a model that makes one token edit and
      // goes straight back to flooding should be told again. So the bound is per EPISODE (an edit opens a new
      // one), never per turn — 27 flooding turns here, and at most one directive per edit boundary.
      assert.ok(fired >= 1 && fired <= EDIT_AT.size, `fired ${fired}× across ${EDIT_AT.size} edit episodes`);
      assert.ok(fired < 5, "and nowhere near once per flooding turn");
      // The lock is what makes it a constraint rather than another sentence: later whole-file reads come back as
      // outlines, which is visible in the transcript the model is re-sent.
      assert.match(last, /definition outline|Paging guard|outline/i, "whole-file reads down-convert once locked");
    });
  } finally {
    mock.restore();
  }
});

test("runAgent: an edit-led run is never touched by the guard", async () => {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    if (index < 4) {
      return buildSseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `w${index}`,
                    type: "function",
                    function: { name: "write_file", arguments: JSON.stringify({ path: `out_${index}.txt`, content: "x\n" }) }
                  }
                ]
              },
              finish_reason: "tool_calls"
            }
          ]
        }
      ]);
    }
    return buildSseResponse([{ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }]);
  });
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
      await runAgent({
        workspaceRoot: cwd,
        jobId: "task-edits",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "write the files" }
        ],
        model: "deepseek-v4-pro",
        write: true,
        maxIterations: 8
      });
      assert.ok(!bodies.some((b) => b.includes("STOP RESEARCHING")), "a run that is changing things is not researching");
    });
  } finally {
    mock.restore();
  }
});
