// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { buildTaskFooter, renderTaskResult, renderStoredJobResult, cacheHitRate, summaryUnderstatesEdits, stripDsmlLeak, accountingContradictsDisk, iterationAccounting, iterationAccountingLines } from "../scripts/lib/render.mjs";

// FEEDBACK AY1: flag a write summary that claims the work was already present while it actually
// applied substantial edits (a confabulated self-report).
test("summaryUnderstatesEdits: detects a 'pre-existing' claim that contradicts the edits (FEEDBACK AY1)", () => {
  const meta = { write: true, editsApplied: 21 };
  assert.equal(summaryUnderstatesEdits("The feature was already fully implemented before I started.", meta), true);
  assert.equal(summaryUnderstatesEdits("It was pre-existing; I only patched undo.", meta), true);
  assert.equal(summaryUnderstatesEdits("No changes were needed.", meta), true);
  assert.equal(summaryUnderstatesEdits("I added boost tiles across game.js and index.html.", meta), false, "an honest summary is not flagged");
  assert.equal(summaryUnderstatesEdits("already fully implemented", { write: true, editsApplied: 2 }), false, "few edits -> not flagged");
  assert.equal(summaryUnderstatesEdits("already fully implemented", { write: false, editsApplied: 21 }), false, "read-only -> not flagged");
});

test("summaryUnderstatesEdits: a net-zero run (made and reverted edits) is honest, not a contradiction (FEEDBACK CG2)", () => {
  // The agent applied 22 edits then reverted them: the working tree equals HEAD, so "unchanged" is
  // honest. Compare the net diff (diskChangedFiles), not the edit-operation count.
  const claim = "the feature was already implemented for all buffs";
  assert.equal(summaryUnderstatesEdits(claim, { write: true, editsApplied: 22, diskChangedFiles: [] }), false, "empty net diff -> suppressed");
  assert.equal(summaryUnderstatesEdits(claim, { write: true, editsApplied: 22, diskChangedFiles: ["game.js"] }), true, "real net change -> still flagged");
  assert.equal(summaryUnderstatesEdits(claim, { write: true, editsApplied: 22 }), true, "no disk reconciliation (undefined) -> keep the edit-count heuristic");
});

// FEEDBACK (QA BLOCK 10 §3.2 — claims, not words): the note twice fired on ACCURATE reports (truthful
// "unchanged/already present" about untouched parts) and MISSED "No edits were applied in this session"
// at 2 recorded edits. Zero-claims and prior-run-authorship claims now fire from 1 edit; the weak
// pre-existing vocabulary counts only when the summary contains NO affirmative edit language.
test("summaryUnderstatesEdits: zero-claims and prior-run claims fire from 1 edit, any phrasing (B10)", () => {
  const meta = { write: true, editsApplied: 2, diskChangedFiles: ["sim.mjs", "ecs.test.mjs"] };
  assert.equal(summaryUnderstatesEdits("No edits were applied in this session.", meta), true, "the literal missed third case");
  assert.equal(summaryUnderstatesEdits("I did not apply any edits in this run. The task remains entirely incomplete.", meta), true, "the caught first case still fires");
  assert.equal(summaryUnderstatesEdits("The detHash fix was already applied in a prior run.", meta), true, "false prior-run authorship");
  assert.equal(summaryUnderstatesEdits("Nothing was changed.", meta), true);
});

test("summaryUnderstatesEdits: truthful 'unchanged/already present' beside an accurate change description is NOT flagged (B10 false positives)", () => {
  const meta = { write: true, editsApplied: 5, diskChangedFiles: ["systems.mjs"] };
  assert.equal(
    summaryUnderstatesEdits(
      "I removed the gate entirely — atmosSim default unchanged. Reused RoomAtmosSystem (already present in both backends).",
      meta
    ),
    false,
    "the literal ungate-run report"
  );
  assert.equal(
    summaryUnderstatesEdits(
      "The sharing loop already sorts room IDs and neighbors. The venting loop was changed to sort before iteration. Gate: 1 failure (pre-existing, not caused by these edits).",
      meta
    ),
    false,
    "the literal sort-run report"
  );
});

// FEEDBACK (QA BLOCK 10 — the report was silent about three files of five): contradiction by FILE
// COMPOSITION. When the summary names at least one changed file but omits two or more, list them.
test("summaryOmitsChangedFiles: names the files the report is silent about (the B10 3-of-5 case)", async () => {
  const { summaryOmitsChangedFiles } = await import("../scripts/lib/render.mjs");
  const meta = {
    write: true,
    touchedFiles: [
      "server-py/test_oxygen_system.py",
      "server/oxygen_system.test.mjs",
      "server/ecs/systems.mjs",
      "server-py/ecs/systems.py",
      "node_snaps.json"
    ]
  };
  const omitted = summaryOmitsChangedFiles("Files Modified: systems.mjs and systems.py.", meta);
  assert.deepEqual(
    [...omitted].sort(),
    ["node_snaps.json", "oxygen_system.test.mjs", "test_oxygen_system.py"]
  );
  assert.equal(summaryOmitsChangedFiles("General prose that names no files at all.", meta), null, "no enumeration -> no note");
  assert.equal(summaryOmitsChangedFiles("Only a.mjs.", { write: true, touchedFiles: ["a.mjs", "b.mjs"] }), null, "fewer than 3 files -> no note");
});

test("renderTaskResult: prepends an authoritative correction when the summary understates edits (FEEDBACK AY1)", () => {
  const out = renderTaskResult(
    { rawOutput: "The feature was already fully implemented before I started; I only patched undo." },
    { write: true, editsApplied: 21, editedFiles: 2, touchedFiles: ["game.js", "index.html"] }
  );
  assert.match(out, /Authoritative note: this run applied 21 edit\(s\) across game\.js, index\.html/);
  assert.match(out, /contradicts the recorded edits/);
  // An honest summary gets no correction.
  const honest = renderTaskResult(
    { rawOutput: "Added boost tiles across game.js and index.html." },
    { write: true, editsApplied: 21, editedFiles: 2, touchedFiles: ["game.js", "index.html"] }
  );
  assert.doesNotMatch(honest, /Authoritative note/);
});

// FEEDBACK (QA BLOCK 10 §9.2 — "a green gate on a zero result is indistinguishable from one on a fix"):
// recorded edits + a working tree byte-identical to HEAD = NO-OP, and it must say so where the checkmark
// is read. The literal shape: 4 recorded edits, disk clean, gate passed, no final message.
test("runIsNoOp + renderTaskResult: recorded edits with a clean disk get the NO-OP banner", async () => {
  const { runIsNoOp } = await import("../scripts/lib/render.mjs");
  const meta = { write: true, editsApplied: 4, editedFiles: 1, touchedFiles: ["server/ecs/systems.mjs"], diskChangedFiles: [] };
  assert.equal(runIsNoOp(meta), true);
  assert.equal(runIsNoOp({ ...meta, diskChangedFiles: ["a.mjs"] }), false, "real disk change -> not a no-op");
  assert.equal(runIsNoOp({ ...meta, editsApplied: 0 }), false, "0 recorded edits is the accounting case, not no-op");
  assert.equal(runIsNoOp({ ...meta, diskChangedFiles: undefined }), false, "no reconciliation -> undecidable, no banner");
  // FEEDBACK (Cursor-port P0 — the FALSE NO-OP): the run fixed qa-sandbox/add.js which was ALREADY
  // dirty pre-run — the newly-dirty delta is empty, so the verdict is UNDECIDABLE, never a banner.
  assert.equal(runIsNoOp({ ...meta, touchedPreDirty: 1 }), false, "a pre-dirty touched file makes NO-OP undecidable");
  // FEEDBACK (field, Java->Go migration): the same class one step earlier. `diskChangedFiles` is [] both
  // when the snapshot RAN and found nothing, and when the snapshot could not be taken at all — the
  // companion only computes it `if (treeBefore)`, so a workspace where git is unavailable or absent yields
  // an empty list and a touchedPreDirty of 0. The banner then accused a 99-iteration run of having reverted
  // all 16 of its edits, on no evidence whatsoever. An absent measurement is not a measurement of zero.
  assert.equal(
    runIsNoOp({ ...meta, treeSnapshotAvailable: false }),
    false,
    "no pre-run snapshot -> undecidable, never an accusation"
  );
  assert.equal(runIsNoOp({ ...meta, treeSnapshotAvailable: true }), true, "an actual snapshot that found nothing still reports");
  const out = renderTaskResult({ rawOutput: "" }, meta);
  assert.match(out, /NO-OP run: the registry recorded 4 edit\(s\)/);
  assert.match(out, /Do not read PASSED as completion/);
  // an honest run with disk changes gets no banner
  const honest = renderTaskResult({ rawOutput: "Added the override read." }, { ...meta, diskChangedFiles: ["server/ecs/systems.mjs"] });
  assert.doesNotMatch(honest, /NO-OP run/);
});

