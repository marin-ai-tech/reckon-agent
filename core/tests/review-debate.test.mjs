// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.177.0 (OpenSpec change `review-debate`, part B): a finding that survives the integrity check is never contested — a real
// quote under a wrong conclusion shipped as written. For the most severe findings the author argues as CRITIC, a fresh
// DEFENDER must answer BY ID, and a JUDGE on a different model writes an outcome. The rules a debate usually states to the
// judge are code here (non-answer, unanswered, evidence checked), and the judge only ADDS LINES.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  applyDebate,
  buildCriticPrompt,
  buildDefenderPrompt,
  buildJudgePrompt,
  classifyReplies,
  debateCeilingLine,
  debateNote,
  debateSkipReason,
  debateTargets,
  isRepeat,
  parseCriticReply,
  parseDefenderReply,
  parseJudgeReply,
  renderDebateBlock,
  resolveDebate,
  runDebate,
  runFindingDebate
} from "../scripts/lib/review-debate.mjs";
import { renderReviewResult } from "../scripts/lib/render.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const finding = (over = {}) => ({ severity: "high", title: "add subtracts", body: "`a - b` where `a + b` is meant", file: "a.js", line_start: 2, line_end: 2, confidence: 0.8, recommendation: "use +", ...over });
const review = (findings) => ({ verdict: "needs-attention", summary: "s", findings, next_steps: ["fix it"] });
const critic = (...points) => JSON.stringify({ withdraw: false, points: points.map((text) => ({ text })) });
const defender = (replies, concede = false) => JSON.stringify({ concede, replies });
const judge = (over = {}) => JSON.stringify({ outcome: "upheld", critic_quality: 4, defender_quality: 2, rationale: "the critic quoted the code", ...over });

// ── enabling, and the judge being a different model ──────────────────────────────────────────────────────────────

test("resolveDebate: off by default; the env, the flag or the MCP argument enable it; rounds and findings are clamped", () => {
  assert.equal(resolveDebate({}).enabled, false);
  assert.equal(resolveDebate({ RECKON_DEBATE: "1" }).enabled, true);
  assert.equal(resolveDebate({}, { flag: true }).enabled, true);
  const cfg = resolveDebate({ RECKON_DEBATE_ROUNDS: "9", RECKON_DEBATE_MAX_FINDINGS: "99", RECKON_DEBATE_JUDGE_MODEL: " judge-x ", RECKON_DEBATE_JUDGE_BASE_URL: "http://j", RECKON_DEBATE_JUDGE_API_KEY: "sk-j" });
  assert.equal(cfg.rounds, 3);
  assert.equal(cfg.maxFindings, 5);
  assert.deepEqual(cfg.judge, { model: "judge-x", baseUrl: "http://j", apiKey: "sk-j" });
  assert.equal(resolveDebate({}).rounds, 2);
  assert.equal(resolveDebate({}).maxFindings, 3);
});

test("debateSkipReason: no judge model, and a judge that is the critic's or the defender's model — each names why", () => {
  assert.equal(debateSkipReason({ debate: resolveDebate({}), criticModels: ["m"], defenderModel: "m" }), "Debate skipped: RECKON_DEBATE_JUDGE_MODEL is not set");
  const same = resolveDebate({ RECKON_DEBATE_JUDGE_MODEL: "Deepseek-V4-Pro" });
  assert.equal(debateSkipReason({ debate: same, criticModels: ["deepseek-v4-pro"], defenderModel: "other" }), "Debate skipped: the judge model Deepseek-V4-Pro is the same model as the critic");
  assert.equal(debateSkipReason({ debate: same, criticModels: ["x"], defenderModel: "deepseek-v4-pro" }), "Debate skipped: the judge model Deepseek-V4-Pro is the same model as the defender");
  assert.equal(debateSkipReason({ debate: same, criticModels: ["deepseek-v4-pro"], defenderModel: "deepseek-v4-pro" }), "Debate skipped: the judge model Deepseek-V4-Pro is the same model as the critic and the defender");
  assert.equal(debateSkipReason({ debate: same, criticModels: ["x"], defenderModel: "y" }), null);
});

