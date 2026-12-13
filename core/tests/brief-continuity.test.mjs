// SPDX-License-Identifier: AGPL-3.0-or-later
// Two findings from one field run (ECM Java→Go, judged by a reviewer who rejected the port).
//
// 1. THE ENGINE FORGOT WHAT THE TASK WAS. Every brief classifier read `request.prompt`, which on a resume is
//    DEFAULT_CONTINUE_PROMPT. The first run armed port mode over 140 Java symbols and raised the budget to 251;
//    the resume that produced the judged artifact had no methodology line at all, no coverage hold, and
//    `Iteration 1/30`. It returned DONE on a green `go test ./...`. The canonical ask was in hand and went to
//    the MODEL alone.
// 2. THE RUN REWROTE THE EVIDENCE ABOUT ITSELF. Five iterations of that same resume went into hand-authoring
//    `.reckon/migration-map.json` — write_file refused (patch-only, incidentally), edit_file mangled it,
//    edit_range replaced lines 1–52 with the model's own `port_map`. The plan counted it a completed step.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { classificationBrief, DEFAULT_CONTINUE_PROMPT } from "../scripts/lib/task-session.mjs";
import { detectPortIntent } from "../scripts/lib/migration-map.mjs";
import { resolveMethodology, resolveAutoMethodology } from "../scripts/lib/methodology.mjs";
import { writesEngineState, engineStateRefusal, commandWritesEngineState } from "../scripts/lib/protected-paths.mjs";
import { _internals } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// The field brief, verbatim from the run log's canonical re-surfacing.
const CANONICAL = "Port the Java ECM REST client library to Go, maximally preserving HTTP and business logic. Source: src/main/java/com/ddt/ecm";

// ── what the engine classifies ─────────────────────────────────────────────────────────────────────────────

test("a fresh run classifies exactly what it did before — nothing about a non-resumed task moves", () => {
  assert.equal(classificationBrief({ resumeLast: false, canonicalTask: CANONICAL, prompt: "do a thing" }), "do a thing");
  assert.equal(classificationBrief({ prompt: "do a thing" }), "do a thing");
  assert.equal(classificationBrief(), "");
});

test("the field case: a resumed PORT is still a port", () => {
  const brief = classificationBrief({ resumeLast: true, canonicalTask: CANONICAL, prompt: DEFAULT_CONTINUE_PROMPT });
  // The exact chain the companion runs, on the exact strings the run log carried.
  assert.deepEqual(detectPortIntent(brief), { source: "java", target: "go" });
  assert.equal(resolveMethodology(null, {}, brief), "auto");
  assert.equal(resolveAutoMethodology(brief), "port", "…and auto resolves to the source-as-oracle discipline");
  // And the proof that this test is not vacuous: the continuation prompt ALONE is what the engine used to read.
  assert.equal(detectPortIntent(DEFAULT_CONTINUE_PROMPT), null);
  assert.equal(resolveMethodology(null, {}, DEFAULT_CONTINUE_PROMPT), null, "no methodology — this is what shipped");
});

test("the turn's own instruction still counts — a resume can add intent", () => {
  const brief = classificationBrief({
    resumeLast: true,
    canonicalTask: "Fix the parser bug",
    prompt: "now also port the CLI from python to rust"
  });
  assert.deepEqual(detectPortIntent(brief), { source: "python", target: "rust" }, "the new intent is not swallowed");
  assert.match(brief, /Fix the parser bug/, "…and the original ask is not dropped either");
});

test("no canonical task, no invention — a legacy thread falls back to the turn", () => {
  assert.equal(classificationBrief({ resumeLast: true, canonicalTask: "", prompt: "continue" }), "continue");
  assert.equal(classificationBrief({ resumeLast: true, canonicalTask: "   ", prompt: "continue" }), "continue");
});

test("the companion actually classifies from it — a helper nobody calls is not a fix", () => {
  // Structural, and only that: it catches the classification region going back to `request.prompt`, which is
  // the whole defect. The unit tests above would stay green through that regression.
  const src = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.match(src, /const briefText = classificationBrief\(\{ resumeLast: request\.resumeLast, canonicalTask, prompt: request\.prompt \?\? "" \}\)/);
  for (const call of [
    "detectPortIntent(briefText)",
    "resolveMethodology(methodArg, runEnv, briefText)",
    "classificationGate({ semantics, taskText: briefText, env: runEnv })",
    "methodologyDirective(method, { taskText: briefText, dualBackend })",
    "resolveProtectedPatterns({ env: runEnv, taskText: briefText })"
  ]) {
    assert.ok(src.includes(call), `the classification region still calls: ${call}`);
  }
  // The positive list alone is not enough: `detectPortIntent` has TWO call sites, and reverting either one
  // leaves the other satisfying the includes() above. Calibration caught exactly that. So the classifiers are
  // pinned NEGATIVELY too — none of them may read the turn's prompt again.
  for (const reverted of [
    "detectPortIntent(request.prompt",
    "resolveMethodology(methodArg, runEnv, request.prompt",
    "taskText: request.prompt",
    "taskIsOpenEnded(request.prompt",
    "taskDemandsLiveAcceptance(request.prompt"
  ]) {
    assert.ok(!src.includes(reverted), `a brief classifier went back to the turn's prompt: ${reverted}`);
  }
});