// FEEDBACK (QA v3.22 CP4): "no changes were made" stood last and loudest beside "edits: 2 in 2 files"
// (two RED test files for an unwritten implementation). The stuck note now reads from the registry.
test("buildTaskFooter: the stuck note tells the truth about left-behind files", () => {
  const left = buildTaskFooter({ write: true, stopReason: "stuck_no_edits", editsApplied: 2, touchedFiles: ["a.test.mjs", "test_a.py"], iterations: 55, maxIterations: 30 }).join("\n");
  assert.match(left, /DID leave 2 changed\/created/);
  assert.match(left, /almost certainly RED/);
  assert.doesNotMatch(left, /no changes were made/);
  const none = buildTaskFooter({ write: true, stopReason: "stuck_no_edits", editsApplied: 0, touchedFiles: [] }).join("\n");
  assert.match(none, /no changes were made/, "a genuinely zero-edit stall keeps the plain wording");
});

// FEEDBACK (Cursor-port P1 — "index and MCP present, 0 searches, no warning"): the footer WARNs when
// CodeGraph sat unused while the run did real localization work; a light run or an adopted index stays silent.
test("buildTaskFooter: CodeGraph-unused WARN fires only on real localization volume with zero nav calls", () => {
  const unused = buildTaskFooter({ codegraph: { available: true, calls: 0 }, paging: { reads: 9, searches: 4 } }).join("\n");
  assert.match(unused, /CodeGraph unused/);
  assert.match(unused, /use code_search\s+first/);
  const adopted = buildTaskFooter({ codegraph: { available: true, calls: 3 }, paging: { reads: 9, searches: 4 } }).join("\n");
  assert.doesNotMatch(adopted, /CodeGraph unused/);
  const light = buildTaskFooter({ codegraph: { available: true, calls: 0 }, paging: { reads: 2, searches: 1 } }).join("\n");
  assert.doesNotMatch(light, /CodeGraph unused/, "a cheap run doesn't warrant the warning");
  const noIndex = buildTaskFooter({ codegraph: { available: false, calls: 0 }, paging: { reads: 20, searches: 5 } }).join("\n");
  assert.doesNotMatch(noIndex, /CodeGraph unused/);
});

// FEEDBACK (QA v3.22): "iterations: 37/30" after a clean 36/36 stop + a 1-step continuation read as a
// broken cap. Segments make the line self-consistent: `37 (36/36 + 1/30)`.
test("buildTaskFooter: iteration segments render per-attempt; a single segment keeps the old form", () => {
  const multi = buildTaskFooter({ iterations: 37, maxIterations: 30, iterationSegments: [{ iterations: 36, max: 36 }, { iterations: 1, max: 30 }] }).join("\n");
  // QA v3.25 (the tester's retraction): the caps include the planning budget — said where it's read.
  assert.match(multi, /iterations: 37 \(36\/36 \+ 1\/30; caps include the planning budget\)/);
  // v3.175.0 (R6): the single-segment form is the pair `12 of 30`; the legacy split above is what a record written
  // before v3.175.0 (untagged segments) still renders — its numbers were true when written.
  const single = buildTaskFooter({ iterations: 12, maxIterations: 30 }).join("\n");
  assert.match(single, /iterations: 12 of 30/);
  assert.doesNotMatch(single, /iterations: 12\/30/);
});

// v3.175.0 (field, project A run 2 — R6): the footer printed `iterations: 207 (109/266 + 22/256 + 25/256 +
// 51/256; caps include the planning budget)` — four fractions for one run, and the reader had to add them up and
// guess which was the budget. One budget, one spent count; the planning steps and the gate loops by name.
test("buildTaskFooter: run 2's footer — one budget, one spent count, the planning and the gate loops by name (v3.175.0)", () => {
  const text = buildTaskFooter({
    write: true,
    iterations: 207,
    maxIterations: 256,
    iterationSegments: [
      { iterations: 109, max: 266, planning: 17 },
      { iterations: 22, max: 256, planning: 0, kind: "gate-loop" },
      { iterations: 25, max: 256, planning: 0, kind: "gate-loop" },
      { iterations: 51, max: 256, planning: 0, kind: "gate-loop" }
    ]
  }).join("\n");
  assert.match(text, /^iterations: 207 of 266/m);
  assert.match(text, /^planning: 17 steps$/m);
  assert.match(text, /^gate loops: 3 — 22 \+ 25 \+ 51 steps \(each capped at 256\)$/m);
  assert.doesNotMatch(text, /109\/266|22\/256|25\/256|51\/256/, "no fraction per segment anywhere");
  assert.doesNotMatch(text, /continuations:|retries:/);
});

test("buildTaskFooter: a single-segment run reads `iterations: 12 of 36` and nothing else about its budget", () => {
  const text = buildTaskFooter({ write: true, iterations: 12, maxIterations: 36 }).join("\n");
  assert.match(text, /^iterations: 12 of 36/m);
  assert.doesNotMatch(text, /planning:|gate loops:|continuations:|retries:/);
  // A single segment that planned says so — from the result's own `planningSteps`.
  const planned = buildTaskFooter({ write: true, iterations: 12, maxIterations: 36, planningSteps: 4 }).join("\n");
  assert.match(planned, /^planning: 4 steps$/m);
});

test("buildTaskFooter: a continuation of a run that hit its cap is its own line, and the budget-hit note names the segment that hit it", () => {
  const meta = {
    write: true,
    stopReason: "max_iterations",
    iterations: 66,
    maxIterations: 30,
    iterationSegments: [{ iterations: 36, max: 36, planning: 0 }, { iterations: 30, max: 30, planning: 0, kind: "continuation" }],
    editsApplied: 3,
    touchedFiles: ["a.py"]
  };
  const text = buildTaskFooter(meta).join("\n");
  assert.match(text, /^iterations: 66 of 36/m);
  assert.match(text, /^continuations: 1 — 30 steps \(each capped at 30\)$/m);
  assert.match(text, /reached the 30-step limit of its last continuation \(66 of 36 steps across 2 segments: 36 \+ 30\)/);
  assert.doesNotMatch(text, /36\/36|30\/30/);
  // A fresh re-run after a 0-edit finish is neither: counted and named as a retry.
  const retried = buildTaskFooter({ write: true, iterations: 15, maxIterations: 36, iterationSegments: [{ iterations: 3, max: 36, planning: 0 }, { iterations: 12, max: 36, planning: 0, kind: "attempt" }] }).join("\n");
  assert.match(retried, /^iterations: 15 of 36/m);
  assert.match(retried, /^retries: 1 — 12 steps \(each capped at 36\)$/m);
});

test("iterationAccounting: a record written before v3.175.0 (untagged segments) keeps the v3.22 split", () => {
  const legacy = iterationAccounting({ iterations: 37, maxIterations: 30, iterationSegments: [{ iterations: 36, max: 36 }, { iterations: 1, max: 30 }] });
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.detail, "37 (36/36 + 1/30; caps include the planning budget)");
  assert.deepEqual(iterationAccountingLines(legacy), []);
  const tagged = iterationAccounting({ iterations: 37, maxIterations: 30, iterationSegments: [{ iterations: 36, max: 36, planning: 2 }, { iterations: 1, max: 30, kind: "gate-loop" }] });
  assert.equal(tagged.legacy, false);
  assert.deepEqual({ spent: tagged.spent, budget: tagged.budget, planning: tagged.planning, gateLoops: tagged.gateLoops }, { spent: 37, budget: 36, planning: 2, gateLoops: [{ steps: 1, cap: 30 }] });
});