test("debateTargets: critical/high only, most severe first, capped; the ceiling line is exact", () => {
  const r = review([finding({ severity: "medium" }), finding({ severity: "high", title: "h1", confidence: 0.5 }), finding({ severity: "critical", title: "c" }), finding({ severity: "high", title: "h2", confidence: 0.9 }), finding({ severity: "low" })]);
  assert.deepEqual(debateTargets(r, 3).map((t) => t.finding.title), ["c", "h2", "h1"]);
  assert.deepEqual(debateTargets(r, 1).map((t) => t.finding.title), ["c"]);
  assert.deepEqual(debateTargets(review([finding({ severity: "medium" })])), []);
  assert.equal(debateCeilingLine(3, 2), "Debate: up to 15 model call(s) (3 finding(s) × (2 × 2 + 1))");
  assert.equal(debateCeilingLine(5, 3), "Debate: up to 35 model call(s) (5 finding(s) × (2 × 3 + 1))");
});

// ── the rules the engine enforces ────────────────────────────────────────────────────────────────────────────────

test("classifyReplies: a reply naming no point is a non-answer and the points stay unanswered", () => {
  const r = classifyReplies({ replies: [{ to: "A9", text: "This is fine." }], knownIds: ["A1", "A2"], latestIds: ["A1", "A2"] });
  assert.deepEqual(r.nonAnswers.map((n) => [n.to, n.reason]), [["A9", "unknown-point"]]);
  assert.deepEqual(r.unanswered, ["A1", "A2"]);
  assert.deepEqual(r.answers, []);
});

test("classifyReplies: a repeated reply to the same point is a non-answer; an empty one too; a fresh one answers", () => {
  const previous = new Map([["A1", "The sum is computed in the caller, so this is fine."]]);
  const r = classifyReplies({
    replies: [{ to: "A1", text: "the sum is computed in the caller so this is FINE" }, { to: "A2", text: "" }, { to: "A2", text: "Line 2 returns a - b, which is a real bug." }],
    knownIds: ["A1", "A2"],
    latestIds: ["A1", "A2"],
    previousByPoint: previous
  });
  assert.deepEqual(r.nonAnswers.map((n) => n.reason), ["repeat", "empty"]);
  assert.deepEqual(r.answers.map((a) => a.to), ["A2"]);
  assert.deepEqual(r.unanswered, ["A1"]);
  assert.equal(isRepeat("one two three four five six seven eight nine ten", "one two three four five six seven eight nine ten eleven"), true, "overlap >= 0.9");
  assert.equal(isRepeat("a quite different reply here", "something else entirely"), false);
  assert.equal(isRepeat(undefined, "x"), false);
});

test("the three replies parse to the contract; garbage is null", () => {
  assert.deepEqual(parseCriticReply(critic("p1", "p2")), { withdraw: false, points: ["p1", "p2"] });
  assert.deepEqual(parseCriticReply('{"withdraw": true}'), { withdraw: true, points: [] });
  assert.equal(parseCriticReply("not json"), null);
  assert.equal(parseCriticReply(critic()), null, "no points and no withdrawal is no argument");
  assert.equal(parseCriticReply(critic("1", "2", "3", "4", "5")).points.length, 4, "at most four points");
  const d = parseDefenderReply("```json\n" + defender([{ to: "A1", text: "t", evidence: { file: "a.js", line_start: 2, line_end: 2, quote: "a + b" } }]) + "\n```");
  assert.equal(d.replies[0].evidence.quote, "a + b");
  assert.equal(parseDefenderReply(defender([])), null);
  assert.equal(parseJudgeReply(judge({ outcome: "maybe" })), null);
  assert.deepEqual(parseJudgeReply(judge({ critic_quality: 9, defender_quality: -3, rationale: "x".repeat(400) })).rationale.length, 240);
  assert.equal(parseJudgeReply(judge({ critic_quality: 9 })).critic_quality, 5, "scores are clamped to 0..5");
});

