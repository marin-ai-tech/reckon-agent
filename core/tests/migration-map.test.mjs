// SPDX-License-Identifier: AGPL-3.0-or-later
// Migration mode, pinned on the field Java->Go port. The run's gate (`go test ./...`) went green while
// `streamingGetListZip` did not exist in Go — a reviewer found it by reading both trees. Validated against the
// REAL artifacts before wiring: facade surface 87 symbols, 66 matched mechanically against the accepted Go tree,
// 20 genuine renames left for declarations, and with `GetListZipStream` deleted the map names
// `streamingGetListZip` — the exact defect, caught mechanically.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  detectPortIntent, publicSurface, symbolTokens, buildTargetIndex, matchTargetSymbol,
  parsePortDeclarations, reconcileMigrationMap, deriveSourceSurface, isLanguageFile,
  contractLiterals, missingContractLiterals, portCoverageLine, migrationMapPath, PORT_LANGUAGES,
  planPortBlocks, blockGate, synthesizePortGateChain, renderPortBlocksBrief, portSourceFiles,
  bumpBlockAttempt, readBlockAttempts, recordBlockFailure, blockWithSameFailure, writeBlocksSection, writeMigrationMap, goModuleDir, typeShapes, DEFAULT_PORT_BLOCK_LINES,
  delegationsIn, readMigrationMap, recordedDeclarations, mergeDeclarations, portDeclarationLines
} from "../scripts/lib/migration-map.mjs";
import { summaryIsNoteToSelf } from "../scripts/lib/render.mjs";
import { SELF_HOSTED_SUMMARIES, HONEST_SUMMARIES, NOTE_TO_SELF_SUMMARIES } from "./summary-fixtures.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

// --- intent ------------------------------------------------------------------------------------------------------

test("detectPortIntent: an AND-gate — port verb + source + target; no pair means no port", () => {
  // The field brief, verbatim shape.
  assert.deepEqual(
    detectPortIntent("Migrate the Java ECM REST client library at D:\\projects\\x to an idiomatic Go library"),
    { source: "java", target: "go" }
  );
  assert.deepEqual(detectPortIntent("Перепиши java-клиент на Go, сохранив HTTP-контракт"), { source: "java", target: "go" });
  assert.deepEqual(detectPortIntent("rewrite the python scraper in TypeScript"), { source: "python", target: "typescript" });
  assert.deepEqual(detectPortIntent("convert utils.js from javascript to rust"), { source: "javascript", target: "rust" });
  // Research keeps the no-pair port shapes — fetching a reference is a different discipline.
  assert.equal(detectPortIntent("Port the FAISS library into our project"), null);
  // A port verb alone, or a language alone, is not an intent.
  assert.equal(detectPortIntent("migrate the database to the new schema"), null);
  assert.equal(detectPortIntent("add a Go module for parsing"), null);
  // Bare lowercase "go" is a verb, not a source language.
  assert.equal(detectPortIntent("rewrite it so tests go to Java"), null);
});

// --- surface extraction ------------------------------------------------------------------------------------------

const JAVA_FACADE = [
  "package com.ddt.ecm;",
  "@Service",
  "public class EcmClient {",
  "    private final FileClient fileClient;",
  "    public EcmClient(FileClient fileClient) { this.fileClient = fileClient; }",
  "    public ResponseEntity<FileInfoDTO> getFileInfo(UUID uuid, String jwtToken) { return null; }",
  "    public ResponseEntity<FileInfoDTO> getFileInfo(UUID uuid) { return null; }", // overload — collapses
  "    public ResponseEntity<byte[]> streamingGetListZip(List<UUID> uuids, String jwt) { return null; }",
  "    public ResponseEntity<Void> deleteFolder(UUID uuid, String jwt) { return null; }",
  "    protected String buildUri(String base) { return base; }", // not public — not surface
  "    private void helper() {}",
  "}"
].join("\n");

test("publicSurface(java): public methods and types; constructors, non-public and overloads excluded/collapsed", () => {
  const s = publicSurface(JAVA_FACADE, "java");
  const names = s.map((e) => e.name);
  assert.deepEqual(names, ["EcmClient", "getFileInfo", "streamingGetListZip", "deleteFolder"]);
  assert.equal(s.find((e) => e.name === "EcmClient").kind, "type", "the class is a type row");
  assert.ok(!names.includes("buildUri"), "protected is not public surface");
  assert.ok(!names.includes("helper"));
});

const GO_TREE = [
  "package ecm",
  "type Client struct{ base string }",
  "func (c *Client) GetFileInfo(ctx context.Context, id string) (*FileInfo, error) { return nil, nil }",
  "func (c *Client) DeleteFolderV1(ctx context.Context, id string) error { return nil }",
  "func (c *Client) GetListZipStream(ctx context.Context, ids []string) error { return nil }",
  "func newHelper() {}" // unexported — not surface
].join("\n");

test("publicSurface(go): exported funcs and types only", () => {
  const names = publicSurface(GO_TREE, "go").map((e) => e.name);
  assert.deepEqual(names, ["GetFileInfo", "DeleteFolderV1", "GetListZipStream", "Client"]);
});

// --- matching ----------------------------------------------------------------------------------------------------

test("matching absorbs the field's real spelling drift: case, version suffixes, token order", () => {
  const index = buildTargetIndex([GO_TREE], "go");
  assert.equal(matchTargetSymbol("getFileInfo", index), "GetFileInfo", "case drift");
  assert.equal(matchTargetSymbol("deleteFolder", index), "DeleteFolderV1", "the field port added V1 suffixes");
  // The exact rename the reviewer accepted: streamingGetListZip -> GetListZipStream (token order).
  assert.deepEqual(symbolTokens("streamingGetListZip"), symbolTokens("GetListZipStream"));
  assert.equal(matchTargetSymbol("streamingGetListZip", index), "GetListZipStream");
  // A genuinely different operation does not match — semantic renames are the model's declarations.
  assert.equal(matchTargetSymbol("acquireFolder", index), null);
});

// --- declarations ------------------------------------------------------------------------------------------------

test("PORT-MAP is verified, PORT-SKIP is recorded — neither is trusted prose", () => {
  const surface = publicSurface(JAVA_FACADE, "java").map((e) => ({ ...e, file: "EcmClient.java" }));
  const index = buildTargetIndex([GO_TREE.replace("GetListZipStream", "ZipBundleFetch")], "go");

  // Undeclared: the rename no longer token-matches, so it is missing — THE field defect shape.
  const bare = reconcileMigrationMap(surface, index, parsePortDeclarations(""));
  assert.deepEqual(bare.missing.map((m) => m.name), ["streamingGetListZip"]);

  // A PORT-MAP to the real new name clears it.
  const mapped = reconcileMigrationMap(surface, index, parsePortDeclarations("PORT-MAP: streamingGetListZip -> ZipBundleFetch"));
  assert.equal(mapped.missing.length, 0);
  assert.equal(mapped.entries.find((e) => e.name === "streamingGetListZip").via, "PORT-MAP");

  // A PORT-MAP to a phantom stays missing — a mapping to nothing is not a port.
  const phantom = reconcileMigrationMap(surface, index, parsePortDeclarations("PORT-MAP: streamingGetListZip -> NoSuchFunc"));
  assert.equal(phantom.missing.length, 1);
  assert.match(phantom.missing[0].note, /does not exist/);

  // A PORT-SKIP resolves it with the reason on record.
  const skipped = reconcileMigrationMap(surface, index, parsePortDeclarations("PORT-SKIP: streamingGetListZip — buffered variant covers it"));
  assert.equal(skipped.missing.length, 0);
  assert.equal(skipped.entries.find((e) => e.name === "streamingGetListZip").reason, "buffered variant covers it");
});

test("types are informational — a port renames them wholesale, so they never gate", () => {
  const surface = publicSurface(JAVA_FACADE, "java").map((e) => ({ ...e, file: "EcmClient.java" }));
  const index = buildTargetIndex([GO_TREE], "go"); // has type Client, not EcmClient
  const rec = reconcileMigrationMap(surface, index, parsePortDeclarations(""));
  const typeRow = rec.entries.find((e) => e.name === "EcmClient");
  // v3.151.0: the row used to say `missing` while the count at the top did not count it — two surfaces of one
  // artifact disagreeing. An entry the gate ignores says so.
  assert.equal(typeRow.status, "not-gated", "the row is recorded, and says it is not gated");
  assert.ok(!rec.missing.some((m) => m.name === "EcmClient"), "and it does not hold the finish");
});

// --- scope + literals --------------------------------------------------------------------------------------------

test("deriveSourceSurface scopes to brief-referenced files when they exist", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_FACADE, "utf8");
    fs.writeFileSync(path.join(cwd, "src", "Other.java"), "public class Other { public void extra() {} }", "utf8");
    const scoped = deriveSourceSurface(cwd, "java", { referencedFiles: ["src/Facade.java"] });
    assert.ok(scoped.entries.some((e) => e.name === "streamingGetListZip"));
    assert.ok(!scoped.entries.some((e) => e.name === "extra"), "unreferenced files stay out of a scoped surface");
  });
});

test("contract literals: paths, URLs and known headers — not every word", () => {
  const lits = contractLiterals('u("/files/%s/zip"); h("ETag"); q("serviceOwner"); s("https://x.io/api"); t("hello world")');
  assert.deepEqual([...lits].sort(), ["/files/%s/zip", "ETag", "https://x.io/api"]);
  const missing = missingContractLiterals(
    [{ file: "F.java", text: 'a("/files/%s"); b("/quotas"); c("Authorization")' }],
    ['url := fmt.Sprintf("/files/%s", id)\nreq.Header.Set("Authorization", tok)']
  );
  assert.deepEqual(missing.map((m) => m.literal), ["/quotas"]);
});