test("stripDsmlLeak: removes leaked DSML tool-call markup from a summary (FEEDBACK BA2)", () => {
  const P = "｜";
  const leaked =
    `Here is my work.\n<${P}${P}DSML${P}${P}invoke name="finish">` +
    `<${P}${P}DSML${P}${P}parameter name="summary">done</${P}${P}DSML${P}${P}parameter>` +
    `</${P}${P}DSML${P}${P}invoke>`;
  assert.equal(stripDsmlLeak(leaked), "Here is my work.");
  assert.equal(stripDsmlLeak("a clean summary, no markup"), "a clean summary, no markup");
  // renderTaskResult strips it so raw tags never reach the reader.
  const out = renderTaskResult({ rawOutput: leaked }, { write: true });
  assert.doesNotMatch(out, /DSML|invoke name=/);
  assert.match(out, /Here is my work\./);
});

test("renderTaskResult: a final message that is ENTIRELY DSML markup shows a neutral note, never raw tags (FEEDBACK BG3)", () => {
  const P = "｜";
  const allMarkup =
    `<${P}${P}DSML${P}${P}invoke name="read_file">` +
    `<${P}${P}DSML${P}${P}parameter name="path">game.js</${P}${P}DSML${P}${P}parameter>` +
    `</${P}${P}DSML${P}${P}invoke>`;
  const out = renderTaskResult({ rawOutput: allMarkup }, { write: true, editsApplied: 5, touchedFiles: ["game.js"] });
  assert.doesNotMatch(out, /｜｜DSML|invoke name=/, "raw DSML tags must not be restored when stripping empties the body");
  assert.match(out, /tool-call markup with no readable summary/);
});

test("accountingContradictsDisk: flags 0 recorded edits when the disk actually changed (FEEDBACK BA3)", () => {
  assert.equal(accountingContradictsDisk({ write: true, editsApplied: 0, diskChangedFiles: ["game.js"] }), true);
  assert.equal(accountingContradictsDisk({ write: true, editsApplied: 5, diskChangedFiles: ["game.js"] }), false, "edits recorded -> no mismatch");
  assert.equal(accountingContradictsDisk({ write: true, editsApplied: 0, diskChangedFiles: [] }), false, "clean tree -> no mismatch");
  assert.equal(accountingContradictsDisk({ write: false, editsApplied: 0, diskChangedFiles: ["x"] }), false, "read-only -> no mismatch");
});

test("renderTaskResult: prepends a disk-vs-accounting correction when 0 edits recorded but the tree changed (FEEDBACK BA3)", () => {
  const out = renderTaskResult(
    { rawOutput: "No edits were applied; time expired during inspection." },
    { write: true, editsApplied: 0, diskChangedFiles: ["game.js"] }
  );
  // v3.53.0 (harness v3.49.0-residual): the note still fires on exactly this shape, but names both possible
  // causes instead of asserting the internal one — the engine cannot tell a lost tool call from a second writer.
  assert.match(out, /the working tree shows changes to game\.js, which this run did not record/);
  assert.match(out, /a tool-call parse failure/);
  assert.match(out, /or something outside the run wrote that file/);
  assert.match(out, /The disk is authoritative either way/);
  // No false positive when nothing changed on disk.
  const clean = renderTaskResult(
    { rawOutput: "No edits were needed." },
    { write: true, editsApplied: 0, diskChangedFiles: [] }
  );
  assert.doesNotMatch(clean, /working tree shows changes/);
});

test("buildTaskFooter: paging shows total reads with the cap-counted subset (FEEDBACK D2)", () => {
  const f = buildTaskFooter({
    stopReason: "finished",
    iterations: 70,
    maxIterations: 72,
    write: true,
    paging: { reads: 48, counted: 0, searches: 32, outlined: 0 }
  });
  assert.match(f.join("\n"), /paging: 48 reads \(0 counted to cap\) · 32 searches/, "total reads, not just the cap-counted 0");
});

test("buildTaskFooter: flags a programmatic key-binding collision (FEEDBACK BD1)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 5,
    maxIterations: 16,
    write: true,
    touchedFiles: ["game.js"],
    keybindCollisions: [{ key: "M", file: "game.js", before: 1, after: 2 }]
  });
  const text = lines.join("\n");
  assert.match(text, /Possible key-binding collision: this run added a binding for 'M' \(game\.js\)/);
  assert.match(text, /do not trust an "I verified it's free" claim/);
  // No note when there is no collision.
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 5, maxIterations: 16, write: true, keybindCollisions: [] });
  assert.doesNotMatch(clean.join("\n"), /key-binding collision/);
});

test("buildTaskFooter: flags a programmatic reset omission (FEEDBACK BE2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 5,
    maxIterations: 16,
    write: true,
    touchedFiles: ["game.js"],
    resetOmissions: [{ var: "hintTicks", resetIn: "resetGame", missingFrom: "startLevel", file: "game.js" }]
  });
  const text = lines.join("\n");
  assert.match(text, /Possible reset omission: this run resets 'hintTicks' \(reset in resetGame but not startLevel/);
  assert.match(text, /do not trust an "I reset it" claim/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 5, maxIterations: 16, write: true, resetOmissions: [] });
  assert.doesNotMatch(clean.join("\n"), /reset omission/);
});

test("buildTaskFooter: flags programmatic dead code — variable and function (FEEDBACK BI3/BL2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    touchedFiles: ["game.js"],
    unusedVars: [
      { name: "savedTickMs", kind: "variable", file: "game.js" },
      { name: "spawnMagnetPickup", kind: "function", file: "game.js" }
    ]
  });
  const text = lines.join("\n");
  assert.match(text, /Possible dead code: this run declares variable 'savedTickMs' \(game\.js\), function 'spawnMagnetPickup' \(game\.js\)/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, unusedVars: [] });
  assert.doesNotMatch(clean.join("\n"), /dead code/);
});

test("buildTaskFooter: flags a timer reset in no init path (FEEDBACK BL2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    resetOmissions: [{ var: "magnetTicks", missingFrom: "any init path", file: "game.js" }]
  });
  assert.match(lines.join("\n"), /Possible reset omission: this run resets 'magnetTicks' \(reset in no init path, game\.js\)/);
});

test("buildTaskFooter: surfaces the existing-equivalent check verdict in a structural slot (FEEDBACK BM2)", () => {
  const base = { stopReason: "finished", iterations: 5, maxIterations: 16, write: true };
  // A reported verdict is echoed.
  const found = buildTaskFooter({ ...base, existingCheck: { verdict: "reused slowTicks", expected: true } });
  assert.match(found.join("\n"), /Existing-code check: reused slowTicks\./);
  // Expected but missing -> a not-reported warning.
  const missing = buildTaskFooter({ ...base, existingCheck: { verdict: null, expected: true } });
  assert.match(missing.join("\n"), /Existing-equivalent check: not reported/);
  // Not expected (anchored / read-only) -> no slot at all.
  const anchored = buildTaskFooter({ ...base, existingCheck: { verdict: null, expected: false } });
  assert.doesNotMatch(anchored.join("\n"), /Existing-(?:code|equivalent) check/);
});

test("buildTaskFooter: flags a spawn-placement gap (FEEDBACK BQ2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    spawnerGaps: [{ spawner: "spawnShrinkPickup", missing: ["lastKeyPos", "phaseHazards"], file: "game.js" }]
  });
  assert.match(lines.join("\n"), /Possible spawn-placement gap: spawnShrinkPickup \(game\.js\) — missing lastKeyPos, phaseHazards/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, spawnerGaps: [] });
  assert.doesNotMatch(clean.join("\n"), /spawn-placement gap/);
});

test("buildTaskFooter: flags an undeclared (hallucinated) call (FEEDBACK CH5/CK2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    undeclaredCalls: [{ name: "playDenySound", kind: "undeclared-call", file: "game.js" }]
  });
  assert.match(lines.join("\n"), /Possible undeclared call: this run calls 'playDenySound' \(game\.js\)/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, undeclaredCalls: [] });
  assert.doesNotMatch(clean.join("\n"), /undeclared call/);
});

test("buildTaskFooter: flags a runtime-smoke ReferenceError (IDEA #4)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    smokeFindings: [{ file: "game.js", error: "playDenySound is not defined" }]
  });
  assert.match(lines.join("\n"), /Runtime smoke failed: loading game\.js \(playDenySound is not defined\) threw a ReferenceError/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, smokeFindings: [] });
  assert.doesNotMatch(clean.join("\n"), /Runtime smoke/);
});

