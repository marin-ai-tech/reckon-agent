// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  collectExportedNames,
  collectInScopeNames,
  buildExportIndex,
  findUnresolvedImports,
  scanUnresolvedImports,
} from "../scripts/lib/import-scan.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// FEEDBACK (QA BLOCK 10 §3.6 — eight false positives in one message): the old strip pipeline removed
// strings BEFORE comments with newline-crossing quote regexes, so ONE apostrophe inside a comment
// inverted string/code parity for the rest of the file — every quoted ECS name (`world.query('CrewMember')`)
// then read as a bare identifier. The single-pass lexer is pinned against the literal shapes.
test("findUnresolvedImports: an apostrophe in a comment cannot invert string parity (the CrewMember case)", () => {
  const content = [
    "// Assign TilePosition to every CrewMember and Actor that lacks one — the artist's path",
    "const found = world.query('CrewMember');",
    "world.getComponent(e, 'CrewMember');",
    "const bin = { name: 'TrashBin' };",
    "const alarm = world.query('Fire');",
    "export function tick() { return found.length + bin.name.length + alarm.length; }"
  ].join("\n");
  const exportIndex = new Map([
    ["CrewMember", new Set(["ecs/components.mjs"])],
    ["TrashBin", new Set(["ecs/components.mjs"])],
    ["Fire", new Set(["ecs/components.mjs"])]
  ]);
  assert.deepEqual(
    findUnresolvedImports(content, "ecs/systems.mjs", exportIndex),
    [],
    "quoted ECS names and comment words are strings, never code references"
  );
});

test("findUnresolvedImports: the TRUE positive (bare Mutagen use, no import) still fires", () => {
  const content = "const m = Mutagen(5);\nexport function grow() { return m; }\n";
  const exportIndex = new Map([["Mutagen", new Set(["proto.mjs"])]]);
  const hits = findUnresolvedImports(content, "systems.mjs", exportIndex);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, "Mutagen");
});

// FEEDBACK FC2: catch a used-but-unimported cross-module symbol (ReferenceError at runtime that a green gate
// misses because no test exercised the path). The "exported by another file" gate keeps it high-precision.

test("collectExportedNames: decls + named/as/re-export lists", () => {
  const src = [
    "export const MAX_POTENCY = 9;",
    "export function makeThing() {}",
    "export class Mutagen {}",
    "export { Helper, raw as Renamed };",
    "export { Reexported } from './other.mjs';",
    "export default function unnamedDefault() {}",
  ].join("\n");
  const names = collectExportedNames(src);
  for (const n of ["MAX_POTENCY", "Mutagen", "Helper", "Renamed", "Reexported"]) {
    assert.ok(names.has(n), `exports ${n}`);
  }
});

test("collectInScopeNames: imports (default/named/as/namespace) + local decls", () => {
  const src = [
    "import Mutagen from './proto.mjs';",
    "import { A, b as Renamed } from './x.mjs';",
    "import * as NS from './y.mjs';",
    "const { Destructured, skip: Alias } = obj;",
    "function localFn() {}",
    "class LocalClass {}",
  ].join("\n");
  const names = collectInScopeNames(src);
  for (const n of ["Mutagen", "A", "Renamed", "NS", "Destructured", "Alias", "localFn", "LocalClass"]) {
    assert.ok(names.has(n), `in scope: ${n}`);
  }
});

test("findUnresolvedImports: flags an importable symbol exported elsewhere but not imported here", () => {
  const exportIndex = new Map([
    ["Mutagen", new Set(["entities.mjs"])],
    ["MAX_POTENCY", new Set(["constants.mjs"])],
  ]);
  // prototypes.mjs USES Mutagen but never imports it -> ReferenceError class
  const proto = "export const MUTAGEN_PROTOTYPE = { kind: Mutagen, potency: 1 };\n";
  const hits = findUnresolvedImports(proto, "prototypes.mjs", exportIndex);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].name, "Mutagen");
  assert.deepEqual(hits[0].exportedBy, ["entities.mjs"]);
});

