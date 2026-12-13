// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.157.0 — P2, THE EVIDENCE-BOUND BRIEF JUDGE, and the P4 instrument it is measured with.
//
// Hold #24 abstains on the half of real requirements that name nothing addressable. The literature's answer is
// a judge with artefacts and the readiness review's discipline: a checklist derived from the brief BEFORE the
// work exists (so the work cannot shape it, and the model never sees it), judged AFTER the verdict against the
// diff — never the summary — with every answer anchored to a verbatim quote or downgraded to undecidable.
// Advisory until the corpus has measured it; the rows it writes to the ledger say `via: judge`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  briefJudgeEnabled, buildChecklistPrompt, parseChecklist, deriveBriefChecklist, writeChecklist, readChecklist, checklistPath,
  buildJudgePrompt, parseJudgeOutput, verifyJudgeAnchors, judgeBrief, judgeObligationRows, renderBriefJudgeLines
} from "../scripts/lib/brief-judge.mjs";
import { obligation, appendObligations, completenessVector, writeObligations, readObligations, OBLIGATION_KINDS } from "../scripts/lib/obligations.mjs";
import { writesEngineState } from "../scripts/lib/protected-paths.mjs";
import { TIERS } from "../scripts/lib/tiers.mjs";
import { loadCorpus, measureStructural, measureJudge } from "../scripts/analysis/brief-corpus.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const BRIEF = "Port the timeout handling into src/client.js, and update the README so it documents the new setting.";

test("briefJudgeEnabled: off unless asked, and an explicit off wins; the heavy tiers ask", () => {
  assert.equal(briefJudgeEnabled({}), false);
  assert.equal(briefJudgeEnabled({ RECKON_BRIEF_JUDGE: "1" }), true);
  assert.equal(briefJudgeEnabled({ RECKON_BRIEF_JUDGE: "off" }), false);
  assert.equal(TIERS.deep.flags.RECKON_BRIEF_JUDGE, "1");
  assert.equal(TIERS.campaign.flags.RECKON_BRIEF_JUDGE, "1");
  assert.equal(TIERS.quick.flags.RECKON_BRIEF_JUDGE, undefined, "quick buys no judgment");
});

// ── the checklist ─────────────────────────────────────────────────────────────────────────────────

test("the checklist prompt is derived from the brief ALONE, and the parse caps, de-duplicates and issues the ids", () => {
  const prompt = buildChecklistPrompt({ brief: BRIEF });
  assert.match(prompt, /before any work on it exists/);
  assert.match(prompt, /At most 12 items/);
  assert.ok(prompt.includes(BRIEF));
  const many = { items: Array.from({ length: 20 }, (_, i) => ({ text: `Does the change do thing number ${i + 1}?`, checkable: i % 2 === 0 })) };
  const parsed = parseChecklist(`Here you go:\n${JSON.stringify(many)}\nthanks`);
  assert.equal(parsed.items.length, 12, "capped");
  assert.deepEqual(parsed.items.map((i) => i.id), Array.from({ length: 12 }, (_, i) => `c${i + 1}`), "ids are the engine's, not the model's");
  assert.equal(parsed.items[1].checkable, false);
  const dup = parseChecklist(JSON.stringify({ items: [{ text: "Is the README updated?" }, { text: "is the readme updated?" }, { text: "short" }] }));
  assert.equal(dup.items.length, 1, "case-insensitive de-dup, and a too-short item is dropped");
  assert.equal(parseChecklist("no json here"), null);
  assert.equal(parseChecklist(JSON.stringify({ items: [] })), null);
});