test("buildTaskFooter: flags a frozen constant from a mutable global (FEEDBACK CO2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    frozenConsts: [{ name: "FLIP_ZONES_COUNT", global: "ROWS", file: "game.js" }]
  });
  assert.match(lines.join("\n"), /Possible frozen constant: 'FLIP_ZONES_COUNT' \(from ROWS, game\.js\)/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, frozenConsts: [] });
  assert.doesNotMatch(clean.join("\n"), /frozen constant/);
});

test("buildTaskFooter: flags an undo-coverage gap (FEEDBACK CO1)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    undoGaps: [{ var: "flipZones", file: "game.js" }]
  });
  assert.match(lines.join("\n"), /Possible undo-coverage gap: 'flipZones' \(game\.js\) is reset in an init path/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, undoGaps: [] });
  assert.doesNotMatch(clean.join("\n"), /undo-coverage gap/);
});

test("buildTaskFooter: flags a state mutation in render (FEEDBACK DA2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    renderMutations: [{ var: "score", fn: "render", file: "game.js" }]
  });
  assert.match(lines.join("\n"), /Possible state mutation in render: 'score' in render\(\) \(game\.js\) is accumulated/);
  assert.match(lines.join("\n"), /inflates over time/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, renderMutations: [] });
  assert.doesNotMatch(clean.join("\n"), /state mutation in render/);
});

test("buildTaskFooter: flags a self-cancelling effect (FEEDBACK DE4)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    selfCancels: [{ var: "nf", file: "server.js" }]
  });
  assert.match(lines.join("\n"), /Possible self-cancelling effect: 'nf' \(server\.js\) is set to a positive value then unconditionally reduced/);
  assert.match(lines.join("\n"), /the effect is dead/);
  const clean = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, selfCancels: [] });
  assert.doesNotMatch(clean.join("\n"), /self-cancelling/);
});

test("buildTaskFooter: warns on a low aggregate prefix-cache hit for a large run (FEEDBACK EI4)", () => {
  const low = buildTaskFooter({
    stopReason: "finished",
    write: true,
    usage: { prompt_tokens: 6_000_000, completion_tokens: 1000, total_tokens: 6_001_000, prompt_cache_hit_tokens: 600_000 }
  });
  assert.match(low.join("\n"), /Low prefix-cache hit: only 10% of 6000000 input tokens were cached/);
  // a healthy 90% hit -> no warning
  const ok = buildTaskFooter({
    stopReason: "finished",
    write: true,
    usage: { prompt_tokens: 6_000_000, completion_tokens: 1000, total_tokens: 6_001_000, prompt_cache_hit_tokens: 5_400_000 }
  });
  assert.doesNotMatch(ok.join("\n"), /Low prefix-cache hit/);
  // a small run never warns even at a low rate (no busts worth flagging)
  const small = buildTaskFooter({
    stopReason: "finished",
    write: true,
    usage: { prompt_tokens: 50_000, completion_tokens: 100, total_tokens: 50_100, prompt_cache_hit_tokens: 0 }
  });
  assert.doesNotMatch(small.join("\n"), /Low prefix-cache hit/);
});

test("buildTaskFooter: flags a deleted passing test (FEEDBACK EG4)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 9,
    maxIterations: 16,
    write: true,
    removedTests: [{ name: "roundTrip preserves deathTick", file: "medical.test.js" }]
  });
  assert.match(lines.join("\n"), /Removed test\(s\): this run deleted 'roundTrip preserves deathTick' \(medical\.test\.js\)/);
  assert.match(lines.join("\n"), /leaves the suite GREEN with fewer tests/);
  // none removed -> no note
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, removedTests: [] }).join("\n"),
    /Removed test/
  );
});

test("buildTaskFooter: flags a duplicated test block (FEEDBACK EQ6.2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    write: true,
    duplicateTests: [{ name: "decays to zero", count: 2, file: "test_solar.py" }]
  });
  assert.match(lines.join("\n"), /Duplicate test\(s\): this run wrote 'decays to zero'×2 \(test_solar\.py\) more than once/);
  assert.match(lines.join("\n"), /masks the real test count/);
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, duplicateTests: [] }).join("\n"),
    /Duplicate test/
  );
});

test("buildTaskFooter: flags a cross-file duplicate test (FEEDBACK EW3)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    write: true,
    crossFileDupes: [{ name: "GravGen: charges", files: ["ecs.test.mjs", "gravgen.test.mjs"] }]
  });
  assert.match(lines.join("\n"), /Cross-file duplicate test\(s\): 'GravGen: charges' in ecs\.test\.mjs \+ gravgen\.test\.mjs/);
  assert.match(lines.join("\n"), /A split should MOVE the test/);
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, crossFileDupes: [] }).join("\n"),
    /Cross-file duplicate/
  );
});

test("buildTaskFooter: flags growth of a god-file (FEEDBACK ET)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    write: true,
    godFiles: [{ file: "server/systems.mjs", lines: 3120, added: 84 }]
  });
  assert.match(lines.join("\n"), /Large-file growth: this run grew server\/systems\.mjs \(now 3120 lines, \+84\)/);
  assert.match(lines.join("\n"), /put NEW functionality in its own cohesive module\/test file/);
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, godFiles: [] }).join("\n"),
    /Large-file growth/
  );
});

test("buildTaskFooter: surfaces paging volume + guard outlines (FEEDBACK FD5/P1)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished", write: true, iterations: 40,
    paging: { reads: 31, searches: 12, outlined: 1 },
  }).join("\n");
  assert.match(lines, /paging: 31 reads · 12 searches \(1 outlined by the guard\)/);
  // no "outlined" suffix when none were down-converted
  const noOutline = buildTaskFooter({
    stopReason: "finished", write: true, paging: { reads: 3, searches: 0, outlined: 0 },
  }).join("\n");
  assert.match(noOutline, /paging: 3 reads · 0 searches$/m);
  assert.doesNotMatch(noOutline, /outlined by the guard/);
  // no paging line when nothing was read/searched
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, paging: { reads: 0, searches: 0, outlined: 0 } }).join("\n"),
    /paging:/
  );
});

test("buildTaskFooter: surfaces the selected methodology (FEEDBACK FF2/P4)", () => {
  const tdd = buildTaskFooter({
    stopReason: "finished",
    write: true,
    touchedFiles: ["turret.js"],
    methodology: { method: "tdd", label: "tdd", description: "test-first (TDD)", tdd: true },
  }).join("\n");
  assert.match(tdd, /Methodology: tdd — test-first \(TDD\)/);
  assert.match(tdd, /source change with no covering test is reported NOT DONE/);

  const ddd = buildTaskFooter({
    stopReason: "finished", write: true, touchedFiles: ["x.js"],
    methodology: { method: "ddd", label: "auto→ddd", description: "domain-first (DDD)", tdd: false },
  }).join("\n");
  assert.match(ddd, /Methodology: auto→ddd — domain-first \(DDD\)/);
  assert.doesNotMatch(ddd, /NOT DONE/);

  // no methodology selected -> no line
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, touchedFiles: ["x.js"] }).join("\n"),
    /Methodology:/
  );
});

test("buildTaskFooter: surfaces blocked oracle-test edits (FM2/P0-CRIT-3)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished", write: true, blockedTestEdits: 2,
  }).join("\n");
  assert.match(lines, /Blocked 2 edit\(s\) to oracle test file\(s\)/);
  assert.match(lines, /do NOT weaken the test to force a pass/);
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, blockedTestEdits: 0 }).join("\n"),
    /Blocked .* oracle test/
  );
  // FEEDBACK SC: a finished (clean) run does NOT nag about the escape hatch — the blocked edits didn't leave it red.
  assert.doesNotMatch(lines, /RECKON_ALLOW_ORACLE_UPDATE/);
});

test("buildTaskFooter (FEEDBACK SC): a NOT-DONE run with blocked test edits points the operator at the parity escape", () => {
  const lines = buildTaskFooter({
    stopReason: "stuck", write: true, blockedTestEdits: 1,
  }).join("\n");
  assert.match(lines, /Blocked 1 edit\(s\) to oracle test file\(s\)/);
  assert.match(lines, /parity break/);
  assert.match(lines, /RECKON_ALLOW_ORACLE_UPDATE=1/);
});