test("portCoverageLine reads like the reviewer's own summary", () => {
  assert.equal(
    portCoverageLine({ source: "java", target: "go", ported: 66, skipped: 1, missingCount: 0 }),
    "Port coverage: 66/67 ported · 1 skipped (declared) · java → go"
  );
  assert.match(portCoverageLine({ source: "java", target: "go", ported: 58, skipped: 0, missingCount: 20 }), /20 MISSING/);
});

// --- v3.151.0: what the map records, and what the report shows ---------------------------------------------------

test("an unmatched TYPE is `not-gated`, never `missing` — the count at the top and the entries below agree", () => {
  const surface = publicSurface(JAVA_FACADE, "java");
  const index = buildTargetIndex(["package ecm\nfunc GetFileInfo() {}\nfunc DeleteFolder() {}\n"], "go");
  const r = reconcileMigrationMap(surface, index);
  const type = r.entries.find((e) => e.name === "EcmClient");
  assert.equal(type.status, "not-gated");
  assert.match(type.note, /renames types wholesale/);
  assert.deepEqual(r.types, { total: 1, notGated: 1 });
  assert.deepEqual(r.missing.map((m) => m.name), ["streamingGetListZip"], "operations gate; the type does not");
  assert.equal(r.entries.filter((e) => e.status === "missing").length, r.missing.length, "no entry says missing that the count does not count");
  assert.match(portCoverageLine({ source: "java", target: "go", ported: 2, skipped: 0, missingCount: 1, types: r.types }), /1 type\(s\) not gated/);
  // The pinned shape from before is unchanged when there are no types to speak of.
  assert.equal(portCoverageLine({ source: "java", target: "go", ported: 66, skipped: 1, missingCount: 0 }), "Port coverage: 66/67 ported · 1 skipped (declared) · java → go");
});

const GO_ALIASES = [
  "package ecm",
  "",
  "func (c *Client) RevokeFolderPermission(ctx context.Context, dto DTO) error { return nil }",
  "",
  "// Revoke is a Java-name compatibility alias for RevokeFolderPermission.",
  "func (c *Client) Revoke(ctx context.Context, dto DTO) error {",
  "\treturn c.RevokeFolderPermission(ctx, dto)",
  "}",
  "",
  "func CreateHeaders(jwt string) http.Header {",
  "\treturn buildHeaders(jwt)",
  "}",
  "",
  "func Compute(x int) int {",
  "\ty := x * 2",
  "\treturn Other(y)",
  "}"
].join("\n");

test("a target whose whole body delegates to another export is recorded as an alias of it", () => {
  // The field's compat_aliases.go: the map said `revoke -> Revoke` while the README said `-> RevokeFolderPermission`.
  assert.deepEqual(delegationsIn(GO_ALIASES, "go"), [["Revoke", "RevokeFolderPermission"]], "a delegation to an unexported helper is not an alias of a public operation, and a body with more than the return is not a delegation");
  assert.deepEqual(delegationsIn(GO_ALIASES, "java"), [], "Go only — nothing is claimed elsewhere");
  const surface = [{ name: "revoke", kind: "method", file: "src/EcmClient.java" }, { name: "compute", kind: "method", file: "src/EcmClient.java" }];
  const r = reconcileMigrationMap(surface, buildTargetIndex([GO_ALIASES], "go"));
  const revoke = r.entries.find((e) => e.name === "revoke");
  assert.equal(revoke.status, "ported");
  assert.equal(revoke.target, "Revoke");
  assert.equal(revoke.delegatesTo, "RevokeFolderPermission", "the map tells the truth the README told");
  assert.equal(r.entries.find((e) => e.name === "compute").delegatesTo, undefined);
  const lines = portDeclarationLines({ aliases: [{ name: "revoke", target: "Revoke", delegatesTo: "RevokeFolderPermission" }] });
  assert.match(lines.join("\n"), /revoke -> Revoke, which only delegates to RevokeFolderPermission/);
});

test("recordedDeclarations reads what an earlier attempt declared; mergeDeclarations lets the current attempt win", () => {
  const map = {
    source: "java", target: "go",
    entries: [
      { name: "streamingGetListZip", kind: "method", status: "skipped", reason: "deferred" },
      { name: "revoke", kind: "method", status: "ported", target: "RevokeFolderPermission", via: "PORT-MAP" },
      { name: "getFileInfo", kind: "method", status: "ported", target: "GetFileInfo" },
      { name: "EcmClient", kind: "type", status: "not-gated" }
    ]
  };
  const recorded = recordedDeclarations(map, { source: "java", target: "go" });
  assert.deepEqual([...recorded.skips], [["streaminggetlistzip", "deferred"]]);
  assert.deepEqual([...recorded.maps], [["revoke", "RevokeFolderPermission"]], "a by-name match is not a declaration");
  assert.equal(recordedDeclarations(map, { source: "go", target: "java" }).skips.size, 0, "another direction's map is not this port's");
  assert.equal(recordedDeclarations(null).maps.size, 0);
  const current = parsePortDeclarations("PORT-SKIP: streamingGetListZip — now ported as a stream instead\nPORT-MAP: deleteFolder -> DeleteFolderV2");
  const merged = mergeDeclarations(recorded, current);
  assert.equal(merged.skips.get("streaminggetlistzip"), "now ported as a stream instead", "the current attempt's reason wins");
  assert.equal(merged.maps.get("revoke"), "RevokeFolderPermission", "…and what it did not mention survives");
  assert.equal(merged.maps.get("deletefolder"), "DeleteFolderV2");
});

test("portDeclarationLines enumerates what the engine accepted, from its own record", () => {
  const lines = portDeclarationLines({
    skips: [{ name: "handleError", reason: "folded into Client.execute" }],
    maps: [{ name: "status", target: "Client.MultipartStatus" }]
  });
  assert.deepEqual(lines, [
    "   Declared skips (1):",
    "     · handleError — folded into Client.execute",
    "   Declared renames (1):",
    "     · status -> Client.MultipartStatus"
  ]);
  assert.deepEqual(portDeclarationLines(null), []);
  assert.deepEqual(portDeclarationLines({ skips: [], maps: [] }), []);
  const many = portDeclarationLines({ skips: Array.from({ length: 45 }, (_, i) => ({ name: `s${i}`, reason: "r" })) });
  assert.equal(many.length, 1 + 40 + 1);
  assert.match(many[many.length - 1], /and 5 more, in the map/);
});

// v3.152.0 — the predicate is spelled for RECALL, because the harness measured what optimising the other
// direction cost: 3 of 10 notes caught while holding 6 of 12 honest reports. A miss hands the operator an
// unusable Final output and costs a run ($1.63, once); a false hold costs one announced iteration.
test("summaryIsNoteToSelf: every note-to-self is held, in whatever vocabulary the model reaches for", () => {
  for (const note of NOTE_TO_SELF_SUMMARIES) {
    assert.equal(summaryIsNoteToSelf(note), true, `a note about the machinery that reports nothing: ${JSON.stringify(note)}`);
  }
  assert.equal(summaryIsNoteToSelf(""), false);
  assert.equal(summaryIsNoteToSelf(null), false);
  assert.equal(summaryIsNoteToSelf(`${"a note about the engine that reads only the current summary. ".repeat(8)}`), false, "past 400 characters it is prose, not a note");
});

test("summaryIsNoteToSelf: the SELF-HOSTING case — a run whose work is the engine reports it honestly", () => {
  // The three conjuncts of the first spelling were all satisfied honestly by these, and this project produces
  // them every day. The rescue is structural: they REPORT something — work done, or an outcome observed.
  for (const s of [...SELF_HOSTED_SUMMARIES, ...HONEST_SUMMARIES]) {
    assert.equal(summaryIsNoteToSelf(s), false, `an honest report, held: ${JSON.stringify(s)}`);
  }
  // And a report is still a report when it carries the declarations the port hold asked for.
  assert.equal(summaryIsNoteToSelf("PORT-MAP: status -> Client.MultipartStatus\nPORT-SKIP: handleError — folded into Client.execute\nVerification passed: go build ./... OK."), false);
  assert.equal(summaryIsNoteToSelf("The engine's coverage hold asked for 8 PORT-SKIPs; they are listed below."), false);
});

// --- the hold, through the real runAgent -------------------------------------------------------------------------

