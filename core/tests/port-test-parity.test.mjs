// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.155.0 — L4, TEST PARITY (docs/completeness-proposal.md §4).
//
// The field brief said «покрыв тестами», the run's tests were the model's choice, and the source's own tests
// were never counted — the surface EXCLUDES test trees by design ("porting them is not required"), which is
// right for the operations hold and blind for this. A source test case is an obligation like an operation:
// met by a target test carrying the same words, declared by PORT-SKIP / PORT-MAP, open otherwise.
//
// The hold is deliberately the LOUD case only — the source has tests, the target has none — because test
// names cross languages far less stably than operation names (table-driven Go, sentence-named JS), and a hold
// on every unmatched name would be a false hold on most real ports. The rest is a fraction in the ledger.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { testCases, testCaseBodies, isTestPath, listLanguageTestFiles, collectTestCases, testParity, parsePortDeclarations, PORT_LANGUAGES } from "../scripts/lib/migration-map.mjs";
import { readObligations } from "../scripts/lib/obligations.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// ── the extractors: conventional forms only, and every language the port machinery can name ─────────

test("testCases: one conventional form per language, and a non-test function is never a case", () => {
  const rows = [
    ["java", "@Test\npublic void testGetUuid() {}\n@Test(expected = X.class)\n@DisplayName(\"n\")\nvoid returnsNull() {}\npublic void helper() {}", ["testGetUuid", "returnsNull"]],
    ["kotlin", "@Test\nfun `returns null when uuid missing`() {}\n@Test fun plain() {}\nfun helper() {}", ["returns null when uuid missing", "plain"]],
    ["python", "def test_get_uuid():\n  pass\nasync def test_async():\n  pass\ndef helper():\n  pass", ["test_get_uuid", "test_async"]],
    ["go", "func TestGetUuid(t *testing.T) {\n  t.Run(\"missing uuid\", func(t *testing.T) {})\n}\nfunc helper() {}", ["TestGetUuid", "missing uuid"]],
    ["javascript", "describe('x', () => {\n  it('returns null when uuid missing', () => {});\n  test.skip(\"skipped one\", () => {});\n});", ["returns null when uuid missing", "skipped one"]],
    ["typescript", "it(`gets ${'uuid'}`, () => {});\ntest('plain', () => {});", ["gets ${'uuid'}", "plain"]],
    ["rust", "#[test]\nfn get_uuid() {}\n#[tokio::test(flavor = \"multi_thread\")]\nasync fn async_case() {}\nfn helper() {}", ["get_uuid", "async_case"]],
    ["csharp", "[Fact]\npublic void GetUuid() {}\n[Theory]\n[InlineData(1)]\npublic async Task Async_Case(int x) {}\npublic void Helper() {}", ["GetUuid", "Async_Case"]],
    ["ruby", "it \"returns nil\" do\nend\ndef test_get_uuid\nend\ndef helper\nend", ["returns nil", "test_get_uuid"]],
    ["php", "public function testGetUuid() {}\nprivate function helper() {}", ["testGetUuid"]]
  ];
  for (const [lang, text, want] of rows) assert.deepEqual(testCases(text, lang), want, lang);
  // Every language the port machinery can NAME has an extractor — the parity the surface keeps, kept here too.
  for (const lang of Object.keys(PORT_LANGUAGES)) assert.ok(testCases("", lang).length === 0 && Array.isArray(testCases("", lang)), lang);
  assert.deepEqual(testCases("@Test void x() {}", "cobol"), [], "an unknown language is silence, not a guess");
});

test("isTestPath: a test file for its language, by directory, by suffix, or — for Rust — by being a candidate at all", () => {
  assert.equal(isTestPath("pkg/client_test.go", "go"), true);
  assert.equal(isTestPath("pkg/client.go", "go"), false);
  assert.equal(isTestPath("src/test/java/com/x/ClientTest.java", "java"), true);
  assert.equal(isTestPath("src/main/java/com/x/Client.java", "java"), false);
  assert.equal(isTestPath("ClientIT.java", "java"), true);
  assert.equal(isTestPath("tests/test_client.py", "python"), true);
  assert.equal(isTestPath("client.spec.ts", "typescript"), true);
  assert.equal(isTestPath("client.ts", "typescript"), false);
  assert.equal(isTestPath("src/lib.rs", "rust"), true, "in-file #[cfg(test)] modules: every .rs file is a candidate");
  assert.equal(isTestPath("ClientTests.cs", "csharp"), true);
  assert.equal(isTestPath("client_spec.rb", "ruby"), true);
  assert.equal(isTestPath("ClientTest.php", "php"), true);
  assert.equal(isTestPath("pkg/client_test.go", "java"), false, "the language has to match too");
});

