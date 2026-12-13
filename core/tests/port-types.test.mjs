// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.167.0 — the field's ECM port run 1, read again. The run said DONE with `types 3/4` in its footer, and the
// reviewing agent found the DTOs "almost absent — FileInfoDTO three fields, the rest RawDTO / any". Measured on
// that tree: 53 types named by public signatures, 51 not declared in the source tree, every one dropped by L1 as
// "not a public type of the source — nothing to judge". Thirty-three were the domain's own DTOs from a sibling
// artifact. Four things this release closes, each generic:
//
//   F1  a referenced type the tree does not declare is judged by where it comes from — a sibling artifact's type
//       owes the target a typed counterpart (hold #28 `port-types`); a framework type is listed, never held
//   F2  a source test case with no counterpart by name is held whatever the target carries (port-tests-missing
//       stops being loud-case-only) — `tests 0/6` beside a Go tree of the model's own tests said DONE
//   F3  a brief part naming a port-source file is judged by the migration map, not by touch — the field's twelve
//       `SKIP: <java file> — read-only source oracle` lines stood in for a fact the engine already held
//   F4  a ported field the source's code reads and the target's never does is a ledger row and a footer count
//       (`SocketTimeout` was in the Go config; nothing applied it) — not held: reflection is a false accusation
//       this cannot rule out
//   F5  a Java dependency root is the reverse-domain prefix plus one segment, or the first segment alone —
//       `lombok.NonNull` and `lombok.RequiredArgsConstructor` were two dependencies in the field's ledger
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  packageRoot, typeOrigins, ownPackageRoots, classifyReferencedType, referencedTypeParity, buildTargetIndex, matchTargetType,
  matchTargetSymbol, parsePortDeclarations, sourceFileCoverage, unreadTargetFields, sourceDependencies, portCoverageLine, domainTypeUsage
} from "../scripts/lib/migration-map.mjs";
import { judgeBriefParts } from "../scripts/lib/methodology.mjs";
import { completenessVector, readObligations } from "../scripts/lib/obligations.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// ── F1: where a referenced type comes from ────────────────────────────────────────────────────────

const ALPHA_JAVA = [
  "package com.ddt.ecm;",
  "import com.ddt.ecm.dto.FolderDTO;",
  "import com.ddt.ecm.dto.DocumentDTO;",
  "import org.springframework.http.ResponseEntity;",
  "import lombok.NonNull;",
  "import lombok.RequiredArgsConstructor;",
  "public class Alpha {",
  "  public FolderDTO folder(String id) { return null; }",
  "  public DocumentDTO document(String id) { return null; }",
  "  public ResponseEntity<String> raw(String id) { return null; }",
  "  public Inner inner() { return null; }",
  "}"
].join("\n");

test("packageRoot: reverse-domain prefix plus one segment, or the first segment alone", () => {
  assert.equal(packageRoot("com.ddt.ecm.dto"), "com.ddt");
  assert.equal(packageRoot("org.springframework.http"), "org.springframework");
  assert.equal(packageRoot("lombok.NonNull"), "lombok");
  assert.equal(packageRoot("jakarta.validation.constraints"), "jakarta.validation");
  assert.equal(packageRoot("com"), "com");
  assert.equal(packageRoot(""), "");
});

test("typeOrigins + ownPackageRoots + classifyReferencedType: source, domain, framework, unknown", () => {
  const texts = [{ file: "src/Alpha.java", text: ALPHA_JAVA }];
  const origins = typeOrigins(texts, "java");
  assert.deepEqual([...origins], [["FolderDTO", "com.ddt.ecm.dto"], ["DocumentDTO", "com.ddt.ecm.dto"], ["ResponseEntity", "org.springframework.http"], ["NonNull", "lombok"], ["RequiredArgsConstructor", "lombok"]]);
  const ownRoots = ownPackageRoots(texts, "java");
  assert.deepEqual([...ownRoots], ["com.ddt"]);
  const declared = new Set(["Alpha"]);
  assert.deepEqual(classifyReferencedType("Alpha", { declared, origins, ownRoots }), { origin: "source", from: null });
  assert.deepEqual(classifyReferencedType("FolderDTO", { declared, origins, ownRoots }), { origin: "domain", from: "com.ddt.ecm.dto" });
  assert.deepEqual(classifyReferencedType("ResponseEntity", { declared, origins, ownRoots }), { origin: "framework", from: "org.springframework.http" });
  assert.deepEqual(classifyReferencedType("Inner", { declared, origins, ownRoots }), { origin: "unknown", from: null });
  // No reader for the language: nothing is imported, so every undeclared type is unknown — stated, not guessed.
  assert.equal(typeOrigins([{ file: "a.go", text: 'import "github.com/x/y"' }], "go").size, 0);
  assert.equal(ownPackageRoots(texts, "python").size, 0);
});