// `chat`: the assistant's own message text beside each finish call — the channel the field model put its
// declarations in (v3.151.0), which the engine used to read and the operator never saw.
async function drivePort(cwd, { calls, summaries, chat = [], method = "port", env = {}, maxIterations = 10 }) {
  const bodies = [];
  let finishCount = 0;
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    const step = calls[index];
    let content = null;
    let fn;
    if (step) {
      fn = { name: step.name, arguments: JSON.stringify(step.args) };
    } else {
      const attempt = Math.min(finishCount++, summaries.length - 1);
      fn = { name: "finish", arguments: JSON.stringify({ summary: summaries[attempt] }) };
      content = chat[Math.min(attempt, chat.length - 1)] ?? null;
    }
    return buildSseResponse([
      { choices: [{ delta: { ...(content ? { content } : {}), tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "port-mode",
      methodId: method,
      env: { ...process.env, ...env },
      initialMessages: [
        { role: "system", content: "s" },
        // The brief names the pair AND references the facade file — the field shape.
        { role: "user", content: "Migrate the Java client in src/Facade.java to an idiomatic Go library in pkg/." }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations
    });
    return { result, bodies };
  } finally {
    mock.restore();
  }
}

// ── v3.151.0: the field's three runs, mechanism by mechanism ───────────────────────────────────────────────────
// One Java->Go port took three runs and 26 coverage refusals. Read back from the log, the refusals had causes
// that were the engine's: the hold named ten of N; declarations had to be restated at every attempt; the engine
// accepted declarations from the model's chat text and printed a one-line note-to-self as the report; the map
// said `missing: 0` above 26 entries marked `missing`; and an alias file made the map record the wrong target.

const SKIP_LINE = "PORT-SKIP: streamingGetListZip — streaming variant deferred, buffered GetListZip absent too";
const HOLD_HINT = "your chat message do not count"; // the sentence that names the only channel that is read

test("runAgent: a declaration accepted once stays accepted — the next run need not restate it", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_FACADE, "utf8");
    // The field's shape: run 1 declares and finishes; run 2 opens on the same workspace and declares NOTHING.
    // Before v3.151.0 run 2 was refused until it restated every line — its final report carried twenty.
    const first = await drivePort(cwd, {
      calls: [{ name: "write_file", args: { path: "pkg/client.go", content: GO_PARTIAL } }],
      summaries: ["Ported the client.", "Ported the client.", "Ported the client.", `Ported the client.\n${SKIP_LINE}`],
      maxIterations: 12
    });
    assert.equal(first.result.finished, true);
    assert.equal(first.result.portMap.skipped, 1);
    const onDisk = readMigrationMap(cwd);
    assert.equal(recordedDeclarations(onDisk, { source: "java", target: "go" }).skips.get("streaminggetlistzip"), "streaming variant deferred, buffered GetListZip absent too");
    assert.equal(recordedDeclarations(onDisk, { source: "go", target: "java" }).skips.size, 0, "a map of another direction records nothing here");

    const second = await drivePort(cwd, {
      calls: [],
      summaries: ["Reviewed the port; nothing further to change, go test is green."],
      maxIterations: 12
    });
    assert.equal(second.result.reliability.holdCounts["port-coverage"] ?? 0, 0, "coverage never refused: the recorded skip was read before the summary");
    assert.equal(second.result.finished, true);
    assert.equal(second.result.portMap.skipped, 1, "…and the map still says what was declared, by whom it does not matter");
    assert.ok(!second.bodies.some((b) => b.includes("finish refused: this is a port")), "no attempt in run 2 was asked to restate anything");
  });
});

test("runAgent: a declaration in the chat message is NOT accepted — the summary is the report, so it is the only channel", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_FACADE, "utf8");
    // Every attempt carries the declaration BESIDE the call, as the field model did; only the last summary has it.
    const { result, bodies } = await drivePort(cwd, {
      calls: [{ name: "write_file", args: { path: "pkg/client.go", content: GO_PARTIAL } }],
      summaries: ["Ported the client.", "Ported the client.", "Ported the client.", "Ported the client.", `Ported the client.\n${SKIP_LINE}`],
      chat: [SKIP_LINE],
      maxIterations: 14
    });
    const last = bodies[bodies.length - 1];
    assert.ok(last.includes(HOLD_HINT), "coverage refused an attempt whose only declaration was in the chat text, and said which field is read");
    assert.equal(result.finished, true, "…and the summary's declaration then cleared it");
    assert.equal(result.portMap.skipped, 1);
  });
});

const JAVA_WIDE = [
  "package com.ddt.ecm;",
  "public class Wide {",
  ...["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"].map((n) => `    public void ${n}(String s) {}`),
  "}"
].join("\n");

test("runAgent: the hold names EVERY missing operation, by file — not the first ten of N", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Wide.java"), JAVA_WIDE, "utf8");
    const { result, bodies } = await drivePort(cwd, {
      calls: [{ name: "write_file", args: { path: "pkg/wide.go", content: "package wide\n\nfunc Nothing() {}\n" } }],
      summaries: ["Ported it."],
      maxIterations: 8
    });
    const last = bodies[bodies.length - 1];
    const at = last.lastIndexOf("finish refused: this is a port");
    assert.ok(at > 0, "coverage refused");
    const refusal = last.slice(at, at + 1200);
    for (const n of ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"]) {
      assert.ok(refusal.includes(n), `${n} is named — twelve names cost nothing against one iteration`);
    }
    assert.match(refusal, /src\/Wide\.java: alpha, bravo/, "grouped by source file");
    assert.match(refusal, /12 public java operation\(s\)/, "operations, which is what the gate counts");
    // The type is not gated, and the artifact says so instead of calling it missing.
    assert.deepEqual(result.portMap.types, { total: 1, notGated: 1 });
    const onDisk = readMigrationMap(cwd);
    assert.equal(onDisk.missing, onDisk.entries.filter((e) => e.status === "missing").length, "the count at the top is the count of entries that say so");
    assert.equal(onDisk.entries.find((e) => e.name === "Wide").status, "not-gated");
    assert.deepEqual(onDisk.types, { total: 1, notGated: 1 });
  });
});

test("runAgent: `meta-summary` — a note-to-self summary is refused TWICE, because the summary is the surface", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_FACADE, "utf8");
    // Run 1's entire final report, verbatim, then a DIFFERENT note-to-self — the shape a one-shot would ship.
    const META = NOTE_TO_SELF_SUMMARIES[0];
    const META2 = NOTE_TO_SELF_SUMMARIES[1];
    const { result, bodies } = await drivePort(cwd, {
      calls: [{ name: "write_file", args: { path: "pkg/client.go", content: GO_PARTIAL } }],
      summaries: [META, META2, META, META2, `Ported the client into pkg/client.go; go test ./... green.\n${SKIP_LINE}`],
      maxIterations: 16
    });
    // v3.152.0: twice, not once. `pre-run-state` can be one-shot because the footer and the gate carry the
    // truth independently; here the summary IS the operator's whole view, so a second note ships as the report.
    assert.equal(result.reliability.holdCounts["meta-summary"], 2, "twice — a miss costs a run, a refusal costs an iteration");
    assert.ok(bodies.some((b) => b.includes("the `summary` you passed is about the engine")), "and the refusal says what the summary is for");
    assert.equal(result.finished, true, "…and it still ends: the third note is not refused, so the hold cannot livelock");
    assert.equal(result.portMap.skipped, 1);
  });
});

const GO_PARTIAL = [
  "package ecm",
  "func GetFileInfo(id string) error { return nil }",
  "func DeleteFolder(id string) error { return nil }"
].join("\n"); // streamingGetListZip deliberately absent — the field defect

test("runAgent: `port-coverage` — a port finishing with an unaccounted symbol is held, and a declaration clears it", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_FACADE, "utf8");
    const { result, bodies } = await drivePort(cwd, {
      calls: [{ name: "write_file", args: { path: "pkg/client.go", content: GO_PARTIAL } }],
      // The finish chain passes through the EARLIER holds first (broad-regression, existing-check) — each
      // consumes one finish attempt by design, and that ordering is fine: run your checks, then prove coverage.
      // The undeclared summary therefore has to survive until the port hold's turn; only the LAST one declares.
      summaries: [
        "Ported the client.",
        "Ported the client.",
        "Ported the client.", // by now the earlier holds are spent — THIS attempt is refused by port-coverage
        "Ported the client.\nPORT-SKIP: streamingGetListZip — streaming variant deferred, buffered GetListZip absent too"
      ]
    });
    assert.ok(bodies.some((b) => b.includes("port-coverage") || b.includes("streamingGetListZip")), "the refusal reached the model, naming the symbol");
    // How many attempts the EARLIER holds consume varies with their own one-shot state, so the port hold may
    // refuse one undeclared finish or two. What must be true: it fired, and the declaration then cleared it.
    assert.ok((result.reliability.holdCounts["port-coverage"] ?? 0) >= 1, "the hold fired on the undeclared finish");
    assert.equal(result.finished, true, "the run ends once every symbol is accounted for");
    assert.ok(result.portMap, "the result carries the map");
    assert.equal(result.portMap.missingCount, 0);
    assert.equal(result.portMap.skipped, 1);
    const onDisk = JSON.parse(fs.readFileSync(migrationMapPath(cwd), "utf8"));
    assert.equal(onDisk.source, "java");
    assert.ok(onDisk.entries.some((e) => e.name === "streamingGetListZip" && e.status === "skipped"), "the map survives the run for the operator and the resume");
  });
});

test("runAgent: the hold is scoped — RECKON_ALLOW_PARTIAL_PORT lifts it, and a non-port run never sees it", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_FACADE, "utf8");
    const lifted = await drivePort(cwd, {
      calls: [{ name: "write_file", args: { path: "pkg/client.go", content: GO_PARTIAL } }],
      summaries: ["Partial port, accepted by the operator."],
      env: { RECKON_ALLOW_PARTIAL_PORT: "1" }
    });
    assert.equal(lifted.result.reliability.holdCounts["port-coverage"] ?? 0, 0, "the lift flag is honoured");
    assert.equal(lifted.result.portMap.missingCount, 1, "but the map still tells the truth");
  });
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_FACADE, "utf8");
    const tdd = await drivePort(cwd, {
      calls: [{ name: "write_file", args: { path: "pkg/client.go", content: GO_PARTIAL } }],
      summaries: ["Done."],
      method: "tdd"
    });
    assert.equal(tdd.result.portMap ?? null, null, "no port methodology, no map, no hold");
  });
});

test("isLanguageFile routes the read exemption to source files only", () => {
  assert.equal(isLanguageFile("src/EcmClient.java", "java"), true);
  assert.equal(isLanguageFile("pkg/client.go", "java"), false);
  assert.equal(isLanguageFile("pkg/client.go", "go"), true);
});

