// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  extractJson,
  parsePlan,
  parseGather,
  parseCritic,
  parseGrounding,
  renderGroundingNote,
  resolveResearchVerify,
  runDeepResearchLoop
} from "../scripts/lib/deep-research.mjs";

test("extractJson: fenced, embedded, plain, and garbage", () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('here you go: {"a":1} thanks'), { a: 1 });
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.equal(extractJson("no json here"), null);
  assert.equal(extractJson(""), null);
});

test("parsePlan / parseGather / parseCritic: shapes + safe defaults", () => {
  assert.deepEqual(parsePlan('{"template":["a","b"],"queries":["q1"]}'), { template: ["a", "b"], queries: ["q1"] });
  assert.deepEqual(parsePlan("garbage"), { template: [], queries: [] });
  const g = parseGather('{"findings":[{"query":"q","facts":["f"],"sources":["https://x"]},{"facts":[],"sources":[]}]}');
  assert.deepEqual(g.findings, [{ query: "q", facts: ["f"], sources: ["https://x"] }]); // empty finding dropped
  assert.deepEqual(parseCritic('{"complete":true,"gaps":[],"newQueries":[]}'), { complete: true, gaps: [], newQueries: [] });
  // unparseable critic -> NOT complete (keep researching, never false-"done")
  assert.equal(parseCritic("???").complete, false);
});

// Build a mock runPass that returns canned text per kind, with a scripted critic sequence.
function mockRunPass({ plan, gather, criticSeq, synth, ground }) {
  const calls = [];
  let criticIdx = 0;
  return {
    calls,
    runPass: async (kind, prompt) => {
      calls.push({ kind, prompt });
      if (kind === "plan") return plan;
      if (kind === "gather") return gather;
      if (kind === "critic") return criticSeq[Math.min(criticIdx++, criticSeq.length - 1)];
      if (kind === "synth") return synth;
      if (kind === "ground") return ground ?? "";
      return "";
    }
  };
}

test("parseGrounding: shapes + conservative default verdict; resolveResearchVerify toggle", () => {
  const g = parseGrounding('{"claims":[{"text":"A","verdict":"SUPPORTED","source":"https://x"},{"claim":"B","verdict":"nonsense"}],"contradictions":[{"topic":"t","a":"src A: X","b":"src B: not-X"}]}');
  assert.deepEqual(g.claims, [
    { text: "A", verdict: "SUPPORTED", source: "https://x" },
    { text: "B", verdict: "UNSUPPORTED", source: "" } // unknown verdict -> conservative UNSUPPORTED; `claim` alias read
  ]);
  assert.deepEqual(g.contradictions, [{ topic: "t", a: "src A: X", b: "src B: not-X" }]);
  assert.deepEqual(parseGrounding("garbage"), { claims: [], contradictions: [] });
  // toggle: default ON, explicit off values off
  assert.equal(resolveResearchVerify({}), true);
  assert.equal(resolveResearchVerify({ RECKON_RESEARCH_VERIFY: "0" }), false);
  assert.equal(resolveResearchVerify({ RECKON_RESEARCH_VERIFY: "off" }), false);
  assert.equal(resolveResearchVerify({ RECKON_RESEARCH_VERIFY: "1" }), true);
});

test("renderGroundingNote: lists flagged claims and source conflicts", () => {
  const note = renderGroundingNote(
    [{ text: "unbacked claim", verdict: "UNSUPPORTED", source: "" }],
    [{ topic: "rate", a: "A says 5%", b: "B says 12%" }]
  );
  assert.match(note, /Groundedness check/);
  assert.match(note, /UNSUPPORTED.*unbacked claim/);
  assert.match(note, /rate.*A says 5%.*B says 12%/);
});

