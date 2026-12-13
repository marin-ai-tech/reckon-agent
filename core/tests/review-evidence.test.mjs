// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM syabro/rejudge, v3.45.0 — two halves of one thesis: an unconfirmed claim must not look
// confirmed. Their judge is instructed "if a model cannot confirm something, reflect that uncertainty in your
// final answer — do not present it as fact", and their `ask_panel` exists so a disputed point can be put back
// to the model that made it.
//
// OUR TWO HOLES, both verified in the tree before this was written:
//   * `confidence` is REQUIRED of every critic by review-output.schema.json, and `normalizeReviewFinding` did
//     not copy it. The only reader of `.confidence` anywhere in the engine was the panel merge's duplicate
//     resolver. A `critical` the critic itself rated 0.30 printed above a `high` it rated 0.95, and neither
//     number reached the operator.
//   * A finding whose citation failed BOTH quote-integrity and gap-fetch shipped with a "⚠ Unverified anchor"
//     note and its author was never asked. That was the last available step and we were not taking it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { renderReviewResult, LOW_CONFIDENCE } from "../scripts/lib/render.mjs";
import {
  mergePanelReviews,
  resolveCrossModelReviewer,
  criticKey,
  describeCriticDrops,
  dropsMessage,
  dropHint,
  looksLikeRequestShapeRejection
} from "../scripts/lib/review-panel.mjs";
import {
  crossExamTargets,
  groupByAuthor,
  buildCrossExamPrompt,
  parseCrossExamReply,
  applyCrossExam,
  crossExamSummary,
  crossExamEnabled,
  runCrossExam
} from "../scripts/lib/cross-exam.mjs";

const SCHEMA_PATH = fileURLToPath(new URL("../schemas/review-output.schema.json", import.meta.url));

const finding = (overrides = {}) => ({
  severity: "high",
  title: "A bug",
  body: "Something is wrong.",
  file: "src/a.js",
  line_start: 3,
  line_end: 4,
  confidence: 0.9,
  recommendation: "Fix it.",
  ...overrides
});

const render = (findings, meta = {}) =>
  renderReviewResult(
    { parsed: { verdict: "needs-attention", summary: "s", findings, next_steps: [] } },
    { reviewLabel: "Adversarial Review", targetLabel: "t", ...meta }
  );

// ── the category: a field the schema FORCES a critic to produce must reach the operator ───────────

test("no required finding field is collected and discarded — each one changes the report", () => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8"));
  const required = schema.properties.findings.items.required;
  assert.ok(required.includes("confidence"), "the schema still demands a self-rated confidence");

  // A schema-valid alternative value for every required field. If changing a field cannot change the
  // rendered report, the engine is making every critic produce something nobody reads.
  const alternatives = {
    severity: { severity: "low" },
    title: { title: "A different bug" },
    body: { body: "Something else is wrong." },
    file: { file: "src/other.js" },
    line_start: { line_start: 10, line_end: 11 },
    line_end: { line_end: 9 },
    confidence: { confidence: 0.2 },
    recommendation: { recommendation: "Do something else." }
  };
  const baseline = render([finding()]);
  for (const field of required) {
    assert.ok(alternatives[field], `no alternative value defined for the required field \`${field}\``);
    assert.notEqual(
      render([finding(alternatives[field])]),
      baseline,
      `\`${field}\` is required of every critic but changing it changes nothing the operator sees — collected and discarded`
    );
  }
});

// ── confidence: surfaced, ranked, and flagged when the critic doubts itself ───────────────────────

