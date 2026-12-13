// SPDX-License-Identifier: AGPL-3.0-or-later
// TencentDB-Agent-Memory cycle (v3.28.0): L1→L2 episode consolidation, provenance pointers,
// BM25+RRF hybrid recall, and the git-history cold-start seed.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  consolidateEpisodes,
  recordRunMemory,
  recordLessons,
  loadProjectMemory,
  selectRelevantEpisode,
  renderEpisodePreamble,
  pruneDeadAnchors,
  searchProjectMemory,
  buildGitSeedEntries,
  seedProjectMemoryFromGit,
  hasProjectMemory
} from "../scripts/lib/project-memory.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const ep = (task, files, at = "2026-08-01T00:00:00Z") => ({
  task,
  at,
  steps: files.map((f) => ({ file: f, description: `edit ${f}` }))
});

// ---- 1. consolidation ----------------------------------------------------------------------------

test("consolidateEpisodes: three same-area episodes collapse into one scenario; two do not", () => {
  const area = ["client/fuel.mjs", "client/render-util.cjs"];
  const three = [ep("fix fuel unknown", area, "2026-08-03T00:00:00Z"), ep("fuel color", area), ep("fuel gauge", area)];
  const out = consolidateEpisodes(three, []);
  assert.equal(out.scenarios.length, 1, "a cluster of 3 becomes a scenario");
  assert.equal(out.episodes.length, 0, "member episodes leave the store");
  const sc = out.scenarios[0];
  assert.equal(sc.kind, "scenario");
  assert.equal(sc.count, 3);
  assert.deepEqual([...sc.tasks].sort(), ["fix fuel unknown", "fuel color", "fuel gauge"]);
  assert.ok(sc.files.includes("client/fuel.mjs"));
  assert.equal(sc.at, "2026-08-03T00:00:00Z", "newest episode stamps the scenario");

  const two = consolidateEpisodes([ep("a", area), ep("b", area)], []);
  assert.equal(two.scenarios.length, 0, "two episodes are not a scenario");
  assert.equal(two.episodes.length, 2);
});

test("consolidateEpisodes: unrelated episodes stay; a new episode is absorbed into an existing scenario without double counting", () => {
  const area = ["server/power.mjs", "server-py/power.py"];
  const scenario = {
    kind: "scenario", tasks: ["power budget", "power drain"], files: [...area], count: 3,
    steps: [{ file: "server/power.mjs", description: "edit" }], at: "2026-08-01T00:00:00Z"
  };
  const fresh = ep("power surge handling", area, "2026-08-03T00:00:00Z");
  const unrelated = ep("readme tweak", ["docs/notes.mjs"]);
  const out = consolidateEpisodes([fresh, unrelated], [scenario]);
  assert.equal(out.scenarios.length, 1);
  assert.equal(out.scenarios[0].count, 4, "absorption counts a NEW task");
  assert.ok(out.scenarios[0].tasks.includes("power surge handling"));
  assert.deepEqual(out.episodes.map((e) => e.task), ["readme tweak"], "unrelated episode survives");

  // A re-run of a task the scenario already names refreshes the shape but does NOT inflate the count.
  const rerun = consolidateEpisodes([ep("power surge handling", area)], [out.scenarios[0]]);
  assert.equal(rerun.scenarios[0].count, 4, "same-task re-run does not count again");
});

test("recordRunMemory: three same-area runs consolidate on disk; provenance lands on entries and episodes", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "hot.mjs"), "export const x = 1;\n", "utf8");
    for (const task of ["first fuel task", "second fuel task", "third fuel task"]) {
      recordRunMemory(cwd, {
        appliedEdits: [{ file: "hot.mjs", description: "tweak" }],
        touchedFiles: ["hot.mjs"],
        task,
        src: `stamp-${task}`,
        evidence: [".reckon/compaction/segment_000.md"]
      });
    }
    const mem = loadProjectMemory(cwd);
    assert.equal(mem.scenarios.length, 1, "third run consolidates the area");
    assert.equal(mem.scenarios[0].count, 3);
    assert.equal(mem.episodes.length, 0);
    const entry = mem.entries.find((e) => e.file === "hot.mjs");
    assert.ok(entry.at, "entry carries its record time");
    assert.match(entry.src, /^stamp-/, "entry carries the run stamp");
  });
});

