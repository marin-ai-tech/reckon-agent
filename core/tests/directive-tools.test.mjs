// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The resume boundary between what the prompt promises and what the tool list carries.
//
// Field defect (v3.139.0, ECM Java→Go, iteration 30, verbatim): "the instructions mention BEFORE finish must
// call report_existing_check … I don't see report_existing_check tool in function list. So can't call it."
// The prefix that named the tool was replayed from run 1; the tool list was rebuilt for run 2. Both were
// honest; nothing checked that they agreed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runAgent } from "../scripts/lib/agent.mjs";
import { loadDirective } from "../scripts/lib/directive-assets.mjs";
import {
  DIRECTIVE_TOOL_CLAIMS,
  auditDirectiveClaims,
  isUnmetToolNote,
  promptClaimedTools,
  promptDemandsTool,
  unmetToolClaims,
  unmetToolNote,
  UNMET_TOOL_NOTE_PREFIX
} from "../scripts/lib/directive-tools.mjs";
import { directivesDir } from "../scripts/lib/directive-assets.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";
import { LEAN_TASK_SYSTEM_PROMPT, LEAN_TOOLS, leanToolDefinition, resolveExecutionProfile } from "../scripts/lib/execution-profile.mjs";

// The tools buildToolDefinitions mounts CONDITIONALLY — the only ones a directive can promise and a run not keep.
const CONDITIONAL_TOOLS = ["report_existing_check", "code_search", "code_recall", "memory_search", "ask_user_question", "edit_in_symbol", "web_search", "paper_search"];

function everyDirective() {
  return fs
    .readdirSync(directivesDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => ({ name: f.replace(/\.md$/, ""), text: loadDirective(f.replace(/\.md$/, "")) }));
}

// ---------------------------------------------------------------------------------------------------------
// The membership rule, enforced (v3.143.0). The harness audited every directive against every conditionally-
// mounted tool and found read-once.md obliging code_search on every read-only run, uncovered by the table
// because its markers were written for another directive's wording. Every sentence that obliges a conditional
// tool must now carry a row, hedge, or prohibit — over every shipped directive, not the two I had in mind.
// ---------------------------------------------------------------------------------------------------------

test("no shipped directive obliges a conditionally-mounted tool without a claim row, a hedge, or a prohibition", () => {
  const audit = auditDirectiveClaims(everyDirective(), CONDITIONAL_TOOLS);
  assert.deepEqual(
    audit.uncovered,
    [],
    `an obligation for a tool the run may not carry, with nothing to reconcile it:\n${JSON.stringify(audit.uncovered, null, 2)}`
  );
  // The audit is not vacuous: it sees the rows, the hedges and the prohibition it was built to tell apart.
  // v3.175.0 (R9): the existing-check paragraph is its own directive now, injected only when the check is armed.
  assert.ok(audit.covered.some((r) => r.directive === "existing-check" && r.tool === "report_existing_check"));
  assert.ok(!audit.covered.some((r) => r.directive === "no-anchor-write" && r.tool === "report_existing_check"), "no-anchor-write no longer names the tool");
  assert.ok(audit.hedged.some((r) => r.directive === "read-once" && r.tool === "code_search"), "read-once hedges now");
  assert.ok(audit.prohibited.some((r) => r.directive === "anchored-edit" && r.tool === "code_recall"), "a prohibition is a second exit");
});

