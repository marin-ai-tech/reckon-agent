// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.179.0 (task-refine, D2 / D5 / D6 / D8): the orchestrator of `refine` with a STUB `ask` - no model, no key, no
// network. These tests pin the protocol: one request per round, round 1 may ask and round 2 never does, a fact never
// becomes a question, the cap holds, a model failure is an error and never a fabricated card, and nothing is written.
import test from "node:test";
import { currentModelStage } from "../scripts/lib/model-stage.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { withTempWorkspace } from "./helpers.mjs";
import { gatherFacts } from "../scripts/lib/refine-facts.mjs";
import {
  REFINE_MAX_ROUNDS,
  resolveRefine,
  cardId,
  buildFactBlock,
  parseAnswers,
  buildRefinePrompt,
  parseRefineReply,
  runRefine,
  normalizeSuggested,
  FILE_DELIVERY_NOTE,
} from "../scripts/lib/task-refine.mjs";
import { computeRefine } from "../scripts/reckon-companion.mjs";
import { loadDirective } from "../scripts/lib/directive-assets.mjs";

const ANSWERS_ERROR = "--answers must be a JSON array of { id, question, answer }";
const EDIT_LEAVE = [{ value: "edit", label: "Edit it" }, { value: "leave", label: "Leave it alone" }];