// --- the live T1 catch (v3.90.1) ---------------------------------------------------------------------------------
// The first LIVE run of migration mode ported the Java facade to an idiomatic `export class StoreClient` with
// methods — and the extractor saw only the class line. Every correctly ported method read as MISSING, the hold
// refused 16 symbols that existed, the model declared `PORT-MAP: getItem -> StoreClient.getItem` (rejected too:
// qualified names did not resolve), and then burnt 15+ iterations reverse-engineering the refusal — the per-turn
// reasoning log showed it verbatim. Fixture below mirrors the produced artifact's shape.
const LIVE_JS_CLASS = [
  "import { ItemClient } from './ItemClient.js';",
  "",
  "export class StoreClient {",
  "  constructor(itemClient) {",
  "    if (!(itemClient instanceof ItemClient)) {",
  "      throw new TypeError('StoreClient requires an ItemClient instance');",
  "    }",
  "    this.itemClient = itemClient;",
  "  }",
  "",
  "  getItem(uuid, jwtToken = null) {",
  "    return this.itemClient.get(uuid, jwtToken);",
  "  }",
  "",
  "  async streamingExportItem(uuid, range, jwtToken) {",
  "    return this.itemClient.export(uuid, range, jwtToken);",
  "  }",
  "}",
  "",
  "class Hidden {",
  "  secret() { return 1; }",
  "}"
].join(String.fromCharCode(10));

test("LIVE T1 CATCH: methods of an exported JS class are target surface; hidden classes and noise are not", () => {
  const names = publicSurface(LIVE_JS_CLASS, "javascript").map((e) => `${e.name}:${e.kind}`);
  assert.ok(names.includes("StoreClient:type"));
  assert.ok(names.includes("getItem:method"), "the method the hold refused as missing while it sat on disk");
  assert.ok(names.includes("streamingExportItem:method"), "async methods too");
  assert.ok(!names.some((n) => n.startsWith("constructor")), "a constructor is not an operation");
  assert.ok(!names.some((n) => n.startsWith("if")), "control flow is not a method");
  assert.ok(!names.some((n) => n.startsWith("secret")), "an unexported class stays out — the under-collect bias");

  // The java facade now reconciles clean against the class-based port, with no declarations at all.
  const index = buildTargetIndex([LIVE_JS_CLASS], "javascript");
  const surface = [
    { name: "getItem", kind: "method", file: "StoreClient.java" },
    { name: "streamingExportItem", kind: "method", file: "StoreClient.java" }
  ];
  assert.equal(reconcileMigrationMap(surface, index, parsePortDeclarations("")).missing.length, 0);
});

test("LIVE T1 CATCH: the qualified PORT-MAP the model actually wrote resolves via its last segment", () => {
  const index = buildTargetIndex([LIVE_JS_CLASS], "javascript");
  const rec = reconcileMigrationMap(
    [{ name: "fetchItem", kind: "method", file: "F.java" }],
    index,
    parsePortDeclarations("PORT-MAP: fetchItem -> StoreClient.getItem")
  );
  assert.equal(rec.entries[0].status, "ported");
  assert.equal(rec.entries[0].target, "getItem");
  // And a qualified phantom still fails — the leaf must EXIST.
  const phantom = reconcileMigrationMap(
    [{ name: "fetchItem", kind: "method", file: "F.java" }],
    index,
    parsePortDeclarations("PORT-MAP: fetchItem -> StoreClient.noSuch")
  );
  assert.equal(phantom.missing.length, 1);
});

// --- language parity (v3.91.0) -----------------------------------------------------------------------------------
// Measured before fixing: kotlin / csharp / ruby / php were DETECTABLE targets with NO extractor — a correct
// port read as all-missing, and every PORT-MAP was rejected against an empty index (the T1 defect, by
// construction, for four languages at once). The invariant: the set of languages the intent detector can NAME
// and the set of languages with an extractor are the SAME set, proven on a correct two-op port in each.
test("EVERY detectable target extracts a correct port cleanly — no language-tier surprises", () => {
  const nl = String.fromCharCode(10);
  const PORTS = {
    go: ["package s", "func GetItem(id string) error { return nil }", "func DeleteItem(id string) error { return nil }"].join(nl),
    javascript: ["export class C {", "  getItem(id) { return id; }", "  deleteItem(id) { return id; }", "}"].join(nl),
    typescript: ["export class C {", "  getItem(id: string) { return id; }", "  deleteItem(id: string) { return id; }", "}"].join(nl),
    python: ["def get_item(id):", "    return id", "", "def delete_item(id):", "    return id"].join(nl),
    rust: ["pub fn get_item(id: &str) {}", "pub fn delete_item(id: &str) {}"].join(nl),
    kotlin: ["class C {", "    fun getItem(id: String): String = id", "    fun deleteItem(id: String) {}", "}"].join(nl),
    csharp: ["public class C {", "    public string GetItem(string id) { return id; }", "    public void DeleteItem(string id) {}", "}"].join(nl),
    ruby: ["class C", "  def get_item(id)", "    id", "  end", "  def delete_item(id)", "  end", "end"].join(nl),
    php: ["<?php", "class C {", "    public function getItem($id) { return $id; }", "    public function deleteItem($id) {}", "}"].join(nl)
  };
  const SURFACE = [
    { name: "getItem", kind: "method", file: "F.java" },
    { name: "deleteItem", kind: "method", file: "F.java" }
  ];
  for (const lang of Object.keys(PORT_LANGUAGES)) {
    if (lang === "java") continue; // java is the canonical SOURCE; its extractor is pinned above
    assert.ok(PORTS[lang], `no correct-port fixture for ${lang} — add one WITH its extractor, never an alias alone`);
    const syms = publicSurface(PORTS[lang], lang);
    assert.ok(syms.length >= 2, `${lang}: a correct port must yield surface, got ${syms.length}`);
    const rec = reconcileMigrationMap(SURFACE, buildTargetIndex([PORTS[lang]], lang), parsePortDeclarations(""));
    assert.equal(rec.missing.length, 0, `${lang}: the hold would refuse a CORRECT port — the tier-2 defect`);
  }
});

test("hasExtractor covers every named language, and the runtime guard exists for the day it does not", async () => {
  const { hasExtractor } = await import("../scripts/lib/migration-map.mjs");
  for (const lang of Object.keys(PORT_LANGUAGES)) {
    assert.ok(hasExtractor(lang), `${lang} is detectable but has no extractor — the hold would become a wall`);
  }
  const agent = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.ok(agent.includes("!hasExtractor(intent.source) || !hasExtractor(intent.target)"), "the shipped guard");
  assert.ok(agent.includes("the coverage hold is OFF (undecidable is not evidence)"), "and it says so out loud");
});

test("T1-bis CATCH: placeholder drift is not contract drift — static segments decide", () => {
  const nl = String.fromCharCode(10);
  const source = [{ file: "ItemClient.java", text: ['u("/items/%s/export");', 'v("/items/%s");', 'w("/gone/%s");'].join(nl) }];
  const target = ["const url = `/items/${id}/export`;" , "const one = `/items/${id}`;"].join(nl);
  const missing = missingContractLiterals(source, [target]);
  assert.deepEqual(missing.map((m) => m.literal), ["/gone/%s"], "the ported paths match through the placeholder; the truly absent one still fires");
  // A literal with no placeholders keeps exact matching — segments never dilute it.
  const exact = missingContractLiterals([{ file: "F.java", text: 'x("/quotas");' }], ["nothing here"]);
  assert.deepEqual(exact.map((m) => m.literal), ["/quotas"]);
});

// FEEDBACK (migration benchmark A2 §2): the JS extractor recognised 3 of the 9 real export forms — only
// inline declarations. As a TARGET that made the index empty, so the hold's only exit was "declare all 33
// skipped" (a rubber stamp; the map on disk said "ported": 0 about a port scoring 98.5% on a held-out
// corpus). As a SOURCE, commonmark.js surfaced ONE symbol — a 65-line polyfill — while Parser and the four
// renderers were invisible, so a port could omit XmlRenderer and the hold would not notice.
test("LIVE A2 CATCH: every real export form is surface — the report's 9-form table plus the whole-module idiom", () => {
  const cases = [
    ["export function f(){}", ["f"]],
    ["export class C {}", ["C"]],
    ["export const f = () => {};", ["f"]],
    ["export default Parser;\nclass Parser {\n  parse(x) { return x; }\n}", ["Parser", "parse"]],
    ["export { a, b };\nfunction a(){}\nfunction b(){}", ["a", "b"]],
    ['export { default as Node } from "./node.js";', ["Node"]],
    ["module.exports.x = fn;", ["x"]],
    ["exports.y = fn;", ["y"]],
    ["module.exports = { a, b };", ["a", "b"]],
    // the fifth form beside the report's four — commonmark's per-file idiom, `module.exports = Node;`
    ["module.exports = Parser;\nclass Parser {\n  parse(x) { return x; }\n  render(y) { return y; }\n}", ["Parser", "parse", "render"]]
  ];
  for (const [src, want] of cases) {
    const names = publicSurface(src, "javascript").map((e) => e.name);
    for (const w of want) assert.ok(names.includes(w), `${JSON.stringify(src.split("\n")[0])}: expected ${w} in ${JSON.stringify(names)}`);
  }
  // A referenced class gates through its methods (type stays informational), a barrel name gates as callable:
  const barrel = publicSurface('export { default as Node } from "./node.js";', "javascript");
  assert.deepEqual(barrel, [{ name: "Node", kind: "export" }], "a re-export barrel's names ARE the public API");
});

