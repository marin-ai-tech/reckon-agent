// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { makeTempDir } from "./helpers.mjs";
import {
  resolveLearnSkills, slugifyTask, skillWorthy, distillSkill, runChangedFiles,
  renderSkillMarkdown, parseSkillMarkdown, scoreSkillMatch, selectRelevantSkills, buildTriggerWeight, renderSkillsPreamble,
  listSkills, saveCandidateSkill, setSkillStatus, removeSkill,
  resolveSkillTtlDays, decayDecisions, touchSkillsUsed, applyDecay,
  resolveEnrichSkills, buildEnrichmentPrompt, sanitizeProcedure
} from "../scripts/lib/skills-learn.mjs";

const DAY = 86400000;

// FEEDBACK (feature — learned skills): a proven procedure is distilled ONLY from a gate-passing run, written as a
// CANDIDATE, and only a PROMOTED skill is ever injected into a future run.
test("resolveLearnSkills: opt-in flag", () => {
  assert.equal(resolveLearnSkills({ RECKON_LEARN_SKILLS: "1" }), true);
  assert.equal(resolveLearnSkills({}), false);
});

test("skillWorthy: needs a PASSED gate + real edits + a non-trivial task (honest-gate on learning)", () => {
  assert.equal(skillWorthy({ gate: { passed: true }, editsApplied: 2, task: "add a nutrition system" }), true);
  assert.equal(skillWorthy({ gate: { passed: false }, editsApplied: 2, task: "add a nutrition system" }), false, "no proof → no skill");
  assert.equal(skillWorthy({ gate: { passed: true }, editsApplied: 0, task: "add a nutrition system" }), false, "no edits");
  assert.equal(skillWorthy({ gate: { passed: true }, editsApplied: 2, task: "hi" }), false, "trivial task");
});

test("distillSkill: returns a candidate from a proven run, null otherwise", () => {
  const skill = distillSkill({
    task: "migrate the nutrition and hunger subsystem to the reference implementation",
    gate: { command: "python -m pytest && node --test", passed: true },
    methodId: "tdd",
    changedFiles: ["server-py/nutrition.py", "src/NutritionSystem.mjs"],
    steps: [{ file: "server-py/nutrition.py", description: "add HUNGER_RATE + eat threshold" }],
    at: "2026-07-04T00:00:00Z"
  });
  assert.equal(skill.status, "candidate");
  assert.match(skill.name, /nutrition|hunger|migrate/);
  assert.ok(skill.triggers.includes("nutrition"));
  assert.equal(distillSkill({ task: "x", gate: { passed: false } }), null, "unproven → null");
});

// REGRESSION (tester — stage-1 distillation never fired): the companion must feed distillSkill the run's REAL
// changed files (recorded edits ∪ disk reconciliation), not the accounting-mismatch-only `diskChangedFiles`
// (empty on a normal gate-passing run). runChangedFiles is that single source of truth.
test("runChangedFiles: unions recorded touched/edited files with disk changes; deduped", () => {
  // the exact shape that was silently broken: a normal run recorded edits, diskChangedFiles is EMPTY.
  const files = runChangedFiles({ touchedFiles: ["a.py", "b.mjs"], editedFiles: ["a.py"] }, []);
  assert.deepEqual([...files].sort(), ["a.py", "b.mjs"], "recorded edits become the changed set even with empty disk list");

  // union + dedup with a disk-only reconciliation, and null-safety
  assert.deepEqual([...runChangedFiles({ touchedFiles: ["x.mjs"] }, ["y.mjs", "x.mjs"])].sort(), ["x.mjs", "y.mjs"]);
  assert.deepEqual(runChangedFiles({}, []), []);
  assert.deepEqual(runChangedFiles(null, null), []);

  // ARRAY-SAFE regression: a truthy NON-array field must not throw "is not iterable" (the v2.41-fix's own bug —
  // the throw was swallowed by distillation's best-effort try/catch, so the skill still never wrote).
  assert.doesNotThrow(() => runChangedFiles({ touchedFiles: "a.py", editedFiles: 7 }, { not: "an array" }));
  assert.deepEqual(runChangedFiles({ touchedFiles: "a.py", editedFiles: 7 }, { not: "array" }), [], "non-array sources coerce to empty, no throw");
  assert.deepEqual(runChangedFiles({ touchedFiles: ["ok.py"], editedFiles: 7 }, null), ["ok.py"], "array field survives, non-array field ignored");

  // the end-to-end invariant: fed THROUGH distillSkill, a normal gate-passing run with recorded edits and an
  // empty diskChangedFiles now yields a candidate (previously it was null — the whole feature was dead).
  const skill = distillSkill({
    task: "add a proximity alarm subsystem to the station",
    gate: { command: "node --test", passed: true },
    changedFiles: runChangedFiles({ touchedFiles: ["alarm.py"] }, []),
    steps: runChangedFiles({ touchedFiles: ["alarm.py"] }, []).map((f) => ({ file: f, description: "changed this run" })),
    at: "2026-07-05T00:00:00Z"
  });
  assert.ok(skill && skill.status === "candidate", "normal run (recorded edits, empty disk list) → candidate");
  assert.deepEqual(skill.files, ["alarm.py"]);
});