test("referencedTypeParity: a domain type is met by a typed counterpart, declared by PORT-MAP / PORT-SKIP, open otherwise — a framework type is listed, unjudged", () => {
  const texts = [{ file: "src/Alpha.java", text: ALPHA_JAVA }];
  const origins = typeOrigins(texts, "java");
  const ownRoots = ownPackageRoots(texts, "java");
  const reconciled = { entries: [{ name: "Alpha", kind: "type", status: "ported", target: "Alpha", file: "src/Alpha.java" }] };
  const referenced = ["FolderDTO", "DocumentDTO", "ResponseEntity", "Inner"];
  const judge = (goText, summary = "") =>
    referencedTypeParity(referenced, reconciled, { targetIndex: buildTargetIndex([goText], "go"), declarations: parsePortDeclarations(summary), origins, ownRoots });

  // The field's shape: the operations return `any`, no DTO type anywhere in the target. `Folder` the FUNCTION
  // carries the DTO's token (`dto` is noise) and is not a typed counterpart — the first draft matched it.
  const untyped = judge("package app\n\nfunc Folder(id string) any { return nil }\nfunc Document(id string) any { return nil }\n");
  assert.deepEqual(untyped.entries.map((e) => [e.name, e.origin, e.status]), [["FolderDTO", "domain", "open"], ["DocumentDTO", "domain", "open"], ["ResponseEntity", "framework", "unjudged"], ["Inner", "unknown", "unjudged"]]);
  assert.deepEqual([untyped.total, untyped.met, untyped.declared, untyped.open, untyped.framework, untyped.unknown], [2, 0, 0, 2, 1, 1]);
  assert.match(untyped.entries[0].note, /from com\.ddt\.ecm\.dto — a dependency of the source, not in the tree; no typed counterpart/);
  assert.match(untyped.entries[2].note, /framework type from org\.springframework/);

  // A typed counterpart by name is met; an EMPTY one is open, like a hollow source type.
  const typed = judge("package app\n\ntype FolderDTO struct {\n\tId string\n\tName string\n}\n\ntype DocumentDTO struct{}\n\nfunc Folder(id string) *FolderDTO { return nil }\n");
  assert.deepEqual(typed.entries.slice(0, 2).map((e) => [e.name, e.status, e.target]), [["FolderDTO", "met", "FolderDTO"], ["DocumentDTO", "open", "DocumentDTO"]]);
  assert.match(typed.entries[1].note, /counterpart DocumentDTO is an empty type/);

  // PORT-MAP to the type that stands in — verified to be a TYPE; a name that is only a function stays open.
  // PORT-SKIP with a reason.
  const declared = judge("package app\n\ntype FolderInfo struct {\n\tId string\n}\n\nfunc Folder(id string) *FolderInfo { return nil }\n", "PORT-MAP: FolderDTO -> FolderInfo\nPORT-SKIP: DocumentDTO — documents are out of scope for the Go client");
  assert.deepEqual(declared.entries.slice(0, 2).map((e) => [e.name, e.status, e.via, e.target ?? null]), [["FolderDTO", "declared", "PORT-MAP", "FolderInfo"], ["DocumentDTO", "declared", "PORT-SKIP", null]]);
  assert.equal(declared.entries[1].reason, "documents are out of scope for the Go client");
  const phantom = judge("package app\n\nfunc Folder(id string) any { return nil }\n", "PORT-MAP: FolderDTO -> Folder");
  assert.equal(phantom.entries[0].status, "open");
  assert.match(phantom.entries[0].note, /PORT-MAP names `Folder`, which is not a type in the target/);

  // The footer: a fraction, with the framework count beside it — and no `0/0` when only framework types are named.
  const line = portCoverageLine({ source: "java", target: "go", ported: 3, skipped: 0, missingCount: 0, referencedTypes: { total: 2, met: 0, declared: 0, open: 2, framework: 1, unknown: 1, missing: ["FolderDTO", "DocumentDTO"] } });
  assert.match(line, /signature types 0\/2 \(1 framework, not judged\) · 2 with no typed counterpart: FolderDTO, DocumentDTO/);
  const onlyFramework = portCoverageLine({ source: "java", target: "go", ported: 3, skipped: 0, missingCount: 0, referencedTypes: { total: 0, met: 0, declared: 0, open: 0, framework: 2, unknown: 0, missing: [] } });
  assert.match(onlyFramework, /2 framework type\(s\) in signatures, not judged/);
  assert.doesNotMatch(onlyFramework, /0\/0/);
});

