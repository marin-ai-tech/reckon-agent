// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (pre-release audit, v3.68.0 — P1). Four of the eighteen finish holds had no test that drives them
// through the real `runAgent`: `acceptance-criteria`, `named-test-file`, `paint-path-untested`,
// `stub-deliverable`. Their units passed, which proves the predicate and nothing about the call site.
//
// That distinction is not academic here. The v3.55.0 self-wired hold shipped with a green unit test and fired
// ZERO times in the field for eight releases, because a `ReferenceError` at the call site was swallowed by a
// fail-open `catch`. The unit could not see it; only a run could. Before a public release, "the hold works" has
// to mean the wired hold works.
//
// Each test below asserts the refusal reached the MODEL (it appears in a request body), that the hold is
// counted, and that the run still ends. Every one was verified to fail with its call site disconnected.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runAgent } from "../scripts/lib/agent.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";
import { resolveProtectedPatterns, resolveProtectedPatternsDetailed } from "../scripts/lib/protected-paths.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

/** Drive a run whose model performs `calls` in order, then calls finish with `summary`; `options` reach runAgent. */
async function drive(cwd, { brief, calls = [], summary = "Done.", write = true, maxIterations = 12, options = {} }) {
  const bodies = [];
  const progress = [];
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
      jobId: "hold-wiring",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: brief }
      ],
      model: "deepseek-v4-pro",
      write,
      maxIterations,
      ...options,
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, bodies, progress };
  } finally {
    mock.restore();
  }
}

const git = (cwd) => fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });

// v3.173.0 (field, project A run 2): the brief named the lead's red acceptance tests under
// «ЗАПРЕЩЕНО tests/», and `named-test-file` fired in every gate-loop segment (four times) telling the model to fold
// its tests into files the engine's own write guard would have refused. A hold never demands a write the run may
// not make — whether the brief forbids the path or oracle protection makes a pre-existing test read-only.
function seedLeadsTests(cwd) {
  git(cwd);
  fs.mkdirSync(path.join(cwd, "tests", "e2e"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "plugins", "review-assistant"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "tests", "review-assistant.test.mjs"), "test('acceptance', () => {});\n", "utf8");
  fs.writeFileSync(path.join(cwd, "tests", "e2e", "zz-review-assistant.spec.ts"), "test('e2e', () => {});\n", "utf8");
  fs.writeFileSync(path.join(cwd, "plugins", "review-assistant", "index.js"), "export const api = 0;\n", "utf8");
}
const PLUGIN_CALLS = [
  { name: "edit_file", args: { path: "plugins/review-assistant/index.js", old_string: "export const api = 0;", new_string: "export const api = 1;" } },
  { name: "write_file", args: { path: "plugins/review-assistant/unit.test.mjs", content: "test('unit', () => {});\n" } }
];

test("runAgent: `named-test-file` — the named tests are the lead's, under «ЗАПРЕЩЕНО tests/»: no hold", async () => {
  await withTempWorkspace(async (cwd) => {
    seedLeadsTests(cwd);
    const brief =
      "SF-026: реализуй плагин plugins/review-assistant. Приёмка: tests/review-assistant.test.mjs (8, красный), " +
      "tests/e2e/zz-review-assistant.spec.ts (2, красный) — написаны тимлидом ДО реализации; исполнитель их не меняет. " +
      "Юнит-тесты плагина — в plugins/review-assistant/. ЗАПРЕЩЕНО tests/, secrets.json.";
    const { result, progress } = await drive(cwd, {
      brief,
      calls: PLUGIN_CALLS,
      summary: "Implemented the plugin; its unit tests are in plugins/review-assistant/unit.test.mjs.",
      options: {
        protectedPaths: resolveProtectedPatterns({ env: {}, taskText: brief }),
        protectedSources: resolveProtectedPatternsDetailed({ env: {}, taskText: brief }).sources
      }
    });
    assert.equal(result.reliability.holdCounts["named-test-file"], undefined, "a hold must not demand a write the brief forbids");
    assert.ok(!progress.some((p) => p.includes("finish() held — the brief asks for the tests in")), "no named-test hold in the log");
    assert.equal(result.finished, true);
  });
});