test("findUnresolvedImports: no false positive when imported, declared, global, or .member access", () => {
  const exportIndex = new Map([
    ["Mutagen", new Set(["entities.mjs"])],
    ["MAX_POTENCY", new Set(["constants.mjs"])],
    ["Helper", new Set(["util.mjs"])],
  ]);
  const imported = "import { Mutagen } from './entities.mjs';\nconst x = Mutagen;\n";
  assert.equal(findUnresolvedImports(imported, "a.mjs", exportIndex).length, 0, "imported -> ok");

  const declared = "const MAX_POTENCY = 9;\nfunction f() { return MAX_POTENCY; }\n";
  assert.equal(findUnresolvedImports(declared, "b.mjs", exportIndex).length, 0, "declared locally -> ok");

  const member = "import { obj } from './o.mjs';\nconst y = obj.Mutagen;\nconst z = thing.MAX_POTENCY;\n";
  assert.equal(findUnresolvedImports(member, "c.mjs", exportIndex).length, 0, "member access -> ok");

  const inString = "const msg = 'Mutagen is great';\n// MAX_POTENCY in a comment\n";
  assert.equal(findUnresolvedImports(inString, "d.mjs", exportIndex).length, 0, "string/comment -> ok");

  const global = "const e = new Map();\nconst t = Math.max(1, 2);\n"; // Map/Math globals
  assert.equal(findUnresolvedImports(global, "e.mjs", exportIndex).length, 0, "globals -> ok");

  // exported by THIS file (so it's defined here) -> not flagged
  const selfExport = "export const Helper = () => 1;\nconst u = Helper();\n";
  assert.equal(findUnresolvedImports(selfExport, "util.mjs", exportIndex).length, 0, "self-exported -> ok");
});

test("FD3: namespace import + member access + object-literal keys are NOT flagged", () => {
  const exportIndex = new Map([
    ["Name", new Set(["ecs/components.mjs"])],
    ["Transform", new Set(["ecs/components.mjs"])],
    ["Power", new Set(["ecs/components.mjs"])],
  ]);
  // import * as Comp; uses Comp.Name(...) (member access) and builds { Name: ... } (object keys) — both legit.
  const sim = [
    "import * as Comp from './ecs/components.mjs';",
    "export function snapshot(eid) {",
    "  const n = Comp.Name(eid);",
    "  const t = Comp.Transform(eid);",
    "  return { Name: n, Transform: t, Power: Comp.Power(eid) };",
    "}",
  ].join("\n");
  assert.deepEqual(findUnresolvedImports(sim, "sim.mjs", exportIndex), [], "no FP on namespace/member/keys");

  // a shorthand reference { Name } (not a `key:`) IS a real use and stays flaggable
  const shorthand = "export const p = { Name };\n";
  assert.deepEqual(
    findUnresolvedImports(shorthand, "p.mjs", exportIndex).map((h) => h.name),
    ["Name"],
    "object shorthand is a real reference"
  );
});

test("FD3: `export` inside a string/comment does not pollute the index; comment mentions are not uses", () => {
  return withTempWorkspace((cwd) => {
    // a codegen template / doc example that contains `export class Widget` only inside a string + a comment
    fs.writeFileSync(
      path.join(cwd, "template.mjs"),
      ["export const TEMPLATE = `export class Widget {}`;", "// also: export function Gadget() {}"].join("\n"),
      "utf8"
    );
    const index = buildExportIndex(cwd);
    assert.ok(!index.has("Widget"), "string-literal export is not indexed");
    assert.ok(!index.has("Gadget"), "comment export is not indexed");

    // a real exporter elsewhere; a file that only MENTIONS the symbol in a comment must not be flagged
    const idx = new Map([["Widget", new Set(["real.mjs"])]]);
    const onlyComment = "// uses Widget somewhere\nexport const x = 1;\n";
    assert.deepEqual(findUnresolvedImports(onlyComment, "a.mjs", idx), [], "comment mention is not a use");
  });
});

test("buildExportIndex + scanUnresolvedImports: end-to-end on the FC2 scenario", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "entities.mjs"), "export class Mutagen {}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "constants.mjs"), "export const MAX_POTENCY = 9;\n", "utf8");
    // prototypes.mjs forgot to import Mutagen; systems.mjs forgot MAX_POTENCY
    const proto = "export const MUTAGEN_PROTOTYPE = { kind: Mutagen };\n";
    const systems = "export function update(p) { return Math.min(p, MAX_POTENCY); }\n";
    fs.writeFileSync(path.join(cwd, "prototypes.mjs"), proto, "utf8");
    fs.writeFileSync(path.join(cwd, "systems.mjs"), systems, "utf8");
    // node_modules is ignored by the walk
    fs.mkdirSync(path.join(cwd, "node_modules", "dep"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "node_modules", "dep", "i.mjs"), "export const Mutagen = 1;\n", "utf8");

    const index = buildExportIndex(cwd);
    assert.ok(index.get("Mutagen")?.has("entities.mjs"));
    assert.ok(!index.get("Mutagen")?.has("node_modules/dep/i.mjs"), "node_modules excluded");

    const hits = scanUnresolvedImports(
      [{ file: "prototypes.mjs", after: proto }, { file: "systems.mjs", after: systems }],
      index
    );
    const byName = Object.fromEntries(hits.map((h) => [h.name, h.file]));
    assert.equal(byName.Mutagen, "prototypes.mjs");
    assert.equal(byName.MAX_POTENCY, "systems.mjs");
  });
});