test("the prompts are interpolated: no template placeholder reaches a model", () => {
  const rounds = [{ round: 1, points: [{ id: "A1", text: "p" }], reply: { concede: false, items: [{ to: "A1", text: "t", kind: "answer" }], unanswered: [] } }];
  for (const p of [buildCriticPrompt({ finding: finding(), rounds: [] }), buildCriticPrompt({ finding: finding(), rounds }), buildDefenderPrompt({ finding: finding(), rounds, code: "CODE" }), buildJudgePrompt({ finding: finding(), rounds, excerpt: "2\treturn a - b;" })]) {
    assert.doesNotMatch(p, /\{\{[A-Z_]+\}\}/);
  }
  assert.match(buildJudgePrompt({ finding: finding(), rounds, excerpt: "x" }), /Persistence is not an argument/);
  assert.match(buildDefenderPrompt({ finding: finding(), rounds, code: "CODE" }), /A1: p/);
});

// ── one finding's debate, with stubbed models ────────────────────────────────────────────────────────────────────

const target = { index: 0, finding: finding() };
function asks({ criticReplies, defenderReplies, judgeReply = judge(), throwOn = null }) {
  const calls = { critic: 0, defender: 0, judge: 0, judgePrompt: "" };
  return {
    calls,
    ask: {
      critic: async () => {
        if (throwOn === "critic") throw new Error("critic endpoint down");
        return criticReplies[calls.critic++];
      },
      defender: async () => {
        if (throwOn === "defender") throw new Error("defender endpoint down");
        return defenderReplies[calls.defender++];
      },
      judge: async (prompt) => {
        calls.judgePrompt = prompt;
        if (throwOn === "judge") throw new Error("judge endpoint down");
        calls.judge += 1;
        return judgeReply;
      }
    }
  };
}

test("a full debate: two rounds, the defender answers by id, the judge's outcome and scores are recorded; calls = 2R + 1", async () => {
  const { ask, calls } = asks({
    criticReplies: [critic("Line 2 subtracts."), critic("The caller does not compensate.")],
    defenderReplies: [defender([{ to: "A1", text: "It is intended." }]), defender([{ to: "A2", text: "The caller adds it back." }])]
  });
  const record = await runFindingDebate({ target, ask, verify: () => true, excerpt: () => "2\treturn a - b;", code: "CODE", rounds: 2 });
  assert.equal(record.outcome, "upheld");
  assert.equal(record.critic_quality, 4);
  assert.equal(record.defender_quality, 2);
  assert.equal(record.rounds, 2);
  assert.equal(record.calls, 5, "2 × 2 + 1");
  assert.deepEqual(calls, { ...calls, critic: 2, defender: 2, judge: 1 });
  assert.match(calls.judgePrompt, /2\treturn a - b;/, "the judge reads the cited code");
  assert.match(calls.judgePrompt, /— Round 2/, "the transcript the judge reads holds both rounds");
  assert.match(calls.judgePrompt, /A2: The caller does not compensate\./, "round 2 points continue the ids");
});

test("a reply that names no point is a non-answer the judge is TOLD about", async () => {
  const { ask, calls } = asks({ criticReplies: [critic("Line 2 subtracts.")], defenderReplies: [defender([{ to: "A9", text: "This is fine." }])] });
  const record = await runFindingDebate({ target, ask, verify: () => true, rounds: 1 });
  assert.deepEqual(record.nonAnswers, [{ round: 1, to: "A9", reason: "unknown-point" }]);
  assert.deepEqual(record.unanswered, ["A1"]);
  assert.match(calls.judgePrompt, /NON-ANSWER \(unknown-point\)/);
  assert.match(calls.judgePrompt, /point A1 was left UNANSWERED/);
});

test("a repeated reply in round 2 is recorded as a non-answer", async () => {
  const same = "It is intended behaviour for this API and the callers rely on it.";
  const { ask } = asks({
    criticReplies: [critic("Line 2 subtracts."), critic("Still subtracts, and the doc says add.")],
    defenderReplies: [defender([{ to: "A1", text: same }]), defender([{ to: "A1", text: same }])]
  });
  const record = await runFindingDebate({ target, ask, verify: () => true, rounds: 2 });
  assert.deepEqual(record.nonAnswers, [{ round: 2, to: "A1", reason: "repeat" }]);
  assert.deepEqual(record.unanswered, ["A2"]);
});

