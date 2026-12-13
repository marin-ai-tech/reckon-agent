// SPDX-License-Identifier: AGPL-3.0-or-later
// QA BLOCK 9 capstone priority 1.5 — the C2 `tick` regression class: an edit removes the last
// declaration of an identifier that is still referenced (ReferenceError at runtime; node --check,
// the render-blind gate, and a throw-swallowing harness all pass). The literal C2 shape is pinned.
import test from "node:test";
import assert from "node:assert/strict";

import { removedDeclarations, contentDeclares, removedDeclStillReferenced, retunedConstants } from "../scripts/lib/decl-scan.mjs";

const C2_DIFF = [
  "--- a/client/app.js",
  "+++ b/client/app.js",
  "@@ -440,3 +440,2 @@",
  "-  var tick = state.tick || 0;",
  "-  var starSeed = 42;",
  "+  // stars are frame-driven now"
].join("\n");

test("removedDeclarations: collects var/let/const names from removed lines per file", () => {
  const m = removedDeclarations(C2_DIFF);
  assert.deepEqual([...m.get("client/app.js")].sort(), ["starSeed", "tick"]);
  assert.equal(removedDeclarations("+++ b/x.js\n+ var a = 1;").size, 0, "added lines never count");
});

test("removedDeclStillReferenced: the literal C2 shape — 7 bare tick refs, no declaration → flagged", () => {
  const postFile = [
    "function drawStation(state, t) {",
    "  var phase = (tick % 40) / 40;", // 1
    "  dust(tick); glow(tick + 4);", // 2,3
    "  if (tick > 10) { pulse(tick, tick); }", // 4,5,6
    "  return tick;", // 7
    "}"
  ].join("\n");
  const hits = removedDeclStillReferenced(C2_DIFF, () => postFile);
  assert.equal(hits.length, 1, "starSeed went cleanly (no refs); tick is the regression");
  assert.equal(hits[0].name, "tick");
  assert.equal(hits[0].refs, 7);
  assert.equal(hits[0].file, "client/app.js");
});

test("no flag when a declaration remains by ANY route (decl, param, arrow, destructuring, import)", () => {
  const cases = [
    "let tick = 0; use(tick);",
    "function f(tick) { return tick; }",
    "const g = (tick) => tick * 2;",
    "const { tick } = state; use(tick);",
    "import { tick } from './clock.mjs'; use(tick);"
  ];
  for (const postFile of cases) {
    assert.equal(removedDeclStillReferenced(C2_DIFF, () => postFile).length, 0, postFile);
  }
});

test("no flag for comment-only mentions, deleted files, globals, or non-JS files", () => {
  assert.equal(removedDeclStillReferenced(C2_DIFF, () => "// tick was removed on purpose\nrender();").length, 0);
  assert.equal(removedDeclStillReferenced(C2_DIFF, () => "").length, 0, "the whole file was deleted");
  const globalDiff = "--- a/x.js\n+++ b/x.js\n-  var fetch = require('node-fetch');";
  assert.equal(removedDeclStillReferenced(globalDiff, () => "fetch('/api');").length, 0, "globals are exempt");
  const pyDiff = "--- a/x.py\n+++ b/x.py\n-var tick = 1";
  assert.equal(removedDeclStillReferenced(pyDiff, () => "tick").length, 0, "JS-only");
});

test("contentDeclares: broad-but-conservative — ambiguity counts as declared", () => {
  assert.equal(contentDeclares("const obj = { tick: 5 };", "tick"), true, "shorthand-ish match errs toward declared (miss, never false-alarm)");
  assert.equal(contentDeclares("run(tick); stop(tick);", "tick"), false);
});


// FEEDBACK (QA HEAD-repair — the dead-branch class ×3): guard/fallback fields introduced by the diff
// are phantom-contract CANDIDATES; the caller resolves provenance repo-wide. The literal C5/C7/shim
// shapes are pinned.
test("guardFallbackFieldNames: the literal C5 guard shape (`rdata.fire > 0`) is a candidate", async () => {
  const { guardFallbackFieldNames } = await import("../scripts/lib/decl-scan.mjs");
  const diff = [
    "--- a/client/render-rooms.js",
    "+++ b/client/render-rooms.js",
    "+  if (rdata.fire > 0) { drawFireOverlay(ctx, rdata.fire); }",
    "+  if (rdata.integ < 100) { drawCracks(ctx, rdata.integ); }"
  ].join("\n");
  const names = guardFallbackFieldNames(diff).map((c) => c.name).sort();
  assert.deepEqual(names, ["fire", "integ"]);
});

