// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.159.0 — L1, L5 and L6 in its zero-runtime form (docs/completeness-proposal.md §4), all three FOOTER LINES
// and ledger rows, none a hold — the operator's order.
//
//   L1  a type named in the SIGNATURE of a ported operation is the shape of the call, not a wholesale rename;
//       one with no counterpart is `open` in the ledger and named in the coverage line.
//   L5  nothing mechanical maps `com.fasterxml.jackson` to `encoding/json`, so the source's third-party roots
//       are listed and the model's quoted PORT-MAP / PORT-SKIP declarations are read; the rest is undeclared.
//   L6  the golden fixtures under the source's test resources are sample payloads — contract material — and
//       each is an obligation a target test consumes. The cassette form (the source client's recorded traffic
//       replayed against the target) needs the source's runtime and stays with the operator.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  signatureTypeRefs, referencedTypeParity, sourceDependencies, dependencyParity, listFixtureFiles, fixtureParity,
  parsePortDeclarations, portCoverageLine
} from "../scripts/lib/migration-map.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// ── L1 ────────────────────────────────────────────────────────────────────────────────────────────

test("signatureTypeRefs: the project types a public signature names — not the JDK's, not qualified ones, not generics' letters", () => {
  const java = [
    "public class Client {",
    "  public FileInfoDTO info(String id, ZipOptions opts) { return null; }",
    "  public List<ZipEntry> entries(java.util.Map<String, Filter> f, Optional<Long> max) { return null; }",
    "  public <T> T decode(Class<T> cls) { return null; }",
    "  public com.example.legacy.LegacyHandle old() { return null; }",
    "  private Secret hidden() { return null; }",
    "}"
  ].join("\n");
  // `LegacyHandle` is fully qualified and skipped by the lookbehind — under-collect, stated: a qualified
  // reference is rare in a facade and the alternative counts `java.util.List` as a project type.
  assert.deepEqual(signatureTypeRefs(java, "java").sort(), ["FileInfoDTO", "Filter", "ZipEntry", "ZipOptions"]);
  const go = "func (c *Client) Info(ctx context.Context, id string) (*FileInfo, error) { return nil, nil }\nfunc List(opts ListOptions) []Entry { return nil }\nfunc hidden(x Secret) {}";
  assert.deepEqual(signatureTypeRefs(go, "go").sort(), ["Entry", "FileInfo", "ListOptions"]);
  assert.deepEqual(signatureTypeRefs("def f(x: Thing): ...", "python"), [], "no reader, no guess");
});

test("referencedTypeParity: source types met/declared/open from the reconciliation; a type nobody declares or imports is listed, unjudged", () => {
  const reconciled = { entries: [
    { name: "FileInfoDTO", kind: "type", status: "ported", target: "FileInfo", file: "A.java" },
    { name: "ZipOptions", kind: "type", status: "ported", target: "Options", via: "PORT-MAP", file: "A.java" },
    { name: "Filter", kind: "type", status: "skipped", reason: "folded into ListOptions", file: "A.java" },
    { name: "ZipEntry", kind: "type", status: "not-gated", file: "Z.java" },
    { name: "info", kind: "method", status: "ported", target: "Info", file: "A.java" }
  ] };
  const p = referencedTypeParity(["FileInfoDTO", "ZipOptions", "Filter", "ZipEntry", "Inner"], reconciled);
  // v3.167.0: `Inner` used to be dropped in silence ("not a public type of the source — nothing to judge"); it
  // is listed as unjudged with the reason, outside the fraction.
  assert.deepEqual(p.entries.map((e) => [e.name, e.status, e.origin]), [["FileInfoDTO", "met", "source"], ["ZipOptions", "declared", "source"], ["Filter", "declared", "source"], ["ZipEntry", "open", "source"], ["Inner", "unjudged", "unknown"]]);
  assert.deepEqual([p.total, p.met, p.declared, p.open, p.framework, p.unknown], [4, 1, 2, 1, 0, 1]);
  const line = portCoverageLine({ source: "java", target: "go", ported: 3, skipped: 0, missingCount: 0, referencedTypes: { total: 4, met: 1, declared: 2, open: 1, framework: 0, missing: ["ZipEntry"] } });
  assert.match(line, /signature types 3\/4 \(2 declared\) · 1 with no typed counterpart: ZipEntry/);
});

