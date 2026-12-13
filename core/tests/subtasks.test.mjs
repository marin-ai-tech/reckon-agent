// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolveSubtasks, parseSlices, buildSlicePrompt, runBoomerang } from "../scripts/lib/subtasks.mjs";

test("resolveSubtasks: default off, env override, clamped to 0..6", () => {
  assert.equal(resolveSubtasks({}), 0, "default off");
  assert.equal(resolveSubtasks({ RECKON_SUBTASKS: "3" }), 3);
  assert.equal(resolveSubtasks({ RECKON_SUBTASKS: "-2" }), 0, "floored at 0");
  assert.equal(resolveSubtasks({ RECKON_SUBTASKS: "99" }), 6, "capped at 6");
  assert.equal(resolveSubtasks({ RECKON_SUBTASKS: "x" }), 0, "garbage -> off");
});

test("parseSlices: tolerant numbered/bulleted parsing, ignores noise, caps", () => {
  const text = [
    "Here is the decomposition:",
    "1. Add the parser module",
    "2) Wire it into the CLI",
    "- Cover edge cases with tests",
    "",
    "* A fourth thing"
  ].join("\n");
  assert.deepEqual(parseSlices(text), [
    "Add the parser module",
    "Wire it into the CLI",
    "Cover edge cases with tests",
    "A fourth thing"
  ]);
  assert.equal(parseSlices("no list here\njust prose").length, 0);
  assert.equal(parseSlices("1. a\n2. b\n3. c", 2).length, 2, "respects max");
});

test("buildSlicePrompt: carries the goal, prior summaries, and the summary contract", () => {
  const p = buildSlicePrompt("Wire the parser into the CLI", 1, 3, ["Added parser.mjs with parse()"], "Build a CLI parser");
  assert.match(p, /Overall task \(context\): Build a CLI parser/);
  assert.match(p, /sub-task 2 of 3/);
  assert.match(p, /Wire the parser into the CLI/);
  assert.match(p, /Earlier sub-tasks are already DONE/);
  assert.match(p, /Added parser\.mjs with parse\(\)/);
  assert.match(p, /finish summary MUST be 1-2 sentences/);
  // first slice has no prior-summaries block
  assert.doesNotMatch(buildSlicePrompt("Add parser", 0, 3, []), /Earlier sub-tasks are already DONE/);
});

test("runBoomerang: runs slices sequentially, feeds each summary forward, survives a failure", async () => {
  const seenPrior = [];
  const { results, summaries } = await runBoomerang({
    slices: ["A", "B", "C"],
    runSlice: async (goal, i, prior) => {
      seenPrior.push([...prior]);
      if (i === 1) throw new Error("slice B blew up");
      return { summary: `did ${goal}` };
    }
  });
  assert.deepEqual(seenPrior[0], [], "first slice sees no prior summaries");
  assert.deepEqual(seenPrior[1], ["did A"], "second slice sees the first's summary");
  assert.deepEqual(seenPrior[2], ["did A", summaries[1]], "third slice sees both prior (incl. the failed one)");
  assert.equal(results.length, 3);
  assert.match(summaries[1], /failed: slice B blew up/, "a failed slice is recorded, sequence continues");
  assert.equal(summaries[2], "did C");
});