const facts = (over = {}) => ({
  gate: { command: "npm test", why: "package.json test script", dir: "." },
  scripts: { test: "node --test" },
  tree: ["core/", "docs/", "core/a.mjs"],
  paths: [],
  directives: { forbidden: [], allowed: [], targeted: [], contested: [] },
  ...over,
});
const goodCard = (over = {}) => ({
  title: "Add the export",
  kind: "feature",
  risk: "low",
  context: "The engine needs it.",
  what_to_do: ["Add the export to core/a.mjs"],
  acceptance: [{ text: "the suite passes", command: "npm test", expected: "exit 0" }],
  checks: ["npm test"],
  negative_cases: ["a missing input is refused"],
  known_traps: [],
  allowed_paths: ["core/a.mjs"],
  forbidden_paths: ["docs/"],
  assumptions: [],
  ...over,
});
const USAGE = { input_tokens: 10, output_tokens: 5 };
const reply = (body) => ({ text: typeof body === "string" ? body : JSON.stringify(body), usage: USAGE });
/** A stub `ask` that records every prompt it is given and returns `answer` (or throws it, when it is an Error). */
function stubAsk(answer) {
  const calls = [];
  const ask = async (prompt) => {
    calls.push(prompt);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  ask.calls = calls;
  return ask;
}
const scopeQuestions = (n) => Array.from({ length: n }, (_, i) => ({ question: `Is scope item ${i + 1} in or out?`, kind: "text", options: [], why: `item ${i + 1} changes the card` }));
const QUESTION_KEYS = ["id", "question", "kind", "options", "why", "suggested"];
// task-result-contract (additive): every result also carries the human `source` and the typed `contract` (null for a legacy card)
const RESULT_KEYS = ["v", "status", "round", "task", "questions", "card", "text", "flags", "facts", "findings", "assumptions", "stats", "usage", "source", "contract"];
function assertQuestionShape(q) {
  assert.deepEqual(Object.keys(q).sort(), [...QUESTION_KEYS].sort());
  assert.match(q.id, /^q\d+$/);
  assert.equal(typeof q.question, "string");
  assert.ok(q.question.length > 0);
  assert.ok(["choice", "text"].includes(q.kind));
  assert.ok(Array.isArray(q.options));
  if (q.kind === "text") assert.deepEqual(q.options, []);
  else {
    assert.ok(q.options.length > 0);
    for (const o of q.options) assert.deepEqual(Object.keys(o).sort(), ["label", "value"]);
  }
  assert.equal(typeof q.why, "string");
  // v3.186.0 (question-suggestions): always present; "" or, for a choice, one of its options.
  assert.equal(typeof q.suggested, "string");
  assert.ok(q.suggested.length <= 200);
  if (q.kind === "choice" && q.suggested) {
    const key = q.suggested.trim().toLowerCase();
    assert.ok(q.options.some((o) => o.label.toLowerCase() === key || o.value.toLowerCase() === key), `${q.suggested} is one of the options`);
  }
}

test("REFINE_MAX_ROUNDS is 2", () => {
  assert.equal(REFINE_MAX_ROUNDS, 2);
});

test("(a) round 1 asks, round 2 answers: a prose criterion is a question, then an Unresolved assumption", async () => {
  const card = goodCard({ acceptance: [{ text: "it works", command: "", expected: "" }] });
  const ask1 = stubAsk(reply({ card }));
  const r1 = await runRefine({ task: "improve the import", facts: facts(), ask: ask1, env: {} });
  assert.equal(r1.status, "questions");
  assert.equal(r1.round, 1);
  assert.ok(r1.questions.length >= 1 && r1.questions.length <= 5, `${r1.questions.length} questions`);
  assert.equal(r1.card, null);
  assert.equal(r1.text, null);
  assert.equal(r1.flags, null);
  assert.deepEqual(r1.assumptions, []);
  assert.ok(r1.findings.some((f) => f.code === "ac-without-command" && f.severity === "blocking"), "findings show why");
  const q = r1.questions.find((x) => /How is AC1 verified here\?/.test(x.question));
  assert.ok(q, "the prose criterion is asked about");
  assert.equal(q.kind, "text");
  assert.match(q.why, /AC1 has no command/);
  assert.equal(ask1.calls.length, 1);

  // Round 2: the operator answered, the model STILL returns the prose criterion - a doubt, never a further question.
  const answers = [{ id: "q1", question: q.question, answer: "it is checked by hand" }];
  const ask2 = stubAsk(reply({ card }));
  const r2 = await runRefine({ task: "improve the import", answers, facts: facts(), ask: ask2, env: {} });
  assert.equal(r2.status, "error", "an unresolved criterion cannot become runnable in round two");
  assert.equal(r2.round, 2);
  assert.deepEqual(r2.questions, []);
  assert.ok(r2.assumptions.includes('Unresolved: AC1 has no command: "it works"'), r2.assumptions.join(" | "));
  assert.equal(r2.card,null);assert.equal(r2.text,null);assert.equal(r2.flags,null);
  assert.match(r2.reason,/AC1 has no command/);
  assert.equal(r2.stats.lint_passed, false, "the unresolved blocking finding is still in the final findings");
  assert.ok(ask2.calls[0].includes("A: it is checked by hand"));
  assert.equal(ask2.calls.length, 1);
});

test("(a) negative: round 2 never returns a question, even when the model asks again", async () => {
  const ask = stubAsk(reply({ card: goodCard(), questions: scopeQuestions(3) }));
  const r = await runRefine({ task: "t", answers: [{ id: "q1", question: "x?", answer: "y" }], facts: facts(), ask, env: {} });
  assert.equal(r.status, "ready");
  assert.equal(r.round, 2);
  assert.deepEqual(r.questions, []);
  assert.equal(r.stats.questions_asked, 0);
  for (let i = 1; i <= 3; i += 1) assert.ok(r.assumptions.includes(`Open: Is scope item ${i} in or out?`));
  assert.equal(ask.calls.length, 1);
});

test("(b) the cap: seven model questions and a cap of 5 return five; the other two are Open: once ready", async () => {
  const env = { RECKON_REFINE_MAX_QUESTIONS: "5" };
  const ask1 = stubAsk(reply({ card: goodCard(), questions: scopeQuestions(7) }));
  const r1 = await runRefine({ task: "t", facts: facts(), ask: ask1, env });
  assert.equal(r1.status, "questions");
  assert.equal(r1.questions.length, 5);
  assert.deepEqual(r1.questions.map((q) => q.id), ["q1", "q2", "q3", "q4", "q5"]);
  assert.deepEqual(r1.questions.map((q) => q.question), scopeQuestions(5).map((q) => q.question));
  assert.equal(r1.stats.questions_asked, 5);
  assert.equal(ask1.calls.length, 1);

  const ask2 = stubAsk(reply({ card: goodCard(), questions: scopeQuestions(7) }));
  const r2 = await runRefine({ task: "t", assume: true, facts: facts(), ask: ask2, env });
  assert.equal(r2.status, "ready");
  assert.ok(r2.assumptions.includes("Open: Is scope item 6 in or out?"));
  assert.ok(r2.assumptions.includes("Open: Is scope item 7 in or out?"));
  assert.equal(r2.assumptions.filter((a) => a === "Open: Is scope item 6 in or out?").length, 1, "listed once");
  assert.equal(ask2.calls.length, 1);

  // The cap also applies to the default and to a smaller value.
  const r3 = await runRefine({ task: "t", facts: facts(), ask: stubAsk(reply({ card: goodCard(), questions: scopeQuestions(7) })), env: { RECKON_REFINE_MAX_QUESTIONS: "2" } });
  assert.equal(r3.questions.length, 2);
  const r4 = await runRefine({ task: "t", facts: facts(), ask: stubAsk(reply({ card: goodCard(), questions: scopeQuestions(7) })), env: {} });
  assert.equal(r4.questions.length, 5);
});

test("(c) a fact answers a question: the test-command question is dropped and stated as Known:", async () => {
  const ask = stubAsk(reply({ card: goodCard(), questions: [{ question: "Which command runs the tests?", why: "the gate" }] }));
  const r = await runRefine({ task: "t", facts: facts(), ask, env: {} });
  assert.equal(r.status, "ready", "no question remains");
  assert.deepEqual(r.questions, []);
  assert.ok(r.assumptions.includes("Known: the gate is `npm test`"), r.assumptions.join(" | "));
  assert.equal(r.stats.questions_dropped_by_facts, 1);
  assert.equal(ask.calls.length, 1);
});

test("(c) the Russian test-command question and a path-existence question are dropped too", async () => {
  const f = facts({ paths: [{ path: "src/ghost.ts", exists: false }, { path: "core/a.mjs", exists: true }] });
  const questions = [
    { question: "\u041a\u0430\u043a\u043e\u0439 \u043a\u043e\u043c\u0430\u043d\u0434\u043e\u0439 \u0437\u0430\u043f\u0443\u0441\u043a\u0430\u0442\u044c \u0442\u0435\u0441\u0442\u044b?" }, // Какой командой запускать тесты?
    { question: "Does src/ghost.ts exist yet?" },
    { question: "\u0421\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u0435\u0442 \u043b\u0438 core/a.mjs?" }, // Существует ли core/a.mjs?
    { question: "Is scope item 1 in or out?" },
  ];
  const r = await runRefine({ task: "t", facts: f, ask: stubAsk(reply({ card: goodCard(), questions })), env: {} });
  assert.equal(r.status, "questions");
  assert.deepEqual(r.questions.map((q) => q.question), ["Is scope item 1 in or out?"]);
  assert.equal(r.stats.questions_dropped_by_facts, 3);
  const ready = await runRefine({ task: "t", assume: true, facts: f, ask: stubAsk(reply({ card: goodCard(), questions })), env: {} });
  assert.ok(ready.assumptions.includes("Known: the gate is `npm test`"));
  assert.ok(ready.assumptions.includes("Known: src/ghost.ts does not exist"));
  assert.ok(ready.assumptions.includes("Known: core/a.mjs exists"));
  assert.equal(ready.assumptions.filter((a) => a === "Known: the gate is `npm test`").length, 1);
});

test("(c) negative: with no gate the test-command question is NOT dropped (the fact must exist)", async () => {
  const ask = stubAsk(reply({ card: goodCard(), questions: [{ question: "Which command runs the tests?" }] }));
  const r = await runRefine({ task: "t", facts: facts({ gate: null }), ask, env: {} });
  assert.equal(r.status, "questions");
  assert.deepEqual(r.questions.map((q) => q.question), ["Which command runs the tests?"]);
  assert.equal(r.stats.questions_dropped_by_facts, 0);
});

test("(d) a model failure is an error, never a card, and is not retried", async () => {
  const cases = [
    { ask: stubAsk(new Error("connect ECONNREFUSED")), reason: /^model call failed: connect ECONNREFUSED$/ },
    { ask: stubAsk(reply("Sorry, I cannot help with that.")), reason: /not JSON/ },
    { ask: stubAsk(reply({ questions: scopeQuestions(2) })), reason: /no card/ },
    { ask: stubAsk(reply({ card: "a card" })), reason: /no card/ },
    { ask: stubAsk(reply({ card: goodCard({ title: "" }) })), reason: /^the model's card was rejected: card has no title$/ },
    { ask: stubAsk(reply("[1, 2]")), reason: /not a JSON object/ },
    { ask: stubAsk({ usage: USAGE }), reason: /not text/ },
  ];
  for (const { ask, reason } of cases) {
    for (const answers of [null, [{ id: "q1", question: "x?", answer: "y" }]]) {
      ask.calls.length = 0;
      const r = await runRefine({ task: "Fix the import of core/a.mjs", answers, facts: facts(), ask, env: {} });
      assert.deepEqual(Object.keys(r).filter(k=>k!=="recoveryAttempts").sort(), [...RESULT_KEYS, "reason"].sort());
      assert.equal(r.status, "error");
      assert.match(r.reason, reason);
      assert.equal(r.round, answers ? 2 : 1);
      assert.equal(r.card, null, "no fabricated card");
      assert.equal(r.text, null, "no fabricated text");
      assert.equal(r.flags, null);
      assert.deepEqual(r.questions, []);
      assert.deepEqual(r.findings, []);
      assert.deepEqual(r.assumptions, []);
      assert.equal(r.stats, null);
      assert.equal(r.usage, null);
      assert.equal(ask.calls.length, /^model call failed/.test(r.reason)?1:2, "only schema failures get one bounded retry");
      if(ask.calls.length===2){assert.equal(r.recoveryAttempts,1);assert.match(ask.calls[1],/SCHEMA RECOVERY/);assert.ok(ask.calls[1].includes("Fix the import of core/a.mjs"));}
    }
  }
});

test("(e) valid round uses one request and schema recovery is limited to one extra request", async () => {
  const paths = [
    { ask: stubAsk(reply({ card: goodCard() })), args: {} },
    { ask: stubAsk(reply({ card: goodCard(), questions: scopeQuestions(2) })), args: {} },
    { ask: stubAsk(reply({ card: goodCard(), questions: scopeQuestions(2) })), args: { assume: true } },
    { ask: stubAsk(reply({ card: goodCard(), questions: scopeQuestions(2) })), args: { answers: [{ question: "x?", answer: "y" }] } },
    { ask: stubAsk(reply("```json\n{\"card\": 1}\n```")), args: {}, expected:2 },
  ];
  for (const { ask, args, expected=1 } of paths) {
    await runRefine({ task: "t", facts: facts(), ask, env: {}, ...args });
    assert.equal(ask.calls.length,expected,"valid replies are not retried; schema replies have exactly one retry");
    assert.ok(ask.calls.length<=2,"schema recovery has a hard one-request bound");
  }
  let calls=0;const stages=[];
  const recovered=await runRefine({task:"Preserve the API",facts:facts(),env:{},ask:async prompt=>{
    calls++;stages.push(currentModelStage());return calls===1?reply("not JSON"):reply({card:goodCard()});
  }});
  assert.deepEqual(stages,["preparation","schema-recovery"],"schema-recovery stage is producer-owned");
  assert.equal(calls,2);assert.equal(recovered.status,"ready");assert.equal(recovered.source.task,"Preserve the API");assert.equal(recovered.stats.recovery_attempts,1);
});

test("(f) flags come back with a ready card", async () => {
  const card = goodCard({ kind: "bugfix", forbidden_paths: ["docs/"], acceptance: [{ text: "the suite passes", command: "npm test", expected: "exit 0" }] });
  const r = await runRefine({ task: "fix the crash", facts: facts(), ask: stubAsk(reply({ card })), env: {} });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.flags, { until: "npm test", forbidden: ["docs/"], method: "bugfix" });
  assert.deepEqual(r.usage, USAGE);
});

test("(g) --assume: a reply with questions is ready in round 1 with Open: assumptions", async () => {
  const ask = stubAsk(reply({ card: goodCard(), questions: scopeQuestions(2) }));
  const r = await runRefine({ task: "t", assume: true, facts: facts(), ask, env: {} });
  assert.equal(r.status, "ready");
  assert.equal(r.round, 1);
  assert.deepEqual(r.questions, []);
  assert.deepEqual(r.assumptions, ["Open: Is scope item 1 in or out?", "Open: Is scope item 2 in or out?"]);
  assert.match(r.text, /\nASSUMPTIONS\n- Open: Is scope item 1 in or out\?\n- Open: Is scope item 2 in or out\?\n$/);
  assert.equal(r.stats.assumptions, 2);
});

test("(h) the lint passes: a complete card is ready in round 1 with no question and no blocking finding", async () => {
  const f = facts({ scripts: { test: "node --test" } });
  const ask = stubAsk(reply({ card: goodCard() }));
  const r = await runRefine({ task: "Add the export to core/a.mjs", facts: f, ask, env: {} });
  assert.deepEqual(Object.keys(r).sort(), [...RESULT_KEYS].sort());
  assert.equal(r.v, 1);
  assert.equal(r.status, "ready");
  assert.equal(r.round, 1);
  assert.deepEqual(r.questions, []);
  assert.ok(r.findings.every((x) => x.severity === "warning"), JSON.stringify(r.findings));
  assert.equal(r.stats.lint_passed, true);
  assert.deepEqual(r.stats, { recovery_attempts:0, questions_asked: 0, questions_dropped_by_facts: 0, findings_by_code: {}, assumptions: 0, lint_passed: true, suggestions_offered: 0 });
  assert.match(r.text, new RegExp(`^TASK ${cardId("Add the export to core/a.mjs")} \u00b7 low \u00b7 Add the export\n`));
  assert.equal(r.facts, f);
});

test("(h) negative: a list-valued card with no negative case gets a Warning: assumption, never a question", async () => {
  const card = goodCard({ what_to_do: ["Filter the list in core/a.mjs"], negative_cases: [] });
  const r = await runRefine({ task: "t", facts: facts(), ask: stubAsk(reply({ card })), env: {} });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.questions, []);
  assert.ok(r.assumptions.some((a) => a.startsWith("Warning: ") && /negative case/.test(a)));
  assert.deepEqual(r.stats.findings_by_code, { "no-negative-case": 1 });
});