// ── L5 ────────────────────────────────────────────────────────────────────────────────────────────

test("sourceDependencies: third-party roots only — not the JDK, not the source's own packages; Go by module path", () => {
  const texts = [
    { file: "A.java", text: "package com.example.app;\nimport java.util.List;\nimport com.fasterxml.jackson.databind.ObjectMapper;\nimport com.example.app.util.Ids;\nimport org.apache.http.HttpClient;\nimport static org.junit.Assert.assertTrue;" },
    { file: "B.java", text: "package com.example.other;\nimport com.fasterxml.jackson.core.JsonParser;\nimport javax.inject.Inject;" }
  ];
  assert.deepEqual(sourceDependencies(texts, "java").map((d) => d.root), ["com.fasterxml", "org.apache", "org.junit"]);
  const go = [{ file: "a.go", text: 'import (\n\t"fmt"\n\t"github.com/pkg/errors"\n\t"github.com/ddt/ecm-rest-client/pkg/ecm"\n\t"golang.org/x/net/context"\n)' }];
  assert.deepEqual(sourceDependencies(go, "go", { goModule: "github.com/ddt/ecm-rest-client" }).map((d) => d.root), ["github.com/pkg/errors", "golang.org/x/net"]);
  assert.deepEqual(sourceDependencies(texts, "python"), []);
});

test("dependencyParity: declared by a quoted PORT-MAP or PORT-SKIP, undeclared otherwise", () => {
  const deps = [{ root: "com.fasterxml", file: "A.java" }, { root: "org.apache", file: "A.java" }, { root: "org.junit", file: "A.java" }];
  const p = dependencyParity(deps, parsePortDeclarations('PORT-MAP: "com.fasterxml" -> "encoding/json"\nPORT-SKIP: "org.junit" — Go has testing'));
  assert.deepEqual(p.entries.map((e) => [e.root, e.status, e.via ?? null]), [["com.fasterxml", "declared", "PORT-MAP"], ["org.apache", "open", null], ["org.junit", "declared", "PORT-SKIP"]]);
  assert.deepEqual([p.total, p.declared, p.open], [3, 2, 1]);
});

// ── L6 ────────────────────────────────────────────────────────────────────────────────────────────

test("listFixtureFiles + fixtureParity: the source's golden fixtures, consumed by a target test or carried, declared, or open", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src", "test", "resources"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "src", "main", "java"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "test", "resources", "file-info.json"), "{}", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "test", "resources", "zip-listing.xml"), "<x/>", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "test", "resources", "legacy.csv"), "a,b", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "main", "java", "Client.java"), "public class Client {}", "utf8");
    fs.writeFileSync(path.join(cwd, "notes.json"), "{}", "utf8");
    const fixtures = listFixtureFiles(cwd, { run: () => ({ status: 1 }) });
    assert.deepEqual(fixtures.sort(), ["src/test/resources/file-info.json", "src/test/resources/legacy.csv", "src/test/resources/zip-listing.xml"], "a data file outside a fixture directory is not a fixture");
    const p = fixtureParity(fixtures, {
      targetTestTexts: ['data, _ := os.ReadFile("testdata/file-info.json")'],
      targetFiles: ["pkg/ecm/testdata/zip-listing.xml"]
    }, parsePortDeclarations('PORT-SKIP: "legacy.csv" — the CSV export is not ported'));
    assert.deepEqual(p.entries.map((e) => [e.fixture, e.status]), [["file-info.json", "met"], ["legacy.csv", "declared"], ["zip-listing.xml", "met"]]);
    assert.deepEqual([p.total, p.met, p.declared, p.open], [3, 2, 1, 0]);
    assert.equal(fixtureParity(fixtures, {}).open, 3);
  });
});

// ── through runAgent: the three land in the ledger and the coverage line, and nothing is held ─────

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