test("the critic's own confidence is printed, and a self-doubted finding says so", () => {
  const text = render([finding({ severity: "critical", title: "Shaky", confidence: 0.3 })]);
  assert.match(text, /confidence 0\.30/, "the number the schema demanded must reach the operator");
  assert.match(text, /⚠ Low confidence: the critic rated its own finding 0\.30/);
  assert.match(text, /more likely wrong than right/);
  assert.match(text, /Note: 1 finding\(s\) carry a self-rated confidence below 0\.50/);
  // A confident finding gets the number but no warning.
  const sure = render([finding({ confidence: 0.95 })]);
  assert.match(sure, /confidence 0\.95/);
  assert.ok(!sure.includes("Low confidence"), "0.95 is not doubt");
  assert.ok(!sure.includes("self-rated confidence below"), "and no summary note either");
});

test("within a severity, the critic's own confidence orders the report", () => {
  const text = render([
    finding({ severity: "high", title: "Unsure", confidence: 0.2 }),
    finding({ severity: "high", title: "Certain", confidence: 0.95 }),
    finding({ severity: "critical", title: "Top", confidence: 0.1 })
  ]);
  const order = ["Top", "Certain", "Unsure"].map((t) => text.indexOf(t));
  assert.ok(order[0] < order[1] && order[1] < order[2], `severity still wins, confidence breaks the tie: ${order}`);
  // Severity is NOT overridden by confidence — a low-confidence critical still leads, it is merely labelled.
  assert.match(text, /Top[\s\S]*⚠ Low confidence/);
});

test("a missing or malformed confidence is neutral — absent doubt is not evidence of doubt", () => {
  const text = render([finding({ confidence: undefined }), finding({ title: "Bad", confidence: "high" })]);
  assert.ok(!text.includes("confidence 0."), "nothing is invented for a finding that did not rate itself");
  assert.ok(!text.includes("Low confidence"), "and it is not treated as doubt");
  // Out-of-range values are clamped rather than printed raw.
  assert.match(render([finding({ confidence: 7 })]), /confidence 1\.00/);
  assert.match(render([finding({ confidence: -3 })]), /confidence 0\.00/);
  assert.equal(LOW_CONFIDENCE, 0.5);
});

test("the panel keeps the highest claimed confidence but no longer hides a disagreement about it", () => {
  const shared = { file: "src/a.js", line_start: 10, line_end: 12, title: "Same spot", body: "b", recommendation: "r" };
  const merged = mergePanelReviews([
    { lens: "correctness", review: { verdict: "needs-attention", summary: "", findings: [{ ...shared, severity: "high", confidence: 0.9 }], next_steps: [] } },
    { lens: "logic", review: { verdict: "needs-attention", summary: "", findings: [{ ...shared, severity: "low", confidence: 0.2 }], next_steps: [] } }
  ]);
  assert.equal(merged.review.findings.length, 1);
  assert.equal(merged.review.findings[0].confidence, 0.9, "the headline stays the highest claim");
  assert.match(merged.review.findings[0].body, /self-rated 0\.90 \/ 0\.20/, "the dissenting estimate rides along");
  // A narrow spread is not worth the noise.
  const close = mergePanelReviews([
    { lens: "correctness", review: { verdict: "approve", summary: "", findings: [{ ...shared, severity: "high", confidence: 0.9 }], next_steps: [] } },
    { lens: "logic", review: { verdict: "approve", summary: "", findings: [{ ...shared, severity: "high", confidence: 0.8 }], next_steps: [] } }
  ]);
  assert.ok(!close.review.findings[0].body.includes("self-rated"), "0.90 vs 0.80 is agreement, not a dispute");
});

test("the merge now reports WHICH critic wrote each finding — the address a follow-up needs", () => {
  const merged = mergePanelReviews([
    { lens: "correctness", review: { verdict: "needs-attention", summary: "", findings: [finding({ title: "One" })], next_steps: [] } },
    { lens: "security", review: { verdict: "needs-attention", summary: "", findings: [finding({ title: "Two", file: "src/b.js" })], next_steps: [] } }
  ]);
  assert.deepEqual(merged.authors, [["correctness"], ["security"]]);
  assert.equal(merged.authors.length, merged.review.findings.length, "authorship stays parallel to findings");
});

