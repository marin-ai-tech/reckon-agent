// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectSpawnerExclusionGaps, occupancyRefs, stripCommentsAndStrings } from "../scripts/lib/occupancy-scan.mjs";

// FEEDBACK BQ2/BR2: a new spawner that avoids fewer occupied cells than the other spawners can place on
// top of a key/hazard. The real case (and every runtime pickup spawn) is an INLINE candidate-cell loop
// inside tick(), not a named spawn* function — so detection is by placement site (`id = {r,c}`), and
// the tests exercise the inline form, not a reshaped named function.

// Two inline spawners that exclude the full set, plus an inline shrink spawner that excludes only
// walls/snake/keys (the exact BR2 shape: an inline block with a `// Maybe spawn` comment).
const BEFORE =
  `let doubleScorePickup = null, runnerOrb = null;\n` +
  `function tick(){\n` +
  `  if (!doubleScorePickup) { for (let tries=0; tries<20; tries++){ const r=rnd(), c=rnd();\n` +
  `    if (walls[r][c]||snake.some(s=>s.r===r)||keys.has(c)||lastKeyPos||runnerOrb||phaseHazards.length||portalPairs.length) continue;\n` +
  `    doubleScorePickup={r,c}; break; } }\n` +
  `  if (!runnerOrb) { for (let tries=0; tries<20; tries++){ const r=rnd(), c=rnd();\n` +
  `    if (walls[r][c]||snake.some(s=>s.r===r)||keys.has(c)||lastKeyPos||phaseHazards.length||portalPairs.length||doubleScorePickup) continue;\n` +
  `    runnerOrb={r,c}; break; } }\n` +
  `}`;

const SHRINK_BLOCK = (guard) =>
  `\nlet shrinkPickup = null;\n` +
  `function maybeShrink(){\n` +
  `  // Maybe spawn a shrink pickup\n` +
  `  if (!shrinkPickup) { for (let tries=0; tries<20; tries++){ const r=rnd(), c=rnd();\n` +
  `    if (${guard}) continue;\n` +
  `    shrinkPickup={r,c}; break; } }\n` +
  `}`;

test("stripCommentsAndStrings / occupancyRefs: comments and strings don't become phantom refs (BR3)", () => {
  assert.equal(stripCommentsAndStrings("a /* x */ + 'str' + `t` // portalPairs").trim().replace(/\s+/g, " "), "a + +");
  // The pipeline strips first, then extracts refs — a name only in a comment must not survive.
  const refs = occupancyRefs(stripCommentsAndStrings("// portalPairs mentioned here\n let r=0; if (walls[r]) continue; mine={r,c};"));
  assert.ok(refs.has("walls") && !refs.has("portalPairs"), "a ref only mentioned in a comment is not counted (after strip)");
});

test("detectSpawnerExclusionGaps: flags an INLINE new spawner missing consensus exclusions (FEEDBACK BR2)", () => {
  const after = BEFORE + SHRINK_BLOCK("walls[r][c]||snake.some(s=>s.r===r)||keys.has(c)");
  const gaps = detectSpawnerExclusionGaps(BEFORE, after);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].spawner, "shrinkPickup");
  assert.ok(gaps[0].missing.includes("lastKeyPos") && gaps[0].missing.includes("phaseHazards") && gaps[0].missing.includes("portalPairs"));
});

test("detectSpawnerExclusionGaps: an inline spawner mirroring the full set is not flagged", () => {
  const after = BEFORE + SHRINK_BLOCK("walls[r][c]||snake.some(s=>s.r===r)||keys.has(c)||lastKeyPos||phaseHazards.length||portalPairs.length");
  assert.deepEqual(detectSpawnerExclusionGaps(BEFORE, after), []);
});

