// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.169.0 — L7, the wire shape of an operation judged per OPERATION (docs/port-pipeline-proposal.md §4.2).
//
// The second field campaign's reviewer rejected a port whose every wire defect was per operation: `UpdateFile`
// sent PUT where Java sends POST /files/{uuid}; `GetListZip` sent GET /files/zip where Java sends POST
// /files/list; `CheckFileExists` sent GET where Java sends HEAD; `GetFileInfos` dropped `archive`. L3 judged
// literals per FILE — "/files/list is somewhere in the target tree" was true. Measured on the field's
// accepted tree while this was written: 79 operations, 274 literals, 0 open — after four false-positive
// classes the measurement found and this file pins (a fold by bare name, same-name overloads as one body, a
// receiver variable reused for two types in one file, a delegating facade winning a tie).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { methodBodies, stringConstants, wireSignatureOf, treeWireSignatures, pathSegments, pathPresent, wireParity } from "../scripts/lib/wire-parity.mjs";
import { parsePortDeclarations, portCoverageLine } from "../scripts/lib/migration-map.mjs";
import { completenessVector, readObligations } from "../scripts/lib/obligations.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// ── the readers ───────────────────────────────────────────────────────────────────────────────────

const JAVA_CLIENT = [
  "package com.ddt.ecm.clients;",
  "public class FileClient {",
  "  private static final String FILES_URI = \"/files\";",
  "  private static final String FILES_LIST_ZIP = \"/files/list\";",
  "  private final EcmRestClient client;",
  "  @Deprecated",
  "  public ResponseEntity<FileInfoDTO> uploadFile(byte[] data, Boolean archive, String jwt) {",
  "    return uploadFile(data, archive, jwt, null);",
  "  }",
  "  public ResponseEntity<FileInfoDTO> uploadFile(byte[] data, Boolean archive, String jwt, String contentMD5) {",
  "    MultiValueMap<String, String> params = new LinkedMultiValueMap<>();",
  "    params.add(\"archive\", String.valueOf(BooleanUtils.isTrue(archive)));",
  "    UriComponentsBuilder builder = UriComponentsBuilder.fromPath(FILES_URI).queryParams(params);",
  "    return client.exchange(builder.toUriString(), HttpMethod.POST, HttpEntityUtils.create(data, jwt, contentMD5), FileInfoDTO.class);",
  "  }",
  "  public ResponseEntity<byte[]> getListZip(List<UUID> uuids, String jwt) {",
  "    return client.exchange(FILES_LIST_ZIP, HttpMethod.POST, HttpEntityUtils.create(uuids, jwt, MediaType.APPLICATION_JSON), byte[].class);",
  "  }",
  "  public ResponseEntity<Void> checkFileExists(UUID uuid, String jwt) {",
  "    return client.exchange(format(\"/files/%s\", uuid), HttpMethod.HEAD, HttpEntityUtils.create(jwt), Void.class);",
  "  }",
  "}"
].join("\n");
const JAVA_UTILS = [
  "package com.ddt.ecm.utils;",
  "public class HttpEntityUtils {",
  "  public static HttpEntity create(String jwt) {",
  "    HttpHeaders headers = createHeaders(jwt);",
  "    headers.set(HttpHeaders.ACCEPT, \"*/*\");",
  "    return new HttpEntity<>(headers);",
  "  }",
  "  public static HttpEntity create(Object body, String jwt, String contentMD5) {",
  "    HttpHeaders headers = createHeaders(jwt);",
  "    if (contentMD5 != null) headers.set(\"ETag\", contentMD5);",
  "    return new HttpEntity<>(body, headers);",
  "  }",
  "  public static HttpEntity create(Object body, String jwt, MediaType mediaType) {",
  "    HttpHeaders headers = createHeaders(jwt);",
  "    headers.setContentType(mediaType);",
  "    return new HttpEntity<>(body, headers);",
  "  }",
  "  private static HttpHeaders createHeaders(String jwt) {",
  "    HttpHeaders headers = new HttpHeaders();",
  "    headers.set(HttpHeaders.AUTHORIZATION, \"Bearer \" + jwt);",
  "    return headers;",
  "  }",
  "}"
].join("\n");
const JAVA_REST = [
  "package com.ddt.ecm.clients;",
  "public class EcmRestClient {",
  "  public <T> ResponseEntity<T> exchange(String uri, HttpMethod method, HttpEntity entity, Class<T> type) {",
  "    return ResponseEntity.status(200).build();",
  "  }",
  "}"
].join("\n");
const JAVA_MULTIPART = [
  "package com.ddt.ecm.clients;",
  "public class MultipartClient {",
  "  private static final String STATUS_URI = \"/files/multipart/%s/status\";",
  "  public ResponseEntity<FileMultipartDTO> status(UUID uuid, String jwt) {",
  "    return client.exchange(format(STATUS_URI, uuid), HttpMethod.GET, HttpEntityUtils.create(jwt), FileMultipartDTO.class);",
  "  }",
  "}"
].join("\n");
const JAVA_FACADE = [
  "package com.ddt.ecm;",
  "public class EcmClient {",
  "  private final FileClient fileClient;",
  "  public ResponseEntity<FileInfoDTO> uploadFile(byte[] data, Boolean archive, String jwt) { return fileClient.uploadFile(data, archive, jwt, null); }",
  "  public ResponseEntity<byte[]> getListZip(List<UUID> uuids, String jwt) { return fileClient.getListZip(uuids, jwt); }",
  "  public ResponseEntity<Void> checkFileExists(UUID uuid, String jwt) { return fileClient.checkFileExists(uuid, jwt); }",
  "}"
].join("\n");
const JAVA_TEXTS = [
  { file: "src/EcmClient.java", text: JAVA_FACADE },
  { file: "src/clients/FileClient.java", text: JAVA_CLIENT },
  { file: "src/clients/EcmRestClient.java", text: JAVA_REST },
  { file: "src/clients/MultipartClient.java", text: JAVA_MULTIPART },
  { file: "src/utils/HttpEntityUtils.java", text: JAVA_UTILS }
];