test("matchTargetType: a type obligation is met by a TYPE — a TypeScript interface, type alias or enum counts; a function carrying the name does not", () => {
  const ts = buildTargetIndex([
    "export interface FolderDTO { id: string }\nexport type Handle = string;\nexport enum Mode { A }\nexport abstract class Base {}\nexport type { Other } from \"./other\";\nexport function document() {}\n"
  ], "typescript");
  assert.deepEqual([...ts.kinds], [["FolderDTO", "type"], ["Handle", "type"], ["Mode", "type"], ["Base", "type"], ["document", "export"]]);
  assert.equal(matchTargetType("FolderDTO", ts), "FolderDTO");
  assert.equal(matchTargetType("DocumentDTO", ts), null, "`document` is a function");
  assert.equal(matchTargetSymbol("DocumentDTO", ts), "document", "…which the OPERATION matcher still resolves, as before");
  const go = buildTargetIndex(["package app\n\ntype RawDTO map[string]any\n\nfunc Folder(id string) RawDTO { return nil }\n"], "go");
  assert.equal(matchTargetType("FolderDTO", go), null);
  assert.equal(matchTargetType("RawDTO", go), "RawDTO", "an alias is a type — a PORT-MAP to it is a declaration the ledger shows");
});

// ── v3.168.0: the shape of a domain type, as the source uses it ───────────────────────────────────
// Run 1 of the second campaign satisfied `port-types` with structs of one to four fields (`PermissionSharing`
// with only `id`): a domain type has no declaration for the thin check to read. It has a use.

test("domainTypeUsage: the getters, setters, builder fields, field reads and method references the source applies to a type", () => {
  const texts = [{ file: "src/Alpha.java", text: [
    "package com.ddt.ecm;",
    "public class Alpha {",
    "  public String describe(FolderDTO folder, QuotaDTO quota) {",
    "    if (folder.getUuid() == null) return folder.getName() + folder.getSize();",
    "    folder.setOwner(\"me\");",
    "    return folder.createdAt + quota.getLimit();",
    "  }",
    "  public FolderDTO make() { return FolderDTO.builder().name(\"x\").parentUuid(null).build(); }",
    "  public List<String> names(List<FolderDTO> all) { return all.stream().map(FolderDTO::getName).toList(); }",
    "}"
  ].join("\n") }];
  const usage = domainTypeUsage(texts, "java", ["FolderDTO", "QuotaDTO", "Unused"]);
  assert.deepEqual([...usage.get("FolderDTO")].sort(), ["createdAt", "name", "owner", "parentUuid", "size", "uuid"]);
  assert.deepEqual([...usage.get("QuotaDTO")], ["limit"]);
  assert.equal(usage.has("Unused"), false);
  assert.equal(domainTypeUsage(texts, "go", ["FolderDTO"]).size, 0, "no reader — no guess");
});

test("referencedTypeParity: a domain counterpart missing most of the fields the source uses is open (thin), one carrying them is met, a dotted declaration closes a field", () => {
  const texts = [{ file: "src/Alpha.java", text: "package com.ddt.ecm;\nimport com.ddt.ecm.dto.FolderDTO;\npublic class Alpha {\n  public FolderDTO folder(String id) { return null; }\n  public String show(FolderDTO f) { return f.getUuid() + f.getName() + f.getSize() + f.getOwner(); }\n}\n" }];
  const origins = typeOrigins(texts, "java");
  const ownRoots = ownPackageRoots(texts, "java");
  const usage = domainTypeUsage(texts, "java", ["FolderDTO"]);
  const reconciled = { entries: [{ name: "Alpha", kind: "type", status: "ported", target: "Alpha", file: "src/Alpha.java" }] };
  const judge = (goText, summary = "") =>
    referencedTypeParity(["FolderDTO"], reconciled, { targetIndex: buildTargetIndex([goText], "go"), declarations: parsePortDeclarations(summary), origins, ownRoots, usage }).entries[0];
  const thin = judge("package app\n\ntype FolderDTO struct {\n\tName string\n}\n");
  assert.equal(thin.status, "open");
  assert.equal(thin.note, "counterpart FolderDTO carries 1 of the 4 field(s) the source reads or writes on FolderDTO (missing: uuid, size, owner)");
  const full = judge("package app\n\ntype FolderDTO struct {\n\tUUID string\n\tName string\n\tSize int64\n\tOwner string\n}\n");
  assert.deepEqual([full.status, full.usage.missing], ["met", []]);
  const half = judge("package app\n\ntype FolderDTO struct {\n\tUUID string\n\tName string\n}\n");
  assert.equal(half.status, "met", "two of four is not under half");
  assert.deepEqual(half.usage.missing, ["size", "owner"]);
  const declared = judge("package app\n\ntype FolderDTO struct {\n\tName string\n\tBytes int64\n}\n", "PORT-SKIP: FolderDTO.uuid — the Go client keys folders by path\nPORT-MAP: FolderDTO.size -> FolderDTO.Bytes");
  assert.equal(declared.status, "met");
  assert.deepEqual([declared.usage.closed, declared.usage.missing], [3, ["owner"]]);
});

// ── F5: dependency roots ──────────────────────────────────────────────────────────────────────────

