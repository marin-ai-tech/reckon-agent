// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.154.0 — THE OPERATOR'S HYPOTHESIS, MEASURED: "the agent validates the RESULT but does not check the
// SOLUTION for completeness."
//
// It was correct, and the measurement said where. Classifying all 23 holds by their oracle: 22 of them judge an
// ARTEFACT the run produced — a gate exit code, a diff, a summary, a symbol table. Exactly one is about the
// brief being fully answered, `multi-part-brief`, and it is a self-REPORT: it asks the model to list each part
// and say delivered or not, and then nothing looks. A model that trims a brief to a subset is precisely the
// model that will report the subset as complete.
//
// And it could not even see most briefs. `briefParts()` recognised ENUMERATION — numbered lines, bullets, an
// inline list of four or more. Measured blind over the field briefs, prose carrying two or three demands
// returned 0 parts, so the one completeness hold was disarmed on the shape real briefs arrive in. The field's
// own Java->Go brief ("Мигрировать ecm-rest-client…, сохранив HTTP-контракт и покрыв тестами") is that shape.
//
// So two things, which are one thing: SEE the requirements in prose, and for each one demand either a change or
// an explicit refusal. The second half is the part that is not a self-report — where a part NAMES something
// addressable, what the run touched is an objective answer to it.
//
// The abstention is load-bearing and is pinned below. "make it faster" names nothing this can check; an
// undecidable part is not a finding, and a check that accuses on no evidence is worse than one that stays
// quiet. Undecidable evidence must abstain, never accuse.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { briefParts, prosePartsOf, briefPartTargets, unmetBriefParts, judgeBriefParts } from "../scripts/lib/methodology.mjs";
import { parseSkipDeclarations, readObligations, obligationsPath } from "../scripts/lib/obligations.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

// ── seeing the requirements in prose ──────────────────────────────────────────────────────────────

test("prosePartsOf: a compound sentence carries its demands in participles, not in a list", () => {
  // The field's port brief, in both languages it arrived in. Before v3.154.0 both returned 0 parts and the
  // completeness hold was blind on them.
  assert.deepEqual(
    prosePartsOf("Port the Java client to Go, preserving the HTTP contract and adding httptest coverage."),
    ["Port the Java client to Go", "preserving the HTTP contract", "adding httptest coverage."]
  );
  assert.deepEqual(
    prosePartsOf("Мигрировать ecm-rest-client с Java на идиоматичный Go, сохранив HTTP-контракт и покрыв тестами."),
    ["Мигрировать ecm-rest-client с Java на идиоматичный Go", "сохранив HTTP-контракт", "покрыв тестами."]
  );
  // Sentences, and a modal with no verb of its own on the second clause.
  assert.deepEqual(
    prosePartsOf("Add a retry to the ECM client. It should also have tests. And the README needs to say how it works."),
    ["Add a retry to the ECM client.", "It should also have tests.", "the README needs to say how it works."]
  );
  // `also` is NOT a coordinator: severing "It should also have tests" at it leaves two fragments and loses the
  // demand. It is only stripped when it LEADS a clause a real separator already produced — as it does above.
  assert.deepEqual(prosePartsOf("It should also have tests"), []);
});

test("prosePartsOf: one requirement, however long, is not multi-part — and neither is a question", () => {
  // The expensive direction here is the FALSE part: it arms a hold on a brief with nothing to be incomplete
  // about, and a hold that fires on a single-demand brief is noise the operator has to learn to ignore.
  assert.deepEqual(prosePartsOf("Fix the null pointer in EcmClient.getUuid."), []);
  assert.deepEqual(
    prosePartsOf("Please fix the null pointer that happens in the ECM client when the uuid is absent from the response."),
    []
  );
  assert.deepEqual(prosePartsOf("Why does the parser fail on empty input?"), []);
  assert.deepEqual(prosePartsOf(""), []);
  assert.deepEqual(prosePartsOf(null), []);
  // A clause with no requirement verb and no modal is context, not a demand. Both survive the split; only the
  // first is a part, and one part is not multi-part.
  assert.deepEqual(prosePartsOf("Add the retry helper and the server lives in another repository."), []);
});