test("deriveBriefChecklist + the file: written under .reckon/, read back, and stamped with the brief it was derived from", async () => {
  await withTempWorkspace(async (cwd) => {
    const derived = await deriveBriefChecklist({ brief: BRIEF, ask: async () => JSON.stringify({ items: [{ text: "Is timeout handling in src/client.js?" }, { text: "Does the README document the setting?" }] }) });
    assert.equal(derived.items.length, 2);
    assert.equal(derived.brief, BRIEF.slice(0, 400), "the brief head travels with the checklist — a resume compares it before reusing");
    const file = writeChecklist(cwd, derived);
    assert.equal(file, checklistPath(cwd));
    assert.equal(writesEngineState(path.relative(cwd, file)), true, "the model cannot write it");
    assert.deepEqual(readChecklist(cwd).items.map((i) => i.text), derived.items.map((i) => i.text));
    assert.equal(readChecklist(path.join(cwd, "nowhere")), null);
    const bad = await deriveBriefChecklist({ brief: BRIEF, ask: async () => "I cannot help with that." });
    assert.match(bad.errored, /required JSON shape/);
    const thrown = await deriveBriefChecklist({ brief: BRIEF, ask: async () => { throw new Error("503"); } });
    assert.match(thrown.errored, /model call failed: 503/);
  });
});

// ── the judgment ──────────────────────────────────────────────────────────────────────────────────

const ITEMS = [
  { id: "c1", text: "Is timeout handling in src/client.js?", checkable: true },
  { id: "c2", text: "Does the README document the setting?", checkable: true },
  { id: "c3", text: "Is the code idiomatic?", checkable: false }
];
const DIFF = "diff --git a/src/client.js b/src/client.js\n+export function call({ timeout = 5000 } = {}) { return timeout; }\n";

test("the judge prompt reads the work and never the summary", () => {
  const prompt = buildJudgePrompt({ brief: BRIEF, items: ITEMS, diffExcerpt: DIFF, touchedFiles: ["src/client.js"], gateTail: "ok 3 tests", portCoverage: "" });
  assert.match(prompt, /You never see the/);
  assert.match(prompt, /author's summary/);
  assert.match(prompt, /c1: Is timeout handling in src\/client\.js\?/);
  assert.match(prompt, /c3: Is the code idiomatic\? \(marked not checkable by code\)/);
  assert.ok(prompt.includes("timeout = 5000"));
  assert.equal(/summary:/i.test(prompt), false, "there is no summary slot in the material");
});

test("verifyJudgeAnchors: a quote that resolves keeps the verdict; one that does not downgrades it; the judge cannot add items", () => {
  const material = [BRIEF, "src/client.js", "ok 3 tests", DIFF].join("\n");
  const parsed = parseJudgeOutput(JSON.stringify({ items: [
    { id: "c1", verdict: "satisfied", evidence: "timeout = 5000 } = {}) { return timeout; }", note: "the default is there" },
    { id: "c2", verdict: "unsatisfied", evidence: "README.md was rewritten with the setting", note: "invented" },
    { id: "c9", verdict: "satisfied", evidence: "timeout = 5000 } = {}) { return timeout; }" },
    { id: "c3", verdict: "excellent", evidence: "" }
  ] }));
  const judged = verifyJudgeAnchors(parsed, material, ITEMS);
  assert.deepEqual(judged.map((j) => [j.id, j.verdict, j.anchored]), [["c1", "satisfied", true], ["c2", "undecidable", false], ["c3", "undecidable", false]]);
  assert.match(judged[1].note, /claimed unsatisfied without a quote that resolves/);
  assert.equal(judged.some((j) => j.id === "c9"), false, "an id the checklist never issued is dropped");
  // An unanswered item is undecidable, not missing — the record has every item.
  const partial = verifyJudgeAnchors(parseJudgeOutput(JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence: "timeout = 5000 } = {}) { return timeout; }" }] })), material, ITEMS);
  assert.deepEqual(partial.map((j) => j.verdict), ["satisfied", "undecidable", "undecidable"]);
  assert.equal(partial[1].note, "not answered");
  // A short quote (< 12 characters) is not an anchor even when it appears.
  const short = verifyJudgeAnchors(parseJudgeOutput(JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence: "timeout" }] })), material, ITEMS);
  assert.equal(short[0].verdict, "undecidable");
});