test("guardFallbackFieldNames: the C7 null-guard and the shim ??-fallback are candidates", async () => {
  const { guardFallbackFieldNames } = await import("../scripts/lib/decl-scan.mjs");
  const diff = [
    "--- a/client/render-entities.js",
    "+++ b/client/render-entities.js",
    "+  if (ent.hpCur != null && ent.maxHp != null) { drawHpBar(ent.hpCur / ent.maxHp); }",
    "+  const integrity = srv.integrity ?? srv.integ;"
  ].join("\n");
  const names = guardFallbackFieldNames(diff).map((c) => c.name).sort();
  assert.deepEqual(names, ["hpCur", "integ", "maxHp"], "guard fields + the ?? fallback side; the ?? PREFERRED side (integrity) is not a guard");
  const c7 = guardFallbackFieldNames(diff).find((c) => c.name === "maxHp");
  assert.equal(c7.file, "client/render-entities.js");
  assert.ok(c7.sample.includes("maxHp != null"));
});

test("guardFallbackFieldNames: a field the diff ASSIGNS in SOURCE is the run's own contract — excluded", async () => {
  const { guardFallbackFieldNames } = await import("../scripts/lib/decl-scan.mjs");
  const selfContained = [
    "--- a/client/particles.js",
    "+++ b/client/particles.js",
    "+  p.coolDown = 40;",
    "+  const spawn = { jitterPhase: 0 };",
    "+  if (p.coolDown > 0) { p.coolDown -= 1; }",
    "+  if (spawn.jitterPhase >= 6) { reset(spawn); }"
  ].join("\n");
  assert.deepEqual(guardFallbackFieldNames(selfContained), [], "assigned .prop= and {prop:} in source -> not phantoms");
});

test("guardFallbackFieldNames: a FIXTURE assignment in a test file does NOT provide cover (the C7 self-validation)", async () => {
  const { guardFallbackFieldNames } = await import("../scripts/lib/decl-scan.mjs");
  const diff = [
    "--- a/client/render-entities.js",
    "+++ b/client/render-entities.js",
    "+  if (ent.maxHp != null) { drawHpBar(ent.hp / ent.maxHp); }",
    "--- a/client/render-entities.test.mjs",
    "+++ b/client/render-entities.test.mjs",
    "+  const ent = { hp: 5, maxHp: 10 };"
  ].join("\n");
  assert.deepEqual(guardFallbackFieldNames(diff).map((c) => c.name), ["maxHp"], "the fixture repeats the false assumption — it must not silence the candidate");
});

test("guardFallbackFieldNames: common fields, removed lines, and non-JS files are never candidates", async () => {
  const { guardFallbackFieldNames } = await import("../scripts/lib/decl-scan.mjs");
  assert.deepEqual(guardFallbackFieldNames("--- a/a.js\n+++ b/a.js\n+  if (arr.length > 0) { go(); }"), [], "stoplist");
  assert.deepEqual(guardFallbackFieldNames("--- a/a.js\n+++ b/a.js\n-  if (rdata.fire > 0) { go(); }"), [], "removed lines are not introductions");
  assert.deepEqual(guardFallbackFieldNames("--- a/a.py\n+++ b/a.py\n+  if rdata.fire > 0: go()"), [], "JS-only");
});


// FEEDBACK (QA BLOCK 10 — the FOURTH "artist not connected" case): exported functions ADDED by the diff
// are unwired-export candidates; the caller greps for references. The literal B10 speechBubbles shape
// (a .cjs helper + module.exports list) and the ESM export form are both pinned.
test("addedExportedFunctions: the B10 speechBubbles shapes (ESM export, cjs module.exports list)", async () => {
  const { addedExportedFunctions } = await import("../scripts/lib/decl-scan.mjs");
  const diff = [
    "--- a/client/render-util.cjs",
    "+++ b/client/render-util.cjs",
    "+function speechBubbles(state, tick) {",
    "+module.exports = { computeTileSize, speechBubbles, speechChannelColor };",
    "--- a/server/ecs/systems.mjs",
    "+++ b/server/ecs/systems.mjs",
    "+export function crewSpeech(world, tick) {"
  ].join("\n");
  const names = addedExportedFunctions(diff).map((e) => e.name).sort();
  assert.deepEqual(names, ["computeTileSize", "crewSpeech", "speechBubbles", "speechChannelColor"]);
});

