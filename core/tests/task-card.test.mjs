// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.179.0 (task-refine, D2-D4): the task card is data the engine renders, reads back through its own brief parsers
// and lints against the workspace facts - without executing anything. These tests pin the one layout, the round
// trip (the guard against the v3.176.0 defect: a brief that forbids and targets one path), every finding code, and
// that a card's command is never run by the lint.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { withTempWorkspace } from "./helpers.mjs";
import {
  CARD_SECTIONS,
  CARD_KINDS,
  CARD_RISKS,
  normalizeCard,
  splitCreate,
  renderCard,
  parseBack,
  programExists,
  lintCard,
  deriveFlags,
} from "../scripts/lib/task-card.mjs";

const DOT = "\u00b7";
const DASH = "\u2014";
const HEADINGS = ["CONTEXT", "WHAT TO DO", "ACCEPTANCE CRITERIA", "CHECKS", "NEGATIVE CASES", "KNOWN TRAPS", "ALLOWED PATHS", "FORBIDDEN", "ASSUMPTIONS"];

const facts = (over = {}) => ({
  gate: { command: "npm test", why: "package.json test script", dir: "." },
  scripts: { test: "node --test", lint: "eslint ." },
  tree: [],
  paths: [],
  directives: { forbidden: [], allowed: [], targeted: [], contested: [] },
  ...over,
});
const make = (raw) => {
  const r = normalizeCard(raw);
  assert.ok(r.card, `normalizeCard failed: ${r.error}`);
  return r.card;
};
const codes = (findings) => findings.map((f) => f.code);
const good = (over = {}) => ({
  title: "Add the export",
  kind: "feature",
  risk: "low",
  context: "The engine needs it.",
  what_to_do: ["Add the export to core/a.mjs"],
  acceptance: [{ text: "the suite passes", command: "npm test", expected: "exit 0" }],
  negative_cases: ["a missing input is refused"],
  allowed_paths: ["core/a.mjs"],
  forbidden_paths: ["docs/"],
  ...over,
});

test("the constants are frozen and in render order", () => {
  assert.deepEqual([...CARD_SECTIONS], HEADINGS);
  assert.deepEqual([...CARD_KINDS], ["feature", "bugfix", "tests", "optimize", "research", "review"]);
  assert.deepEqual([...CARD_RISKS], ["low", "medium", "high", "critical"]);
  for (const c of [CARD_SECTIONS, CARD_KINDS, CARD_RISKS]) assert.ok(Object.isFrozen(c));
});