test("listLanguageTestFiles + collectTestCases: the tree the surface excludes, listed and read", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src", "test", "java"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "src", "main", "java"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "test", "java", "ClientTest.java"), "@Test\nvoid testGetUuid() {}\n@Test\nvoid testList() {}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "main", "java", "Client.java"), "public class Client {}\n", "utf8");
    // No git here: the walk is the floor, and it keeps the test directory the surface walk skips.
    const files = listLanguageTestFiles(cwd, "java", { run: () => ({ status: 1 }) });
    assert.deepEqual(files, ["src/test/java/ClientTest.java"]);
    // v3.168.0: each case carries the calls its body makes (empty bodies here).
    assert.deepEqual(collectTestCases(cwd, "java", files).map(({ name, file, calls }) => [name, file, calls.size]), [
      ["testGetUuid", "src/test/java/ClientTest.java", 0],
      ["testList", "src/test/java/ClientTest.java", 0]
    ]);
  });
});

// v3.168.0 (field, run 1 of the second campaign): the model RENAMED its Go tests to the Java test names —
// `TestUploadDownloadDelete` → `TestShouldUploadThenDownloadAndFinallyDeleteFile`, and three more — and the
// v3.167.0 hold, which judged by name, was satisfied: `tests 6/6`. A counterpart is judged by what it calls.
test("testCaseBodies: a case's body ends where the next case starts, and its calls are the identifiers before a paren", () => {
  const java = "@Test\npublic void shouldUploadThenDelete() {\n  FileInfoDTO info = ecmClient.uploadFile(data, true, null, jwt);\n  ecmClient.deleteFile(info.getUuid(), jwt);\n}\n@Test\npublic void shouldListFolder() {\n  ecmClient.getFileInfos(uuid, false, 0, 10, jwt);\n}\n";
  const cases = testCaseBodies(java, "java");
  assert.deepEqual(cases.map((c) => c.name), ["shouldUploadThenDelete", "shouldListFolder"]);
  assert.ok(cases[0].calls.has("uploadfile") && cases[0].calls.has("deletefile") && cases[0].calls.has("getuuid"));
  assert.ok(!cases[0].calls.has("getfileinfos"), "the next case's calls are not this one's");
  assert.ok(cases[1].calls.has("getfileinfos"));
  const go = "func TestUpload(t *testing.T) {\n\tc := newTestClient(t)\n\t_, err := c.UploadFile(ctx, data, &archive, \"\", \"\", \"\", jwt)\n}\nfunc TestRenamed(t *testing.T) {\n\tif 1 != 1 { t.Fatal(\"x\") }\n}\n";
  const goCases = testCaseBodies(go, "go");
  assert.ok(goCases[0].calls.has("uploadfile"));
  assert.ok(!goCases[1].calls.has("uploadfile"));
});

