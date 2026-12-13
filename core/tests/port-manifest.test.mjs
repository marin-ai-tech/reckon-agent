// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.169.0 — Stage 1 of the port pipeline: the manifest is derived, not written (docs/port-pipeline-proposal.md
// §4.1). The second field campaign hand-built `migration-contract.json` over five runs and ~$1.0, and its verbs
// were wrong; the engine derives the same columns from the tree in a second, with no model, and writes them as
// one operator-owned file the port run and an independent review both read.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { buildPortManifest, writePortManifest, renderPortManifest, recordedPortPair, languagesPresent, MANIFEST_SCHEMA_VERSION, DEFAULT_MANIFEST_NAME } from "../scripts/lib/port-manifest.mjs";
import { writeMigrationMap, walkLanguageFiles } from "../scripts/lib/migration-map.mjs";
import { withTempWorkspace } from "./helpers.mjs";

function seed(cwd) {
  fs.mkdirSync(path.join(cwd, "src", "test"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "pkg", "app"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "FileClient.java"), [
    "package com.ddt.ecm;",
    "import com.ddt.ecm.dto.FolderDTO;",
    "import org.springframework.http.ResponseEntity;",
    "public class FileClient {",
    "  private static final String FILES_LIST_ZIP = \"/files/list\";",
    "  public byte[] getListZip(List<UUID> uuids, String jwt) {",
    "    return client.exchange(FILES_LIST_ZIP, HttpMethod.POST, HttpEntityUtils.create(uuids, jwt), byte[].class).getBody();",
    "  }",
    "  public FolderDTO folder(String id, String jwt) {",
    "    return client.exchange(format(\"/folder/%s\", id), HttpMethod.GET, HttpEntityUtils.create(jwt), FolderDTO.class).getBody();",
    "  }",
    "  public String describe(FolderDTO f) { return f.getUuid() + f.getName(); }",
    "  public ResponseEntity<String> raw(String id) { return null; }",
    "}",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(cwd, "src", "test", "FileClientTest.java"), "package com.ddt.ecm;\npublic class FileClientTest {\n  @Test\n  public void shouldListZip() { new FileClient().getListZip(null, \"j\"); }\n}\n", "utf8");
  fs.writeFileSync(path.join(cwd, "pkg", "app", "file.go"), [
    "package app",
    "",
    "import \"net/http\"",
    "",
    "type FolderDTO struct {",
    "\tUUID string",
    "\tName string",
    "}",
    "",
    "func GetListZip(uuids []string, jwt string) ([]byte, error) {",
    "\treq, _ := http.NewRequest(http.MethodGet, \"/files/zip\", nil)",
    "\treturn nil, nil",
    "}",
    "",
    "func Folder(id string, jwt string) (*FolderDTO, error) {",
    "\treq, _ := http.NewRequest(http.MethodGet, \"/folder/\"+id, nil)",
    "\treturn nil, nil",
    "}",
    "",
    "func ListArchivePath() string { return \"/files/list\" }",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(cwd, "pkg", "app", "file_test.go"), "package app\n\nimport \"testing\"\n\nfunc TestShouldListZip(t *testing.T) { _, _ = GetListZip(nil, \"j\") }\n", "utf8");
}

test("buildPortManifest: one derivation, every column the holds read — operations with their wire shape and parity, signature types with origin and used fields, tests with their calls, contract, deps — sorted, with a summary and the coverage line", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const m = buildPortManifest(cwd, { source: "java", target: "go", version: "3.169.0", now: new Date("2026-09-15T12:00:00Z") });
    assert.equal(m.schemaVersion, MANIFEST_SCHEMA_VERSION);
    assert.equal(m.generatedBy, "reckon-agent 3.169.0");
    assert.equal(m.generatedAt, "2026-09-15T12:00:00.000Z");
    // A04: Go test files are part of test coverage, not production surface. Both files remain discoverable.
    assert.deepEqual([m.source.lang, m.source.files, m.target.lang, m.target.files], ["java", 1, "go", 1]);
    assert.equal(walkLanguageFiles(cwd,"go",{includeTests:true}).length,2);
    // operations, sorted by id, each with the wire shape the source sends and how the counterpart compares
    assert.deepEqual(m.operations.map((o) => o.id), ["describe", "folder", "getListZip", "raw"]);
    const zip = m.operations.find((o) => o.id === "getListZip");
    assert.deepEqual([zip.status, zip.target, zip.file], ["ported", "GetListZip", "src/FileClient.java"]);
    assert.deepEqual(zip.wire, { verbs: ["POST"], paths: ["/files/list"], headers: [], keys: [] });
    assert.deepEqual(zip.wireParity, { met: 0, declared: 0, open: [{ kind: "verb", literal: "POST", note: "POST in the source, GET in the target" }, { kind: "path", literal: "/files/list", note: "the counterpart uses /files/zip" }] });
    const folder = m.operations.find((o) => o.id === "folder");
    assert.deepEqual(folder.wireParity, { met: 2, declared: 0, open: [] });
    assert.equal(m.operations.find((o) => o.id === "describe").status, "open", "no counterpart");
    // types: the domain DTO with the fields the source uses, the framework type abstained on
    const dto = m.types.find((t) => t.name === "FolderDTO");
    assert.deepEqual([dto.origin, dto.from, dto.status, dto.target, dto.usedFields], ["domain", "com.ddt.ecm.dto", "met", "FolderDTO", ["name", "uuid"]]);
    assert.equal(m.types.find((t) => t.name === "ResponseEntity").status, "unjudged");
    // tests: the source case with the operations it calls, matched by name and by what it exercises
    assert.deepEqual(m.tests.map((t) => [t.name, t.status, t.target]), [["shouldListZip", "met", "TestShouldListZip"]]);
    assert.equal(m.summary.tests.targetTotal,1,"excluding test files from production must not drop their test coverage");
    assert.ok(m.tests[0].calls.includes("getlistzip"));
    // contract per file (L3) is satisfied — the literal is in the tree — while the wire per operation (L7) is not
    assert.equal(m.contract.find((c) => c.literal === "/files/list").status, "met");
    assert.deepEqual(m.summary.wire, { total: 4, met: 2, declared: 0, open: 2, judgedOps: 2, abstainedOps: 0 });
    assert.deepEqual(m.summary.ops, { total: 4, ported: 2, declared: 0, open: 2 });
    assert.deepEqual(m.dependencies.map((d) => d.root), ["org.springframework"]);
    assert.equal(m.sources.schema, null);
    assert.match(m.coverageLine, /wire 2\/4 · 1 op\(s\) off the source's wire: getListZip/);
    // the same tree twice → the same file, timestamp aside
    const again = buildPortManifest(cwd, { source: "java", target: "go", version: "3.169.0", now: new Date("2026-09-15T12:00:00Z") });
    assert.deepEqual(again, m);
    // declarations read from a summary-shaped text close what they name
    const declared = buildPortManifest(cwd, { source: "java", target: "go", summaryText: 'PORT-MAP: getListZip."/files/list" -> "/files/zip"\nPORT-SKIP: getListZip.verb — the zip service is read-only\nPORT-SKIP: describe — a debug helper' });
    assert.deepEqual(declared.summary.wire, { total: 4, met: 2, declared: 2, open: 0, judgedOps: 2, abstainedOps: 0 });
    assert.equal(declared.operations.find((o) => o.id === "describe").status, "declared");
    assert.deepEqual(declared.declarations.skips.map((s) => s.name), ["describe", "getlistzip.verb"]);
  });
});