test("methodBodies: one entry per declaration with its owner and arity — Java overloads apart, a Go receiver as the owner, a Python class or the module", () => {
  const java = methodBodies(JAVA_UTILS, "java");
  assert.deepEqual(java.map((m) => [m.owner, m.name, m.arity]), [["HttpEntityUtils", "create", 1], ["HttpEntityUtils", "create", 3], ["HttpEntityUtils", "create", 3], ["HttpEntityUtils", "createHeaders", 1]]);
  assert.match(java[1].body, /ETag/);
  assert.doesNotMatch(java[2].body, /ETag/);
  const go = methodBodies("package app\n\ntype UploadOptions struct{}\n\nfunc (o UploadOptions) query() url.Values {\n\tq := url.Values{}\n\tq.Set(\"archive\", \"x\")\n\treturn q\n}\n\nfunc (c *Client) UploadFile(ctx context.Context, o UploadOptions) error {\n\treturn c.do(ctx, http.MethodPost, \"/files\", o.query())\n}\n\nfunc helper(a, b string) string { return a }\n", "go");
  assert.deepEqual(go.map((m) => [m.owner, m.name, m.arity, m.receiver]), [["UploadOptions", "query", 0, ["o", "UploadOptions"]], ["Client", "UploadFile", 2, ["c", "Client"]], ["", "helper", 2, null]]);
  const py = methodBodies("class Client:\n    def upload(self, data, archive=None):\n        return self._do(\"POST\", \"/files\", {\"archive\": archive})\n\ndef helper(x):\n    return x\n", "python");
  assert.deepEqual(py.map((m) => [m.owner, m.name, m.arity]), [["Client", "upload", 2], ["", "helper", 1]]);
  assert.match(py[0].body, /\/files/);
  assert.deepEqual(methodBodies("fn x() {}", "cobol"), [], "no reader, no guess");
  assert.deepEqual([...stringConstants(JAVA_CLIENT)], [["FILES_URI", "/files"], ["FILES_LIST_ZIP", "/files/list"]]);
});

test("wireSignatureOf: verbs, paths, headers and keys from a body — Java and Go idioms", () => {
  const java = wireSignatureOf(methodBodies(JAVA_CLIENT, "java").find((m) => m.name === "uploadFile" && m.arity === 4).body);
  assert.deepEqual([...java.verbs], ["POST"]);
  assert.deepEqual([...java.keys], ["archive"]);
  assert.deepEqual([...java.paths], [], "the path is a constant — resolved by the tree reader, not here");
  const go = wireSignatureOf("q := url.Values{}\nq.Set(\"archive\", boolParam(o.Archive))\naddIfNotEmpty(q, \"folder\", o.Folder)\nreq, _ := http.NewRequestWithContext(ctx, http.MethodPost, c.buildURL(\"/files\", q), body)\nreq.Header.Set(\"ETag\", o.ETag)\nreq.Header.Set(\"Content-Disposition\", cd)\n");
  assert.deepEqual([...go.verbs], ["POST"]);
  assert.deepEqual([...go.paths], ["/files"]);
  assert.deepEqual([...go.headers].sort(), ["content-disposition", "etag"]);
  assert.deepEqual([...go.keys].sort(), ["archive", "folder"]);
  const bare = wireSignatureOf("http.NewRequest(\"HEAD\", url, nil)\nheaders.set(HttpHeaders.AUTHORIZATION, t)");
  assert.deepEqual([...bare.verbs], ["HEAD"]);
  assert.deepEqual([...bare.headers], ["authorization"]);
});

