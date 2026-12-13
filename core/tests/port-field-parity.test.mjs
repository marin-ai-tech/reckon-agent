// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.155.0 — L2, THIN TYPES (docs/completeness-proposal.md §4).
//
// The survey's third finding: an oracle the model can see gets built to one level below where the oracle
// looks. v3.88.0 checked NAMES, and the field produced names over empty structs (FileInfoDTO — "after upload
// you cannot read the uuid"). v3.137.0 checked EMPTY, and the level below empty is three of twelve fields: a
// counterpart that is not empty and is not the type either. So the fields are compared by name, one by one,
// with the same token match that pairs operations, and a matched type keeping under half of the source's
// fields is held with the missing names listed.
//
// Both directions, as always: a type that keeps its fields under idiomatic casing is NOT thin; one that keeps
// under half IS; a PORT-SKIP / PORT-MAP with a dotted name closes a field; a one-field type is never thin
// (hollow or complete, nothing between); and the hold reaches the model through runAgent.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { typeShapes, mergeTypeShapes, fieldParity, reconcileMigrationMap, buildTargetIndex, publicSurface, parsePortDeclarations, THIN_FIELD_RATIO } from "../scripts/lib/migration-map.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// ── the shape reader now names the fields ─────────────────────────────────────────────────────────

test("typeShapes: Java fields and record components come back by NAME, not only by count", () => {
  const java = [
    "package p;",
    "public class FileInfoDTO {",
    "  private String uuid;",
    "  @JsonProperty(\"file_name\") private String fileName;",
    "  public static final int MAX = 3;",
    "  private List<String> tags;",
    "  public String getUuid() { return uuid; }",
    "}",
    "public record ZipEntry(String name, @NotNull long size, List<Tag> tags) {}",
    "public class Marker {}"
  ].join("\n");
  const shapes = typeShapes(java, "java");
  assert.deepEqual(shapes.get("FileInfoDTO").names, ["uuid", "fileName", "MAX", "tags"]);
  assert.equal(shapes.get("FileInfoDTO").fields, 4, "count and names agree");
  assert.deepEqual(shapes.get("ZipEntry").names, ["name", "size", "tags"], "a record's components, whatever annotations precede them");
  assert.deepEqual([shapes.get("Marker").fields, shapes.get("Marker").empty], [0, true]);
});

test("typeShapes: Go struct fields by name — single, comma-grouped, tagged; embedded fields do not count", () => {
  const go = [
    "package p",
    "type FileInfo struct {",
    "  sync.Mutex",
    "  UUID string `json:\"uuid\"`",
    "  FileName, Path string",
    "  // Size is bytes",
    "  Size int64",
    "}",
    "type Empty struct{}"
  ].join("\n");
  const shapes = typeShapes(go, "go");
  assert.deepEqual(shapes.get("FileInfo").names, ["UUID", "FileName", "Path", "Size"]);
  assert.equal(shapes.get("Empty").empty, true);
});

// ── the parity ──────────────────────────────────────────────────────────────────────────────────

const JAVA_DTO = [
  "package p;",
  "public class FileInfoDTO {",
  "  private String uuid;",
  "  private String fileName;",
  "  private long size;",
  "  private String owner;",
  "}"
].join("\n");

function parityFor(goText, summary = "") {
  const surface = publicSurface(JAVA_DTO, "java").map((s) => ({ ...s, file: "FileInfoDTO.java" }));
  const sourceShapes = mergeTypeShapes([JAVA_DTO], "java");
  const index = buildTargetIndex([goText], "go");
  const declarations = parsePortDeclarations(summary);
  const reconciled = reconcileMigrationMap(surface, index, declarations, { sourceShapes });
  return fieldParity(reconciled, sourceShapes, index.shapes, declarations);
}

test("fieldParity: idiomatic casing keeps a type whole — uuid/UUID, fileName/FileName are one field", () => {
  const p = parityFor("package p\ntype FileInfoDTO struct {\n  UUID string\n  FileName string\n  Size int64\n  Owner string\n}\n");
  assert.equal(p.pairs.length, 1);
  assert.deepEqual(p.pairs[0].fields.map((f) => f.status), ["met", "met", "met", "met"]);
  assert.deepEqual(p.thin, [], "a complete counterpart is never thin");
});