test("detectSpawnerExclusionGaps: particle/popup emitters with {x,y} are NOT spawners (FEEDBACK BS2)", () => {
  // The regression: {x,y} pixel literals of particles/popups were taken for cell placements, pulling
  // ~54 non-occupancy ids (score/combo/color/CELL_SIZE) into consensus → 59 false "missing" on real
  // game.js, even flagging the CORRECT spawner. Board cells use row/col only; x/y are pixels.
  const FX =
    `function combo(){ for(let i=0;i<20;i++){ particles.push({x:px+i, y:py, life:30, color:"#fff", vx:rnd()}); }\n` +
    `  if (c > COMBO_MAX) { popups.push({x:px, y:py, text:"COMBO!", color:gold, life:60}); } }\n`;
  const before = FX + BEFORE;
  // A correct new spawner mirroring the full set must NOT be flagged despite the surrounding effects.
  const afterCorrect = FX + BEFORE + SHRINK_BLOCK("walls[r][c]||snake.some(s=>s.r===r)||keys.has(c)||lastKeyPos||phaseHazards.length||portalPairs.length") + `\n  for(let i=0;i<10;i++) particles.push({x:1,y:2,color:"#0ff"});`;
  assert.deepEqual(detectSpawnerExclusionGaps(before, afterCorrect), [], "no false positives from effect emitters");
  // A genuinely-incomplete new spawner is still flagged, with ONLY real occupancy collections (no
  // score/combo/color noise).
  const afterGap = FX + BEFORE + SHRINK_BLOCK("walls[r][c]||snake.some(s=>s.r===r)||keys.has(c)");
  const gaps = detectSpawnerExclusionGaps(before, afterGap);
  assert.equal(gaps.length, 1);
  assert.ok(gaps[0].missing.every((id) => !["score", "combo", "color", "text", "life", "particles", "popups", "CELL_SIZE"].includes(id)), "no effect-emitter noise in the missing list");
  assert.ok(gaps[0].missing.includes("lastKeyPos"));
});

test("detectSpawnerExclusionGaps: non-spawner row/col writes in a big function body are not spawners (FEEDBACK BT2/BT3)", () => {
  // The shifted regression: `runPath.push({row,col})` (ghost-trail) and `lastKeyPos = {row,col}`
  // (checkpoint) sit directly in tick(), so the enclosing block is the whole function — they were
  // taken for spawners, pulling score/combo/etc. into consensus. And `phase:` literal keys were
  // counted as refs. Neither should happen.
  const before =
    `let doubleScorePickup=null, runnerOrb=null, phaseHazards=[];\n` +
    `function tick(){\n` +
    `  runPath.push({ row: nr, col: nc });\n` + // ghost-trail — NOT a spawner (function-body statement)
    `  if (collectedKey) lastKeyPos = { row: nr, col: nc };\n` + // checkpoint — NOT a spawner
    `  if(!doubleScorePickup){ for(let t=0;t<20;t++){ const row=rnd(),col=rnd(); if(walls[row][col]||snake.some(s=>s.row===row)||keys.has(col)||lastKeyPos||runnerOrb||phaseHazards.length||portalPairs.length) continue; doubleScorePickup={row,col}; break; } }\n` +
    `  if(!runnerOrb){ for(let t=0;t<20;t++){ const row=rnd(),col=rnd(); if(walls[row][col]||snake.some(s=>s.row===row)||keys.has(col)||lastKeyPos||phaseHazards.length||portalPairs.length||doubleScorePickup) continue; runnerOrb={row,col}; break; } }\n` +
    `  if(hz){ for(let t=0;t<20;t++){ const row=rnd(),col=rnd(); if(walls[row][col]||snake.some(s=>s.row===row)) continue; phaseHazards.push({ row, col, phase: curPhase }); break; } }\n` +
    `}`;
  const after = before + `\nlet shrinkPickup=null;\nfunction more(){ if(!shrinkPickup){ for(let t=0;t<20;t++){ const row=rnd(),col=rnd(); if(walls[row][col]||snake.some(s=>s.row===row)||keys.has(col)) continue; shrinkPickup={row,col}; break; } } }`;
  const gaps = detectSpawnerExclusionGaps(before, after);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].spawner, "shrinkPickup");
  // Real occupancy collections only — no function-body / property-key noise.
  for (const noise of ["runPath", "score", "combo", "phase", "nr", "nc", "curPhase", "collectedKey"]) {
    assert.ok(!gaps[0].missing.includes(noise), `missing should not include '${noise}'`);
  }
  assert.ok(gaps[0].missing.includes("lastKeyPos") && gaps[0].missing.includes("phaseHazards"));
});

test("detectSpawnerExclusionGaps: no new spawner / fewer than two spawners -> nothing", () => {
  assert.deepEqual(detectSpawnerExclusionGaps(BEFORE, BEFORE), []);
  assert.deepEqual(detectSpawnerExclusionGaps("", `function f(){ if(!p){ for(;;){ const r=0,c=0; if(walls)continue; p={r,c}; } } }`), []);
  assert.deepEqual(detectSpawnerExclusionGaps("", `function add(a,b){ return a+b; }`), []);
});
