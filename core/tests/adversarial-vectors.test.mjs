// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.177.0 (OpenSpec change `review-debate`, part A): a critic that returns `findings: []` has said nothing checkable. With
// RECKON_ADVERSARIAL_VECTORS=N each critic must ACCOUNT for N failure hypotheses — a finding or an anchored `examined`
// entry — and the engine counts what it can verify. N is attempts, not a quota; a shortfall is a report line, never a verdict.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { adversarialVectorsDirective, countAccounted, describeVectorShortfall, resolveAdversarialVectors } from "../scripts/lib/adversarial-vectors.mjs";
import { fileLineCountFs } from "../scripts/lib/quote-integrity.mjs";
import { renderReviewResult } from "../scripts/lib/render.mjs";
import { withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

const lines = (map) => (file) => (file in map ? map[file] : null);
const examined = (file, start, end, hypothesis) => ({ hypothesis, file, line_start: start, line_end: end, why_it_does_not_hold: "guarded" });

test("resolveAdversarialVectors: an integer 1..10, anything else is off", () => {
  assert.equal(resolveAdversarialVectors({}), 0);
  assert.equal(resolveAdversarialVectors({ RECKON_ADVERSARIAL_VECTORS: "0" }), 0);
  assert.equal(resolveAdversarialVectors({ RECKON_ADVERSARIAL_VECTORS: "abc" }), 0);
  assert.equal(resolveAdversarialVectors({ RECKON_ADVERSARIAL_VECTORS: "4" }), 4);
  assert.equal(resolveAdversarialVectors({ RECKON_ADVERSARIAL_VECTORS: "99" }), 10);
});

test("the directive: off is the empty string (the prompt stays byte-identical); on states attempts-not-findings and the anchor rule", () => {
  assert.equal(adversarialVectorsDirective(0), "");
  const d = adversarialVectorsDirective(4);
  assert.match(d, /at least 4 distinct failure hypotheses/);
  assert.match(d, /counts ATTEMPTS, not findings/);
  assert.match(d, /Never invent a finding to reach 4/);
  assert.match(d, /"examined" array/);
});

test("countAccounted: one finding whose quote is in the tree plus three anchored examined entries is four", () => {
  const review = {
    findings: [{ title: "f" }],
    examined: [examined("a.js", 1, 3, "h1"), examined("a.js", 10, 12, "h2"), examined("b.js", 1, 1, "h3")]
  };
  const r = countAccounted({ review, flagged: [], lineCount: lines({ "a.js": 40, "b.js": 5 }), required: 4 });
  assert.equal(r.accounted, 4);
  assert.equal(r.shortfall, false);
});

test("countAccounted: prose is not accounting — a ghost file, a range past the end, no anchor and a repeat do not count", () => {
  const review = {
    findings: [],
    examined: [
      examined("src/ghost.js", 1, 2, "ghost"),
      examined("a.js", 5, 99, "past the end"),
      { hypothesis: "no anchor at all", why_it_does_not_hold: "trust me" },
      examined("a.js", 1, 2, "fine"),
      examined("a.js", 3, 4, "FINE  ")
    ]
  };
  const r = countAccounted({ review, flagged: [], lineCount: lines({ "a.js": 10 }), required: 3 });
  assert.equal(r.accounted, 1);
  assert.deepEqual(r.rejected.map((x) => x.reason), ["file-missing", "out-of-range", "no-anchor", "duplicate"]);
  assert.equal(r.shortfall, true);
  assert.equal(describeVectorShortfall({ ...r, key: "security" }), "Critic security accounted for 1 of 3 required failure hypotheses (4 unanchored, out of range or repeated).");
});

test("countAccounted: a finding whose quote failed the integrity check does not count; no finding is a valid answer when the hypotheses are anchored", () => {
  const flagged = countAccounted({ review: { findings: [{}, {}], examined: [] }, flagged: [{ index: 0 }], lineCount: lines({}), required: 2 });
  assert.equal(flagged.accounted, 1);
  assert.equal(flagged.shortfall, true);
  const sound = countAccounted({
    review: { findings: [], examined: [examined("a.js", 1, 1, "x"), examined("a.js", 2, 2, "y"), examined("a.js", 3, 3, "z")] },
    flagged: [],
    lineCount: lines({ "a.js": 9 }),
    required: 3
  });
  assert.equal(sound.accounted, 3);
  assert.equal(sound.shortfall, false);
});

test("describeVectorShortfall: nothing to say without a shortfall", () => {
  assert.equal(describeVectorShortfall({ shortfall: false }), null);
  assert.equal(describeVectorShortfall(null), null);
});

test("fileLineCountFs: the tree's line count, null for a missing file or a path that escapes the repo", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "a.js"), "one\ntwo\nthree\n", "utf8");
    assert.equal(fileLineCountFs(cwd, "a.js"), 4);
    assert.equal(fileLineCountFs(cwd, "nope.js"), null);
    assert.equal(fileLineCountFs(cwd, "../outside.js"), null);
    assert.equal(fileLineCountFs(cwd, ""), null);
  });
});

test("the report carries the shortfall line; a review without one is unchanged", () => {
  const parsed = { parsed: { verdict: "approve", summary: "sound", findings: [], next_steps: [] }, rawOutput: null, parseError: null };
  const meta = { reviewLabel: "Adversarial Review", targetLabel: "t" };
  const plain = renderReviewResult(parsed, meta);
  const short = renderReviewResult(parsed, { ...meta, vectors: [{ key: "correctness", required: 3, accounted: 1, rejected: [], shortfall: true }] });
  assert.match(short, /Critic correctness accounted for 1 of 3 required failure hypotheses\./);
  assert.equal(renderReviewResult(parsed, { ...meta, vectors: [{ key: "x", required: 3, accounted: 3, rejected: [], shortfall: false }] }), plain);
});

// ── end to end: the companion against a local model server ───────────────────────────────────────────────────────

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

test("e2e: with the flag a critic is told to account for N hypotheses, the report carries the shortfall, and the verdict is the flag-off run's", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedChange(cwd);
    const review = { verdict: "approve", summary: "no finding", findings: [], next_steps: [], examined: [{ hypothesis: "ghost", file: "ghost.js", line_start: 1, line_end: 1, why_it_does_not_hold: "n/a" }] };
    const prompts = [];
    await withModelServer((body) => {
      prompts.push(body);
      return textEvents(JSON.stringify(review));
    }, async (base) => {
      const run = async (extra) => runCompanion(["adversarial-review", "--cwd", cwd], { cwd, env: childEnv(cwd, base, { ...ENV, ...extra }), timeout: 300_000 });
      const off = await run({});
      const on = await run({ RECKON_ADVERSARIAL_VECTORS: "3" });
      const offOut = `${off.stdout}\n${off.stderr}`;
      const onOut = `${on.stdout}\n${on.stderr}`;
      assert.doesNotMatch(prompts[0], /failure hypotheses/, "flag off: the prompt does not mention them");
      assert.match(prompts[1], /at least 3 distinct failure hypotheses/, "flag on: the critic is told");
      assert.doesNotMatch(offOut, /required failure hypotheses/);
      assert.match(onOut, /Critic deepseek-v4-pro accounted for 0 of 3 required failure hypotheses \(1 unanchored, out of range or repeated\)\./, `out=\n${onOut}`);
      assert.equal(on.status, off.status, "a shortfall changes no exit status");
      assert.match(onOut, /Verdict: approve/);
      assert.match(offOut, /Verdict: approve/);
    });
  });
});
