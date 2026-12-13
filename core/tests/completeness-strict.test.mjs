// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.170.0 — Stages 3 and 4 of the port pipeline (docs/port-pipeline-proposal.md §4.3, §4.4): `blocked` as a
// ledger status, strict completeness as a verdict reason (`RECKON_COMPLETENESS=strict`; `auto` from the campaign
// tier, strict for a port), and `review --manifest` — the independent review given the manifest as its oracle.
// The field's accepted port said DONE with `types 1/35` — thirty-three DTOs declared away with one PORT-SKIP each.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { OBLIGATION_STATUSES, obligation, completenessVector, readObligations, kindLabel } from "../scripts/lib/obligations.mjs";
import { COMPLETENESS_MODES, STRICT_KINDS, resolveCompletenessMode, strictFindings, strictSummary, describeStrictRow, completenessSignal } from "../scripts/lib/completeness.mjs";
import { buildRunVerdict, verdictLine } from "../scripts/lib/verdict.mjs";
import { renderTaskResult } from "../scripts/lib/render.mjs";
import { applyTier, TIERS } from "../scripts/lib/tiers.mjs";
import { buildPortManifest, writePortManifest, DEFAULT_MANIFEST_NAME } from "../scripts/lib/port-manifest.mjs";
import { readPortManifestFile, buildManifestReviewBlock, buildManifestReviewSystemPrompt, manifestReviewNote, resolveManifestPath } from "../scripts/lib/manifest-review.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace, withModelServer, runCompanion, childEnv } from "./helpers.mjs";

// ── the mode ──────────────────────────────────────────────────────────────────────────────────────

test("resolveCompletenessMode: unset is default; strict is strict; auto is strict for a port and default otherwise; an unknown value is refused by name", () => {
  assert.deepEqual(COMPLETENESS_MODES, ["default", "strict", "auto"]);
  assert.deepEqual(resolveCompletenessMode({}), { mode: "default", source: "unset" });
  assert.deepEqual(resolveCompletenessMode({ RECKON_COMPLETENESS: "strict" }), { mode: "strict", source: "env" });
  assert.deepEqual(resolveCompletenessMode({ RECKON_COMPLETENESS: "default" }, { method: "port" }), { mode: "default", source: "env" });
  assert.deepEqual(resolveCompletenessMode({ RECKON_COMPLETENESS: "auto" }, { method: "port" }), { mode: "strict", source: "auto: a port" });
  assert.deepEqual(resolveCompletenessMode({ RECKON_COMPLETENESS: "auto" }, { method: "tdd" }), { mode: "default", source: "auto: not a port" });
  assert.deepEqual(resolveCompletenessMode({ RECKON_COMPLETENESS: "auto" }), { mode: "default", source: "auto: not a port" });
  assert.throws(() => resolveCompletenessMode({ RECKON_COMPLETENESS: "always" }), /Unknown RECKON_COMPLETENESS 'always'\. Use: default, strict, auto/);
});

test("the campaign tier fills RECKON_COMPLETENESS=auto and nothing else about it; an explicit value wins", () => {
  assert.equal(TIERS.campaign.flags.RECKON_COMPLETENESS, "auto");
  assert.equal(TIERS.deep.flags.RECKON_COMPLETENESS, undefined, "deep is not the campaign");
  const env = {};
  const applied = applyTier("campaign", { env });
  assert.equal(env.RECKON_COMPLETENESS, "auto");
  assert.ok(applied.envApplied.includes("RECKON_COMPLETENESS=auto"));
  const explicit = { RECKON_COMPLETENESS: "default" };
  applyTier("campaign", { env: explicit });
  assert.equal(explicit.RECKON_COMPLETENESS, "default");
});

// ── the status and the findings ───────────────────────────────────────────────────────────────────

