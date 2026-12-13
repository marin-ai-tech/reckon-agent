// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.166.0 — EACH THING IN A TOOL RESULT IS SAID ONCE. The instrument the old checks lacked: they looked at the
// SHAPE of a tool result (the keys are there) and never at its COST (what the host's model reads). Measured
// before the fix on realistic payloads: a task result was 47 % the summary said again; a review result was the
// first line as prose, the review as an escaped string inside the JSON, and 73 % the reviewer's chain-of-thought
// that the CLI hides unless --verbose. This file drives the real server under both protocol generations with
// realistic sizes and asserts on bytes, repeats and unasked content — the post's "agent tests the agent for cost"
// applied to our own surface.
import test, { after } from "node:test";
import fs from "node:fs";
import { makeTempDir } from "./helpers.mjs";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";

import { runMcpServer, negotiateProtocol, toolResult, taskStatusLine } from "../scripts/lib/mcp-server.mjs";

// The real adapter validates cwd: use an owned existing directory on every OS.
const workspace = makeTempDir("reckon-mcp-said-once-");
after(() => fs.rmSync(workspace, { recursive: true, force: true }));

const rpc = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
async function drive(inputLines, engines) {
  const chunks = [];
  const out = new Writable({ write(c, _e, cb) { chunks.push(Buffer.from(c)); cb(); } });
  await runMcpServer(engines, { stdin: Readable.from(inputLines), stdout: out });
  return Buffer.concat(chunks).toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
const init = (version) => rpc(1, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "guard", version: "0" } });

// Every string the host's model could be shown: the content texts, and every string leaf of the data — the JSON
// text block on an old client, `structuredContent` on a new one — with JSON escaping undone by the parse.
function stringsOf(result) {
  const out = [];
  for (const c of result.content ?? []) {
    if (typeof c.text !== "string") continue;
    let parsed = null;
    try {
      parsed = JSON.parse(c.text);
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === "object") walk(parsed, out);
    else out.push(c.text);
  }
  if (result.structuredContent) walk(result.structuredContent, out);
  return out;
}
function walk(value, out) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => walk(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => walk(v, out));
}

/** A span of `minLen` chars that occurs in two different strings, or inside one string twice — null when none. */
export function repeatedSpan(strings, minLen = 120, step = 40) {
  for (let i = 0; i < strings.length; i += 1) {
    const a = strings[i];
    for (let at = 0; at + minLen <= a.length; at += step) {
      const span = a.slice(at, at + minLen);
      if (a.indexOf(span, at + 1) !== -1) return { span, where: "within one string" };
      for (let j = 0; j < strings.length; j += 1) {
        if (j !== i && strings[j].includes(span)) return { span, where: `strings ${i} and ${j}` };
      }
    }
  }
  return null;
}

const totalChars = (result) => stringsOf(result).reduce((n, s) => n + s.length, 0);