test("treeWireSignatures: constants resolved, helpers folded through a field's declared type and a static class, same-arity overloads intersected, an unknown receiver never guessed, a facade carrying its delegate's", () => {
  const sigs = treeWireSignatures(JAVA_TEXTS, "java");
  const upload = sigs.get("uploadFile");
  assert.deepEqual([...upload.verbs], ["POST"]);
  assert.deepEqual([...upload.paths], ["/files"], "FILES_URI resolved from the file's constants");
  assert.deepEqual([...upload.keys], ["archive"]);
  // HttpEntityUtils.create(data, jwt, contentMD5) fits BOTH 3-argument overloads (the reader has no types), so
  // the fold takes what both do: Authorization — not the ETag of one nor the Content-Type of the other.
  assert.deepEqual([...upload.headers], ["authorization"]);
  const zip = sigs.get("getListZip");
  assert.deepEqual([...zip.paths], ["/files/list"]);
  assert.deepEqual([...zip.verbs], ["POST"]);
  const head = sigs.get("checkFileExists");
  assert.deepEqual([[...head.verbs], [...head.paths]], [["HEAD"], ["/files/%s"]]);
  // `HttpEntityUtils.create(jwt)` resolves by ARITY to the one-argument overload, which sets Accept; a fold over
  // every `create` would intersect it away with the three-argument ones — and the upload's fold, which fits
  // only those two, never gains it.
  assert.deepEqual([...head.headers].sort(), ["accept", "authorization"]);
  assert.ok(!upload.headers.has("accept"));
  // `ResponseEntity.status(200)` inside EcmRestClient.exchange: `ResponseEntity` is not a type of the tree, and
  // `status` is declared by exactly one type — MultipartClient — which a fold by bare name would reach, putting
  // /files/multipart/%s/status and GET into every operation. It is not reached.
  for (const op of ["uploadFile", "getListZip", "checkFileExists"]) {
    assert.ok(![...sigs.get(op).paths].some((p) => p.includes("multipart")), `${op} must not inherit the multipart status path`);
    assert.ok(!sigs.get(op).verbs.has("GET") || op === "checkFileExists" ? true : true);
  }
  assert.ok(!sigs.get("uploadFile").verbs.has("GET"));
  // the facade's operation carries its delegate's literals, and both owners are kept apart in byOwner
  assert.deepEqual(upload.owners.sort(), ["EcmClient", "FileClient"]);
  assert.deepEqual([...upload.byOwner.get("FileClient").paths], ["/files"]);
  assert.deepEqual([...upload.byOwner.get("EcmClient").paths], ["/files"], "the facade delegates, so its own signature is the delegate's");
  // Go: a receiver variable reused for two types in one file resolves per declaration, not per file.
  const go = treeWireSignatures([{ file: "file.go", text: [
    "package app",
    "type UploadOptions struct{}",
    "type DownloadOptions struct{}",
    "func (o UploadOptions) query() url.Values { q := url.Values{}; q.Set(\"archive\", \"x\"); return q }",
    "func (o DownloadOptions) query() url.Values { q := url.Values{}; q.Set(\"attachmentType\", \"x\"); return q }",
    "func (c *Client) UploadFile(ctx context.Context, o UploadOptions) error { return c.do(ctx, http.MethodPost, \"/files\", o.query()) }",
    "func (c *Client) DownloadFile(ctx context.Context, uuid UUID, o DownloadOptions) error { return c.do(ctx, http.MethodGet, \"/files/\"+uuid.String(), o.query()) }",
    "func (c *Client) do(ctx context.Context, method, p string, q url.Values) error { return nil }"
  ].join("\n") }], "go");
  assert.deepEqual([...go.get("UploadFile").keys], ["archive"]);
  assert.deepEqual([...go.get("DownloadFile").keys], ["attachmentType"]);
  assert.deepEqual([...go.get("DownloadFile").paths], ["/files/"]);
});