test("(i) a contested path: a choice question in round 1, an Unresolved: assumption in round 2", async () => {
  const card = goodCard({ what_to_do: ["Rework the publishing"], allowed_paths: ["publish.ts"], forbidden_paths: ["publish.ts"] });
  const f = facts({ tree: [] });
  const r1 = await runRefine({ task: "t", facts: f, ask: stubAsk(reply({ card })), env: {} });
  assert.equal(r1.status, "questions");
  const choice = r1.questions.filter((q) => q.kind === "choice");
  assert.equal(choice.length, 1);
  assert.match(choice[0].question, /publish\.ts/);
  assert.deepEqual(choice[0].options, EDIT_LEAVE);
  assert.equal(r1.text, null, "round 1 renders no card text for the contradiction");
  assert.ok(r1.findings.some((x) => x.code === "contested-path" && x.subject === "publish.ts"));

  const r2 = await runRefine({ task: "t", answers: [{ id: "q1", question: choice[0].question, answer: "edit" }], facts: f, ask: stubAsk(reply({ card })), env: {} });
  assert.equal(r2.status, "error");
  assert.deepEqual(r2.questions, []);
  assert.ok(r2.assumptions.includes("Unresolved: `publish.ts` is both allowed and forbidden"), r2.assumptions.join(" | "));
  // A contradiction is NOT rendered (spec): the path stays ALLOWED (it is the task's target), leaves FORBIDDEN and `flags.forbidden`,
  // and the ASSUMPTIONS section says so; what the engine's own parser then reads back from the text is consistent.
  assert.equal(r2.text,null);assert.equal(r2.card,null);assert.equal(r2.flags,null);
  assert.equal(r2.findings.some((x) => x.code === "contested-path"), true, "the unresolved ban is never erased to achieve readiness");
});