// v3.144.0 — the harness probed the vocabulary with 13 prose shapes and 5 read wrongly (two I had predicted, three
// new). Every shape here is theirs or the counter-arm they named; the `want` column is what the clause DOES to the
// tool, which is the labelling their own first probe got backwards.
test("the harness's thirteen prose shapes — what each clause does to the tool", () => {
  const shapes = [
    ["Do NOT read the whole file, confirm with code_search instead.", "uncovered", "a prohibition about one thing, an obligation about the tool"],
    ["Use code_search where the index permits.", "hedged", "a hedge in plain English outside the old vocabulary"],
    ["Do not page through the file: use code_search to find the symbol.", "uncovered", "the colon — the shape read-once.md itself used"],
    ["Use code_search to find the symbol, then search_text for its callers.", "uncovered", "a sequence is not an alternative"],
    ["Even if code_search is not available, confirm the symbol exists.", "uncovered", "'available' inside its own negation"],
    ["Use code_search first, do not page through the file.", "uncovered", "a prohibition AFTER the tool — the position test"],
    ["Use code_search—do NOT page through the file.", "uncovered", "an unspaced em dash"],
    ["Do NOT run search_text, code_recall, code_search, read_file, or run_command before the first edit.", "prohibited", "anchored-edit's list stays one prohibition"],
    ["Locate it with search_text / code_search for the domain terms.", "hedged", "an alternation with an always-mounted tool"],
    ["Confirm with code_search, or search_text when there is no index, before claiming absence.", "hedged", "an alternation joined by 'or'"],
    ["If code_search is available, use it to fetch that symbol directly.", "hedged", "the plain hedge"],
    ["Use code_search unless you already know the file.", "uncovered", "'unless' is not proposed as a hedge — the harness's own reading"],
    ["Never claim absence without code_search.", "uncovered", "'never … without X' obliges X"]
  ];
  for (const [text, want, why] of shapes) {
    const audit = auditDirectiveClaims([{ name: "probe", text }], ["code_search", "code_recall"]);
    const got = ["covered", "prohibited", "hedged", "uncovered"].filter((k) => audit[k].some((r) => r.tool === "code_search"));
    assert.deepEqual(got, [want], `${why}: "${text}"`);
  }
});

// v3.148.3 — the harness measured the hedge vocabulary at 3 of 14 on ordinary English and named the cost: not
// the red build, but what it tempts. An author whose build fails on a real hedge can reword, or can add a claim
// row — converting a hedge, which keeps its own promise, into a covered obligation. The suite would be green
// and the audit would have taught a house dialect.
test("eleven hedges the vocabulary did not carry, each acknowledging the tool may not be there", () => {
  for (const hedge of [
    "only there when the workspace is indexed",
    "if the workspace has an index",
    "on an indexed workspace",
    "assuming it is mounted",
    "should it be offered",
    "provided the index exists",
    "unless the index is missing",
    "it may not be mounted",
    // v3.153.2: the corpus row here was "which is not always present", and `which` grammatically attaches to
    // "the symbol" in the carrier sentence, not to the tool. It passed only because the modal/aspect arms took
    // no subject at all — the property the structural shape exists to require. Spelled unambiguously now; the
    // ambiguity is reported to the harness rather than kept green by a blind arm.
    "though the tool is not always present",
    // The harness's H6: a POSITIVE modal over a NEGATIVE availability word says what a negated modal over a
    // positive one says. "It could be absent" is "it may not be present".
    "though it could be absent",
    "though it might be missing",
    "though the index could be absent",
    "since the tool might be absent",
    "as the server can be missing",
    "wherever it is offered",
    "in workspaces that have one",
    // v3.152.0: the rows the retired phrasing list used to carry alone. The structures already covered every
    // one of them — removing the list was pure loss, 19 of 19 still recognised.
    "if code_search is available",
    // The shipped `read-once` directive's own shape, which retiring the phrasing list turned red: the subject is
    // a slash-joined pair. One item must still be the tool or a substrate — see the counter-arm below.
    "if code_search / code_recall is available",
    "when code_search or the index is present",
    "when the index is present",
    "if the tool is installed",
    "unless the server is absent",
    "assuming the repo is indexed"
  ]) {
    const text = `Use code_search to find the symbol, ${hedge}.`;
    const audit = auditDirectiveClaims([{ name: "probe", text }], ["code_search"]);
    const got = ["covered", "prohibited", "hedged", "uncovered"].filter((k) => audit[k].some((r) => r.tool === "code_search"));
    assert.deepEqual(got, ["hedged"], `a hedge in ordinary English: "${text}"`);
  }
});