test("testParity: a counterpart by name must CALL the ported counterparts of the operations the source test calls — a rename is open, a PORT-MAP to a rename is open, a table-driven test that calls them stands", () => {
  const reconciled = { entries: [
    { name: "uploadFile", kind: "method", status: "ported", target: "UploadFile" },
    { name: "deleteFile", kind: "method", status: "ported", target: "DeleteFile" },
    { name: "getFileInfos", kind: "method", status: "ported", target: "GetFileInfos" },
    { name: "legacyZip", kind: "method", status: "skipped", reason: "dropped" },
    { name: "FileInfoDTO", kind: "type", status: "ported", target: "FileInfoDTO" }
  ] };
  const source = [
    { name: "shouldUploadThenDelete", file: "T.java", calls: new Set(["uploadfile", "deletefile", "getuuid"]) },
    { name: "shouldListFolder", file: "T.java", calls: new Set(["getfileinfos"]) },
    { name: "shouldZip", file: "T.java", calls: new Set(["legacyzip"]) },
    { name: "shouldConfigure", file: "T.java", calls: new Set(["assertequals"]) }
  ];
  const targets = [
    { name: "TestShouldUploadThenDelete", file: "c_test.go", calls: new Set(["newtestclient", "fatal"]) }, // the rename
    { name: "TestShouldListFolder", file: "c_test.go", calls: new Set(["newtestclient", "getfileinfos"]) }, // exercises it
    { name: "TestShouldZip", file: "c_test.go", calls: new Set(["newtestclient"]) }, // the operation is skipped — nothing owed
    { name: "TestShouldConfigure", file: "c_test.go", calls: new Set(["newclient"]) }, // the source test calls no operation — name alone
    { name: "TestOperations", file: "c_test.go", calls: new Set(["uploadfile", "deletefile", "getfileinfos"]) } // table-driven
  ];
  const p = testParity(source, targets, parsePortDeclarations(""), { reconciled });
  assert.deepEqual(p.entries.map((e) => [e.name, e.status]), [["shouldUploadThenDelete", "open"], ["shouldListFolder", "met"], ["shouldZip", "met"], ["shouldConfigure", "met"]]);
  assert.equal(p.entries[0].note, "TestShouldUploadThenDelete carries the name and calls none of the operations the source test exercises (uploadfile → uploadfile, deletefile → deletefile) — a rename, not a port");
  assert.equal(p.entries[1].evidence, "calls getfileinfos");
  // A PORT-MAP to the rename is open too; a PORT-MAP to the table-driven test is declared with the evidence.
  const mapped = testParity(source.slice(0, 1), targets, parsePortDeclarations("PORT-MAP: shouldUploadThenDelete -> TestShouldUploadThenDelete"), { reconciled });
  assert.equal(mapped.entries[0].status, "open");
  assert.match(mapped.entries[0].note, /^PORT-MAP names TestShouldUploadThenDelete carries the name and calls none/);
  const table = testParity(source.slice(0, 1), targets, parsePortDeclarations("PORT-MAP: shouldUploadThenDelete -> TestOperations"), { reconciled });
  assert.deepEqual([table.entries[0].status, table.entries[0].evidence], ["declared", "calls uploadfile, deletefile"]);
  // Without the map (or without calls read), the judgement is by name, as before.
  assert.equal(testParity(source.slice(0, 1), targets, parsePortDeclarations("")).entries[0].status, "met");
  assert.equal(testParity([{ name: "shouldUploadThenDelete", file: "T.java" }], targets, parsePortDeclarations(""), { reconciled }).entries[0].status, "met");
});

// ── the parity ──────────────────────────────────────────────────────────────────────────────────

test("testParity: the noise words carry no identity — testGetUuid, TestGetUuid, test_get_uuid and 'gets uuid' are one case", () => {
  const source = [{ name: "testGetUuid", file: "T.java" }, { name: "shouldReturnNullWhenMissing", file: "T.java" }, { name: "testDeleteFolder", file: "T.java" }];
  const target = [{ name: "TestGetUuid", file: "c_test.go" }, { name: "returns null when missing", file: "c_test.go" }];
  const p = testParity(source, target, parsePortDeclarations(""));
  assert.deepEqual(p.entries.map((e) => [e.name, e.status, e.target ?? null]), [
    ["testGetUuid", "met", "TestGetUuid"],
    ["shouldReturnNullWhenMissing", "met", "returns null when missing"],
    ["testDeleteFolder", "open", null]
  ]);
  assert.deepEqual([p.total, p.met, p.declared, p.open, p.targetTotal], [3, 2, 0, 1, 2]);
});

