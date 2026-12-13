// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.158.0 — L3, THE CONTRACT LAYER AS OBLIGATIONS (docs/completeness-proposal.md §4).
//
// The team-lead's defects on the field port were contract defects: a path, a header, a query key in Java and
// absent in Go. The engine has read the source's contract literals since v3.88.0 — and reported them as an
// ADVISORY, "precision is bounded, so it informs and never blocks". As obligations with a declaration channel a
// false positive costs one quoted line, which is the bargain PORT-SKIP already made for symbols. And the loudest
// wire-contract class joins the extractor: the JSON field names a caller sees on the wire, which a wholesale
// type rename does not excuse.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { wireFieldNames, contractLiterals, contractParity, parsePortDeclarations, recordedDeclarations, portCoverageLine, PORT_LANGUAGES } from "../scripts/lib/migration-map.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// ── the wire names ────────────────────────────────────────────────────────────────────────────────

test("wireFieldNames: the annotation forms, one per language, and nothing from a language without one", () => {
  const rows = [
    ["java", '@JsonProperty("file_name") private String fileName;\n@JsonProperty(value = "size_bytes", required = true) long size;\n@SerializedName("owner_id") String owner;', ["file_name", "size_bytes", "owner_id"]],
    ["kotlin", '@JsonProperty("file_name") val fileName: String,\n@SerialName("size_bytes") val size: Long', ["file_name", "size_bytes"]],
    ["go", 'FileName string `json:"file_name,omitempty"`\nSize int64 `json:"size_bytes"`\nInternal string `json:"-"`', ["file_name", "size_bytes"]],
    ["rust", '#[serde(rename = "file_name")]\npub file_name: String,\n#[serde(default, rename = "size_bytes")]\npub size: u64,', ["file_name", "size_bytes"]],
    ["csharp", '[JsonPropertyName("file_name")] public string FileName { get; set; }\n[JsonProperty("size_bytes")] public long Size;', ["file_name", "size_bytes"]],
    ["python", 'file_name: str = Field(alias="file_name")', []],
    ["typescript", "fileName: string; // json: file_name", []]
  ];
  for (const [lang, text, want] of rows) assert.deepEqual(wireFieldNames(text, lang), want, lang);
  for (const lang of Object.keys(PORT_LANGUAGES)) assert.ok(Array.isArray(wireFieldNames("", lang)), lang);
  // Through contractLiterals when a language is given; the pre-v3.158.0 call shape still reads only literals.
  const java = 'u("/files/%s"); @JsonProperty("file_name") String fileName;';
  assert.deepEqual([...contractLiterals(java, "java")].sort(), ["/files/%s", "file_name"]);
  assert.deepEqual([...contractLiterals(java)], ["/files/%s"]);
});

// ── the declarations, quoted ──────────────────────────────────────────────────────────────────────

test("parsePortDeclarations: a QUOTED name declares a literal; the bare form still declares a symbol", () => {
  const d = parsePortDeclarations([
    'PORT-SKIP: "/v1/legacy" — the v1 API is not part of the port',
    'PORT-MAP: "/v1/items" -> "/v2/items"',
    "PORT-SKIP: legacyGreet — deprecated",
    "PORT-MAP: FileInfoDTO.uuid -> FileInfo.ID",
    'PORT-SKIP: "X-Request-Id" — the target uses the transport\'s own id'
  ].join("\n"));
  assert.equal(d.skips.get("/v1/legacy"), "the v1 API is not part of the port");
  assert.equal(d.maps.get("/v1/items"), "/v2/items");
  assert.equal(d.skips.get("legacygreet"), "deprecated");
  assert.equal(d.maps.get("fileinfodto.uuid"), "FileInfo.ID");
  assert.equal(d.skips.get("x-request-id"), "the target uses the transport's own id");
});

// ── the parity ──────────────────────────────────────────────────────────────────────────────────

const SOURCE = [{ file: "FileClient.java", text: 'u("/files/%s/zip"); h("ETag"); x("/quotas"); @JsonProperty("file_name") String fileName; @JsonProperty("owner_id") String owner;' }];

test("contractParity: met by presence (segments for placeholders), declared by a quoted line, open otherwise — and a phantom PORT-MAP stays open", () => {
  const target = ['url := fmt.Sprintf("/files/%s/zip", id)', 'req.Header.Set("ETag", tag)', 'FileName string `json:"file_name"`'];
  const none = contractParity(SOURCE, target, parsePortDeclarations(""), { lang: "java" });
  assert.deepEqual(none.entries.map((e) => [e.literal, e.status]), [["/files/%s/zip", "met"], ["ETag", "met"], ["/quotas", "open"], ["file_name", "met"], ["owner_id", "open"]]);
  assert.deepEqual([none.total, none.met, none.declared, none.open], [5, 3, 0, 2]);
  const declared = contractParity(SOURCE, target, parsePortDeclarations('PORT-SKIP: "/quotas" — quotas are a separate service\nPORT-MAP: "owner_id" -> "file_name"'), { lang: "java" });
  const by = Object.fromEntries(declared.entries.map((e) => [e.literal, e]));
  assert.deepEqual([by["/quotas"].status, by["/quotas"].via, by["/quotas"].reason], ["declared", "PORT-SKIP", "quotas are a separate service"]);
  assert.deepEqual([by.owner_id.status, by.owner_id.via, by.owner_id.target], ["declared", "PORT-MAP", "file_name"]);
  const phantom = contractParity(SOURCE, target, parsePortDeclarations('PORT-MAP: "owner_id" -> "owner_ref"'), { lang: "java" });
  const p = phantom.entries.find((e) => e.literal === "owner_id");
  assert.equal(p.status, "open");
  assert.match(p.note, /not in the target/);
  assert.deepEqual(contractParity([], target).entries, []);
});