// And the arm that decides whether the detector above is safe rather than merely wide. The error directions are
// not symmetric: a MISSED hedge fails the build loudly, a FALSE hedge lets an uncovered obligation through in
// silence. So a hedge needs a condition AND an availability predicate AND a subject that is the tool or the
// substrate it needs — never a condition about the task, and never an availability word about something else.
// Without these rows the vocabulary above could be widened until everything hedges and nothing would say so.
test("a condition about the TASK is not a hedge, and neither is availability language about something else", () => {
  for (const [text, why] of [
    ["Use code_search if the symbol is a method.", "a task condition with no availability word"],
    ["Use code_search when the callers are not obvious.", "a task condition"],
    ["Use code_search to find where the symbol is present.", "'present', but a symbol is not a substrate"],
    ["Use code_search to check that the test file exists.", "'exists' about a file"],
    ["Use code_search and confirm the import is present in the module.", "'present' about an import"],
    ["Use code_search only for symbols you cannot name.", "'only' restricting the task, not availability"],
    // v3.152.0 (harness proposal 2): when a structural rule replaces a phrasing list, RETIRE the list. v3.148.3
    // kept the old `HEDGE_RE` and tried it FIRST, so bare `available` — which requires no subject at all, the
    // one property the new shape exists to require — went on hedging any sentence it appeared in. Measured at
    // 12 of 12 non-substrate subjects; the same sentences with present/enabled/installed/mounted were already
    // correct, which is what made it a survival of the list rather than a gap in the structures.
    ["Use code_search only when the caller is available for review.", "bare 'available' about a person, not a substrate"],
    ["Use code_search only when the reviewer is available for review.", "…and it was never about the subject"],
    ["Use code_search if you have the time.", "'if you have' needs no subject either"],
    ["Use code_search when you have a moment.", "…nor does 'when you have'"],
    ["Use code_search only when the caller / the reviewer is available for review.", "a coordinated list of non-substrates is still not a subject"],
    // v3.153.2: the modal and aspect arms took no subject, so these four hedged — 4 of 4 on non-substrate
    // subjects, in the SILENT direction. Found while taking the harness's H6, which touches the same arms.
    ["Use code_search to confirm the symbol may not be present in the module.", "a modal about a symbol is not a hedge about the tool"],
    ["Use code_search to confirm the field might not be there after the migration.", "…nor about a field"],
    ["Use code_search: the caller may not be available for review this week.", "…nor about a person"],
    ["Use code_search to check the import will not be missing after the rename.", "…nor about an import"],
    ["Use code_search to check the symbol is not always present in older tags.", "the aspect arm needs a substrate too"],
    // `will`/`would` are not uncertainty. Taking H6 made `not` optional for may/might/could/can, whose meaning
    // is doubt whichever way the availability word points; this row is why it was not made optional for these.
    ["Use code_search to find the symbol; the index will be there once the workspace is indexed.", "asserting presence is the opposite of hedging it"],
    // A concessive obliges the tool REGARDLESS of availability, so it is the opposite of a hedge however much
    // availability language it carries. Both of these hedge without the guard — measured, not assumed.
    ["Even if the workspace is indexed, use code_search rather than assuming.", "'even if' concedes and still obliges"],
    ["Even when the index exists, use code_search to confirm the caller list.", "'even when' concedes and still obliges"]
  ]) {
    const audit = auditDirectiveClaims([{ name: "probe", text }], ["code_search"]);
    const got = ["covered", "prohibited", "hedged", "uncovered"].filter((k) => audit[k].some((r) => r.tool === "code_search"));
    assert.deepEqual(got, ["uncovered"], `${why}: "${text}"`);
  }
});

// v3.145.0 — the harness probed the obligation-verb list: 11 of 17 realistic obligations read as prohibitions,
// and a boundary bug beside them let any hyphenated compound defeat a prohibition by accident.
test("eleven obligation verbs the list missed, each after a prohibition about something else", () => {
  for (const verb of ["lean on", "reach for", "rely on", "trace with", "inspect with", "examine with", "jump to", "resolve through", "map with", "pull up", "list with"]) {
    const text = `Do NOT read the whole file, ${verb} code_search instead.`;
    const audit = auditDirectiveClaims([{ name: "probe", text }], ["code_search"]);
    assert.equal(audit.uncovered.length, 1, `"${verb}" obliges the tool: ${text}`);
    assert.equal(audit.prohibited.length, 0, text);
  }
});

