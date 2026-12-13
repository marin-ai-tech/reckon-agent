// SPDX-License-Identifier: AGPL-3.0-or-later
// The boundary of the v3.49.0 subtraction — harness v3.49.0-residual report, reproduced live three ways (S8, and
// S3 run three times with both outcomes observed). The file is theirs; the `/parse failure/` assertions they
// wrote against CURRENT behaviour are the ones that flip here, and nothing else moves.
//
// THE GENERAL STATEMENT. `externalWrites` comes from the freshness layer, which is built on `stampRead`, so the
// subtracted set is "files this run READ that then changed" — NOT "files something else wrote". Outside that
// boundary the pre-3.49.0 message printed unchanged: an assertion of one specific internal cause, under the word
// Authoritative, that the engine cannot distinguish from an innocent second writer.
//
// AND THE FIX IS NOT MORE DETECTION. Case V3 below proves it must not be: a genuine broken accounting and a
// second writer on a never-read file are information-theoretically identical here. What was wrong was the
// CONFIDENCE, so the message now names both possibilities and says why it cannot separate them.
import test from "node:test";
import assert from "node:assert/strict";

import {
  accountingContradictsDisk,
  diskChangedByAnotherWriter,
  unexplainedDiskChanges,
  renderTaskResult
} from "../scripts/lib/render.mjs";

const RESULT = { rawOutput: "Read target.py. No files were modified." };
const base = { write: true, editsApplied: 0 };

test("INSIDE the boundary: a read-then-changed file is explained, not accused", () => {
  const meta = { ...base, diskChangedFiles: ["settings.py"], externalWrites: ["settings.py"] };
  assert.equal(accountingContradictsDisk(meta), false);
  assert.equal(diskChangedByAnotherWriter(meta), true);
  assert.match(renderTaskResult(RESULT, meta), /but NOT by this run/);
});

test("V3 — the genuine broken accounting still fires, and this must never be silenced", () => {
  // The reason the fix cannot be "detect harder": this shape is what a real parse failure looks like, and the
  // engine has no signal separating it from the case below.
  const meta = { ...base, diskChangedFiles: ["src/feature.js"], externalWrites: [], stopReason: "finished" };
  assert.equal(accountingContradictsDisk(meta), true);
  const out = renderTaskResult(RESULT, meta);
  assert.match(out, /⚠️ Authoritative note: the working tree shows changes to src\/feature\.js/);
  assert.match(out, /a tool-call parse failure/, "the internal cause is still named — first");
  assert.match(out, /or something outside the run wrote that file/, "but no longer as the only possibility");
  assert.ok(!out.includes('report is WRONG'), "the run's own report is no longer declared wrong on a guess");
});

test("V9a — a second writer on a file the run never opened says so, instead of accusing", () => {
  // Reproduced live (S8): the run read target.py under an explicit instruction to touch nothing else, while an
  // external process rewrote unrelated.py. Same shape as V3 — no signal separates them, so the message says that.
  const meta = {
    ...base,
    diskChangedFiles: ["unrelated.py"],
    externalWrites: [],
    readFiles: ["target.py"],
    stopReason: "finished"
  };
  assert.deepEqual(unexplainedDiskChanges(meta), ["unrelated.py"]);
  assert.equal(accountingContradictsDisk(meta), true, "the detection is unchanged, deliberately");
  const out = renderTaskResult(RESULT, meta);
  assert.match(out, /a tool-call parse failure/);
  assert.match(out, /or something outside the run wrote that file/);
  assert.match(out, /no record of reading it, so its freshness check cannot tell you which/);
  assert.match(out, /The disk is authoritative either way/);
});

test("V9a — the hedge is precise: a file the run DID read gets no 'never read it' clause", () => {
  // `readStamps` is LRU-bounded, so the claim is "no record of reading", never "never read" — and when the run
  // does have that record, the clause is simply absent rather than reworded into something untrue.
  const meta = {
    ...base,
    diskChangedFiles: ["settings.py"],
    externalWrites: [],
    readFiles: ["settings.py"],
    stopReason: "finished"
  };
  const out = renderTaskResult(RESULT, meta);
  assert.match(out, /a tool-call parse failure/);
  assert.ok(!out.includes("no record of reading"), "we DO have a record of reading it — say nothing rather than lie");
  // A mixed set (one read, one not) also declines the clause: it is only true of all of them or none.
  const mixed = { ...meta, diskChangedFiles: ["settings.py", "unrelated.py"] };
  assert.ok(!renderTaskResult(RESULT, mixed).includes("no record of reading"));
});

test("V9b — a read landing AFTER the external write leaves nothing stale to detect", () => {
  // Same fixture, same version, three live runs: read-first fires the freshness check and the fix works;
  // write-first leaves the layer correctly silent, and the accounting used to blame the run for it.
  const readFirst = { ...base, diskChangedFiles: ["settings.py"], externalWrites: ["settings.py"] };
  const writeFirst = { ...base, diskChangedFiles: ["settings.py"], externalWrites: [] };
  assert.equal(accountingContradictsDisk(readFirst), false);
  assert.equal(accountingContradictsDisk(writeFirst), true, "detection unchanged");
  assert.match(renderTaskResult(RESULT, writeFirst), /or something outside the run wrote that file/);
});

test("V9c — a run that DIED says so first: the stop reason was in the same meta all along", () => {
  // Unlike (a) and (b) there IS a signal here, and the renderer already printed it four lines BELOW the
  // accusation. A run that terminated on an API error has an obvious innocent reason for recording no edits.
  const meta = { ...base, diskChangedFiles: ["settings.py"], externalWrites: [], stopReason: "error" };
  const out = renderTaskResult({ rawOutput: "The run stopped after a DeepSeek API error (HTTP 402)." }, meta);
  assert.match(out, /STOPPED ON AN ERROR/);
  assert.match(out, /which by itself explains recording no edits — that is the likelier reading here/);
  assert.match(out, /API error/i, "and the real cause is still printed below, as before");
  // The innocent reading replaces the never-read clause rather than stacking with it.
  assert.ok(!out.includes("no record of reading"));
});

test("V4 — a mixed run still accuses over the unexplained file only, and states the exclusion", () => {
  const meta = {
    ...base,
    diskChangedFiles: ["settings.py", "src/feature.js"],
    externalWrites: ["settings.py"],
    stopReason: "finished"
  };
  const out = renderTaskResult(RESULT, meta);
  assert.match(out, /shows changes to src\/feature\.js, which this run did not record/);
  assert.match(out, /1 further file\(s\) changed too, but something outside this run was seen to rewrite those/);
  assert.ok(!/shows changes to settings\.py/.test(out));
});