// Realistic sizes: a 2.5 KB task summary, a 3 KB review, a 7 KB chain-of-thought.
const summary = ["DONE — added retry with exponential backoff to client.go and a table-driven test.", ...Array.from({ length: 30 }, (_, i) => `- step ${i + 1}: ${"detail ".repeat(10)}`)].join("\n");
// The real engine returns `rendered` (the whole CLI result: message, changes, verdict, footer) and `summary`
// (the message's FIRST LINE, kept for job titles). Both are here, because the MCP prose must be the former —
// the MVP sent the latter, and the report a task ends with never reached an MCP host.
const rendered = `${summary}\n\nRecorded changes: client.go, client_test.go\nGate: go test ./... passed (1 loop)\n\nVerdict: DONE\ncost: ≈$0.09 this run\n\n▸ Suggested next steps\n- run the suite once more before merging`;
const taskResult = {
  exitStatus: 0,
  summary: "DONE — added retry with exponential backoff to client.go and a table-driven test.",
  rendered,
  iterations: "12/16",
  payload: { editsApplied: 3, touchedFiles: ["client.go", "client_test.go"], diskChangedFiles: [], gate: { passed: true, command: "go test ./...", loops: 1 }, paging: { reads: 8, counted: 0, searches: 3 }, reliability: { fuzzyEdits: 0, focusChainInjections: 1, distillations: 0, restoreFiles: 0 }, costUsdEst: 0.09, verdict: { reasons: [] } }
};
// Distinct lines on purpose: the guard also fires on a passage repeated INSIDE one string, so the fixtures must
// not repeat themselves — a first draft did, and the guard caught its own fixture.
const reviewText = ["## Findings", ...Array.from({ length: 12 }, (_, i) => `${i + 1}. [medium] client.go:${40 + i} — finding ${i + 1}: ${Array.from({ length: 24 }, (_, k) => `word${i * 31 + k * 7}`).join(" ")}`)].join("\n");
const reasoning = Array.from({ length: 200 }, (_, i) => `Step ${i}: consider hunk ${i * 13 % 97}, then ${Array.from({ length: 4 }, (_, k) => `token${(i * 17 + k * 5) % 211}`).join(" ")}.`).join(" ");
const reviewResult = {
  exitStatus: 0,
  payload: { review: "Review", target: { label: "working tree" }, model: "deepseek-v4-flash", thinking: { type: "enabled" }, usage: { prompt_tokens: 9000, completion_tokens: 900 }, reckon: { status: 0, stdout: reviewText, reasoning: [reasoning] }, coverage: { excludedFiles: [], diffOmitted: false }, costLine: "cost: ≈$0.01 this run", costUsdEst: 0.01 },
  rendered: `# Review\n\n${reviewText}\n\ncost: ≈$0.01 this run`,
  summary: "## Findings"
};
const dryRunFindings = Array.from({ length: 25 }, (_, i) => ({ level: "ok", area: "brief", text: `  • requirement ${i + 1}: ${Array.from({ length: 16 }, (_, k) => `part${i * 23 + k * 3}`).join(" ")}` }));
const dryRunResult = { ok: true, counts: { errors: 0, warnings: 0, ok: 25 }, findings: dryRunFindings, report: { brief: { parts: dryRunFindings.map((f) => f.text.trim()) } } };
const engines = {
  executeTaskRun: async () => taskResult,
  executeReviewRun: async () => reviewResult,
  preflightTaskRun: async () => dryRunResult
};
const calls = (reviewArgs = {}) => [
  rpc(2, "tools/call", { name: "reckon_task", arguments: { prompt: "add retry", cwd: workspace, write: true } }),
  rpc(3, "tools/call", { name: "reckon_review", arguments: { cwd: workspace, ...reviewArgs } }),
  rpc(4, "tools/call", { name: "reckon_task", arguments: { prompt: "add retry", cwd: workspace, write: true, dry_run: true } })
];

test("negotiateProtocol: the client's version when supported, else the latest; the server remembers it", () => {
  assert.equal(negotiateProtocol("2024-11-05"), "2024-11-05");
  assert.equal(negotiateProtocol("2025-06-18"), "2025-06-18");
  assert.equal(negotiateProtocol("2030-01-01"), "2025-06-18", "unknown → our latest, per the spec");
  assert.equal(negotiateProtocol(undefined), "2025-06-18");
});

test("toolResult: prose in content, data beside it — structuredContent for a 2025-06-18 client, a JSON text block for an older one, never the prose inside the data", () => {
  const modern = toolResult({ protocolVersion: "2025-06-18" }, { text: "hello", data: { a: 1 } });
  assert.deepEqual(modern, { content: [{ type: "text", text: "hello" }], structuredContent: { a: 1 } });
  const legacy = toolResult({ protocolVersion: "2024-11-05" }, { text: "hello", data: { a: 1 } });
  assert.deepEqual(legacy, { content: [{ type: "text", text: "hello" }, { type: "text", text: '{"a":1}' }] });
  assert.equal(taskStatusLine({ done: false, notDoneReasons: ["gate-red", "held-out-red"], gate: { passed: false, command: "npm test", loops: 3 }, edits: 4, changedFiles: ["a", "b", "c"], iterations: "16/16", costUsdEst: 0.3 }),
    "NOT DONE (gate-red, held-out-red) · gate RED: npm test (3 loops) · 4 edits in 3 files · 16/16 iterations · ≈$0.30 est.");
  assert.equal(taskStatusLine({ done: true, edits: 1, changedFiles: ["a"] }), "DONE · 1 edit in 1 file");
});

test("repeatedSpan: fires on the defect's shape and stays quiet on distinct text", () => {
  const twice = "x".repeat(50) + summary + "y".repeat(10) + summary;
  assert.ok(repeatedSpan([twice]), "the same passage twice inside one string");
  assert.ok(repeatedSpan([summary, `prefix ${summary}`]), "…or across two strings");
  assert.equal(repeatedSpan([summary, reviewText]), null, "two different texts share no 120-char span");
  assert.equal(repeatedSpan(["short", "short"]), null, "below the span size nothing counts — a repeated status word is not the defect");
});