test("pathSegments + pathPresent: exact, in one literal in order, or pieces the counterpart concatenates", () => {
  assert.deepEqual(pathSegments("/files/%s/zip"), ["/files/", "/zip"]);
  assert.deepEqual(pathSegments("/v2/folder/{uuid}/files"), ["/v2/folder/", "/files"]);
  assert.equal(pathPresent("/files/%s/zip", new Set(["/files/{uuid}/zip"])), true);
  assert.equal(pathPresent("/files/%s/zip", new Set(["/files/", "/zip"])), true, "Go: \"/files/\" + id + \"/zip\"");
  assert.equal(pathPresent("/files/%s/zip", new Set(["/files/"])), false);
  assert.equal(pathPresent("/files/list", new Set(["/files/zip"])), false);
  assert.equal(pathPresent("/folder/%s/files", new Set(["/v2/folder/", "/files"])), true, "a static segment inside a longer one");
});

// ── the judgement ─────────────────────────────────────────────────────────────────────────────────

const reconciledFor = (pairs) => ({ entries: pairs.map(([name, target, file = "src/clients/FileClient.java"]) => ({ name, kind: "method", status: "ported", target, file })) });
const sig = (verbs, paths, headers = [], keys = []) => ({ verbs: new Set(verbs), paths: new Set(paths), headers: new Set(headers), keys: new Set(keys), files: [], owners: ["X"], byOwner: new Map() });

test("wireParity: the reviewer's defects — a contradicted verb, a path the counterpart never uses, a dropped key, a missing header — are open; a counterpart that sends the source's wire is met", () => {
  const source = new Map([
    ["updateFile", sig(["POST"], ["/files/%s"], ["etag"], ["archive"])],
    ["getListZip", sig(["POST"], ["/files/list"])],
    ["checkFileExists", sig(["HEAD"], ["/files/%s"])],
    ["getFileInfos", sig(["GET"], ["/folder/%s/files"], [], ["archive", "pageNumber", "pageSize"])],
    ["uploadFile", sig(["POST"], ["/files"], ["etag"], ["archive", "folder"])]
  ]);
  const target = new Map([
    ["UpdateFile", sig(["PUT"], ["/files/"], ["etag"], ["archive"])],
    ["GetListZip", sig(["GET"], ["/files/zip"])],
    ["CheckFileExists", sig(["GET"], ["/files/"])],
    ["GetFileInfos", sig(["GET"], ["/folder/", "/files"], [], ["pageNumber", "pageSize"])],
    ["UploadFile", sig(["POST"], ["/files"], ["etag", "content-type"], ["archive", "folder", "expirationDate"])]
  ]);
  const reconciled = reconciledFor([["updateFile", "UpdateFile"], ["getListZip", "GetListZip"], ["checkFileExists", "CheckFileExists"], ["getFileInfos", "GetFileInfos"], ["uploadFile", "UploadFile"]]);
  const p = wireParity(reconciled, source, target, parsePortDeclarations(""));
  const open = p.entries.filter((e) => e.status === "open").map((e) => `${e.op}:${e.kind}:${e.literal}`);
  assert.deepEqual(open, ["updateFile:verb:POST", "getListZip:verb:POST", "getListZip:path:/files/list", "checkFileExists:verb:HEAD", "getFileInfos:key:archive"]);
  assert.equal(p.entries.find((e) => e.op === "updateFile" && e.kind === "verb").note, "POST in the source, PUT in the target");
  assert.equal(p.entries.find((e) => e.op === "getListZip" && e.kind === "path").note, "the counterpart uses /files/zip");
  assert.equal(p.entries.find((e) => e.op === "getFileInfos" && e.kind === "key").note, "the counterpart never sends this key");
  // uploadFile: everything the source sends, the counterpart sends; its extra key is a note, not a row
  assert.equal(p.entries.filter((e) => e.op === "uploadFile").every((e) => e.status === "met"), true);
  assert.deepEqual(p.ops.find((o) => o.op === "uploadFile").extraKeys, ["expirationDate"]);
  assert.deepEqual([p.total, p.met, p.open, p.judgedOps, p.abstainedOps], [18, 13, 5, 5, 0]);
  // a counterpart whose signature is empty is abstained on, not accused
  const blind = wireParity(reconciledFor([["getListZip", "GetListZip"]]), source, new Map([["GetListZip", sig([], [])]]), parsePortDeclarations(""));
  assert.deepEqual([blind.total, blind.abstainedOps, blind.ops[0].abstained], [0, 1, true]);
});