test("sourceDependencies: `lombok.NonNull` and `lombok.RequiredArgsConstructor` are ONE dependency, and the reverse-domain roots are unchanged", () => {
  const deps = sourceDependencies([{ file: "src/Alpha.java", text: ALPHA_JAVA }], "java");
  assert.deepEqual(deps.map((d) => d.root), ["org.springframework", "lombok"]);
});

// ── F3: a brief part naming a source file ─────────────────────────────────────────────────────────

test("sourceFileCoverage: per source file, the gated symbols with a counterpart or a declaration, and the missing ones by name", () => {
  const cov = sourceFileCoverage({ entries: [
    { name: "folder", kind: "method", status: "ported", file: "src/Alpha.java" },
    { name: "document", kind: "method", status: "missing", file: "src/Alpha.java" },
    { name: "raw", kind: "method", status: "skipped", file: "src/Alpha.java" },
    { name: "Alpha", kind: "type", status: "not-gated", file: "src/Alpha.java" },
    { name: "ClientConfig", kind: "type", status: "ported", file: "src/ClientConfig.java" },
    { name: "Marker", kind: "type", status: "not-gated", file: "src/Marker.java" }
  ] });
  assert.deepEqual(cov.get("src/Alpha.java"), { total: 3, covered: 2, missing: ["document"], types: { total: 0, covered: 0 } });
  assert.deepEqual(cov.get("src/ClientConfig.java"), { total: 0, covered: 0, missing: [], types: { total: 1, covered: 1 } });
  assert.deepEqual(cov.get("src/Marker.java"), { total: 0, covered: 0, missing: [], types: { total: 0, covered: 0 } });
  // A not-gated type a public signature names is gated (port-types holds on it): counted, not covered.
  const gated = sourceFileCoverage({ entries: [{ name: "Marker", kind: "type", status: "not-gated", file: "src/Marker.java" }] }, { referencedTypes: { entries: [{ name: "Marker", origin: "source", status: "open" }] } });
  assert.deepEqual(gated.get("src/Marker.java"), { total: 0, covered: 0, missing: [], types: { total: 1, covered: 0 } });
});

test("judgeBriefParts: a part naming a port-source file is judged by the map — met with the count, open naming the missing symbols, never by touch", () => {
  const sourceCoverage = new Map([
    ["src/main/java/com/ddt/ecm/Alpha.java", { total: 3, covered: 3, missing: [], types: { total: 0, covered: 0 } }],
    ["src/main/java/com/ddt/ecm/Beta.java", { total: 4, covered: 2, missing: ["upload", "download"], types: { total: 0, covered: 0 } }],
    ["src/main/java/com/ddt/ecm/ClientConfig.java", { total: 0, covered: 0, missing: [], types: { total: 1, covered: 1 } }],
    ["src/main/java/com/ddt/ecm/Marker.java", { total: 0, covered: 0, missing: [], types: { total: 0, covered: 0 } }]
  ]);
  const parts = [
    "Read Alpha.java in full before generating",
    "Port src/main/java/com/ddt/ecm/Beta.java to pkg/app/beta.go",
    "Read ClientConfig.java in full before generating",
    "Read Marker.java in full before generating",
    "Update the README with the port's layout"
  ];
  // The run touched none of the source files — a port never does — and Beta.java's part is open BY THE MAP
  // even though the run touched the TARGET file the part also names (touch evidence does not override the
  // map's verdict; calibration found the first fixture never exercised that).
  const rows = judgeBriefParts(parts, { touchedFiles: ["pkg/app/beta.go", "README.md"], diffText: "", skips: new Map(), sourceCoverage });
  assert.deepEqual(rows.map((r) => r.status), ["met", "open", "met", "unjudged", "met"]);
  assert.equal(rows[0].evidence, "3/3 public symbol(s) of src/main/java/com/ddt/ecm/Alpha.java have a counterpart or a declaration");
  assert.equal(rows[1].note, "2 of 4 public symbol(s) of src/main/java/com/ddt/ecm/Beta.java are neither ported nor declared: upload, download");
  assert.equal(rows[2].evidence, "1/1 type(s) of src/main/java/com/ddt/ecm/ClientConfig.java have a counterpart or a declaration");
  assert.match(rows[3].note, /declares nothing the port gates/);
  assert.equal(rows[4].evidence, "touched readme.md");
  // Without a map (not a port), the same parts are judged by touch as before.
  const plain = judgeBriefParts(parts.slice(0, 1), { touchedFiles: ["src/main/java/com/ddt/ecm/Alpha.java"] });
  assert.equal(plain[0].status, "met");
  assert.equal(judgeBriefParts(parts.slice(0, 1), { touchedFiles: [] })[0].status, "open");
  // A SKIP still covers an open-by-map part: a declaration is the operator's channel, read back in the ledger.
  const skipped = judgeBriefParts(parts.slice(1, 2), { touchedFiles: [], skips: new Map([["beta.java", "upload/download move to the streaming client"]]), sourceCoverage });
  assert.deepEqual([skipped[0].status, skipped[0].reason], ["declared", "upload/download move to the streaming client"]);
});

