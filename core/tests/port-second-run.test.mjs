// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The second field run of the ECM Java→Go port, and the two things it showed.
//
// 1. THE DIRECTION FLIPPED. Run 2 opened with `Port mode: 103 public go symbol(s)` on a Java→Go task, then
//    spent iterations 33–66 being told its Go functions had no Java counterparts. The model diagnosed it at
//    iteration 57 — "the map should be source=java, target=go; the external write flipped direction" — and
//    could do nothing, because the engine had derived the surface from the wrong tree before the first turn.
//
//    Measured on the field texts, before the fix:
//        the follow-up alone (what agent.mjs read)   go -> java
//        canonical + follow-up (the companion's)     java -> go
//
//    Two causes, and either one alone would have prevented it: the agent's port setup read the LAST user
//    message (the v3.135.0 class at the one site that sweep never reached), and the Russian locative «В Java
//    uuid может быть null» — a fact about the source language — declared Java the port TARGET.
//
// 2. NO DOCUMENTATION. The operator, comparing the two ports: "the previous run produced more code and a
//    README.md about the port; this variation from run to run is a shortcoming." The engine forces the
//    machine-facing migration map and left the human-facing half to chance.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { detectPortIntent } from "../scripts/lib/migration-map.mjs";
import { runAgent } from "../scripts/lib/agent.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// The canonical task, as the log re-surfaced it, and the reviewer's defect list the resume carried — verbatim.
const CANONICAL =
  "Port the Java Spring ECM REST client library in d:\\projects\\ts-ecm-client-master from Java to idiomatic Go, " +
  "module github.com/ddt/ecm-rest-client, package pkg/ecm. The Java sources are read-only.";
const REVIEW = [
  "Дефекты контракта",
  "Query не кодируется. queryBuilder склеивает key=value без escape. Spring UriComponentsBuilder кодирует (пробел как %20).",
  "TLS всегда TLS 1.3. Java ставит свой SSLContext только если задан ecm.ssl.trust-store. Сейчас Go пинит MinVersion=MaxVersion=TLS1.3.",
  "GetFolderMeta всегда шлёт folderUuid=. В Java uuid может быть null. Поиск только по имени уйдёт с пустым параметром.",
  "В карте миграции указан EcmClient.updateQuota, на фасаде Java этого метода нет (он только в QuotaClient)."
].join("\n");

// ── 1. the direction ────────────────────────────────────────────────────────────────────────────────────────

test("the field texts: the reviewer's defect list no longer declares a port direction of its own", () => {
  // It used to read `go -> java` — the exact inversion the field run ran on. A review is a description of
  // defects, not a declaration of where a port is going.
  assert.equal(detectPortIntent(REVIEW), null);
  // And the direction the TASK declares survives the review being appended to it.
  assert.deepEqual(detectPortIntent(`${CANONICAL}\n\n${REVIEW}`), { source: "java", target: "go" });
  assert.deepEqual(detectPortIntent(CANONICAL), { source: "java", target: "go" });
});

test("a locative mention states where the code lives; a directional one states where the port goes", () => {
  // The sentence that did it, and its English twin. Both name a language after a preposition that can mean
  // either "inside" or "into"; neither asks for anything.
  assert.equal(detectPortIntent("Мигрируй клиент. GetFolderMeta шлёт folderUuid=. В Java uuid может быть null."), null);
  assert.equal(detectPortIntent("Migrate the client. GetFolderMeta always sends folderUuid=. In Java the uuid may be null."), null);
  // The same prepositions DO declare a target when the sentence is about porting — that is what they are for.
  assert.deepEqual(detectPortIntent("Мигрируй проект с java на go."), { source: "java", target: "go" });
  assert.deepEqual(detectPortIntent("Перепиши этот Java-клиент на Go."), { source: "java", target: "go" });
  assert.deepEqual(detectPortIntent("Rewrite the Java client in Go."), { source: "java", target: "go" });
  // `to` / `into` mean direction and nothing else, however far the verb is.
  assert.deepEqual(detectPortIntent("Port the client — a long preamble about the build, the CI and the release train — from Java to Go."), { source: "java", target: "go" });
  // A locative that fails the window is SKIPPED, not fatal: a real declaration later still counts.
  assert.deepEqual(detectPortIntent("In Java the uuid may be null. Port the client from Java to Go."), { source: "java", target: "go" });
});

