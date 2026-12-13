// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA BLOCK 10 §12 + v3.22 follow-up): the tester's mirror-pair metric found the FIFTH
// half-migration case in seconds — Python CREW_PROTOTYPE carries 'Radio' as a DICT KEY, the Node
// prototype's unquoted property keys lack it, while RadioSystem queries 'Radio' on both sides. The
// v3.22.0 string-comparison half missed exactly this (keys were excluded; JS unquoted keys produced
// no strings at all) because the fixture was hand-written in a shape the real code never uses. Per
// the tester's proposal the comparison is rebuilt on TOP-LEVEL KEYS and the fixtures below are
// REAL-SHAPE excerpts (`'Name': lambda ov=None: …` vs `Name: (ov) => …`), not rewrites.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  buildStemIndex,
  findMirrorOnDisk,
  extractUpperLiteralSets,
  compareMirrorLiterals,
  scanMirrorAsymmetry
} from "../scripts/lib/mirror-scan.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const JS_PROTO = [
  "export const CREW_PROTOTYPE = {",
  "  CrewMember: (ov) => makeCrew({ role: 'engineer', room: 'bridge', ...ov }),",
  "  TilePosition: (ov) => tile(ov),",
  "  Name: (ov) => name(ov ?? 'drone1'),",
  "};",
  "export const SILICON_PROTOTYPE = {",
  "  Silicon: (ov) => silicon(ov),",
  "  TilePosition: (ov) => tile(ov),",
  "};"
].join("\n");

const PY_PROTO = [
  "CREW_PROTOTYPE = {",
  "    'CrewMember': lambda ov=None: comp.CrewMember(ov or {'id': 'c1', 'room': 'bridge', 'stress': 0}),",
  "    'TilePosition': lambda ov=None: comp.TilePosition(ov),",
  "    'Name': lambda ov=None: comp.Name(ov),",
  "    'Radio': lambda ov=None: comp.Radio(ov),",
  "}",
  "CLONING_POD_PROTOTYPE = {",
  "    'CloningPod': lambda ov=None: comp.CloningPod(ov),",
  "}"
].join("\n");

test("extractUpperLiteralSets: TOP-LEVEL KEYS only — quoted Python dict keys and unquoted JS property keys", () => {
  const js = extractUpperLiteralSets(JS_PROTO, "js");
  assert.deepEqual([...js.get("CREW_PROTOTYPE")].sort(), ["CrewMember", "Name", "TilePosition"]);
  assert.deepEqual([...js.get("SILICON_PROTOTYPE")].sort(), ["Silicon", "TilePosition"]);
  const py = extractUpperLiteralSets(PY_PROTO, "py");
  assert.deepEqual([...py.get("CREW_PROTOTYPE")].sort(), ["CrewMember", "Name", "Radio", "TilePosition"]);
  // values NEVER enter the sets: JS defaults ('engineer', 'bridge', 'drone1') and Python field names
  // inside lambdas ('id', 'room', 'stress') were exactly the v3.22.0 noise — all excluded now.
  for (const noise of ["engineer", "bridge", "drone1", "id", "room", "stress"]) {
    assert.ok(!js.get("CREW_PROTOTYPE").has(noise) && !py.get("CREW_PROTOTYPE").has(noise), noise);
  }
  // nested object keys sit at depth 2 — excluded
  assert.ok(!js.get("CREW_PROTOTYPE").has("role"));
  // a lowercase const is not a candidate; a single-line literal still yields its keys
  assert.equal(extractUpperLiteralSets("const crewProto = { A: 1 };", "js").size, 0);
  assert.deepEqual([...extractUpperLiteralSets("STATS = {'hp': 1, 'ap': 2}", "py").get("STATS")].sort(), ["ap", "hp"]);
});

test("compareMirrorLiterals: the literal Radio key diff + the SILICON/CLONING_POD one-side names", () => {
  const cmp = compareMirrorLiterals(extractUpperLiteralSets(JS_PROTO, "js"), extractUpperLiteralSets(PY_PROTO, "py"));
  const crew = cmp.fieldDiffs.find((d) => d.name === "CREW_PROTOTYPE");
  assert.ok(crew, "the shared prototype with a one-side component is flagged");
  assert.deepEqual(crew.onlyPy, ["Radio"], "the latent Radio component is named — the exact case v3.22.0 missed");
  assert.deepEqual(crew.onlyJs, []);
  assert.deepEqual(cmp.onlyJsNames, ["SILICON_PROTOTYPE"]);
  assert.deepEqual(cmp.onlyPyNames, ["CLONING_POD_PROTOTYPE"]);
});

