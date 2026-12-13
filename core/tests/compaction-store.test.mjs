// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  segmentFileName,
  parseSegmentIndex,
  renderSegment,
  writeCompactionSegment,
  updateCompactionIndex,
  computeSegmentStats,
  recoveryPointer,
  clearCompactionStore,
  compactionRecoverEnabled,
  COMPACTION_DIR,
  SEGMENT_CAP_BYTES
} from "../scripts/lib/compaction-store.mjs";

test("segmentFileName / parseSegmentIndex: zero-padded round-trip", () => {
  assert.equal(segmentFileName(0), "segment_000.md");
  assert.equal(segmentFileName(7), "segment_007.md");
  assert.equal(segmentFileName(123), "segment_123.md");
  assert.equal(parseSegmentIndex("segment_007.md"), 7);
  assert.equal(parseSegmentIndex("INDEX.md"), null);
  assert.equal(parseSegmentIndex("segment_7.md"), null, "must be 3-digit");
});

test("renderSegment: banner + metadata + verbatim turns (assistant tool_calls and tool results labelled)", () => {
  const turns = [
    { role: "assistant", content: "Looking at the config loader.", tool_calls: [{ id: "c1", function: { name: "read_file", arguments: '{"path":"config.py"}' } }] },
    { role: "tool", tool_call_id: "c1", content: "def load_config():\n    return Config(host='x')" }
  ];
  const md = renderSegment({ index: 3, turns, at: "2026-07-16T00:00:00Z", summary: "reading config", toolNameById: new Map([["c1", "read_file"]]) });
  assert.match(md, /# HISTORICAL — DO NOT EDIT/);
  assert.match(md, /segment: 003/);
  assert.match(md, /turns: 2/);
  assert.match(md, /saved-at: 2026-07-16/);
  assert.match(md, /Looking at the config loader\./);          // verbatim assistant text
  assert.match(md, /→ call `read_file`/);                      // the tool call
  assert.match(md, /result of `read_file`/);                   // the tool result label
  assert.match(md, /def load_config\(\):/);                    // verbatim tool output
});

test("renderSegment: byte cap truncates overflow turns with a notice (keeps at least one)", () => {
  const big = "x".repeat(2000);
  const turns = Array.from({ length: 50 }, (_, i) => ({ role: "assistant", content: `${i}:${big}` }));
  const md = renderSegment({ index: 0, turns, capBytes: 5000 });
  assert.match(md, /TRUNCATED at 5000 bytes, \d+ turn\(s\) omitted/);
  assert.ok(Buffer.byteLength(md, "utf8") < 5000 + 4000, "stays near the cap (one over-cap block may finish the last write)");
  assert.match(md, /### Turn 1 —/, "at least the first turn is always kept");
});

test("writeCompactionSegment: writes segment_000, then segment_001, maintains INDEX.md, returns rel path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compact-"));
  try {
    const a = writeCompactionSegment({ workspaceRoot: dir, turns: [{ role: "assistant", content: "one" }], at: "t" });
    assert.equal(a.rel, `${COMPACTION_DIR}/segment_000.md`);
    assert.equal(a.index, 0);
    const b = writeCompactionSegment({ workspaceRoot: dir, turns: [{ role: "assistant", content: "two" }], at: "t" });
    assert.equal(b.index, 1, "next index increments off existing files");
    const store = path.join(dir, COMPACTION_DIR);
    assert.ok(fs.existsSync(path.join(store, "segment_000.md")));
    assert.ok(fs.existsSync(path.join(store, "segment_001.md")));
    const index = fs.readFileSync(path.join(store, "INDEX.md"), "utf8");
    assert.match(index, /segment_000\.md/);
    assert.match(index, /segment_001\.md/);
    assert.match(fs.readFileSync(path.join(store, "segment_000.md"), "utf8"), /one/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("writeCompactionSegment: no workspace / empty turns / a broken fs → null, never throws", () => {
  assert.equal(writeCompactionSegment({ workspaceRoot: "", turns: [{ role: "user", content: "x" }] }), null);
  assert.equal(writeCompactionSegment({ workspaceRoot: "/x", turns: [] }), null);
  const brokenFs = { mkdirSync() { throw new Error("EROFS"); } };
  assert.equal(writeCompactionSegment({ workspaceRoot: "/x", turns: [{ role: "user", content: "x" }], fsImpl: brokenFs }), null);
});

test("clearCompactionStore: removes a stale store so indices restart per run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compact-"));
  try {
    writeCompactionSegment({ workspaceRoot: dir, turns: [{ role: "assistant", content: "old-run" }], at: "t" });
    assert.ok(fs.existsSync(path.join(dir, COMPACTION_DIR, "segment_000.md")));
    clearCompactionStore(dir);
    assert.ok(!fs.existsSync(path.join(dir, COMPACTION_DIR)), "store removed");
    const fresh = writeCompactionSegment({ workspaceRoot: dir, turns: [{ role: "assistant", content: "new-run" }], at: "t" });
    assert.equal(fresh.index, 0, "index restarts at 0 after a clear");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("computeSegmentStats: role counts, tool-use counts, unique files, tool-error count", () => {
  const turns = [
    { role: "assistant", content: "read", tool_calls: [{ function: { name: "read_file", arguments: '{"path":"a.py"}' } }] },
    { role: "tool", content: "def x(): pass" },
    { role: "assistant", content: "edit", tool_calls: [
      { function: { name: "read_file", arguments: '{"path":"a.py"}' } },
      { function: { name: "edit_file", arguments: '{"path":"b.py"}' } }
    ] },
    { role: "tool", content: "Error: old_string did not match" }
  ];
  const s = computeSegmentStats(turns);
  assert.deepEqual(s.roles, { assistant: 2, tool: 2 });
  assert.deepEqual(s.tools, { read_file: 2, edit_file: 1 });
  assert.deepEqual(s.files.sort(), ["a.py", "b.py"]);      // unique across turns
  assert.equal(s.toolErrors, 1, "the error-shaped tool result is counted");
});

test("renderSegment: carries a stats block and a machine-parseable digest comment (grok-build stats port)", () => {
  const turns = [{ role: "assistant", content: "x", tool_calls: [{ function: { name: "read_file", arguments: '{"path":"cfg.py"}' } }] }, { role: "tool", content: "ok" }];
  const md = renderSegment({ index: 5, turns, at: "2026-07-16T00:00:00Z" });
  assert.match(md, /## Segment stats/);
  assert.match(md, /roles: assistant×1, tool×1/);
  assert.match(md, /tools: read_file×1/);
  assert.match(md, /files: cfg\.py/);
  assert.match(md, /tool errors: 0/);
  assert.match(md, /<!-- digest: seg=005 turns=2 errors=0 at=2026-07-16T00:00:00Z tools=read_file:1 files=cfg\.py -->/);
});

test("updateCompactionIndex: rows carry each segment's digest (turns/tools/files), parsed back from disk", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "compact-idx-"));
  try {
    writeCompactionSegment({ workspaceRoot: dir, at: "t", turns: [{ role: "assistant", content: "a", tool_calls: [{ function: { name: "search_text", arguments: '{"query":"x"}' } }] }] });
    writeCompactionSegment({ workspaceRoot: dir, at: "t", turns: [{ role: "assistant", content: "b", tool_calls: [{ function: { name: "edit_file", arguments: '{"path":"m.py"}' } }] }, { role: "tool", content: "Traceback (most recent call last)" }] });
    const index = fs.readFileSync(path.join(dir, COMPACTION_DIR, "INDEX.md"), "utf8");
    assert.match(index, /`segment_000\.md` — 1 turns · tools: search_text:1/);
    assert.match(index, /`segment_001\.md` — 2 turns · 1 tool-error\(s\) · tools: edit_file:1 · files: m\.py/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recoveryPointer: names the file and steers to read/grep, not fabricate", () => {
  const p = recoveryPointer(`${COMPACTION_DIR}/segment_002.md`, 9);
  assert.match(p, /segment_002\.md/);
  assert.match(p, /9 turns/);
  assert.match(p, /read_file or grep/);
  assert.match(p, /do not reconstruct it from memory/i);
});

test("compactionRecoverEnabled: default ON; only 0/false/off/no disable", () => {
  assert.equal(compactionRecoverEnabled({}), true);
  assert.equal(compactionRecoverEnabled({ RECKON_COMPACTION_RECOVER: "" }), true);
  assert.equal(compactionRecoverEnabled({ RECKON_COMPACTION_RECOVER: "1" }), true);
  assert.equal(compactionRecoverEnabled({ RECKON_COMPACTION_RECOVER: "0" }), false);
  assert.equal(compactionRecoverEnabled({ RECKON_COMPACTION_RECOVER: "off" }), false);
  assert.equal(compactionRecoverEnabled({ RECKON_COMPACTION_RECOVER: "false" }), false);
});

test("SEGMENT_CAP_BYTES matches grok-build's 512KB per-segment cap", () => {
  assert.equal(SEGMENT_CAP_BYTES, 512 * 1024);
});