// v3.159.2 (harness `CJ4` / `CJ5`): the anchor searched the JOINED material, and squash() turns the joining
// newline into a space — so a quote stitched across two artefacts was verbatim in the haystack and fabricated
// all the same. Per artefact now. And the 12-character floor forced "README.md" — exact, true evidence in the
// changed list — to undecidable; short evidence anchors when it IS a touched file name, whole, never a fragment.
test("verifyJudgeAnchors: a quote spanning two artefacts never anchors; one spanning a newline inside the diff does", () => {
  const brief = "Add the retry flag and cover it with a test.";
  const files = ["README.md", "client.go"];
  const diff = "diff --git a/README.md b/README.md\n+## Retry flag\n+Set RETRY_MAX to bound the attempts.\n";
  const material = [brief, ...files, "PASS 3 tests", diff];
  const judge = (evidence) => verifyJudgeAnchors(parseJudgeOutput(JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence }] })), material, [ITEMS[0]], { exactNames: files })[0];
  // The harness's stitch: the brief's last words followed by the first touched file — never together anywhere.
  assert.equal(judge("with a test. README.md client.go").verdict, "undecidable", "a seam is not an artefact");
  // A quote across a newline INSIDE the diff is one artefact and anchors.
  assert.equal(judge("## Retry flag +Set RETRY_MAX").verdict, "satisfied");
  // …and the old joined-string path is the mutation the pin refuses: a plain string is ONE artefact.
  assert.equal(verifyJudgeAnchors(parseJudgeOutput(JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence: "with a test. README.md" }] })), `${brief}\nREADME.md`, [ITEMS[0]])[0].verdict, "satisfied", "a caller passing one string gets one artefact — its own choice");
});

test("verifyJudgeAnchors: short evidence anchors only when it IS a touched file name — whole, never a fragment", () => {
  const files = ["docs/README.md", "pkg/client.go"];
  const material = ["Update the README and port the client.", ...files, "PASS"];
  const judge = (evidence) => verifyJudgeAnchors(parseJudgeOutput(JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence }] })), material, [ITEMS[0]], { exactNames: files })[0];
  assert.equal(judge("README.md").verdict, "satisfied", "the basename of a touched file is exact evidence");
  assert.equal(judge("docs/README.md").verdict, "satisfied", "so is the whole path");
  assert.equal(judge("README").verdict, "undecidable", "a fragment of a name is not");
  assert.equal(judge("client").verdict, "undecidable");
  assert.equal(judge("PASS").verdict, "undecidable", "a short quote that is not a file name stays under the floor");
  // Without the touched list nothing short anchors — the floor is the rule, the names the one exception.
  assert.equal(verifyJudgeAnchors(parseJudgeOutput(JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence: "README.md" }] })), material, [ITEMS[0]])[0].verdict, "undecidable");
});

test("judgeBrief end to end: counts, downgrades, and the honest failures", async () => {
  const answer = JSON.stringify({ items: [
    { id: "c1", verdict: "satisfied", evidence: "timeout = 5000 } = {}) { return timeout; }" },
    { id: "c2", verdict: "unsatisfied", evidence: "src/client.js", note: "only the client changed" },
    { id: "c3", verdict: "undecidable", evidence: "", note: "taste" }
  ] });
  const r = await judgeBrief({ brief: BRIEF, items: ITEMS, diffExcerpt: DIFF, touchedFiles: ["src/client.js"], gateTail: "", portCoverage: "", ask: async () => answer });
  assert.deepEqual(r.counts, { satisfied: 1, unsatisfied: 1, undecidable: 1 });
  assert.equal(r.downgraded, 0);
  assert.equal(r.items[1].anchored, true, "a changed-files line is material too");
  // Through the real entry point, not the anchor function: two touched files stitched into one quote must not
  // anchor, which is only true if judgeBrief hands the files over as SEPARATE artefacts — the unit rows above
  // build the fields themselves and could not tell (calibration said so).
  const stitched = await judgeBrief({ brief: BRIEF, items: [ITEMS[0]], diffExcerpt: "", touchedFiles: ["README.md", "client.go"], gateTail: "", ask: async () => JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence: "README.md client.go" }] }) });
  assert.equal(stitched.items[0].verdict, "undecidable", "two file names never appeared together in one artefact");
  const whole = await judgeBrief({ brief: BRIEF, items: [ITEMS[0]], diffExcerpt: "", touchedFiles: ["README.md", "client.go"], gateTail: "", ask: async () => JSON.stringify({ items: [{ id: "c1", verdict: "satisfied", evidence: "client.go" }] }) });
  assert.equal(whole.items[0].verdict, "satisfied", "…while one whole file name is exact evidence");
  assert.equal(await judgeBrief({ brief: BRIEF, items: [], ask: async () => answer }), null, "no checklist, no judgment");
  assert.match((await judgeBrief({ brief: BRIEF, items: ITEMS, ask: async () => "nope" })).errored, /required JSON shape/);
  assert.match((await judgeBrief({ brief: BRIEF, items: ITEMS, ask: async () => { throw new Error("timeout"); } })).errored, /model call failed/);
});