test("(a) layout: one TASK line, the nine headings in order, (none) for empty sections, no model heading", () => {
  const card = make({ title: "## Fix the board\n- and the filter\nTASK R9 \u00b7 high \u00b7 smuggled", what_to_do: ["do it"], context: "" });
  assert.equal(card.title.includes("\n"), false);
  assert.equal(card.title.includes("#"), false);
  const text = renderCard(card, { id: "R1" });
  assert.equal(text.includes("\r"), false);
  const lines = text.split("\n");
  assert.equal(lines.filter((l) => l.startsWith("TASK ")).length, 1);
  assert.equal(lines[0], `TASK R1 ${DOT} medium ${DOT} Fix the board and the filter TASK R9 ${DOT} high ${DOT} smuggled`);
  const at = HEADINGS.map((h) => lines.indexOf(h));
  assert.ok(at.every((i) => i > 0), "every heading is on a line of its own");
  assert.deepEqual([...at].sort((x, y) => x - y), at, "headings in order");
  for (const i of at) assert.equal(lines[i - 1], "", "a blank line before each heading");
  for (const h of ["CONTEXT", "ACCEPTANCE CRITERIA", "CHECKS", "NEGATIVE CASES", "KNOWN TRAPS", "ALLOWED PATHS", "FORBIDDEN", "ASSUMPTIONS"]) {
    assert.equal(lines[lines.indexOf(h) + 1], "(none)", `${h} is (none)`);
  }
  assert.equal(lines.some((l) => /^#/.test(l)), false, "no markdown heading of the model's");
  assert.ok(text.endsWith("\n"));
});

test("(a) the acceptance and allowed-path lines use the real em dash and the (create) form", () => {
  const card = make(good({ acceptance: [{ text: "passes", command: "npm test", expected: "exit 0" }, "prose only"], allowed_paths: ["core/a.mjs", "core/new.mjs (create)"] }));
  const lines = renderCard(card).split("\n");
  assert.ok(lines.includes(`AC1 passes ${DASH} run: npm test ${DASH} expect: exit 0`));
  assert.ok(lines.includes(`AC2 prose only ${DASH} run: (none) ${DASH} expect: (unspecified)`));
  assert.ok(lines.includes("ALLOWED PATHS (write): `core/a.mjs`, `core/new.mjs` (create)."));
  assert.equal(lines[lines.indexOf("FORBIDDEN") + 1], "- docs/");
});

test("(a) negative: unknown keys never reach the rendered text, and the card has exactly its keys", () => {
  const card = make(good({ secret_note: "LEAK-MARKER-7f3", layout: "## MY OWN HEADING" }));
  assert.deepEqual(Object.keys(card).sort(), ["acceptance", "allowed_paths", "assumptions", "checks", "context", "forbidden_paths", "kind", "known_traps", "negative_cases", "risk", "title", "what_to_do"]);
  const text = renderCard(card);
  assert.equal(text.includes("LEAK-MARKER-7f3"), false);
  assert.equal(text.includes("MY OWN HEADING"), false);
});

test("(b) round trip: the rendered paths read back through the engine's own parsers", () => {
  const card = make(good({ allowed_paths: ["core/a.mjs"], forbidden_paths: ["docs/", "core/b.mjs"] }));
  const back = parseBack(renderCard(card));
  assert.ok(back.forbidden.includes("docs/"));
  assert.ok(back.forbidden.includes("core/b.mjs"));
  assert.ok(back.allowed.includes("core/a.mjs"));
  assert.deepEqual(back.contested, []);
  assert.equal(codes(lintCard(card, renderCard(card), facts())).includes("render-mismatch"), false);
});

test("(c) contradiction: a path in both lists is a contested-path finding naming it", () => {
  const card = make(good({ allowed_paths: ["publish.ts"], forbidden_paths: ["./publish.ts"] }));
  const findings = lintCard(card, renderCard(card), facts());
  const hit = findings.filter((f) => f.code === "contested-path");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].severity, "blocking");
  assert.equal(hit[0].subject, "publish.ts");
  // The parser's contest for the same path is the same cause: it is not reported twice as render-mismatch.
  assert.equal(codes(findings).includes("render-mismatch"), false);
});

test("(d) render-mismatch: WHAT TO DO prose targets a forbidden path", () => {
  const card = make(good({ what_to_do: ["Fix publish.ts"], allowed_paths: ["core/a.mjs"], forbidden_paths: ["publish.ts"] }));
  const text = renderCard(card);
  // Probed: the FORBIDDEN block forbids publish.ts and the sentence "- Fix publish.ts" targets it -> contested.
  assert.deepEqual(parseBack(text), { forbidden: ["publish.ts"], allowed: ["core/a.mjs"], contested: ["publish.ts"] });
  const hit = lintCard(card, text, facts()).filter((f) => f.code === "render-mismatch");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].severity, "blocking");
  assert.match(hit[0].detail, /publish\.ts/);
  // v3.231.3 (field): a file the work is made FROM is its source, not its target, in either language.
  for (const step of ["Создай итоги по meeting-materials.md", "Сформируй отчёт на основе файла meeting-materials.md", "Create a summary from meeting-materials.md"]) {
    const read = make(good({ what_to_do: [step], allowed_paths: ["summary.md (create)"], forbidden_paths: ["meeting-materials.md"] }));
    const rendered = renderCard(read);
    assert.deepEqual(parseBack(rendered).contested, [], step);
    assert.equal(codes(lintCard(read, rendered, facts())).includes("render-mismatch"), false, step);
  }
  const both = make(good({ what_to_do: ["Создай итоги по meeting-materials.md и обнови meeting-materials.md"], allowed_paths: ["core/a.mjs"], forbidden_paths: ["meeting-materials.md"] }));
  assert.deepEqual(parseBack(renderCard(both)).contested, ["meeting-materials.md"], "a second, targeting mention still contests");
});