// v3.155.1 — the harness ran the splitter on sixteen briefs of its own and returned three shapes it missed. The
// loud one is the SILENT direction of this feature: a completeness hold arming on a one-requirement brief.
test("prosePartsOf: a non-restrictive relative clause is not a place a requirement starts", () => {
  // The harness's row: the pinned example plus one conjunction. The coordinator pass split INSIDE the
  // `, which …,` clause and the severed half was judged as a clause of its own.
  assert.deepEqual(prosePartsOf("Port the Java client, which is large and poorly documented, to Go."), []);
  assert.deepEqual(prosePartsOf("Port the Java client, which is large and old, to Go."), []);
  assert.deepEqual(prosePartsOf("Port the Java client, which is large and well tested, to Go."), []);
  // At the end of the sentence, and in Russian — the clause still runs to the sentence's end.
  assert.deepEqual(prosePartsOf("Port the Java client, which is large and poorly documented."), []);
  assert.deepEqual(prosePartsOf("Портируй клиент, который большой и плохо задокументирован, на Go."), []);
  // The rows above are ALSO covered by the participle rule below (`documented` no longer reads as a verb), so
  // they cannot tell the two rules apart — calibration showed the protection unpinned behind them. This is
  // the shape only the protection catches: a real requirement verb used DESCRIPTIVELY inside the clause.
  assert.deepEqual(prosePartsOf("Port the Java client, which is large and needs a rewrite, to Go."), []);
  assert.deepEqual(prosePartsOf("Port the Java client, which uses retries and adds headers, to Go."), []);
  assert.deepEqual(prosePartsOf("Портируй клиент, который большой и добавляет заголовки, на Go."), []);
  // …and the protection must not eat a REAL second demand outside the clause, before or after it.
  assert.equal(prosePartsOf("Port the Java client, which is large, to Go and write the httptest coverage for it.").length >= 2, true);
  assert.equal(prosePartsOf("Port the client, which is large and poorly documented, to Go, preserving the HTTP contract.").length, 2);
  // Restrictive `that` is deliberately NOT protected: this is two demands, and protecting `that` would lose one.
  assert.equal(prosePartsOf("Make sure that retries work and write a unit test that proves it.").length, 2);
});

test("prosePartsOf: a past participle describes; it does not demand", () => {
  // The same false arm without any comma: `document` + `ed` read as a requirement verb. In a brief a `-ed`
  // form is how someone describes the code they are handing over — and a demand phrased passively carries a
  // modal, which the modal arm reads.
  assert.deepEqual(prosePartsOf("Fix the parser that is slow and badly documented."), []);
  assert.deepEqual(prosePartsOf("Add the retry helper and the poorly documented server config."), []);
  assert.equal(prosePartsOf("Fix the parser and the README needs to be updated for it.").length, 2, "the passive demand rides on its modal");
  for (const word of ["documented", "supported", "validated", "ported", "implemented", "written"]) {
    assert.deepEqual(prosePartsOf(`Port the client, which is large and poorly ${word}, to Go.`), [], word);
  }
  // Russian: the participle tails — short, long, and agreeing — never read as a demand; the imperative,
  // the infinitive and the adverbial participle still do. OUTSIDE a relative clause, deliberately: inside one
  // the clause protection covers the row and this rule is never reached (calibration, again).
  for (const word of ["задокументирован", "реализованный", "покрыта", "обновлены", "внедрён"]) {
    assert.deepEqual(prosePartsOf(`Исправь парсер, он медленный и плохо ${word}.`), [], word);
  }
  assert.equal(prosePartsOf("Мигрировать клиент на Go, сохранив контракт и покрыв тестами.").length, 3);
});