test("exists(): the caller's real workspace check reaches the lint, so a path the MODEL wrote is checked; absent, nothing changes", async () => {
  const card = goodCard({ allowed_paths: ["core/deep/never/there.mjs"], forbidden_paths: ["docs/"] });
  const f = facts({ tree: ["core/", "core/a.mjs"] });
  const without = await runRefine({ task: "t", facts: f, ask: stubAsk(reply({ card })), env: {}, assume: true });
  assert.equal(without.findings.some((x) => x.code === "start-file-missing"), false, "a deep path is unknown to the tree: no finding");
  const withExists = await runRefine({ task: "t", facts: f, ask: stubAsk(reply({ card })), env: {}, assume: true, exists: () => false });
  assert.ok(withExists.findings.some((x) => x.code === "start-file-missing" && x.subject === "core/deep/never/there.mjs"));
  assert.ok(withExists.assumptions.some((a) => /Unresolved: .*there\.mjs/.test(a)));
});

test("(i) negative: an assumption that already names the contested path keeps it out of the questions", async () => {
  const card = goodCard({ what_to_do: ["Rework the publishing"], allowed_paths: ["publish.ts"], forbidden_paths: ["publish.ts"], assumptions: ["publish.ts is edited despite the old ban"] });
  const r = await runRefine({ task: "t", facts: facts({ tree: [] }), ask: stubAsk(reply({ card })), env: {} });
  assert.equal(r.questions.some((q) => /publish\.ts/.test(q.question)), false);
  assert.equal(r.assumptions.some((a) => a.startsWith("Unresolved:") && /publish\.ts/.test(a)), false);
});

