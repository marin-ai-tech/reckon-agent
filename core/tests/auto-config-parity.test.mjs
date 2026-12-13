// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Two parities auto-configuration did not keep (v3.141.0).
//
// LANGUAGE. `--auto` read rigor and size off English keywords, so a Russian brief classified as
// feature/balanced/normal whatever it said and got NO recommendation — measured on eight brief pairs:
//
//   EN signals                | RU signals                | EN flags → RU flags
//   bugfix/max/normal         | feature/balanced/normal   | 8 → 0
//   feature/balanced/large    | feature/balanced/normal   | 1 → 0
//   feature/max/normal        | feature/balanced/normal   | 6 → 0
//
// The dead-Cyrillic class tiers.mjs fixed in v3.3.2, one module over, with the semantic profile supplying only
// the METHOD. Now the profile carries rigor and size, and the regex fallback is Unicode-bounded with Russian stems.
//
// PROVENANCE. A tier fills unset RECKON_* flags by writing them into the env — exactly how an operator sets them
// — so nothing downstream could tell a preset's number from an explicit choice. `--tier auto` on a migration
// brief picks campaign, campaign writes RECKON_MAX_ITERATIONS=40, and the port-mode budget check read that as
// the operator's cap: 40 steps for a 4 000-line port that would otherwise have had 250.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { classifyByKeywords, resolveSignals, recommendFromTask } from "../scripts/lib/config-advisor.mjs";
import { applyTier, autoApplied, autoAppliedNames, recordAutoApplied, AUTO_APPLIED_ENV } from "../scripts/lib/tiers.mjs";
import { runAgent, portIterationBudget } from "../scripts/lib/agent.mjs";
import { CONFIG_SCHEMA } from "../scripts/lib/config-catalog.mjs";
import { buildSseResponse, installFetchMock, setEnv, withTempWorkspace } from "./helpers.mjs";

// ---------------------------------------------------------------------------------------------------------
// Language parity
// ---------------------------------------------------------------------------------------------------------

// The measured pairs, verbatim. Each row must classify IDENTICALLY in both languages on the regex path alone.
const PAIRS = [
  ["carefully fix this critical production bug, no regressions", "аккуратно исправь этот критичный баг в продакшне, без регрессий", "bugfix/max/normal"],
  ["refactor the event system across the whole codebase, many files", "отрефактори систему событий по всему проекту, много файлов", "feature/balanced/large"],
  ["review this module for security issues", "проведи ревью этого модуля на предмет проблем безопасности", "review/balanced/normal"],
  ["explain how the gate loop works", "объясни, как работает цикл гейта", "explain/balanced/normal"],
  ["quick prototype, just a scratch draft", "быстрый прототип, просто черновик", "feature/fast/normal"],
  ["add unit tests for the parser", "добавь юнит-тесты для парсера", "tests/balanced/normal"],
  ["optimize the render loop, it's too slow", "оптимизируй цикл отрисовки, он слишком медленный", "optimize/balanced/normal"],
  ["reproduce the failing test then fix it", "воспроизведи падающий тест, потом исправь", "reproduce/balanced/normal"],
  ["research the canonical algorithm from the paper", "исследуй канонический алгоритм по статье", "research/balanced/normal"]
];
const shape = (s) => `${s.kind}/${s.rigor}/${s.size}`;

test("a Russian brief classifies exactly like its English twin, on the regex fallback alone", () => {
  for (const [en, ru, want] of PAIRS) {
    assert.equal(shape(classifyByKeywords(en)), want, `EN: ${en}`);
    assert.equal(shape(classifyByKeywords(ru)), want, `RU: ${ru}`);
  }
});