// v3.167.0: L1 was a footer line by the operator's order, and the field showed a footer line does not stop a
// DONE — the ECM port's run 1 finished with `types 3/4` while 33 DTOs its signatures named were ported as `any`.
// The referenced type with no counterpart is HELD now (`port-types`, lifted by RECKON_ALLOW_PARTIAL_PORT like
// its siblings); the dependency and the fixture stay footer lines. Both directions, in one test.
test("runAgent: a referenced type with no counterpart is HELD; an undeclared dependency and an unconsumed fixture are RECORDED, not held", async () => {
  const seed = (cwd) => {
    fs.mkdirSync(path.join(cwd, "src", "test", "resources"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), "package com.example.app;\nimport com.fasterxml.jackson.databind.ObjectMapper;\npublic class Alpha {\n  public ZipEntry entry(String id) { return null; }\n}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "ZipEntry.java"), "package com.example.app;\npublic class ZipEntry {\n  private String name;\n  private long size;\n}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "test", "resources", "entry.json"), "{}", "utf8");
  };
  const goFile = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\nfunc Entry(id string) string { return id }\n" }) };
  const doc = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: "# app\n\nGo port of Alpha.\n" }) };
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { events, result } = await drivePort(cwd, { brief: "Port the Java client from Java to Go under pkg/app.", turns: [[goFile, doc], [finishCall("ported")]], maxIterations: 6 });
    assert.ok(events.some((m) => /^finish\(\) held — 1 type\(s\) named by the source's public signatures have no typed counterpart/.test(m)), `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.reliability.holdCounts["port-types"] >= 1, true);
    assert.ok(!events.some((m) => /^finish\(\) held —.*(?:dependenc|fixture)/i.test(m)), "L5 and L6 are footer lines, not holds");
    assert.match(result.obligations.vector, /types 0\/1/, "ZipEntry, named by Alpha.entry's signature and absent, is open rather than unjudged");
    assert.match(result.obligations.vector, /deps 0\/1/);
    assert.match(result.obligations.vector, /fixtures 0\/1/);
    assert.deepEqual(result.portMap.referencedTypes, { total: 1, met: 0, declared: 0, open: 1, framework: 0, unknown: 0, missing: ["ZipEntry"] });
    assert.deepEqual(result.portMap.deps.undeclared, ["com.fasterxml"]);
    assert.equal(result.portMap.fixtures.open, 1);
    assert.match(portCoverageLine(result.portMap), /signature types 0\/1 · 1 with no typed counterpart: ZipEntry/);
  });
  // The lift: the run finishes, and the record still says what is missing.
  const restore = setEnv("RECKON_ALLOW_PARTIAL_PORT", "1");
  try {
    await withTempWorkspace(async (cwd) => {
      seed(cwd);
      const { events, result } = await drivePort(cwd, { brief: "Port the Java client from Java to Go under pkg/app.", turns: [[goFile, doc], [finishCall("ported")]] });
      assert.ok(!events.some((m) => /^finish\(\) held —.*typed counterpart/.test(m)), "lifted");
      assert.equal(result.finished, true);
      assert.match(result.obligations.vector, /types 0\/1/, "lifted is not erased");
    });
  } finally {
    restore();
  }
});

test("runAgent: declarations close all three, and a consumed fixture is met", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src", "test", "resources"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), "package com.example.app;\nimport com.fasterxml.jackson.databind.ObjectMapper;\npublic class Alpha {\n  public ZipEntry entry(String id) { return null; }\n}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "ZipEntry.java"), "package com.example.app;\npublic class ZipEntry {\n  private String name;\n  private long size;\n}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "test", "resources", "entry.json"), "{}", "utf8");
    const goFile = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\ntype ZipEntry struct {\n  Name string\n  Size int64\n}\n\nfunc Entry(id string) *ZipEntry { return nil }\n" }) };
    const goTest = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha_test.go", content: 'package app\n\nfunc TestEntry(t *testing.T) { _ = "testdata/entry.json" }\n' }) };
    const doc = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: "# app\n\nGo port of Alpha.\n" }) };
    const { result } = await drivePort(cwd, {
      brief: "Port the Java client from Java to Go under pkg/app.",
      turns: [[goFile, goTest, doc], [finishCall('ported\nPORT-MAP: "com.fasterxml" -> "encoding/json"')]]
    });
    assert.match(result.obligations.vector, /types 1\/1/, "ZipEntry has a counterpart now");
    assert.match(result.obligations.vector, /deps 1\/1 \(1 declared\)/);
    assert.match(result.obligations.vector, /fixtures 1\/1/);
    assert.equal(result.portMap.referencedTypes.open, 0);
  });
});