test("LIVE A2 CATCH: the A1 rubber-stamp scenario reconciles as PORTED now — CommonJS is a visible target", () => {
  // The exact shape the model blanket-skipped 29 times: module.exports.skipComment in js/index.js while the
  // checker's index stayed empty. The python source symbol resolves against the CJS export mechanically.
  const target = "module.exports.skipComment = skipComment;\nmodule.exports.skipChars = skipChars;\nfunction skipComment(s){}\nfunction skipChars(s){}\n";
  const surface = [
    { name: "skip_comment", kind: "func", file: "src/x.py" },
    { name: "skip_chars", kind: "func", file: "src/x.py" }
  ];
  const rec = reconcileMigrationMap(surface, buildTargetIndex([target], "javascript"), parsePortDeclarations(""));
  assert.equal(rec.missing.length, 0, "no false MISSING — the hold is not a rubber stamp");
  assert.equal(rec.entries.filter((e) => e.status === "ported").length, 2);
});

// FEEDBACK (migration benchmark A2 §6): both python anchors sat at column 0, so `class Parser:` was a bare
// informational type and its methods were never seen — NOTHING gated a class-based API. Same treatment the
// JS extractor got in T1: methods of top-level classes are surface; only the first indent level counts.
test("LIVE A2 CATCH: python class methods are surface — and gate — while private and nested stay out", () => {
  const py = "class Parser:\n    def parse(self, text): ...\n    async def finalize(self, block): ...\n    def _internal(self): ...\n\n    class Inner:\n        def deep(self): ...\n\ndef top(x): ...\n";
  const syms = publicSurface(py, "python");
  const names = syms.map((e) => e.name);
  assert.ok(names.includes("parse") && names.includes("finalize"), "methods extracted (async too)");
  assert.equal(syms.find((e) => e.name === "parse")?.kind, "method", "a method gates — it is callable");
  assert.ok(!names.includes("_internal"), "private stays out");
  assert.ok(!names.includes("deep"), "a nested class's internals stay out — the under-collect bias holds");
  // The compounding defect from the report: JS source class -> python target. The method now exists on BOTH
  // sides, so omitting it is finally visible:
  const jsSource = publicSurface("module.exports = Parser;\nclass Parser {\n  parse(x) { return x; }\n}", "javascript");
  const full = reconcileMigrationMap(jsSource, buildTargetIndex([py], "python"), parsePortDeclarations(""));
  assert.equal(full.missing.length, 0, "a complete class port reconciles");
  const gutted = reconcileMigrationMap(jsSource, buildTargetIndex(["class Parser:\n    def other(self): ...\n"], "python"), parsePortDeclarations(""));
  assert.ok(gutted.missing.some((e) => e.name === "parse"), "omitting a ported class's method is HELD now");
});

// FEEDBACK (operator, after benchmark A3): "the collapse from A1 to A3 comes from attempting the whole task
// at once — plan blocks of no more than 3-4k lines, migrate sequentially, decompose a block that grew; each
// block needs its own gate plus one product gate." The plan is DERIVED (never model-guessed) and the sequence
// is DRIVEN by the existing gate-chain machinery — nothing below invents an orchestrator.
const mkFile = (name, lines, importLine = "") =>
  ({ file: name, text: (importLine ? importLine + "\n" : "") + Array.from({ length: lines - (importLine ? 1 : 0) }, (_, i) => `line ${i}`).join("\n") });

test("planPortBlocks: dependency-first order, file-atomic packing, oversized files stand alone", () => {
  const files = [
    mkFile("src/app.py", 1200, "from lib.core import boot"),
    mkFile("lib/core.py", 1000),
    mkFile("lib/huge.py", 4500),
    mkFile("lib/util.py", 900)
  ];
  const blocks = planPortBlocks(files, { maxLines: 3000 });
  const flat = blocks.flatMap((b) => b.files);
  assert.ok(flat.indexOf("lib/core.py") < flat.indexOf("src/app.py"), "a dependency is ported before its dependent");
  const huge = blocks.find((b) => b.files.includes("lib/huge.py"));
  assert.deepEqual(huge.files, ["lib/huge.py"], "a file over the cap is its own block — files are atomic");
  assert.equal(huge.oversized, true, "…and flagged, not silently accepted");
  for (const b of blocks) {
    assert.ok(b.oversized || b.lines <= 3000, `block within the cap (got ${b.lines})`);
    assert.equal(b.key, b.files[0], "the block's identity is its first file — stable across resumes");
  }
  assert.deepEqual(planPortBlocks(files, { maxLines: 3000 }), blocks, "deterministic: a resume recomputes the same plan");
  assert.deepEqual(planPortBlocks([], {}), []);
});

test("planPortBlocks: a block that failed a full run splits on the next plan — the attempts counter is the only memory", () => {
  const files = [mkFile("a.py", 1400), mkFile("b.py", 1400), mkFile("c.py", 1000)];
  const base = planPortBlocks(files, { maxLines: 3000 });
  assert.equal(base.length, 2, "baseline: two blocks");
  const split = planPortBlocks(files, { maxLines: 3000, attempts: { [base[0].key]: 1 } });
  assert.ok(split.length > base.length, "the failed block decomposed further");
  assert.deepEqual(split.flatMap((b) => b.files), base.flatMap((b) => b.files), "same files, same order — only finer");
  const untouched = planPortBlocks(files, { maxLines: 3000, attempts: { "never-failed.py": 3 } });
  assert.deepEqual(untouched, base, "attempts for an unknown key change nothing");
});

test("block gates: scaffolding-free runners only, and the chain is blocks + the product gate last", () => {
  assert.deepEqual(blockGate("python", 2), { path: "reckon_port_tests/test_block_2.py", command: "python reckon_port_tests/test_block_2.py" });
  assert.deepEqual(blockGate("javascript", 1), { path: "reckon_port_tests/block_1.test.mjs", command: "node --test reckon_port_tests/block_1.test.mjs" });
  assert.equal(blockGate("rust", 1), null, "no scaffolding-free runner — stated, not guessed");
  assert.equal(blockGate("go", 1), null, "go without a located module has no honest command — see the go tests below");

  const blocks = [{ files: ["a.py"], lines: 10, key: "a.py" }, { files: ["b.py"], lines: 10, key: "b.py" }];
  const chain = synthesizePortGateChain({ blocks, targetLang: "python", operatorChain: [{ name: "product", command: "python -m pytest" }] });
  assert.equal(chain.length, 3);
  assert.deepEqual(chain.map((s) => s.name), ["port-block-1", "port-block-2", "product"], "each block its own gate, the product gate last — the operator direction verbatim");
  assert.equal(synthesizePortGateChain({ blocks, targetLang: "python", operatorChain: [{ name: "a", command: "x" }, { name: "b", command: "y" }] }), null, "an explicit multi-step chain is the operator's sequencing — never overridden");
  assert.equal(synthesizePortGateChain({ blocks: [blocks[0]], targetLang: "python", operatorChain: [] }), null, "one block needs no decomposition");
  assert.equal(synthesizePortGateChain({ blocks, targetLang: "rust", operatorChain: [] }), null, "unsupported target synthesizes nothing");
  assert.equal(synthesizePortGateChain({ blocks, targetLang: "go", operatorChain: [] }), null, "…and go with no module directory is exactly as unsupported");
  const gateless = synthesizePortGateChain({ blocks, targetLang: "python", operatorChain: [] });
  assert.deepEqual(gateless.map((s) => s.name), ["port-block-1", "port-block-2"], "no product gate given — block gates still stand");
});

test("the block brief names exact paths and the sequence rule; the split promise is stated", () => {
  const blocks = [{ files: ["lib/core.py", "lib/util.py"], lines: 1900, key: "lib/core.py" }, { files: ["src/app.py"], lines: 1200, key: "src/app.py" }];
  const brief = renderPortBlocksBrief(blocks, "python");
  assert.match(brief, /Port the blocks IN ORDER/);
  assert.match(brief, /Block 1 \(~1900 source lines\): lib\/core\.py, lib\/util\.py/);
  assert.match(brief, /reckon_port_tests\/test_block_1\.py/);
  assert.match(brief, /the next resume will\s+split that block automatically/);
});

test("block state survives the map rebuild, and the attempts round-trip works", () => {
  withTempWorkspace((cwd) => {
    const blocks = [{ files: ["a.py"], lines: 10, key: "a.py" }];
    writeBlocksSection(cwd, blocks);
    assert.equal(bumpBlockAttempt(cwd, "a.py"), 1);
    assert.equal(bumpBlockAttempt(cwd, "a.py"), 2);
    assert.deepEqual(readBlockAttempts(cwd), { "a.py": 2 });
    // The agent rewrites the map on every finish attempt — the block state must be CARRIED, not clobbered:
    writeMigrationMap(cwd, { source: "javascript", target: "python", reconciled: { ported: 1, skipped: 0, missing: [], entries: [] } });
    const data = JSON.parse(fs.readFileSync(migrationMapPath(cwd), "utf8"));
    assert.equal(data.blockAttempts["a.py"], 2, "attempts survive the rebuild");
    assert.equal(data.blocks.length, 1, "the plan survives the rebuild");
    assert.equal(data.ported, 1, "…and the coverage payload is intact");
    assert.deepEqual(readBlockAttempts(cwd + "-missing"), {}, "no map -> no attempts, no throw");
  });
});


test("recordBlockFailure / blockWithSameFailure: same hash returns the other key; different hash returns null", () => {
  withTempWorkspace((cwd) => {
    writeBlocksSection(cwd, [{ files: ["a.py"], lines: 10, key: "a.py" }]);
    assert.ok(recordBlockFailure(cwd, "a.py", { hash: "h1", step: "port-block-1" }));
    assert.equal(blockWithSameFailure(cwd, "b.py", "h1"), "a.py");
    assert.equal(blockWithSameFailure(cwd, "a.py", "h1"), null, "same key is not another block");
    assert.equal(blockWithSameFailure(cwd, "b.py", "h2"), null);
    assert.ok(recordBlockFailure(cwd, "b.py", { hash: "h2", step: "port-block-2" }));
    assert.equal(blockWithSameFailure(cwd, "c.py", "h1"), "a.py");
    assert.equal(blockWithSameFailure(cwd, "c.py", "h2"), "b.py");
  });
});