// ── the cross-model seat (v3.46.0) ────────────────────────────────────────────────────────────────

const panelReview = (findings, extra = {}) => ({ verdict: "needs-attention", summary: "s", findings, next_steps: [], ...extra });

test("resolveCrossModelReviewer: inert unless a second model is named", () => {
  assert.equal(resolveCrossModelReviewer({}), null);
  assert.equal(resolveCrossModelReviewer({ RECKON_REVIEW_MODEL: "   " }), null);
  assert.deepEqual(resolveCrossModelReviewer({ RECKON_REVIEW_MODEL: "gpt-5" }), {
    model: "gpt-5",
    baseUrl: null,
    apiKey: null
  });
  assert.deepEqual(
    resolveCrossModelReviewer({
      RECKON_REVIEW_MODEL: "kimi-k2",
      RECKON_REVIEW_BASE_URL: "https://api.moonshot.ai/v1",
      RECKON_REVIEW_API_KEY: "sk-x"
    }),
    { model: "kimi-k2", baseUrl: "https://api.moonshot.ai/v1", apiKey: "sk-x" }
  );
});

test("a same-spot finding from a SECOND model is labelled independent confirmation; two lenses of one model are not", () => {
  const spot = { file: "src/a.js", line_start: 10, line_end: 12, title: "Unchecked input", body: "b", recommendation: "r", severity: "high", confidence: 0.8 };
  const crossModel = mergePanelReviews([
    { lens: "correctness", model: "deepseek-v4-pro", review: panelReview([spot]) },
    { lens: null, model: "gpt-5", review: panelReview([spot]) }
  ]);
  assert.match(crossModel.review.findings[0].body, /CONFIRMED INDEPENDENTLY by a second model \(deepseek-v4-pro, gpt-5\)/);
  assert.equal(crossModel.stats.crossModelConsensus, 1);
  assert.equal(crossModel.stats.crossModel, true);
  assert.match(crossModel.review.summary, /2 models \(deepseek-v4-pro, gpt-5\); 1 finding\(s\) confirmed independently/);

  // The same overlap between two LENSES of one model is agreement with itself and must not read as confirmation.
  const sameModel = mergePanelReviews([
    { lens: "correctness", model: "deepseek-v4-pro", review: panelReview([spot]) },
    { lens: "security", model: "deepseek-v4-pro", review: panelReview([spot]) }
  ]);
  assert.ok(!sameModel.review.findings[0].body.includes("CONFIRMED INDEPENDENTLY"));
  assert.equal(sameModel.stats.crossModelConsensus, 0);
  assert.match(
    sameModel.review.summary,
    /All critics are deepseek-v4-pro — agreement between lenses is not independent confirmation/,
    "the overstatement this seat exists to fix is corrected even when no second model is configured"
  );
});

test("a finding only ONE model saw is labelled as such once a second model is on the panel", () => {
  const merged = mergePanelReviews([
    { lens: "correctness", model: "deepseek-v4-pro", review: panelReview([finding({ title: "Ours" })]) },
    { lens: null, model: "gpt-5", review: panelReview([finding({ title: "Theirs", file: "src/z.js" })]) }
  ]);
  assert.equal(merged.review.findings.length, 2);
  assert.match(merged.review.findings[0].body, /seen by deepseek-v4-pro only/);
  assert.match(merged.review.findings[1].body, /seen by gpt-5 only/, "the blind-spot case rejudge is about");
  assert.equal(merged.stats.crossModelConsensus, 0);
});