test("writePortManifest + renderPortManifest + recordedPortPair + languagesPresent", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    assert.deepEqual(languagesPresent(cwd), [{ lang: "java", files: 1 }, { lang: "go", files: 1 }]);
    assert.equal(recordedPortPair(cwd), null);
    const m = buildPortManifest(cwd, { source: "java", target: "go" });
    const file = writePortManifest(cwd, m);
    assert.equal(path.basename(file), DEFAULT_MANIFEST_NAME);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).schemaVersion, 1);
    const text = renderPortManifest(m);
    assert.match(text, /^Port manifest — java → go · 1 source file\(s\), \d+ lines · 1 target file\(s\)/);
    assert.match(text, /wire 2\/4 over 2 op\(s\) · 2 open/);
    assert.match(text, /wire getListZip -> GetListZip: verb POST \(POST in the source, GET in the target\); path "\/files\/list" \(the counterpart uses \/files\/zip\)/);
    assert.match(text, /open operations: describe, raw/);
    assert.match(text, /sources: none declared/);
    // a previous port run's map records the pair the command defaults to
    writeMigrationMap(cwd, { source: "java", target: "go", reconciled: { entries: [], ported: 0, skipped: 0, missing: [], hollow: [], types: { total: 0, notGated: 0 } } });
    assert.deepEqual(recordedPortPair(cwd), { source: "java", target: "go" });
  });
});

test("the companion: `port-manifest` writes the file and says so; without a pair it names the languages present and exits non-zero", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const companion = new URL("../scripts/reckon-companion.mjs", import.meta.url);
    const run = (args) => spawnSync(process.execPath, [companion.pathname.replace(/^\/([A-Za-z]:)/, "$1"), "port-manifest", "--cwd", cwd, ...args], { encoding: "utf8", timeout: 120_000 });
    const bare = run([]);
    assert.notEqual(bare.status, 0);
    assert.match(bare.stderr, /port-manifest needs --source <lang> and --target <lang>.*Languages with files in .*: java \(1\), go \(1\)/s);
    const ok = run(["--source", "java", "--target", "golang", "--json"]);
    assert.equal(ok.status, 0, ok.stderr);
    const out = JSON.parse(ok.stdout);
    assert.equal(out.file, DEFAULT_MANIFEST_NAME);
    assert.equal(out.target.lang, "go", "the alias is normalised");
    assert.ok(fs.existsSync(path.join(cwd, DEFAULT_MANIFEST_NAME)));
    const summary = run(["--dry-run"]);
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, /Port manifest — java → go/);
    assert.match(summary.stdout, /Dry run — nothing written/);
  });
});