test("selectRelevantEpisode + renderEpisodePreamble: a scenario competes and renders as an aggregate template", () => {
  const memory = {
    episodes: [],
    scenarios: [{
      kind: "scenario",
      tasks: ["fix fuel gauge", "fuel color tweak", "fuel unknown state"],
      files: ["client/fuel.mjs"],
      steps: [{ file: "client/fuel.mjs", description: "guard the missing field" }],
      count: 3
    }]
  };
  const hit = selectRelevantEpisode(memory, "handle the fuel gauge edge case", 2);
  assert.ok(hit, "scenario selected");
  assert.equal(hit.kind, "scenario");
  const text = renderEpisodePreamble(hit);
  assert.match(text, /SIMILAR PAST TASKS — 3 related tasks/);
  assert.match(text, /client\/fuel\.mjs/);
});

test("pruneDeadAnchors: dead files leave a scenario; an all-dead scenario is dropped", () => {
  const memory = {
    entries: [], episodes: [], lessons: [],
    scenarios: [
      { kind: "scenario", tasks: ["a"], files: ["alive.mjs", "gone.mjs"], steps: [], count: 3 },
      { kind: "scenario", tasks: ["b"], files: ["gone.mjs"], steps: [], count: 3 }
    ]
  };
  const { memory: healed, pruned } = pruneDeadAnchors(memory, (f) => f === "alive.mjs");
  assert.equal(healed.scenarios.length, 1);
  assert.deepEqual(healed.scenarios[0].files, ["alive.mjs"]);
  assert.equal(pruned, 1, "the dropped scenario is counted");
});

// ---- 2. provenance -------------------------------------------------------------------------------

test("recordLessons: a fresh or superseded lesson carries its derivation time", () => {
  return withTempWorkspace((cwd) => {
    recordLessons(cwd, [{ kind: "missing-tests", text: "write the test", tags: ["test"] }]);
    const mem = loadProjectMemory(cwd);
    assert.ok(mem.lessons[0].at, "fresh lesson stamped");
    recordLessons(cwd, [{ kind: "missing-tests", text: "write the test — reworded", tags: ["test"] }]);
    const after = loadProjectMemory(cwd);
    assert.equal(after.lessons[0].hits, 2);
    assert.ok(after.lessons[0].at >= mem.lessons[0].at, "supersede refreshes the stamp");
  });
});

test("searchProjectMemory: an episode's evidence pointer and an entry's record date are shown", () => {
  const memory = {
    entries: [{ file: "src/x.mjs", description: "wire the exporter", at: "2026-08-01T10:00:00Z" }],
    episodes: [{ task: "wire the exporter", steps: [{ file: "src/x.mjs" }], evidence: [".reckon/compaction/segment_004.md"] }],
    lessons: [], scenarios: []
  };
  const results = searchProjectMemory(memory, "exporter");
  assert.ok(results.find((r) => r.kind === "location" && /recorded 2026-08-01/.test(r.text)));
  assert.ok(results.find((r) => r.kind === "episode" && /evidence: \.reckon\/compaction\/segment_004\.md/.test(r.text)));
});

// ---- 3. BM25 + RRF -------------------------------------------------------------------------------

test("searchProjectMemory: BM25 — a rare discriminating term outranks a store-wide common one", () => {
  const entries = [
    { file: "src/a.mjs", description: "export the report" },
    { file: "src/b.mjs", description: "export the summary" },
    { file: "src/c.mjs", description: "export the totals" },
    { file: "src/d.mjs", description: "export the header" },
    { file: "src/rare.mjs", description: "backpressure guard for the export stream" }
  ];
  const results = searchProjectMemory({ entries, episodes: [], lessons: [], scenarios: [] }, "backpressure export");
  assert.match(results[0].text, /rare\.mjs/, "the entry holding the rare term ranks first");
});

