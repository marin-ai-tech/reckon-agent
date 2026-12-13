// SPDX-License-Identifier: AGPL-3.0-or-later
// sqz-inspired instant repeat-read dedup + compression attribution: a byte-identical re-read returns a
// compact reference (cache-safe — only the NEW result changes), invalidated by ANY history mutation
// (epoch), never below the min size, and every mechanism's savings land in one ≈token report.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { _internals, buildCompressionReport, compactInFlightHistory, summarizeAndCompactHistory } from "../scripts/lib/agent.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { executeReadFile, readDedupEnabled } = _internals;

function makeCtx(root, extra = {}) {
  return {
    workspaceRoot: root,
    readFiles: new Set(),
    readDedup: true,
    readDedupSeen: new Map(),
    readDedupEpoch: 0,
    readDedupHits: 0,
    savedDedupChars: 0,
    savedOutlineChars: 0,
    iteration: 1,
    write: false,
    ...extra
  };
}

test("readDedupEnabled: default on, off for 0/false/off", () => {
  assert.equal(readDedupEnabled({}), true);
  assert.equal(readDedupEnabled({ RECKON_READ_DEDUP: "1" }), true);
  assert.equal(readDedupEnabled({ RECKON_READ_DEDUP: "0" }), false);
  assert.equal(readDedupEnabled({ RECKON_READ_DEDUP: "off" }), false);
});

test("repeat whole-file read → compact reference; savings and hit counted", () => {
  return withTempWorkspace((root) => {
    const body = "export function f(x) { return x; }\n".repeat(40); // ~1.4 KB, over the min
    fs.writeFileSync(path.join(root, "a.mjs"), body, "utf8");
    const ctx = makeCtx(root);
    const first = executeReadFile({ path: "a.mjs" }, ctx);
    assert.equal(first.content, body, "first read returns the full content");
    ctx.iteration = 3;
    const second = executeReadFile({ path: "a.mjs" }, ctx);
    assert.equal(second.unchanged, true, "second identical read is a reference");
    assert.ok(!("content" in second), "no content re-sent");
    assert.match(second.note, /iteration 1/);
    assert.match(second.note, /not re-sent/);
    assert.equal(ctx.readDedupHits, 1);
    assert.ok(ctx.savedDedupChars > body.length / 2, "savings ≈ the content size");
    const pinned=executeReadFile({path:'a.mjs',keep:true},ctx);
    assert.equal(pinned.content,body,'keep materializes the actual read instead of pinning a dangling reference');
    assert.equal(ctx.readDedupHits,1,'materialization is not a dedup hit');
    assert.equal(executeReadFile({path:'a.mjs'},ctx).unchanged,true,'ordinary subsequent reads still deduplicate');
    const range={path:'a.mjs',start_line:1,end_line:40};
    const firstRange=executeReadFile(range,ctx);assert.equal(executeReadFile(range,ctx).unchanged,true);
    assert.equal(executeReadFile({...range,keep:true},ctx).content,firstRange.content,'range pins materialize too');
  });
});

test("changed file → full content again (sha mismatch re-seeds)", () => {
  return withTempWorkspace((root) => {
    const body = "line one\n".repeat(120);
    fs.writeFileSync(path.join(root, "a.txt"), body, "utf8");
    const ctx = makeCtx(root);
    executeReadFile({ path: "a.txt" }, ctx);
    fs.writeFileSync(path.join(root, "a.txt"), body + "changed\n", "utf8");
    const second = executeReadFile({ path: "a.txt" }, ctx);
    assert.ok(second.content, "changed content is served in full");
    assert.equal(ctx.readDedupHits, 0);
    const third = executeReadFile({ path: "a.txt" }, ctx);
    assert.equal(third.unchanged, true, "the NEW content now dedups");
  });
});