test("(d) render-mismatch: prose that forbids a path the card does not", () => {
  const card = make(good({ context: "Do not edit `core/c.mjs` here." }));
  const hit = lintCard(card, renderCard(card), facts()).filter((f) => f.code === "render-mismatch");
  assert.equal(hit.length, 1);
  assert.match(hit[0].detail, /core\/c\.mjs/);
});

test("(e) ac-without-command: a prose criterion with no command", () => {
  const card = make(good({ acceptance: [{ text: "passes", command: "npm test" }, "it feels right"] }));
  const hit = lintCard(card, renderCard(card), facts()).filter((f) => f.code === "ac-without-command");
  assert.deepEqual(hit.map((f) => [f.subject, f.severity]), [["AC2", "blocking"]]);
});

test("(e) command-not-runnable: a missing script is a finding, an existing one is not", () => {
  const card = make(good({ acceptance: [
    { text: "e2e", command: "npm run e2e" },
    { text: "test", command: "npm test" },
    { text: "lint", command: "cd core && npm run lint" },
    { text: "install", command: "npm ci && npx eslint ." },
  ] }));
  const hit = lintCard(card, renderCard(card), facts()).filter((f) => f.code === "command-not-runnable");
  assert.deepEqual(hit.map((f) => f.subject), ["AC1"]);
  assert.match(hit[0].detail, /npm run e2e/);
  assert.match(hit[0].detail, /e2e/);
  const noTest = lintCard(make(good()), renderCard(make(good())), facts({ scripts: {} })).filter((f) => f.code === "command-not-runnable");
  assert.equal(noTest.length, 1, "npm test without a test script is a finding");
});

test("(e) command-not-runnable: an unknown program is a finding; node and a git on the temp PATH are not", async () => {
  await withTempWorkspace(async (dir) => {
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "git"), "");
    const env = { PATH: bin };
    const opts = { env, platform: process.platform };
    assert.equal(programExists("git", opts), true);
    assert.equal(programExists("node", opts), true);
    assert.equal(programExists("reckon-no-such-program-zq9", opts), false);
    assert.equal(programExists(path.join(bin, "git"), opts), true);
    assert.equal(programExists(path.join(bin, "nope"), opts), false);
    const card = make(good({ acceptance: [
      { text: "a", command: "reckon-no-such-program-zq9 --check" },
      { text: "b", command: "node --test core/tests/x.test.mjs" },
      { text: "c", command: "FOO=1 git diff --exit-code | sort" },
    ] }));
    const hit = lintCard(card, renderCard(card), facts(), opts).filter((f) => f.code === "command-not-runnable");
    assert.deepEqual(hit.map((f) => f.subject), ["AC1"]);
    assert.match(hit[0].detail, /reckon-no-such-program-zq9/);
    const noGit = lintCard(card, renderCard(card), facts(), { env: { PATH: path.join(dir, "empty") }, platform: process.platform });
    assert.deepEqual(noGit.filter((f) => f.code === "command-not-runnable").map((f) => f.subject), ["AC1", "AC3"]);
    // A future workspace wrapper is permitted only when explicitly in the creation scope.
    for(const [paths,command,blocked] of [
      [['gradlew (create)'],'./gradlew check',false],
      [['gradlew (create)'],'./unrelated check',true],
      [['gradlew'],'./gradlew check',true],
      [['gradlew (create)'],'cd other && ./gradlew check',true],
      [['../gradlew (create)'],'../gradlew check',true],
    ]) {
      const future=make(good({allowed_paths:paths,acceptance:[{text:'Build',command,expected:'exit0'}]}));
      const findings=lintCard(future,renderCard(future),facts(),{...opts,workspaceRoot:dir});
      assert.equal(findings.some(f=>f.code==='command-not-runnable'),blocked,command+' '+paths);
    }
    for(const entry of ['/cache','/artifacts (create)','../outside (create)']) {
      const outside=make(good({allowed_paths:[entry]}));let probes=0;
      const findings=lintCard(outside,renderCard(outside),facts(),{...opts,workspaceRoot:dir,exists:()=>{probes++;return false;}});
      assert.ok(findings.some(f=>f.code==='path-outside-workspace'));
      assert.ok(!findings.some(f=>f.code==='start-file-missing'));assert.equal(probes,0,'outside mounts are never probed');
    }
  });
});