test("a hyphen is not a word boundary here — a compound never breaks a prohibition by accident", () => {
  // Verb-less after the compound, so the only thing that could break the prohibition is the stem inside it.
  for (const text of [
    "do NOT hand-search around code_search results.",
    "do NOT cross-check code_search against grep by hand.",
    "do NOT double-check code_search output line by line.",
    "do NOT re-run code_search on every file.",
    "do NOT research code_search internals."
  ]) {
    const audit = auditDirectiveClaims([{ name: "probe", text }], ["code_search"]);
    assert.equal(audit.prohibited.length, 1, `the compound stays a prohibition: ${text}`);
  }
  // The counter-arm: the same verb standing alone does break it.
  const standalone = auditDirectiveClaims([{ name: "probe", text: "do NOT grep by hand, check with code_search." }], ["code_search"]);
  assert.equal(standalone.uncovered.length, 1);
  // The harness's three rows, verbatim. They isolated the hyphen only because `let` was not a verb; "let
  // code_search do it" obliges the tool, so `let` is a verb now and all three read as the obligation they are.
  for (const text of [
    "do NOT hand-search, let code_search do it",
    "do NOT grep by hand, let code_search do it",
    "do NOT research it, let code_search do it"
  ]) {
    const audit = auditDirectiveClaims([{ name: "probe", text }], ["code_search"]);
    assert.equal(audit.uncovered.length, 1, `"let X do it" is an instruction about X: ${text}`);
  }
});

test("the audit tells the three exits apart, and calls an unhedged obligation what it is", () => {
  const audit = auditDirectiveClaims(
    [
      { name: "a", text: "Before finishing, you MUST call report_existing_check once to record it. Also: if code_recall is available, use it." },
      { name: "b", text: "Do NOT run code_search before the first edit. Confirm with code_search before claiming absence." },
      { name: "c", text: "Locate it with search_text / code_search for the domain terms." }
    ],
    ["report_existing_check", "code_recall", "code_search"]
  );
  assert.deepEqual(audit.covered.map((r) => `${r.directive}:${r.tool}`), ["a:report_existing_check"]);
  assert.deepEqual(audit.hedged.map((r) => `${r.directive}:${r.tool}`), ["a:code_recall", "c:code_search"], "an always-mounted alternative is a hedge");
  assert.deepEqual(audit.prohibited.map((r) => `${r.directive}:${r.tool}`), ["b:code_search"]);
  assert.deepEqual(audit.uncovered.map((r) => `${r.directive}:${r.tool}`), ["b:code_search"], "the read-once shape, before it was hedged");
});

// v3.175.0 (R9): the replayed prefix of a no-anchor run whose existing-equivalent check is armed — the localization
// directive plus the existing-check paragraph, joined the way agent.mjs injects them (a brief with a start list
// gets the first alone, and no demand for the tool).
const NO_ANCHOR = `${loadDirective("no-anchor-write")} ${loadDirective("existing-check").trim()}`;

// A reviewer verdict pasted into a continuation — the shape that actually flipped hasAnchors in the field.
const PASTED_REVIEW = [
  "The reviewer rejected the port. The offending code:",
  "```go",
  "func GetFileInfos() {",
  "  a()",
  "  b()",
  "}",
  "```",
  "Fix it."
].join("\n");

function finishNow() {
  return buildSseResponse([
    { choices: [{ delta: { content: "ok" } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: "c1", type: "function", function: { name: "finish", arguments: '{"summary":"done"}' } }
            ]
          },
          finish_reason: "tool_calls"
        }
      ]
    },
    { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
  ]);
}