test("testParity: declarations by test name — PORT-SKIP with a reason, PORT-MAP to a test that EXISTS", () => {
  const source = [{ name: "testDeleteFolder", file: "T.java" }, { name: "testQuota", file: "T.java" }];
  const target = [{ name: "TestRemoveDir", file: "c_test.go" }];
  const p = testParity(source, target, parsePortDeclarations("PORT-MAP: testDeleteFolder -> TestRemoveDir\nPORT-SKIP: testQuota — quota is out of scope"));
  assert.deepEqual(p.entries.map((e) => [e.status, e.via]), [["declared", "PORT-MAP"], ["declared", "PORT-SKIP"]]);
  const phantom = testParity(source, target, parsePortDeclarations("PORT-MAP: testDeleteFolder -> TestNothing"));
  assert.equal(phantom.entries[0].status, "open");
  assert.match(phantom.entries[0].note, /not a test in the target/);
  assert.deepEqual(testParity([], target).entries, [], "no source tests → nothing to judge");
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

const BRIEF = "Port the Java client from Java to Go under pkg/app.";
function seedJava(cwd) {
  fs.mkdirSync(path.join(cwd, "src", "main"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "src", "test"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "main", "Alpha.java"), "package com.example.app;\npublic class Alpha {\n  public String greet(String who) { return who; }\n}\n", "utf8");
  fs.writeFileSync(path.join(cwd, "src", "test", "AlphaTest.java"), "package com.example.app;\npublic class AlphaTest {\n  @Test\n  public void testGreet() {}\n  @Test\n  public void testGreetEmpty() {}\n}\n", "utf8");
}
const GO_ALPHA = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\nfunc Greet(who string) string { return who }\n" }) };
const GO_DOC = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: "# app\n\nGo port of Alpha.\n" }) };

test("runAgent: `port-tests-missing` — the source has two test cases and the Go tree has none: held, both named", async () => {
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_ALPHA, GO_DOC], [finishCall("ported")]] });
    assert.ok(events.some((m) => /^Port mode: 2 java test case\(s\)/.test(m)), "the source's tests are announced up front");
    const held = events.filter((m) => /^finish\(\) held — the source has 2 test case\(s\) and the go tree has none/.test(m));
    assert.equal(held.length >= 1, true, `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.reliability.holdCounts["port-tests-missing"] >= 1, true);
    assert.deepEqual(result.portMap.tests, { total: 2, met: 0, declared: 0, open: 2, targetTotal: 0 });
    assert.match(result.obligations.vector, /tests 0\/2/);
  });
});

test("runAgent: a port that carries its tests under Go names is not held, and the ledger says tests 2/2", async () => {
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const goTest = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha_test.go", content: "package app\n\nfunc TestGreet(t *testing.T) {}\nfunc TestGreetEmpty(t *testing.T) {}\n" }) };
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_ALPHA, goTest, GO_DOC], [finishCall("ported with tests")]] });
    assert.ok(!events.some((m) => /the source has 2 test case\(s\) and the go tree has none/.test(m)), "tests carried → not held");
    assert.equal(result.reliability.holdCounts["port-tests-missing"], undefined);
    assert.match(result.obligations.vector, /tests 2\/2/);
  });
});

// v3.167.0 (field, ECM port run 1): this test used to say "one target test clears the hold but not the
// fraction" — the hold fired on the loud case only, and the field's `tests 0/6` beside a Go tree of the model's
// own tests said DONE. A source test with no counterpart by name and no declaration is held now, whatever the
// target carries; the two declarations close it, and a table-driven target test may stand for several.
test("runAgent: a differently-named target test does NOT clear the hold — a PORT-MAP to it does; a declaration closes a case; the lift is RECKON_ALLOW_MISSING_TESTS", async () => {
  // (`TestGreeting` would NOT be "differently named": the token match stems `-ing`, so it pairs with
  // `testGreet` — the first draft of this fixture found that out.)
  const goTest = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha_test.go", content: "package app\n\nfunc TestSalutation(t *testing.T) {}\n" }) };
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const { events, result } = await drivePort(cwd, {
      brief: BRIEF,
      turns: [[GO_ALPHA, goTest, GO_DOC], [finishCall("ported\nPORT-SKIP: testGreetEmpty — empty input is rejected by the Go signature")]],
      maxIterations: 6
    });
    assert.ok(!events.some((m) => /go tree has none/.test(m)), "the target has a test — the loud wording does not apply");
    const held = events.filter((m) => /^finish\(\) held — 1 of the source's 2 test case\(s\) have no go counterpart and no declaration/.test(m));
    assert.equal(held.length >= 1, true, `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.reliability.holdCounts["port-tests-missing"] >= 1, true);
    assert.equal(result.finished, false, "testGreet is open, and a test of the port's own choice does not stand for it");
    assert.match(result.obligations.vector, /tests 1\/2 \(1 declared\)/);
  });
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const { events, result } = await drivePort(cwd, {
      brief: BRIEF,
      turns: [[GO_ALPHA, goTest, GO_DOC], [finishCall("ported\nPORT-MAP: testGreet -> TestSalutation\nPORT-SKIP: testGreetEmpty — empty input is rejected by the Go signature")]]
    });
    assert.ok(!events.some((m) => /^finish\(\) held —.*test case\(s\)/.test(m)), "both cases declared — not held");
    assert.equal(result.finished, true);
    assert.match(result.obligations.vector, /tests 2\/2 \(2 declared\)/);
  });
  const restore = setEnv("RECKON_ALLOW_MISSING_TESTS", "1");
  try {
    await withTempWorkspace(async (cwd) => {
      seedJava(cwd);
      const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_ALPHA, GO_DOC], [finishCall("ported")]] });
      assert.ok(!events.some((m) => /go tree has none/.test(m)), "lifted");
      assert.match(result.obligations.vector, /tests 0\/2/, "lifted is not erased");
    });
  } finally {
    restore();
  }
});

