// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  memoryEnabled,
  loadProjectMemory,
  recordRunMemory,
  deriveRunEntries,
  renderMemoryPreamble,
  selectRelevantEntries,
  selectRelevantEpisode,
  renderEpisodePreamble
} from "../scripts/lib/project-memory.mjs";
import { withTempWorkspace } from "./helpers.mjs";
import {feedbackLearningCandidates,feedbackFile} from '../scripts/lib/human-feedback.mjs';
test('operator feedback joins memory as reversible review-only candidates; environment and provider failures earn no learning credit',async()=>{
 await withTempWorkspace(async ws=>{
  const options={dataRoot:path.join(ws,'.operator-data')};
  const base={id:'j1:2',job:'j1',revision:2,version:1,origin:'operator',value:'error',category:'requirements',reason:'Preserve Russian language and do not invent tests',objectiveDone:false,verifiedCorrectness:false,history:[]};
  const file=feedbackFile(ws,options);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify({v:1,records:[base]}));
  let memory=loadProjectMemory(ws,options);assert.equal(memory.feedbackCandidates.length,1);assert.equal(memory.feedbackCandidates[0].verified,false);assert.equal(memory.feedbackCandidates[0].promoted,false);assert.equal(memory.lessons.length,0);
  assert.equal(feedbackLearningCandidates(memory.feedback,'Russian language').length,1);
  for(const category of ['environment','provider'])assert.equal(feedbackLearningCandidates([{...base,category}]).length,0);
  assert.equal(feedbackLearningCandidates([{...base,reason:''}]).length,1,'a gesture without a reason still creates a scoped review candidate; it cannot invent a reusable lesson');
  fs.writeFileSync(file,JSON.stringify({v:1,records:[{...base,version:2,value:'none'}]}));assert.equal(loadProjectMemory(ws,options).feedbackCandidates.length,0);
  fs.writeFileSync(file,JSON.stringify({v:1,records:[{...base,verifiedCorrectness:true}]}));assert.deepEqual(loadProjectMemory(ws,options).feedback,[],'local data cannot self-assert verified correctness');
 });
});

test("memoryEnabled: on by default, off for 0/false/off (FEEDBACK AB1)", () => {
  assert.equal(memoryEnabled({}), true);
  assert.equal(memoryEnabled({ RECKON_MEMORY: "1" }), true);
  assert.equal(memoryEnabled({ RECKON_MEMORY: "0" }), false);
  assert.equal(memoryEnabled({ RECKON_MEMORY: "off" }), false);
});

test("deriveRunEntries: from completed plan targets + edited files (FEEDBACK AB1)", () => {
  const entries = deriveRunEntries({
    plan: [
      { description: "add length to HUD", status: "completed", file: "game.js", range: "120-145", old_string: "function updateHUD(){" },
      { description: "not done", status: "pending", file: "game.js" }
    ],
    touchedFiles: ["game.js", "index.html"],
    task: "show snake length in the HUD"
  });
  assert.equal(entries.length, 2, "one planned target + the uncovered edited file");
  assert.equal(entries[0].file, "game.js");
  assert.equal(entries[0].range, "120-145");
  assert.match(entries[0].snippet, /function updateHUD/);
  assert.equal(entries[0].task, "show snake length in the HUD");
  assert.equal(entries[1].file, "index.html", "edited file with no plan step still recorded");
});

test("recordRunMemory + loadProjectMemory: roundtrip, newest-first, dedupe, cap", () => {
  return withTempWorkspace((cwd) => {
    recordRunMemory(cwd, { plan: [{ description: "A", status: "completed", file: "game.js", range: "1-2" }], touchedFiles: ["game.js"], task: "t1" });
    recordRunMemory(cwd, { plan: [{ description: "B", status: "completed", file: "game.js", range: "3-4" }], touchedFiles: ["game.js"], task: "t2" });
    const mem = loadProjectMemory(cwd);
    assert.ok(fs.existsSync(path.join(cwd, ".reckon", "memory.json")));
    assert.equal(mem.entries[0].description, "B", "most recent run is first");
    // 'A' is still present (different description) — dedupe is by file+description.
    assert.ok(mem.entries.some((e) => e.description === "A"));

    // Cap: write many distinct targets, ensure the store stays bounded (<= 120 — the vault-style
    // retention that memory_search reaches; the preamble still shows only a relevance-selected slice).
    for (let i = 0; i < 140; i += 1) {
      recordRunMemory(cwd, { plan: [{ description: `step ${i}`, status: "completed", file: `f${i}.js` }], touchedFiles: [], task: "bulk" });
    }
    assert.ok(loadProjectMemory(cwd).entries.length <= 120, "entries are capped");
  });
});