// ── the engine's own evidence ──────────────────────────────────────────────────────────────────────────────

test("writesEngineState knows the engine's directory from a name that merely resembles it", () => {
  assert.equal(writesEngineState(".reckon/migration-map.json"), true);
  assert.equal(writesEngineState(".reckon"), true);
  assert.equal(writesEngineState("sub/.reckon/metrics.json"), true);
  assert.equal(writesEngineState(".reckon\\migration-map.json"), true, "windows separators are the same path");
  assert.equal(writesEngineState("reckon/map.json"), false, "a project directory that happens to be called reckon");
  assert.equal(writesEngineState("src/reckoning.js"), false);
  assert.equal(writesEngineState("docs/.reckoner.md"), false);
});

test("the refusal says WHY, and what to do instead", () => {
  const msg = engineStateRefusal(".reckon/migration-map.json");
  assert.match(msg, /ENGINE's own state/);
  assert.match(msg, /evidence ABOUT this run/);
  assert.match(msg, /Read them as much as you like/, "reads stay open — recoverable compaction depends on it");
  assert.match(msg, /say so in your finish summary/, "the report is the route that was always available");
});

test("every write tool refuses it — including the two the field run actually used", () => {
  return withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, ".reckon"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".reckon", "migration-map.json"), '{"ported": 0}\n', "utf8");
    const ctx = { write: true, workspaceRoot: cwd, touchedFiles: new Set(), readFiles: new Set(), createdFiles: new Set() };
    const rel = ".reckon/migration-map.json";
    for (const [tool, args] of [
      ["write_file", { path: rel, content: "{}" }],
      ["edit_file", { path: rel, old_string: '"ported": 0', new_string: '"ported": 36' }],
      ["edit_range", { path: rel, start_line: 1, end_line: 1, new_string: "{}" }],
      ["delete_file", { path: rel }]
    ]) {
      // edit_range is async; awaiting every handler keeps the loop honest whichever they are.
      const res = await _internals.TOOL_HANDLERS.get(tool)(args, ctx);
      assert.match(res?.error ?? "", /ENGINE's own state/, `${tool} must refuse it`);
    }
    // …and the file is untouched, which is the property the message is about.
    assert.equal(fs.readFileSync(path.join(cwd, ".reckon", "migration-map.json"), "utf8"), '{"ported": 0}\n');
  });
});

test("reading it stays open — the compaction store exists to be grepped", () => {
  return withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, ".reckon", "compaction"), { recursive: true });
    fs.writeFileSync(path.join(cwd, ".reckon", "compaction", "segment-1.md"), "the dropped turns\n", "utf8");
    const ctx = { write: true, workspaceRoot: cwd, touchedFiles: new Set(), readFiles: new Set(), readCounts: new Map() };
    const res = _internals.TOOL_HANDLERS.get("read_file")({ path: ".reckon/compaction/segment-1.md" }, ctx);
    assert.doesNotMatch(String(res?.error ?? ""), /ENGINE's own state/);
    assert.match(String(res?.content ?? ""), /the dropped turns/);
  });
});

test("the shell does not walk around it — the recurrence this check already had once", () => {
  assert.equal(commandWritesEngineState("echo {} > .reckon/migration-map.json"), ".reckon/migration-map.json");
  assert.equal(commandWritesEngineState("sed -i 's/0/36/' .reckon/migration-map.json"), ".reckon/migration-map.json");
  // The route a `.reckon/*` glob would have missed entirely: the path lives inside a quoted interpreter string,
  // where only the basename scan reaches it — so the spelling it comes back as depends on which scan found it,
  // and the guarantee is that it fires at all.
  const oneLiner = commandWritesEngineState("node -e \"require('fs').writeFileSync('.reckon/migration-map.json','{}')\"");
  assert.ok(oneLiner, "an interpreter one-liner writing the coverage map must be refused");
  assert.match(oneLiner, /migration-map\.json/);
  // A READ through the shell is not a write, and refusing it would break the recovery path.
  assert.equal(commandWritesEngineState("cat .reckon/migration-map.json"), null);
  assert.equal(commandWritesEngineState("grep -r ported .reckon/compaction/"), null);
  assert.equal(commandWritesEngineState("go test ./..."), null);
});

test("run_command is actually wired to it — the detector is not enough on its own", async () => {
  // The v3.124.0 lesson in its own right: a guard the tool never calls is not a guard, and this one has a
  // precedent (the probe-tamper check covered the write tools and not the shell, and the shell is how it was
  // walked around). Refused before anything is spawned, so a bare ctx is enough to prove it.
  const ctx = { write: true, workspaceRoot: process.cwd(), touchedFiles: new Set(), allowOutbound: true };
  const res = await _internals.TOOL_HANDLERS.get("run_command")({ command: "echo {} > .reckon/migration-map.json" }, ctx);
  assert.match(res?.error ?? "", /ENGINE's own state/);
  // …and an ordinary command is untouched by it.
  const ok = await _internals.TOOL_HANDLERS.get("run_command")({ command: "node -e \"process.stdout.write('fine')\"" }, ctx);
  assert.doesNotMatch(String(ok?.error ?? ""), /ENGINE's own state/);
});