test("runDeepResearchLoop (verifyClaims): runs a ground pass and appends a note when a claim is unverified", async () => {
  const { runPass, calls } = mockRunPass({
    plan: '{"template":["what is X"],"queries":["X paper"]}',
    gather: '{"findings":[{"query":"X paper","facts":["X is Y"],"sources":["https://arxiv.org/abs/1"]}]}',
    criticSeq: ['{"complete":true,"gaps":[],"newQueries":[]}'],
    synth: "# Brief\nX is Y. Also Z is W.",
    ground: '{"claims":[{"text":"X is Y","verdict":"SUPPORTED","source":"https://arxiv.org/abs/1"},{"text":"Z is W","verdict":"UNSUPPORTED"}],"contradictions":[]}'
  });
  const res = await runDeepResearchLoop({ question: "what is X", runPass, maxRounds: 3, verifyClaims: true });
  assert.deepEqual(calls.map((c) => c.kind), ["plan", "gather", "critic", "synth", "ground"], "ground pass runs after synth");
  assert.match(res.brief, /Groundedness check/, "the note is appended to the brief");
  assert.match(res.brief, /UNSUPPORTED.*Z is W/, "the unverified claim is surfaced");
  assert.equal(res.grounding.claims.length, 2);
});

test("runDeepResearchLoop (verifyClaims): a fully-grounded brief gets NO note appended", async () => {
  const { runPass } = mockRunPass({
    plan: '{"template":["t"],"queries":["q"]}',
    gather: '{"findings":[{"query":"q","facts":["X is Y"],"sources":["https://x"]}]}',
    criticSeq: ['{"complete":true,"gaps":[],"newQueries":[]}'],
    synth: "X is Y (https://x)",
    ground: '{"claims":[{"text":"X is Y","verdict":"SUPPORTED","source":"https://x"}],"contradictions":[]}'
  });
  const res = await runDeepResearchLoop({ question: "q", runPass, maxRounds: 2, verifyClaims: true });
  assert.doesNotMatch(res.brief, /Groundedness check/, "no note when everything is grounded");
});

test("runDeepResearchLoop: verifyClaims defaults OFF (no ground pass) — back-compat", async () => {
  const { runPass, calls } = mockRunPass({
    plan: '{"template":["t"],"queries":["q"]}',
    gather: '{"findings":[{"query":"q","facts":["f"],"sources":["https://x"]}]}',
    criticSeq: ['{"complete":true,"gaps":[],"newQueries":[]}'],
    synth: "brief"
  });
  const res = await runDeepResearchLoop({ question: "q", runPass, maxRounds: 2 });
  assert.ok(!calls.some((c) => c.kind === "ground"), "no ground pass by default");
  assert.equal(res.grounding, null);
});

// FEEDBACK (RE-TRAC, arXiv:2602.02486): a cross-round query ledger stops the loop re-exploring a dead-end the critic
// re-proposes — no redundant gather round for a query already run in a prior round.
test("runDeepResearchLoop: a critic re-proposing an already-tried query does NOT trigger a redundant round", async () => {
  const { runPass, calls } = mockRunPass({
    plan: '{"template":["t"],"queries":["q1"]}',
    gather: '{"findings":[{"query":"q1","facts":["f"],"sources":["https://x"]}]}',
    // round 1: not complete, but the only "new" queries are q1 and its case/space variant — both already tried
    criticSeq: ['{"complete":false,"gaps":["g"],"newQueries":["q1","  Q1 "]}'],
    synth: "brief"
  });
  const res = await runDeepResearchLoop({ question: "q", runPass, maxRounds: 3 });
  assert.equal(calls.filter((c) => c.kind === "gather").length, 1, "no second gather — the re-proposed query was already run");
  assert.equal(res.rounds, 1);
});

test("runDeepResearchLoop: a genuinely NEW query DOES trigger another round (ledger only blocks repeats)", async () => {
  const { runPass, calls } = mockRunPass({
    plan: '{"template":["t"],"queries":["q1"]}',
    gather: '{"findings":[{"query":"q1","facts":["f"],"sources":["https://x"]}]}',
    criticSeq: ['{"complete":false,"gaps":["g"],"newQueries":["q2"]}', '{"complete":true,"gaps":[],"newQueries":[]}'],
    synth: "brief"
  });
  const res = await runDeepResearchLoop({ question: "q", runPass, maxRounds: 3 });
  assert.equal(calls.filter((c) => c.kind === "gather").length, 2, "q2 is a new direction → a second gather round runs");
  assert.equal(res.rounds, 2);
});