// v3.148.0 — the harness measured the window and the reasoning that picked 90 was backwards. Their three
// findings, re-measured here on the shipped code and pinned as the properties that justify the number.
test("the window is a Russian-prose mechanism: a directional preposition never consults it", () => {
  // Padding 300 characters between the verb and the preposition kills a LOCATIVE and leaves a DIRECTIONAL one.
  const pad = "— ".repeat(150);
  assert.deepEqual(detectPortIntent(`Port the Java client ${pad} to Go.`), { source: "java", target: "go" }, "English bypasses it");
  assert.deepEqual(detectPortIntent(`migrate the Java client ${pad} into an idiomatic Go library`), { source: "java", target: "go" });
  assert.equal(detectPortIntent(`Мигрируй java-клиент ${pad} на go`), null, "a locative at 300 characters is not a declaration");
});

test("real Russian briefs sit inside the window, and the distance it bounds runs from the verb's START", () => {
  // v3.148.1 — v3.148.0 said "13-15 characters between the verb and «на»" and derived "~2.7x slack" from it.
  // That is the gap from where the verb ENDS, and the slice has to contain the WHOLE verb, so the binding
  // distance is from its start: 21-23 on these three, and the slack at 40 is ~1.7x-1.9x. A ratio stated in a
  // comment and measured by nothing is how the wrong one survived a release, so it is measured here.
  for (const [head, tail] of [
    ["перепиши java-клиент ", "на Go"],
    ["Мигрируй проект с java ", "на go"],
    ["Перенеси клиент с Java ", "на Go, сохраняя контракт"]
  ]) {
    const startDistance = head.length; // verb start → preposition: what `text.slice(i - WINDOW, i)` must hold
    assert.ok(startDistance >= 21 && startDistance <= 23, `${head}: measured ${startDistance}, real briefs are 21-23`);
    assert.deepEqual(detectPortIntent(head + tail), { source: "java", target: "go" }, head);
    // Pad between the verb and «на». The padding carries its own separating space, so the distance is exact.
    const at = (distance) => detectPortIntent(head + "x".repeat(distance - startDistance - 1) + " " + tail);
    assert.deepEqual(at(40), { source: "java", target: "go" }, `${head}: 40 characters is still inside the window`);
    assert.equal(at(41), null, `${head}: 41 is outside it, so the real slack here is ${40 - startDistance}`);
  }
  // The exposed shape is the FIELD's: locative first, port verb behind it. The window is exactly the span in
  // which it is believed, so shrinking it shrinks the exposure — measured as a hard step, not a gradient.
  const dangerous = (gap) => `Мигрируй клиент.${" ".repeat(gap)}В Java uuid может быть null. Сейчас Go пинит TLS1.3.`;
  assert.equal(detectPortIntent(dangerous(0)) !== null, true, "inside the window the locative is still believed — that is what the window IS");
  assert.equal(detectPortIntent(dangerous(40)), null, "and outside it the field's own sentence is refused");
});

test("a locative AFTER a correct declaration never flips it, at any distance", () => {
  // This is why a large window bought exposure and not recall: a long preamble was never the exposed case.
  for (const gap of [0, 100, 400]) {
    assert.deepEqual(
      detectPortIntent(`Port it from Java to Go.${" ".repeat(gap)}In Java the uuid may be null.`),
      { source: "java", target: "go" },
      `gap ${gap}`
    );
  }
});

function javaSource({ legacy = false } = {}) {
  return [
    "package com.example.app;",
    "public class Alpha {",
    "  public String greet(String who) { return who; }",
    ...(legacy ? ["  public String legacyGreet(String who) { return who; }"] : []),
    "}"
  ].join("\n");
}

function sse(calls) {
  return buildSseResponse([
    {
      choices: [
        {
          delta: { tool_calls: calls.map((c, i) => ({ index: i, id: `c${i}`, type: "function", function: c })) },
          finish_reason: "tool_calls"
        }
      ]
    }
  ]);
}
const finishCall = (summary) => ({ name: "finish", arguments: JSON.stringify({ summary }) });