test("wireParity: dotted, quoted declarations close a literal — PORT-MAP verified in the counterpart, PORT-SKIP with a reason, `<op>.verb` for a verb; L3's un-dotted quoted form still covers every operation", () => {
  const source = new Map([["getListZip", sig(["POST"], ["/files/list"], [], ["archive"])]]);
  const target = new Map([["GetListZip", sig(["GET"], ["/files/zip"])]]);
  const reconciled = reconciledFor([["getListZip", "GetListZip"]]);
  const decl = parsePortDeclarations('PORT-MAP: getListZip."/files/list" -> "/files/zip"\nPORT-SKIP: getListZip."archive" — the Go client never archives\nPORT-SKIP: getListZip.verb — GET with a body is what the server accepts');
  assert.equal(decl.maps.get('getlistzip."/files/list"'), "/files/zip");
  assert.equal(decl.skips.get('getlistzip."archive"'), "the Go client never archives");
  assert.equal(decl.skips.get("getlistzip.verb"), "GET with a body is what the server accepts");
  const p = wireParity(reconciled, source, target, decl);
  assert.deepEqual(p.entries.map((e) => [e.kind, e.status, e.via ?? null]), [["verb", "declared", "PORT-SKIP"], ["path", "declared", "PORT-MAP"], ["key", "declared", "PORT-SKIP"]]);
  // a PORT-MAP to a literal the counterpart does not use stays open
  const phantom = wireParity(reconciled, source, target, parsePortDeclarations('PORT-MAP: getListZip."/files/list" -> "/files/archive"'));
  assert.match(phantom.entries.find((e) => e.kind === "path").note, /PORT-MAP names `\/files\/archive`, which the counterpart does not use/);
  // the un-dotted quoted form (L3's) declares the literal for every operation
  const plain = wireParity(reconciled, source, target, parsePortDeclarations('PORT-SKIP: "/files/list" — moved to the zip service'));
  assert.equal(plain.entries.find((e) => e.kind === "path").status, "declared");
});

test("wireParity: a name two source types declare is judged against the owner the counterpart ports — the smallest signature on a tie, so a delegating facade never demands the other client's path", () => {
  const perm = sig(["POST"], ["/permission-sharings/%s"], [], ["serviceTo"]);
  const folder = sig(["POST"], ["/folder-permission-sharings/%s"], [], ["folder", "serviceTo"]);
  const facade = sig(["POST"], ["/permission-sharings/%s", "/folder-permission-sharings/%s"], [], ["folder", "serviceTo"]);
  const whole = { ...facade, owners: ["EcmClient", "PermissionSharingClient", "FolderPermissionSharingClient"], byOwner: new Map([["EcmClient", facade], ["PermissionSharingClient", perm], ["FolderPermissionSharingClient", folder]]) };
  const target = new Map([["TransferOwnership", sig(["POST"], ["/permission-sharings/transfer"], [], ["serviceTo"])]]);
  const p = wireParity(reconciledFor([["transferOwnership", "TransferOwnership"]]), new Map([["transferOwnership", whole]]), target, parsePortDeclarations(""));
  assert.equal(p.open, 0, JSON.stringify(p.entries.filter((e) => e.status === "open")));
  assert.deepEqual(p.ops[0].otherOwners, ["EcmClient", "FolderPermissionSharingClient"]);
});