test("(j) the prompt: rough task, fact block, cap, round, no placeholder, no environment value; round 2 answers", async () => {
  const before = process.env.RECKON_API_KEY;
  process.env.RECKON_API_KEY = "sk-test-secret";
  try {
    const f = facts({ paths: [{ path: "src/ghost.ts", exists: false }], directives: { forbidden: ["paths.ts"], allowed: [], targeted: ["publish.ts"], contested: [{ path: "publish.ts", forbiddenBy: "x", targetedBy: "y", liftedByBrief: false }] } });
    const task = "Improve the import of src/ghost.ts";
    const p1 = buildRefinePrompt({ task, facts: f, answers: null, round: 1, maxQuestions: 4 });
    assert.ok(p1.includes(task));
    for (const line of buildFactBlock(f).split("\n")) assert.ok(p1.includes(line), `fact line missing: ${line}`);
    assert.ok(p1.includes("gate: npm test (package.json test script)"));
    assert.ok(p1.includes("  test: node --test"));
    assert.ok(p1.includes("  src/ghost.ts - missing"));
    assert.ok(p1.includes("  forbidden: paths.ts"));
    assert.ok(p1.includes("  contested: publish.ts"));
    assert.ok(p1.includes("at most 4 questions"));
    assert.ok(p1.includes("This is round 1 of at most two"));
    assert.ok(/OPERATOR ANSWERS\n\(none\)/.test(p1));
    assert.equal(p1.includes("{{"), false, "no placeholder left");
    assert.equal(p1.includes("sk-test-secret"), false, "no environment value");
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === "string" && v.length >= 16) assert.equal(p1.includes(v), false, `env ${k} leaked into the prompt`);
    }
    const answers = [{ id: "q1", question: "Which importer?", answer: "the CSV one" }, { id: "q2", question: "Keep the old API?", answer: "yes" }];
    const p2 = buildRefinePrompt({ task, facts: f, answers, round: 2, maxQuestions: 4 });
    assert.ok(p2.includes("Q: Which importer?\nA: the CSV one\n\nQ: Keep the old API?\nA: yes"));
    assert.ok(p2.includes("This is round 2 of at most two"));
    assert.equal(p2.includes("{{"), false);
    // runRefine hands exactly this prompt to ask - the env value is absent from what the model would see.
    const ask = stubAsk(reply({ card: goodCard() }));
    await runRefine({ task, facts: f, ask, env: { ...process.env, RECKON_REFINE_MAX_QUESTIONS: "4" } });
    assert.equal(ask.calls[0], buildRefinePrompt({ task, facts: f, answers: null, round: 1, maxQuestions: 4 }));
    assert.equal(ask.calls[0].includes("sk-test-secret"), false);
  } finally {
    if (before === undefined) delete process.env.RECKON_API_KEY;
    else process.env.RECKON_API_KEY = before;
  }
});