test("criticKey: once two models sit on the panel, the lens alone stops identifying a critic", () => {
  // Both generalists, different models: keying by lens would collapse them onto one address.
  assert.notEqual(criticKey({ lens: null, model: "deepseek-v4-pro" }), criticKey({ lens: null, model: "gpt-5" }));
  assert.equal(criticKey({ lens: "correctness", model: "deepseek-v4-pro" }), "correctness");
  assert.equal(criticKey({ lens: null, model: null }), "", "an unidentified critic keeps the old single-reviewer address");
  const merged = mergePanelReviews([
    { lens: null, model: "deepseek-v4-pro", review: panelReview([finding({ title: "Ours" })]) },
    { lens: null, model: "gpt-5", review: panelReview([finding({ title: "Theirs", file: "src/z.js" })]) }
  ]);
  assert.deepEqual(merged.authors, [["deepseek-v4-pro"], ["gpt-5"]], "each finding routes back to the model that wrote it");
});

test("runCrossExam: a challenge goes to the model that wrote the finding, never to its neighbour", async () => {
  const asked = [];
  await runCrossExam({
    integrity: { checked: 2, flagged: [{ index: 0, reasons: ["phantom"] }, { index: 1, reasons: ["phantom"] }] },
    review: { findings: [finding({ title: "Ours" }), finding({ title: "Theirs" })] },
    authors: [["deepseek-v4-pro"], ["gpt-5"]],
    sessions: [
      { key: "deepseek-v4-pro", lens: null, model: "deepseek-v4-pro", messages: [] },
      { key: "gpt-5", lens: null, model: "gpt-5", messages: [] }
    ],
    ask: async (session, prompt) => {
      asked.push({ model: session.model, prompt });
      return "{}";
    },
    verify: () => true
  });
  assert.equal(asked.length, 2);
  assert.match(asked.find((a) => a.model === "gpt-5").prompt, /"Theirs"/);
  assert.match(asked.find((a) => a.model === "deepseek-v4-pro").prompt, /"Ours"/);
});

// ── why a critic dropped (v3.48.0) ────────────────────────────────────────────────────────────────

const SEATS = [
  { label: "correctness", model: "deepseek-v4-pro" },
  { label: "security", model: "deepseek-v4-pro" },
  { label: "cross-model generalist", model: "gpt-5" }
];

test("a dropped critic is NAMED with its reason — the panel used to throw every rejection away", () => {
  const settled = [
    { status: "fulfilled", value: { parsed: { parsed: { findings: [] } } } },
    { status: "fulfilled", value: { parsed: { parsed: null, parseError: "DeepSeek did not return a final structured message." } } },
    { status: "rejected", reason: new Error("HTTP 401: invalid api key") }
  ];
  const drops = describeCriticDrops(SEATS, settled);
  assert.deepEqual(drops.map((d) => d.critic), ["security", "cross-model generalist"]);
  assert.equal(drops[0].model, "deepseek-v4-pro");
  assert.match(drops[0].reason, /did not return a final structured message/);
  assert.match(drops[1].reason, /HTTP 401/);
  assert.match(drops[1].hint, /RECKON_REVIEW_API_KEY/, "the knob that actually fixes it is named");
  const note = dropsMessage(drops);
  assert.match(note, /2 critic\(s\) dropped from the panel:/);
  assert.match(note, /cross-model generalist \(gpt-5\): HTTP 401[\s\S]*RECKON_REVIEW_API_KEY/);
  assert.equal(dropsMessage([]), null, "a full panel says nothing");
  assert.equal(dropsMessage(null), null);
});

test("each failure mode points at its own knob, and an unrecognised one still reports the reason", () => {
  const hint = (msg) => dropHint(msg);
  assert.match(hint("connect ECONNREFUSED 127.0.0.1:11434"), /RECKON_REVIEW_BASE_URL/);
  assert.match(hint("HTTP 404: model `qwen3-max` not found"), /RECKON_REVIEW_MODEL/);
  assert.match(hint("HTTP 400: response_format is not supported"), /response_format/);
  assert.equal(hint("the model went quiet for 900 seconds"), null, "no invented advice for an unknown fault");
  const drops = describeCriticDrops([{ label: "x", model: "m" }], [{ status: "rejected", reason: "the model went quiet" }]);
  assert.equal(drops[0].hint, null);
  assert.match(dropsMessage(drops), /x \(m\): the model went quiet$/m, "still reported, just without a hint");
});