for (const version of ["2024-11-05", "2025-06-18"]) {
  test(`under ${version}: no tool result says a thing twice, the review is the whole review, and the chain-of-thought stays out unless asked`, async () => {
    const messages = await drive([init(version), ...calls()], engines);
    assert.equal(messages.find((m) => m.id === 1).result.protocolVersion, version, "the client's version is echoed");
    const modern = version >= "2025-06-18";
    for (const id of [2, 3, 4]) {
      const result = messages.find((m) => m.id === id).result;
      const rep = repeatedSpan(stringsOf(result));
      assert.equal(rep, null, `call ${id}: a passage is said twice (${rep?.where}): ${JSON.stringify(rep?.span?.slice(0, 60))}`);
      if (modern) {
        assert.equal(result.content.length, 1, `call ${id}: one prose block`);
        assert.ok(result.structuredContent && typeof result.structuredContent === "object", `call ${id}: the data rides structuredContent`);
      } else {
        assert.equal(result.content.length, 2, `call ${id}: prose + a JSON text block for a client that predates structuredContent`);
        assert.equal(result.structuredContent, undefined);
        assert.doesNotThrow(() => JSON.parse(result.content[1].text));
      }
    }
    // The task: the prose is the engine's rendered result — the whole report, not its first line — and the data
    // has the fields, not the prose.
    const task = messages.find((m) => m.id === 2).result;
    assert.equal(task.content[0].text, rendered, "the MCP host reads what a CLI user reads");
    const taskData = modern ? task.structuredContent : JSON.parse(task.content[1].text);
    assert.equal(taskData.summary, undefined);
    assert.deepEqual(taskData.changed_files, ["client.go", "client_test.go"]);
    assert.equal(taskData.gate.command, "go test ./...");
    const taskChars = totalChars(task);
    assert.ok(taskChars < rendered.length + 700, `the task result is the rendered report plus a few hundred chars of data, not ${taskChars} (rendered ${rendered.length})`);
    // The review: the prose is the rendered review (not its first line); the data carries no review text and no reasoning.
    const review = messages.find((m) => m.id === 3).result;
    assert.match(review.content[0].text, /^# Review\n\n## Findings\n1\. \[medium\] client\.go:40/);
    const reviewData = modern ? review.structuredContent : JSON.parse(review.content[1].text);
    assert.equal(reviewData.reckon.stdout, undefined, "the review text is not inside the data too");
    assert.equal(reviewData.reckon.reasoning, undefined, "the chain-of-thought is not sent unasked");
    assert.equal(reviewData.usage.prompt_tokens, 9000, "the data still carries what the host can use");
    assert.ok(!stringsOf(review).some((s) => s.includes("Step 0: consider hunk")), "no reasoning anywhere in the result");
    assert.ok(totalChars(review) < reviewResult.rendered.length + 600, `the review result is the review plus a little data, not ${totalChars(review)}`);
    // The dry run: the findings ARE the prose; the data is counts + report.
    const dry = messages.find((m) => m.id === 4).result;
    const dryData = modern ? dry.structuredContent : JSON.parse(dry.content[1].text);
    assert.equal(dryData.findings, undefined, "the findings are the text; the data does not list them again");
    assert.equal(dryData.dry_run, true);
    assert.equal(dryData.report.brief.parts, 25, "the parts are listed in the prose; the data carries their count");
  });
}

test("reckon_review verbose=true is the one way the chain-of-thought travels — and it still is not said twice", async () => {
  const messages = await drive([init("2025-06-18"), ...calls({ verbose: true })], engines);
  const review = messages.find((m) => m.id === 3).result;
  assert.deepEqual(review.structuredContent.reckon.reasoning, [reasoning], "asked for, delivered");
  assert.equal(repeatedSpan(stringsOf(review)), null);
});

// The measurement itself is a guard: the shapes that shipped the defect must fail it. Pinned so the detector
// cannot rot into a pass-through — a check that cannot fail is not a check.
test("the pre-3.166 shapes fail this guard", () => {
  const legacyTask = { content: [{ type: "text", text: summary }, { type: "text", text: JSON.stringify({ done: true, summary }) }] };
  assert.ok(repeatedSpan(stringsOf(legacyTask)), "summary in the prose AND in the JSON");
  assert.equal(taskResult.summary.length < 100 && !taskResult.summary.includes("Recorded changes"), true, "…and the shipped prose was the first line, without the report");
  const legacyReview = { content: [{ type: "text", text: "## Findings" }, { type: "text", text: JSON.stringify({ reckon: { stdout: reviewText, reasoning: [reasoning] } }) }] };
  assert.ok(stringsOf(legacyReview).some((s) => s.includes("Step 0: consider hunk")), "reasoning unasked");
  assert.equal(legacyReview.content[0].text.length, 11, "and the prose was the first line only");
});