test("(j) the fact block: gate none, empty sections, only what facts holds", () => {
  const block = buildFactBlock({ gate: null, scripts: {}, tree: [], paths: [], directives: { forbidden: [], allowed: [], targeted: [], contested: [] } });
  assert.equal(block, ["gate: none", "scripts:", "  (none)", "tree:", "  (none)", "paths:", "  (none)", "directives:", "  forbidden: (none)", "  allowed: (none)", "  targeted: (none)", "  contested: (none)"].join("\n"));
  const full = buildFactBlock(facts({ paths: [{ path: "core/a.mjs", exists: true }] }));
  assert.ok(full.includes("tree:\n  core/\n  docs/\n  core/a.mjs"));
  assert.ok(full.includes("  core/a.mjs - exists"));
});

test("(k) parseAnswers accepts the array or its JSON text and rejects the rest with the exact message", () => {
  const ok = [{ id: "q1", question: "Which importer?", answer: "CSV" }, { question: "", answer: "free text" }];
  assert.deepEqual(parseAnswers(ok), { answers: ok });
  assert.deepEqual(parseAnswers(JSON.stringify(ok)), { answers: ok });
  for (const bad of ["not json", "{}", '{"id":"q1"}', "null", null, undefined, 42, [1], ["x"], [null], [{ question: "q" }], [{ question: "q", answer: "" }], [{ question: "q", answer: "  " }], [{ answer: "a" }], [{ question: 1, answer: "a" }], [{ id: 3, question: "q", answer: "a" }]]) {
    assert.deepEqual(parseAnswers(bad), { error: ANSWERS_ERROR }, `accepted: ${JSON.stringify(bad)}`);
  }
});

test("(k) parseRefineReply: fences tolerated, a card is required, options normalised, kind forced to text", () => {
  const body = { card: { title: "x" }, questions: [{ question: "Pick one", kind: "choice", options: ["a", { value: "b" }, { label: "C" }, { value: "d", label: "D" }, 5, ""], why: "w" }] };
  for (const raw of [JSON.stringify(body), "```json\n" + JSON.stringify(body) + "\n```", "```\n" + JSON.stringify(body) + "\n```", "  ```json\n" + JSON.stringify(body) + "\n```  "]) {
    const r = parseRefineReply(raw);
    assert.equal(r.error, undefined, raw);
    assert.deepEqual(r.card, { title: "x" }, "the card is the raw object");
    assert.deepEqual(r.questions, [{ question: "Pick one", kind: "choice", options: [{ value: "a", label: "a" }, { value: "b", label: "b" }, { value: "C", label: "C" }, { value: "d", label: "D" }], why: "w", suggested: "" }]);
  }
  assert.deepEqual(parseRefineReply('{"card":{"title":"x"}}').questions, []);
  assert.deepEqual(parseRefineReply('{"card":{"title":"x"},"questions":"x"}').questions, []);
  const forced = parseRefineReply(JSON.stringify({ card: {}, questions: [{ question: "Why?", kind: "choice", options: [] }, { question: "  " }, { why: "no text" }, "bare", { question: "Name?", why: 3 }] }));
  assert.deepEqual(forced.questions, [{ question: "Why?", kind: "text", options: [], why: "", suggested: "" }, { question: "Name?", kind: "text", options: [], why: "", suggested: "" }]);
  for (const bad of ['{"questions":[]}', '{"card":"x"}', '{"card":[1]}', '{"card":null}', "[]", "42", "not json", "", "```json\nnope\n```", null]) {
    const r = parseRefineReply(bad);
    assert.equal(typeof r.error, "string", `accepted: ${bad}`);
    assert.equal(r.card, undefined);
  }
});

test("(l) resolveRefine: defaults and clamping", () => {
  assert.deepEqual(resolveRefine({}), { maxQuestions: 5, model: null });
  assert.equal(resolveRefine({ RECKON_REFINE_MAX_QUESTIONS: "0" }).maxQuestions, 1);
  assert.equal(resolveRefine({ RECKON_REFINE_MAX_QUESTIONS: "-3" }).maxQuestions, 1);
  assert.equal(resolveRefine({ RECKON_REFINE_MAX_QUESTIONS: "99" }).maxQuestions, 8);
  assert.equal(resolveRefine({ RECKON_REFINE_MAX_QUESTIONS: "3" }).maxQuestions, 3);
  assert.equal(resolveRefine({ RECKON_REFINE_MAX_QUESTIONS: " 7 " }).maxQuestions, 7);
  for (const junk of ["junk", "", "  ", "2.5", "5x", "NaN"]) assert.equal(resolveRefine({ RECKON_REFINE_MAX_QUESTIONS: junk }).maxQuestions, 5, junk);
  assert.equal(resolveRefine({ RECKON_REFINE_MODEL: "  grok-x  " }).model, "grok-x");
  assert.equal(resolveRefine({ RECKON_REFINE_MODEL: "   " }).model, null);
  assert.equal(typeof resolveRefine().maxQuestions, "number");
});