test("searchProjectMemory: RRF benefit leg — a transferred hint outranks an equally-worded unused twin", () => {
  const entries = [
    { file: "src/one.mjs", description: "rotate the auth token" },
    { file: "src/two.mjs", description: "rotate the auth token", transfers: 2 }
  ];
  const results = searchProjectMemory({ entries, episodes: [], lessons: [], scenarios: [] }, "auth token");
  assert.match(results[0].text, /two\.mjs/, "proven benefit breaks the relevance tie");
});

test("searchProjectMemory: scenarios are searchable; no-signal queries still return nothing", () => {
  const memory = {
    entries: [], episodes: [], lessons: [],
    scenarios: [{ kind: "scenario", tasks: ["fix fuel gauge"], files: ["client/fuel.mjs"], steps: [], count: 3 }]
  };
  const hit = searchProjectMemory(memory, "fuel gauge");
  assert.equal(hit[0].kind, "scenario");
  assert.match(hit[0].text, /3 similar tasks/);
  assert.deepEqual(searchProjectMemory(memory, "the and for"), []);
});

// ---- 4. git-history cold-start seed --------------------------------------------------------------

const LOG = [
  "@@aaa111",
  "client/fuel.mjs",
  "client/render-util.cjs",
  "",
  "@@bbb222",
  "client/fuel.mjs",
  "client/render-util.cjs",
  "docs/notes.md",
  "",
  "@@ccc333",
  "client/fuel.mjs",
  "server/power.mjs",
  "",
  "@@ddd444",
  "client/fuel.mjs",
  "client/render-util.cjs",
  "",
  // a mega-commit (release/format) must not vote
  "@@eee555",
  ...Array.from({ length: 25 }, (_, i) => `bulk/file${i}.mjs`),
  "",
  "@@fff666",
  "node_modules/dep/index.mjs",
  "client/gone.mjs"
].join("\n");

test("buildGitSeedEntries: hot files + strongest co-change partner; mega-commits, non-code, ignored dirs and dead files stay out", () => {
  const alive = new Set(["client/fuel.mjs", "client/render-util.cjs", "server/power.mjs"]);
  const seeds = buildGitSeedEntries(LOG, { fileExists: (f) => alive.has(f) });
  const files = seeds.map((s) => s.file);
  assert.ok(files.includes("client/fuel.mjs"), "hot file seeded");
  assert.ok(files.includes("client/render-util.cjs"));
  assert.ok(!files.includes("docs/notes.md"), "non-code filtered");
  assert.ok(!files.includes("bulk/file0.mjs"), "mega-commit files carry no vote");
  assert.ok(!files.includes("node_modules/dep/index.mjs"), "ignored dirs filtered");
  assert.ok(!files.includes("client/gone.mjs"), "a deleted file is not a hint");
  assert.ok(!files.includes("server/power.mjs"), "below the change floor (1 commit) stays out");
  const fuel = seeds.find((s) => s.file === "client/fuel.mjs");
  assert.match(fuel.description, /hot area: changed in 4 of the last 5 commits/);
  assert.match(fuel.description, /co-changes with client\/render-util\.cjs \(3×\)/);
  assert.equal(fuel.seed, true);
  assert.ok(fuel.at, "seeds are stamped");
});

test("seedProjectMemoryFromGit: seeds only a store-less workspace, never creates an empty store, never touches an existing one", () => {
  return withTempWorkspace((cwd) => {
    for (const f of ["client/fuel.mjs", "client/render-util.cjs"]) {
      fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true });
      fs.writeFileSync(path.join(cwd, f), "// x\n", "utf8");
    }
    // an empty log yields nothing — and must NOT create the store file.
    assert.equal(seedProjectMemoryFromGit(cwd, ""), 0);
    assert.equal(hasProjectMemory(cwd), false, "no empty store on a fruitless seed");

    const n = seedProjectMemoryFromGit(cwd, LOG);
    assert.ok(n >= 2, "seeded from history");
    const mem = loadProjectMemory(cwd);
    assert.equal(mem.entries.every((e) => e.seed === true), true);

    // A second call must not overwrite the (now-existing) store.
    assert.equal(seedProjectMemoryFromGit(cwd, LOG), 0, "existing store untouched");
  });
});