async function drivePort(cwd, { anchorBrief, lastUser, turns, maxIterations = 8 }) {
  const restore = [
    setEnv("RECKON_API_KEY", "sk-test"),
    setEnv("RECKON_BASE_URL", "https://api.example.com"),
    setEnv("RECKON_PLAN", "0")
  ];
  let at = 0;
  const mock = installFetchMock(async () => sse(turns[Math.min(at++, turns.length - 1)]));
  const events = [];
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      methodId: "port",
      initialMessages: [{ role: "system", content: "s" }, { role: "user", content: lastUser }],
      ...(anchorBrief != null ? { anchorBrief } : {}),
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

test("runAgent: on a resume the port's direction comes from the TASK, not from the turn that continues it", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource(), "utf8");
    fs.mkdirSync(path.join(cwd, "pkg", "app"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "pkg", "app", "alpha.go"), "package app\n\ntype Alpha struct{}\n\nfunc Greet(who string) string { return who }\n", "utf8");

    // What the field run did: the last user message is the review, and the canonical task rides in anchorBrief.
    const withBrief = await drivePort(cwd, { anchorBrief: `${CANONICAL}\n\n${REVIEW}`, lastUser: REVIEW, turns: [[finishCall("done")]] });
    const line = withBrief.events.find((m) => /^Port mode: \d+ public/.test(m));
    assert.ok(line, `port mode announced itself — saw ${JSON.stringify(withBrief.events.slice(0, 6))}`);
    assert.match(line, /public java operation/, "the SOURCE is Java, as the task says — the review cannot reverse it");

    // Without the task's own text the engine is left reading the continuation alone. It now declines to name a
    // direction at all rather than naming the wrong one, and says the hold is off — undecidable is not evidence.
    const bare = await drivePort(cwd, { anchorBrief: null, lastUser: REVIEW, turns: [[finishCall("done")]] });
    assert.ok(!bare.events.some((m) => /^Port mode: \d+ public go symbol/.test(m)), "never the reversed surface again");
  });
});

test("the agent and the companion classify the port from ONE text, so they cannot disagree about its direction", () => {
  const agent = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.match(agent, /typeof anchorBrief === "string" && anchorBrief\.trim\(\) \? anchorBrief : typeof lastUser === "string" \? lastUser : ""/);
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.match(companion, /anchorBrief: briefText,/, "and briefText is what the companion's own detectPortIntent reads");
});

// ── 2. documentation ────────────────────────────────────────────────────────────────────────────────────────

test("runAgent: a port that created target source and no documentation is held once, and told what to write", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource(), "utf8");
    const brief = "Port the Java client from Java to Go under pkg/app.";
    const goFile = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\ntype Alpha struct{}\n\nfunc Greet(who string) string { return who }\n" }) };

    // Every hold here is one-shot, and several stand between a port's first finish and its last. The model
    // keeps trying to finish; the budget is wide enough that port-docs gets its turn among them.
    const { events } = await drivePort(cwd, {
      anchorBrief: brief,
      lastUser: brief,
      maxIterations: 20,
      turns: [[goFile], [finishCall("ported Alpha")]]
    });

    const held = events.filter((m) => /^finish\(\) held — a port ships documentation/.test(m));
    assert.equal(held.length, 1, `the hold fires, once — saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
    const rate = events.find((m) => m.startsWith("Hold fire-rate"));
    assert.match(rate, /port-docs: 1/, "and it is counted like every other hold");
    // What it asks for is what a reader of the ported library needs — not a restatement of the refusal.
    const asked = JSON.stringify(events);
    assert.ok(asked.includes("port-docs"), "the hold is named");
  });
});

test("runAgent: a port that documents itself is never held, and the migration map does not count as the document", async () => {
  const brief = "Port the Java client from Java to Go under pkg/app.";
  const goFile = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\ntype Alpha struct{}\n\nfunc Greet(who string) string { return who }\n" }) };

  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource(), "utf8");
    const doc = { name: "write_file", arguments: JSON.stringify({ path: "docs/go-port.md", content: "# Go port\n\nHow to import and construct the client.\n" }) };
    const { events } = await drivePort(cwd, { anchorBrief: brief, lastUser: brief, turns: [[goFile, doc], [finishCall("ported and documented")]] });
    assert.ok(!events.some((m) => /a port ships documentation/.test(m)), "a documented port is not held");
  });

  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource(), "utf8");
    // The field run wrote exactly this and nothing else. A symbol table is not a guide.
    const map = { name: "write_file", arguments: JSON.stringify({ path: "docs/migration-map.md", content: "| java | go |\n| --- | --- |\n| greet | Greet |\n" }) };
    const { events } = await drivePort(cwd, { anchorBrief: brief, lastUser: brief, turns: [[goFile, map], [finishCall("ported")]] });
    assert.ok(events.some((m) => /a port ships documentation/.test(m)), "docs/migration-map.md does not satisfy it");
  });
});

// The hold is about a port that BUILT the library, not about every run that touches one. A continuation that
// only patches an existing port already has its document; asking for another every time is a hold that fires
// where nothing is wrong, which is how a hold gets muted.
test("runAgent: a port run that created no target source is not asked for documentation", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource(), "utf8");
    // The Go file already exists — an earlier run built it. This run only changes it.
    fs.mkdirSync(path.join(cwd, "pkg", "app"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "pkg", "app", "alpha.go"), "package app\n\ntype Alpha struct{}\n\nfunc Greet(who string) string { return who }\n", "utf8");
    const brief = "Port the Java client from Java to Go under pkg/app.";
    const patch = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\ntype Alpha struct{}\n\n// Greet returns who, unchanged.\nfunc Greet(who string) string { return who }\n" }) };
    const { events } = await drivePort(cwd, { anchorBrief: brief, lastUser: brief, maxIterations: 20, turns: [[patch], [finishCall("adjusted the port")]] });
    assert.ok(!events.some((m) => /a port ships documentation/.test(m)), "editing an existing port is not building one");
  });
});

test("runAgent: the operator can accept an undocumented port", async () => {
  const restore = setEnv("RECKON_ALLOW_UNDOCUMENTED_PORT", "1");
  try {
    await withTempWorkspace(async (cwd) => {
      fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
      fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource(), "utf8");
      const brief = "Port the Java client from Java to Go under pkg/app.";
      const goFile = { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: "package app\n\ntype Alpha struct{}\n\nfunc Greet(who string) string { return who }\n" }) };
      const { events } = await drivePort(cwd, { anchorBrief: brief, lastUser: brief, turns: [[goFile], [finishCall("ported")]] });
      assert.ok(!events.some((m) => /a port ships documentation/.test(m)));
    });
  } finally {
    restore();
  }
});

// v3.148.0 (harness, item 3): the first version guaranteed a FILE, not a guide — `# app` satisfied it. Their
// floor is mechanical and not a style argument: a PORT-SKIP is a place the target deliberately differs, which
// is the one thing a caller cannot discover from the code.
const GO_ALPHA = "package app\n\ntype Alpha struct{}\n\nfunc Greet(who string) string { return who }\n";
const SKIP_SUMMARY = "ported Alpha\nPORT-SKIP: legacyGreet — deprecated in the source, no caller";

async function drivePortWithSkip(cwd, doc) {
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource({ legacy: true }), "utf8");
  const brief = "Port the Java client from Java to Go under pkg/app.";
  const turn1 = [{ name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: GO_ALPHA }) }];
  if (doc) turn1.push({ name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: doc }) });
  return drivePort(cwd, { anchorBrief: brief, lastUser: brief, maxIterations: 20, turns: [turn1, [finishCall(SKIP_SUMMARY)]] });
}

