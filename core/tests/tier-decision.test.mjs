// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Harness, items36 (v3.144.0): the MCP entry's silence decided a tier. A declined classification fell into
// `chooseTierFromTask(text, null)`, the keyword router defaulted to `deep`, and `applyTier` wrote model, effort
// and — for campaign — the step budget on that basis, with no line anywhere. The companion re-classifies later,
// so rigor got its second chance and its abstention line; the tier had already been applied and was the one
// decision never revisited. Now the tier classification gets a second call when the first declines the tier, and
// both entries log which router chose it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { classifyTaskForTier } from "../scripts/lib/semantic-classify.mjs";
import { chooseTierDetailed, chooseTierFromTask } from "../scripts/lib/tiers.mjs";

const answers = (...replies) => {
  let i = 0;
  return async () => ({ message: { content: replies[Math.min(i++, replies.length - 1)] } });
};

test("classifyTaskForTier: an answer on the first call is one call", async () => {
  const r = await classifyTaskForTier({ taskText: "migrate the storage layer", call: answers('{"tier":"campaign"}') });
  assert.equal(r.calls, 1);
  assert.equal(r.declined, false);
  assert.equal(r.semantics.tier, "campaign");
});

test("classifyTaskForTier: a declined tier gets exactly one more call — the second chance the rest of the run had", async () => {
  const r = await classifyTaskForTier({ taskText: "fix the parser", call: answers('{"tier":null,"method":"bugfix"}', '{"tier":"deep"}') });
  assert.equal(r.calls, 2);
  assert.equal(r.declined, false);
  assert.equal(r.semantics.tier, "deep");
});

test("classifyTaskForTier: declined twice is declined, and the last profile still rides along", async () => {
  const r = await classifyTaskForTier({ taskText: "fix the parser", call: answers('{"tier":null,"method":"bugfix"}') });
  assert.equal(r.calls, 2, "bounded — never a third");
  assert.equal(r.declined, true);
  assert.equal(r.semantics.method, "bugfix", "what the model DID answer is kept for the other consumers");
  const garbage = await classifyTaskForTier({ taskText: "x", call: answers("no json here") });
  assert.equal(garbage.semantics, null);
  assert.equal(garbage.declined, true);
  const failing = await classifyTaskForTier({ taskText: "x", call: async () => { throw new Error("api down"); } });
  assert.equal(failing.semantics, null, "fails open, never throws");
});

test("chooseTierDetailed: the decision names its router, and the keyword router's default is a real tier", () => {
  // v3.160.0: `floor` is null wherever the structure did not raise the answer — these briefs have none.
  assert.deepEqual(chooseTierDetailed("fix typo in README", { tier: "campaign" }), { tier: "campaign", source: "meaning", floor: null });
  assert.deepEqual(chooseTierDetailed("fix typo in README", { tier: null }), { tier: "quick", source: "keywords", floor: null });
  assert.deepEqual(chooseTierDetailed("fix typo in README", { tier: "vibes" }), { tier: "quick", source: "keywords", floor: null }, "an unknown tier is a decline");
  assert.deepEqual(chooseTierDetailed("implement the scheduler", null), { tier: "deep", source: "keywords", floor: null }, "a decline degrades to a SPECIFIC tier, not to none — which is why the source has to be said");
  assert.equal(chooseTierDetailed("x", { tier: "quick" }).tier, chooseTierFromTask("x", { tier: "quick" }), "one decision, two readers");
});

test("both entries take the second call and log the router — the one decision that was never revisited", () => {
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.match(companion, /classifyTaskForTier\(\{ taskText: entryBrief, call \}\)/, "the companion entry retries the tier");
  assert.match(companion, /chooseTierDetailed\(entryBrief, entrySemantics\)/);
  assert.match(companion, /chosen by KEYWORDS: the meaning classifier declined the tier/, "…and says when the keyword router decided");
  assert.match(companion, /classifyTaskForTier\(\{ taskText: deferredBrief, call \}\)/, "deferred continuation retries against the original ask too");
  assert.match(companion, /chooseTierDetailed\(deferredBrief, deferredSemantics\)/);
  const mcp = fs.readFileSync(new URL("../scripts/lib/mcp-server.mjs", import.meta.url), "utf8");
  assert.match(mcp, /classifyTaskForTier\(\{/, "the MCP entry retries the tier");
  assert.match(mcp, /chooseTierDetailed\(args\.prompt, mcpEntrySemantics\)/);
  assert.match(mcp, /process\.stderr\.write\(`\[reckon\] tier \$\{tierKey\} \(auto — \$\{how\}\)/, "the MCP entry's silence has a line now");
  assert.doesNotMatch(mcp, /chooseTierFromTask/, "one decision, one reader per entry");
  // v3.160.0: both entries say when the structure raised the answer, and when RECKON_TIER_DEFAULT chose in the
  // operator's silence — the MCP entry is driven in mcp-server.test.mjs; the companion's line is pinned here.
  for (const [name, src] of [["companion", companion], ["mcp", mcp]]) {
    assert.match(src, /raised to \$\{chosen\.floor\.tier\} by the structure: \$\{chosen\.floor\.why\}/, `${name}: the floor is on the line`);
    assert.match(src, /\[RECKON_TIER_DEFAULT\]/, `${name}: a default-chosen tier says so`);
    assert.match(src, /resolveDefaultTier\(/, `${name}: the default is read through the one resolver`);
  }
});