test("prosePartsOf: «перенес» is a requirement stem, and `as well as` is a coordinator", () => {
  // The port window was tuned on «Перенеси клиент с Java на Go» in v3.148.0; its verb was in that list and
  // not in this one — the harness's control row (the same brief with a listed stem) shows the split works
  // and the stem was the miss.
  assert.equal(prosePartsOf("Перенеси парсер на TypeScript, сохранив публичный API.").length, 2);
  assert.equal(prosePartsOf("Мигрируй парсер на TypeScript, сохранив публичный API.").length, 2);
  // `as well as` joins two demands; with `and` in its place the row already armed, so it is the coordinator.
  assert.equal(prosePartsOf("Add retry logic to the fetch layer as well as write a unit test that proves it retries.").length, 2);
  assert.equal(prosePartsOf("Add retry logic to the fetch layer and write a unit test that proves it retries.").length, 2);
});

// v3.159.1 — the harness priced the `-ed` trade in the loud direction: six demands that use a `-ed` form with
// no modal in their own clause, two of six armed. The two shapes that lost, each a structural rule; and the
// participle without a comma; and the noun the new split exposed.
test("prosePartsOf: a -ed form under a causative is a demand; one governed by an earlier modal is too", () => {
  // causative: get / have / want / need / keep / make + object + -ed
  assert.equal(prosePartsOf("Get the flaky tests fixed and add a retry to the uploader.").length, 2);
  assert.equal(prosePartsOf("Have the README updated and port the client to Go.").length, 2);
  assert.equal(prosePartsOf("Port the client to Go and I want every public method documented.").length, 2);
  // governed passive: one modal, two coordinated passives — the splitter hands the modal to the first conjunct
  assert.equal(prosePartsOf("The docs must be updated and the client ported to Go.").length, 2);
  // …and only that shape: a governed passive OPENS with a determiner, so the descriptive adverb + participle
  // is never taken for a demand the modal reached.
  assert.deepEqual(prosePartsOf("You must port the client and the parser that is slow and badly documented."), []);
  // The descriptive rows the -ed rule was written for still stay blind.
  assert.deepEqual(prosePartsOf("Port the parser that is slow and badly documented to Go."), []);
  assert.deepEqual(prosePartsOf("Add the retry helper and the poorly documented server config."), []);
});

test("prosePartsOf: `while` / `without` before a participle hang a second demand like a comma does — and a stem after a determiner is a noun", () => {
  assert.equal(prosePartsOf("Refactor the scheduler while keeping the existing tests green.").length, 2);
  // Two, not three: "without breaking the build" is severed and then DROPPED — it states no requirement, which
  // is the count the determiner rule below restores (the first draft of this row expected three, because it
  // was written while `the build` still read as a verb).
  assert.deepEqual(prosePartsOf("Port the client to Go without breaking the build, preserving the contract."), ["Port the client to Go", "preserving the contract."]);
  // "without breaking the build" states no requirement — `break` is not a stem, and `build` here is a NOUN.
  // The first draft armed on it: the split exposed a stem read as a verb wherever it appeared. A determiner
  // before a stem is the structure that says noun.
  assert.deepEqual(prosePartsOf("Refactor the scheduler without breaking the build."), []);
  assert.deepEqual(prosePartsOf("Ship the fix and the port to Go."), [], "'the fix', 'the port' — nouns");
  assert.equal(prosePartsOf("Fix the parser and port the client to Go.").length, 2, "…and the same stems as verbs still count");
});

test("briefParts: prose decomposition is a FALLBACK — enumeration still wins where it exists", () => {
  // Retiring the enumerated path would be a regression: it reads the author's own boundaries, which are better
  // evidence than any split of ours. The prose rule only runs where enumeration found nothing.
  assert.deepEqual(briefParts("1. add retry to the client\n2. write tests for it\n3. update the README"), [
    "add retry to the client",
    "write tests for it",
    "update the README"
  ]);
  assert.deepEqual(briefParts("- add the API\n- write the docs"), ["add the API", "write the docs"]);
  // Pinned from v3.147.0 and still true through the new fallback: a 2-item inline `and` of short fragments is
  // not enough to call a brief multi-part.
  assert.deepEqual(briefParts("add a field and a test"), []);
});