test("a concession ends the debate: no round-2 call, and the judge is called with it in the transcript", async () => {
  const { ask, calls } = asks({ criticReplies: [critic("Line 2 subtracts.")], defenderReplies: [defender([{ to: "A1", text: "You are right." }], true)] });
  const record = await runFindingDebate({ target, ask, verify: () => true, rounds: 2 });
  assert.equal(record.ended, "concede");
  assert.equal(record.calls, 3, "critic, defender, judge — no second round");
  assert.equal(calls.critic, 1);
  assert.match(calls.judgePrompt, /the defender CONCEDES/);
});

test("a critic that withdraws ends the debate with no judge call; the finding is kept", async () => {
  const { ask, calls } = asks({ criticReplies: ['{"withdraw": true}'], defenderReplies: [] });
  const record = await runFindingDebate({ target, ask, verify: () => true, rounds: 2 });
  assert.equal(record.outcome, "withdrawn");
  assert.equal(calls.judge, 0);
  assert.match(debateNote(record), /the critic withdrew the finding \(kept, as written — not removed\)/);
});

test("a defender's quote is CHECKED: a quote that is not there is marked unverified and the judge sees it", async () => {
  const { ask, calls } = asks({
    criticReplies: [critic("Line 2 subtracts.")],
    defenderReplies: [defender([{ to: "A1", text: "See the guard.", evidence: { file: "a.js", line_start: 2, line_end: 2, quote: "if (a < 0) throw" } }])]
  });
  const record = await runFindingDebate({ target, ask, verify: () => false, rounds: 1 });
  assert.equal(record.unverifiedEvidence, 1);
  assert.match(calls.judgePrompt, /quoted evidence for A1 does NOT appear at the cited location/);
});

test("a failed call ends THAT finding's debate as unresolved with the reason; nothing throws", async () => {
  for (const [who, text] of [["critic", "critic call failed: critic endpoint down"], ["defender", "defender call failed: defender endpoint down"], ["judge", "judge call failed: judge endpoint down"]]) {
    const { ask } = asks({ criticReplies: [critic("p")], defenderReplies: [defender([{ to: "A1", text: "t" }])], throwOn: who });
    const record = await runFindingDebate({ target, ask, verify: () => true, rounds: 1 });
    assert.equal(record.outcome, "unresolved", who);
    assert.equal(record.rationale, text);
    assert.equal(debateNote(record), `Debate: unresolved — ${text}`);
  }
});

test("an unreadable judge is unresolved with that reason", async () => {
  const { ask } = asks({ criticReplies: [critic("p")], defenderReplies: [defender([{ to: "A1", text: "t" }])], judgeReply: "I think it is fine." });
  const record = await runFindingDebate({ target, ask, verify: () => true, rounds: 1 });
  assert.equal(record.outcome, "unresolved");
  assert.equal(debateNote(record), "Debate: unresolved — the judge's reply could not be read");
});

test("the ceiling holds: F findings × (2R + 1) calls at most, however long the models keep talking", async () => {
  let n = 0;
  const ask = {
    critic: async () => critic(`point ${++n}`),
    defender: async () => defender([{ to: "A1", text: `reply ${++n}` }]),
    judge: async () => judge()
  };
  const r = review([finding({ title: "one" }), finding({ title: "two" })]);
  const debate = await runDebate({ review: r, targets: debateTargets(r, 2), ask, verify: () => true, rounds: 3 });
  assert.equal(debate.findings.length, 2);
  assert.ok(debate.calls <= 2 * (2 * 3 + 1), `${debate.calls} calls`);
  assert.equal(debate.ceiling, 14);
});

// ── the judge only adds lines ────────────────────────────────────────────────────────────────────────────────────

