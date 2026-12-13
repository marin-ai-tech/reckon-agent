// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.155.0 — THE OBLIGATION LEDGER (docs/completeness-proposal.md, P1).
//
// The survey's fifth finding: completeness is a vector, not a bit. A run that delivered two of three parts and
// DECLARED the third is a different run from one that delivered two and said DONE, and until now the footer
// could not tell them apart. The ledger is the port machinery's shape — `migration-map.json`, PORT-SKIP,
// ported/skipped/missing — generalized to every completeness oracle, with a status vocabulary that says WHO
// closed each obligation: the engine (`met`), a verified declaration (`declared`), the model alone
// (`claimed`), nobody (`open`), or nobody could (`unjudged`).
//
// The ledger decides nothing; these tests pin that it RECORDS faithfully — the vector arithmetic, the
// declaration channel, the file — because a record that rounds is worse than none.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  obligation, countObligations, completenessVector, parseSkipDeclarations, skipCovering, writeObligations,
  readObligations, recordedSkips, mergeSkips, planObligations, criterionObligations, portObligations, obligationsPath,
  OBLIGATION_KINDS, OBLIGATION_STATUSES
} from "../scripts/lib/obligations.mjs";
import { writesEngineState } from "../scripts/lib/protected-paths.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const row = (kind, status, extra = {}) => obligation({ kind, id: extra.id ?? `${kind}-${status}-${Math.random().toString(36).slice(2, 7)}`, text: "t", status, ...extra });

test("obligation: a row with an unknown kind or status is refused — a ledger with an unreadable row is not a record", () => {
  assert.throws(() => obligation({ kind: "wish", id: "x", status: "met" }), /unknown kind/);
  assert.throws(() => obligation({ kind: "brief-part", id: "x", status: "done" }), /unknown status/);
  assert.throws(() => obligation({ kind: "brief-part", id: "  ", status: "met" }), /needs an id/);
  // Optional fields are absent, not null — the file is read by people.
  assert.deepEqual(obligation({ kind: "brief-part", id: "a", status: "open" }), { kind: "brief-part", id: "a", text: "a", status: "open" });
  assert.equal(OBLIGATION_KINDS.length, 12, "eleven the engine establishes itself (contract in v3.158.0; dependency and fixture in v3.159.0; port-wire in v3.169.0), and `judged` (v3.157.0), whose rows say via: judge");
  assert.ok(OBLIGATION_KINDS.includes("port-wire"));
  assert.equal(OBLIGATION_STATUSES.length, 6, "met, declared, claimed, open, unjudged — and blocked (v3.170.0): provably not meetable from the tree");
});

test("completenessVector: closed/judged per kind, and the closure says what it rests on", () => {
  const rows = [
    row("brief-part", "met"),
    row("brief-part", "declared"),
    row("brief-part", "open"),
    row("brief-part", "unjudged"),
    row("plan-step", "claimed"),
    row("plan-step", "claimed"),
    row("port-op", "met"),
    row("port-op", "declared"),
    row("test-case", "open"),
    row("test-case", "open")
  ];
  // brief: 4 total, 1 unjudged → judged 3; closed = met + declared = 2. The parenthesis says one closure is a
  // declaration and one part was not judged — the two facts a reader of "2/3" would otherwise have to guess.
  // plan: every closure is the model's word, so the cell says `claimed`, not `2 claimed` — the distinction
  // between "some of these are claims" and "all of these are".
  assert.equal(
    completenessVector(rows),
    "brief 2/3 (1 declared, 1 unjudged) · plan 2/2 (claimed) · ops 2/2 (1 declared) · tests 0/2"
  );
  assert.equal(completenessVector([]), null, "nothing judged → no line, not an empty one");
  // The order is fixed and semantic — what the brief asked, then the plan, then the port — not insertion order.
  assert.match(completenessVector([row("test-case", "met"), row("brief-part", "met")]), /^brief 1\/1 · tests 1\/1$/);
});

test("completenessVector: a port type's two content findings are named where they count", () => {
  const rows = [
    obligation({ kind: "port-type", id: "A", status: "met" }),
    obligation({ kind: "port-type", id: "B", status: "open", note: "hollow" }),
    obligation({ kind: "port-type", id: "C", status: "open", note: "thin" }),
    obligation({ kind: "port-type", id: "D", status: "unjudged", note: "renamed wholesale — not gated" })
  ];
  assert.equal(completenessVector(rows), "types 1/3 (1 unjudged, 1 hollow, 1 thin)");
});

test("countObligations: per-kind tallies, unknown rows ignored rather than counted somewhere", () => {
  const counts = countObligations([row("port-op", "met"), row("port-op", "open"), { kind: "wish", status: "met" }, null]);
  assert.deepEqual([...counts.keys()], ["port-op"]);
  assert.deepEqual(counts.get("port-op"), { total: 2, met: 1, declared: 0, claimed: 0, open: 1, unjudged: 0, blocked: 0 });
});