test("…and therefore gets the same recommendation — the measured 8 → 0 is now 8 → 8", () => {
  for (const [en, ru] of PAIRS) {
    assert.deepEqual(recommendFromTask(ru).flags, recommendFromTask(en).flags, `flags differ for: ${ru}`);
  }
  const ru = recommendFromTask("аккуратно исправь этот критичный баг в продакшне, без регрессий").flags;
  assert.equal(Object.keys(ru).length, 8, "the field brief shape gets the full high-rigor bugfix set");
  assert.equal(ru.RECKON_METHOD, "bugfix");
  assert.equal(ru.RECKON_LUCKY_PASS_CHECK, "1");
});

test("Cyrillic stems respect word boundaries — the substring false positive tiers.mjs already learned", () => {
  // «эмигрант» carries «мигр» mid-word; «префикс» carries «фикс»; neither is a task signal.
  assert.equal(classifyByKeywords("опиши, чем занимается эмигрант в этой пьесе").kind, "explain");
  assert.equal(classifyByKeywords("добавь префикс к именам полей").kind, "feature");
  // `_` keeps ASCII identifier semantics: "fix" inside an identifier is not a fix.
  assert.equal(classifyByKeywords("rename the prefix_fix_case helper").kind, "feature");
});

test("an explain verb beside a write verb is still a write task, in both languages", () => {
  assert.equal(classifyByKeywords("explain the bug, then fix it").kind, "bugfix");
  assert.equal(classifyByKeywords("объясни, почему падает, и исправь").kind, "bugfix");
});

test("the semantic profile is the authority for rigor and size; the regex is the fallback, field by field", () => {
  const brief = "сделай виджет настроек"; // no rigor / size hints in either language
  assert.equal(shape(classifyByKeywords(brief)), "feature/balanced/normal");
  const sem = resolveSignals(brief, { method: "bugfix", rigor: "max", size: "large" });
  assert.equal(shape(sem), "bugfix/max/large");
  // Silence on one field leaves that field to the regex; garbage is silence.
  assert.equal(shape(resolveSignals(brief, { rigor: "max" })), "feature/max/normal");
  assert.equal(shape(resolveSignals(brief, { rigor: "extreme", size: "huge" })), "feature/balanced/normal");
  assert.equal(shape(resolveSignals(brief, null)), "feature/balanced/normal");
  // And the recommendation follows the resolved signals, not the text.
  const flags = recommendFromTask(brief, { method: "bugfix", rigor: "max", size: "large" }).flags;
  assert.equal(flags.RECKON_MUTATION_CHECK, "on");
  assert.equal(flags.RECKON_LUCKY_PASS_CHECK, "1");
  assert.equal(flags.RECKON_SUBTASKS, "3");
});

test("a port is a kind the advisor knows: its own decomposition, and no test author writing from the brief", () => {
  const brief = "перенеси весь клиент с Java на Go по всему проекту, тщательно";
  const regex = classifyByKeywords(brief);
  assert.equal(regex.kind, "port", "the deterministic port floor is reused, not re-spelled");
  assert.equal(regex.rigor, "max");
  assert.equal(regex.size, "large");
  const flags = recommendFromTask(brief).flags;
  assert.equal(flags.RECKON_METHOD, "port");
  assert.equal(flags.RECKON_MUTATION_CHECK, "on");
  assert.equal(flags.RECKON_DIAGNOSTICS, "1");
  assert.equal(flags.RECKON_DEEP_REASON, "1");
  assert.equal(flags.RECKON_SUBTASKS, undefined, "port blocks own the decomposition — no second one fighting it");
  assert.equal(flags.RECKON_DIVERSE_TESTS, undefined, "an author writing tests from 'port X to Go' has nothing to derive");
  assert.equal(flags.RECKON_METAMORPHIC, undefined);
  assert.equal(flags.RECKON_SMOKE, undefined);
  // The semantic method alone is enough to reach the same scoping.
  assert.equal(recommendFromTask("move it over", { method: "port", size: "large" }).flags.RECKON_SUBTASKS, undefined);
});