test("(e) start-file-missing: a missing start file is a finding; (create) and an existing file are not", async () => {
  await withTempWorkspace(async (dir) => {
    fs.writeFileSync(path.join(dir, "real.mjs"), "export {};\n");
    const exists = (p) => fs.existsSync(path.join(dir, p));
    const f = facts({
      tree: ["core/", "real.mjs"],
      paths: [{ path: "real.mjs", exists: exists("real.mjs") }, { path: "gone.mjs", exists: exists("gone.mjs") }],
    });
    const card = make(good({ allowed_paths: ["real.mjs", "gone.mjs", "fresh/new.mjs (create)", "nowhere/x.mjs", "core/deep/inner.mjs"] }));
    const hit = lintCard(card, renderCard(card), f).filter((x) => x.code === "start-file-missing");
    assert.deepEqual(hit.map((x) => x.subject), ["gone.mjs", "nowhere/x.mjs"]);
    assert.ok(hit.every((x) => x.severity === "blocking"));
    // No facts about a path: unknown, not reported.
    const unknown = lintCard(card, renderCard(card), facts({ tree: [], paths: [] })).filter((x) => x.code === "start-file-missing");
    assert.deepEqual(unknown, []);
  });
});

test("(e) no-gate: no acceptance command and no workspace gate", () => {
  const card = make(good({ acceptance: ["it works"] }));
  assert.ok(codes(lintCard(card, renderCard(card), facts({ gate: null }))).includes("no-gate"));
  assert.equal(codes(lintCard(card, renderCard(card), facts())).includes("no-gate"), false, "a gate in the facts is enough");
});

test("(e) no-negative-case is a warning for a list / filter card (English and Russian)", () => {
  for (const words of ["Filter the board by owner", "\u0424\u0438\u043b\u044c\u0442\u0440 \u0441\u043f\u0438\u0441\u043a\u0430 \u0437\u0430\u0434\u0430\u0447"]) {
    const card = make(good({ what_to_do: [words], negative_cases: [] }));
    const hit = lintCard(card, renderCard(card), facts()).filter((f) => f.code === "no-negative-case");
    assert.equal(hit.length, 1, words);
    assert.equal(hit[0].severity, "warning");
  }
  const plain = make(good({ what_to_do: ["Add the export"], negative_cases: [] }));
  assert.equal(codes(lintCard(plain, renderCard(plain), facts())).includes("no-negative-case"), false);
});

test("(e) missing-section: no what_to_do, no acceptance, no paths", () => {
  const card = make({ title: "x", what_to_do: ["y"] });
  const findings = lintCard(card, renderCard(card), facts());
  assert.deepEqual(findings.filter((f) => f.code === "missing-section").map((f) => f.subject), ["ACCEPTANCE CRITERIA", "ALLOWED PATHS"]);
  const card2 = make({ title: "x", acceptance: [{ text: "t", command: "npm test" }], forbidden_paths: ["docs/"] });
  assert.deepEqual(lintCard(card2, renderCard(card2), facts()).filter((f) => f.code === "missing-section").map((f) => f.subject), ["WHAT TO DO"]);
});