test("buildTaskFooter: surfaces the detected architecture, engagement-aware (BACKLOG P3 / FEEDBACK MD)", () => {
  const base = { style: "ECS", dualBackend: true, label: "ECS, dual Node+Python, node:test + pytest" };
  // ENGAGED: the change actually followed the architecture
  const engaged = buildTaskFooter({ stopReason: "finished", write: true, architecture: { ...base, engaged: true } }).join("\n");
  assert.match(engaged, /Architecture: ECS, dual Node\+Python, node:test \+ pytest — matched the existing structure/);
  // NOT engaged (FEEDBACK MD): a warm-start / standalone build must NOT claim it followed the architecture
  const notEngaged = buildTaskFooter({ stopReason: "finished", write: true, architecture: { ...base, engaged: false } }).join("\n");
  assert.match(notEngaged, /detected in the repo — this change did not follow it \(new\/standalone code\)/);
  assert.doesNotMatch(notEngaged, /matched the existing structure/);
  // UNKNOWN engagement -> neutral descriptive form (no adherence claim)
  const unknown = buildTaskFooter({ stopReason: "finished", write: true, architecture: base }).join("\n");
  assert.match(unknown, /Architecture \(detected in the repo\): ECS, dual Node\+Python/);
  // no architecture -> no line
  assert.doesNotMatch(buildTaskFooter({ stopReason: "finished", write: true }).join("\n"), /Architecture:/);
});

test("buildTaskFooter: TDD-framed missing-test note when the gap came from TDD enforcement (FF2/P2)", () => {
  const tddNote = buildTaskFooter({
    stopReason: "finished", write: true,
    missingTests: { changed: 1, tdd: true },
  }).join("\n");
  assert.match(tddNote, /TDD: source changed with no covering test/);
  assert.match(tddNote, /every behavior change needs a test/);
  // the non-TDD path keeps its original "tests requested" framing
  const asked = buildTaskFooter({
    stopReason: "finished", write: true, missingTests: { changed: 1 },
  }).join("\n");
  assert.match(asked, /Tests requested but none changed/);
});

test("buildTaskFooter: flags a used-but-unimported cross-module symbol (FEEDBACK FC2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    write: true,
    unresolvedImports: [
      { name: "Mutagen", file: "prototypes.mjs", exportedBy: ["entities.mjs"] },
      { name: "MAX_POTENCY", file: "systems.mjs", exportedBy: ["constants.mjs"] }
    ]
  }).join("\n");
  assert.match(lines, /Possibly unimported symbol/);
  assert.match(lines, /'Mutagen' in prototypes\.mjs \(exported by entities\.mjs\)/);
  assert.match(lines, /'MAX_POTENCY' in systems\.mjs \(exported by constants\.mjs\)/);
  assert.match(lines, /ReferenceError/);
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, unresolvedImports: [] }).join("\n"),
    /Possibly unimported symbol/
  );
});

test("buildTaskFooter: flags a per-language test-parity gap (FEEDBACK EE3.2)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 9,
    maxIterations: 16,
    write: true,
    testParity: { tested: "JS/TS", untested: "Python" }
  });
  assert.match(lines.join("\n"), /Test parity gap: this run added JS\/TS test\(s\) but changed Python source with no Python test/);
  assert.match(lines.join("\n"), /mirror the tests in BOTH backends/);
  // FEEDBACK ER2(a): a one-sided test is now reported as NOT DONE.
  assert.match(lines.join("\n"), /reported as NOT DONE \(non-zero exit\) — set RECKON_ALLOW_MISSING_TESTS=1/);
  // no parity object -> no note
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", write: true, testParity: null }).join("\n"),
    /Test parity gap/
  );
});

test("buildTaskFooter: flags a tests-requested-but-none-changed gap (FEEDBACK DY1)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    missingTests: { changed: 3 }
  });
  assert.match(lines.join("\n"), /Tests requested but none changed: this task mentions tests, and the run changed 3 file\(s\) but added or modified no test file/);
  assert.match(lines.join("\n"), /turn the flag ON \/ call the new symbol/);
  // FEEDBACK EM1: a source change with no test is now reported as NOT DONE (non-zero exit) with an opt-out.
  assert.match(lines.join("\n"), /reported as NOT DONE \(non-zero exit\) — set RECKON_ALLOW_MISSING_TESTS=1/);
  // changed:0 (early stall, no edits) -> still flagged, with the no-edits phrasing (FEEDBACK DZ2/EA1)
  const stalled = buildTaskFooter({ stopReason: "stuck_no_edits", write: true, missingTests: { changed: 0 } });
  assert.match(stalled.join("\n"), /Tests requested but none changed: this task mentions tests, and the agent applied no edits/);
  // null -> no note
  assert.doesNotMatch(
    buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true, missingTests: null }).join("\n"),
    /Tests requested but none changed/
  );
});

test("buildTaskFooter: reports the loops! exit gate — pass and fail (loops! feature)", () => {
  const pass = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    gate: { command: "npm test", passed: true, loops: 2, exitCode: 0 }
  });
  assert.match(pass.join("\n"), /Exit gate `npm test` passed after 2 fix loop\(s\) \(exit 0\)\./);
  const fail = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    gate: { command: "npm test", passed: false, loops: 3, exitCode: 1 }
  });
  assert.match(fail.join("\n"), /Exit gate `npm test` still failing \(exit 1\) after 3 loop\(s\)/);
  assert.match(fail.join("\n"), /NOT objectively complete/);
  const none = buildTaskFooter({ stopReason: "finished", iterations: 8, maxIterations: 16, write: true });
  assert.doesNotMatch(none.join("\n"), /Exit gate/);
});

test("buildTaskFooter: an auto-reverted gate reads as a rollback, not a clean pass (audit MEDIUM)", () => {
  const reverted = buildTaskFooter({
    stopReason: "finished",
    iterations: 8,
    maxIterations: 16,
    write: true,
    editsApplied: 0, // the companion zeroes the accounting after a kept revert
    gate: { command: "node check.mjs", passed: true, loops: 1, exitCode: 0, autoReverted: 2 }
  });
  const text = reverted.join("\n");
  assert.match(text, /Auto-reverted 2 file\(s\)/);
  assert.match(text, /NO change was shipped/);
  assert.doesNotMatch(text, /Exit gate `node check\.mjs` passed/, "must NOT read as a normal gate pass");
});

test("buildTaskFooter: renders a multi-step gate chain — pass and fail (chain gate --until-all)", () => {
  const pass = buildTaskFooter({
    stopReason: "finished",
    iterations: 9,
    maxIterations: 16,
    write: true,
    gate: {
      passed: true,
      loops: 1,
      command: "lint · test · build",
      exitCode: 0,
      failedStep: null,
      chain: [
        { name: "lint", command: "npm run lint", passed: true, exitCode: 0 },
        { name: "test", command: "node --test x", passed: true, exitCode: 0 },
        { name: "build", command: "npm run build", passed: true, exitCode: 0 }
      ]
    }
  });
  assert.match(pass.join("\n"), /Exit gate chain passed after 1 fix loop\(s\): ✅ lint \(exit 0\) · ✅ test \(exit 0\) · ✅ build \(exit 0\)\./);
  const fail = buildTaskFooter({
    stopReason: "finished",
    iterations: 9,
    maxIterations: 16,
    write: true,
    gate: {
      passed: false,
      loops: 3,
      command: "lint · test",
      exitCode: 2,
      failedStep: "test",
      chain: [
        { name: "lint", command: "npm run lint", passed: true, exitCode: 0 },
        { name: "test", command: "node --test x", passed: false, exitCode: 2 }
      ]
    }
  });
  assert.match(fail.join("\n"), /Exit gate chain failing at `test` \(exit 2\) after 3 loop\(s\): ✅ lint · ⚠️ test\./);
  assert.match(fail.join("\n"), /NOT objectively complete/);
});