test("runAgent: `named-test-file` — the named test pre-exists under oracle protection: no hold (the write guard would refuse the edit it demanded)", async () => {
  await withTempWorkspace(async (cwd) => {
    seedLeadsTests(cwd);
    const { result, progress } = await drive(cwd, {
      brief: "add the acceptance cases to tests/review-assistant.test.mjs and keep the plugin's own unit tests beside it",
      calls: PLUGIN_CALLS,
      summary: "Added the unit tests beside the plugin.",
      options: { protectTests: true }
    });
    assert.equal(result.reliability.holdCounts["named-test-file"], undefined, "a pre-existing oracle test is not demandable");
    assert.ok(!progress.some((p) => p.includes("finish() held — the brief asks for the tests in")));
    assert.equal(result.finished, true);
  });
});

test("runAgent: `acceptance-criteria` — an open-ended brief finished without stated criteria is held", async () => {
  await withTempWorkspace(async (cwd) => {
    git(cwd);
    fs.writeFileSync(path.join(cwd, "ui.js"), "export function draw() {}\n", "utf8");
    const { result, bodies } = await drive(cwd, {
      // Open-ended: a vague quality word over a broad subject, with no concrete anchor to pin it to.
      brief: "make the game prettier",
      calls: [{ name: "edit_file", args: { path: "ui.js", old_string: "export function draw() {}", new_string: "export function draw() { /* nicer */ }" } }],
      summary: "I improved the look of the game."
    });
    assert.ok(bodies.some((b) => b.includes("acceptance criteria")), "the refusal reached the model");
    assert.equal(result.reliability.holdCounts["acceptance-criteria"], 1);
    assert.equal(result.finished, true, "one-shot: the run still ends");
  });
});

test("runAgent: `named-test-file` — tests written somewhere other than the file the brief named", async () => {
  await withTempWorkspace(async (cwd) => {
    git(cwd);
    fs.mkdirSync(path.join(cwd, "tests"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "crew.js"), "export function crew() {}\n", "utf8");
    const { result, bodies } = await drive(cwd, {
      brief: "add the distress-call cases to tests/crew.test.js",
      calls: [
        { name: "edit_file", args: { path: "crew.js", old_string: "export function crew() {}", new_string: "export function crew() { return 1; }" } },
        // A test file was created — just not the one the brief named.
        { name: "write_file", args: { path: "tests/distress.test.js", content: "test('distress', () => {});\n" } }
      ],
      summary: "Added the distress-call tests."
    });
    assert.ok(bodies.some((b) => b.includes("crew.test.js")), "the refusal names the file the brief asked for");
    assert.equal(result.reliability.holdCounts["named-test-file"], 1);
    assert.equal(result.finished, true);
  });
});

// Harness study 2026-12-07: qwen3.8-flash fixed the calculator, added an unasked rules.test.mjs and was DONE.
test("runAgent: `unrequested-test` — a test file the brief never asked for is held once at finish", async () => {
  await withTempWorkspace(async (cwd) => {
    git(cwd);
    fs.writeFileSync(path.join(cwd, "parser.mjs"), "export const parse = () => 0;\n", "utf8");
    const { result, bodies } = await drive(cwd, {
      brief: "Fix the precedence bug in `parser.mjs`. Do not change `README.md`.",
      calls: [
        { name: "edit_file", args: { path: "parser.mjs", old_string: "() => 0", new_string: "() => 1" } },
        { name: "write_file", args: { path: "rules.test.mjs", content: "test('rules', () => {});\n" } }
      ],
      summary: "Fixed the precedence bug."
    });
    assert.ok(bodies.some((b) => b.includes("a test file the request did not ask") && b.includes("rules.test.mjs")), "the refusal names the file");
    assert.equal(result.reliability.holdCounts["unrequested-test"], 1);
    assert.equal(result.finished, true, "one-shot: the run still ends");
  });
});

test("runAgent: `unrequested-test` — no hold when the brief asks for tests or the operator allows them", async () => {
  for (const [brief, env] of [["Fix the precedence bug in `parser.mjs` and add tests for it.", {}], ["Fix the precedence bug in `parser.mjs`.", { RECKON_ALLOW_UNREQUESTED_TESTS: "1" }]]) {
    await withTempWorkspace(async (cwd) => {
      git(cwd);
      fs.writeFileSync(path.join(cwd, "parser.mjs"), "export const parse = () => 0;\n", "utf8");
      const { result } = await drive(cwd, {
        brief,
        calls: [
          { name: "edit_file", args: { path: "parser.mjs", old_string: "() => 0", new_string: "() => 1" } },
          { name: "write_file", args: { path: "parser.test.mjs", content: "test('parse', () => {});\n" } }
        ],
        options: { env: { ...process.env, ...env } }
      });
      assert.equal(result.reliability.holdCounts["unrequested-test"], undefined, brief);
    });
  }
});