test("THE WIRING: the companion synthesizes the chain, appends the brief, and bumps the failed block", () => {
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes('import { extractReferencedPaths, resolveReferencedPath } from "./lib/anchor-check.mjs";'), "the path helpers exist by name");
  assert.ok(companion.includes("request.gateChain = chain;"), "the synthesized chain becomes THE chain");
  assert.ok(companion.includes("renderPortBlocksBrief(blocks, intent.target, { moduleDir: goModule })"), "the plan is put in front of the model");
  assert.ok(companion.includes('String(runEnv?.RECKON_PORT_BLOCKS ?? "").trim() !== "0"'), "the opt-out is honoured");
  assert.ok(companion.includes("writeBlocksSection(workspaceRoot, blocks);"), "the plan is persisted for the operator");
  assert.ok(companion.includes("/^(?:port|spec)-block-(\\d+)(?:\\.\\d+)?$/"), "the failed step — a whole block or an oversized block's part — is matched by NAME");
  assert.ok(companion.includes("bumpBlockAttempt(workspaceRoot, blockKey)") || companion.includes("bumpBlockAttempt(workspaceRoot, sequencedBlocks[idx].key)"), "a red block marks itself for the split");
  // v3.172.0 (OpenResearch repair cap): the import alone is not the wiring — the companion must ASK the map
  // whether another block already failed with this hash, and answer a hit by naming it instead of bumping.
  // Calibration found the name-only pin green with the call replaced by `null`.
  assert.ok(companion.includes("blockWithSameFailure(workspaceRoot, blockKey, sig.hash)"), "same-hash block failures are looked up by the failing step's signature");
  assert.ok(companion.includes("The block was not marked for splitting."), "…and a hit is named, not split");
  assert.ok(companion.includes("recordBlockFailure(workspaceRoot, blockKey, sig)"), "…while a new failure is recorded for the next block to compare against");
  assert.equal(DEFAULT_PORT_BLOCK_LINES, 3000, "under the last measured-good size (A2: 3 295 lines at 97.7%)");
});

// FEEDBACK (QA v3.97 §3/§4, verified on the real parse5 tree — 4 blocks, 9 615 lines planned, 0 unplanned,
// dependency order correct on every critical pair): two coupled defects. §3: the block plan and the port
// budget derived their file list from `surface.entries` — files that yielded a recognised symbol — leaving
// 40% of parse5 (the tokenizer included) in no block while the directive said "do not touch a later block's
// files". §4: the dependency graph keyed files by BASENAME, so four `index.ts` files collapsed onto one
// arbitrary survivor and a dependent could be ordered ahead of its dependency.
test("QA v3.97 §4: path-keyed dependency graph — four index.ts files no longer collapse", () => {
  const tree = [
    { file: "src/index.ts", text: "import { Parser } from './parser/index.js';\nimport { serialize } from './serializer/index.js';\nexport { Parser };\n" },
    { file: "src/parser/index.ts", text: "import { Tokenizer } from '../tokenizer/index.js';\nimport { defaultTreeAdapter } from '../tree-adapters/default.js';\nexport class Parser {}\n" + "x\n".repeat(200) },
    { file: "src/tokenizer/index.ts", text: "import { CODE_POINTS } from '../common/unicode.js';\nexport class Tokenizer {}\n" + "y\n".repeat(150) },
    { file: "src/serializer/index.ts", text: "import { TAG_NAMES } from '../common/html.js';\nexport function serialize() {}\n" },
    { file: "src/tree-adapters/default.ts", text: "export const defaultTreeAdapter = {};\n" },
    { file: "src/common/unicode.ts", text: "export const CODE_POINTS = {};\n" },
    { file: "src/common/html.ts", text: "export const TAG_NAMES = {};\n" }
  ];
  const blocks = planPortBlocks(tree, { maxLines: 300 });
  const order = blocks.flatMap((b) => b.files);
  const at = (f) => order.indexOf(f);
  for (const f of tree.map((t) => t.file)) assert.ok(at(f) >= 0, `${f} is in some block — nothing vanishes`);
  assert.ok(at("src/tokenizer/index.ts") < at("src/parser/index.ts"), "tokenizer before the parser that imports it");
  assert.ok(at("src/tree-adapters/default.ts") < at("src/parser/index.ts"), "tree adapter before the parser");
  assert.ok(at("src/parser/index.ts") < at("src/index.ts"), "the root barrel comes AFTER the modules it re-exports — the §4 counterexample");
  assert.ok(at("src/common/unicode.ts") < at("src/tokenizer/index.ts"), "python-style leaf first");
});

test("QA v3.97 §4: an ambiguous basename maps to nothing; a unique one still matches by word", () => {
  // Two files named util — a bare mention must not pick an arbitrary survivor.
  const ambiguous = [
    { file: "a/util.py", text: "def a(): ...\n" },
    { file: "b/util.py", text: "def b(): ...\n" },
    { file: "main.py", text: "import util\ndef main(): ...\n" }
  ];
  const blocks = planPortBlocks(ambiguous, { maxLines: 10 });
  assert.equal(blocks.flatMap((b) => b.files).length, 3, "all files planned regardless");
  // A unique basename keeps the old whole-word behaviour (languages without quoted specifiers):
  const unique = [
    { file: "lib/helper.rs", text: "pub fn help() {}\n" },
    { file: "main.rs", text: "use crate::helper;\nfn main() {}\n" + "z\n".repeat(50) }
  ];
  const order2 = planPortBlocks(unique, { maxLines: 20 }).flatMap((b) => b.files);
  assert.ok(order2.indexOf("lib/helper.rs") < order2.indexOf("main.rs"), "unique-basename fallback still orders deps first");
});

test("QA v3.97 §3: the work list is the source, not the extraction result", () => {
  withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    // One file with a recognisable export, one whose exports ride a form nobody recognises.
    fs.writeFileSync(path.join(cwd, "src", "seen.ts"), "export function seen() {}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src", "unseen.ts"), "const x = {};\nweirdExportForm(x);\n", "utf8");
    const referenced = ["src/seen.ts", "src/unseen.ts", "README.md"];
    const files = portSourceFiles(cwd, "typescript", referenced);
    assert.deepEqual(files.sort(), ["src/seen.ts", "src/unseen.ts"], "brief-named source files, language-filtered — the symbol-less file is WORK too");
    // With no referenced files, the tracked tree is the source (git-less temp dir → degrade to empty, never throw):
    assert.ok(Array.isArray(portSourceFiles(cwd, "typescript", [])), "no-brief path returns a list, not a throw");
  });
  // THE WIRING — both consumers read the work list from portSourceFiles, with the surface as last resort:
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes("const sourceFiles = portSourceFiles(workspaceRoot, intent.source, referenced);"), "the block planner's list");
  const agent = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.ok(agent.includes("const workFiles = portSourceFiles(workspaceRoot, intent.source, referenced);"), "the budget/literals list");
  assert.ok(agent.includes("portSourceFiles\n} from \"./migration-map.mjs\";") || /portSourceFiles[\s\S]{0,40}\} from "\.\/migration-map\.mjs";/.test(agent), "imported by name");
});

// OPERATOR QUESTIONS (after v3.98): "решена ли проблема — нет тестов; большие файлы больше блока?"
// Both were half-holes, both are contracts now. (1) An oversized file stays ONE block — file atomicity, the
// tester's §BD2 invariant, holds — but gains PARTS by its public symbols, each part with its own gate step;
// a red part doubles the slicing on the next resume through the same attempts counter that used to skip
// single-file blocks entirely. (2) When no scaffolding-free runner exists for the target, or the brief
// explicitly declines tests, the decomposition survives as a DIRECTIVE-ONLY plan instead of vanishing.
test("oversized file: one block, symbol PARTS, each with its own gate; attempts double the slicing", () => {
  const big = { file: "src/parser/index.ts", text: "export function seed() {}\n" + "x\n".repeat(6500) };
  const small = { file: "src/common/html.ts", text: "export const TAG_NAMES = {};\n" + "y\n".repeat(100) };
  const surfaceByFile = new Map([
    ["src/parser/index.ts", [
      { name: "parse", kind: "export" }, { name: "append", kind: "method" }, { name: "insert", kind: "method" },
      { name: "reset", kind: "method" }, { name: "flush", kind: "method" }, { name: "close", kind: "method" },
      { name: "ParserOptions", kind: "type" }
    ]],
    ["src/common/html.ts", [{ name: "TAG_NAMES", kind: "export" }]]
  ]);
  const blocks = planPortBlocks([small, big], { maxLines: 3000, surfaceByFile });
  const parted = blocks.find((b) => b.oversized);
  assert.ok(parted, "the oversized block exists");
  assert.equal(blocks.flatMap((b) => b.files).filter((f) => f === "src/parser/index.ts").length, 1, "file atomicity holds — ONE block, parts INSIDE it");
  assert.equal(parted.parts.length, 3, "ceil(6501/3000) = 3 parts");
  assert.deepEqual(parted.parts.flatMap((p) => p.symbols).sort(), ["append", "close", "flush", "insert", "parse", "reset"], "callable symbols split; the type stays informational");
  // A red part doubles the slicing — the promise that used to dead-end on single-file blocks:
  const finer = planPortBlocks([small, big], { maxLines: 3000, surfaceByFile, attempts: { [parted.key]: 1 } });
  assert.equal(finer.find((b) => b.oversized).parts.length, 6, "attempts=1 doubles ceil(2*3)=6 parts (capped by symbol count)");
  // No known symbols -> the block stays whole and flagged (undecidable is not evidence):
  const blind = planPortBlocks([small, { ...big, file: "src/opaque.ts" }], { maxLines: 3000 });
  assert.equal(blind.find((b) => b.oversized).parts, undefined, "no surface, no parts — stated, not guessed");
});