test("fieldParity: a counterpart keeping under half of the fields is THIN, and the missing ones are named", () => {
  const p = parityFor("package p\ntype FileInfoDTO struct {\n  UUID string\n}\n");
  assert.equal(p.thin.length, 1);
  assert.deepEqual(p.thin[0], { name: "FileInfoDTO", target: "FileInfoDTO", file: "FileInfoDTO.java", sourceFields: 4, closed: 1, missing: ["fileName", "size", "owner"] });
  // Exactly half is NOT thin: the threshold is strict, stated, and under-collects by design.
  const half = parityFor("package p\ntype FileInfoDTO struct {\n  UUID string\n  FileName string\n}\n");
  assert.deepEqual(half.thin, []);
  assert.equal(THIN_FIELD_RATIO, 0.5);
});

test("fieldParity: dotted declarations close a field — PORT-SKIP with a reason, PORT-MAP to a field that EXISTS", () => {
  const go = "package p\ntype FileInfoDTO struct {\n  UUID string\n  Name string\n}\n";
  // Without declarations: 1 of 4 → thin.
  assert.equal(parityFor(go).thin.length, 1);
  // A rename and two omissions, all named — 4 of 4 accounted for.
  const p = parityFor(go, "ported\nPORT-MAP: FileInfoDTO.fileName -> FileInfoDTO.Name\nPORT-SKIP: FileInfoDTO.size — not exposed by the API\nPORT-SKIP: FileInfoDTO.owner — dropped, no consumer");
  assert.deepEqual(p.thin, []);
  const by = Object.fromEntries(p.pairs[0].fields.map((f) => [f.name, f]));
  assert.deepEqual([by.fileName.status, by.fileName.target, by.fileName.via], ["declared", "Name", "PORT-MAP"]);
  assert.deepEqual([by.size.status, by.size.reason], ["declared", "not exposed by the API"]);
  // A PORT-MAP to a phantom field stays open — a mapping to nothing is not a port, same rule as symbols.
  const phantom = parityFor(go, "PORT-MAP: FileInfoDTO.fileName -> FileInfoDTO.Title");
  const f = phantom.pairs[0].fields.find((x) => x.name === "fileName");
  assert.equal(f.status, "open");
  assert.match(f.note, /not a field of FileInfoDTO/);
});

test("fieldParity: abstains where it cannot see — a hollow type belongs to the hollow hold, a one-field type is never thin", () => {
  // Hollow: the reconciliation marks it, and the parity leaves it alone rather than reporting it twice.
  const hollow = parityFor("package p\ntype FileInfoDTO struct{}\n");
  assert.deepEqual(hollow.pairs, []);
  // One field in the source, none matched: hollow-or-complete territory, so no thin finding.
  const oneField = "package p;\npublic class Tag { private String value; }";
  const surface = publicSurface(oneField, "java").map((s) => ({ ...s, file: "Tag.java" }));
  const sourceShapes = mergeTypeShapes([oneField], "java");
  const index = buildTargetIndex(["package p\ntype Tag struct {\n  Other string\n}\n"], "go");
  const reconciled = reconcileMigrationMap(surface, index, parsePortDeclarations(""), { sourceShapes });
  const p = fieldParity(reconciled, sourceShapes, index.shapes, parsePortDeclarations(""));
  assert.equal(p.pairs.length, 1);
  assert.deepEqual(p.thin, [], "one field is hollow or complete — never thin");
  // No shapes at all (a language the reader does not cover): nothing, not a guess.
  assert.deepEqual(fieldParity(reconciled, null, index.shapes), { pairs: [], thin: [] });
});

// ── through runAgent ────────────────────────────────────────────────────────────────────────────

function sse(calls) {
  return buildSseResponse([
    { choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }
  ]);
}
const finishCall = (summary) => ({ name: "finish", arguments: JSON.stringify({ summary }) });