// FEEDBACK (QA BLOCK 11 — silent re-tuning): CP3 moved fatigue accrual from result to attempt and
// lowered a threshold — invisible to tests, parity, and sealed criteria. The mechanical subset is a
// -/+ line pair identical after masking numbers.
test("retunedConstants: a changed numeric literal in an otherwise-identical line is flagged", async () => {
  const { retunedConstants } = await import("../scripts/lib/decl-scan.mjs");
  const diff = [
    "--- a/server/ecs/systems.mjs",
    "+++ b/server/ecs/systems.mjs",
    "-      c.fatigue = Math.min(100, c.fatigue + 2);",
    "+      c.fatigue = Math.min(100, c.fatigue + 1);",
    "-  const chance = Math.max(10, base - stress);",
    "+  const chance = Math.max(5, base - stress);",
    "-  const unrelatedNewLine = compute(a, b);",
    "+  const renamedLine = compute(a, b);"
  ].join("\n");
  const hits = retunedConstants(diff);
  assert.equal(hits.length, 2);
  assert.match(hits[0].before, /\+ 2\)/);
  assert.match(hits[0].after, /\+ 1\)/);
  assert.match(hits[1].before, /max\(10/);
  assert.match(hits[1].after, /max\(5/);
});

// FEEDBACK (QA v3.23 — "would it have caught what was found by hand?" was NO): the REAL CP3 drift
// rode along with a legitimate edit (`+ 2;` → `Math.min(100, … + 1);`), so exact-mask pairing missed
// it. The literal shapes from the tester's diff are pinned against the loose tier.
test("retunedConstants: the literal CP3 co-travel shapes are caught by the loose tier", async () => {
  const { retunedConstants } = await import("../scripts/lib/decl-scan.mjs");
  const diff = [
    "--- a/server/ecs/systems.mjs",
    "+++ b/server/ecs/systems.mjs",
    "-          c.fatigue = (c.fatigue || 0) + 2;",
    "+          c.fatigue = Math.min(100, (c.fatigue || 0) + 1);",
    "-  const chance = Math.max(10, base - stress);",
    "+  const chance = Math.max(5, base - stress - fatiguePenalty);"
  ].join("\n");
  const hits = retunedConstants(diff);
  assert.equal(hits.length, 2);
  assert.match(hits[0].before, /\+ 2;/);
  assert.match(hits[0].after, /Math\.min\(100.*\+ 1\)/);
  assert.equal(hits[0].loose, true, "co-travel pairs are marked as the looser tier");
  assert.match(hits[1].before, /max\(10/);
  assert.match(hits[1].after, /fatiguePenalty/);
  // a pure rename (identifiers NOT preserved) still never pairs
  const rename = [
    "--- a/a.mjs",
    "+++ b/a.mjs",
    "-  const oldTotal = sum(items, 3);",
    "+  const grandTotal = tally(rows, 4);"
  ].join("\n");
  assert.deepEqual(retunedConstants(rename), []);
});

// FEEDBACK (QA v3.23.1 — six items flat at the cap, two real; the Node mirror of a REAL retune was
// crowded out by wrappers): the discriminator is whether a PRE-EXISTING number changed. Retunes rank
// first, wrappers (all old numbers intact, new clamp/term joined) are marked and trail — the cap cuts
// wrappers, never findings.
test("retunedConstants: wrappers are classified and the cap trims them, not the finds", async () => {
  const { retunedConstants } = await import("../scripts/lib/decl-scan.mjs");
  // the literal wrapper shape from the tester's table: `+3` intact, `100` joined — the requested clamp
  const wrapPair = (i) => [
    `-      c.stat${i} = (c.stat${i} || 0) + 3;`,
    `+      c.stat${i} = Math.min(100, (c.stat${i} || 0) + 3);`
  ];
  const diff = [
    "--- a/server/ecs/systems.mjs",
    "+++ b/server/ecs/systems.mjs",
    ...wrapPair(1), ...wrapPair(2), ...wrapPair(3), ...wrapPair(4), ...wrapPair(5), ...wrapPair(6),
    // the REAL retune arrives LAST in parse order — it must still lead the output
    "-      c.fatigue = (c.fatigue || 0) + 2;",
    "+      c.fatigue = (c.fatigue || 0) + 1;"
  ].join("\n");
  const hits = retunedConstants(diff);
  assert.equal(hits.length, 6, "capped");
  assert.match(hits[0].before, /fatigue.*\+ 2/, "the retune leads despite arriving last");
  assert.equal(hits[0].wrapper ?? false, false);
  assert.ok(hits.slice(1).every((h) => h.wrapper === true), "everything after it is a labeled wrapper");
  // wrapper-only diffs classify every pair as wrapper (the caller then stays silent)
  const onlyWraps = retunedConstants(["--- a/a.mjs", "+++ b/a.mjs", ...wrapPair(9)].join("\n"));
  assert.equal(onlyWraps.length, 1);
  assert.equal(onlyWraps[0].wrapper, true);
});

test("retunedConstants: test files, identical lines, and structurally-different lines are silent", async () => {
  const { retunedConstants } = await import("../scripts/lib/decl-scan.mjs");
  assert.deepEqual(retunedConstants("--- a/a.test.mjs\n+++ b/a.test.mjs\n-  assert.equal(x, 2);\n+  assert.equal(x, 1);"), [], "tests are the oracle-update layer's business");
  assert.deepEqual(retunedConstants("--- a/a.mjs\n+++ b/a.mjs\n-  x = f(2);\n+  y = g(3);"), [], "different masked shapes are a rewrite, not a re-tune");
  assert.deepEqual(retunedConstants("--- a/a.mjs\n+++ b/a.mjs\n-  x = f(2);\n+  x = f(2);"), [], "identical lines never pair");
});

// FEEDBACK (QA BLOCK 10 §12 — "symbols declared twice: 2"): the literal PEST/MUTAGEN shape — a
// top-level name declared twice, where the LATER declaration silently wins and the earlier is dead.
test("duplicateTopLevelDeclarations: the literal twice-declared Python prototypes are flagged", async () => {
  const { duplicateTopLevelDeclarations } = await import("../scripts/lib/decl-scan.mjs");
  const py = [
    "PEST_PROTOTYPE = {'components': ['Pest']}",
    "MUTAGEN_PROTOTYPE = {'components': ['Mutagen']}",
    "def spawn_pest(world):",
    "    pass",
    "PEST_PROTOTYPE = {'components': ['Pest', 'TilePosition']}",
    "MUTAGEN_PROTOTYPE = {'components': ['Mutagen', 'Decay']}"
  ].join("\n");
  const hits = duplicateTopLevelDeclarations(py, "py");
  assert.deepEqual(hits.map((h) => h.name).sort(), ["MUTAGEN_PROTOTYPE", "PEST_PROTOTYPE"]);
  assert.ok(hits.every((h) => h.count === 2));
});

test("duplicateTopLevelDeclarations: JS var/function dups flagged; unique names, indented and const forms are not", async () => {
  const { duplicateTopLevelDeclarations } = await import("../scripts/lib/decl-scan.mjs");
  const js = [
    "function drawStation(state) {}",
    "var tickRate = 40;",
    "function drawStation(state, t) {}", // silent later-wins
    "const ONCE = 1;",
    "  var inner = 2;" // not top-level
  ].join("\n");
  assert.deepEqual(duplicateTopLevelDeclarations(js, "js"), [{ name: "drawStation", count: 2 }]);
  // Python def redeclared silently wins too
  assert.deepEqual(duplicateTopLevelDeclarations("def f():\n    pass\ndef f():\n    pass\n", "py"), [{ name: "f", count: 2 }]);
  // a unique file is silent
  assert.deepEqual(duplicateTopLevelDeclarations("def a():\n    pass\ndef b():\n    pass\n", "py"), []);
});

test("addedExportedFunctions: removed lines, test files, and non-JS files never contribute", async () => {
  const { addedExportedFunctions } = await import("../scripts/lib/decl-scan.mjs");
  assert.deepEqual(addedExportedFunctions("--- a/a.mjs\n+++ b/a.mjs\n-export function gone() {"), []);
  assert.deepEqual(addedExportedFunctions("--- a/a.test.mjs\n+++ b/a.test.mjs\n+export function helper() {"), [], "test files are not paint paths");
  assert.deepEqual(addedExportedFunctions("--- a/a.py\n+++ b/a.py\n+def exported():"), [], "JS-only");
  // a plain (non-exported) added function is NOT a candidate — an internal helper called in-file is fine
  assert.deepEqual(addedExportedFunctions("--- a/a.mjs\n+++ b/a.mjs\n+function local() {"), []);
});

// FEEDBACK (benchmarks §7 #2 — E3, verified false three ways): extraction moved every respond() line and
// retunedConstants reported "530 -> 550, you altered EXISTING behavior" four times, in self-contradictory
// pairs, on the one task whose whole constraint is that behaviour must not change. The tester's
// discriminator, adopted: the FILE-level numeric-literal multiset — moves cancel, retunes do not.
test("retunedConstants (E3): a refactor that MOVES literals is silent; a genuine retune is still caught", () => {
  const moveDiff = [
    "+++ b/handlers.py",
    '-        self.respond("530 Log in first.")',
    '+        self.respond("550 No such file.")',
    '-        self.respond("550 No such file.")',
    '+        self.respond("530 Log in first.")'
  ].join("\n");
  assert.deepEqual(retunedConstants(moveDiff), [], "the multiset balances — literals travelled, nothing re-tuned");

  const retuneDiff = [
    "+++ b/handlers.py",
    '-        self.respond("530 Log in first.")',
    '+        self.respond("550 Log in first.")'
  ].join("\n");
  const caught = retunedConstants(retuneDiff);
  assert.equal(caught.length, 1, "a 530 the file genuinely lost is still a finding (BO2 — the fix cannot be to disable the check)");
  assert.ok(!caught[0].wrapper);
});