test("compareMirrorLiterals: symmetric mirrors are silent — no per-run noise on prototype touches", () => {
  const js = extractUpperLiteralSets(
    "export const GENERATOR_PROTOTYPE = {\n  Generator: (ov) => gen({ fuel: 100, fireSeed: 7, ...ov }),\n};",
    "js"
  );
  const py = extractUpperLiteralSets(
    "GENERATOR_PROTOTYPE = {\n    'Generator': lambda ov=None: comp.Generator(ov or {'fuel': 100, 'fireSeed': 7}),\n}",
    "py"
  );
  const cmp = compareMirrorLiterals(js, py);
  assert.deepEqual(cmp.fieldDiffs, [], "identical key sets -> silent, whatever the values say");
  assert.deepEqual(cmp.onlyJsNames, []);
  assert.deepEqual(cmp.onlyPyNames, []);
});

test("scanMirrorAsymmetry: a changed Python file pairs with its UNTOUCHED on-disk JS mirror (the Radio case)", () => {
  return withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, "server", "ecs"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "server-py", "ecs"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "server", "ecs", "prototypes.mjs"), JS_PROTO, "utf8");
    fs.writeFileSync(path.join(cwd, "server-py", "ecs", "prototypes.py"), PY_PROTO, "utf8");
    // only the Python side changed this run — exactly the latent case the runtime oracle cannot see
    const hits = scanMirrorAsymmetry(cwd, ["server-py/ecs/prototypes.py"]);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].mirror, "server/ecs/prototypes.mjs");
    assert.deepEqual(hits[0].fieldDiffs[0].onlyPy, ["Radio"]);
    // test files and non-mirrored files never pair
    assert.deepEqual(scanMirrorAsymmetry(cwd, ["server-py/ecs/test_prototypes.py"]), []);
  });
});

// FEEDBACK (QA v3.23 — the scanner compared DEAD code with live): PEST_PROTOTYPE is declared TWICE in
// the real prototypes.py; the runtime's winner is the LAST declaration, the extractor read the FIRST —
// a false asymmetry on a symmetric pair. Last-wins is pinned with the literal two-declaration shape.
test("extractUpperLiteralSets: a duplicate declaration resolves to the LAST copy, like the runtime", () => {
  const py = [
    "PEST_PROTOTYPE = {",
    "    'Actor': lambda ov=None: comp.Actor(ov),",
    "    'InRoom': lambda ov=None: comp.InRoom(ov),",
    "    'PestAI': lambda ov=None: comp.PestAI(ov),",
    "}",
    "def spawn_pest(world):",
    "    pass",
    "PEST_PROTOTYPE = {",
    "    'Actor': lambda ov=None: comp.Actor(ov),",
    "    'InRoom': lambda ov=None: comp.InRoom(ov),",
    "    'PestAI': lambda ov=None: comp.PestAI(ov),",
    "    'TilePosition': lambda ov=None: comp.TilePosition(ov),",
    "}"
  ].join("\n");
  const keys = extractUpperLiteralSets(py, "py").get("PEST_PROTOTYPE");
  assert.deepEqual([...keys].sort(), ["Actor", "InRoom", "PestAI", "TilePosition"], "the import-time winner, not the dead copy");
  // the symmetric JS mirror therefore produces NO field diff
  const js = extractUpperLiteralSets(
    "export const PEST_PROTOTYPE = {\n  Actor: (ov) => a(ov),\n  InRoom: (ov) => r(ov),\n  PestAI: (ov) => p(ov),\n  TilePosition: (ov) => t(ov),\n};",
    "js"
  );
  const cmp = compareMirrorLiterals(js, extractUpperLiteralSets(py, "py"));
  assert.deepEqual(cmp.fieldDiffs, [], "no false asymmetry from the dead first declaration");
});

test("findMirrorOnDisk: ambiguous stems (two candidates) return null — precision first", () => {
  return withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, "a"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "b"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "a", "proto.mjs"), "", "utf8");
    fs.writeFileSync(path.join(cwd, "b", "proto.mjs"), "", "utf8");
    fs.writeFileSync(path.join(cwd, "proto.py"), "", "utf8");
    const idx = buildStemIndex(cwd);
    assert.equal(findMirrorOnDisk("proto.py", idx), null, "two JS candidates -> ambiguous -> null");
  });
});