test("prosePartsOf: the requirement verbs are STEMS, so a form nobody enumerated is covered", () => {
  // v3.148.3, v3.153.2, and this one: three releases where a closed list of spellings missed the continuous
  // aspect. `preserve(?:s|d|ed|ing)?` cannot match "preserving" — the `e` is gone before the suffix. Every row
  // below is a gerund whose stem is NOT a prefix of it, which is precisely the class a spelling list drops.
  //
  // This row also caught the defect one LAYER DOWN, which is why it is a loop and not a single case. The verb
  // detector was made structural while the comma-split rule beside it stayed a list of seven spelled gerunds;
  // only "preserving" was in that list, so of the seven below, six never split at the comma at all. Both layers
  // are structural now, and the loop is what says so.
  for (const verb of ["preserving", "creating", "writing", "removing", "migrating", "merging", "validating"]) {
    assert.equal(
      prosePartsOf(`Refactor the transport layer, ${verb} the retry envelope for the caller.`).length,
      2,
      `"${verb}" must both split the clause and read as a requirement`
    );
  }
});

// ── what a part can be checked against ────────────────────────────────────────────────────────────

test("briefPartTargets: a path, a bare filename, and an identifier are addressable; prose is not", () => {
  assert.deepEqual(briefPartTargets("write tests in client_test.go"), { paths: ["client_test.go"], symbols: [] });
  assert.deepEqual(briefPartTargets("update the README"), { paths: ["README"], symbols: [] });
  assert.deepEqual(briefPartTargets("wire it into src/net/client.go"), { paths: ["src/net/client.go"], symbols: [] });
  assert.deepEqual(briefPartTargets("add streamingGetListZip to the port"), { paths: [], symbols: ["streamingGetListZip"] });
  assert.deepEqual(briefPartTargets("keep the retry_after header"), { paths: [], symbols: ["retry_after"] });
  // A symbol that is only a slice of a path it appears in is the path, not a second target.
  assert.deepEqual(briefPartTargets("touch client_test.go").symbols, []);
  // Nothing addressable: this is the abstention case, and it must produce an EMPTY target set rather than a
  // guess. `unmetBriefParts` reads exactly this to decide it has no opinion.
  assert.deepEqual(briefPartTargets("make it faster"), { paths: [], symbols: [] });
  assert.deepEqual(briefPartTargets("сохранив HTTP-контракт"), { paths: [], symbols: [] });
});

test("unmetBriefParts: judges only what it can see, and abstains — loudly — on the rest", () => {
  const parts = ["add retry to the client", "write tests in client_test.go", "update the README", "make it faster"];

  // README.md touched, client_test.go not: exactly one finding, and it is the one whose target is missing.
  assert.deepEqual(
    unmetBriefParts(parts, { touchedFiles: ["src/client.go", "README.md"], diffText: "func (c *Client) Retry() {}" }).map((u) => u.part),
    ["write tests in client_test.go"]
  );
  // README.md not touched either: two findings, and BOTH are named. A check that reports a sample teaches the
  // reader to fix one thing and re-run.
  assert.deepEqual(
    unmetBriefParts(parts, { touchedFiles: ["src/client.go"], diffText: "func (c *Client) Retry() {}" }).map((u) => u.part),
    ["write tests in client_test.go", "update the README"]
  );
  // "add retry to the client" names no path and no identifier; "make it faster" names nothing at all. Neither is
  // ever a finding, in either run above. That is the abstention, asserted rather than assumed.
  for (const touched of [["src/client.go", "README.md"], ["src/client.go"], []]) {
    const found = unmetBriefParts(parts, { touchedFiles: touched, diffText: "" }).map((u) => u.part);
    assert.ok(!found.includes("make it faster"), "an unaddressable part is never an accusation");
    assert.ok(!found.includes("add retry to the client"), "nor is a part whose only noun is prose");
  }
});