// ── F4: a ported field nobody reads ───────────────────────────────────────────────────────────────

test("unreadTargetFields: a field the source reads and the target never does — not a DTO field the source only declares, not a tagged one, not a read one", () => {
  const sourceTexts = [
    { file: "src/ClientConfig.java", text: "package com.ddt.ecm;\npublic class ClientConfig {\n  private int socketTimeout = 30;\n  private int retries = 3;\n  private String baseUrl;\n  public int getSocketTimeout() { return socketTimeout; }\n  public String getBaseUrl() { return baseUrl; }\n}\n" },
    { file: "src/FileInfoDTO.java", text: "package com.ddt.ecm;\npublic class FileInfoDTO {\n  private String uuid;\n  private String name;\n}\n" },
    { file: "src/Alpha.java", text: "package com.ddt.ecm;\npublic class Alpha {\n  public String connect(ClientConfig c) { return c.getBaseUrl() + c.getSocketTimeout(); }\n}\n" }
  ];
  const parity = { pairs: [
    { name: "ClientConfig", target: "ClientConfig", file: "src/ClientConfig.java", fields: [
      { name: "socketTimeout", status: "met", target: "SocketTimeout" },
      { name: "retries", status: "met", target: "Retries" },
      { name: "baseUrl", status: "met", target: "BaseUrl" }
    ] },
    { name: "FileInfoDTO", target: "FileInfoDTO", file: "src/FileInfoDTO.java", fields: [
      { name: "uuid", status: "met", target: "Uuid" },
      { name: "name", status: "open", target: null }
    ] }
  ] };
  const targetTexts = [
    "package app\n\ntype ClientConfig struct {\n\tSocketTimeout int\n\tRetries int\n\tBaseUrl string\n}\n\ntype FileInfoDTO struct {\n\tUuid string\n}\n\nfunc Connect(c ClientConfig) string { return c.BaseUrl }\n"
  ];
  const unread = unreadTargetFields(parity, { sourceTexts, sourceLang: "java", targetTexts, targetLang: "go" });
  // socketTimeout: the source applies it (`getSocketTimeout()` in Alpha, `return socketTimeout` in its class), the
  // Go tree declares it and never reads it. retries: the source never reads it either — no behaviour to owe.
  // uuid: a DTO field the source only declares — the codec's, not this check's (the first draft accused it).
  assert.deepEqual(unread, [{ type: "ClientConfig", target: "ClientConfig", field: "socketTimeout", targetField: "SocketTimeout", file: "src/ClientConfig.java" }]);
  // An assignment is not a read; a wire tag is a read by the codec; a read anywhere in the tree closes it.
  const assigned = ["package app\n\ntype ClientConfig struct {\n\tSocketTimeout int\n\tRetries int\n\tBaseUrl string\n}\n\nfunc New() *ClientConfig { c := &ClientConfig{}\n\tc.SocketTimeout = 30\n\treturn c }\nfunc Connect(c ClientConfig) string { return c.BaseUrl }\n"];
  assert.equal(unreadTargetFields(parity, { sourceTexts, sourceLang: "java", targetTexts: assigned, targetLang: "go" }).length, 1, "`c.SocketTimeout = 30` is a write");
  const tagged = ["package app\n\ntype ClientConfig struct {\n\tSocketTimeout int `json:\"socket_timeout\"`\n\tRetries int\n\tBaseUrl string\n}\n\nfunc Connect(c ClientConfig) string { return c.BaseUrl }\n"];
  assert.equal(unreadTargetFields(parity, { sourceTexts, sourceLang: "java", targetTexts: tagged, targetLang: "go" }).length, 0, "a tagged field is read by the codec");
  const read = [targetTexts[0], "package app\n\nimport \"time\"\n\nfunc dial(c ClientConfig) time.Duration { return time.Duration(c.SocketTimeout) * time.Second }\n"];
  assert.equal(unreadTargetFields(parity, { sourceTexts, sourceLang: "java", targetTexts: read, targetLang: "go" }).length, 0, "read in another file of the tree");
  // No reader for the pair: abstain.
  assert.deepEqual(unreadTargetFields(parity, { sourceTexts, sourceLang: "java", targetTexts, targetLang: "python" }), []);
});

test("completenessVector: an unread field is open with the reason counted in the cell", () => {
  const rows = [
    { kind: "port-field", id: "ClientConfig.socketTimeout", status: "open", note: "unread: the source reads ClientConfig.socketTimeout; nothing in the go tree reads ClientConfig.SocketTimeout" },
    { kind: "port-field", id: "ClientConfig.baseUrl", status: "met" },
    { kind: "port-field", id: "ClientConfig.retries", status: "open" }
  ];
  assert.equal(completenessVector(rows), "fields 1/3 (1 unread)");
});

