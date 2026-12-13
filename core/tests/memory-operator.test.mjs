// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM TencentDB-Agent-Memory (its Panel + the 2.0.1 single-entry override), v3.40.0, on their stated
// principle that human review beats automatic enforcement.
//
// OUR GAP: the store could only correct ITSELF — the dead-anchor heal (the file vanished) and the transfer ledger
// (the hint stopped paying off). That leaves the middle case uncovered: a hint that is LIVE BUT WRONG, because the
// file still exists and the code moved inside it. Nobody could see what the store believed, and nobody could tell
// it otherwise. Same release: a learned skill now carries the BOUNDARY of where it applies and the check that
// verifies it, because a procedure retrieved by keyword overlap is otherwise applied wherever the keywords land.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from 'node:child_process';

import {
  explainMemoryFor,
  forgetMemory,
  summarizeMemory,
  renderMemoryInventory,
  renderMemoryExplanation,
  loadProjectMemory
} from "../scripts/lib/project-memory.mjs";
import {
  splitProcedureBoundary,
  renderSkillMarkdown,
  parseSkillMarkdown,
  renderSkillsPreamble,
  buildEnrichmentPrompt
} from "../scripts/lib/skills-learn.mjs";

const STORE = {
  entries: [
    { file: "src/kept.py", description: "the live one", uses: 3, transfers: 2, at: "2026-08-01T00:00:00Z", src: "run-1" },
    { file: "src/moved.py", description: "stale hint — the symbol moved", uses: 5, transfers: 0, at: "2026-07-01T00:00:00Z", snippet: "def old_name(" },
    { file: "src/never.py", description: "edited", uses: 0, transfers: 0, seed: true }
  ],
  lessons: [{ text: "src/moved.py needs a wiring check", kind: "wiring", hits: 2 }],
  episodes: [{ task: "wire the index", steps: [{ file: "src/moved.py" }], evidence: [".reckon/compaction/segment_001.md"] }],
  scenarios: [{ tasks: ["a", "b", "c"], files: ["src/kept.py"], count: 3 }],
  transferStats: {}
};

function workspaceWith(store) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-memop-"));
  fs.mkdirSync(path.join(dir, ".git"));
  fs.mkdirSync(path.join(dir, ".reckon"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".reckon", "memory.json"), JSON.stringify(store, null, 2), "utf8");
  return dir;
}