test("skill markdown round-trips (frontmatter + body)", () => {
  const skill = distillSkill({
    task: "add a construction system with material costs and refunds",
    gate: { command: "node --test", passed: true }, methodId: "tdd",
    changedFiles: ["construction.py"], steps: [{ file: "construction.py", description: "COSTS table + refund" }], at: "t"
  });
  const md = renderSkillMarkdown(skill);
  const parsed = parseSkillMarkdown(md);
  assert.equal(parsed.name, skill.name);
  assert.equal(parsed.status, "candidate");
  assert.equal(parsed.description, skill.description);
  assert.ok(parsed.triggers.includes("construction"));
  assert.match(parsed.body, /COSTS table \+ refund/);
});

test("selectRelevantSkills: only ACTIVE, needs ≥2 shared words, ranked", () => {
  const skills = [
    { name: "nutrition", status: "active", description: "migrate the nutrition and hunger subsystem", triggers: ["nutrition", "hunger", "migrate", "subsystem"] },
    { name: "power", status: "active", description: "buffered APC power grid", triggers: ["power", "apc", "grid", "buffered"] },
    { name: "cand", status: "candidate", description: "nutrition hunger migrate", triggers: ["nutrition", "hunger", "migrate"] }
  ];
  const picked = selectRelevantSkills(skills, "migrate the hunger and nutrition system to the new station");
  assert.equal(picked.length, 1);
  assert.equal(picked[0].name, "nutrition", "the matching ACTIVE skill wins; the candidate is excluded");
  assert.deepEqual(selectRelevantSkills(skills, "unrelated build a chat widget"), [], "no injection when nothing matches ≥2 words");
});

test("scoreSkillMatch: shared content words, stopwords ignored", () => {
  const skill = { description: "add nutrition hunger", triggers: ["nutrition", "hunger"] };
  assert.ok(scoreSkillMatch(skill, "the nutrition and hunger loop") >= 2);
  assert.equal(scoreSkillMatch(skill, "refactor the auth module"), 0);
});

// FEEDBACK (tester — skill QUALITY): triggers must be DOMAIN words, not brief-template boilerplate. Otherwise every
// brief shares the framing words ("customer brief … migrate … live-acceptance via …") and falsely matches.
test("distillSkill: triggers keep the domain, drop framing boilerplate / ID codes / extensions / compounds", () => {
  const skill = distillSkill({
    task: "Customer brief M23 (SS14): migrate the xenoarchaeology artifact excavation to the reference build, live-acceptance via _xenoarch_live_probe.py",
    gate: { command: "node --test", passed: true },
    changedFiles: ["systems.py", "systems.mjs"],
    steps: [{ file: "systems.py", description: "x" }],
    at: "t"
  });
  for (const good of ["xenoarchaeology", "artifact", "excavation"]) {
    assert.ok(skill.triggers.includes(good), `keeps domain word "${good}"`);
  }
  for (const junk of ["customer", "brief", "m23", "ss14", "migrate", "live", "acceptance", "via", "mjs"]) {
    assert.ok(!skill.triggers.includes(junk), `drops boilerplate/ID/ext "${junk}"`);
  }
  // the compound `live-acceptance` was one token before — it must not survive whole either
  assert.ok(!skill.triggers.includes("live-acceptance"));
});