// One driven run; returns what actually went over the wire on its first turn.
async function driveRun(cwd, overrides, { events } = {}) {
  const mock = installFetchMock(async () => finishNow());
  try {
    await runAgent({
      workspaceRoot: cwd,
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 2,
      onProgress: events ? (e) => events.push(typeof e === "string" ? e : e?.message ?? "") : undefined,
      ...overrides
    });
  } finally {
    mock.restore();
  }
  const body = JSON.parse(mock.calls[0].init.body);
  return {
    messages: body.messages,
    systemText: body.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n"),
    tools: (body.tools ?? []).map((t) => t.function.name),
    toolDefinitions: body.tools ?? []
  };
}

function withAgentEnv(fn) {
  const restore = [
    setEnv("RECKON_API_KEY", "sk-test"),
    setEnv("RECKON_BASE_URL", "https://api.example.com"),
    setEnv("RECKON_PLAN", "0")
  ];
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const undo of restore.reverse()) undo();
    });
}

// ---------------------------------------------------------------------------------------------------------
// The claim table itself. A marker that no longer matches its directive is a check that cannot fire, so it is
// pinned against the directive the engine actually injects — edit that sentence and this goes red rather than
// silently disarming every test below it.
// ---------------------------------------------------------------------------------------------------------

test("every directive tool-claim marker is verbatim in the directive it comes from", () => {
  assert.ok(DIRECTIVE_TOOL_CLAIMS.length > 0, "the claim table is not empty");
  for (const claim of DIRECTIVE_TOOL_CLAIMS) {
    const source = loadDirective(claim.source);
    assert.ok(
      source.includes(claim.marker),
      `${claim.tool}: marker "${claim.marker}" is not in ${claim.source}.md — the claim can never fire`
    );
    assert.ok(source.includes(claim.tool), `${claim.source}.md names ${claim.tool}`);
  }
});

test("promptClaimedTools reads the demand off the prompt, wherever it sits", () => {
  const replayed = [{ role: "system", content: NO_ANCHOR }, { role: "user", content: "continue" }];
  assert.ok(promptDemandsTool(replayed, "report_existing_check"), "a replayed prefix still demands it");
  assert.deepEqual(
    [...promptClaimedTools(replayed)].sort(),
    ["code_recall", "code_search", "report_existing_check"]
  );
  assert.equal(promptDemandsTool([{ role: "system", content: "plain prefix" }], "report_existing_check"), false);
});

test("a claim is only read from engine-authored channels, never from the model or a tool result", () => {
  const quoted = [
    { role: "assistant", content: `I recall that ${NO_ANCHOR}` },
    { role: "tool", tool_call_id: "t1", content: NO_ANCHOR }
  ];
  assert.equal(promptClaimedTools(quoted).size, 0, "a model turn quoting a directive is not a promise the engine made");
});

test("unmetToolClaims is empty when the list keeps the promise, and names only what is missing", () => {
  const replayed = [{ role: "system", content: NO_ANCHOR }];
  assert.deepEqual(
    unmetToolClaims(replayed, ["report_existing_check", "code_search", "code_recall", "finish"]),
    [],
    "nothing to report when prompt and list agree"
  );
  assert.deepEqual(
    unmetToolClaims(replayed, ["report_existing_check", "code_search", "finish"]),
    ["code_recall"],
    "only the absent one is named"
  );
});

test("unmetToolNote names the tools and a substitute, and abstains when there is nothing to say", () => {
  assert.equal(unmetToolNote([]), null);
  assert.equal(unmetToolNote(undefined), null);
  const one = unmetToolNote(["code_recall"]);
  assert.match(one, /`code_recall`/);
  assert.match(one, /NOT in your function list/);
  assert.match(one, /use code_search \/ search_text instead/, "a reason is actionable, a symptom is not");
  assert.doesNotMatch(one, /they are/, "singular reads as singular");
  const two = unmetToolNote(["code_search", "code_recall"]);
  assert.match(two, /`code_recall`, `code_search`/, "named, sorted, both");
});

// ---------------------------------------------------------------------------------------------------------
// The field case, driven end to end.
// ---------------------------------------------------------------------------------------------------------