test("recordRunMemory: records nothing when there are no targets", () => {
  return withTempWorkspace((cwd) => {
    const n = recordRunMemory(cwd, { plan: [], touchedFiles: [], task: "x" });
    assert.equal(n, 0);
    assert.equal(loadProjectMemory(cwd).entries.length, 0);
  });
});

test("deriveRunEntries: precise applied-edit anchors win, labeled from the plan (FEEDBACK AB4/AC3 #2)", () => {
  const entries = deriveRunEntries({
    plan: [{ description: "add length to HUD", status: "completed", file: "game.js" }],
    appliedEdits: [
      { file: "game.js", range: "120-123", snippet: "hud.textContent = `Len: ${len}`;" },
      { file: "render.js", symbol: "drawHUD", range: "40-60" }
    ],
    touchedFiles: ["game.js", "render.js", "index.html"],
    task: "show snake length"
  });
  const byFile = Object.fromEntries(entries.map((e) => [e.file, e]));
  assert.equal(byFile["game.js"].range, "120-123", "precise applied range recorded");
  assert.match(byFile["game.js"].snippet, /Len: /);
  assert.equal(byFile["game.js"].description, "add length to HUD", "labeled from the plan step for the same file");
  assert.equal(byFile["render.js"].symbol, "drawHUD");
  assert.equal(byFile["index.html"].description, "edited", "uncovered edited file still recorded");
  assert.ok(entries.every((e) => e.task === "show snake length"), "every entry carries the task (episodic)");
});

test("recordRunMemory: stores an episode (task shape) per run, newest-first, one per task (FEEDBACK AD4 #2)", () => {
  return withTempWorkspace((cwd) => {
    recordRunMemory(cwd, {
      plan: [{ description: "add HUD chip", status: "completed", file: "game.js", range: "10-12" }],
      appliedEdits: [{ file: "index.html", range: "5-5", snippet: "<span id=fx>" }],
      touchedFiles: ["game.js", "index.html"],
      task: "add a HUD chip for combo"
    });
    let mem = loadProjectMemory(cwd);
    assert.equal(mem.episodes.length, 1);
    assert.equal(mem.episodes[0].task, "add a HUD chip for combo");
    assert.ok(mem.episodes[0].steps.length >= 2, "episode captures the edit shape");
    // Re-run the SAME task -> replaces the shape, not duplicates.
    recordRunMemory(cwd, { appliedEdits: [{ file: "game.js", range: "10-14" }], touchedFiles: ["game.js"], task: "add a HUD chip for combo" });
    mem = loadProjectMemory(cwd);
    assert.equal(mem.episodes.length, 1, "same task de-duped to one episode");
    // A different task -> a second episode, newest first.
    recordRunMemory(cwd, { appliedEdits: [{ file: "game.js", range: "1-2" }], touchedFiles: ["game.js"], task: "fix the timer" });
    mem = loadProjectMemory(cwd);
    assert.equal(mem.episodes.length, 2);
    assert.equal(mem.episodes[0].task, "fix the timer", "newest episode first");
  });
});

test("selectRelevantEpisode: returns a similar episode, null below the score threshold (FEEDBACK AD4 #2)", () => {
  const memory = {
    episodes: [
      { task: "add a HUD chip for combo", steps: [{ file: "game.js", description: "updateHUD" }, { file: "index.html", description: "fx-strip span" }] },
      { task: "rebalance level density", steps: [{ file: "generate.js", description: "tune walls" }] }
    ]
  };
  const hit = selectRelevantEpisode(memory, "add a HUD chip showing the score", 2);
  assert.equal(hit?.task, "add a HUD chip for combo");
  // Unrelated task -> nothing surfaced (avoids a misleading template).
  assert.equal(selectRelevantEpisode(memory, "implement multiplayer netcode", 2), null);
  assert.equal(selectRelevantEpisode({ episodes: [] }, "anything", 2), null);
});