test("a reason is redacted and truncated before it is shown — an endpoint error can echo a key", () => {
  const drops = describeCriticDrops(
    [{ label: "cross-model generalist", model: "gpt-5" }],
    [{ status: "rejected", reason: new Error("bad key sk-secret-value-123") }],
    (text) => text.replace(/sk-\S+/g, "[redacted]")
  );
  assert.match(drops[0].reason, /\[redacted\]/);
  assert.ok(!drops[0].reason.includes("sk-secret-value-123"));
  const long = describeCriticDrops([{ label: "x" }], [{ status: "rejected", reason: "e".repeat(500) }]);
  assert.ok(long[0].reason.length <= 220);
  assert.match(long[0].reason, /\.\.\.$/);
  // A rejection with no message at all is still a drop, not a crash.
  assert.equal(describeCriticDrops([{ label: "x" }], [{ status: "rejected", reason: null }])[0].reason, "no reason reported");
});

test("only a request-SHAPE rejection earns the retry — an auth or network fault would just burn a call", () => {
  assert.equal(looksLikeRequestShapeRejection("HTTP 400: unknown parameter `response_format`"), true);
  assert.equal(looksLikeRequestShapeRejection("json_object is not supported by this model"), true);
  assert.equal(looksLikeRequestShapeRejection("HTTP 401: invalid api key"), false);
  assert.equal(looksLikeRequestShapeRejection("connect ECONNREFUSED"), false);
  assert.equal(looksLikeRequestShapeRejection(""), false);
  assert.equal(looksLikeRequestShapeRejection(null), false);
});

// ── cross-examination ─────────────────────────────────────────────────────────────────────────────

const REVIEW = {
  verdict: "needs-attention",
  summary: "s",
  findings: [
    finding({ title: "Solid", file: "src/real.js" }),
    finding({ title: "Phantom", file: "src/gone.js", severity: "critical" }),
    finding({ title: "Drifted", file: "src/real.js", line_start: 900, line_end: 901 })
  ],
  next_steps: []
};
const INTEGRITY = {
  checked: 3,
  flagged: [
    { index: 1, file: "src/gone.js", reasons: ["cited file not found in the reviewed tree: src/gone.js"] },
    { index: 2, file: "src/real.js", reasons: ["cited line range 900-901 is beyond the file's 40 lines"] }
  ]
};

test("only the findings whose evidence failed are put back, routed to their own author", () => {
  const targets = crossExamTargets(INTEGRITY, REVIEW, [["correctness"], ["security"], ["correctness", "logic"]]);
  assert.deepEqual(targets.map((t) => t.index), [1, 2], "the verified finding is not challenged");
  assert.deepEqual(targets.map((t) => t.author), ["security", "correctness"]);
  const groups = groupByAuthor(targets);
  assert.deepEqual([...groups.keys()].sort(), ["correctness", "security"], "one batched follow-up per critic");
  // Without a panel there is one lens-less reviewer, and everything goes back to it in a single call.
  assert.deepEqual([...groupByAuthor(crossExamTargets(INTEGRITY, REVIEW)).keys()], [""]);
  assert.deepEqual(crossExamTargets({ flagged: [] }, REVIEW), [], "nothing flagged, nothing asked");
  assert.deepEqual(crossExamTargets(INTEGRITY, { findings: [] }), [], "a flag with no finding behind it is dropped");
});

