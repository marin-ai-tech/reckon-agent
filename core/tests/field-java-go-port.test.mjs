// SPDX-License-Identifier: AGPL-3.0-or-later
// Three defects from one field run: a Java ECM REST client (1436-line facade, 16 domain clients) migrated to a
// Go library. The operator's summary was that the agent "made a mass of errors and took 7 iterations with a
// pile of hints on what should be one clean pass". These three are why.
//
// Each is pinned with the log line it produced, verbatim, because a paraphrase of a false verdict is not
// evidence of one.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { buildRunVerdict, verdictLine } from "../scripts/lib/verdict.mjs";
import { extractReferencedPaths, isAbsolutePath, resolveReferencedPath, briefAsksToCreate } from "../scripts/lib/anchor-check.mjs";
import { buildDefinitionOutline, planningBudgetFor } from "../scripts/lib/agent.mjs";

// --- 1. the false DONE ----------------------------------------------------------------------------------------
// task-mtff4zev-setibu, log line 1442:
//   Verdict: ✅ DONE — Exit gate: none was given; the project's own check (`go test ./...`) FAILS after this
//   run and failed at the baseline too.
// line 1443: "reached the 45-step limit"
// line 1439, the model's OWN words: "Remaining blockers: Correction 7 needs the DTO struct changes; httptest
//   coverage still needs adjustment; and `go test ./...` still needs to be run".
test("THE FALSE DONE: a run cut off by its step budget, with its own check red, is NOT done", () => {
  const signals = {
    write: true,
    gate: null,
    notDelivered: false, // 15 edits landed in 3 files
    autoVerify: { command: "go test ./...", passed: false, baselinePassed: false, regression: false },
    stopReason: "max_iterations",
    planUnreconciled: null // the finish-time hold never ran — the loop was cut off before it
  };
  const v = buildRunVerdict(signals);
  assert.equal(v.done, false, "this exact combination printed a green DONE in the field");
  assert.deepEqual(v.reasons.map((r) => r.code), ["budget-exhausted"]);
  assert.match(verdictLine(v, { gate: null }), /^Verdict: ❌ NOT DONE/);
});

test("`stopReason` was passed in and only stored — a cut-off run now says so", () => {
  // The signal reached buildRunVerdict all along; nothing turned it into a reason. A run stops with
  // max_iterations ONLY when it never called finish, so this is a fact about the run, not a judgement.
  const cut = buildRunVerdict({ write: true, stopReason: "max_iterations" });
  assert.equal(cut.done, false);
  assert.equal(cut.reasons[0].code, "budget-exhausted");
  // And it must not pretend a budget raise "lifts" it — raising the cap prevents the situation, it does not
  // suppress the finding.
  assert.equal(cut.reasons[0].flag, undefined);
  assert.match(cut.reasons[0].text, /resume it, or raise --max-iterations/);

  assert.equal(buildRunVerdict({ write: true, stopReason: "stuck_no_edits" }).reasons[0].code, "stuck");
  assert.equal(buildRunVerdict({ write: true, stopReason: null }).done, true, "a normal finish is untouched");
});

test("a red baseline is still NOT held against the run — the v3.43.0 contract, deliberately kept", () => {
  // The first fix attempted here added a `verify-red` reason: a write run whose only objective signal is a
  // failing check has disproof, not absence of proof. auto-verify.test.mjs rejected it, and correctly — that
  // case was decided deliberately in v3.43.0, because a broken suite, a missing dependency or the operator's
  // environment cannot be told apart from unfinished work by a baseline probe. The field run proves the point
  // from the other side: its `go test ./...` was red because Go was not installed on the machine.
  //
  // So the run is caught by the FACT that it was cut off, not by an inference from a red check.
  const red = { command: "go test ./...", passed: false, baselinePassed: false, regression: false };
  assert.equal(buildRunVerdict({ write: true, autoVerify: red }).done, true, "a pre-existing red check is not this run's fault");
  assert.equal(buildRunVerdict({ write: true, autoVerify: red, stopReason: "max_iterations" }).done, false);
  // A regression the run DID cause is still named.
  assert.equal(
    buildRunVerdict({ write: true, autoVerify: { ...red, baselinePassed: true, regression: true } }).reasons[0].code,
    "verify-regression"
  );
});