test("unmetBriefParts: a bare README is met by README.md, and a symbol by the code the run left behind", () => {
  // The bare-filename rule: the brief writes "the README", the tree holds README.md. Comparing the basename
  // minus its extension is what makes those the same requirement.
  assert.deepEqual(unmetBriefParts(["update the README"], { touchedFiles: ["docs/README.md"] }), []);
  assert.deepEqual(unmetBriefParts(["update the CHANGELOG"], { touchedFiles: ["CHANGELOG.md"] }), []);
  // …but only for a BARE name. "client.go" must not be satisfied by "client.py" — an extension the brief wrote
  // is part of what it asked for.
  assert.equal(unmetBriefParts(["port it to client.go"], { touchedFiles: ["src/client.py"] }).length, 1);
  // That row alone does NOT pin the bare-name restriction, and calibration is how I found out: `client.py` is
  // refused by the endsWith arm before the stem comparison is ever reached, so deleting the restriction leaves
  // it green. The case that actually needs it is a DOUBLE extension, where stripping one lands exactly on the
  // name the brief wrote — a touched `client.go.bak` is a backup, not an answer to "port it to client.go".
  assert.equal(unmetBriefParts(["port it to client.go"], { touchedFiles: ["src/client.go.bak"] }).length, 1);
  // …and the same shape from the other side: for a name the brief left BARE, stripping one extension is the
  // whole point, so this must stay met.
  assert.deepEqual(unmetBriefParts(["update the README"], { touchedFiles: ["README.rst"] }), []);
  // The symbol side reads the code, not the file list: a part naming an identifier is met when the identifier is
  // in what this run left behind, wherever that is.
  assert.deepEqual(
    unmetBriefParts(["add streamingGetListZip to the port"], {
      touchedFiles: ["client.go"],
      diffText: "func (c *Client) StreamingGetListZip(id string) error { return nil }"
    }),
    []
  );
  assert.equal(unmetBriefParts(["add streamingGetListZip to the port"], { touchedFiles: ["client.go"], diffText: "func (c *Client) Get() {}" }).length, 1);
  // Empty in, empty out — never a finding out of nothing.
  assert.deepEqual(unmetBriefParts([], { touchedFiles: [] }), []);
  assert.deepEqual(unmetBriefParts(null, {}), []);
});

// v3.155.0 (P1): every part is judged, with a status that says who closed it, and "say why" is a structural
// slot — `SKIP: <path-or-symbol> — <reason>` — rather than prose the engine cannot read back.
test("judgeBriefParts: met by evidence, declared by a SKIP naming the part's OWN target, open, or unjudged", () => {
  const parts = ["add retry to the client", "write tests in client_test.go", "update the README", "make it faster"];
  const judged = judgeBriefParts(parts, {
    touchedFiles: ["src/client.go"],
    diffText: "func (c *Client) Retry() {}",
    skips: parseSkipDeclarations("SKIP: README — generated by the docs pipeline\nSKIP: docs — a directory is not a target")
  });
  assert.deepEqual(judged.map((r) => [r.part, r.status]), [
    ["add retry to the client", "unjudged"],
    ["write tests in client_test.go", "open"],
    ["update the README", "declared"],
    ["make it faster", "unjudged"]
  ]);
  assert.deepEqual([judged[2].declared, judged[2].reason], ["readme", "generated by the docs pipeline"]);
  // A SKIP covers a part only through a target the part names — "docs" covers nothing here.
  assert.equal(judged[1].status, "open");
  // Evidence is recorded, not just concluded from.
  const met = judgeBriefParts(["write tests in client_test.go"], { touchedFiles: ["pkg/client_test.go"] });
  assert.deepEqual([met[0].status, met[0].evidence], ["met", "touched pkg/client_test.go"]);
  // And the pre-v3.155.0 caller keeps its contract: open parts only, without statuses.
  assert.deepEqual(unmetBriefParts(parts, { touchedFiles: ["src/client.go"], diffText: "" }).map((u) => u.part), ["write tests in client_test.go", "update the README"]);
});

// ── the hold, over the real runAgent ──────────────────────────────────────────────────────────────

/** Drive a run whose model performs `calls` in order, then finishes. */
async function drive(cwd, { brief, calls = [], summary = "Done.", env = {}, anchorBrief, lastUser, options = {} }) {
  const bodies = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    const step = calls[index];
    const fn = step
      ? { name: step.name, arguments: JSON.stringify(step.args) }
      : { name: "finish", arguments: JSON.stringify({ summary }) };
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "brief-completeness",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: lastUser ?? brief }
      ],
      ...(anchorBrief != null ? { anchorBrief } : {}),
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 14,
      env: { ...process.env, ...env },
      ...options
    });
    return { result, bodies };
  } finally {
    mock.restore();
  }
}