test("runAgent: a resume whose replayed prefix demands report_existing_check still carries the tool", async () => {
  await withAgentEnv(async () => {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".codegraph"));
      fs.writeFileSync(path.join(cwd, "a.js"), "const x = 1;\n", "utf8");

      const fresh = await driveRun(cwd, {
        initialMessages: [
          { role: "system", content: "edit" },
          { role: "user", content: "add a combo multiplier somewhere" }
        ]
      });
      assert.match(fresh.systemText, /you MUST call report_existing_check/, "the fresh run promises the tool");
      assert.ok(fresh.tools.includes("report_existing_check"), "and the fresh run carries it");

      // The continuation: the prefix replayed verbatim (compactResumeHistory keeps every system message),
      // plus the operator's new turn — which carries pasted code, so the recomputed conditions disagree.
      const resumed = await driveRun(cwd, {
        resume: true,
        initialMessages: [
          ...fresh.messages.filter((m) => m.role === "system"),
          { role: "user", content: "add a combo multiplier somewhere" },
          { role: "assistant", content: "(used tools)" },
          { role: "user", content: PASTED_REVIEW }
        ]
      });
      assert.match(resumed.systemText, /you MUST call report_existing_check/, "the promise is replayed");
      assert.ok(
        resumed.tools.includes("report_existing_check"),
        "and the tool is still mounted — the model must never have to reason about its absence"
      );

      // The prefix is what pays for the cache, so the fix must not have touched it.
      assert.equal(
        resumed.messages.filter((m) => m.role === "system").length,
        fresh.messages.filter((m) => m.role === "system").length,
        "the replayed prefix is not re-injected, re-ordered or extended"
      );
    });
  });
});

test("runAgent: a resume whose prefix does NOT demand the check does not mount it", async () => {
  await withAgentEnv(async () => {
    await withTempWorkspace(async (cwd) => {
      // .codegraph + write + no pasted anchors: the OLD condition (write && !hasAnchors && hasCodeIndex) is
      // true here, so this is the other direction of the same seam — the tool follows the prompt, not the
      // conditions, and "mount it whenever we can" would fail exactly here.
      fs.mkdirSync(path.join(cwd, ".codegraph"));
      const run = await driveRun(cwd, {
        resume: true,
        initialMessages: [
          { role: "system", content: "a prefix that promises nothing" },
          { role: "user", content: "add a combo multiplier somewhere" }
        ]
      });
      assert.doesNotMatch(run.systemText, /report_existing_check/, "nothing in the prompt asks for it");
      assert.ok(
        !run.tools.includes("report_existing_check"),
        "so the run does not offer it, and the finish hold does not demand a verdict the run never asked for"
      );
    });
  });
});

test("runAgent: a demanded tool that cannot be mounted is named to the agent and to the operator", async () => {
  await withAgentEnv(async () => {
    await withTempWorkspace(async (cwd) => {
      // No .codegraph and no discoverable MCP (home points at the empty workspace), so code_recall and
      // code_search cannot exist on this run — while the replayed prefix still names both.
      const restoreHome = setEnv("HOME", cwd);
      const restoreProfile = setEnv("USERPROFILE", cwd);
      const restoreMcp = setEnv("RECKON_CODEGRAPH_MCP", undefined);
      const events = [];
      try {
        const run = await driveRun(
          cwd,
          {
            resume: true,
            initialMessages: [
              { role: "system", content: NO_ANCHOR },
              { role: "user", content: "add a combo multiplier somewhere" }
            ]
          },
          { events }
        );
        assert.ok(!run.tools.includes("code_recall"), "no MCP, so no code_recall");
        assert.ok(!run.tools.includes("code_search"), "no index, so no code_search");
        assert.ok(run.tools.includes("report_existing_check"), "the one that CAN be kept is still kept");

        const last = run.messages[run.messages.length - 1];
        assert.equal(last.role, "user", "the correction rides after the prefix, never inside it");
        assert.match(last.content, /`code_recall`, `code_search`/, "both absent tools are named");
        assert.doesNotMatch(last.content, /report_existing_check/, "a tool that IS mounted is not reported absent");
        assert.ok(
          events.some((m) => /Tool\/prompt mismatch: the instructions name code_recall, code_search/.test(m)),
          `the operator is told too — saw: ${JSON.stringify(events)}`
        );
      } finally {
        restoreMcp();
        restoreProfile();
        restoreHome();
      }
    });
  });
});

