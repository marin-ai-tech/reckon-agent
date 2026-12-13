// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM deepseek-harness (packages/spill — "bounded preview and retrieval locator"), v3.34.0: an oversized
// tool output is persisted and the model gets a handle, instead of a truncation that destroys the middle.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { saveSpill, spillNote, spillDirFor, sweepSpills } from "../scripts/lib/spill.mjs";

function workspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "reckon-spill-"));
}

test("saveSpill: writes under .reckon/spill and returns a workspace-relative locator the read tools can use", () => {
  const root = workspace();
  try {
    const ref = saveSpill(root, { runId: "2026-08-25T10:00:00.000Z", seq: 3, tool: "run_command", label: "pytest -q", content: "line\n".repeat(100) });
    assert.ok(ref, "a spill must be produced for real content");
    assert.match(ref.locator, /^\.reckon\/spill\/[^/]+\/003-run_command-pytest--q\.txt$/);
    assert.equal(ref.bytes, Buffer.byteLength("line\n".repeat(100), "utf8"));
    // The locator is a PATH inside the workspace — that is what makes it retrievable with read_file/search_text
    // and nothing new, and what keeps workspace containment intact.
    const abs = path.join(root, ref.locator);
    assert.equal(fs.readFileSync(abs, "utf8"), "line\n".repeat(100));
    assert.ok(!path.relative(root, abs).startsWith(".."), "never escapes the workspace");
    // `.reckon/spill/` self-ignores: `.reckon/` itself is committable (skills live there), spills are not.
    assert.equal(fs.readFileSync(path.join(root, ".reckon", "spill", ".gitignore"), "utf8"), "*\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("saveSpill: secrets are redacted BEFORE the write — a spill is not a way around redaction", () => {
  const root = workspace();
  const previous = process.env.RECKON_API_KEY;
  process.env.RECKON_API_KEY = "sk-super-secret-value-1234";
  try {
    const ref = saveSpill(root, { runId: "r", tool: "run_command", content: `token=${process.env.RECKON_API_KEY} tail` });
    const written = fs.readFileSync(path.join(root, ref.locator), "utf8");
    assert.ok(!written.includes("sk-super-secret-value-1234"), "the model reads this file back — it must be redacted");
  } finally {
    if (previous === undefined) delete process.env.RECKON_API_KEY;
    else process.env.RECKON_API_KEY = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("saveSpill: an unwritable target degrades to null (the caller falls back to the inline result)", () => {
  assert.equal(saveSpill("", { content: "x" }), null);
  assert.equal(saveSpill(workspace(), { content: "" }), null, "nothing to save is not a spill");
});

test("spillNote: names the size and BOTH retrieval tools; without a ref it is the old lossy marker", () => {
  const note = spillNote({ locator: ".reckon/spill/r/001-run_command.txt", bytes: 40960 }, { elidedChars: 12345 });
  assert.match(note, /12345 chars elided/);
  assert.match(note, /40 KB/);
  assert.match(note, /`\.reckon\/spill\/r\/001-run_command\.txt`/);
  assert.match(note, /read_file/);
  assert.match(note, /search_text/, "a locator nobody knows how to open is the same as no locator");
  assert.equal(spillNote(null, { elidedChars: 99 }), "...[99 chars elided]");
});

test("sweepSpills: whole runs older than the age are dropped; recent ones survive", () => {
  const root = workspace();
  try {
    const old = spillDirFor(root, "old-run");
    const fresh = spillDirFor(root, "fresh-run");
    fs.mkdirSync(old, { recursive: true });
    fs.mkdirSync(fresh, { recursive: true });
    fs.writeFileSync(path.join(old, "001-x.txt"), "old");
    fs.writeFileSync(path.join(fresh, "001-x.txt"), "new");
    const longAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    fs.utimesSync(old, longAgo / 1000, longAgo / 1000);
    assert.equal(sweepSpills(root, 7 * 24 * 60 * 60 * 1000), 1);
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(fresh), true);
    // No spill root at all is not an error.
    assert.equal(sweepSpills(path.join(root, "nope")), 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── the tool paths that feed it ───────────────────────────────────────────────────────────────────

import { _internals } from "../scripts/lib/agent.mjs";
const { executeSearchText, distillCommandOutput } = _internals;

test("search_text: tool-owned retention — the FULL match set is spilled, the preview stays bounded", () => {
  // dsh's lesson (bash-backed discovery note): a generic spill policy cannot recover matches the search tool
  // already OMITTED. Stopping the walk at max_results made the dropped matches unrecoverable by construction.
  const root = workspace();
  try {
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src", "many.js"), Array.from({ length: 60 }, (_, i) => `const target${i} = ${i};`).join("\n"), "utf8");
    const context = { workspaceRoot: root, write: false, touchedFiles: new Set(), runStamp: "2026-08-25T00:00:00.000Z" };

    const res = executeSearchText({ query: "target", max_results: 5 }, context);
    assert.equal(res.matches.length, 5, "the inline surface stays bounded");
    assert.equal(res.truncated, true);
    assert.equal(res.all_matches_count, 60, "but every match was RETAINED, not dropped at the cap");
    assert.match(res.all_matches, /^\.reckon\/spill\//);
    assert.match(res.note, /read_file/);
    const spilled = fs.readFileSync(path.join(root, res.all_matches), "utf8");
    assert.match(spilled, /60 match\(es\)/);
    assert.equal(spilled.split("\n").filter((l) => /^src\/many\.js:\d+:/.test(l)).length, 60);

    // Under the cap nothing is spilled: the preview IS the complete answer.
    const small = executeSearchText({ query: "target1 ", max_results: 50 }, context);
    assert.equal(small.truncated, false);
    assert.equal(small.all_matches, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("distillCommandOutput: with a spill ref the elision marker carries the locator; without one it is unchanged", () => {
  const long = `${"head\n".repeat(400)}${"middle\n".repeat(4000)}${"tail\n".repeat(400)}`;
  const plain = distillCommandOutput(long, 2000);
  assert.match(plain, /chars elided/);
  assert.ok(!plain.includes(".reckon/spill/"), "no spill -> the old lossy marker, unchanged");

  const withRef = distillCommandOutput(long, 2000, { locator: ".reckon/spill/r/001-run_command.txt", bytes: 40960 });
  assert.match(withRef, /`\.reckon\/spill\/r\/001-run_command\.txt`/);
  assert.match(withRef, /read_file/);
  assert.ok(withRef.startsWith("head"), "the head is still the head");
  assert.ok(withRef.trimEnd().endsWith("tail"), "and the tail is still the tail");
});

test("pruning cites its recovery path: a stubbed tool result names the spill that still holds it", () => {
  const { compactInFlightHistory, toolOutputStub } = _internals;
  // dsh's compaction contract: a pruned tool result keeps its linkage and cites the original for recovery. Ours
  // only announced a loss, so a model that needed the output had to re-run the command.
  assert.equal(toolOutputStub(null), "[earlier tool output omitted to save context]", "no tool name -> the old wording");
  assert.equal(toolOutputStub("run_command"), "[earlier `run_command` output omitted to save context]");
  const cited = toolOutputStub("run_command", ".reckon/spill/r/001-run_command.txt");
  assert.match(cited, /`\.reckon\/spill\/r\/001-run_command\.txt`/);
  assert.match(cited, /read_file/);

  const messages = [
    { role: "system", content: "s" },
    { role: "user", content: "go" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "run_command", arguments: '{"command":"pytest -q"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "x".repeat(4000) },
    { role: "assistant", content: "", tool_calls: [{ id: "c2", type: "function", function: { name: "run_command", arguments: '{"command":"ls"}' } }] },
    { role: "tool", tool_call_id: "c2", content: "recent" }
  ];
  compactInFlightHistory(messages, 1, { minTotalBytes: 0, stats: { spills: [{ callId: "c1", locator: ".reckon/spill/r/001-run_command.txt", bytes: 4000 }] } });
  assert.match(messages[3].content, /\.reckon\/spill\/r\/001-run_command\.txt/, "the pruned call cites ITS spill");
  assert.equal(messages[5].content, "recent", "the recent result is untouched");
});