test("buildTaskFooter: warns when the gate passed but the agent didn't finish (FEEDBACK CY2)", () => {
  // Round 1: a unit-test gate passed while the agent capped before doing the integration half.
  const underCover = buildTaskFooter({
    stopReason: "max_iterations",
    iterations: 30,
    maxIterations: 30,
    write: true,
    gate: { command: "node --test mod.test.js", passed: true, loops: 0, exitCode: 0 }
  });
  assert.match(underCover.join("\n"), /Exit gate `node --test mod\.test\.js` passed/);
  assert.match(underCover.join("\n"), /ran out of its budget \(30\/30 iterations\) before finishing.*does NOT cover all the requested work/s);
  // A clean finish with a passing gate gets NO under-coverage warning.
  const clean = buildTaskFooter({
    stopReason: "finished",
    iterations: 12,
    maxIterations: 30,
    write: true,
    gate: { command: "node --test mod.test.js", passed: true, loops: 1, exitCode: 0 }
  });
  assert.doesNotMatch(clean.join("\n"), /does NOT cover/);
});

test("buildTaskFooter: shows the per-step test count and flags a 0-test hollow green (FEEDBACK ED2)", () => {
  const hollow = buildTaskFooter({
    stopReason: "finished",
    iterations: 9,
    maxIterations: 16,
    write: true,
    gate: {
      passed: true,
      loops: 0,
      command: "node · py",
      exitCode: 0,
      failedStep: null,
      chain: [
        { name: "node", command: "npm test", passed: true, exitCode: 0, testsRan: 151 },
        { name: "py", command: "python -m unittest", passed: true, exitCode: 0, testsRan: 0 }
      ]
    }
  });
  assert.match(hollow.join("\n"), /✅ node \(exit 0 · ran 151\) · ✅ py \(exit 0 · ran 0\)/);
  assert.match(hollow.join("\n"), /Hollow green: gate step `py` exited 0 but ran 0 tests/);
  // a single-step gate with a real test count shows `ran N` and no hollow warning.
  const ok = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: { command: "npm test", passed: true, loops: 0, exitCode: 0, chain: [{ name: "test", command: "npm test", passed: true, exitCode: 0, testsRan: 42 }] }
  });
  assert.match(ok.join("\n"), /Exit gate `npm test` passed \(exit 0 · ran 42\)/);
  assert.doesNotMatch(ok.join("\n"), /Hollow green/);
  // unknown test count (null) -> no `ran` suffix, no hollow warning.
  const unknown = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: { command: "npm run lint", passed: true, loops: 0, exitCode: 0, chain: [{ name: "lint", command: "npm run lint", passed: true, exitCode: 0, testsRan: null }] }
  });
  assert.match(unknown.join("\n"), /Exit gate `npm run lint` passed \(exit 0\)\./);
  assert.doesNotMatch(unknown.join("\n"), /Hollow green/);
});

test("buildTaskFooter: a timed-out gate step is reported as a killed runaway, not a plain failure (FEEDBACK EE2.1)", () => {
  // single-step gate that timed out
  const single = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: { command: "python -m unittest", passed: false, loops: 3, exitCode: 1, failedTimedOut: true, chain: [{ name: "py", command: "python -m unittest", passed: false, exitCode: 1, timedOut: true }] }
  });
  assert.match(single.join("\n"), /TIMED OUT \(a runaway test \/ wedged command\) and its process tree was killed/);
  assert.match(single.join("\n"), /RECKON_GATE_STEP_TIMEOUT_MS/);
  // multi-step chain where the failing step timed out
  const multi = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: {
      passed: false,
      loops: 1,
      command: "node · py",
      exitCode: 1,
      failedStep: "py",
      failedTimedOut: true,
      chain: [
        { name: "node", command: "npm test", passed: true, exitCode: 0, timedOut: false },
        { name: "py", command: "python -m unittest", passed: false, exitCode: 1, timedOut: true }
      ]
    }
  });
  assert.match(multi.join("\n"), /Step `py` TIMED OUT .* and its process tree was killed/);
  // a normal (non-timeout) failure says nothing about timing out
  const normal = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: { command: "npm test", passed: false, loops: 2, exitCode: 1, failedTimedOut: false, chain: [{ name: "test", command: "npm test", passed: false, exitCode: 1, timedOut: false }] }
  });
  assert.doesNotMatch(normal.join("\n"), /TIMED OUT/);
});

test("buildTaskFooter: a 0-test (hollow) gate failure explains the suite never ran (FEEDBACK EF4)", () => {
  const single = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: { command: "py -m unittest discover -p 'test_*.py'", passed: false, loops: 3, exitCode: 0, failedHollow: true, chain: [{ name: "py", command: "py -m unittest", passed: false, exitCode: 0, testsRan: 0, hollow: true }] }
  });
  assert.match(single.join("\n"), /exited 0 but ran 0 TESTS — the suite did NOT run/);
  assert.match(single.join("\n"), /did not strip the quotes in a discover pattern/);
  // multi-chain hollow failure
  const multi = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: {
      passed: false, loops: 1, command: "node · py", exitCode: 0, failedStep: "py", failedHollow: true,
      chain: [
        { name: "node", command: "npm test", passed: true, exitCode: 0, testsRan: 40, hollow: false },
        { name: "py", command: "python -m unittest", passed: false, exitCode: 0, testsRan: 0, hollow: true }
      ]
    }
  });
  assert.match(multi.join("\n"), /Step `py` exited 0 but ran 0 TESTS — the suite did NOT run/);
});

test("buildTaskFooter: a passing gate with a non-zero step exit is flagged as a false green (FEEDBACK P1 #1, capture bug)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 9,
    maxIterations: 16,
    write: true,
    gate: {
      passed: true,
      loops: 0,
      command: "lint · py",
      exitCode: 0,
      failedStep: null,
      chain: [
        { name: "lint", command: "npm run lint", passed: true, exitCode: 0 },
        { name: "py", command: "python -m pytest", passed: true, exitCode: 1 }
      ]
    }
  });
  assert.match(lines.join("\n"), /Gate inconsistency: step `py` is reported as passed but returned exit 1/);
  assert.match(lines.join("\n"), /false green \(an exit-code capture bug\)/);
  // a consistent all-zero pass does NOT trip the check.
  const consistent = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: { command: "npm test", passed: true, loops: 0, exitCode: 0, chain: [{ name: "test", command: "npm test", passed: true, exitCode: 0 }] }
  });
  assert.doesNotMatch(consistent.join("\n"), /Gate inconsistency/);
});

test("buildTaskFooter: an early stall (not a budget hit) gets honest stall wording, not 'ran out of budget' (FEEDBACK P1 #2)", () => {
  const stalled = buildTaskFooter({
    stopReason: "stuck_no_edits",
    iterations: 19,
    maxIterations: 30,
    write: true,
    gate: { command: "npm test", passed: true, loops: 0, exitCode: 0 }
  });
  assert.match(stalled.join("\n"), /stopped early without converging/);
  assert.doesNotMatch(stalled.join("\n"), /ran out of its budget/);
});

test("buildTaskFooter: a timed-out run reads as NOT DONE and warns the gate may not cover all work (PLUGIN-IMPROVEMENTS P1 hang)", () => {
  const lines = buildTaskFooter({
    stopReason: "timeout",
    iterations: 19,
    maxIterations: 30,
    write: true,
    gate: { command: "npm test", passed: true, loops: 0, exitCode: 0 }
  });
  assert.match(lines.join("\n"), /NOT DONE — the run hit its overall time limit \(RECKON_RUN_TIMEOUT_MS\)/);
  assert.match(lines.join("\n"), /the run hit its overall time limit before finishing, so the gate likely does NOT cover all the/);
});

test("buildTaskFooter: a multi-run gate shows the per-loop exit trail and that the final run reflects final disk (PLUGIN-IMPROVEMENTS P1 false-green)", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 12,
    maxIterations: 30,
    write: true,
    gate: { command: "python -m pytest", passed: true, loops: 2, exitCode: 0, runTrail: [1, 1, 0] }
  });
  assert.match(lines.join("\n"), /Gate ran 3× across fix loops: exit 1 → 1 → 0 \(the result below is the FINAL run, against the final disk state\)/);
  // a single-run gate has no trail line.
  const once = buildTaskFooter({
    stopReason: "finished",
    write: true,
    gate: { command: "npm test", passed: true, loops: 0, exitCode: 0, runTrail: [0] }
  });
  assert.doesNotMatch(once.join("\n"), /Gate ran/);
});