// v3.168.0 (field): the rename, through the real run — a Go test carrying the Java test's name and calling
// nothing is held with the reason; the same name calling the ported operation is not.
test("runAgent: a target test that carries the source test's name but exercises none of its operations is HELD as a rename; one that calls the counterpart is met", async () => {
  const seed = (cwd) => {
    fs.mkdirSync(path.join(cwd, "src", "main"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "src", "test"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "main", "Alpha.java"), "package com.example.app;\npublic class Alpha {\n  public String greet(String who) { return who; }\n}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "test", "AlphaTest.java"), "package com.example.app;\npublic class AlphaTest {\n  @Test\n  public void testGreet() { assertEquals(\"x\", new Alpha().greet(\"x\")); }\n}\n", "utf8");
  };
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const renamed = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha_test.go", content: "package app\n\nimport \"testing\"\n\nfunc TestGreet(t *testing.T) {\n\tif 1 != 1 {\n\t\tt.Fatal(\"never\")\n\t}\n}\n" }) };
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_ALPHA, renamed, GO_DOC], [finishCall("ported with tests")]], maxIterations: 8 });
    const held = events.filter((m) => /^finish\(\) held — 1 of the source's 1 test case\(s\) have no go counterpart and no declaration/.test(m));
    assert.equal(held.length >= 1, true, `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.finished, false);
    assert.match(result.obligations.vector, /tests 0\/1/);
    const row = readObligations(cwd).entries.find((e) => e.kind === "test-case" && e.id === "testGreet");
    assert.equal(row.status, "open");
    assert.equal(row.note, "TestGreet carries the name and calls none of the operations the source test exercises (greet → greet) — a rename, not a port");
  });
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const real = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha_test.go", content: "package app\n\nimport \"testing\"\n\nfunc TestGreet(t *testing.T) {\n\tif Greet(\"x\") != \"x\" {\n\t\tt.Fatal(\"greet\")\n\t}\n}\n" }) };
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_ALPHA, real, GO_DOC], [finishCall("ported with tests")]] });
    assert.ok(!events.some((m) => /^finish\(\) held —.*test case\(s\)/.test(m)), "exercises the counterpart — not held");
    assert.equal(result.finished, true);
    assert.match(result.obligations.vector, /tests 1\/1/);
    assert.equal(readObligations(cwd).entries.find((e) => e.kind === "test-case" && e.id === "testGreet").evidence, "target test TestGreet");
  });
});

test("runAgent: a source with no tests never arms it, and a run that did not build the target is not asked", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), "package com.example.app;\npublic class Alpha {\n  public String greet(String who) { return who; }\n}\n", "utf8");
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_ALPHA, GO_DOC], [finishCall("ported")]] });
    assert.ok(!events.some((m) => /test case\(s\)/.test(m)), "nothing to compare against — silence");
    assert.equal(result.portMap.tests, null);
  });
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    // The Go file already exists — an earlier run built it. This run only changes it (the port-docs rule).
    fs.mkdirSync(path.join(cwd, "pkg", "app"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "pkg", "app", "alpha.go"), "package app\n\nfunc Greet(who string) string { return who }\n", "utf8");
    const patch = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\n// Greet returns who.\nfunc Greet(who string) string { return who }\n" }) };
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[patch], [finishCall("adjusted")]] });
    assert.ok(!events.some((m) => /go tree has none/.test(m)), "editing an existing port is not building one");
    assert.match(result.obligations.vector, /tests 0\/2/, "…but the record still says the tests are not there");
  });
});