test("the map records contract declarations, and a resume reads them back like a symbol's", () => {
  const map = {
    source: "java", target: "go",
    entries: [{ name: "legacyGreet", status: "skipped", reason: "deprecated" }],
    contract: [
      { literal: "/quotas", file: "F.java", status: "declared", via: "PORT-SKIP", reason: "separate service" },
      { literal: "owner_id", file: "F.java", status: "declared", via: "PORT-MAP", target: "file_name" },
      { literal: "/files/%s", file: "F.java", status: "met" }
    ]
  };
  const d = recordedDeclarations(map, { source: "java", target: "go" });
  assert.equal(d.skips.get("legacygreet"), "deprecated");
  assert.equal(d.skips.get("/quotas"), "separate service");
  assert.equal(d.maps.get("owner_id"), "file_name");
  assert.equal(d.skips.has("/files/%s"), false, "a met literal declares nothing");
});

test("portCoverageLine: the contract layer is a fraction beside the operations, not an advisory count", () => {
  const line = portCoverageLine({ source: "java", target: "go", ported: 20, skipped: 0, missingCount: 0, contract: { total: 11, met: 8, declared: 1, open: 2 } });
  assert.match(line, /Port coverage: 20\/20 ported · contract 9\/11 \(1 declared\) · 2 unmatched · java → go/);
  assert.doesNotMatch(portCoverageLine({ source: "java", target: "go", ported: 1, skipped: 0, missingCount: 0, contract: { total: 0, met: 0, declared: 0, open: 0 } }), /contract/, "no literals, no cell");
});

// ── through runAgent ────────────────────────────────────────────────────────────────────────────

function sse(calls) {
  return buildSseResponse([{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }]);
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

const BRIEF = "Port the Java client from Java to Go under pkg/app.";
// Two path segments, a header, and a WIRE NAME — the annotation is what makes the language pass-through
// observable: without `lang`, `file_name` is never read and the fixture would pin one literal fewer.
const JAVA = 'package com.example.app;\npublic class Alpha {\n  @JsonProperty("file_name") private String fileName;\n  public String fetch(String id) { return http.get("/files/" + id + "/zip", "ETag"); }\n}\n';
function seed(cwd) {
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), JAVA, "utf8");
}
const goWith = (body, tag = "") => ({
  name: "write_file",
  arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: `package app\n\ntype Alpha struct {\n  FileName string${tag}\n}\n\nfunc Fetch(id string) string { ${body} }\n` })
});
const TAGGED = ' `json:"file_name"`';
const DOC = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: "# app\n\nGo port of Alpha.\n" }) };

test("runAgent: `port-contract` — a path and a header in the source and nowhere in the Go tree are held, both named", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goWith('return get("/items/" + id)'), DOC], [finishCall("ported")]] });
    // Four literals: two path segments, a header and a wire name — the first draft of this fixture counted two,
    // and the engine's own count corrected it. A Go struct with the same field and NO tag writes `FileName` on
    // the wire, which is the contract break the wire name exists to catch.
    const held = events.filter((m) => /^finish\(\) held — 4 contract literal\(s\)/.test(m));
    assert.equal(held.length >= 1, true, `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.reliability.holdCounts["port-contract"] >= 1, true);
    assert.deepEqual(result.portMap.literalsMissing, ["/files/", "/zip", "ETag", "file_name"]);
    assert.match(result.obligations.vector, /contract 0\/4/);
  });
});

test("runAgent: the literals carried over are not held; a quoted PORT-SKIP closes one; the lift is the port's", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goWith('return get("/files/" + id + "/zip", "ETag")', TAGGED), DOC], [finishCall("ported")]] });
    assert.ok(!events.some((m) => /contract literal\(s\) of the source are nowhere/.test(m)), "carried over → not held");
    assert.match(result.obligations.vector, /contract 4\/4/);
  });
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { events, result } = await drivePort(cwd, {
      brief: BRIEF,
      turns: [[goWith('return get("/files/" + id + "/zip")', TAGGED), DOC], [finishCall('ported\nPORT-SKIP: "ETag" — the Go client relies on the transport cache')]]
    });
    assert.ok(!events.some((m) => /contract literal\(s\) of the source are nowhere/.test(m)), "a quoted declaration closes the header");
    assert.match(result.obligations.vector, /contract 4\/4 \(1 declared\)/);
    const map = JSON.parse(fs.readFileSync(path.join(cwd, ".reckon", "migration-map.json"), "utf8"));
    assert.deepEqual(map.contract.find((c) => c.literal === "ETag"), { literal: "ETag", file: "src/Alpha.java", status: "declared", via: "PORT-SKIP", reason: "the Go client relies on the transport cache" });
  });
  const restore = setEnv("RECKON_ALLOW_PARTIAL_PORT", "1");
  try {
    await withTempWorkspace(async (cwd) => {
      seed(cwd);
      const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goWith('return get("/items/" + id)'), DOC], [finishCall("ported")]] });
      assert.ok(!events.some((m) => /contract literal\(s\) of the source are nowhere/.test(m)), "lifted");
      assert.match(result.obligations.vector, /contract 0\/4/, "lifted is not erased");
    });
  } finally {
    restore();
  }
});