// FEEDBACK (tester — skill QUALITY, IDF follow-up): a word recurring across a specific project's skills (station,
// system) is project-boilerplate even though it's meaningful in general — down-weight it by library frequency.
test("buildTriggerWeight: down-weights library-ubiquitous triggers, keeps rare ones; off for a small library", () => {
  const lib = ["xenoarchaeology", "hydroponics", "reactor", "cargo", "medical"].map((d) => ({
    status: "active", name: d, description: `station system ${d}`, triggers: ["station", "system", d]
  }));
  const w = buildTriggerWeight(lib); // N = 5
  assert.equal(w("station"), 0, "in every skill → weight 0");
  assert.equal(w("system"), 0, "in every skill → weight 0");
  assert.equal(w("xenoarchaeology"), 1, "unique to one skill → full weight");
  // a small library carries no recurrence evidence → plain count (weight 1 for everything)
  const wSmall = buildTriggerWeight(lib.slice(0, 3));
  assert.equal(wSmall("station"), 1);
});

test("selectRelevantSkills: project-boilerplate triggers can't inject on their own (IDF)", () => {
  const lib = ["xenoarchaeology artifact", "hydroponics nutrient", "reactor coolant", "cargo manifest", "medical triage"].map((pair) => {
    const [a, b] = pair.split(" ");
    return { status: "active", name: a, description: `station system ${pair}`, triggers: ["station", "system", a, b] };
  });
  // a task that overlaps ONLY on the boilerplate "station system" must NOT inject (both weight 0)
  assert.deepEqual(selectRelevantSkills(lib, "the station system needs a routine upgrade"), [], "boilerplate-only → no injection");
  // a task overlapping on the REAL domain words still injects the right skill (station ignored)
  const picked = selectRelevantSkills(lib, "excavate the xenoarchaeology artifact near the station");
  assert.equal(picked.length, 1);
  assert.equal(picked[0].name, "xenoarchaeology", "real domain overlap wins; boilerplate is discounted");
});

test("scoreSkillMatch: two briefs sharing ONLY template boilerplate no longer match", () => {
  // a skill learned from brief A (xenoarchaeology)
  const skill = distillSkill({
    task: "Customer brief M23: migrate xenoarchaeology artifact excavation; live-acceptance via M23",
    gate: { command: "g", passed: true }, changedFiles: ["a.py"], steps: [{ file: "a.py", description: "x" }], at: "t"
  });
  // a completely UNRELATED brief B that shares only the template phrasing → must NOT reach the ≥2 injection bar
  const unrelated = "Customer brief M24: migrate hydroponics nutrient balance; live-acceptance via M24";
  assert.ok(scoreSkillMatch(skill, unrelated) < 2, "boilerplate-only overlap must not inject");
  // a genuinely related follow-up still matches on the real domain words
  assert.ok(scoreSkillMatch(skill, "excavate the xenoarchaeology artifact catalogue") >= 2, "real domain overlap still matches");
});

test("renderSkillsPreamble: injects proven skills with a 'guide not gospel' framing; empty for none", () => {
  const out = renderSkillsPreamble([{ name: "n", gate: "pytest", whenToUse: "a nutrition task", body: "- do X" }]);
  assert.match(out, /Learned skill: n/);
  assert.match(out, /proven by `pytest`/);
  assert.match(out, /gate is still the judge/);
  assert.equal(renderSkillsPreamble([]), "");
});

// FEEDBACK (idea 3 — LLM-enrichment): a grounded, opt-in model call turns the shallow deterministic distillate into
// a reusable procedure; still a candidate, deterministic facts preserved, fail-open.
test("resolveEnrichSkills: opt-in flag (default off)", () => {
  assert.equal(resolveEnrichSkills({ RECKON_LEARN_SKILLS_ENRICH: "1" }), true);
  assert.equal(resolveEnrichSkills({}), false);
});

test("buildEnrichmentPrompt: grounds on the real task/gate/files and forbids inventing steps", () => {
  const p = buildEnrichmentPrompt({ task: "migrate the nutrition system", gate: "pytest", method: "tdd", changedFiles: ["nutrition.py", "NutritionSystem.mjs"], diff: "class NutritionSystem {}" });
  assert.match(p, /migrate the nutrition system/);
  assert.match(p, /PROVEN BY GATE: pytest/);
  assert.match(p, /- nutrition\.py/);
  assert.match(p, /Do NOT invent steps/);
  assert.match(p, /ONLY what THIS run actually did/);
  assert.match(p, /NUMBERED steps/);
});

test("sanitizeProcedure: null for empty/short, strips code fences, caps length", () => {
  assert.equal(sanitizeProcedure(""), null);
  assert.equal(sanitizeProcedure("too short"), null);
  assert.equal(sanitizeProcedure("```\n1. read the reference\n2. add the module\n3. wire it in\n```"), "1. read the reference\n2. add the module\n3. wire it in");
  assert.ok(sanitizeProcedure("x".repeat(5000)).length <= 4000);
});