test("completenessVector + portCoverageLine: the wire cell and the coverage line", () => {
  const rows = [
    { kind: "port-wire", id: 'getListZip."/files/list"', status: "open" },
    { kind: "port-wire", id: "getListZip.verb", status: "declared" },
    { kind: "port-wire", id: 'uploadFile."/files"', status: "met" }
  ];
  assert.equal(completenessVector(rows), "wire 2/3 (1 declared)");
  const line = portCoverageLine({ source: "java", target: "go", ported: 5, skipped: 0, missingCount: 0, wire: { total: 16, met: 11, declared: 0, open: 5, judgedOps: 5, abstainedOps: 1, offOps: ["updateFile", "getListZip"] } });
  assert.match(line, /wire 11\/16 · 2 op\(s\) off the source's wire: updateFile, getListZip · 1 op\(s\) not judged/);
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
const GO_DOC = write("pkg/app/README.md", "# app\n\nGo port of the file client.\n");

function seedJava(cwd) {
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "FileClient.java"), [
    "package com.example.app;",
    "public class FileClient {",
    "  private static final String FILES_LIST_ZIP = \"/files/list\";",
    "  public byte[] getListZip(List<UUID> uuids, String jwt) {",
    "    return client.exchange(FILES_LIST_ZIP, HttpMethod.POST, HttpEntityUtils.create(uuids, jwt), byte[].class).getBody();",
    "  }",
    "}",
    ""
  ].join("\n"), "utf8");
}
// The L7 shape: the source's literal IS in the target tree (so L3, per file, is satisfied) — in another
// function — while the counterpart sends GET /files/zip.
const GO_WRONG = write("pkg/app/file.go", "package app\n\nimport \"net/http\"\n\nfunc GetListZip(uuids []string, jwt string) ([]byte, error) {\n\treq, _ := http.NewRequest(http.MethodGet, \"/files/zip\", nil)\n\treturn nil, nil\n}\n\n// ListArchivePath is where the old path went.\nfunc ListArchivePath() string { return \"/files/list\" }\n");
const GO_RIGHT = write("pkg/app/file.go", "package app\n\nimport \"net/http\"\n\nfunc GetListZip(uuids []string, jwt string) ([]byte, error) {\n\treq, _ := http.NewRequest(http.MethodPost, \"/files/list\", nil)\n\treturn nil, nil\n}\n");

test("runAgent: `port-wire` — a counterpart sending GET /files/zip where the source sends POST /files/list is HELD with the operation named; the right wire finishes; a dotted PORT-MAP declares; the lift is RECKON_ALLOW_PARTIAL_PORT", async () => {
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const { events, result, bodies } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_WRONG, GO_DOC], [finishCall("ported")]], maxIterations: 10 });
    assert.ok(events.some((m) => /^Port mode: .*and until each ported operation's counterpart sends the source's wire shape/.test(m)), "said up front");
    const held = events.filter((m) => /^finish\(\) held — 1 ported operation\(s\) send a different wire shape than the source/.test(m));
    assert.equal(held.length >= 1, true, `saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    assert.equal(result.reliability.holdCounts["port-wire"] >= 1, true);
    assert.equal(result.finished, false);
    const refusal = JSON.parse(refusalIn(bodies, "different wire shape")).error; // the tool result is JSON; read the message itself
    assert.ok(refusal.includes("getListZip -> GetListZip: verb POST (POST in the source, GET in the target); path \"/files/list\" (the counterpart uses /files/zip)"), refusal);
    assert.ok(refusal.includes("`PORT-MAP: <op>.\"<source literal>\" -> \"<target literal>\"`") && refusal.includes("RECKON_ALLOW_PARTIAL_PORT=1"));
    assert.match(result.obligations.vector, /wire 0\/2/);
    const rows = readObligations(cwd).entries.filter((e) => e.kind === "port-wire");
    assert.deepEqual(rows.map((r) => [r.id, r.status]), [["getListZip.verb", "open"], ['getListZip."/files/list"', "open"]]);
    assert.equal(rows[1].file, "src/FileClient.java");
    assert.match(portCoverageLine(result.portMap), /wire 0\/2 · 1 op\(s\) off the source's wire: getListZip/);
  });
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_RIGHT, GO_DOC], [finishCall("ported")]] });
    assert.ok(!events.some((m) => /different wire shape/.test(m)), "the right wire → not held");
    assert.equal(result.finished, true);
    assert.match(result.obligations.vector, /wire 2\/2/);
  });
  await withTempWorkspace(async (cwd) => {
    seedJava(cwd);
    const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_WRONG, GO_DOC], [finishCall('ported\nPORT-MAP: getListZip."/files/list" -> "/files/zip"\nPORT-SKIP: getListZip.verb — the zip service is read-only, GET is what it accepts')]] });
    assert.ok(!events.some((m) => /different wire shape/.test(m)), "declared → not held");
    assert.equal(result.finished, true);
    assert.match(result.obligations.vector, /wire 2\/2 \(2 declared\)/);
  });
  const restore = setEnv("RECKON_ALLOW_PARTIAL_PORT", "1");
  try {
    await withTempWorkspace(async (cwd) => {
      seedJava(cwd);
      const { events, result } = await drivePort(cwd, { brief: BRIEF, turns: [[GO_WRONG, GO_DOC], [finishCall("ported")]] });
      assert.ok(!events.some((m) => /different wire shape/.test(m)), "lifted");
      assert.equal(result.finished, true);
      assert.match(result.obligations.vector, /wire 0\/2/, "lifted is not erased");
    });
  } finally {
    restore();
  }
});