test("(m) cardId is stable and has the form R + 4 hex", () => {
  assert.match(cardId("Fix the import"), /^R[0-9a-f]{4}$/);
  assert.equal(cardId("  Fix the import \n"), cardId("Fix the import"));
  assert.equal(cardId("Fix the import"), cardId("Fix the import"));
  assert.notEqual(cardId("Fix the import"), cardId("Fix the export"));
});

function listing(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(d, e.name);
      const st = fs.statSync(abs);
      out.push(`${path.relative(dir, abs)}|${e.isDirectory() ? "d" : st.size}|${st.mtimeMs}`);
      if (e.isDirectory()) walk(abs);
    }
  };
  walk(dir);
  return out;
}

test("(n) nothing is written: the workspace is unchanged by every kind of round", async () => {
  await withTempWorkspace(async (dir) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ws", scripts: { test: "node --test" } }));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
    const task = "Fix src/a.ts and src/ghost.ts";
    const f = gatherFacts(dir, task);
    const before = listing(dir);
    const card = goodCard({ allowed_paths: ["src/a.ts"], acceptance: [{ text: "it works", command: "", expected: "" }] });
    await runRefine({ task, facts: f, ask: stubAsk(reply({ card })), env: {} });
    await runRefine({ task, facts: f, answers: [{ question: "x?", answer: "y" }], ask: stubAsk(reply({ card })), env: {} });
    await runRefine({ task, facts: f, assume: true, ask: stubAsk(reply({ card })), env: {} });
    await runRefine({ task, facts: f, ask: stubAsk(new Error("down")), env: {} });
    assert.deepEqual(listing(dir), before);
    assert.equal(fs.existsSync(path.join(dir, ".reckon")), false);
  });
});

test("(o) every question has the shape { id, question, kind, options, why }", async () => {
  const card = goodCard({ acceptance: [{ text: "it works", command: "", expected: "" }, { text: "e2e", command: "npm run e2e", expected: "exit 0" }], allowed_paths: ["publish.ts", "src/ghost.ts"], forbidden_paths: ["publish.ts"] });
  const questions = [{ question: "Pick", options: ["a", "b"], why: "w" }, { question: "Free", options: [] }, { question: "Pick", options: ["dup"] }];
  const r = await runRefine({ task: "t", facts: facts({ tree: ["core/", "core/a.mjs"] }), ask: stubAsk(reply({ card, questions })), env: { RECKON_REFINE_MAX_QUESTIONS: "8" } });
  assert.equal(r.status, "questions");
  assert.ok(r.questions.length >= 5, JSON.stringify(r.questions));
  r.questions.forEach((q, i) => {
    assertQuestionShape(q);
    assert.equal(q.id, `q${i + 1}`);
  });
  assert.equal(r.questions.filter((q) => q.question === "Pick").length, 1, "de-duplicated on normalised text");
  const codes = new Set(r.findings.map((x) => x.code));
  for (const c of ["ac-without-command", "command-not-runnable", "start-file-missing", "contested-path"]) assert.ok(codes.has(c), c);
  assert.ok(r.questions.some((q) => q.kind === "text" && /npm run e2e/.test(q.why)));
  assert.ok(r.questions.some((q) => q.kind === "text" && /src\/ghost\.ts/.test(q.question)));
});

// --- v3.186.0 (question-suggestions, D1): every question proposes an answer when the asker has one ------------------
test("(p) parseRefineReply keeps a valid choice suggestion, drops one that is not an option, cuts a long one", () => {
  const ab = ["src/a.js", "src/b.js"];
  const parse = (questions) => parseRefineReply(JSON.stringify({ card: { title: "x" }, questions })).questions;
  const [valid, invalid, caseless, byValue] = parse([
    { question: "Which file?", options: ab, why: "w", suggested: "  src/b.js " },
    { question: "Which other file?", options: ab, why: "w", suggested: "src/c.js" },
    { question: "Third?", options: ab, suggested: "SRC/A.JS" },
    { question: "Fourth?", options: [{ value: "keep", label: "Keep it" }, { value: "drop", label: "Drop it" }], suggested: "drop" },
  ]);
  assert.equal(valid.suggested, "src/b.js", "trimmed and kept");
  assert.equal(invalid.suggested, "", "spec scenario: options src/a.js, src/b.js and suggested src/c.js -> no suggestion");
  assert.equal(caseless.suggested, "src/a.js", "an option matched case-insensitively is returned as the option itself (the view marks by exact text)");
  assert.equal(byValue.suggested, "Drop it", "an option's value matches too, and the option's label is returned");
  const [text, long, none, notString] = parse([
    { question: "Name?", options: [], suggested: "  Call it exportRows.  " },
    { question: "Why?", suggested: "x".repeat(300) },
    { question: "Free?" },
    { question: "Number?", suggested: 42 },
  ]);
  assert.equal(text.suggested, "Call it exportRows.", "a text question's suggestion is kept, trimmed");
  assert.equal(long.suggested.length, 200, "cut at 200 characters");
  assert.equal(none.suggested, "", "absent -> empty");
  assert.equal(notString.suggested, "", "not a string -> empty");
  assert.equal(normalizeSuggested("   ", []), "");
});