test('audit memory transactions: concurrent native Node writers retain every update without shell workers', async () => {
  const cwd = workspaceWith(STORE);
  const moduleUrl = new URL('../scripts/lib/project-memory.mjs', import.meta.url).href;
  const code = `import {markMemoryUse} from ${JSON.stringify(moduleUrl)};for(let i=0;i<20;i++)markMemoryUse(${JSON.stringify(cwd)},{entries:[{file:'src/kept.py',description:'the live one'}]});`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; child.stderr.on('data', bytes => stderr += bytes.toString());
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 20000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', status => { clearTimeout(timer); status === 0 ? resolve() : reject(new Error(`memory worker ${status}: ${stderr}`)); });
  });
  try {
    const workers = await Promise.allSettled([run(), run()]);
    assert.ok(workers.every(worker => worker.status === 'fulfilled'), workers.filter(worker => worker.status === 'rejected').map(worker => worker.reason.message).join('\n'));
    assert.equal(loadProjectMemory(cwd).entries[0].uses, 43, '3 prior uses plus forty serialized updates');
    const raw = JSON.parse(fs.readFileSync(path.join(cwd, '.reckon/memory.json'), 'utf8'));
    assert.equal(raw.revision, 40); assert.equal(fs.existsSync(path.join(cwd, '.reckon/memory.lock')), false);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test("summarizeMemory: the eviction ladder, surfaced — proven vs merely injected vs never surfaced", () => {
  const s = summarizeMemory(STORE);
  assert.deepEqual(
    { entries: s.entries, transferred: s.transferred, usedOnly: s.usedOnly, unused: s.unused, seeded: s.seeded },
    { entries: 3, transferred: 1, usedOnly: 1, unused: 1, seeded: 1 }
  );
  assert.equal(s.lessons, 1);
  assert.equal(s.episodes, 1);
  assert.equal(s.scenarios, 1);
});

test("renderMemoryInventory: what the store holds and what has actually paid off", () => {
  const out = renderMemoryInventory(STORE);
  assert.match(out, /3 location hint\(s\)/);
  assert.match(out, /1 hint\(s\) named files a later run edited/);
  assert.match(out, /not evidence of accepted quality/);
  assert.match(out, /`src\/kept\.py`/);
  assert.match(out, /transferred ×2/);
  assert.match(out, /never surfaced/);
  // Strongest evidence leads — the operator reads the top of the list, so that is where the trusted hint belongs.
  const keptAt = out.indexOf("src/kept.py");
  const neverAt = out.indexOf("src/never.py");
  assert.ok(keptAt > 0 && keptAt < neverAt, "a transferred hint ranks above one nobody ever surfaced");
});

test("renderMemoryInventory: a SUSPENDED store says so — it explains why nothing is being injected", () => {
  const suspended = { ...STORE, transferStats: { suspended: true, noTransferStreak: 5 } };
  const out = renderMemoryInventory(suspended);
  assert.match(out, /SUSPENDED/);
  assert.match(out, /not being injected/);
});

test("explainMemoryFor: every record touching a file, across all four layers", () => {
  const found = explainMemoryFor(STORE, "src/moved.py");
  assert.equal(found.entries.length, 1);
  assert.equal(found.lessons.length, 1, "a lesson that names the file is part of what the store believes about it");
  assert.equal(found.episodes.length, 1);
  assert.equal(found.scenarios.length, 0);
  // A path fragment works — the operator types what they remember, not a canonical key.
  assert.equal(explainMemoryFor(STORE, "moved").entries.length, 1);
  assert.equal(explainMemoryFor(STORE, "").entries.length, 0);
});

test("renderMemoryExplanation: names the evidence AND how to correct it", () => {
  const out = renderMemoryExplanation(explainMemoryFor(STORE, "src/moved.py"), "src/moved.py");
  assert.match(out, /injected ×5, transferred ×0/, "the counters are the reason it keeps appearing");
  assert.match(out, /Anchor:/);
  assert.match(out, /memory forget/, "seeing a wrong hint is useless without the way to drop it");
  assert.match(renderMemoryExplanation(explainMemoryFor(STORE, "nothing"), "nothing"), /Nothing in project memory/);
});

test("forgetMemory: the operator override — drops a LIVE but wrong hint across every layer", () => {
  const ws = workspaceWith(STORE);
  try {
    const removed = forgetMemory(ws, "src/moved.py");
    assert.deepEqual(
      { removed: removed.removed, entries: removed.entries, lessons: removed.lessons, episodes: removed.episodes },
      { removed: 3, entries: 1, lessons: 1, episodes: 1 }
    );
    const after = loadProjectMemory(ws);
    assert.deepEqual(after.entries.map((e) => e.file), ["src/kept.py", "src/never.py"], "only the named records go");
    assert.equal(after.lessons.length, 0);
    assert.equal(after.scenarios.length, 1, "an untouched layer is left alone");
    assert.equal(forgetMemory(ws, "src/moved.py"), null, "nothing left to forget the second time");
    assert.equal(forgetMemory(ws, ""), null);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// ── skills: the boundary and the forward check ────────────────────────────────────────────────────

test("buildEnrichmentPrompt: asks for the boundary at the one moment the model still sees the run", () => {
  const prompt = buildEnrichmentPrompt({ task: "add a search index", gate: "pytest -q", changedFiles: ["a.py"] });
  assert.match(prompt, /NOT-WHEN:/);
  assert.match(prompt, /WRONG thing to do/);
  assert.match(prompt, /unknown/, "an honest 'no basis for a boundary' answer must be available");
});

test("splitProcedureBoundary: the boundary is separated, and an empty one stays empty", () => {
  const withBoundary = splitProcedureBoundary(
    "1. Add the module.\n2. Wire it into the pipeline.\nNOT-WHEN: the feature lives in the Qt UI thread — that path needs run_on_qt_thread instead."
  );
  assert.match(withBoundary.procedure, /Wire it into the pipeline/);
  assert.ok(!withBoundary.procedure.includes("NOT-WHEN"), "the boundary is not left inside the steps");
  assert.match(withBoundary.notWhen, /Qt UI thread/);

  // "unknown" is the model saying it has no basis — recording it as a boundary would be inventing one.
  const unknown = splitProcedureBoundary(
    "1. Add the module.\n2. Wire it into the pipeline and cover it with a test.\nNOT-WHEN: unknown — this was proven on one task only"
  );
  assert.equal(unknown.notWhen, "");
  assert.match(unknown.procedure, /Wire it into the pipeline/);

  // No line at all: still a valid skill.
  const none = splitProcedureBoundary("1. Do the thing that is long enough to be a procedure.");
  assert.equal(none.notWhen, "");
  assert.ok(none.procedure);
});

test("skill markdown: the boundary and the forward check round-trip", () => {
  const skill = {
    name: "add-search-index",
    status: "active",
    description: "add a search index",
    whenToUse: "A future task like: add a search index",
    notWhen: "the change lives in the Qt UI thread",
    gate: "pytest -q",
    triggers: ["search", "index"],
    files: ["kb_search.py"],
    procedure: "1. Add the module.\n2. Wire it in."
  };
  const md = renderSkillMarkdown(skill);
  assert.match(md, /does_not_apply_when: the change lives in the Qt UI thread/);
  assert.match(md, /\*\*Does NOT apply when:\*\* the change lives in the Qt UI thread/);
  // The gate was stored as past-tense provenance; a future run needs it as an instruction.
  assert.match(md, /\*\*Verify with:\*\* `pytest -q`/);
  const back = parseSkillMarkdown(md, "fallback");
  assert.equal(back.notWhen, "the change lives in the Qt UI thread");
  assert.equal(back.gate, "pytest -q");
});

test("renderSkillsPreamble: the boundary rides WITH the injected skill, not just in the file", () => {
  const preamble = renderSkillsPreamble([
    {
      name: "add-search-index",
      gate: "pytest -q",
      whenToUse: "a search-index task",
      notWhen: "the change lives in the Qt UI thread",
      body: "1. Add the module."
    }
  ]);
  assert.match(preamble, /Does NOT apply when: the change lives in the Qt UI thread/);
  assert.match(preamble, /ignore this skill/, "the instruction has to be actionable, not just informative");
  // A skill with no recorded boundary injects exactly as before.
  const plain = renderSkillsPreamble([{ name: "x", gate: "npm test", whenToUse: "w", body: "1. do" }]);
  assert.ok(!plain.includes("Does NOT apply when"));
});