test("the challenge states the mechanical result and does not steer toward a retraction", () => {
  const prompt = buildCrossExamPrompt(crossExamTargets(INTEGRITY, REVIEW));
  assert.match(prompt, /cited file not found in the reviewed tree: src\/gone\.js/, "the reason is quoted, not paraphrased");
  assert.match(prompt, /finding 1 \("Phantom"/);
  assert.match(prompt, /none of them is the expected answer/, "all three outcomes offered as equals");
  assert.match(prompt, /Standing by a finding is a legitimate answer/);
  assert.match(prompt, /Do NOT invent a location/, "the one answer that would make things worse is forbidden");
  assert.match(prompt, /no single unambiguous match/, "the author is told gap-fetch already tried");
  assert.equal(buildCrossExamPrompt([]), null);
});

test("a relocation is RE-VERIFIED against the tree, never taken on the author's word", () => {
  const answers = [{ index: 1, action: "relocate", file: "src/real.js", line_start: 12, line_end: 14, note: "moved" }];
  const asked = [];
  const good = applyCrossExam(REVIEW, answers, (candidate) => {
    asked.push(`${candidate.file}:${candidate.line_start}`);
    return true;
  });
  assert.deepEqual(asked, ["src/real.js:12"], "the verifier sees the PATCHED anchor, not the original");
  assert.equal(good.review.findings[1].file, "src/real.js");
  assert.equal(good.review.findings[1].line_start, 12);
  assert.match(good.review.findings[1].body, /VERIFIED against the tree/);
  assert.equal(good.outcome.relocated.length, 1);

  // The interesting half: the author's correction does not check out either. The finding must NOT move and
  // must NOT quietly revert to looking normal — the failed correction is itself recorded.
  const bad = applyCrossExam(REVIEW, answers, () => false);
  assert.equal(bad.review.findings[1].file, "src/gone.js", "a rejected relocation leaves the anchor alone");
  assert.match(bad.review.findings[1].body, /does NOT verify against the tree either/);
  assert.equal(bad.outcome.rejected.length, 1);
  assert.equal(bad.outcome.relocated.length, 0);

  // A verifier that throws is not a confirmation.
  const thrown = applyCrossExam(REVIEW, answers, () => {
    throw new Error("git exploded");
  });
  assert.equal(thrown.outcome.relocated.length, 0);
  assert.equal(thrown.outcome.rejected.length, 1);
});

test("a withdrawal DEMOTES — a model pressed on its own claim sometimes retracts a real finding", () => {
  const out = applyCrossExam(REVIEW, [{ index: 1, action: "withdraw", note: "I could not ground it" }], () => true);
  assert.equal(out.review.findings.length, 3, "nothing is deleted from the report");
  assert.equal(out.review.findings[1].severity, "low", "a critical that its author retracted stops being critical");
  assert.equal(out.review.findings[1].confidence, 0, "and carries the retraction as zero confidence");
  assert.match(out.review.findings[1].body, /WITHDRAWN by its author/);
  assert.match(out.review.findings[1].body, /I could not ground it/);
  assert.deepEqual(out.outcome.withdrawn, [{ index: 1, severity: "critical" }], "what it used to be is recorded");
  // Demotion + the new confidence ordering put it at the bottom of the rendered report by itself.
  const text = render(out.review.findings);
  assert.ok(text.indexOf("Phantom") > text.indexOf("Solid"), "the retracted finding sinks below the live ones");
});

test("standing by a finding is recorded, not punished", () => {
  const out = applyCrossExam(REVIEW, [{ index: 2, action: "stand", note: "the check is missing, line aside" }], () => true);
  assert.equal(out.review.findings[2].severity, "high", "reaffirming does not change the severity");
  assert.match(out.review.findings[2].body, /stood by the finding — the check is missing/);
  assert.deepEqual(out.outcome.stood, [{ index: 2 }]);
});

test("an unreadable or absent reply leaves the review exactly as the checks left it", () => {
  assert.deepEqual(parseCrossExamReply(""), []);
  assert.deepEqual(parseCrossExamReply("I'm not sure what you mean"), []);
  assert.deepEqual(parseCrossExamReply('{"answers":'), []);
  assert.deepEqual(parseCrossExamReply('{"answers":[{"action":"withdraw"}]}'), [], "an answer with no index addresses nothing");
  const untouched = applyCrossExam(REVIEW, [], () => true);
  assert.deepEqual(untouched.review.findings, REVIEW.findings);
  assert.equal(crossExamSummary(untouched.outcome), null);
  // An answer aimed at a finding that does not exist is dropped rather than throwing.
  assert.equal(applyCrossExam(REVIEW, [{ index: 99, action: "withdraw" }], () => true).outcome.withdrawn.length, 0);
});

test("an unrecognised action is treated as STANDING BY the finding — the conservative outcome", () => {
  const parsed = parseCrossExamReply('{"answers":[{"index":1,"action":"delete it"},{"index":2,"action":"WITHDRAW"}]}');
  assert.equal(parsed[0].action, "stand", "an action we do not understand must never remove evidence");
  assert.equal(parsed[1].action, "withdraw", "case is not the model's problem");
  // Fenced JSON and a bare array are both accepted — the reply shapes a model actually produces.
  assert.equal(parseCrossExamReply('```json\n{"answers":[{"index":0,"action":"stand"}]}\n```')[0].index, 0);
  assert.equal(parseCrossExamReply('[{"index":4,"action":"stand"}]')[0].index, 4);
});

// ── the round itself (the orchestration the companion used to hold untested in the CLI) ───────────

test("runCrossExam: each critic is challenged on ITS OWN words, one batched call, in parallel", async () => {
  const asked = [];
  const applied = await runCrossExam({
    integrity: INTEGRITY,
    review: REVIEW,
    authors: [["correctness"], ["security"], ["correctness"]],
    sessions: [
      { lens: "correctness", messages: [{ role: "assistant", content: "correctness review" }] },
      { lens: "security", messages: [{ role: "assistant", content: "security review" }] }
    ],
    ask: async (session, prompt) => {
      asked.push({ lens: session.lens, transcript: session.messages.at(-1).content, prompt });
      return JSON.stringify({ answers: [{ index: session.lens === "security" ? 1 : 2, action: "stand" }] });
    },
    verify: () => true
  });
  assert.equal(asked.length, 2, "one follow-up per critic, not one per finding");
  const security = asked.find((a) => a.lens === "security");
  assert.equal(security.transcript, "security review", "the challenge continues that critic's own turn");
  assert.match(security.prompt, /finding 1 \("Phantom"/);
  assert.ok(!security.prompt.includes('finding 2 ("Drifted"'), "a critic is only asked about what it wrote");
  assert.equal(applied.outcome.stood.length, 2, "both critics' answers are applied");
});

test("runCrossExam: one critic failing does not discard what the others said", async () => {
  const applied = await runCrossExam({
    integrity: INTEGRITY,
    review: REVIEW,
    authors: [["correctness"], ["security"], ["correctness"]],
    sessions: [{ lens: "correctness", messages: [] }, { lens: "security", messages: [] }],
    ask: async (session) => {
      if (session.lens === "security") throw new Error("rate limited");
      return JSON.stringify({ answers: [{ index: 2, action: "withdraw" }] });
    },
    verify: () => true
  });
  assert.equal(applied.outcome.withdrawn.length, 1, "the critic that answered is still heard");
  assert.equal(applied.review.findings[1].severity, "critical", "the silent critic's finding is left untouched");
});

test("runCrossExam: nothing to ask, nothing usable back, or no way to ask — all leave the review alone", async () => {
  const ask = async () => JSON.stringify({ answers: [{ index: 1, action: "withdraw" }] });
  assert.equal(await runCrossExam({ integrity: { flagged: [] }, review: REVIEW, ask }), null, "no flags, no round");
  assert.equal(await runCrossExam({ integrity: INTEGRITY, review: REVIEW }), null, "no ask() wired, no round");
  assert.equal(
    await runCrossExam({ integrity: INTEGRITY, review: REVIEW, ask: async () => "sorry, no idea" }),
    null,
    "an unparsable reply is not an answer"
  );
  assert.equal(
    await runCrossExam({ integrity: INTEGRITY, review: REVIEW, ask: async () => { throw new Error("down"); } }),
    null,
    "a total API failure never becomes a change to the review"
  );
  // No sessions at all (a path where the critics' turns were not captured): the round still runs, unanchored.
  const bare = await runCrossExam({ integrity: INTEGRITY, review: REVIEW, ask, verify: () => true });
  assert.equal(bare.outcome.withdrawn.length, 1);
});

test("the outcome reaches the operator, and the switch is on by default", () => {
  const out = applyCrossExam(
    REVIEW,
    [
      { index: 1, action: "withdraw" },
      { index: 2, action: "stand" }
    ],
    () => true
  );
  const note = crossExamSummary(out.outcome);
  assert.match(note, /2 finding\(s\) whose citation failed verification were put back to their author/);
  assert.match(note, /1 withdrawn \(kept, demoted\)/);
  assert.match(note, /1 reaffirmed/);
  assert.ok(!note.includes("0 "), "outcomes that did not happen are not listed");
  assert.match(render(out.review.findings, { crossExam: out.outcome }), /Cross-examination: 2 finding\(s\)/);

  assert.equal(crossExamEnabled({}), true, "shipping a citation we know is unsupported is the defect — the fix must run");
  assert.equal(crossExamEnabled({ RECKON_CROSS_EXAM: "0" }), false);
  assert.equal(crossExamEnabled({ RECKON_CROSS_EXAM: "off" }), false);
  assert.equal(crossExamEnabled({ RECKON_CROSS_EXAM: "1" }), true);
});

test("applyCrossExam: a null answer is skipped, not thrown on (harness v3.48.0 §2)", () => {
  // Unreachable through parseCrossExamReply, which drops null entries — but the function is exported, and a
  // pure function should not depend on its callers for correctness. The guarantee is pinned where it lives:
  // the parser and applyCrossExam checked together, plus the direct call the parser cannot produce.
  for (const raw of ['{"answers":[null]}', "[null]", '{"answers":[{}]}', '{"answers":"nope"}']) {
    assert.deepEqual(parseCrossExamReply(raw), [], `${raw} must not reach applyCrossExam`);
  }
  const out = applyCrossExam(REVIEW, [null, undefined, "not an object", { index: 1, action: "withdraw" }], () => true);
  assert.equal(out.outcome.withdrawn.length, 1, "the one real answer is still applied");
  assert.equal(out.review.findings.length, 3);
  assert.deepEqual(applyCrossExam(REVIEW, [null], () => true).outcome.withdrawn, []);
});

test("a critic that DECLINES to rate is not a critic rating zero (harness v3.60.0 class sweep)", () => {
  // Same class as the reported `remapScores` bug: `Number(null)` is 0, so `"confidence": null` printed
  // `confidence 0.00` and drew the low-confidence warning — an accusation built out of a coercion.
  const declined = render([finding({ title: "Unrated", confidence: null })]);
  assert.ok(!declined.includes("confidence 0.00"), "a declined rating is not a zero rating");
  assert.ok(!declined.includes("Low confidence"), "and it must not be flagged as self-doubt");
  // A genuine 0 is still a genuine 0 — the fix must not start hiding a critic's real lack of confidence.
  const zero = render([finding({ title: "Sure it is wrong", confidence: 0 })]);
  assert.match(zero, /confidence 0\.00/);
  assert.match(zero, /⚠ Low confidence/);
  // The panel merge reads it the same way.
  const merged = mergePanelReviews([
    { lens: "correctness", model: "m", review: { verdict: "needs-attention", summary: "", findings: [finding({ confidence: null })], next_steps: [] } },
    { lens: "logic", model: "m", review: { verdict: "needs-attention", summary: "", findings: [finding({ confidence: 0.9 })], next_steps: [] } }
  ]);
  assert.ok(!merged.review.findings[0].body.includes("self-rated"), "a declined rating is not one end of a spread");
});