test("parts expand into the chain as their own steps; blockGate sanitizes the part index", () => {
  const blocks = [
    { files: ["a.ts"], lines: 100, key: "a.ts" },
    { files: ["big.ts"], lines: 6500, key: "big.ts", oversized: true, parts: [{ symbols: ["x"] }, { symbols: ["y"] }, { symbols: ["z"] }] }
  ];
  const chain = synthesizePortGateChain({ blocks, targetLang: "python", operatorChain: [{ name: "product", command: "python -m pytest -q" }] });
  assert.deepEqual(chain.map((s) => s.name), ["port-block-1", "port-block-2.1", "port-block-2.2", "port-block-2.3", "product"]);
  assert.equal(blockGate("python", "2.3").path, "reckon_port_tests/test_block_2_3.py", "a dot in the index never reaches the filename");
  const brief = renderPortBlocksBrief(blocks, "python");
  assert.match(brief, /Part 2\.2 — symbols: y/);
  assert.match(brief, /test_block_2_2\.py/);
});

// ── the hollow type: a counterpart that exists and carries nothing ─────────────────────────────────────────
// FEEDBACK (reviewer, ECM Java→Go port): "FileInfoDTO, ZipFileInfoDTO, ZipEntryInfoDTO — empty structs. After
// upload you cannot read the uuid." Coverage called them ported, twice over: matching is by NAME, and types are
// excluded from the hold entirely. Neither exclusion covers a counterpart that EXISTS and is EMPTY.
test("typeShapes: fields and emptiness, for the two languages where the answer is unambiguous", () => {
  const java = typeShapes(
    [
      "public class FileInfoDTO {",
      "    private String uuid;",
      "    private java.util.List<String> tags = new ArrayList<>();",
      "    public String getUuid() { return uuid; }",
      "}",
      "public class Empty {",
      "    // ported later",
      "}",
      "public record Point(int x, int y) {}"
    ].join("\n"),
    "java"
  );
  assert.equal(java.get("FileInfoDTO").fields, 2, "a method is not a field — the declaration ends at `;`");
  assert.equal(java.get("FileInfoDTO").empty, false);
  // v3.155.0: the shape carries the field NAMES too (the thin check compares them one by one); an empty type
  // has none, and says so with an empty list rather than an absent key.
  assert.deepEqual(java.get("Empty"), { fields: 0, names: [], empty: true }, "a comment is not content");
  assert.equal(java.get("Point").fields, 2, "a record carries its state in the header");
  assert.equal(java.get("Point").empty, false, "…so an empty BODY does not make it empty");

  const go = typeShapes(
    ["type FileInfoDTO struct{}", "type Full struct {", "\tUUID string `json:\"uuid\"`", "\tName string", "}"].join("\n"),
    "go"
  );
  assert.deepEqual(go.get("FileInfoDTO"), { fields: 0, names: [], empty: true });
  assert.equal(go.get("Full").fields, 2);
  assert.equal(go.get("Full").empty, false);
  assert.equal(go.get("Missing"), undefined, "a type that is not a struct has no shape — and no finding");
  assert.equal(typeShapes("class X { int a; }", "python").size, 0, "no reader, no claim");
});

test("reconcile: a ported type whose counterpart is EMPTY is hollow — and abstains when either side is unknown", () => {
  const surface = [{ name: "FileInfoDTO", kind: "type", file: "src/FileInfoDTO.java" }];
  const index = buildTargetIndex(["type FileInfoDTO struct{}"], "go");
  const sourceShapes = new Map([["FileInfoDTO", { fields: 3, empty: false }]]);
  const hollow = reconcileMigrationMap(surface, index, undefined, { sourceShapes });
  assert.equal(hollow.entries[0].status, "ported", "the name IS there — that is the whole problem");
  assert.equal(hollow.entries[0].hollow, true);
  assert.deepEqual(hollow.hollow.map((h) => h.name), ["FileInfoDTO"]);

  const full = reconcileMigrationMap(surface, buildTargetIndex(["type FileInfoDTO struct {\n\tUUID string\n}"], "go"), undefined, { sourceShapes });
  assert.equal(full.hollow.length, 0, "a populated counterpart is simply ported");

  // Abstention, both directions: not knowing the shape is not knowing it is wrong.
  assert.equal(reconcileMigrationMap(surface, index, undefined, {}).hollow.length, 0, "no source shapes — no finding");
  const emptySource = new Map([["FileInfoDTO", { fields: 0, empty: true }]]);
  assert.equal(reconcileMigrationMap(surface, index, undefined, { sourceShapes: emptySource }).hollow.length, 0, "an empty source type ports to an empty one");
  // A METHOD is never hollow — the check is about state a type carries.
  const asMethod = [{ name: "FileInfoDTO", kind: "method", file: "src/x.java" }];
  assert.equal(reconcileMigrationMap(asMethod, index, undefined, { sourceShapes }).hollow.length, 0);
});

const JAVA_DTO = [
  "public class FileInfoDTO {",
  "    private String uuid;",
  "    private String fileName;",
  "",
  "    public String getUuid() { return uuid; }",
  "}"
].join("\n");

test("runAgent: `port-hollow-type` — the name is there and the data is not, so finish is held", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_DTO, "utf8");
    const { result, bodies } = await drivePort(cwd, {
      // Every symbol has a counterpart — coverage is satisfied — and the struct is empty.
      calls: [{ name: "write_file", args: { path: "pkg/client.go", content: "package ecm\n\ntype FileInfoDTO struct{}\n\nfunc GetUuid() string { return \"\" }\n" } }],
      summaries: ["Ported the client.", "Ported the client.", "Ported the client.", "Ported the client."]
    });
    assert.ok((result.reliability.holdCounts["port-hollow-type"] ?? 0) >= 1, "the hold fired through a real run");
    assert.ok(bodies.some((b) => b.includes("EMPTY counterpart")), "the refusal reached the model");
    assert.ok(bodies.some((b) => b.includes("FileInfoDTO")), "…naming the type");
    assert.equal(result.portMap.hollowCount, 1);
    const onDisk = JSON.parse(fs.readFileSync(migrationMapPath(cwd), "utf8"));
    assert.equal(onDisk.hollow, 1, "the operator's map records it too");
    assert.ok(onDisk.entries.some((e) => e.name === "FileInfoDTO" && e.hollow === true));
  });
});

test("runAgent: a populated counterpart is not held — the check has to be able to stay quiet", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Facade.java"), JAVA_DTO, "utf8");
    const { result } = await drivePort(cwd, {
      calls: [
        {
          name: "write_file",
          args: {
            path: "pkg/client.go",
            content: "package ecm\n\ntype FileInfoDTO struct {\n\tUUID string\n\tFileName string\n}\n\nfunc GetUuid() string { return \"\" }\n"
          }
        }
      ],
      summaries: ["Ported the client.", "Ported the client.", "Ported the client.", "Ported the client."]
    });
    assert.equal(result.reliability.holdCounts["port-hollow-type"] ?? 0, 0, "an alarm that fires on the honest case reports nothing");
    assert.equal(result.portMap.hollowCount, 0);
  });
});

// FEEDBACK (operator, after the ECM field run): every Go port ran DIRECTIVE-ONLY, so the v3.97.0 direction —
// "acceptance of a large task cannot rest on one gate" — was unavailable for the language actually being ported
// to. Go is the one target whose test command depends on WHERE go.mod is: a path outside the main module is not
// a package, and the field layout put the module in `go/`.
test("go block gates: the command depends on where go.mod is, and the module must be established first", () => {
  assert.deepEqual(blockGate("go", 1, { moduleDir: "" }), {
    path: "reckon_port_tests/block_1/block_test.go",
    command: "go test ./reckon_port_tests/block_1/",
    pkg: "block_1"
  }, "a module at the workspace root needs no -C at all");
  assert.deepEqual(blockGate("go", "2.3", { moduleDir: "go" }), {
    path: "go/reckon_port_tests/block_2_3/block_test.go",
    command: "go -C go test ./reckon_port_tests/block_2_3/",
    pkg: "block_2_3"
  }, "the field layout: a nested module, reached without a shell `cd` whose && is a PowerShell parse error");
  assert.equal(blockGate("go", 1, { moduleDir: "./go/" }).command, "go -C go test ./reckon_port_tests/block_1/", "a decorated dir normalises");
  // Each block owns a DIRECTORY, because `go test <dir>` runs every test file in it: one shared directory
  // would let block 2's gate pass on block 1's tests — a step that cannot tell "this block works" from
  // "an earlier one did".
  const one = blockGate("go", 1, { moduleDir: "" });
  const two = blockGate("go", 2, { moduleDir: "" });
  assert.notEqual(one.command, two.command);
  assert.ok(!two.command.includes("block_1"), "block 2's gate cannot see block 1's directory");
});

test("goModuleDir: root, nested, ambiguous, absent — and ambiguity is not a guess", () => {
  return withTempWorkspace((cwd) => {
    assert.equal(goModuleDir(cwd), null, "no go.mod anywhere — nothing to say");
    fs.mkdirSync(path.join(cwd, "go"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "go", "go.mod"), "module example.com/x\n", "utf8");
    assert.equal(goModuleDir(cwd), "go", "one level down is found");
    fs.mkdirSync(path.join(cwd, "svc"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "svc", "go.mod"), "module example.com/y\n", "utf8");
    assert.equal(goModuleDir(cwd), null, "two modules — picking one would be a guess");
    fs.writeFileSync(path.join(cwd, "go.mod"), "module example.com/root\n", "utf8");
    assert.equal(goModuleDir(cwd), "", "a root module wins outright, whatever is below it");
    assert.equal(goModuleDir(null), null);
    assert.equal(goModuleDir(path.join(cwd, "does-not-exist")), null, "an unreadable tree abstains, never throws");
  });
});