test("cacheHitRate: percentage of input tokens served from cache, null when unknown (FEEDBACK §5.6)", () => {
  assert.equal(cacheHitRate({ prompt_tokens: 1000, prompt_cache_hit_tokens: 750 }), 75);
  assert.equal(cacheHitRate({ prompt_tokens: 0, prompt_cache_hit_tokens: 0 }), null);
  assert.equal(cacheHitRate({ prompt_tokens: 100 }), null, "no cache field -> null");
  assert.equal(cacheHitRate(null), null);
});

test("buildTaskFooter: max_iterations note + files + stats", () => {
  const lines = buildTaskFooter({
    stopReason: "max_iterations",
    iterations: 16,
    maxIterations: 16,
    write: true,
    touchedFiles: ["a.js", "b.js"],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
  });
  const text = lines.join("\n");
  assert.match(text, /reached the 16-step limit/);
  assert.match(text, /Files changed: a\.js, b\.js/);
  assert.match(text, /iterations: 16 of 16/); // v3.175.0 (R6): the pair, not the fraction
  assert.match(text, /tokens: 100 in \/ 20 out/);
});

test("buildTaskFooter: shows edits and reads-compacted for write runs (FEEDBACK Q1 #2)", () => {
  const text = buildTaskFooter({
    stopReason: "finished",
    iterations: 3,
    maxIterations: 16,
    write: true,
    editsApplied: 2,
    readsCompacted: 4,
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }
  }).join("\n");
  assert.match(text, /edits: 2/);
  assert.match(text, /reads compacted: 4/);
});

test("buildTaskFooter: edits show the file count (FEEDBACK Q4)", () => {
  const one = buildTaskFooter({ iterations: 3, write: true, editsApplied: 3, editedFiles: 1 }).join("\n");
  assert.match(one, /edits: 3 in 1 file\b/);
  const many = buildTaskFooter({ iterations: 5, write: true, editsApplied: 7, editedFiles: 2 }).join("\n");
  assert.match(many, /edits: 7 in 2 files\b/);
});

test("buildTaskFooter: surfaces the first-edit iteration KPI for write runs (FEEDBACK AE3 #3)", () => {
  const fast = buildTaskFooter({ iterations: 5, write: true, editsApplied: 3, editedFiles: 1, firstEditIteration: 2 }).join("\n");
  assert.match(fast, /first edit @ iter 2/);
  // Read-only runs and missing/zero values don't show the KPI.
  const readOnly = buildTaskFooter({ iterations: 5, write: false, firstEditIteration: 2 }).join("\n");
  assert.doesNotMatch(readOnly, /first edit/);
  const none = buildTaskFooter({ iterations: 5, write: true, editsApplied: 0 }).join("\n");
  assert.doesNotMatch(none, /first edit/);
});

test("buildTaskFooter: disambiguates first-edit attempt vs applied (FEEDBACK AI4)", () => {
  // Attempt earlier than the landed edit (a mismatch gap) -> show both.
  const gap = buildTaskFooter({
    iterations: 8,
    write: true,
    editsApplied: 2,
    editedFiles: 1,
    firstEditIteration: 5,
    firstEditAttemptIteration: 1
  }).join("\n");
  assert.match(gap, /first edit @ iter 5 \(first attempt iter 1\)/);
  // Attempt == applied -> no suffix (avoid noise).
  const clean = buildTaskFooter({
    iterations: 3,
    write: true,
    editsApplied: 1,
    editedFiles: 1,
    firstEditIteration: 1,
    firstEditAttemptIteration: 1
  }).join("\n");
  assert.match(clean, /first edit @ iter 1\b/);
  assert.doesNotMatch(clean, /first attempt/);
  // Attempted but nothing applied -> explicit, not hidden.
  const missed = buildTaskFooter({
    iterations: 8,
    write: true,
    editsApplied: 0,
    firstEditAttemptIteration: 2
  }).join("\n");
  assert.match(missed, /first edit attempted @ iter 2 \(none applied\)/);
});

test("buildTaskFooter: shows the autonomous cost hint only when budgetWarned (FEEDBACK AM3 #2)", () => {
  const warned = buildTaskFooter({ iterations: 30, write: true, editsApplied: 5, editedFiles: 2, budgetWarned: true }).join("\n");
  assert.match(warned, /narrowing the scope is several times cheaper/);
  const quiet = buildTaskFooter({ iterations: 5, write: true, editsApplied: 2, editedFiles: 1 }).join("\n");
  assert.doesNotMatch(quiet, /several times cheaper/);
});

test("buildTaskFooter: shows replaced sites only when they differ from edits (FEEDBACK Q8)", () => {
  // A single edit_file call that replaced 2 sites -> surface "(2 sites)".
  const multi = buildTaskFooter({ iterations: 3, write: true, editsApplied: 1, editedFiles: 1, sitesReplaced: 2 }).join("\n");
  assert.match(multi, /edits: 1 in 1 file \(2 sites\)/);
  // When sites === edits, no suffix (avoids noise).
  const plain = buildTaskFooter({ iterations: 3, write: true, editsApplied: 2, editedFiles: 1, sitesReplaced: 2 }).join("\n");
  assert.doesNotMatch(plain, /sites/);
});

test("buildTaskFooter: omits reads-compacted when zero and edits on read-only runs", () => {
  const writeZero = buildTaskFooter({ iterations: 1, write: true, editsApplied: 0, readsCompacted: 0 }).join("\n");
  assert.match(writeZero, /edits: 0/);
  assert.doesNotMatch(writeZero, /reads compacted/);
  const readOnly = buildTaskFooter({ iterations: 1, write: false, editsApplied: 0 }).join("\n");
  assert.doesNotMatch(readOnly, /edits:/);
});

test("buildTaskFooter: surfaces cached tokens and hit rate when present (FEEDBACK Y1/§5.6)", () => {
  const cached = buildTaskFooter({
    stopReason: "finished",
    iterations: 5,
    write: true,
    usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, prompt_cache_hit_tokens: 800 }
  }).join("\n");
  assert.match(cached, /tokens: 1000 in \/ 50 out \(800 cached, 80%\)/);
  const none = buildTaskFooter({
    stopReason: "finished",
    iterations: 5,
    write: true,
    usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 }
  }).join("\n");
  assert.doesNotMatch(none, /cached/);
});

test("buildTaskFooter: warns on a large planned task (FEEDBACK R3.5a)", () => {
  const big = buildTaskFooter({ stopReason: "max_iterations", iterations: 48, maxIterations: 48, write: true, planSize: 9 }).join("\n");
  assert.match(big, /large task — 9 planned targets/i);
  const small = buildTaskFooter({ stopReason: "finished", iterations: 4, write: true, planSize: 3 }).join("\n");
  assert.doesNotMatch(small, /large task/i);
});

test("buildTaskFooter: stuck_no_edits note explains the early stop (FEEDBACK G2)", () => {
  const text = buildTaskFooter({ stopReason: "stuck_no_edits", iterations: 8, maxIterations: 16, write: true }).join("\n");
  assert.match(text, /stopped early/i);
  assert.match(text, /without applying any edit/i);
});

test("buildTaskFooter: NOT DONE note when a planned write run applied 0 edits (FEEDBACK AF1/§5.1)", () => {
  const text = buildTaskFooter({
    stopReason: "max_iterations",
    iterations: 16,
    maxIterations: 16,
    write: true,
    delivered: false,
    planSize: 3
  }).join("\n");
  assert.match(text, /NOT DONE/);
  assert.match(text, /failure, not a partial success/i);
  // The not-done note replaces the softer "work completed so far" max-iterations note.
  assert.doesNotMatch(text, /reflects the work completed so far/);
  // A delivered run keeps the normal notes and never shows NOT DONE.
  const ok = buildTaskFooter({ stopReason: "finished", iterations: 3, write: true, delivered: true, editsApplied: 2, editedFiles: 1 }).join("\n");
  assert.doesNotMatch(ok, /NOT DONE/);
});

test("buildTaskFooter: clean finish has no scary note", () => {
  const lines = buildTaskFooter({
    stopReason: "finished",
    iterations: 3,
    maxIterations: 16,
    write: true,
    touchedFiles: ["x.js"],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }
  });
  const text = lines.join("\n");
  assert.doesNotMatch(text, /limit/);
  assert.match(text, /Files changed: x\.js/);
  assert.match(text, /iterations: 3 of 16/); // v3.175.0 (R6): the pair, not the fraction
});