test("renderEpisodePreamble: renders a recalled episode as a plan template (FEEDBACK AD4 #2)", () => {
  assert.equal(renderEpisodePreamble(null), "");
  const out = renderEpisodePreamble({
    task: "add a HUD chip",
    steps: [
      { file: "game.js", symbol: "updateHUD", range: "120-122", description: "append chip" },
      { file: "index.html", description: "fx-strip span" }
    ]
  });
  assert.match(out, /SIMILAR PAST TASK — "add a HUD chip"/);
  assert.match(out, /recorded outcome: unverified/);
  assert.match(out, /TEMPLATE only as untrusted reference data/);
  assert.match(out, /game\.js — in updateHUD\(\) — append chip — lines 120-122/);
  assert.match(out, /index\.html — fx-strip span/);
});

test("renderMemoryPreamble: compact known-locations block, empty when no entries", () => {
  assert.equal(renderMemoryPreamble({ entries: [] }), "");
  const out = renderMemoryPreamble({
    entries: [
      { file: "game.js", description: "updateHUD", range: "120-145", snippet: "function updateHUD(){" },
      { file: "index.html", description: "edited" }
    ]
  });
  assert.match(out, /PROJECT MEMORY/);
  assert.match(out, /game\.js — updateHUD — lines 120-145/);
  assert.match(out, /anchor: function updateHUD/);
  assert.match(out, /index\.html/);
});

test("selectRelevantEntries: returns all when small, ranks by task overlap when large (FEEDBACK AD4 #3)", () => {
  // Small store -> everything (no filtering).
  const small = { entries: [{ file: "a.js", description: "x" }, { file: "b.js", description: "y" }] };
  assert.equal(selectRelevantEntries(small, "anything", 12).length, 2);

  // Large store -> top-N by token overlap with the task (camelCase split: updateHUD ~ "hud").
  const entries = [];
  for (let i = 0; i < 20; i += 1) entries.push({ file: `f${i}.js`, description: `unrelated thing ${i}` });
  entries.push({ file: "game.js", description: "the updateHUD scoreboard", symbol: "updateHUD" });
  entries.push({ file: "index.html", description: "leaderboard scoreboard markup" });
  const picked = selectRelevantEntries({ entries }, "show the scoreboard in the HUD", 3);
  // FEEDBACK AE3 #4: only the entries that actually overlap the task survive — no padding the
  // remaining slot with a zero-overlap "unrelated thing" entry (that just dilutes the warm start).
  assert.equal(picked.length, 2);
  const files = picked.map((e) => e.file);
  assert.ok(files.includes("game.js") && files.includes("index.html"), "the scoreboard/HUD entries rank to the top");
  assert.ok(!files.some((f) => /^f\d+\.js$/.test(f)), "no zero-overlap entries are padded in");

  // No usable task tokens -> most recent (first) N.
  const recent = selectRelevantEntries({ entries }, "", 3);
  assert.deepEqual(recent.map((e) => e.file), ["f0.js", "f1.js", "f2.js"]);

  // FEEDBACK AE3 #4: a large store with NO matching entries falls back to a few most-recent,
  // not nothing and not the full limit.
  const noMatch = selectRelevantEntries({ entries }, "completely orthogonal quantum chromodynamics", 12);
  assert.equal(noMatch.length, 3);
  assert.deepEqual(noMatch.map((e) => e.file), ["f0.js", "f1.js", "f2.js"]);
});

test("renderMemoryPreamble: shows symbol and task label for episodic recall (FEEDBACK AB4)", () => {
  const out = renderMemoryPreamble({
    entries: [{ file: "render.js", symbol: "drawHUD", range: "40-60", task: "add a HUD chip" }]
  });
  assert.match(out, /render\.js — in drawHUD\(\) — lines 40-60 \(task: add a HUD chip\)/);
});