test("`blocked` is a ledger status: valid in a row, counted in the vector as judged and not closed, named in the cell", () => {
  assert.deepEqual([...OBLIGATION_STATUSES], ["met", "declared", "claimed", "open", "unjudged", "blocked"]);
  const row = obligation({ kind: "port-type", id: "FolderDTO", status: "blocked", via: "PORT-SKIP", reason: "sibling artifact", note: "blocked: declared nowhere in the tree" });
  assert.equal(row.status, "blocked");
  const rows = [row, { kind: "port-type", id: "A", status: "met" }, { kind: "port-type", id: "B", status: "declared" }, { kind: "port-type", id: "R", status: "unjudged" }];
  assert.equal(completenessVector(rows), "types 2/3 (1 declared, 1 unjudged, 1 blocked)");
  assert.equal(kindLabel("port-wire"), "wire");
});

test("strictFindings: gated kinds only, statuses short of evidence only — blocked first; the summary and the row descriptions", () => {
  assert.deepEqual([...STRICT_KINDS], ["brief-part", "port-op", "port-type", "port-field", "contract", "port-wire", "test-case"]);
  const rows = [
    { kind: "port-type", id: "FolderDTO", status: "blocked", via: "PORT-SKIP", reason: "in a sibling artifact", note: "blocked: declared nowhere in the tree, from com.ddt.ecm.dto; no sources entry" },
    { kind: "port-type", id: "ZipDTO", status: "declared", via: "PORT-SKIP", reason: "unused by the Go client" },
    { kind: "port-type", id: "Alpha", status: "unjudged" },
    { kind: "test-case", id: "shouldUploadZip", status: "open" },
    { kind: "port-wire", id: 'getListZip."/files/list"', status: "open", note: "the counterpart uses /files/zip" },
    { kind: "port-op", id: "uploadFile", status: "met" },
    { kind: "plan-step", id: "step-1", status: "claimed" },
    { kind: "dependency", id: "org.springframework", status: "open" },
    { kind: "judged", id: "j1", status: "open" },
    { kind: "criterion", id: "c1", status: "open" }
  ];
  const f = strictFindings(rows);
  assert.deepEqual(f.rows.map((r) => `${r.kind}:${r.id}:${r.status}`), [
    "port-type:FolderDTO:blocked",
    "port-wire:getListZip.\"/files/list\":open",
    "test-case:shouldUploadZip:open",
    "port-type:ZipDTO:declared"
  ]);
  assert.equal(f.count, 4);
  assert.equal(strictSummary(f), "types 1 blocked, 1 declared · wire 1 open · tests 1 open");
  assert.equal(describeStrictRow(f.rows[0]), "FolderDTO (blocked: declared nowhere in the tree, from com.ddt.ecm.dto; no sources entry)");
  assert.equal(describeStrictRow(f.rows[3]), "ZipDTO (declared: PORT-SKIP — unused by the Go client)");
  assert.equal(describeStrictRow(f.rows[2]), "shouldUploadZip (open)");
  // the signal: null under the default, the findings under strict, the empty ledger under strict is not a reason
  assert.equal(completenessSignal({ env: {}, ledger: { entries: rows } }), null);
  const sig = completenessSignal({ env: { RECKON_COMPLETENESS: "auto" }, method: "port", ledger: { entries: rows }, cap: 2 });
  assert.deepEqual([sig.mode, sig.source, sig.count, sig.summary, sig.rows.length, sig.truncated], ["strict", "auto: a port", 4, "types 1 blocked, 1 declared · wire 1 open · tests 1 open", 2, 2]);
  assert.deepEqual(sig.byKind["port-type"], { total: 2, blocked: 1, open: 0, claimed: 0, declared: 1 });
  assert.equal(completenessSignal({ env: { RECKON_COMPLETENESS: "strict" }, ledger: { entries: [] } }).count, 0);
});

// ── the verdict ───────────────────────────────────────────────────────────────────────────────────