async function drivePort(cwd, { brief, turns, maxIterations = 20 }) {
  const restore = [setEnv("RECKON_API_KEY", "sk-test"), setEnv("RECKON_BASE_URL", "https://api.example.com"), setEnv("RECKON_PLAN", "0")];
  let at = 0;
  const mock = installFetchMock(async () => sse(turns[Math.min(at++, turns.length - 1)]));
  const events = [];
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      methodId: "port",
      initialMessages: [{ role: "system", content: "s" }, { role: "user", content: brief }],
      anchorBrief: brief,
      model: "deepseek-v4-pro",
      write: true,
      maxIterations,
      onProgress: (e) => events.push(typeof e === "string" ? e : e?.message ?? "")
    });
    return { events, result };
  } finally {
    mock.restore();
    for (const undo of restore.reverse()) undo();
  }
}

// Two files, as Java requires — and as the extractor requires: it collects the PUBLIC surface only, so a
// package-private DTO in the same file would never be in the surface to be judged.
const JAVA_ALPHA = "package com.example.app;\npublic class Alpha {\n  public FileInfoDTO info(String who) { return null; }\n}\n";
const JAVA_DTO_FILE = "package com.example.app;\npublic class FileInfoDTO {\n  private String uuid;\n  private String fileName;\n  private long size;\n  private String owner;\n}\n";
function seedJava(cwd) {
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), JAVA_ALPHA, "utf8");
  fs.writeFileSync(path.join(cwd, "src", "FileInfoDTO.java"), JAVA_DTO_FILE, "utf8");
}
const BRIEF = "Port the Java client from Java to Go under pkg/app.";
const goWith = (fields) => ({
  name: "write_file",
  arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: `package app\n\ntype FileInfoDTO struct {\n${fields}}\n\nfunc Info(who string) *FileInfoDTO { return nil }\n` })
});

test("runAgent: `port-thin-type` — a counterpart with one of four fields is held, and the missing three are named", async () => {
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goWith("  UUID string\n")], [finishCall("ported")]] });
    const held = events.filter((m) => /^finish\(\) held — 1 ported type\(s\) carry under half/.test(m));
    assert.equal(held.length >= 1, true, `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.reliability.holdCounts["port-thin-type"] >= 1, true);
    assert.deepEqual(result.portMap.thin.map((t) => t.name), ["FileInfoDTO"]);
    assert.deepEqual(result.portMap.thin[0].missing, ["fileName", "size", "owner"]);
    // The ledger records the same finding as a fraction, with the type marked thin.
    assert.match(result.obligations.vector, /fields 1\/4/);
    assert.match(result.obligations.vector, /1 thin/);
  });
});

test("runAgent: the same port with the fields carried is not held, and the ledger says fields 4/4", async () => {
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const doc = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: "# app\n\nGo port of Alpha.\n" }) };
    const { events, result } = await drivePort(cwd, {
      brief: BRIEF,
      turns: [[goWith("  UUID string\n  FileName string\n  Size int64\n  Owner string\n"), doc], [finishCall("ported")]]
    });
    assert.ok(!events.some((m) => /carry under half/.test(m)), "a whole counterpart is never accused");
    assert.equal(result.reliability.holdCounts["port-thin-type"], undefined);
    assert.match(result.obligations.vector, /fields 4\/4/);
  });
});

test("runAgent: dotted declarations in the finish summary close the fields, and the operator's lift is the port's", async () => {
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const doc = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: "# app\n\nGo port. `owner`, `size` and `fileName` are not carried.\n" }) };
    const { events, result } = await drivePort(cwd, {
      brief: BRIEF,
      turns: [
        [goWith("  UUID string\n"), doc],
        [finishCall("ported\nPORT-SKIP: FileInfoDTO.fileName — not needed by callers\nPORT-SKIP: FileInfoDTO.size — same\nPORT-SKIP: FileInfoDTO.owner — same")]
      ]
    });
    assert.ok(!events.some((m) => /carry under half/.test(m)), "three declared fields make 4 of 4 accounted for");
    assert.match(result.obligations.vector, /fields 4\/4 \(3 declared\)/);
  });
  const restore = setEnv("RECKON_ALLOW_PARTIAL_PORT", "1");
  try {
    await withTempWorkspace(async (cwd) => {
      seedJava(cwd);
      const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goWith("  UUID string\n")], [finishCall("ported")]] });
      assert.ok(!events.some((m) => /carry under half/.test(m)), "lifted");
      // Lifted is not erased: the ledger still says what it saw.
      assert.match(result.obligations.vector, /fields 1\/4/);
    });
  } finally {
    restore();
  }
});