/**
 * The refusal MESSAGE, not the request body that carries it. A request body also contains the brief, so
 * `body.includes("README")` is true whatever the refusal says — the assertion passes on a refusal that named
 * nothing. Calibration is how that was found: slicing the refusal to one part left the body-level assertion
 * green. Anchor a predicate to the text it is a claim about.
 */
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

const BRIEF = "Port the timeout handling into src/client.js, and update the README so it documents the new setting.";

function seed(cwd) {
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src/client.js"), "export function call() {}\n", "utf8");
  fs.writeFileSync(path.join(cwd, "README.md"), "# client\n", "utf8");
}

const PORT_EDIT = {
  name: "edit_file",
  args: { path: "src/client.js", old_string: "export function call() {}", new_string: "export function call({ timeout = 5000 } = {}) { return timeout; }" }
};

test("runAgent: `brief-part-unmet` — a brief part naming a file the run never touched is held", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    // Half the brief delivered. The self-report hold above this one would accept "I did the port and the README
    // was already fine"; this one looks at what the run touched and finds no README in it.
    const { result, bodies } = await drive(cwd, { brief: BRIEF, calls: [PORT_EDIT], summary: "Added the timeout setting." });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], 1);
    const refusal = refusalIn(bodies, "touched none of what they name");
    assert.ok(refusal, "the refusal reached the model");
    assert.ok(refusal.includes("README"), "and it NAMES the target that went untouched, rather than saying a part is missing");
    assert.equal(result.finished, true, "one-shot and liftable: the run still ends");
  });
});

// v3.173.0 (field, project A run 2, log line 3744): the part «не менять publish.ts, paths.ts …» was judged
// "names something this run never touched", and the hold demanded a SKIP: line for a file the brief FORBADE. A
// part that only forbids its named paths is met by leaving them alone — and the ledger row says so.
test("runAgent: `brief-part-unmet` — a part that forbids its paths is met by non-touch, and the ledger row says why", async () => {
  const { resolveProtectedPatterns, resolveProtectedPatternsDetailed } = await import("../scripts/lib/protected-paths.mjs");
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    fs.writeFileSync(path.join(cwd, "src/publish.ts"), "export const publish = 1;\n", "utf8");
    fs.writeFileSync(path.join(cwd, "src/paths.ts"), "export const paths = 1;\n", "utf8");
    const brief =
      "1. Port the timeout handling into src/client.js.\n" +
      "2. ПРАВИЛА ПРОДОЛЖЕНИЯ: не менять publish.ts, paths.ts — если тест кажется противоречивым, опиши противоречие в отчёте.\n" +
      "3. Update the README so it documents the new setting.";
    const { result } = await drive(cwd, {
      brief,
      calls: [PORT_EDIT, { name: "edit_file", args: { path: "README.md", old_string: "# client", new_string: "# client\n\n`timeout` defaults to 5000ms.\n" } }],
      summary: "Added the timeout setting and documented it; publish.ts and paths.ts untouched, as required.",
      options: {
        protectedPaths: resolveProtectedPatterns({ env: {}, taskText: brief }),
        protectedSources: resolveProtectedPatternsDetailed({ env: {}, taskText: brief }).sources
      }
    });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], undefined, "a prohibition honoured is not an unmet part");
    const ledger = JSON.parse(fs.readFileSync(path.join(cwd, ".reckon", "obligations.json"), "utf8"));
    const row = (ledger.entries ?? []).find((e) => e.kind === "brief-part" && /не менять publish\.ts/.test(String(e.text ?? "")));
    assert.ok(row, "the prohibition part has its own ledger row");
    assert.equal(row.status, "met");
    assert.equal(row.evidence, "left untouched, as the brief forbids");
  });
});