test("epoch bump (compaction happened) → full content, then dedup resumes in the new epoch", () => {
  return withTempWorkspace((root) => {
    const body = "data\n".repeat(300);
    fs.writeFileSync(path.join(root, "a.txt"), body, "utf8");
    const ctx = makeCtx(root);
    executeReadFile({ path: "a.txt" }, ctx);
    ctx.readDedupEpoch += 1; // any history mutation invalidates the registry
    const second = executeReadFile({ path: "a.txt" }, ctx);
    assert.ok(second.content, "post-compaction read serves full content (the earlier copy may be stubbed)");
    const third = executeReadFile({ path: "a.txt" }, ctx);
    assert.equal(third.unchanged, true, "dedup re-engages within the new epoch");
  });
});

test("range reads dedup per-span; different spans never collide", () => {
  return withTempWorkspace((root) => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${i + 1} ${"x".repeat(20)}`).join("\n");
    fs.writeFileSync(path.join(root, "big.txt"), lines, "utf8");
    const ctx = makeCtx(root);
    executeReadFile({ path: "big.txt", start_line: 1, end_line: 100 }, ctx);
    const other = executeReadFile({ path: "big.txt", start_line: 101, end_line: 200 }, ctx);
    assert.ok(other.content, "a different span is not a duplicate");
    const repeat = executeReadFile({ path: "big.txt", start_line: 1, end_line: 100 }, ctx);
    assert.equal(repeat.unchanged, true);
    assert.match(repeat.note, /lines 1-100/);
  });
});

test("small reads never dedup (a reference would not save anything)", () => {
  return withTempWorkspace((root) => {
    fs.writeFileSync(path.join(root, "tiny.txt"), "just a few bytes\n", "utf8");
    const ctx = makeCtx(root);
    executeReadFile({ path: "tiny.txt" }, ctx);
    const second = executeReadFile({ path: "tiny.txt" }, ctx);
    assert.ok(second.content, "tiny repeat is served in full");
    assert.equal(ctx.readDedupHits, 0);
  });
});

test("RECKON_READ_DEDUP off → repeats always serve content", () => {
  return withTempWorkspace((root) => {
    const body = "content\n".repeat(200);
    fs.writeFileSync(path.join(root, "a.txt"), body, "utf8");
    const ctx = makeCtx(root, { readDedup: false });
    executeReadFile({ path: "a.txt" }, ctx);
    const second = executeReadFile({ path: "a.txt" }, ctx);
    assert.equal(second.content, body);
    assert.equal(ctx.readDedupHits, 0);
  });
});

// ---- attribution ------------------------------------------------------------------------------

test("compactInFlightHistory: attributes reclaimed bytes; a run_command stub does NOT touch the dedup registry (QA BLOCK 8)", () => {
  const big = "x".repeat(300_000);
  const messages = [
    { role: "system", content: "sys" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "c2", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c2", content: big },
    { role: "assistant", content: "done" }
  ];
  const stats = { readDedupSeen: new Map([["src/a.mjs|whole", { sha: "s", iter: 1, epoch: 0 }]]), readDedupEpoch: 0 };
  compactInFlightHistory(messages, 1, { stats });
  assert.ok((stats.savedCompactionChars ?? 0) > 100_000, "reclaimed bytes are attributed");
  assert.equal(stats.readDedupEpoch, 0, "non-read stubs never bump the epoch (v3.10.1 surgical invalidation)");
  assert.ok(stats.readDedupSeen.has("src/a.mjs|whole"), "a run_command stub carries no read copy — registry untouched");
});

test("compactInFlightHistory: a stubbed READ invalidates only ITS file's registry keys (QA BLOCK 8)", () => {
  const big = "y".repeat(300_000);
  const messages = [
    { role: "system", content: "sys" },
    { role: "assistant", content: "", tool_calls: [{ id: "r1", function: { name: "read_file", arguments: '{"path":"src/a.mjs"}' } }] },
    { role: "tool", tool_call_id: "r1", content: big },
    { role: "assistant", content: "", tool_calls: [{ id: "r2", function: { name: "read_file", arguments: '{"path":"src/a.mjs"}' } }] },
    { role: "tool", tool_call_id: "r2", content: big }, // later identical read — r1 becomes a superseded duplicate
    { role: "assistant", content: "", tool_calls: [{ id: "r3", function: { name: "read_file", arguments: '{"path":"src/b.mjs"}' } }] },
    { role: "tool", tool_call_id: "r3", content: "small, kept" },
    { role: "assistant", content: "done" }
  ];
  const stats = {
    readDedupSeen: new Map([
      ["src/a.mjs|whole", { sha: "s", iter: 1, epoch: 0 }],
      ["src/a.mjs|1-100", { sha: "t", iter: 2, epoch: 0 }],
      ["src/b.mjs|whole", { sha: "u", iter: 3, epoch: 0 }]
    ]),
    readDedupEpoch: 0
  };
  compactInFlightHistory(messages, 1, { stats });
  assert.ok(!stats.readDedupSeen.has("src/a.mjs|whole"), "stubbed file's keys are invalidated");
  assert.ok(!stats.readDedupSeen.has("src/a.mjs|1-100"), "ALL spans of the stubbed file are invalidated (coarse-by-path)");
  assert.ok(stats.readDedupSeen.has("src/b.mjs|whole"), "the untouched file keeps its dedup entries");
  assert.equal(stats.readDedupEpoch, 0, "in-flight stubs are surgical — only the P6 splice bumps the epoch");
});

test("summarizeAndCompactHistory: splice attributes reclaimed bytes and bumps the epoch", () => {
  const filler = (i) => ({ role: "assistant", content: `note ${i} ${"y".repeat(5000)}` });
  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: "task" },
    filler(1), filler(2), filler(3), filler(4), filler(5), filler(6),
    { role: "assistant", content: "recent" }
  ];
  const stats = {};
  const r = summarizeAndCompactHistory(messages, { prefixBoundary: 1, keepRecentMsgs: 1, triggerBytes: 1000, stats });
  assert.equal(r.compacted, true);
  assert.ok((stats.savedCompactionChars ?? 0) > 10_000);
  assert.equal(stats.readDedupEpoch, 1);
});

test("buildCompressionReport + footer line: per-mechanism ≈tokens, silent when trivial", () => {
  const report = buildCompressionReport({
    savedOutlineChars: 8000,
    savedDedupChars: 4000,
    savedDistillChars: 0,
    savedCompactionChars: 2000,
    readDedupHits: 3
  });
  assert.equal(report.savedTokensEst, 2000 + 1000 + 0 + 500);
  assert.equal(report.dedupHits, 3);

  const footer = buildTaskFooter({ exitStatus: 0, summary: "ok", compression: report }).join("\n");
  assert.match(footer, /compression: saved ≈3500 tokens/);
  assert.match(footer, /outline 2000/);
  assert.match(footer, /dedup 1000/);
  assert.ok(!footer.includes("distill 0"), "zero mechanisms are omitted from the breakdown");

  const quiet = buildTaskFooter({ exitStatus: 0, summary: "ok", compression: buildCompressionReport({ savedDedupChars: 100 }) }).join("\n");
  assert.ok(!quiet.includes("compression:"), "trivial savings stay silent");
});

test("footer shows dedup HIT COUNT (QA BLOCK 8 — fire-rate observable even when the bucket is small)", () => {
  const withHits = buildTaskFooter({
    exitStatus: 0,
    summary: "ok",
    compression: buildCompressionReport({ savedOutlineChars: 4000, savedDedupChars: 300, readDedupHits: 2 })
  }).join("\n");
  assert.match(withHits, /dedup 75 \(2 hits\)/);
  const noHits = buildTaskFooter({
    exitStatus: 0,
    summary: "ok",
    compression: buildCompressionReport({ savedOutlineChars: 4000 })
  }).join("\n");
  assert.ok(!noHits.includes("dedup"), "no hits and no tokens — no dedup label");
});