test("isUnmetToolNote recognises a correction and nothing else", () => {
  assert.ok(isUnmetToolNote({ role: "user", content: unmetToolNote(["code_recall"]) }));
  assert.ok(!isUnmetToolNote({ role: "system", content: unmetToolNote(["code_recall"]) }), "the prefix is never a note");
  assert.ok(!isUnmetToolNote({ role: "user", content: "add a combo multiplier" }));
  assert.ok(!isUnmetToolNote(null));
  assert.ok(unmetToolNote(["code_recall"]).startsWith(UNMET_TOOL_NOTE_PREFIX), "the note carries its own marker");
});

// A correction is a fact with a lifetime — the same thing the whole fix is about. Replayed into a run whose
// list DOES carry the tool, an old correction becomes the defect it exists to prevent.
test("runAgent: a stale correction from an earlier run does not survive into one that keeps the promise", async () => {
  await withAgentEnv(async () => {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".codegraph"));
      const stale = unmetToolNote(["code_recall", "code_search"]);
      const run = await driveRun(cwd, {
        resume: true,
        initialMessages: [
          { role: "system", content: NO_ANCHOR },
          { role: "user", content: "add a combo multiplier somewhere" },
          { role: "user", content: stale },
          { role: "assistant", content: "(used tools)" },
          { role: "user", content: "keep going" }
        ]
      });
      assert.ok(run.tools.includes("code_search"), "this run HAS the index, so it carries code_search");
      const notes = run.messages.filter((m) => typeof m.content === "string" && m.content.startsWith(UNMET_TOOL_NOTE_PREFIX));
      assert.ok(
        notes.every((m) => !/`code_search`/.test(m.content)),
        `a correction must never outlive its condition — saw: ${JSON.stringify(notes.map((m) => m.content))}`
      );
      assert.ok(notes.length <= 1, "at most one correction survives, this run's");
    });
  });
});

test("runAgent: a run whose prompt and tool list agree appends no correction", async () => {
  await withAgentEnv(async () => {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, ".codegraph"));
      const run = await driveRun(cwd, {
        env: { ...process.env, HOME: cwd, USERPROFILE: cwd, RECKON_CODEGRAPH_MCP: "" },
        initialMessages: [
          { role: "system", content: "edit" },
          { role: "user", content: "fix the typo in a.js" }
        ]
      });
      assert.ok(!run.tools.includes("code_recall"));
      assert.doesNotMatch(run.systemText, /using code_recall and\/or code_search|Use code_recall\/code_search to find the symbol/,
        "fresh indexed guidance must not demand unmounted recall");
      assert.ok(
        !run.messages.some((m) => typeof m.content === "string" && /Tool availability on THIS run/.test(m.content)),
        "no note when there is nothing to correct"
      );
    });
  });
});