test("runAgent: the same brief with BOTH parts delivered does not hold — this is the direction that must stay silent", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { result } = await drive(cwd, {
      brief: BRIEF,
      calls: [PORT_EDIT, { name: "edit_file", args: { path: "README.md", old_string: "# client", new_string: "# client\n\n`timeout` defaults to 5000ms.\n" } }],
      summary: "Added the timeout setting and documented it."
    });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], undefined, "a delivered brief must not be accused");
    assert.equal(result.finished, true);

    const brief = "1. Port the timeout handling into src/client.js.\n2. Sync CodeGraph with `node /cache/codegraph/npm-shim.js sync`.";
    const typed = await drive(cwd, {
      brief,
      calls: [{ name: "edit_file", args: { path: "src/client.js", old_string: "5000", new_string: "3000" } }],
      summary: "Updated the timeout to 3000 ms. The CodeGraph sync is still pending.",
      options: { resultContract: {
        v: 1, result_type: "mixed", output_language: "en", source: { task: brief, answers: [] },
        criteria: [{ id: "AC1", text: "Report the updated timeout and the status of the sync.", verification: "response", deliverable: "response", origin: "human" }]
      } }
    });
    assert.equal(typed.result.reliability.holdCounts["brief-part-unmet"], undefined, "a typed result uses its criteria instead of requiring edits to the command executable");
    assert.equal(typed.result.reliability.holdCounts["multi-part-brief"], undefined);
    assert.equal(typed.result.finished, true);
  });
});

test("runAgent: TWO unmet parts are both named in the refusal — a sample teaches fix-one-and-rerun", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    // The unit test above proves `unmetBriefParts` RETURNS both; this proves both survive into the message the
    // model actually reads. Calibration is why this test exists: with only one unmet part in the fixture,
    // slicing the refusal to a sample changed nothing and the guarantee was pinned nowhere.
    const { result, bodies } = await drive(cwd, {
      brief:
        "Port the timeout handling into src/client.js. The README must document the new setting. " +
        "And add the cases to tests/timeout.test.js.",
      calls: [PORT_EDIT],
      summary: "Added the timeout setting."
    });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], 1);
    const refusal = refusalIn(bodies, "touched none of what they name");
    assert.ok(refusal, "the refusal reached the model");
    assert.ok(refusal.includes("README"), "the first unmet target is named");
    assert.ok(refusal.includes("timeout.test.js"), "and so is the second — every one, not a sample");
    assert.equal(result.finished, true);
  });
});

test("runAgent: on a CONTINUATION the parts come from the canonical task, not from the turn that continues it", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    // The v3.135.0 class, one field over — the same seam the port direction was fixed at in v3.147.0. On a
    // resume the last user message is a reviewer's note; decomposing THAT gives the run's own follow-up as the
    // requirement list and the operator's actual brief is never checked. `anchorBrief` is the canonical task,
    // and it is what every other classifier in the engine already reads.
    const review = "Посмотри ещё раз, таймаут выглядит неправильно.";
    const { result } = await drive(cwd, {
      anchorBrief: `${BRIEF}\n\n${review}`,
      lastUser: review,
      calls: [PORT_EDIT],
      summary: "Fixed the timeout."
    });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], 1, "the canonical brief still has an unanswered part");

    // …and the other direction: with no anchor there is nothing but the review, which states one demand. The
    // hold stays blind, which is correct — not a silent pass, an honest absence of evidence.
    const bare = await drive(cwd, { anchorBrief: null, lastUser: review, calls: [PORT_EDIT], summary: "Fixed the timeout." });
    assert.equal(bare.result.reliability.holdCounts["brief-part-unmet"], undefined);
  });
});