test("parseSkipDeclarations: PORT-SKIP's shape for what the brief named, and never a PORT-SKIP line itself", () => {
  const skips = parseSkipDeclarations(
    "Done.\nSKIP: README — generated by the docs pipeline\n- SKIP: src/legacy.js - superseded\nPORT-SKIP: legacyGreet — deprecated\nskip: tests/x.test.js — covered elsewhere\nSKIP:nothing"
  );
  assert.equal(skips.get("readme"), "generated by the docs pipeline");
  assert.equal(skips.get("src/legacy.js"), "superseded", "a list marker and a plain hyphen are fine");
  assert.equal(skips.get("tests/x.test.js"), "covered elsewhere", "case-insensitive keyword");
  assert.equal(skips.get("nothing"), "(no reason given)");
  assert.equal(skips.has("legacygreet"), false, "a PORT-SKIP line is not read twice under two rules");
  assert.equal(skips.size, 4);
});

// v3.174.0 (field, project A run 1, iteration 89): the honest stop has a shape — `CONTRADICTS: <test> —
// <reason>` — read from the finish summary like SKIP, verified at the finish (agent.mjs), recorded `blocked`.
test("parseContradictions: the run-1 line, a line without a reason, a bulleted form; SKIP lines are not read here", async () => {
  const { parseContradictions } = await import("../scripts/lib/obligations.mjs");
  const out = parseContradictions(
    "Implemented the digest.\n" +
      "CONTRADICTS: tests/review-assistant.test.mjs — it publishes a second version with the same digest and expects success; the registry rejects a duplicate digest by design\n" +
      "- contradicts: tests\\e2e\\zz-review-assistant.spec.ts - the fixture expects the old route\n" +
      "> CONTRADICTS: tests/other.test.mjs\n" +
      "SKIP: docs/guide.md — out of scope\n"
  );
  assert.equal(out.get("tests/review-assistant.test.mjs"), "it publishes a second version with the same digest and expects success; the registry rejects a duplicate digest by design");
  assert.equal(out.get("tests/e2e/zz-review-assistant.spec.ts"), "the fixture expects the old route", "a bullet, a lower-case keyword, a plain hyphen, backslashes normalised");
  assert.equal(out.get("tests/other.test.mjs"), "(no reason given)");
  assert.equal(out.size, 3, "a SKIP line is not a contradiction");
  assert.equal(parseContradictions("nothing declared").size, 0);
  assert.equal(parseSkipDeclarations("CONTRADICTS: tests/x.test.mjs — y").size, 0, "and a CONTRADICTS line is not a SKIP");
});

test("skipCovering: a declaration has to NAME the target — exact, by basename, or by path suffix", () => {
  const skips = parseSkipDeclarations("SKIP: README — a\nSKIP: client_test.go — b\nSKIP: docs — c");
  assert.deepEqual(skipCovering("README", skips), { name: "readme", reason: "a" });
  assert.deepEqual(skipCovering("pkg/client_test.go", skips), { name: "client_test.go", reason: "b" }, "by basename");
  assert.equal(skipCovering("docs/guide.md", skips), null, "a reason attached to a directory is a reason for nothing in particular");
  assert.equal(skipCovering("README.md", skips), null, "the brief said README; a SKIP naming README covers README, not README.md — the part's own target is what is matched");
  assert.equal(skipCovering("x", null), null);
});

test("the file: written under .reckon/, which the model cannot write; read back; SKIPs carried across attempts", async () => {
  await withTempWorkspace(async (cwd) => {
    const rows = [
      obligation({ kind: "brief-part", id: "update the README", status: "declared", target: "readme", via: "SKIP", reason: "generated" }),
      obligation({ kind: "brief-part", id: "port it", status: "met", evidence: "touched src/client.js" }),
      obligation({ kind: "port-op", id: "greet", status: "declared", via: "PORT-SKIP", reason: "x" })
    ];
    const file = writeObligations(cwd, { entries: rows, brief: "Port it and update the README" });
    assert.equal(file, obligationsPath(cwd));
    assert.equal(writesEngineState(path.relative(cwd, file)), true, "the write tools refuse this path to the model");
    const back = readObligations(cwd);
    assert.equal(back.vector, "brief 2/2 (1 declared) · ops 1/1 (1 declared)");
    assert.equal(back.entries.length, 3);
    assert.deepEqual(back.counts["brief-part"], { total: 2, met: 1, declared: 1, claimed: 0, open: 0, unjudged: 0, blocked: 0 });
    // v3.151.0's rule, one file over: a SKIP accepted once is a fact about the work, not about one attempt.
    // Only brief-part SKIPs — the port's declarations already have their own record in migration-map.json.
    const recorded = recordedSkips(back);
    assert.deepEqual([...recorded], [["readme", "generated"]]);
    assert.deepEqual([...mergeSkips(recorded, parseSkipDeclarations("SKIP: readme — newer reason"))], [["readme", "newer reason"]], "the current attempt wins where both speak");
    assert.equal(readObligations(path.join(cwd, "nowhere")), null, "no file → null, never a throw");
    fs.writeFileSync(obligationsPath(cwd), "{not json", "utf8");
    assert.equal(readObligations(cwd), null);
  });
});