// v3.143.0 — the harness measured the axis both ways: the semantic path reads "asks for" correctly (0 of 7 flip on
// "It shows up in production."), the keyword fallback flipped 20 of 20 on the same sentence. Demands stay; the
// world the code lives in does not decide how carefully it is worked on.
test("a fact about WHERE a bug appears or WHO noticed is not a demand for care", () => {
  const base = "The date parser drops the timezone on ISO strings. Fix it.";
  assert.equal(classifyByKeywords(base).rigor, "balanced");
  for (const mention of [
    " It shows up in production.",
    " Проявляется в проде.",
    " Клиент говорит, что для него это важно.",
    " The customer says this matters to them.",
    " It is critical for the release.",
    " Make sure nothing else references it."
  ]) {
    assert.equal(classifyByKeywords(base + mention).rigor, "balanced", `flipped on: "${mention.trim()}"`);
  }
  // A ranking of two properties is not a demand on either.
  assert.equal(classifyByKeywords("Точность важнее полноты — исправь парсер дат.").rigor, "balanced");
  assert.equal(classifyByKeywords("эффект на скорость и надёжность развития — опиши").rigor, "balanced");
  // What the axis was written for still fires, in both languages.
  for (const demand of ["carefully fix the date parser", "fix it thoroughly, no regressions", "тщательно исправь парсер", "аккуратно, без регрессий", "исправь, должно быть корректно"]) {
    assert.equal(classifyByKeywords(demand).rigor, "max", demand);
  }
});

test("every signal names the classifier that decided it, so a silent handoff cannot happen twice", () => {
  const brief = "исправь парсер дат";
  const keywords = resolveSignals(brief, null);
  assert.deepEqual(keywords.sources, { kind: "keywords", rigor: "keywords", size: "keywords" });
  const mixed = resolveSignals(brief, { method: "bugfix", rigor: null, size: "large" });
  assert.deepEqual(mixed.sources, { kind: "meaning", rigor: "keywords", size: "meaning" }, "a null field is the keyword path, and says so");
  // …and the recommendation's own rationale carries it where an operator reads it — three worlds, not two
  // (v3.145.0: the harness saw "declined" printed for a classifier that was switched off).
  const declined = recommendFromTask("carefully fix the parser", { method: "bugfix", rigor: null });
  assert.equal(declined.signals.profile, "answered");
  assert.match(declined.rationale.find((r) => r.flag === "RECKON_MUTATION_CHECK").why, /rigor read from keywords — the meaning classifier declined this axis/);
  const absent = recommendFromTask("carefully fix the parser", null);
  assert.equal(absent.signals.profile, "absent");
  assert.match(absent.rationale.find((r) => r.flag === "RECKON_MUTATION_CHECK").why, /no meaning profile: the classifier is off, has no key, or was not run/);
  assert.doesNotMatch(absent.rationale.find((r) => r.flag === "RECKON_MUTATION_CHECK").why, /declined/, "off is not declined");
  const recMeaning = recommendFromTask("fix the parser", { method: "bugfix", rigor: "max" });
  assert.doesNotMatch(recMeaning.rationale.find((r) => r.flag === "RECKON_MUTATION_CHECK").why, /keywords/);
});

test("the dead gateHint signal is gone — nothing consumed it", () => {
  assert.ok(!("gateHint" in classifyByKeywords("make the tests pass")), "a signal nobody reads is not a signal");
});

// ---------------------------------------------------------------------------------------------------------
// Provenance parity
// ---------------------------------------------------------------------------------------------------------

test("applyTier records what it filled, and only what it filled", () => {
  const env = { RECKON_MAX_ITERATIONS: "60" }; // the operator's
  const res = applyTier("campaign", { model: null, effort: null, env });
  assert.ok(autoApplied(env, "RECKON_SAMPLES"), "a filled flag is recorded");
  assert.ok(!autoApplied(env, "RECKON_MAX_ITERATIONS"), "the operator's own value is never claimed");
  assert.ok(!res.envApplied.some((s) => s.startsWith(AUTO_APPLIED_ENV)), "the record is not itself a tuning flag");
  assert.equal(env.RECKON_MAX_ITERATIONS, "60", "…and is untouched");
});