test("(f) nothing is executed: a command that would write a marker file leaves no marker", async () => {
  await withTempWorkspace(async (dir) => {
    const marker = path.join(dir, "marker.txt");
    const command = `node -e "require('fs').writeFileSync(process.argv[1],'x')" ${marker}`;
    const card = make(good({ acceptance: [{ text: "writes", command, expected: "exit 0" }], checks: [command] }));
    const findings = lintCard(card, renderCard(card), facts());
    assert.equal(codes(findings).includes("command-not-runnable"), false);
    assert.deepEqual(deriveFlags(card, facts()).until, command);
    assert.equal(fs.existsSync(marker), false);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});

test("(g) normalizeCard rejects what is not a card", () => {
  for (const raw of [null, undefined, "card", 42, [], [{ title: "x" }]]) assert.ok(normalizeCard(raw).error, String(raw));
  assert.ok(normalizeCard({ title: "   ", what_to_do: ["y"] }).error);
  assert.ok(normalizeCard({ title: 7, what_to_do: ["y"] }).error);
  assert.ok(normalizeCard({ title: "x" }).error);
  assert.ok(normalizeCard({ title: "x", what_to_do: ["  "], acceptance: [{ text: "", command: "" }] }).error);
  assert.ok(normalizeCard({ title: "x", acceptance: ["t"] }).card);
});

test("(g) normalizeCard: defaults, clipping, unknown keys, bare-string acceptance, slashes", () => {
  const long = "w".repeat(500);
  const { card } = normalizeCard({
    title: `  ${"t".repeat(200)}  `,
    kind: "nonsense",
    risk: "EXTREME",
    context: "c".repeat(2000),
    what_to_do: [long, "", "  b  ", ...Array.from({ length: 30 }, (_, i) => `item ${i}`)],
    acceptance: ["  bare  ", { text: "x".repeat(400), command: "y".repeat(400), expected: "z".repeat(400) }, { text: "", command: "", expected: "e" }],
    checks: "not an array",
    allowed_paths: ["core\\lib\\a.mjs", "core/lib/a.mjs", " src\\new.ts (create) ", ""],
    forbidden_paths: Array.from({ length: 50 }, (_, i) => `f${i}.md`),
    extra: true,
  });
  assert.equal(card.kind, "feature");
  assert.equal(card.risk, "medium");
  assert.equal(card.title.length, 120);
  assert.equal(card.context.length, 1500);
  assert.equal(card.what_to_do.length, 20);
  assert.equal(card.what_to_do[0].length, 400);
  assert.equal(card.what_to_do[1], "b");
  assert.deepEqual(card.acceptance[0], { text: "bare", command: "", expected: "" });
  assert.deepEqual(card.acceptance[1], { text: "x".repeat(300), command: "y".repeat(300), expected: "z".repeat(300) });
  assert.equal(card.acceptance.length, 2, "an entry with no text and no command is dropped");
  assert.deepEqual(card.checks, []);
  assert.deepEqual(card.allowed_paths, ["core/lib/a.mjs", "src/new.ts (create)"]);
  assert.equal(card.forbidden_paths.length, 40);
  assert.equal("extra" in card, false);
  assert.equal(normalizeCard({ title: "x", kind: "Bugfix", risk: "high", what_to_do: ["y"] }).card.kind, "bugfix");
  assert.equal(normalizeCard({ title: "x", kind: "Bugfix", risk: "high", what_to_do: ["y"] }).card.risk, "high");
});

test("(h) splitCreate strips a trailing (create), any case", () => {
  assert.deepEqual(splitCreate("src/x.ts (create)"), { path: "src/x.ts", create: true });
  assert.deepEqual(splitCreate("src/x.ts (CREATE)"), { path: "src/x.ts", create: true });
  assert.deepEqual(splitCreate("src/x.ts"), { path: "src/x.ts", create: false });
  assert.deepEqual(splitCreate("src/(create)x.ts"), { path: "src/(create)x.ts", create: false });
});

test("(i) deriveFlags: until from the first acceptance command, else the gate; method from kind", () => {
  const card = make({ title: "x", kind: "bugfix", what_to_do: ["y"], acceptance: ["prose", { text: "t", command: "npm test" }], forbidden_paths: ["docs/"] });
  const flags = deriveFlags(card, facts({ gate: { command: "npm run lint", why: "w", dir: "." } }));
  assert.deepEqual(flags, { until: "npm test", forbidden: ["docs/"], method: "bugfix" });
  flags.forbidden.push("mutated");
  assert.deepEqual(card.forbidden_paths, ["docs/"], "a copy");
  const prose = make({ title: "x", kind: "tests", what_to_do: ["y"], acceptance: ["prose"] });
  assert.deepEqual(deriveFlags(prose, facts({ gate: { command: "npm run lint", why: "w", dir: "." } })), { until: "npm run lint", forbidden: [], method: "tdd" });
  assert.equal(deriveFlags(prose, facts({ gate: null })).until, null);
  const methods = Object.fromEntries(CARD_KINDS.map((k) => [k, deriveFlags(make({ title: "x", kind: k, what_to_do: ["y"] }), null).method]));
  assert.deepEqual(methods, { feature: null, bugfix: "bugfix", tests: "tdd", optimize: "optimize", research: "research", review: null });
});

test("(j) a card that passes everything has no blocking finding", () => {
  const card = make(good({ allowed_paths: ["core/a.mjs", "core/new.mjs (create)"] }));
  const findings = lintCard(card, renderCard(card), facts({ tree: ["core/", "docs/"], paths: [{ path: "core/a.mjs", exists: true }] }));
  assert.deepEqual(findings.filter((f) => f.severity === "blocking"), []);
});

// v3.179.0 (review of TR-B): a listed `dir/` in the depth-2 tree is NOT evidence that a file beneath it exists. The first
// draft of the rule said so, and `core/missing.mjs` passed beside a listed `core/`.
test("start-file-missing: a path under a listed directory is missing when the tree lists that directory's contents and not the path", () => {
  const facts = { gate: null, scripts: {}, tree: ["core/", "core/a.mjs", "docs/"], paths: [], directives: { forbidden: [], allowed: [], targeted: [], contested: [] } };
  const { card } = normalizeCard({ title: "t", what_to_do: ["x"], acceptance: [{ text: "a", command: "npm test", expected: "0" }], allowed_paths: ["core/a.mjs", "core/missing.mjs", "core/new.mjs (create)"], forbidden_paths: ["docs/"] });
  const findings = lintCard(card, renderCard(card), { ...facts, scripts: { test: "x" } }, { env: { PATH: "" } }).filter((f) => f.code === "start-file-missing");
  assert.deepEqual(findings.map((f) => f.subject), ["core/missing.mjs"], "the existing file and the (create) file raise nothing");
});

test("start-file-missing: a deeper path the tree cannot see is unknown, never a finding", () => {
  const facts = { gate: null, scripts: { test: "x" }, tree: ["core/", "core/lib/"], paths: [], directives: { forbidden: [], allowed: [], targeted: [], contested: [] } };
  const { card } = normalizeCard({ title: "t", what_to_do: ["x"], acceptance: [{ text: "a", command: "npm test", expected: "0" }], allowed_paths: ["core/lib/deep/file.mjs"], forbidden_paths: ["docs/"] });
  assert.deepEqual(lintCard(card, renderCard(card), facts, { env: { PATH: "" } }).filter((f) => f.code === "start-file-missing"), []);
});

test("start-file-missing: an injected exists() is decisive, and a throwing exists() falls back to the facts", () => {
  const facts = { gate: null, scripts: { test: "x" }, tree: ["core/", "core/a.mjs"], paths: [], directives: { forbidden: [], allowed: [], targeted: [], contested: [] } };
  const { card } = normalizeCard({ title: "t", what_to_do: ["x"], acceptance: [{ text: "a", command: "npm test", expected: "0" }], allowed_paths: ["core/a.mjs", "core/deep/b/c.mjs"], forbidden_paths: ["docs/"] });
  const text = renderCard(card);
  const only = (opts) => lintCard(card, text, facts, { env: { PATH: "" }, ...opts }).filter((f) => f.code === "start-file-missing").map((f) => f.subject);
  assert.deepEqual(only({ exists: (p) => p === "core/a.mjs" }), ["core/deep/b/c.mjs"], "the deep path is missing because the workspace says so");
  assert.deepEqual(only({ exists: () => true }), [], "everything exists");
  assert.deepEqual(only({ exists: () => { throw new Error("fs down"); } }), [], "a throwing check falls back: core/a.mjs is in the tree, the deep path is unknown");
});