test("buildRunVerdict: under strict, rows short of evidence are ONE named reason with the summary, the first rows and the lift; none under the default or on an empty ledger", () => {
  const rows = [
    { kind: "port-type", id: "FolderDTO", status: "blocked", note: "blocked: declared nowhere in the tree, from com.ddt.ecm.dto; no sources entry in reckon-port-manifest.json" },
    { kind: "test-case", id: "shouldUploadZip", status: "open" },
    { kind: "port-type", id: "ZipDTO", status: "declared", via: "PORT-SKIP", reason: "unused" }
  ];
  const signal = completenessSignal({ env: { RECKON_COMPLETENESS: "strict" }, ledger: { entries: rows } });
  const v = buildRunVerdict({ write: true, gate: { command: "go test ./...", passed: true }, completeness: signal });
  assert.equal(v.done, false);
  assert.equal(v.reasons.length, 1);
  const r = v.reasons[0];
  assert.equal(r.code, "incomplete");
  assert.equal(r.flag, "RECKON_COMPLETENESS=default");
  assert.match(r.text, /^completeness is strict and 3 obligation\(s\) are short of evidence — types 1 blocked, 1 declared · tests 1 open: FolderDTO \(blocked: declared nowhere in the tree/);
  assert.match(r.text, /shouldUploadZip \(open\); ZipDTO \(declared: PORT-SKIP — unused\)/);
  assert.match(r.text, /a declaration is the model's word about the work and a blocked row is the operator's — the DTO source or schema, not another run/);
  const line = verdictLine(v, { gate: { command: "go test ./...", passed: true } });
  assert.match(line, /^Verdict: ❌ NOT DONE — completeness is strict .* \[lift with RECKON_COMPLETENESS=default\]\. Exit gate: ✅ GREEN/);
  // the same rows under the default: no reason
  assert.equal(buildRunVerdict({ write: true, gate: { command: "x", passed: true }, completeness: null }).done, true);
  // strict over a ledger with nothing short of evidence: no reason — and the footer still says which mode judged
  const clean = completenessSignal({ env: { RECKON_COMPLETENESS: "strict" }, ledger: { entries: [{ kind: "port-op", id: "a", status: "met" }] } });
  assert.equal(buildRunVerdict({ write: true, gate: { command: "x", passed: true }, completeness: clean }).done, true);
  // a many-row ledger names the count it did not print
  const many = { entries: Array.from({ length: 50 }, (_, i) => ({ kind: "port-type", id: `T${String(i).padStart(2, "0")}`, status: "open" })) };
  const big = buildRunVerdict({ write: true, completeness: completenessSignal({ env: { RECKON_COMPLETENESS: "strict" }, ledger: many }) });
  assert.match(big.reasons[0].text, /T00 \(open\).*T05 \(open\)(?!.*T06)/);
  assert.match(big.reasons[0].text, /\(\+44 more, in the ledger\)/);
});

test("renderTaskResult: the completeness line says which mode judged, under strict and under the default", () => {
  const base = { verdict: { done: true, gate: "passed", reasons: [], write: true }, gate: { command: "x", passed: true }, write: true, obligations: { vector: "types 0/1 (1 blocked)", file: ".reckon/obligations.json" } };
  const strict = renderTaskResult({ rawOutput: "ok" }, { ...base, completeness: { mode: "strict", source: "auto: a port", count: 0 } });
  assert.match(strict, /ℹ️ Completeness — types 0\/1 \(1 blocked\) · completeness: strict \(auto: a port\) · ledger: \.reckon\/obligations\.json/);
  const dflt = renderTaskResult({ rawOutput: "ok" }, base);
  assert.match(dflt, /ℹ️ Completeness — types 0\/1 \(1 blocked\) · ledger: \.reckon\/obligations\.json/);
  assert.doesNotMatch(dflt, /completeness: strict/);
});

// ── blocked, through runAgent ─────────────────────────────────────────────────────────────────────

function sse(calls) {
  return buildSseResponse([{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }]);
}
const finishCall = (summary) => ({ name: "finish", arguments: JSON.stringify({ summary }) });
const write = (p, content) => ({ name: "write_file", arguments: JSON.stringify({ path: p, content }) });

async function drivePort(cwd, { brief, turns, maxIterations = 12 }) {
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

test("runAgent: a sibling artifact's DTO with no declaration in the tree and no `sources` entry is `blocked` — the model's PORT-SKIP is recorded on the row and does not make it `declared`; a sources entry naming a path in the workspace lifts it, one naming nothing does not", async () => {
  await withTempWorkspace(async (cwd) => {
    seedDomainSource(cwd);
    const goFile = write("pkg/app/alpha.go", "package app\n\nfunc Folder(id string) any { return nil }\nfunc Raw(id string) string { return \"\" }\n");
    const { result } = await drivePort(cwd, { brief: BRIEF, turns: [[goFile, GO_DOC], [finishCall("ported\nPORT-SKIP: FolderDTO — the DTO lives in a sibling artifact we do not have")]] });
    assert.equal(result.finished, true, "the hold accepts the declaration for the finish, as before");
    const row = readObligations(cwd).entries.find((e) => e.kind === "port-type" && e.id === "FolderDTO");
    assert.equal(row.status, "blocked");
    assert.deepEqual([row.via, row.reason], ["PORT-SKIP", "the DTO lives in a sibling artifact we do not have"]);
    assert.match(row.note, /^blocked: FolderDTO is declared nowhere in the tree \(from com\.ddt\.ecm\.dto\) and reckon-port-manifest\.json names no `sources` for it — the model cannot produce its shape; put the DTO sources in the tree, or name them under sources\.dtoSource \/ sources\.schema/);
    assert.match(result.obligations.vector, /types 0\/1 \(2 unjudged, 1 blocked\)/, "blocked is judged and not closed — the declaration does not count it");
  });
  // a `sources.dtoSource` that is in the workspace: the operator supplied the shape — not blocked
  await withTempWorkspace(async (cwd) => {
    seedDomainSource(cwd);
    fs.mkdirSync(path.join(cwd, "dto-src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "dto-src", "README.txt"), "the DTO sources, extracted from the JAR\n", "utf8");
    fs.writeFileSync(path.join(cwd, DEFAULT_MANIFEST_NAME), JSON.stringify({ schemaVersion: 1, source: { lang: "java" }, target: { lang: "go" }, operations: [], sources: { schema: null, dtoSource: "dto-src", fixtures: [] } }), "utf8");
    const goFile = write("pkg/app/alpha.go", "package app\n\nfunc Folder(id string) any { return nil }\nfunc Raw(id string) string { return \"\" }\n");
    const { result } = await drivePort(cwd, { brief: BRIEF, turns: [[goFile, GO_DOC], [finishCall("ported\nPORT-SKIP: FolderDTO — later")]] });
    assert.equal(result.finished, true);
    const row = readObligations(cwd).entries.find((e) => e.kind === "port-type" && e.id === "FolderDTO");
    assert.equal(row.status, "declared", "the shape is available under sources.dtoSource — the declaration stands as a declaration");
  });
  // a `sources.dtoSource` naming a path that is not there is no source
  await withTempWorkspace(async (cwd) => {
    seedDomainSource(cwd);
    fs.writeFileSync(path.join(cwd, DEFAULT_MANIFEST_NAME), JSON.stringify({ schemaVersion: 1, source: { lang: "java" }, target: { lang: "go" }, operations: [], sources: { schema: "ecm-openapi.yaml", dtoSource: null, fixtures: [] } }), "utf8");
    const goFile = write("pkg/app/alpha.go", "package app\n\nfunc Folder(id string) any { return nil }\nfunc Raw(id string) string { return \"\" }\n");
    const { result } = await drivePort(cwd, { brief: BRIEF, turns: [[goFile, GO_DOC], [finishCall("ported")]], maxIterations: 6 });
    assert.equal(result.finished, false, "no declaration, no counterpart: held as before");
    const row = readObligations(cwd).entries.find((e) => e.kind === "port-type" && e.id === "FolderDTO");
    assert.equal(row.status, "blocked");
    assert.match(row.note, /sources\.schema names `ecm-openapi\.yaml`, which is not in the workspace/);
  });
});

// ── review --manifest ─────────────────────────────────────────────────────────────────────────────

function seedPort(cwd) {
  fs.mkdirSync(path.join(cwd, "src", "test"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "pkg", "app"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "FileClient.java"), [
    "package com.ddt.ecm;",
    "import com.ddt.ecm.dto.FolderDTO;",
    "public class FileClient {",
    "  private static final String FILES_LIST_ZIP = \"/files/list\";",
    "  public byte[] getListZip(List<UUID> uuids, String jwt) {",
    "    return client.exchange(FILES_LIST_ZIP, HttpMethod.POST, HttpEntityUtils.create(uuids, jwt), byte[].class).getBody();",
    "  }",
    "  public String describe(FolderDTO f) { return f.getUuid() + f.getName(); }",
    "}",
    ""
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(cwd, "src", "test", "FileClientTest.java"), "package com.ddt.ecm;\npublic class FileClientTest {\n  @Test\n  public void shouldListZip() { new FileClient().getListZip(null, \"j\"); }\n}\n", "utf8");
  fs.writeFileSync(path.join(cwd, "pkg", "app", "file.go"), "package app\n\nimport \"net/http\"\n\nfunc GetListZip(uuids []string, jwt string) ([]byte, error) {\n\treq, _ := http.NewRequest(http.MethodGet, \"/files/zip\", nil)\n\treturn nil, nil\n}\n\nfunc ListArchivePath() string { return \"/files/list\" }\n", "utf8");
}

test("the manifest review block: operations first with the source's wire and the parity verdict, off-wire ones leading, types with used fields, tests with calls, the ledger's rows short of evidence; the note and the system prompt make the manifest the oracle", async () => {
  await withTempWorkspace(async (cwd) => {
    seedPort(cwd);
    const manifest = buildPortManifest(cwd, { source: "java", target: "go", version: "3.170.0", now: new Date("2026-09-15T12:00:00Z") });
    const file = writePortManifest(cwd, manifest);
    assert.deepEqual(readPortManifestFile(file).summary.ops, manifest.summary.ops);
    const ledger = { updated: "2026-09-15T12:01:00.000Z", entries: [{ kind: "port-type", id: "FolderDTO", status: "blocked", note: "blocked: declared nowhere in the tree" }, { kind: "port-op", id: "getListZip", status: "met" }] };
    const { text, stats } = buildManifestReviewBlock(manifest, { ledger, file: DEFAULT_MANIFEST_NAME });
    assert.match(text, /^PORT MANIFEST \(reckon-port-manifest\.json, generated 2026-09-15T12:00:00\.000Z by reckon-agent 3\.170\.0\): java → go · 2 operation\(s\) \(1 ported, 0 declared, 1 open\) · wire 0\/2 · 1 operation\(s\) off the source's wire/);
    assert.match(text, /- getListZip \(src\/FileClient\.java\) -> GetListZip: POST \/files\/list · headers — · keys — · parity: OPEN — verb POST \(POST in the source, GET in the target\); path "\/files\/list" \(the counterpart uses \/files\/zip\)/);
    assert.match(text, /- describe \(src\/FileClient\.java\): OPEN — no counterpart/);
    assert.ok(text.indexOf("- getListZip") < text.indexOf("- describe"), "off-wire first");
    assert.match(text, /- FolderDTO \(domain, from com\.ddt\.ecm\.dto\): open · the source uses name, uuid/);
    assert.match(text, /- shouldListZip \(src\/test\/FileClientTest\.java\): open · calls fileclient, getlistzip/);
    assert.match(text, /LEDGER \(\.reckon\/obligations\.json, updated 2026-09-15T12:01:00\.000Z\): port-type 1 blocked · port-op 1 met\n- port-type FolderDTO: blocked · blocked: declared nowhere in the tree/);
    assert.deepEqual(stats.operations, { total: 2, ported: 1, declared: 0, open: 1, offWire: 1 });
    assert.equal(stats.cut, 0);
    const note = manifestReviewNote(stats);
    // two signature types: the domain DTO, and the source's own FileClient (informational — no signature names it)
    assert.match(note, /^Manifest: reckon-port-manifest\.json — java → go, 2 operation\(s\) \(1 ported, 1 open, 1 off the source's wire\), 2 signature type\(s\) \(0 met, 1 open\), 1 source test\(s\) \(0 met\) · wire 0\/2 · ledger short of evidence: port-type 1 blocked/);
    const sys = buildManifestReviewSystemPrompt({ label: "working tree" }, stats);
    assert.match(sys, /Your oracle is the PORT MANIFEST .* The target's own tests are NOT evidence of parity; the manifest is\./);
    assert.match(sys, /Target: working tree\./);
    // the cap: operations come first, and the cut is counted
    const small = buildManifestReviewBlock(manifest, { ledger, file: DEFAULT_MANIFEST_NAME, cap: 400 });
    assert.ok(small.stats.cut > 0 && small.text.includes("[manifest block cut at 400 characters"));
    // a missing or malformed file is refused with the command that makes one
    assert.throws(() => readPortManifestFile(path.join(cwd, "nope.json")), /--manifest .*nope\.json: no such file\. Generate it with `reckon-companion port-manifest/);
    fs.writeFileSync(path.join(cwd, "bad.json"), "{\"a\":1}", "utf8");
    assert.throws(() => readPortManifestFile(path.join(cwd, "bad.json")), /not a port manifest/);
    assert.equal(resolveManifestPath(cwd, "true"), path.resolve(cwd, DEFAULT_MANIFEST_NAME));
    assert.equal(resolveManifestPath(cwd, "out/m.json"), path.resolve(cwd, "out/m.json"));
  });
});

const textEvents = (text) => [{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }];
const toolEvents = (calls) => [{ choices: [{ delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) }, finish_reason: "tool_calls" }] }];

function git(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}
const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};

test("the companion: `review --manifest` sends the manifest block and the oracle prompt, prints the manifest note under the review, and refuses a missing file by name", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedPort(cwd);
    git(cwd, "init", "--initial-branch=main");
    git(cwd, "config", "user.email", "t@t.local");
    git(cwd, "config", "user.name", "T");
    git(cwd, "add", "-A");
    git(cwd, "commit", "-m", "init");
    fs.appendFileSync(path.join(cwd, "pkg", "app", "file.go"), "\nfunc Describe(f any) string { return \"\" }\n", "utf8");
    const manifest = buildPortManifest(cwd, { source: "java", target: "go" });
    writePortManifest(cwd, manifest);
    await withModelServer(textEvents("## Findings\n\n1. getListZip → GetListZip sends GET /files/zip; the manifest says POST /files/list (pkg/app/file.go:6).\n"), async (base, seen) => {
      const env = childEnv(cwd, base);
      const r = await runCompanion(["review", "--scope", "working-tree", "--manifest", DEFAULT_MANIFEST_NAME, "--cwd", cwd], { cwd, env, timeout: 180_000 });
      assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
      assert.match(r.stdout, /getListZip → GetListZip sends GET \/files\/zip/);
      assert.match(r.stdout, /^# Reckon Review against the manifest/);
      // the manifest was built after `Describe` landed, so both operations are ported and one is off the wire; no run
      // has written a ledger here, and the note says so rather than printing an empty tally
      assert.match(r.stdout, /## Review coverage\nManifest: reckon-port-manifest\.json — java → go, 2 operation\(s\) \(2 ported, 0 open, 1 off the source's wire\), 2 signature type\(s\) \(0 met, 1 open\), 1 source test\(s\) \(0 met\) · wire 0\/2 · no ledger in the workspace/);
      const call = seen.find((s) => /chat\/completions/.test(s.url));
      assert.ok(call, "the review reached the model");
      const body = JSON.parse(call.body);
      assert.match(body.messages[0].content, /Your oracle is the PORT MANIFEST/);
      assert.match(body.messages[1].content, /PORT MANIFEST \(reckon-port-manifest\.json/);
      assert.match(body.messages[1].content, /parity: OPEN — verb POST \(POST in the source, GET in the target\)/);
      assert.match(body.messages[1].content, /Repository context:/);
      const missing = await runCompanion(["review", "--scope", "working-tree", "--manifest", "absent.json", "--cwd", cwd], { cwd, env, timeout: 120_000 });
      assert.notEqual(missing.status, 0);
      assert.match(missing.stderr, /--manifest .*absent\.json: no such file/);
    });
  });
});

test("the companion: a port at `--tier campaign` is judged strictly by default — NOT DONE names the rows short of evidence, the footer says `completeness: strict`, and RECKON_COMPLETENESS=default lifts it", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedDomainSource(cwd);
    fs.mkdirSync(path.join(cwd, "pkg", "app"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "pkg", "app", "alpha.go"), "package app\n\nfunc Folder(id string) any { return nil }\nfunc Raw(id string) string { return \"\" }\n", "utf8");
    git(cwd, "init", "--initial-branch=main");
    git(cwd, "config", "user.email", "t@t.local");
    git(cwd, "config", "user.name", "T");
    git(cwd, "add", "-A");
    git(cwd, "commit", "-m", "init");
    const answer = (body) => {
      // the agent loop's calls carry tools; every other call (none expected with the flags below) gets text
      const parsed = JSON.parse(body);
      return Array.isArray(parsed.tools) && parsed.tools.some((t) => t?.function?.name === "finish")
        ? toolEvents([{ name: "finish", arguments: JSON.stringify({ summary: "ported\nPORT-SKIP: FolderDTO — the DTO is in a sibling artifact" }) }])
        : textEvents("{}");
    };
    await withModelServer(answer, async (base) => {
      const env = { ...childEnv(cwd, base), RECKON_PLAN: "0", RECKON_PLAN_PANEL: "off", RECKON_REVIEW_PANEL: "off", RECKON_SAMPLES: "1", RECKON_JUDGES: "off", RECKON_READINESS: "0", RECKON_BRIEF_JUDGE: "0", RECKON_AUTO_VERIFY: "0" };
      const r = await runCompanion(["task", "--write", "--method", "port", "--tier", "campaign", "--max-iterations", "6", "--cwd", cwd, "Port the Java client from Java to Go under pkg/app."], { cwd, env });
      const out = `${r.stdout}\n${r.stderr}`;
      assert.match(out, /⚙ tier campaign.*RECKON_COMPLETENESS=auto/, out.slice(0, 2000));
      assert.match(out, /Verdict: ❌ NOT DONE — completeness is strict and 1 obligation\(s\) are short of evidence — types 1 blocked: FolderDTO \(blocked: FolderDTO is declared nowhere in the tree/, out.slice(-3000));
      assert.match(out, /\[lift with RECKON_COMPLETENESS=default\]/);
      assert.match(out, /Completeness — ops 2\/2 · types 0\/1 \(2 unjudged, 1 blocked\) · deps 0\/1 · completeness: strict \(auto: a port\) · ledger: \.reckon\/obligations\.json/);
      // the hold's own view stands beside it: the PORT-SKIP was accepted for the finish (declared), and the record
      // says the shape was never available (blocked) — the two lines measure different things, and both are true
      assert.match(out, /Port coverage: 2\/2 ported .* signature types 1\/1 \(1 declared, 1 framework, not judged\)/);
      assert.notEqual(r.status, 0);
      const lifted = await runCompanion(["task", "--write", "--method", "port", "--tier", "campaign", "--max-iterations", "6", "--cwd", cwd, "Port the Java client from Java to Go under pkg/app."], { cwd, env: { ...env, RECKON_COMPLETENESS: "default" } });
      const out2 = `${lifted.stdout}\n${lifted.stderr}`;
      assert.doesNotMatch(out2, /completeness is strict/);
      assert.doesNotMatch(out2, /RECKON_COMPLETENESS=auto/, "an explicit value is never overwritten by the tier");
      assert.match(out2, /Completeness — ops 2\/2 · types 0\/1 \(2 unjudged, 1 blocked\) · deps 0\/1 · ledger:/, "the record is the same under the default; only the verdict's reading differs");
      assert.match(out2, /Verdict: ✅ DONE/);
      assert.equal(lifted.status, 0, out2.slice(-1500));
    });
  });
});