test("runAgent: `paint-path-untested` — canvas paint changed with no test that touches a context", async () => {
  await withTempWorkspace(async (cwd) => {
    git(cwd);
    fs.writeFileSync(path.join(cwd, "render.js"), "export function paint(ctx) {\n}\n", "utf8");
    const { result, bodies } = await drive(cwd, {
      brief: "draw the hull breach indicator on the station view",
      calls: [
        {
          name: "edit_file",
          args: {
            path: "render.js",
            old_string: "export function paint(ctx) {\n}",
            // Real paint work, and the run adds no test that drives a canvas context.
            new_string: 'export function paint(ctx) {\n  ctx.fillRect(0, 0, 10, 10);\n  ctx.createRadialGradient(1, 1, 1, 2, 2, 2);\n}'
          }
        }
      ],
      summary: "Added the breach indicator to the renderer."
    });
    assert.ok(bodies.some((b) => b.includes("paint")), "the refusal reached the model");
    assert.equal(result.reliability.holdCounts["paint-path-untested"], 1);
    assert.equal(result.finished, true);
  });
});

test("runAgent: `stub-deliverable` — a read-only run that owes a report and finishes with a sentence", async () => {
  await withTempWorkspace(async (cwd) => {
    git(cwd);
    fs.writeFileSync(path.join(cwd, "notes.md"), "# notes\n", "utf8");
    const { result, bodies } = await drive(cwd, {
      // Read-only: on such a run the final message IS the deliverable, which is why this hold is !write.
      write: false,
      brief: "review the auth flow and write a report on what you find",
      summary: "Reviewed it; a few issues."
    });
    assert.ok(bodies.some((b) => b.includes("stub")), "the refusal reached the model");
    assert.equal(result.reliability.holdCounts["stub-deliverable"], 1);
    assert.equal(result.finished, true);
  });
});