test("renderSkillMarkdown: an enriched procedure replaces the file-list body, marked as a model summary to verify", () => {
  const skill = distillSkill({ task: "add a construction system", gate: { command: "node --test", passed: true }, changedFiles: ["construction.py"], steps: [{ file: "construction.py", description: "x" }], at: "t" });
  skill.procedure = "1. read the reference impl\n2. add the dual-backend module\n3. WIRE it into the tick pipeline\n4. add a parity test";
  const md = renderSkillMarkdown(skill);
  assert.match(md, /WIRE it into the tick pipeline/);
  assert.match(md, /a model summary of the run that PASSED — a candidate; verify/);
  assert.match(md, /\*\*Files touched\*\*/, "deterministic files still present as ground truth");
  // it still round-trips (the procedure lives in the body)
  assert.equal(parseSkillMarkdown(md).status, "candidate");
});

// FEEDBACK (idea 1 — decay): keep the library trustworthy over time; conservative + use-driven.
test("resolveSkillTtlDays: default 30, override, 0 disables, garbage → default", () => {
  assert.equal(resolveSkillTtlDays({}), 30);
  assert.equal(resolveSkillTtlDays({ RECKON_SKILL_TTL_DAYS: "7" }), 7);
  assert.equal(resolveSkillTtlDays({ RECKON_SKILL_TTL_DAYS: "0" }), 0);
  assert.equal(resolveSkillTtlDays({ RECKON_SKILL_TTL_DAYS: "nope" }), 30);
});

test("decayDecisions: removes an old unused candidate, demotes a stale active, keeps the rest", () => {
  const now = 100 * DAY;
  const skills = [
    { name: "old-cand", status: "candidate", useCount: 0, learnedAt: new Date(now - 40 * DAY).toISOString() },   // >30d, unused → remove
    { name: "fresh-cand", status: "candidate", useCount: 0, learnedAt: new Date(now - 5 * DAY).toISOString() },  // recent → keep
    { name: "used-cand", status: "candidate", useCount: 3, learnedAt: new Date(now - 40 * DAY).toISOString() },  // used → keep
    { name: "stale-active", status: "active", usedAt: new Date(now - 70 * DAY).toISOString(), learnedAt: new Date(now - 90 * DAY).toISOString() }, // >60d → demote
    { name: "live-active", status: "active", usedAt: new Date(now - 3 * DAY).toISOString() }                     // recent use → keep
  ];
  const d = decayDecisions(skills, { now, candidateTtlMs: 30 * DAY, activeStaleMs: 60 * DAY });
  assert.deepEqual(d.map((x) => `${x.action}:${x.name}`).sort(), ["demote:stale-active", "remove:old-cand"]);
});

test("decayDecisions: a skill with no datable timestamp is never touched; 0 windows disable", () => {
  const skills = [{ name: "x", status: "candidate", useCount: 0, learnedAt: null }];
  assert.deepEqual(decayDecisions(skills, { now: DAY, candidateTtlMs: 30 * DAY }), []);
  assert.deepEqual(decayDecisions([{ name: "y", status: "candidate", useCount: 0, learnedAt: new Date(0).toISOString() }], { now: 999 * DAY, candidateTtlMs: 0 }), [], "0 TTL disables");
});