test("the ledger rows say `via: judge`, join the vector last, and replace their earlier selves on a re-judge", async () => {
  await withTempWorkspace(async (cwd) => {
    const r = await judgeBrief({ brief: BRIEF, items: ITEMS, diffExcerpt: DIFF, touchedFiles: ["src/client.js"], gateTail: "", ask: async () => JSON.stringify({ items: [
      { id: "c1", verdict: "satisfied", evidence: "timeout = 5000 } = {}) { return timeout; }" },
      { id: "c2", verdict: "unsatisfied", evidence: "src/client.js" },
      { id: "c3", verdict: "undecidable" }
    ] }) });
    const rows = judgeObligationRows(r, obligation);
    assert.deepEqual(rows.map((x) => [x.kind, x.status, x.via]), [["judged", "met", "judge"], ["judged", "open", "judge"], ["judged", "unjudged", "judge"]]);
    assert.ok(OBLIGATION_KINDS.includes("judged"));
    // The engine's own rows first; the judge's after everything the engine established itself.
    writeObligations(cwd, { entries: [obligation({ kind: "brief-part", id: "port it", status: "met" })] });
    const appended = appendObligations(cwd, rows, { replaceKind: "judged" });
    assert.equal(appended.vector, "brief 1/1 · judged 1/2 (1 unjudged)");
    assert.equal(appended.file, ".reckon/obligations.json");
    // A second judgment replaces the first's rows rather than stacking them.
    const again = appendObligations(cwd, rows.slice(0, 1), { replaceKind: "judged" });
    assert.equal(readObligations(cwd).entries.filter((e) => e.kind === "judged").length, 1);
    assert.equal(again.vector, "brief 1/1 · judged 1/1");
    assert.equal(appendObligations(path.join(cwd, "empty"), [], {}), null);
    assert.deepEqual(judgeObligationRows({ errored: "x" }, obligation), []);
    assert.equal(completenessVector(rows), "judged 1/2 (1 unjudged)");
  });
});