test("runAgent: a document that names none of the port's PORT-SKIP symbols does not satisfy the hold", async () => {
  await withTempWorkspace(async (cwd) => {
    const { events } = await drivePortWithSkip(cwd, "# app\n\nA Go port. Construct with New().\n");
    const held = events.filter((m) => /^finish\(\) held — the port's documentation never says where the target deliberately differs/.test(m));
    assert.equal(held.length, 1, `the floor fires — saw ${JSON.stringify(events.filter((m) => m.startsWith("finish() held")))}`);
  });
});

test("runAgent: a document that names the skipped symbol satisfies it, and a port with no skips is not held by the floor", async () => {
  await withTempWorkspace(async (cwd) => {
    const { events } = await drivePortWithSkip(cwd, "# app\n\nGo port of com.example.app.\n\n## Differences\n\n`legacyGreet` is not ported — deprecated, no caller.\n");
    assert.ok(!events.some((m) => /^finish\(\) held — (a port ships documentation|the port's documentation)/.test(m)), "naming the difference is what the floor asks for");
  });

  await withTempWorkspace(async (cwd) => {
    // No skips declared: nothing to say, so the floor has nothing to demand — a bare document is enough.
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "Alpha.java"), javaSource(), "utf8");
    const brief = "Port the Java client from Java to Go under pkg/app.";
    const turn1 = [
      { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/alpha.go", content: GO_ALPHA }) },
      { name: "write_file", arguments: JSON.stringify({ path: "pkg/app/README.md", content: "# app\n" }) }
    ];
    const { events } = await drivePort(cwd, { anchorBrief: brief, lastUser: brief, maxIterations: 20, turns: [turn1, [finishCall("ported Alpha")]] });
    assert.ok(!events.some((m) => /port ships documentation|deliberately differs/.test(m)), "a port with nothing skipped is not held");
  });
});

test("the port methodology asks for the document the hold refuses to do without", () => {
  const directive = fs.readFileSync(new URL("../prompts/directives/methodology-port.md", import.meta.url), "utf8");
  assert.match(directive, /DOCUMENT THE PORTED LIBRARY/);
  assert.match(directive, /PORT-SKIP means for a caller/, "the deliberate differences are the part a caller cannot guess");
  assert.match(directive, /does not count as this document/, "and the migration map is excluded in the prose too");
});