// --- 2. the stripped drive letter ------------------------------------------------------------------------------
// task-mtepuhut-46d70k, first minute:
//   Note: 29 referenced path(s) are not on disk
//   (\projects\ts-ecm-client-master\src\main\java\com\ddt\ecm\EcmClient.java, ...)
// The files existed. `D:` had been eaten by the extractor's character class.
test("THE STRIPPED DRIVE: an absolute Windows path keeps its drive letter", () => {
  const brief = [
    "Facade: D:\\projects\\ts-ecm-client-master\\src\\main\\java\\com\\ddt\\ecm\\EcmClient.java",
    "and the forward-slash form D:/projects/ts-ecm-client-master/pom.xml"
  ].join("\n");
  const found = extractReferencedPaths(brief);
  assert.ok(
    found.includes("D:\\projects\\ts-ecm-client-master\\src\\main\\java\\com\\ddt\\ecm\\EcmClient.java"),
    `drive letter lost: ${JSON.stringify(found)}`
  );
  assert.ok(found.includes("D:/projects/ts-ecm-client-master/pom.xml"), `drive letter lost: ${JSON.stringify(found)}`);
  // The exact string the field log printed must no longer be produced.
  assert.ok(!found.includes("\\projects\\ts-ecm-client-master\\src\\main\\java\\com\\ddt\\ecm\\EcmClient.java"));
});

test("an absolute path is checked as itself, not joined to the workspace root", () => {
  // Joining is what turned an existing file into a phantom even once the drive survived.
  assert.equal(isAbsolutePath("D:/x/y.java"), true);
  assert.equal(isAbsolutePath("D:\\x\\y.java"), true);
  assert.equal(isAbsolutePath("\\\\share\\x\\y.java"), true);
  assert.equal(isAbsolutePath("/usr/x/y.java"), true);
  assert.equal(isAbsolutePath("src/main/Y.java"), false);

  assert.equal(resolveReferencedPath("D:/x/y.java", "D:/ws", path.join), "D:/x/y.java");
  assert.equal(resolveReferencedPath("src/y.java", "D:/ws", path.join), path.join("D:/ws", "src/y.java"));
});

test("a path the brief asks to CREATE is an output, not a missing input", () => {
  // `README.md` was among the 29 "not on disk". The brief named it only as a deliverable.
  const brief = "Read D:\\proj\\src\\Ecm.java and produce a README.md documenting the port.";
  assert.equal(briefAsksToCreate(brief, "README.md"), true);
  assert.equal(briefAsksToCreate(brief, "D:\\proj\\src\\Ecm.java"), false, "an input must still be checked");
  assert.equal(briefAsksToCreate("Generate docs/API.md as the deliverable.", "docs/API.md"), true);
  assert.equal(briefAsksToCreate("Fix the bug in src/parse.js", "src/parse.js"), false);
});