// adaptive-control (measurement gate): the lean profile mounts the basic tools only, and its short prompt names no
// tool the run does not carry - the same agreement this file guards for directives.
test("runAgent: RECKON_PROFILE=lean sends only the basic tools, and the lean prompt names only those", async () => {
  assert.deepEqual(unmetToolClaims([{ role: "system", content: LEAN_TASK_SYSTEM_PROMPT }], [...LEAN_TOOLS]), []);
  assert.equal(resolveExecutionProfile({}), "standard");
  assert.equal(resolveExecutionProfile({ RECKON_PROFILE: " Lean " }), "lean");
  assert.equal(resolveExecutionProfile({ RECKON_PROFILE: "minimal" }), "standard", "an unknown profile is the standard one");
  await withAgentEnv(async () => {
    await withTempWorkspace(async (cwd) => {
      const initialMessages = [{ role: "system", content: LEAN_TASK_SYSTEM_PROMPT }, { role: "user", content: "fix the typo in a.js" }];
      const events = [];
      // The engine's advice preambles stay out of a lean run; the project's own rules and the date stay in.
      const preambles = { rulesPreamble: "RULES-PREAMBLE-MARK", methodPreamble: "METHOD-PREAMBLE-MARK", projectRulesPreamble: "PROJECT-RULES-MARK" };
      const lean = await driveRun(cwd, { env: { ...process.env, HOME: cwd, USERPROFILE: cwd, RECKON_PROFILE: "lean" }, initialMessages, ...preambles }, { events });
      const standard = await driveRun(cwd, { env: { ...process.env, HOME: cwd, USERPROFILE: cwd }, initialMessages, ...preambles });
      for (const mark of ["RULES-PREAMBLE-MARK", "METHOD-PREAMBLE-MARK"]) {
        assert.ok(standard.systemText.includes(mark), `standard keeps ${mark}`);
        assert.ok(!lean.systemText.includes(mark), `lean drops ${mark}`);
      }
      assert.ok(lean.systemText.includes("PROJECT-RULES-MARK") && /Today's date is/.test(lean.systemText), "lean keeps the project's rules and the date");
      assert.ok(lean.tools.length > 0 && lean.tools.every((name) => LEAN_TOOLS.has(name)), lean.tools.join(", "));
      for (const name of ["read_file", "edit_file", "run_command", "finish"]) assert.ok(lean.tools.includes(name), name);
      assert.ok(standard.tools.length > lean.tools.length, "the standard profile keeps its wider list");
      assert.ok(events.some((e) => /Execution profile: lean/.test(e)), "the run says which profile it used");
      // The short tool form: the same tools in about a quarter of the bytes, the standard form left as it was.
      const bytes = (defs) => Buffer.byteLength(JSON.stringify(defs));
      const leanBytes = bytes(lean.toolDefinitions);
      const standardBasic = standard.toolDefinitions.filter((t) => LEAN_TOOLS.has(t.function.name));
      assert.ok(leanBytes < 2600 && bytes(standardBasic) > 3 * leanBytes, `lean ${leanBytes} B, standard basic ${bytes(standardBasic)} B`);
      assert.match(standardBasic.find((t) => t.function.name === "run_command").function.description, /background_wait/);
      const edit = lean.toolDefinitions.find((t) => t.function.name === "edit_file").function;
      assert.deepEqual(Object.keys(edit.parameters.properties), ["path", "old_string", "new_string", "replace_all"]);
      assert.deepEqual(edit.parameters.required, ["path", "old_string", "new_string"]);
    });
  });
});

test("leanToolDefinition: the short form keeps the name and strict, and only a provenance run's write_file says so", () => {
  const def = (name, description, strict) => ({ type: "function", function: { name, description, parameters: { type: "object", properties: {} }, ...(strict ? { strict: true } : {}) } });
  assert.equal(leanToolDefinition(def("apply_patch", "x")), null, "a tool outside the lean list has no short form");
  assert.equal(leanToolDefinition(def("constructor", "x")), null);
  const strictRead = leanToolDefinition(def("read_file", "long", true));
  assert.equal(strictRead.function.name, "read_file");
  assert.equal(strictRead.function.strict, true);
  assert.equal(leanToolDefinition(def("read_file", "long")).function.strict, undefined);
  assert.doesNotMatch(leanToolDefinition(def("write_file", "Write.")).function.description, /provenance/);
  assert.match(leanToolDefinition(def("write_file", "Write. A file you CREATE receives one provenance line automatically")).function.description, /provenance line automatically; never write your own attribution/);
  const a = leanToolDefinition(def("search_text", "x")), b = leanToolDefinition(def("search_text", "x"));
  a.function.parameters.properties.query.description = "changed";
  assert.equal(b.function.parameters.properties.query.description, undefined, "each call returns its own copy");
});
