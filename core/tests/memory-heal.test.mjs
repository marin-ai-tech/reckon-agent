// SPDX-License-Identifier: AGPL-3.0-or-later
// obsidian-mind-inspired adoptions: memory self-healing (dead-anchor pruning — a record pointing at a
// renamed/deleted file must not become a hallucinated warm-start hint) and the context-injection meter
// (what the per-project prefix injection cost, the flip side of the compression report).
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import { pruneDeadAnchors, loadProjectMemoryHealed, loadProjectMemory, recordLessons, selectRelevantLessons, renderLessonsPreamble } from "../scripts/lib/project-memory.mjs";
import { buildContextInjectionReport } from "../scripts/lib/agent.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const MEM = {
  entries: [
    { file: "src/alive.mjs", description: "edited" },
    { file: "src/gone.mjs", description: "edited" }
  ],
  episodes: [
    { task: "half-alive", steps: [{ file: "src/alive.mjs", description: "a" }, { file: "src/gone.mjs", description: "b" }] },
    { task: "all-dead", steps: [{ file: "src/gone.mjs", description: "c" }] }
  ],
  lessons: [{ tags: ["parity"], text: "mirror tests in both backends", hits: 2 }]
};

test("pruneDeadAnchors: dead entries dropped, half-alive episode kept, all-dead episode dropped, lessons untouched", () => {
  const { memory, pruned } = pruneDeadAnchors(MEM, (f) => f === "src/alive.mjs");
  assert.deepEqual(memory.entries.map((e) => e.file), ["src/alive.mjs"]);
  assert.deepEqual(memory.episodes.map((e) => e.task), ["half-alive"], "a partially-alive episode is still a template");
  assert.equal(memory.lessons.length, 1, "lessons are pattern-level — never pruned here");
  assert.equal(pruned, 2); // 1 entry + 1 episode
});

test("pruneDeadAnchors: a throwing fileExists counts as dead (fail-safe), empty store is a no-op", () => {
  const { memory, pruned } = pruneDeadAnchors(MEM, () => { throw new Error("fs broke"); });
  assert.equal(memory.entries.length, 0);
  assert.equal(pruned, 4); // 2 entries + 2 episodes — everything anchored counts as dead
  // transferStats (arXiv:2607.05609 transfer ledger) rides through the heal untouched.
  // v3.28.0: the healed shape also carries `scenarios` (TencentDB-inspired L2 consolidation).
  assert.deepEqual(pruneDeadAnchors({}, () => true), { memory: { entries: [], episodes: [], lessons: [], decisions: [], scenarios: [], transferStats: {}, learningComparisons: [] }, pruned: 0 });
  const withStats = pruneDeadAnchors({ transferStats: { streak: 2, suspended: false } }, () => true);
  assert.deepEqual(withStats.memory.transferStats, { streak: 2, suspended: false });
  const comparison = { v: 1, id: "kept", selected: "baseline" };
  assert.deepEqual(pruneDeadAnchors({ learningComparisons: [comparison] }, () => false).memory.learningComparisons, [comparison], "comparison provenance is not a dead file anchor");
});

test("loadProjectMemoryHealed: heals AND persists only when something was pruned", () => {
  return withTempWorkspace((root) => {
    fs.mkdirSync(path.join(root, ".reckon"), { recursive: true });
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "alive.mjs"), "// x\n", "utf8");
    fs.writeFileSync(path.join(root, ".reckon", "memory.json"), JSON.stringify(MEM), "utf8");

    const first = loadProjectMemoryHealed(root);
    assert.equal(first.pruned, 2);
    assert.deepEqual(first.memory.entries.map((e) => e.file), ["src/alive.mjs"]);
    // The store on disk is healed too, so memory_search and the next run see the clean copy.
    const onDisk = loadProjectMemory(root);
    assert.equal(onDisk.entries.length, 1);
    assert.equal(onDisk.lessons.length, 1);

    const second = loadProjectMemoryHealed(root);
    assert.equal(second.pruned, 0, "already-healed store prunes nothing");
    // A genuinely valid fact is persisted BEFORE an existing file changes, not labelled stale after the fact.
    const target=path.join(root,"src/alive.mjs");
    fs.writeFileSync(target, "export const fallback = 'en';\n");
    recordLessons(root,[{kind:"historical-fallback",text:"src/alive.mjs fallback is en; verify the current source",tags:["fallback"]}]);
    const historical=loadProjectMemory(root).lessons.find(l=>l.kind==="historical-fallback");
    assert.ok(historical.at);assert.match(fs.readFileSync(target,"utf8"),/'en'/);
    fs.writeFileSync(target, "export const fallback = 'de';\n");
    const changed=loadProjectMemoryHealed(root);
    assert.equal(changed.pruned,0,"an existing changed source is not a deleted anchor");
    const selected=selectRelevantLessons(changed.memory,"fallback src/alive.mjs");
    assert.ok(selected.some(l=>l.kind===historical.kind && l.text===historical.text && l.at===historical.at));
    assert.match(renderLessonsPreamble(selected),/en/);
    assert.match(fs.readFileSync(target,"utf8"),/'de'/,"retrieval is historical evidence, never proof of the current fact");
  });
});

test("buildContextInjectionReport + footer meter: per-bucket ≈tokens; silent when nothing was injected", () => {
  const report = buildContextInjectionReport({ injectedMemoryChars: 2000, injectedSkillsChars: 800, injectedDirectiveChars: 1200 });
  assert.equal(report.injectedTokensEst, 500 + 200 + 300);
  const footer = buildTaskFooter({ exitStatus: 0, summary: "ok", contextInjection: report }).join("\n");
  assert.match(footer, /context injected: ≈1000 tokens/);
  assert.match(footer, /memory 500/);
  assert.match(footer, /skills 200/);
  assert.match(footer, /directives 300/);

  const resume = buildTaskFooter({ exitStatus: 0, summary: "ok", contextInjection: buildContextInjectionReport({}) }).join("\n");
  assert.ok(!resume.includes("context injected"), "a resume (nothing injected) shows no meter line");
});