test("the record is a union, sorted, and empty stays absent", () => {
  const env = {};
  recordAutoApplied(env, ["RECKON_B", "RECKON_A"]);
  recordAutoApplied(env, ["RECKON_A", "RECKON_C"]);
  assert.equal(env[AUTO_APPLIED_ENV], "RECKON_A,RECKON_B,RECKON_C");
  assert.deepEqual([...autoAppliedNames({})], []);
  const untouched = {};
  recordAutoApplied(untouched, []);
  assert.ok(!(AUTO_APPLIED_ENV in untouched), "nothing filled, nothing recorded");
});

test("the record is catalogued as what it is: written by the tier layer, hidden, never the operator's", () => {
  const entry = CONFIG_SCHEMA.find((e) => e.name === AUTO_APPLIED_ENV);
  assert.ok(entry, "catalogued");
  assert.equal(entry.autoMode, "tier");
  assert.equal(entry.hidden, true);
});

// The field shape, driven: a port under the campaign tier's budget must still scale to its source.
function javaSource(methods) {
  const lines = ["package com.ddt.ecm;", "public class BigClient {"];
  for (let i = 0; i < methods; i += 1) {
    lines.push(`  public String call${i}(String a) {`, `    return a + "${i}";`, "  }");
  }
  lines.push("}");
  return lines.join("\n");
}

function finishNow() {
  return buildSseResponse([
    {
      choices: [
        {
          delta: { tool_calls: [{ index: 0, id: "f", type: "function", function: { name: "finish", arguments: JSON.stringify({ summary: "done" }) } }] },
          finish_reason: "tool_calls"
        }
      ]
    }
  ]);
}

async function drivePort({ marker }) {
  const restore = [
    setEnv("RECKON_API_KEY", "sk-test"),
    setEnv("RECKON_BASE_URL", "https://api.example.com"),
    setEnv("RECKON_MAX_ITERATIONS", "40"), // what the campaign tier writes
    setEnv(AUTO_APPLIED_ENV, marker ? "RECKON_MAX_ITERATIONS,RECKON_SAMPLES" : undefined)
  ];
  const mock = installFetchMock(async () => finishNow());
  const events = [];
  try {
    await withTempWorkspace(async (cwd) => {
      const dir = path.join(cwd, "src", "main", "java", "com", "ddt", "ecm");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "BigClient.java"), javaSource(400), "utf8"); // ~1 200 lines
      await runAgent({
        workspaceRoot: cwd,
        methodId: "port",
        initialMessages: [
          { role: "system", content: "s" },
          { role: "user", content: "Migrate the Java client to an idiomatic Go library in pkg/." }
        ],
        model: "deepseek-v4-pro",
        write: true,
        onProgress: (e) => events.push(typeof e === "string" ? e : e?.message ?? "")
      });
    });
  } finally {
    mock.restore();
    for (const undo of restore.reverse()) undo();
  }
  return events;
}

test("runAgent: a budget the TIER wrote is a floor the port raises; the same number from the OPERATOR is a cap", async () => {
  const expected = portIterationBudget(1202, 40);
  assert.ok(expected > 40, `the fixture must be large enough to matter (fit ${expected})`);

  const tier = await drivePort({ marker: true });
  const raised = tier.find((m) => /iteration budget raised to \d+ \(was 40\)/.test(m));
  assert.ok(raised, `under the tier the port scales past 40 — saw: ${JSON.stringify(tier.filter((m) => /Port mode/.test(m)))}`);

  const operator = await drivePort({ marker: false });
  assert.ok(
    !operator.some((m) => /iteration budget raised/.test(m)),
    "the operator's explicit 40 is honoured as the cap it is"
  );
});