// The title used to carry the count ("all eighteen holds"), and was still saying eighteen at twenty — a number
// in a name that nothing checks goes stale the first time it changes. The count is asserted below, where it is
// checked; the name says the property instead.
test("every hold has a runAgent-level pin", () => {
  const source = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  const ids = [...source.matchAll(/heldFinish\("([a-z-]+)"/g)].map((m) => m[1]);

  // A pin is a test file that drives runAgent AND mentions the hold's id or a fragment unique to its message.
  const fragments = {
    "tests-first": "write the missing tests first",
    "repro-first": "repro_issue",
    "broad-regression": "BROAD regression",
    "acceptance-unevidenced": "never seen to pass",
    "ungrounded-numbers": "appear in no command",
    "plan-unfinished": "your own plan still lists",
    "self-wired-test": "OWN wiring",
    "pre-run-state": "pre-run state",
    "multi-part-brief": "EVERY part",
    "brief-part-unmet": "touched none of what they name",
    "port-thin-type": "under half of the fields",
    "port-tests-missing": "shipped without its tests",
    "port-types": "no typed",
    "port-wire": "different wire shape",
    "port-contract": "a contract the port broke",
    "acceptance-criteria": "acceptance criteria",
    "named-test-file": "crew.test.js",
    "paint-path-untested": "paint",
    "docs-accuracy": "documentation against the actual code",
    "profile-first": "real hotspot",
    "research-cite": "cite the canonical source",
    "undefined-symbol": "never imported",
    "existing-check": "existing-equivalent",
    "stub-deliverable": "stub",
    "acceptance-missing": "checkmark you wrote yourself",
    "port-hollow-type": "EMPTY counterpart",
    "port-docs": "ships documentation",
    "meta-summary": "note to yourself",
    "destructive-migration": "drops data the brief never asked to drop",
    "unrequested-test": "a test file the request did not ask"
  };
  const dir = new URL("./", import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"));
  const sources = files.map((f) => ({ f, s: fs.readFileSync(new URL(f, dir), "utf8") }));

  const unpinned = ids.filter((id) => {
    const frag = fragments[id] ?? id;
    return !sources.some(({ s }) => s.includes("runAgent") && (s.includes(`"${id}"`) || s.includes(frag)));
  });
  assert.deepEqual(
    unpinned,
    [],
    "a finish hold has no test that drives it through runAgent. Its unit test proves the predicate and nothing " +
      "about the call site — which is exactly how the v3.55.0 hold stayed green while dead for eight releases."
  );
  assert.equal(ids.length, 31, "the hold count is stated by the release, and changes with it");
  // v3.148.1 — this test is named for a property of EVERY hold, so its work list has to be complete or the
  // name is a claim the assertion does not make. A hold the regex above drops is never in `unpinned` and this
  // test goes quietly vacuous on it, which is exactly what happened in v3.148.0. Repeated here rather than
  // left to hold-telemetry, because it is this file's `unpinned` that depends on it.
  //
  // v3.148.2 — per-site, not an equality of totals. Two totals trade: the harness measured a call moved onto
  // an object failing the equality with nothing broken (sites 21, ids 22), and that same move PLUS a split
  // call passing it with a hold missing (21 and 21). The reasoning is in hold-telemetry; the assertion is
  // here because it is this list's completeness.
  const sites = [...source.matchAll(/(?<![\\\w$])heldFinish\s*\(/g)];
  const unreadable = sites.filter((m) => !/^heldFinish\("[a-z-]+"/.test(source.slice(m.index)));
  assert.equal(unreadable.length, 0, "a call site whose id cannot be read is a hold this test never checked");
  assert.ok(sites.length >= 30, "and a site pattern that matches nothing makes the line above vacuous");
});

// v3.175.0 (field, project A run 1 — R9): the brief was a specification with a start list of nine paths, and
// the footer still said `⚠️ Existing-equivalent check: not reported`, because the check read only "no code anchors
// and a code index". A brief that names its files has said where the work goes: a start list (three or more named
// paths) is an anchor for the check — no tool, no hold, no footer line. A brief naming nothing keeps all three (the
// v3.68.0 wiring case), once.
const RUN1_START_LIST =
  "SF-026: implement the review-assistant plugin. Start with plugins/review-assistant/{fieldtrial-plugin.json, index.js}, " +
  "packages/server/src/plugins/context.ts, packages/server/src/routes/plugins.ts, packages/server/src/repo.ts, " +
  "packages/web/src/pages/Artifact.tsx, Dockerfile, docs/self-hosting.md, docs/plugins.md.";

test("existing-check: a brief with a start list gets no tool, no hold and no footer line; a brief naming nothing gets all three, once (v3.175.0)", async () => {
  await withTempWorkspace(async (cwd) => {
    git(cwd);
    fs.mkdirSync(path.join(cwd, ".codegraph"), { recursive: true }); // the check's other precondition: a code index
    const { result, bodies } = await drive(cwd, {
      brief: RUN1_START_LIST,
      calls: [{ name: "write_file", args: { path: "plugins/review-assistant/index.js", content: 'export const plugin = { name: "review-assistant" };\n' } }],
      summary: "Implemented the plugin entry."
    });
    assert.ok(!bodies.some((b) => b.includes("report_existing_check")), "no request body offers the tool");
    assert.equal(result.reliability?.holdCounts?.["existing-check"], undefined, "the hold never fired");
    assert.equal(result.existingCheck?.expected, false, "the footer expects no verdict");
    assert.doesNotMatch(buildTaskFooter({ write: true, existingCheck: result.existingCheck }).join("\n"), /Existing-equivalent check/);
  });
  await withTempWorkspace(async (cwd) => {
    git(cwd);
    fs.mkdirSync(path.join(cwd, ".codegraph"), { recursive: true });
    const { result, bodies } = await drive(cwd, {
      brief: "add a crew distress system and register it in the pipeline",
      calls: [{ name: "write_file", args: { path: "crew-distress.js", content: "export function distress() { return 1; }\n" } }],
      summary: "Added the crew distress system."
    });
    assert.ok(bodies.some((b) => b.includes("report_existing_check")), "the tool is offered");
    assert.equal(result.reliability?.holdCounts?.["existing-check"], 1, "the hold fired once — the v3.68.0 wiring case, unchanged");
    assert.ok(bodies.some((b) => b.includes("call report_existing_check first")), "the refusal reached the model");
    assert.equal(result.existingCheck?.expected, true);
    assert.match(buildTaskFooter({ write: true, existingCheck: result.existingCheck }).join("\n"), /⚠️ Existing-equivalent check: not reported\./);
  });
});