// --- 3. the empty outline --------------------------------------------------------------------------------------
// task-mtepuhut-46d70k: `EcmClient.java` (1436 lines) came back outline-only with an EMPTY outline, and so did
// `FileInfoClient.java` (135 lines). The pattern knew JavaScript/TypeScript and Python only — so on a Java->Go
// migration the engine was blind on BOTH sides.
test("THE EMPTY OUTLINE: Java and Go produce real outlines, and control flow is not mistaken for a definition", () => {
  const nl = String.fromCharCode(10);
  const JAVA = [
    "package com.ddt.ecm;",
    "@Service",
    "public class EcmClient {",
    "    public ResponseEntity<FileInfoDTO> getFileInfo(UUID uuid, String jwtToken) {",
    "        if (uuid == null) {",
    "            return null;",
    "        }",
    "        for (int i = 0; i < 3; i++) {",
    "            doThing();",
    "        }",
    "        try {",
    "            return fileClient.getFileInfo(uuid, jwtToken);",
    "        } catch (Exception e) {",
    "            throw e;",
    "        }",
    "    }",
    "    protected static String buildUri(String base, UUID uuid) throws IOException {",
    "        return base;",
    "    }",
    "}"
  ].join(nl);
  const javaOutline = buildDefinitionOutline(JAVA);
  assert.ok(javaOutline.length >= 3, `Java outline was empty in the field: ${JSON.stringify(javaOutline)}`);
  assert.ok(javaOutline.some((l) => l.includes("public class EcmClient")));
  assert.ok(javaOutline.some((l) => l.includes("getFileInfo")), "the method signatures are the point of the outline");
  assert.ok(javaOutline.some((l) => l.includes("buildUri")));
  for (const l of javaOutline) {
    assert.ok(!/\b(?:if|for|try|catch)\s*\(/.test(l.replace(/^\d+:\s*/, "")), `control flow in the outline: ${l}`);
  }

  const GO = [
    "package ecm",
    "type Client struct {",
    "\tbase string",
    "}",
    "func New(base string) *Client {",
    "\treturn &Client{base: base}",
    "}",
    "func (c *Client) GetFileInfo(ctx context.Context, id string) (*FileInfo, error) {",
    "\tif id == \"\" {",
    "\t\treturn nil, nil",
    "\t}",
    "\treturn nil, nil",
    "}"
  ].join(nl);
  const goOutline = buildDefinitionOutline(GO);
  assert.ok(goOutline.length >= 3, `Go outline was empty in the field: ${JSON.stringify(goOutline)}`);
  assert.ok(goOutline.some((l) => l.includes("type Client struct")));
  assert.ok(goOutline.some((l) => l.includes("func (c *Client) GetFileInfo")));
});

test("the languages that already worked still work, and class methods are new", () => {
  const nl = String.fromCharCode(10);
  const js = ["export function alpha(a) {", "  return a;", "}", "const beta = (b) => {", "  return b;", "};", "class Gamma {", "  method(x) {", "    while (x) {", "      x -= 1;", "    }", "    return x;", "  }", "}"].join(nl);
  const o = buildDefinitionOutline(js);
  for (const want of ["export function alpha", "const beta", "class Gamma", "method(x)"]) {
    assert.ok(o.some((l) => l.includes(want)), `${want} missing from ${JSON.stringify(o)}`);
  }
  assert.ok(!o.some((l) => /while\s*\(/.test(l)), "a while-block is not a definition");

  const py = ["class Delta:", "    def epsilon(self):", "        if True:", "            return 1"].join(nl);
  const p = buildDefinitionOutline(py);
  assert.ok(p.some((l) => l.includes("class Delta")));
  assert.ok(p.some((l) => l.includes("def epsilon")));
  assert.ok(!p.some((l) => l.includes("if True")));
});

// --- 4. the flat planning budget -------------------------------------------------------------------------------
// task-mtepuhut-46d70k, 18:32:57:
//   Planning budget reached - starting edits.
// At that moment the run had read the directory listing and lines 1-400 of a 1436-line facade. Not one of the
// fifteen domain clients had been opened. The cap was a flat 6, whatever the brief named.
test("THE FLAT BUDGET: planning scales with the files the brief names, and nothing else changes", () => {
  // The field shape: a 30-step edit budget, sixteen named source files.
  assert.equal(planningBudgetFor(30, 16), 18, "six steps cannot look at sixteen files");

  // A brief that names nothing plans exactly as it did before — the evidence says nothing about that case.
  const before = (limit) => Math.min(6, Math.max(4, Math.ceil(limit * 0.35)));
  for (const limit of [6, 8, 12, 20, 30, 60]) {
    assert.equal(planningBudgetFor(limit, 0), before(limit), `limit ${limit} with no named files must be unchanged`);
  }
  // And a couple of named files does not move it either — the floor already covers them.
  assert.equal(planningBudgetFor(30, 2), before(30));

  // Bounded from above two ways: a brief listing a hundred paths cannot starve the edits it plans.
  assert.equal(planningBudgetFor(30, 60), 20, "PLANNING_BUDGET_CAP");
  assert.ok(planningBudgetFor(8, 16) <= 8, "never more than the edit budget itself");
  assert.equal(planningBudgetFor(8, 16), 8);
});