test("applyDebate: a rejected finding stays at its severity and confidence and gains a note; verdict and next steps are untouched", () => {
  const r = review([finding(), finding({ severity: "low", title: "other" })]);
  const record = { index: 0, title: "add subtracts", outcome: "rejected", critic_quality: 2, defender_quality: 4, rationale: "the caller compensates", ended: "rounds", nonAnswers: [], unanswered: [], unverifiedEvidence: 0, calls: 5 };
  const out = applyDebate(r, { findings: [record] });
  assert.equal(out.findings[0].severity, "high");
  assert.equal(out.findings[0].confidence, 0.8);
  assert.match(out.findings[0].body, /\[Debate: rejected \(critic 2\/5, defender 4\/5\) — the caller compensates\]$/);
  assert.equal(out.findings[1].body, r.findings[1].body, "an undebated finding is untouched");
  assert.equal(out.verdict, r.verdict);
  assert.deepEqual(out.next_steps, r.next_steps);
  assert.equal(r.findings[0].body, "`a - b` where `a + b` is meant", "the input review is not mutated");
  assert.equal(applyDebate(r, null), r);
});

test("renderDebateBlock: the skip line, or the outcomes with the engine's counts", () => {
  assert.deepEqual(renderDebateBlock(null), []);
  assert.deepEqual(renderDebateBlock({ skipped: "Debate skipped: RECKON_DEBATE_JUDGE_MODEL is not set", findings: [] }), ["Debate skipped: RECKON_DEBATE_JUDGE_MODEL is not set"]);
  const block = renderDebateBlock({ calls: 5, ceiling: 15, findings: [{ index: 0, title: "add subtracts", outcome: "upheld", critic_quality: 4, defender_quality: 1, rationale: "quoted", ended: "rounds", nonAnswers: [{}], unanswered: ["A1"], unverifiedEvidence: 1 }] });
  assert.equal(block[0], "Debate: 1 finding(s), 5 model call(s) of at most 15.");
  assert.match(block[1], /add subtracts: upheld \(critic 4\/5, defender 1\/5\) — quoted \[1 non-answer\(s\)\] \[1 point\(s\) unanswered\] \[1 unverified quote\(s\)\]/);
});

test("the report carries the block, and the review's verdict line and findings are those of the same review without it", () => {
  const base = review([finding()]);
  const debated = applyDebate(base, { findings: [{ index: 0, title: "t", outcome: "rejected", critic_quality: 1, defender_quality: 5, rationale: "refuted", ended: "rounds", nonAnswers: [], unanswered: [], unverifiedEvidence: 0, calls: 5 }] });
  const meta = { reviewLabel: "Adversarial Review", targetLabel: "t" };
  const plain = renderReviewResult({ parsed: base, rawOutput: null, parseError: null }, meta);
  const withDebate = renderReviewResult({ parsed: debated, rawOutput: null, parseError: null }, { ...meta, debate: { calls: 5, ceiling: 15, findings: [{ index: 0, title: "t", outcome: "rejected", critic_quality: 1, defender_quality: 5, rationale: "refuted", ended: "rounds", nonAnswers: [], unanswered: [], unverifiedEvidence: 0 }] } });
  assert.match(withDebate, /Debate: 1 finding\(s\), 5 model call\(s\) of at most 15\./);
  assert.equal(withDebate.match(/^Verdict: .*$/m)[0], plain.match(/^Verdict: .*$/m)[0]);
  assert.match(withDebate, /\[high\] add subtracts/, "the severity line is unchanged");
});

// ── end to end: the companion against a local model server, three distinct models ────────────────────────────────

const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const ENV = { RECKON_REVIEW_PANEL: "0", RECKON_CROSS_EXAM: "0", RECKON_SEMANTIC_CLASSIFY: "0" };

function seedChange(cwd) {
  fs.writeFileSync(path.join(cwd, "a.js"), "export function add(a, b) {\n  return a + b;\n}\n", "utf8");
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
  fs.writeFileSync(path.join(cwd, "a.js"), "export function add(a, b) {\n  return a - b;\n}\n", "utf8");
}