// The seam between the engine and the report. `portMap` reaches the footer through two companion sites and the
// retry merge; `obligations` has to travel the same three — a vector computed and never printed is the v3.66.0
// argument again (a counter nobody can read). Pinned on the source, the way anchor-authority pins its seam.
test("the ledger reaches the report: both companion meta sites carry it, and a retry merge keeps it", async () => {
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  const portSites = companion.match(/portMap: agentResult\.portMap \?\? null,/g) ?? [];
  const ledgerSites = companion.match(/obligations: agentResult\.obligations \?\? null,/g) ?? [];
  assert.equal(portSites.length, 2, "the two meta sites this pin was written against");
  assert.equal(ledgerSites.length, portSites.length, "every site that passes the port map passes the ledger");
  const { mergeRetryAccounting } = await import("../scripts/reckon-companion.mjs");
  const first = { touchedFiles: [], obligations: { vector: "brief 1/2", file: ".reckon/obligations.json" } };
  assert.equal(mergeRetryAccounting(first, { touchedFiles: [] }).obligations.vector, "brief 1/2", "a segment that wrote none must not erase the one that did");
  assert.equal(mergeRetryAccounting(first, { touchedFiles: [], obligations: { vector: "brief 2/2", file: "x" } }).obligations.vector, "brief 2/2", "the later segment's ledger is the run's");
});

test("planObligations: a tick is the model's word — `claimed`, never `met`", () => {
  const rows = planObligations([
    { description: "add retry", status: "completed" },
    { description: "write tests", status: "pending" },
    { description: "docs", status: "in_progress" }
  ]);
  assert.deepEqual(rows.map((r) => r.status), ["claimed", "open", "open"]);
  assert.equal(rows[0].note, "ticked by the model");
  assert.deepEqual(planObligations(null), []);
});

test("criterionObligations: the acceptance audit's three verdicts map to met / open / unjudged", () => {
  const rows = criterionObligations({
    evidenced: [{ description: "s1", acceptance: "npm test passes", token: "npm test", where: "step 3" }],
    unevidenced: [{ description: "s2", acceptance: "pytest -k retry passes", token: "pytest" }],
    prose: [{ description: "s3", acceptance: "the button looks right" }]
  });
  assert.deepEqual(rows.map((r) => r.status), ["met", "open", "unjudged"]);
  assert.match(rows[0].evidence, /seen to pass/);
  assert.match(rows[1].note, /never seen|was seen to pass/);
  assert.deepEqual(criterionObligations(null), []);
});

test("portObligations: the reconciled map's vocabulary becomes the ledger's, and a type's findings ride on the note", () => {
  const rows = portObligations({
    entries: [
      { name: "greet", kind: "function", file: "A.java", status: "ported", target: "Greet" },
      { name: "legacy", kind: "function", file: "A.java", status: "skipped", reason: "deprecated" },
      { name: "revoke", kind: "function", file: "A.java", status: "missing" },
      { name: "Alias", kind: "function", file: "A.java", status: "ported", target: "Alias", delegatesTo: "Real" },
      { name: "Dto", kind: "type", file: "A.java", status: "ported", target: "Dto", hollow: true },
      { name: "Thin", kind: "type", file: "A.java", status: "ported", target: "Thin", thin: true },
      { name: "Full", kind: "type", file: "A.java", status: "ported", target: "Full" },
      { name: "Gone", kind: "type", file: "A.java", status: "not-gated" }
    ]
  });
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by.greet.status, "met");
  assert.equal(by.legacy.status, "declared");
  assert.equal(by.revoke.status, "open");
  assert.match(by.Alias.evidence, /delegates to Real/);
  assert.deepEqual([by.Dto.status, by.Dto.note], ["open", "hollow"]);
  assert.deepEqual([by.Thin.status, by.Thin.note], ["open", "thin"]);
  assert.equal(by.Full.status, "met");
  assert.deepEqual([by.Gone.status, by.Gone.note], ["unjudged", "renamed wholesale — not gated"]);
  assert.equal(completenessVector(rows), "ops 3/4 (1 declared) · types 1/3 (1 unjudged, 1 hollow, 1 thin)");
});