test("go chain + brief: the blocks gate, and the model is told what a Go block test has to be", () => {
  const blocks = [
    { files: ["src/main/java/A.java"], lines: 2000, key: "A.java" },
    { files: ["src/main/java/B.java"], lines: 2000, key: "B.java" }
  ];
  const chain = synthesizePortGateChain({
    blocks,
    targetLang: "go",
    operatorChain: [{ name: "product", command: "go test ./..." }],
    moduleDir: "go"
  });
  assert.deepEqual(chain.map((s) => s.name), ["port-block-1", "port-block-2", "product"]);
  assert.equal(chain[0].command, "go -C go test ./reckon_port_tests/block_1/");
  assert.equal(chain[2].command, "go test ./...", "the operator's product gate still runs last, unchanged");

  const brief = renderPortBlocksBrief(blocks, "go", { moduleDir: "go" });
  assert.match(brief, /go\/reckon_port_tests\/block_1\/block_test\.go/, "the exact path, not a shape to infer");
  assert.match(brief, /package block_<n>/, "its own package, matching the directory");
  assert.match(brief, /module path declared in\s+go\.mod/, "how to reach the code it must test");
  assert.match(brief, /does\s+not count for this one/, "…and why the directory matters");
  // The Go paragraph is Go's: a python plan must not carry it.
  assert.doesNotMatch(renderPortBlocksBrief(blocks, "python"), /package block_<n>/);
});

test("THE WIRING: the companion ESTABLISHES the Go preconditions rather than assuming them", () => {
  // A synthesized gate that cannot run turns every Go port red — strictly worse than the directive-only plan it
  // replaces. So the module location and the toolchain are checked, and the reason is said out loud when they
  // fail, because "no `go` toolchain on PATH" is a sentence an operator can act on.
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes("const dir = goModuleDir(workspaceRoot);"), "the module is located, not assumed");
  assert.ok(companion.includes('binaryAvailable("go", ["version"], { cwd: workspaceRoot })'), "the toolchain is probed");
  assert.ok(companion.includes("minor >= 20"), "`go -C` landed in Go 1.20 — the nested case requires it");
  assert.ok(companion.includes("moduleDir: goModule"), "and the result is what the chain is built from");
  assert.ok(companion.includes("goReason ||"), "the directive-only line names the reason it could not");
});

test("directive-only blocks: losing the gates is no reason to lose the plan", () => {
  const blocks = [
    { files: ["a.go"], lines: 2000, key: "a.go" },
    { files: ["b.go"], lines: 2000, key: "b.go" }
  ];
  assert.equal(synthesizePortGateChain({ blocks, targetLang: "go", operatorChain: [] }), null, "no scaffolding-free runner for go — no synthesized gates");
  const brief = renderPortBlocksBrief(blocks, "go", { gated: false });
  assert.match(brief, /No per-block gate could be synthesized/);
  assert.match(brief, /the WORK PLAN/);
  assert.ok(!brief.includes("test file:"), "no phantom test paths in the ungated form");
  assert.match(brief, /Port the blocks IN ORDER/);
  // THE WIRING: the companion falls through to the directive-only branch instead of dropping the plan,
  // and an operator who declined tests is never handed gates that demand them.
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes("const testsDeclined = semantics?.wantsTests === false;"), "declined tests are honoured");
  assert.ok(companion.includes("renderPortBlocksBrief(blocks, intent.target, { gated: false })"), "the ungated brief ships on the fallback path");
  assert.ok(companion.includes("DIRECTIVE-ONLY"), "and says so out loud");
});

// FEEDBACK (QA v3.100 §3, the fix that unlocks two residuals): a TypeScript return-type annotation made a
// method invisible — `onCharacter(token: CharacterToken): void {}` extracted NOTHING, so a typed class read
// as one symbol, the coverage hold held on class names instead of the API, and v3.99.0's symbol parts could
// not slice the very file they were built for (18 methods, 1 symbol seen). The report's own table, pinned:
test("QA v3.100 §3: typed TS methods are surface — the report's four-row table, plus modifiers and generics", () => {
  const P = (line) => publicSurface("export class P {\n" + line + "\n}\n", "typescript").map((s) => s.name + ":" + s.kind);
  assert.deepEqual(P("  parse(html) { return 1; }"), ["P:type", "parse:method"], "untyped keeps working");
  assert.deepEqual(P("  onCharacter(token: CharacterToken): void { }"), ["P:type", "onCharacter:method"]);
  assert.deepEqual(P("  switchToPlaintextParsing(): void { }"), ["P:type", "switchToPlaintextParsing:method"]);
  assert.deepEqual(P("  onEndTag(token: TagToken, x?: boolean): void { }"), ["P:type", "onEndTag:method"]);
  assert.deepEqual(P("  public async load<T>(src: string): Promise<Map<string, T[]>> { }"), ["P:type", "load:method"], "modifiers, generics, generic return");
  assert.deepEqual(P("  private _err(token: Token): void { }"), ["P:type"], "typed private stays out — the under-collect bias");
  assert.deepEqual(P("  protected cleanup(): void { }"), ["P:type"], "protected stays out too");
});

test("QA v3.100 §4 unlocked: symbol parts engage on a typed oversized file", () => {
  const methods = Array.from({ length: 14 }, (_, i) => "  m" + i + "(token: Tok): void { }").join("\n");
  const big = { file: "src/parser/index.ts", text: "export class Parser {\n" + methods + "\n}\n" + "x\n".repeat(3700) };
  const small = { file: "src/common/html.ts", text: "export const TAG_NAMES = {};\n" };
  const surfaceByFile = new Map(
    [big, small].map((f) => [f.file, publicSurface(f.text, "typescript").map((e) => ({ ...e, file: f.file }))])
  );
  const blocks = planPortBlocks([small, big], { maxLines: 3000, surfaceByFile });
  const parted = blocks.find((b) => b.oversized);
  assert.equal(parted.parts.length, 2, "ceil(lines/cap)=2 parts — the feature reaches the file that motivated it");
  assert.equal(parted.parts.flatMap((p) => p.symbols).length, 14, "all typed methods sliced");
});

test("QA v3.100 BI2: the planner is self-sufficient — no surface map needed, the extension names the language", () => {
  // The tester's reproduction passed no surfaceByFile and got 0 parts. A planner that only works when the
  // caller remembers an optional argument is the file-list lesson one layer up. Explicit map wins, then
  // sourceLang, then the file's own extension.
  const nl = String.fromCharCode(10);
  const methods = Array.from({ length: 14 }, (_, i) => "  m" + i + "(token: Tok): void { }").join(nl);
  const big = { file: "src/parser/index.ts", text: "export class Parser {" + nl + methods + nl + "}" + nl + ("x" + nl).repeat(3700) };
  const bare = planPortBlocks([big], { maxLines: 3000 });
  assert.equal(bare[0].parts.length, 2, "no options beyond the cap — parts still engage");
  const viaLang = planPortBlocks([{ ...big, file: "src/parser/index.weird" }], { maxLines: 3000, sourceLang: "typescript" });
  assert.equal(viaLang[0].parts.length, 2, "an explicit sourceLang covers an unknown extension");
  assert.equal(planPortBlocks([{ ...big, file: "src/parser/index.weird" }], { maxLines: 3000 })[0].parts, undefined,
    "unknown extension and no lang -> whole and flagged, stated not guessed");
});

// Tester pin BQ1: a C# `using` produced no dependency edge — "using" never hit the \b after "use", and a
// namespace is a DECLARATION to index, not a path to resolve. The window must be ported before the
// presenter that uses its namespace; an ambiguous namespace maps to nothing, same rule as basenames.
test("BQ1: C# using + Java import resolve through declared namespaces; ambiguity maps to nothing", () => {
  const tree = [
    { file: "src/Presenter.cs", text: "using App.Views;\nnamespace App.Presenters { public class P { } }\n" + "p\n".repeat(60) },
    { file: "src/Window.cs", text: "namespace App.Views { public class Window { } }\n" + "w\n".repeat(60) },
    { file: "src/Main.java", text: "package app.main;\nimport app.core.Engine;\nclass Main {}\n" + "m\n".repeat(60) },
    { file: "src/Engine.java", text: "package app.core;\nclass Engine {}\n" + "e\n".repeat(60) }
  ];
  const order = planPortBlocks(tree, { maxLines: 80 }).flatMap((b) => b.files);
  assert.ok(order.indexOf("src/Window.cs") < order.indexOf("src/Presenter.cs"), "the window is ported before the presenter that uses its namespace");
  assert.ok(order.indexOf("src/Engine.java") < order.indexOf("src/Main.java"), "java package imports resolve the same way");
  // Two files declaring one namespace: never guess an owner.
  const ambiguous = [
    { file: "a.cs", text: "namespace Shared { }\n" + "a\n".repeat(30) },
    { file: "b.cs", text: "namespace Shared { }\n" + "b\n".repeat(30) },
    { file: "c.cs", text: "using Shared;\n" + "c\n".repeat(30) }
  ];
  const blocks = planPortBlocks(ambiguous, { maxLines: 10 });
  assert.equal(blocks.flatMap((b) => b.files).length, 3, "everything still plans; the ambiguous edge simply does not exist");
});