test("renderBriefJudgeLines: judgment, not proof — the unsatisfied items with their quotes, and the downgrade count", async () => {
  const r = await judgeBrief({ brief: BRIEF, items: ITEMS, diffExcerpt: DIFF, touchedFiles: ["src/client.js"], gateTail: "", ask: async () => JSON.stringify({ items: [
    { id: "c1", verdict: "satisfied", evidence: "not in the material at all" },
    { id: "c2", verdict: "unsatisfied", evidence: "src/client.js" }
  ] }) });
  const lines = renderBriefJudgeLines(r);
  assert.match(lines[0], /^🧾 Brief coverage \(judgment, not proof — the verdict above is authoritative\): 0 satisfied, 1 unsatisfied, 2 undecidable of 3 \(1 answer\(s\) downgraded/);
  assert.match(lines[1], /unsatisfied: Does the README document the setting\? — "src\/client\.js"/);
  assert.deepEqual(renderBriefJudgeLines(null), []);
  assert.match(renderBriefJudgeLines({ errored: "503" })[0], /errored \(503\) — skipped; the verdict above is unaffected/);
});

// ── the seam ──────────────────────────────────────────────────────────────────────────────────────

test("the seam: the checklist is derived before the run and never reaches the model; the judge runs after the verdict and is not a verdict signal", () => {
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  const deriveAt = companion.indexOf("let briefChecklist = null;");
  const runAt = companion.indexOf("let agentResult;\n  if (evolveActive) {");
  const verdictAt = companion.indexOf("let verdict = buildRunVerdict(verdictSignals);");
  const judgeAt = companion.indexOf("let briefJudge = null;");
  assert.ok(deriveAt > 0 && runAt > deriveAt, "derived BEFORE the run starts");
  assert.ok(verdictAt > runAt && judgeAt > verdictAt, "judged AFTER the verdict");
  assert.doesNotMatch(companion.slice(companion.indexOf("const verdictSignals = {"), verdictAt), /briefJudge|briefChecklist/, "advisory: not a verdict signal");
  assert.doesNotMatch(companion, /runAgent\([^;]*briefChecklist|childRunOptions\([^;]*briefChecklist|initialMessages[^;]*briefChecklist/s, "the checklist is never handed to the model");
  assert.match(companion, /prior\.brief === String\(briefText \?\? ""\)\.slice\(0, 400\)/, "a checklist for a different brief is not reused");
  assert.equal((companion.match(/^\s+briefJudge,$/gm) ?? []).length, 2, "both report sites carry it");
  const agent = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(agent, /brief-judge|briefChecklist|BRIEF_JUDGE/, "the agent loop knows nothing of it");
});

// ── the P4 instrument ─────────────────────────────────────────────────────────────────────────────

test("brief-corpus: the seed loads, its ids are unique, and the structural half is a regression guard on it", () => {
  const rows = loadCorpus();
  assert.ok(rows.length >= 30, `the seed carries the campaign's labelled rows (${rows.length})`);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "ids are unique");
  const s = measureStructural(rows);
  assert.equal(s.falseArm, 0, `false arms on the seed: ${JSON.stringify(s.rows.filter((r) => r.armed && !r.want).map((r) => r.id))}`);
  assert.equal(s.missed, 0, `misses on the seed: ${JSON.stringify(s.rows.filter((r) => !r.armed && r.want).map((r) => r.id))}`);
  assert.equal(s.targetRecall, 1);
});

test("brief-corpus: the arithmetic, on a corpus where the answers are known", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "corpus-")), "c.jsonl");
  fs.writeFileSync(file, [
    JSON.stringify({ id: "a", lang: "en", brief: "Add retry to src/client.js and update the README.", arm: true, targets: ["src/client.js", "README"] }),
    JSON.stringify({ id: "b", lang: "en", brief: "Fix the null pointer in EcmClient.getUuid.", arm: false, targets: [] }),
    // A deliberately WRONG label, so the miss/false-arm arithmetic is exercised rather than assumed.
    JSON.stringify({ id: "c", lang: "en", brief: "Why does the parser fail on empty input?", arm: true, targets: [] })
  ].join("\n"), "utf8");
  const s = measureStructural(loadCorpus(file));
  assert.deepEqual([s.armed, s.shouldArm, s.truePos, s.falseArm, s.missed], [1, 2, 1, 0, 1]);
  assert.equal(s.armPrecision, 1);
  assert.equal(s.armRecall, 0.5);
  assert.equal(s.targetRecall, 1, "both of row a's targets are named by its parts");
  // The judge half: labels against a fake judge — agreement counts, abstention counts against.
  const labelled = [{ id: "r", lang: "en", brief: BRIEF, arm: true, targets: [], work: { touchedFiles: ["src/client.js"], diffExcerpt: DIFF, gateTail: "" }, labels: { "Is timeout handling in src/client.js?": "satisfied", "Does the README document the setting?": "unsatisfied" } }];
  const j = await measureJudge(labelled, {
    judge: async ({ items }) => ({ items: items.map((it, i) => ({ ...it, verdict: i === 0 ? "satisfied" : "undecidable", anchored: i === 0 })), counts: {} })
  });
  assert.deepEqual([j.labelled, j.items, j.agreed, j.undecidable, j.alignment], [1, 2, 1, 1, 0.5]);
  assert.throws(() => { fs.writeFileSync(file, '{"brief":"x"}\n', "utf8"); loadCorpus(file); }, /needs "brief" and "arm"/);
});