test("runAgent: a SKIP line in the finish summary closes the part — no hold, `declared` in the ledger, and read back on a resume", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { result } = await drive(cwd, {
      brief: BRIEF,
      calls: [PORT_EDIT],
      summary: "Added the timeout setting.\nSKIP: README — the README is generated from the code comments by the docs pipeline"
    });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], undefined, "a declared part is not an unmet one");
    // The ledger: one part met by evidence, one declared — and it says which is which.
    assert.match(result.obligations.vector, /^brief 2\/2 \(1 declared\)/);
    assert.equal(result.obligations.file, ".reckon/obligations.json");
    const ledger = readObligations(cwd);
    const brief = ledger.entries.filter((e) => e.kind === "brief-part");
    assert.deepEqual(brief.map((e) => e.status), ["met", "declared"]);
    assert.match(brief[0].evidence, /touched src\/client\.js/);
    assert.deepEqual([brief[1].via, brief[1].target, brief[1].reason], ["SKIP", "readme", "the README is generated from the code comments by the docs pipeline"]);
    assert.ok(fs.existsSync(obligationsPath(cwd)));

    // v3.151.0's rule, one file over: the resume finishes with a PLAIN summary and is still not held, because
    // the declaration is a fact about the work the record already carries. (The resume's edit has to land on
    // the file as the first run LEFT it — the first draft of this fixture re-sent the first edit, which no
    // longer matched, and the run ended stuck before any finish judged anything.)
    const resumeEdit = { name: "edit_file", args: { path: "src/client.js", old_string: "return timeout;", new_string: "return timeout | 0;" } };
    const again = await drive(cwd, { brief: BRIEF, calls: [resumeEdit], summary: "Adjusted the timeout." });
    assert.equal(again.result.stopReason, "finished");
    assert.equal(again.result.reliability.holdCounts["brief-part-unmet"], undefined, "recorded SKIPs are read first");
    assert.match(again.result.obligations.vector, /^brief 2\/2 \(1 declared\)/);
  });
});

test("runAgent: a run that never finished is still RECORDED — the brief judged against the tree as it stands", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    // The edit never lands (the anchor is wrong), every finish is rejected for 0 edits, and the run ends stuck.
    // No finish attempt ever judged the brief; the end of the run does, so the ledger says 0/2 rather than
    // nothing — a record that goes missing exactly on the runs that went wrong is the v1.39 rule inverted.
    const missing = { name: "edit_file", args: { path: "src/client.js", old_string: "not in the file", new_string: "x" } };
    const { result } = await drive(cwd, { brief: BRIEF, calls: [missing], summary: "Done." });
    assert.notEqual(result.stopReason, "finished");
    assert.ok(result.obligations, "the ledger is written for a run that did not finish");
    assert.match(result.obligations.vector, /^brief 0\/2/);
  });
});

test("runAgent: the ledger is written even when nothing holds, and the plan's ticks are `claimed`, never `met`", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const plan = { name: "update_plan", args: { steps: [{ description: "port the timeout", status: "completed" }, { description: "document it", status: "completed" }] } };
    const { result } = await drive(cwd, {
      brief: BRIEF,
      calls: [plan, PORT_EDIT, { name: "edit_file", args: { path: "README.md", old_string: "# client", new_string: "# client\n\n`timeout` defaults to 5000ms.\n" } }],
      summary: "Added the timeout setting and documented it."
    });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], undefined);
    assert.match(result.obligations.vector, /^brief 2\/2 · plan 2\/2 \(claimed\)/);
    const ledger = readObligations(cwd);
    assert.deepEqual(ledger.entries.filter((e) => e.kind === "plan-step").map((e) => [e.status, e.note]), [["claimed", "ticked by the model"], ["claimed", "ticked by the model"]]);
  });
});

test("runAgent: RECKON_ALLOW_PARTIAL_BRIEF=1 is the operator's lift, and it lifts this hold only", async () => {
  await withTempWorkspace(async (cwd) => {
    seed(cwd);
    const { result } = await drive(cwd, {
      brief: BRIEF,
      calls: [PORT_EDIT],
      summary: "Added the timeout setting.",
      env: { RECKON_ALLOW_PARTIAL_BRIEF: "1" }
    });
    assert.equal(result.reliability.holdCounts["brief-part-unmet"], undefined, "the lift is the operator's, and it works");
    // The self-report hold is a different guarantee and keeps firing — an accepted partial brief still has to be
    // ACCOUNTED for. A lift that silently widened to the neighbouring hold would be the v3.151.0 class.
    assert.equal(result.reliability.holdCounts["multi-part-brief"], 1, "the neighbouring hold is untouched by the lift");
    assert.equal(result.finished, true);
  });
});
