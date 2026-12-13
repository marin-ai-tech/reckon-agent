// SPDX-License-Identifier: AGPL-3.0-or-later
// The operator can inspect historical records. The model's search returns locations for fresh reads.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { searchProjectMemory, renderMemorySearchResults, hasProjectMemory } from "../scripts/lib/project-memory.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { executeMemorySearch, buildToolDefinitions } = _internals;

const MEMORY = {
  entries: [
    { file: "src/export.js", description: "stream the CSV export", symbol: "exportCsv", task: "make exporter stream" },
    { file: "src/auth.js", description: "rotate the session token", task: "auth hardening", snippet: "token = rotate(token)" }
  ],
  episodes: [
    { task: "make exporter stream", at: "2026-01-01T00:00:00Z", steps: [{ file: "src/export.js", description: "chunked writer" }] }
  ],
  lessons: [
    { text: "Exporter changes: always add a backpressure test — a past run shipped a buffering regression.", tags: ["export", "stream", "backpressure"], hits: 3 },
    { text: "Unrelated lesson about migrations.", tags: ["migration"], hits: 1 }
  ]
};

test("searchProjectMemory: finds matches across entries, episodes, and lessons", () => {
  const results = searchProjectMemory(MEMORY, "exporter stream csv");
  const kinds = results.map((r) => r.kind);
  assert.ok(kinds.includes("location"), "entry matched");
  assert.ok(kinds.includes("episode"), "episode matched");
  assert.ok(kinds.includes("lesson"), "lesson matched");
  assert.ok(!results.some((r) => /migrations/.test(r.text)), "zero-overlap lesson stays out");
});

test("searchProjectMemory: recurrence nudges a repeatedly-tripped lesson upward", () => {
  const results = searchProjectMemory(MEMORY, "stream");
  const lesson = results.find((r) => r.kind === "lesson");
  assert.match(lesson.text, /\[seen 3×\]/);
});

test("searchProjectMemory: empty query and no-signal query return nothing", () => {
  assert.deepEqual(searchProjectMemory(MEMORY, ""), []);
  assert.deepEqual(searchProjectMemory(MEMORY, "the and for"), []);
});

test("renderMemorySearchResults: compact list, or a plain no-match line", () => {
  const text = renderMemorySearchResults(searchProjectMemory(MEMORY, "auth token"));
  assert.match(text, /\[location\] src\/auth\.js/);
  assert.match(text, /verify anchors/);
  assert.match(renderMemorySearchResults([]), /No project-memory matches/);
});

test("executeMemorySearch: returns locations for fresh reads and withholds historical hypotheses", () => {
  return withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, ".reckon"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".reckon", "memory.json"), JSON.stringify(MEMORY), "utf8");
    assert.equal(hasProjectMemory(cwd), true);
    const ctx = { workspaceRoot: cwd };
    const res = executeMemorySearch({ query: "exporter" }, ctx);
    assert.equal(res.error, undefined);
    assert.equal(res.matches, 1);
    assert.match(res.result, /export\.js.*read current source/);
    assert.doesNotMatch(res.result, /backpressure|\[episode\]|exportCsv/);
    assert.equal(ctx.memorySearches, 1, "telemetry counted");
    assert.match(executeMemorySearch({}, ctx).error, /query/);
  });
});

test("buildToolDefinitions: memory_search is offered only when enabled", () => {
  const names = (opts) => buildToolDefinitions(opts).map((t) => t.function.name);
  assert.ok(!names({}).includes("memory_search"));
  assert.ok(names({ memorySearch: true }).includes("memory_search"));
});

test("hasProjectMemory: false for a workspace without a store", () => {
  return withTempWorkspace((cwd) => {
    assert.equal(hasProjectMemory(cwd), false);
  });
});

test("searchProjectMemory: Russian queries match Russian-labeled memories (FEEDBACK v3.3 family)", () => {
  const ruMemory = {
    entries: [{ file: "src/export.js", description: "стриминг CSV экспорта", task: "сделай экспорт потоковым" }],
    episodes: [],
    lessons: [{ text: "Экспорт: всегда добавляй тест на backpressure.", tags: ["экспорт", "стриминг"], hits: 2 }]
  };
  const results = searchProjectMemory(ruMemory, "потоковый экспорт");
  assert.ok(results.some((r) => r.kind === "location"), "RU entry matched by RU query");
  assert.ok(results.some((r) => r.kind === "lesson"), "RU lesson matched via RU tags");
  assert.deepEqual(searchProjectMemory(ruMemory, "это для чтобы"), [], "RU stop-words alone carry no signal");
});