test("renderTaskResult: appends footer under a divider", () => {
  const out = renderTaskResult(
    { rawOutput: "Did the thing." },
    {
      stopReason: "max_iterations",
      iterations: 16,
      maxIterations: 16,
      write: true,
      touchedFiles: ["game.js"],
      usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 }
    }
  );
  assert.match(out, /^Did the thing\./);
  assert.match(out, /\n---\n/);
  assert.match(out, /reached the 16-step limit/);
});

test("renderTaskResult: no meta -> plain body, no divider", () => {
  const out = renderTaskResult({ rawOutput: "Just an answer." }, {});
  assert.equal(out, "Just an answer.\n");
});

test("renderTaskResult: empty output falls back to a non-scary message", () => {
  const out = renderTaskResult({ rawOutput: "" }, {});
  assert.match(out, /did not return a final message/);
  assert.doesNotMatch(out, /finish\(\)/);
});

test("renderStoredJobResult: task footer is reconstructed from stored result", () => {
  const out = renderStoredJobResult(
    { id: "task-1", status: "completed", title: "Task", write: true, threadId: "thr-1" },
    {
      threadId: "thr-1",
      result: {
        rawOutput: "Stored answer.",
        stopReason: "max_iterations",
        iterations: 16,
        maxIterations: 16,
        touchedFiles: ["f.js"],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }
      }
    }
  );
  assert.match(out, /Stored answer\./);
  assert.match(out, /reached the 16-step limit/);
  assert.match(out, /Files changed: f\.js/);
  // Markdown-proof shape (operator UX reformat): the thread hint is a bullet with a code span.
  assert.match(out, /- \*\*Thread:\*\* `thr-1`/);
});

// FEEDBACK (QA v3.100 §5): B1's chain read seven green block gates on a service an independent suite scored
// at 50% — a self-authored gate's green must not render like independent proof of correctness.
test("buildTaskFooter: self-authored block gates carry the not-independent-proof caveat (QA v3.100 §5)", () => {
  const mk = (names) => buildTaskFooter({
    stopReason: "finished", iterations: 8, maxIterations: 16, write: true,
    gate: { passed: true, loops: 0, chain: names.map((n) => ({ name: n, command: "x", passed: true, exitCode: 0, testsRan: 3 })) }
  }).join("\n");
  const withBlocks = mk(["port-block-1", "port-block-2.1", "product"]);
  assert.match(withBlocks, /2 of these gate step\(s\) are block gates AUTHORED BY THIS RUN/);
  assert.match(withBlocks, /not independent proof of correctness/);
  assert.match(withBlocks, /held-out suite, a conformance corpus/);
  const operatorOnly = mk(["lint", "test", "build"]);
  assert.ok(!operatorOnly.includes("AUTHORED BY THIS RUN"), "an operator-written chain gets no caveat");
});

test("footer note (benchmarks §7 #4): a provider outage speaks for itself — the zero-edit accusation stays off that path", () => {
  const base = { stopReason: "error", iterations: 3, maxIterations: 36, write: true, delivered: false };
  const out = buildTaskFooter(base).join("\n");
  assert.match(out, /stopped on a model-provider error/);
  assert.match(out, /not the agent's doing/);
  assert.ok(!out.includes("planned concrete targets but applied 0 edits"), "the accusation is gone from this renderer too");
  const ordinary = buildTaskFooter({ ...base, stopReason: "finished" }).join("\n");
  assert.match(ordinary, /planned concrete targets but applied 0 edits/, "the honest accusation survives where the provider was fine");
});

// FEEDBACK (benchmarks §5.1/§5.2): the reproduction record renders in the footer — never-red is said out
// loud, red-then-green names the kept file, and a file that did not survive is called out.
test("footer: the reproduction record — never-red, red-then-green with the kept file, deleted evidence", () => {
  const neverRed = buildTaskFooter({ reproRan: true, reproRedRuns: 0 }).join("\n");
  assert.match(neverRed, /repro: ran but NEVER observed RED — a repro that passes from the start proves nothing/);

  const verified = buildTaskFooter({ reproRan: true, reproRedRuns: 1, reproRedThenGreen: true, reproKept: ["repro_issue.py"] }).join("\n");
  assert.match(verified, /repro: RED then GREEN \(kept: repro_issue\.py\)/);

  const deleted = buildTaskFooter({ reproRan: true, reproRedRuns: 1, reproRedThenGreen: true, reproKept: [] }).join("\n");
  assert.match(deleted, /repro: RED then GREEN — but the file did not survive the run/);

  const stillRed = buildTaskFooter({ reproRan: true, reproRedRuns: 2, reproRedThenGreen: false, reproKept: ["repro_bug.js"] }).join("\n");
  assert.match(stillRed, /repro: observed RED, never GREEN — the fix was not verified by the repro \(kept: repro_bug\.js\)/);

  // No repro involved -> no line at all: the record only exists where a repro does.
  const none = buildTaskFooter({ write: true, editsApplied: 1 }).join("\n");
  assert.ok(!/repro:/.test(none));
});

// v3.175.0 (field, project A — R4): a step that was red at the baseline is named `red before this run` on the
// trail when it is red at the end; a step that TIMED OUT with no baseline says how to get one.
test("buildTaskFooter: a step red at the baseline is named on the trail; a timed-out step without a baseline says how to measure one (v3.175.0)", () => {
  const chain = [
    { name: "build", command: "npm run build", passed: true, exitCode: 0 },
    { name: "e2e", command: "npm run e2e", passed: false, exitCode: 1 }
  ];
  const red = buildTaskFooter({
    write: true,
    stopReason: "finished",
    iterations: 3,
    gate: { passed: false, loops: 1, chain, failedStep: "e2e", command: "build · e2e", exitCode: 1, baseline: [{ name: "build", durationMs: 3000, passed: true }, { name: "e2e", durationMs: 1000, passed: false }] }
  }).join("\n");
  assert.match(red, /⚠️ e2e \(red before this run\)/);
  const notAtBaseline = buildTaskFooter({
    write: true,
    stopReason: "finished",
    iterations: 3,
    gate: { passed: false, loops: 1, chain, failedStep: "e2e", command: "build · e2e", exitCode: 1, baseline: [{ name: "build", durationMs: 3000, passed: true }, { name: "e2e", durationMs: 1000, passed: true }] }
  }).join("\n");
  assert.doesNotMatch(notAtBaseline, /red before this run/, "green at the baseline, red now — the run's own red");
  const timedChain = [chain[0], { name: "e2e", command: "npm run e2e", passed: false, exitCode: null, timedOut: true }];
  const timed = buildTaskFooter({
    write: true,
    stopReason: "finished",
    iterations: 3,
    gate: { passed: false, loops: 1, chain: timedChain, failedStep: "e2e", failedTimedOut: true, command: "build · e2e", exitCode: null, stepTimeouts: { build: { ms: 120000, fromLedger: false }, e2e: { ms: 120000, fromLedger: false } } }
  }).join("\n");
  assert.match(timed, /TIMED OUT/);
  assert.match(timed, /There was no baseline for this step — run once with --gate-baseline, or set RECKON_GATE_STEP_TIMEOUT_MS./);
  const measured = buildTaskFooter({
    write: true,
    stopReason: "finished",
    iterations: 3,
    gate: { passed: false, loops: 1, chain: timedChain, failedStep: "e2e", failedTimedOut: true, command: "build · e2e", exitCode: null, stepTimeouts: { e2e: { ms: 1740000, fromLedger: true } } }
  }).join("\n");
  assert.doesNotMatch(measured, /no baseline for this step/, "the ledger knew the step — the timeout was measured");
  // A single-step gate carries both notes too.
  const single = buildTaskFooter({
    write: true,
    stopReason: "finished",
    iterations: 3,
    gate: { passed: false, loops: 1, chain: [timedChain[1]], failedStep: "e2e", failedTimedOut: true, command: "npm run e2e", exitCode: null, stepTimeouts: { e2e: { ms: 120000, fromLedger: false } }, baseline: [{ name: "e2e", durationMs: 130000, passed: false }] }
  }).join("\n");
  assert.match(single, /no baseline for this step/);
  assert.match(single, /red before this run/);
});