test("(p) the engine's contested-path question suggests «Leave it alone»; its verification question suggests nothing; stats count them", async () => {
  const card = goodCard({ acceptance: [{ text: "it works", command: "", expected: "" }], allowed_paths: ["publish.ts"], forbidden_paths: ["publish.ts"] });
  const questions = [
    { question: "Which file?", options: ["src/a.js", "src/b.js"], why: "w", suggested: "src/b.js" },
    { question: "Which other file?", options: ["src/a.js", "src/b.js"], why: "w", suggested: "src/c.js" },
    { question: "Name of the export?", why: "w", suggested: "exportRows" },
  ];
  const r = await runRefine({ task: "t", facts: facts({ tree: [] }), ask: stubAsk(reply({ card, questions })), env: { RECKON_REFINE_MAX_QUESTIONS: "8" } });
  assert.equal(r.status, "questions");
  r.questions.forEach(assertQuestionShape);
  const contested = r.questions.find((q) => q.kind === "choice" && /publish\.ts/.test(q.question));
  assert.ok(contested, JSON.stringify(r.questions));
  assert.equal(contested.suggested, "Leave it alone");
  const verify = r.questions.find((q) => /How is AC1 verified here\?/.test(q.question));
  assert.ok(verify);
  assert.equal(verify.suggested, "", "how a criterion is verified has no safe default");
  assert.equal(r.questions.find((q) => q.question === "Which file?").suggested, "src/b.js");
  assert.equal(r.questions.find((q) => q.question === "Which other file?").suggested, "", "not an option -> dropped");
  assert.equal(r.questions.find((q) => q.question === "Name of the export?").suggested, "exportRows");
  const offered = r.questions.filter((q) => q.suggested !== "").length;
  assert.equal(offered, 3, "src/b.js, exportRows, Leave it alone");
  assert.equal(r.stats.suggestions_offered, offered);
});

test("(p) negative: round 2 still asks nothing even when every question carries a suggestion", async () => {
  const questions = [{ question: "Which file?", options: ["a", "b"], suggested: "a" }, { question: "Name?", suggested: "x" }];
  const r = await runRefine({ task: "t", answers: [{ id: "q1", question: "x?", answer: "y" }], facts: facts(), ask: stubAsk(reply({ card: goodCard(), questions })), env: {} });
  assert.equal(r.status, "ready");
  assert.deepEqual(r.questions, []);
  assert.equal(r.stats.questions_asked, 0);
  assert.equal(r.stats.suggestions_offered, 0);
});

test("(p) the directive asks the model for `suggested` in the JSON example and in the rules", () => {
  const text = loadDirective("task-refine");
  assert.ok(text.includes('"questions": [{ "question": "", "kind": "choice", "options": [], "why": "", "suggested": "", "impact": "material" }]'), "the JSON example carries the suggestion and question impact");
  assert.match(text, /- Every question carries `suggested`: the answer you would assume if the operator does not answer - for a choice question exactly one of its options/);
  const prompt = buildRefinePrompt({ task: "t", facts: facts(), round: 1 });
  assert.ok(prompt.includes('"suggested"'), "the field reaches the prompt the model is given");
});

// v3.232.1 (field, the pet's meeting transcript): the pet's interface asks for a substantial written result as a file.
test("(q) --deliverable file adds the delivery note to the prompt; without it the prompt is unchanged; a bad value is refused", async () => {
  const plain = buildRefinePrompt({ task: "Analyse the meeting", facts: facts(), round: 1 });
  const file = buildRefinePrompt({ task: "Analyse the meeting", facts: facts(), round: 1, deliverable: "file" });
  assert.equal(plain.includes(FILE_DELIVERY_NOTE), false, "other interfaces keep the directive as it was");
  assert.ok(file.includes(FILE_DELIVERY_NOTE));
  assert.equal(file.replace("\n\n" + FILE_DELIVERY_NOTE, ""), plain, "the note is the only difference");
  assert.match(FILE_DELIVERY_NOTE, /result_type: \"artifact\"/);
  assert.match(FILE_DELIVERY_NOTE, /short answer.*not to create a file/s, "a short answer or an explicit no-file request stays a response");
  assert.match(FILE_DELIVERY_NOTE, /not written by the operator/, "the note never poses as the operator's words");
  const ask = stubAsk(reply({ card: goodCard() }));
  await runRefine({ task: "Analyse the meeting", facts: facts(), ask, deliverable: "file" });
  assert.ok(ask.calls[0].includes(FILE_DELIVERY_NOTE), "runRefine hands the note to the model");
  const refused = await computeRefine({ deliverable: "pdf" }, ["Analyse the meeting"]);
  assert.equal(refused.status, "error");
  assert.match(refused.reason, /--deliverable must be one of file/);
});