/** One server, three seats: the review, the debate's critic and defender (the engine's model), and the judge (its own model). */
function threeSeats(seen) {
  const reviewJson = JSON.stringify({
    verdict: "needs-attention",
    summary: "add subtracts",
    findings: [{ severity: "high", title: "add subtracts", body: "Line 2 returns `a - b`.", file: "a.js", line_start: 2, line_end: 2, confidence: 0.9, recommendation: "use +" }],
    next_steps: ["fix add"]
  });
  return (body) => {
    const parsed = JSON.parse(body);
    const text = (parsed.messages ?? []).map((m) => String(m.content ?? "")).join("\n");
    seen.push({ model: parsed.model, text });
    if (/JUDGE of a structured debate/.test(text)) return textEvents(judge({ outcome: "rejected", critic_quality: 2, defender_quality: 4, rationale: "the caller compensates" }));
    if (/DEFENDER in a structured debate/.test(text)) return textEvents(defender([{ to: "A1", text: "The caller adds the operands back." }]));
    if (/CRITIC in a structured debate/.test(text)) return textEvents(critic("Line 2 returns a - b."));
    return textEvents(reviewJson);
  };
}

test("e2e: --debate on three models — the debate runs, the judge sits on its own model, and the verdict, the severity and the exit status are the flag-off run's", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedChange(cwd);
    const seen = [];
    await withModelServer(threeSeats(seen), async (base) => {
      const env = (extra) => childEnv(cwd, base, { ...ENV, ...extra });
      const off = await runCompanion(["adversarial-review", "--cwd", cwd], { cwd, env: env({}), timeout: 300_000 });
      const callsOff = seen.length;
      const on = await runCompanion(["adversarial-review", "--debate", "--cwd", cwd], { cwd, env: env({ RECKON_DEBATE_JUDGE_MODEL: "judge-x", RECKON_DEBATE_JUDGE_BASE_URL: base, RECKON_DEBATE_JUDGE_API_KEY: "sk-judge-secret" }), timeout: 300_000 });
      const out = `${on.stdout}\n${on.stderr}`;
      assert.match(out, /Debate: up to 5 model call\(s\) \(1 finding\(s\) × \(2 × 2 \+ 1\)\)/, `out=\n${out}`);
      assert.match(out, /Debate: rejected \(critic 2\/5, defender 4\/5\) — the caller compensates/);
      assert.match(out, /Debate: 1 finding\(s\), \d model call\(s\) of at most 5\./);
      const debateSeats = seen.slice(callsOff + 1);
      assert.ok(debateSeats.some((s) => s.model === "judge-x" && /JUDGE of a structured debate/.test(s.text)), "the judge ran on its own model");
      assert.ok(debateSeats.filter((s) => s.model !== "judge-x").every((s) => s.model === "deepseek-v4-pro"), "critic and defender ran on the engine's model");
      assert.ok(debateSeats.length <= 5, `${debateSeats.length} debate calls`);
      assert.doesNotMatch(out, /sk-judge-secret/, "the judge's key appears in no output");
      assert.equal(on.status, off.status, "the exit status is the flag-off run's");
      assert.equal(`${on.stdout}`.match(/^Verdict: .*$/m)[0], `${off.stdout}`.match(/^Verdict: .*$/m)[0]);
      assert.match(on.stdout, /\[high\] add subtracts/, "the severity is untouched by a rejected outcome");
    });
  });
});

test("e2e: the debate does not run when the judge model is the engine's own — the report says why — and the review is otherwise the same", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedChange(cwd);
    const seen = [];
    await withModelServer(threeSeats(seen), async (base) => {
      const r = await runCompanion(["adversarial-review", "--debate", "--cwd", cwd], { cwd, env: childEnv(cwd, base, { ...ENV, RECKON_DEBATE_JUDGE_MODEL: "deepseek-v4-pro" }), timeout: 300_000 });
      assert.match(`${r.stdout}`, /Debate skipped: the judge model deepseek-v4-pro is the same model as the critic and the defender/);
      assert.equal(seen.length, 1, "only the review call — no debate call");
    });
  });
});

test("e2e: --debate on the plain review is refused by name before any call", async () => {
  await withTempWorkspace(async (cwd) => {
    await withModelServer(() => textEvents("x"), async (base, seen) => {
      const r = await runCompanion(["review", "--debate", "--cwd", cwd], { cwd, env: childEnv(cwd, base, ENV), timeout: 120_000 });
      assert.notEqual(r.status, 0);
      assert.match(`${r.stdout}\n${r.stderr}`, /`--debate` is for `adversarial-review`/);
      assert.equal(seen.length, 0);
    });
  });
});