// ── through runAgent ──────────────────────────────────────────────────────────────────────────────

function sse(calls) {
  return buildSseResponse([{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }]);
}
const finishCall = (summary) => ({ name: "finish", arguments: JSON.stringify({ summary }) });
const write = (p, content) => ({ name: "write_file", arguments: JSON.stringify({ path: p, content }) });

async function drivePort(cwd, { brief, turns, maxIterations = 20 }) {
  const restore = [setEnv("RECKON_API_KEY", "sk-test"), setEnv("RECKON_BASE_URL", "https://api.example.com"), setEnv("RECKON_PLAN", "0")];
  let at = 0;
  const bodies = [];
  const mock = installFetchMock(async (url, init) => {
    bodies.push(String(init?.body ?? ""));
    return sse(turns[Math.min(at++, turns.length - 1)]);
  });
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
    return { events, result, bodies };
  } finally {
    mock.restore();
    for (const undo of restore.reverse()) undo();
  }
}

/** The refusal MESSAGE that carries the marker — not a request body, which also carries the brief. */
function refusalIn(bodies, marker) {
  return bodies
    .flatMap((b) => {
      try {
        return JSON.parse(b).messages ?? [];
      } catch {
        return [];
      }
    })
    .map((m) => String(m?.content ?? ""))
    .find((c) => c.includes(marker));
}

const BRIEF = "Port the Java client from Java to Go under pkg/app.";
const GO_DOC = write("pkg/app/README.md", "# app\n\nGo port of the ECM client.\n");

function seedDomainSource(cwd) {
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), [
    "package com.ddt.ecm;",
    "import com.ddt.ecm.dto.FolderDTO;",
    "import org.springframework.http.ResponseEntity;",
    "public class Alpha {",
    "  public FolderDTO folder(String id) { return null; }",
    "  public ResponseEntity<String> raw(String id) { return null; }",
    "}",
    ""
  ].join("\n"), "utf8");
}