test("touchSkillsUsed: bumps used_at/use_count on injection, helped_at/help_count on a gate-pass; round-trips", () => {
  const ws = makeTempDir("reckon-skills-");
  try {
    const skill = distillSkill({ task: "add a widget system", gate: { command: "node --test", passed: true }, changedFiles: ["widget.py"], steps: [{ file: "widget.py", description: "x" }], at: "2026-01-01T00:00:00Z" });
    saveCandidateSkill(ws, skill);
    touchSkillsUsed(ws, [skill.name], { now: 5 * DAY });
    let p = listSkills(ws)[0];
    assert.equal(p.useCount, 1);
    assert.ok(p.usedAt, "used_at written");
    touchSkillsUsed(ws, [skill.name], { now: 6 * DAY });
    assert.equal(listSkills(ws)[0].useCount, 2, "second injection increments");
    touchSkillsUsed(ws, [skill.name], { now: 7 * DAY, helped: true });
    p = listSkills(ws)[0];
    assert.equal(p.helpCount, 1, "helped bumps help_count only");
    assert.equal(p.useCount, 2, "helped does NOT re-bump use_count");
    assert.equal(p.status, "candidate", "body/status preserved through the bumps");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("applyDecay (fs): removes a stale unused candidate, demotes a stale active, never deletes a promoted one", () => {
  const ws = makeTempDir("reckon-skills-");
  try {
    const now = 200 * DAY;
    const mk = (task, atDaysAgo) => distillSkill({ task, gate: { command: "g", passed: true }, changedFiles: ["a.py"], steps: [{ file: "a.py", description: "x" }], at: new Date(now - atDaysAgo * DAY).toISOString() });
    saveCandidateSkill(ws, mk("stale unused candidate alpha", 40));  // → remove
    saveCandidateSkill(ws, mk("fresh candidate beta", 2));           // → keep
    const active = mk("stale promoted active gamma", 90);
    saveCandidateSkill(ws, active);
    setSkillStatus(ws, active.name, "active");                       // promoted, learnedAt 90d ago, no use → demote (not delete)

    const decisions = applyDecay(ws, { now, ttlDays: 30 });          // active-stale = 60d
    const names = listSkills(ws).map((s) => s.name).sort();

    assert.ok(!names.includes(slugifyTask("stale unused candidate alpha")), "stale unused candidate removed");
    assert.ok(names.includes(slugifyTask("fresh candidate beta")), "fresh candidate kept");
    assert.ok(names.includes(active.name), "promoted skill NOT deleted");
    assert.equal(listSkills(ws).find((s) => s.name === active.name).status, "candidate", "…only demoted");
    assert.equal(decisions.length, 2);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("fs lifecycle: save candidate → list → promote → won't overwrite promoted → remove", () => {
  const ws = makeTempDir("reckon-skills-");
  try {
    const skill = distillSkill({ task: "add a wiring and lockdown system", gate: { command: "node --test", passed: true },
      changedFiles: ["wires.py"], steps: [{ file: "wires.py", description: "bolt/mend" }], at: "t" });
    const rel = saveCandidateSkill(ws, skill);
    assert.ok(rel && fs.existsSync(path.join(ws, rel)), "candidate written");

    let all = listSkills(ws);
    assert.equal(all.length, 1);
    assert.equal(all[0].status, "candidate");

    assert.equal(setSkillStatus(ws, skill.name, "active"), true, "promote");
    assert.equal(listSkills(ws)[0].status, "active");

    // a fresh distillation of the SAME skill must NOT clobber the promoted (human-curated) one
    assert.equal(saveCandidateSkill(ws, skill), null, "won't overwrite a promoted skill");
    assert.equal(listSkills(ws)[0].status, "active", "still active");

    assert.equal(removeSkill(ws, skill.name), true);
    assert.equal(listSkills(ws).length, 0);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});


// FEEDBACK (QA C3/C6 — one category, two sides: the journal must be reconciled with DISK).
test("runChangedFiles: journal UNION disk diff; existsImpl drops created-then-deleted ghosts", async () => {
  const { runChangedFiles } = await import("../scripts/lib/skills-learn.mjs");
  const agentResult = { touchedFiles: ["src/a.mjs", "client/doafter.test.mjs"] };
  // C3 side: an edit the journal dropped is restored via the always-computed disk diff.
  const withDisk = runChangedFiles(agentResult, ["client/render-util.test.mjs"]);
  assert.ok(withDisk.includes("client/render-util.test.mjs"), "disk-only change joins the set");
  // C6 side: a created-then-deleted test is a ghost — filtered when existsImpl is provided.
  const alive = new Set(["src/a.mjs", "client/render-util.test.mjs"]);
  const filtered = runChangedFiles(agentResult, ["client/render-util.test.mjs"], { existsImpl: (f) => alive.has(f) });
  assert.ok(!filtered.includes("client/doafter.test.mjs"), "the deleted ghost is dropped");
  assert.deepEqual(filtered.sort(), ["client/render-util.test.mjs", "src/a.mjs"]);
  // A crashing existsImpl fails OPEN — never hide a change because the check broke.
  const failOpen = runChangedFiles(agentResult, [], { existsImpl: () => { throw new Error("fs down"); } });
  assert.equal(failOpen.length, 2);
  // Without existsImpl the behavior is exactly the old one (probe-tamper relies on this).
  assert.ok(runChangedFiles(agentResult, []).includes("client/doafter.test.mjs"));
});