test("runDeepResearchLoop: converges in one round when the critic says complete", async () => {
  const { runPass, calls } = mockRunPass({
    plan: '{"template":["what is X"],"queries":["X paper"]}',
    gather: '{"findings":[{"query":"X paper","facts":["X is Y"],"sources":["https://arxiv.org/abs/1"]}]}',
    criticSeq: ['{"complete":true,"gaps":[],"newQueries":[]}'],
    synth: "# Brief\nX is Y (https://arxiv.org/abs/1)\n## Sources\n- https://arxiv.org/abs/1"
  });
  const res = await runDeepResearchLoop({ question: "what is X", runPass, maxRounds: 3 });
  assert.equal(res.rounds, 1);
  assert.equal(res.complete, true);
  assert.match(res.brief, /X is Y/);
  assert.deepEqual(res.sources, ["https://arxiv.org/abs/1"]);
  // one of each pass: plan, gather, critic, synth
  assert.deepEqual(calls.map((c) => c.kind), ["plan", "gather", "critic", "synth"]);
});

test("runDeepResearchLoop: re-queries the gaps then completes (the iterate-until-good loop)", async () => {
  const { runPass, calls } = mockRunPass({
    plan: '{"template":["A","B"],"queries":["q-A"]}',
    gather: '{"findings":[{"query":"q","facts":["fact"],"sources":["https://s1"]}]}',
    criticSeq: [
      '{"complete":false,"gaps":["B uncited"],"newQueries":["q-B"]}', // round 1 -> re-query
      '{"complete":true,"gaps":[],"newQueries":[]}' // round 2 -> done
    ],
    synth: "brief body"
  });
  const res = await runDeepResearchLoop({ question: "q", runPass, maxRounds: 3 });
  assert.equal(res.rounds, 2, "looped a second round to fill the gap");
  assert.equal(res.complete, true);
  // the 2nd gather was driven by the critic's newQueries
  const gatherPrompts = calls.filter((c) => c.kind === "gather").map((c) => c.prompt);
  assert.equal(gatherPrompts.length, 2);
  assert.match(gatherPrompts[1], /q-B/, "second round searched the gap query");
});

test("runDeepResearchLoop: respects maxRounds and still returns a brief when never complete", async () => {
  const { runPass, calls } = mockRunPass({
    plan: '{"template":["A"],"queries":["q"]}',
    gather: '{"findings":[{"query":"q","facts":["f"],"sources":["https://s"]}]}',
    criticSeq: ['{"complete":false,"gaps":["still weak"],"newQueries":["more"]}'], // always incomplete
    synth: "partial brief"
  });
  const res = await runDeepResearchLoop({ question: "q", runPass, maxRounds: 2 });
  assert.equal(res.rounds, 2, "stopped at the round cap");
  assert.equal(res.complete, false);
  assert.deepEqual(res.gaps, ["still weak"]);
  assert.equal(res.brief, "partial brief");
  assert.equal(calls.filter((c) => c.kind === "gather").length, 2);
});

test("runDeepResearchLoop: stops early when the critic offers no new queries", async () => {
  const { runPass } = mockRunPass({
    plan: '{"template":["A"],"queries":["q"]}',
    gather: '{"findings":[]}',
    criticSeq: ['{"complete":false,"gaps":["A"],"newQueries":[]}'], // incomplete but nothing to search
    synth: "brief"
  });
  const res = await runDeepResearchLoop({ question: "q", runPass, maxRounds: 5 });
  assert.equal(res.rounds, 1, "no new queries -> stop instead of spinning");
});

test("runDeepResearchLoop: degrades when the plan is empty (still answers the question)", async () => {
  const { runPass, calls } = mockRunPass({
    plan: "garbage no json",
    gather: '{"findings":[{"facts":["f"],"sources":["https://s"]}]}',
    criticSeq: ['{"complete":true}'],
    synth: "brief"
  });
  const res = await runDeepResearchLoop({ question: "the question", runPass, maxRounds: 2 });
  assert.deepEqual(res.template, ["the question"], "falls back to the question as the template");
  // the first gather used the question as the query
  assert.match(calls.find((c) => c.kind === "gather").prompt, /the question/);
});