test("runAgent: `port-types` — a sibling artifact's DTO ported as `any` is held, named under its package; a framework type is not", async () => {
  await withTempWorkspace(async (cwd) => {
    seedDomainSource(cwd);
    const goFile = write("pkg/app/alpha.go", "package app\n\nfunc Folder(id string) any { return nil }\nfunc Raw(id string) string { return \"\" }\n");
    const { events, result, bodies } = await drivePort(cwd, { brief: BRIEF, turns: [[goFile, GO_DOC], [finishCall("ported")]], maxIterations: 10 });
    // Said up front, with the count, so the model plans the DTOs and not `any`.
    assert.ok(events.some((m) => /^Port mode: 2 public java operation\(s\).*1 type\(s\) are named by public signatures \(1 declared outside this tree, in the domain's own packages\) — each needs a TYPED go counterpart/.test(m)), `saw ${JSON.stringify(events.filter((m) => m.startsWith("Port mode:")))}`);
    const held = events.filter((m) => /^finish\(\) held — 1 type\(s\) named by the source's public signatures have no typed counterpart and no declaration/.test(m));
    assert.equal(held.length >= 1, true, `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.reliability.holdCounts["port-types"] >= 1, true);
    assert.equal(result.finished, false);
    const refusal = refusalIn(bodies, "no typed go counterpart");
    assert.ok(refusal, "the refusal reached the model");
    assert.ok(refusal.includes("from com.ddt.ecm.dto (a dependency of the source, not in the tree): FolderDTO"), refusal);
    assert.ok(!refusal.includes("ResponseEntity"), "the framework type is not in the refusal");
    assert.ok(refusal.includes("PORT-MAP: <Type> -> <TargetType>") && refusal.includes("RECKON_ALLOW_PARTIAL_PORT=1"));
    // The ledger and the footer: the DTO BLOCKED (v3.170.0 — declared nowhere in the tree, no `sources` in a
    // manifest: the shape is the operator's to supply), the framework type listed and abstained on (the second
    // unjudged row is `Alpha` itself — a source type no signature names, "renamed wholesale — not gated", as before).
    assert.match(result.obligations.vector, /types 0\/1 \(2 unjudged, 1 blocked\)/);
    const ledger = readObligations(cwd);
    const types = new Map(ledger.entries.filter((e) => e.kind === "port-type").map((t) => [t.id, t]));
    assert.deepEqual([...types.keys()].sort(), ["Alpha", "FolderDTO", "ResponseEntity"]);
    assert.equal(types.get("FolderDTO").status, "blocked");
    assert.match(types.get("FolderDTO").note, /^blocked: FolderDTO is declared nowhere in the tree \(from com\.ddt\.ecm\.dto\)/);
    assert.equal(types.get("ResponseEntity").status, "unjudged");
    assert.match(types.get("ResponseEntity").note, /framework type from org\.springframework/);
    assert.deepEqual(result.portMap.referencedTypes, { total: 1, met: 0, declared: 0, open: 1, framework: 1, unknown: 0, missing: ["FolderDTO"] });
    assert.match(portCoverageLine(result.portMap), /signature types 0\/1 \(1 framework, not judged\) · 1 with no typed counterpart: FolderDTO/);
    // A PORT-MAP to a name that is not a type stays open, and the refusal says so beside the name.
    const phantom = await drivePort(cwd, { brief: BRIEF, turns: [[finishCall("ported\nPORT-MAP: FolderDTO -> Folder")]], maxIterations: 8 });
    const again = refusalIn(phantom.bodies, "no typed go counterpart");
    assert.ok(again && again.includes("FolderDTO (PORT-MAP names `Folder`, which is not a type in the target)"), again);
  });
});

test("runAgent: a typed counterpart by name is met and the run finishes; a PORT-MAP to the type that stands in is declared; the lift is RECKON_ALLOW_PARTIAL_PORT", async () => {
  await withTempWorkspace(async (cwd) => {
    seedDomainSource(cwd);
    const goFile = write("pkg/app/alpha.go", "package app\n\ntype FolderDTO struct {\n\tId string\n\tName string\n}\n\nfunc Folder(id string) *FolderDTO { return nil }\nfunc Raw(id string) string { return \"\" }\n");
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goFile, GO_DOC], [finishCall("ported")]] });
    assert.ok(!events.some((m) => /^finish\(\) held —.*typed counterpart/.test(m)), "typed → not held");
    assert.equal(result.finished, true);
    assert.match(result.obligations.vector, /types 1\/1 \(2 unjudged\)/);
    assert.equal(readObligations(cwd).entries.find((e) => e.kind === "port-type" && e.id === "FolderDTO").evidence, "typed counterpart FolderDTO");
  });
  await withTempWorkspace(async (cwd) => {
    seedDomainSource(cwd);
    const goFile = write("pkg/app/alpha.go", "package app\n\ntype FolderInfo struct {\n\tId string\n}\n\nfunc Folder(id string) *FolderInfo { return nil }\nfunc Raw(id string) string { return \"\" }\n");
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goFile, GO_DOC], [finishCall("ported\nPORT-MAP: FolderDTO -> FolderInfo")]] });
    assert.ok(!events.some((m) => /^finish\(\) held —.*typed counterpart/.test(m)), "declared → not held");
    assert.equal(result.finished, true);
    assert.match(result.obligations.vector, /types 1\/1 \(1 declared, 2 unjudged\)/);
  });
  const restore = setEnv("RECKON_ALLOW_PARTIAL_PORT", "1");
  try {
    await withTempWorkspace(async (cwd) => {
      seedDomainSource(cwd);
      const goFile = write("pkg/app/alpha.go", "package app\n\nfunc Folder(id string) any { return nil }\nfunc Raw(id string) string { return \"\" }\n");
      const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[goFile, GO_DOC], [finishCall("ported")]] });
      assert.ok(!events.some((m) => /^finish\(\) held —.*typed counterpart/.test(m)), "lifted");
      assert.equal(result.finished, true);
      assert.match(result.obligations.vector, /types 0\/1 \(2 unjudged, 1 blocked\)/, "lifted is not erased");
    });
  } finally {
    restore();
  }
});

// v3.168.0 (field, run 1 of the second campaign): `port-types` was satisfied by structs of one field. The
// counterpart is judged against the fields the source uses on the type; a thin one is held with the names.
test("runAgent: a domain DTO counterpart carrying one of the four fields the source uses is HELD as thin; one carrying them finishes", async () => {
  const seed = (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), [
      "package com.ddt.ecm;",
      "import com.ddt.ecm.dto.FolderDTO;",
      "public class Alpha {",
      "  public FolderDTO folder(String id) { return null; }",
      "  public String show(FolderDTO f) { return f.getUuid() + f.getName() + f.getSize() + f.getOwner(); }",
      "}",
      ""
    ].join("\n"), "utf8");
  };
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const thin = write("pkg/app/alpha.go", "package app\n\ntype FolderDTO struct {\n\tName string\n}\n\nfunc Folder(id string) *FolderDTO { return nil }\nfunc Show(f FolderDTO) string { return f.Name }\n");
    const { events, result, bodies } = await drivePort(cwd, { brief: BRIEF, turns: [[thin, GO_DOC], [finishCall("ported")]], maxIterations: 10 });
    assert.ok(events.some((m) => /^finish\(\) held — 1 type\(s\) named by the source's public signatures have no typed counterpart/.test(m)), `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.finished, false);
    const refusal = refusalIn(bodies, "no typed go counterpart");
    assert.ok(refusal.includes("FolderDTO (counterpart FolderDTO carries 1 of the 4 field(s) the source reads or writes on FolderDTO (missing: uuid, size, owner))"), refusal);
    assert.equal(readObligations(cwd).entries.find((e) => e.kind === "port-type" && e.id === "FolderDTO").status, "open");
  });
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const full = write("pkg/app/alpha.go", "package app\n\ntype FolderDTO struct {\n\tUUID string\n\tName string\n\tSize int64\n\tOwner string\n}\n\nfunc Folder(id string) *FolderDTO { return nil }\nfunc Show(f FolderDTO) string { return f.Name }\n");
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[full, GO_DOC], [finishCall("ported")]] });
    assert.ok(!events.some((m) => /^finish\(\) held —.*typed counterpart/.test(m)));
    assert.equal(result.finished, true);
    assert.match(result.obligations.vector, /types 1\/1/);
  });
});

function seedConfigSource(cwd) {
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "ClientConfig.java"), "package com.ddt.ecm;\npublic class ClientConfig {\n  public int socketTimeout = 30;\n  public String baseUrl;\n}\n", "utf8");
  fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), "package com.ddt.ecm;\npublic class Alpha {\n  public String connect(ClientConfig config) { return config.baseUrl + config.socketTimeout; }\n}\n", "utf8");
}
const MULTI_BRIEF = [
  "Port the Java client from Java to Go under pkg/app.",
  "1. Read src/Alpha.java in full and port its public methods.",
  "2. Read src/ClientConfig.java in full and port the configuration type."
].join("\n");

test("runAgent: brief parts naming the SOURCE files are judged by the map — met with the count, no SKIP asked for; an unread ported field is a ledger row and a footer count, not a hold", async () => {
  await withTempWorkspace(async (cwd) => {
    seedConfigSource(cwd);
    const goFile = write("pkg/app/alpha.go", "package app\n\ntype ClientConfig struct {\n\tSocketTimeout int\n\tBaseUrl string\n}\n\nfunc Connect(config ClientConfig) string { return config.BaseUrl }\n");
    const { events, result } = await drivePort(cwd, { brief: MULTI_BRIEF, turns: [[goFile, GO_DOC], [finishCall("Delivered both parts: Alpha.connect → Connect, ClientConfig → ClientConfig.")]] });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], undefined, "a source file is never touched by a port, and is not asked to be");
    assert.ok(!events.some((m) => /^finish\(\) held —.*(?:never reads|unread)/.test(m)), "the unread field is not a hold");
    assert.equal(result.finished, true);
    const ledger = readObligations(cwd);
    const brief = ledger.entries.filter((e) => e.kind === "brief-part");
    assert.deepEqual(brief.map((e) => e.status), ["met", "met"]);
    assert.equal(brief[0].evidence, "1/1 public symbol(s) of src/Alpha.java have a counterpart or a declaration");
    assert.equal(brief[1].evidence, "1/1 type(s) of src/ClientConfig.java have a counterpart or a declaration");
    // F4: `socketTimeout` is read by the source (`config.socketTimeout`) and by nothing in the Go tree.
    const field = ledger.entries.find((e) => e.kind === "port-field" && e.id === "ClientConfig.socketTimeout");
    assert.equal(field.status, "open");
    assert.equal(field.note, "unread: the source reads ClientConfig.socketTimeout; nothing in the go tree reads ClientConfig.SocketTimeout");
    assert.equal(ledger.entries.find((e) => e.kind === "port-field" && e.id === "ClientConfig.baseUrl").status, "met");
    assert.match(result.obligations.vector, /brief 2\/2 .*fields 1\/2 \(1 unread\)/);
    assert.deepEqual(result.portMap.unreadFields, { total: 1, names: ["ClientConfig.SocketTimeout"] });
    assert.match(portCoverageLine(result.portMap), /1 ported field\(s\) the target never reads: ClientConfig\.SocketTimeout/);
  });
  // The other direction: the type is not ported. `port-types` holds it first (ClientConfig is named by
  // connect's signature), and the brief judge at the end of the run says which part is open BY THE MAP.
  await withTempWorkspace(async (cwd) => {
    seedConfigSource(cwd);
    const goFile = write("pkg/app/alpha.go", "package app\n\nfunc Connect(config map[string]any) string { return \"\" }\n");
    const { result } = await drivePort(cwd, { brief: MULTI_BRIEF, turns: [[goFile, GO_DOC], [finishCall("Delivered both parts.")]], maxIterations: 10 });
    assert.equal(result.finished, false);
    assert.equal(result.reliability.holdCounts["port-types"] >= 1, true);
    const brief = readObligations(cwd).entries.filter((e) => e.kind === "brief-part");
    assert.deepEqual(brief.map((e) => e.status), ["met", "open"]);
    assert.equal(brief[1].note, "1 of 1 type(s) of src/ClientConfig.java have no counterpart");
  });
});
