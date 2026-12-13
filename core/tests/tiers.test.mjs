// SPDX-License-Identifier: AGPL-3.0-or-later
// Tier presets (--tier quick|deep|campaign|auto): one word instead of a hand-picked flag combination;
// non-destructive — explicit --model/--effort and already-set RECKON_* env always win.
import test from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";

import { TIERS, resolveTier, resolveDefaultTier, chooseTierFromTask, chooseTierDetailed, tierFloor, applyTier } from "../scripts/lib/tiers.mjs";
import { loadCorpus } from "../scripts/analysis/brief-corpus.mjs";

test("resolveTier: known keys pass, auto passes, unknown throws with the list", () => {
  assert.equal(resolveTier("deep"), "deep");
  assert.equal(resolveTier(" QUICK "), "quick");
  assert.equal(resolveTier("auto"), "auto");
  assert.equal(resolveTier(""), null);
  assert.throws(() => resolveTier("mega"), /quick, deep, campaign, auto/);
});

test("chooseTierFromTask: mechanical one-liner -> quick", () => {
  assert.equal(chooseTierFromTask("fix the typo in the README header"), "quick");
  assert.equal(chooseTierFromTask("rename resolveUser to resolveAccount"), "quick");
});

test("chooseTierFromTask: sprawling / multi-step -> campaign", () => {
  assert.equal(chooseTierFromTask("migrate the storage layer from callbacks to promises"), "campaign");
  assert.equal(chooseTierFromTask("1. add the schema\n2. wire the parser\n3. update every caller"), "campaign");
  assert.equal(chooseTierFromTask("x".repeat(700)), "campaign");
});

// PLUGIN-DEV-FEEDBACK-v3.3 (P2): ASCII-only \b/\w made every Cyrillic alternative dead — all Russian
// tasks routed to "deep". These pin the Unicode-boundary fix, including the verb-form stems.
test("chooseTierFromTask: Russian mechanical one-liner -> quick (FEEDBACK v3.3)", () => {
  assert.equal(chooseTierFromTask("исправь опечатку в README"), "quick");
  assert.equal(chooseTierFromTask("поправь комментарий в exportCsv"), "quick");
  assert.equal(chooseTierFromTask("вынеси константу MAX_RETRIES"), "quick");
});

test("chooseTierFromTask: Russian sprawling work -> campaign, noun AND verb forms (FEEDBACK v3.3)", () => {
  assert.equal(chooseTierFromTask("миграция хранилища с колбэков на промисы"), "campaign");
  assert.equal(chooseTierFromTask("мигрируй конфиги на новый формат"), "campaign");
  assert.equal(chooseTierFromTask("перепиши слой авторизации по всему проекту"), "campaign");
  assert.equal(chooseTierFromTask("полностью переработай слой хранения"), "campaign");
});

test("chooseTierFromTask: Cyrillic stems respect word boundaries (no substring false-positives)", () => {
  // «эмигрант» contains «мигр» mid-word — the lookbehind must reject it; the safe default holds.
  assert.equal(chooseTierFromTask("опиши, чем занимается эмигрант в этой пьесе"), "deep");
  // `_` is a word char (ASCII \b parity): "typo" inside an identifier must not classify as quick.
  assert.equal(chooseTierFromTask("check the handle_typo_case branch behavior"), "deep");
});

test("chooseTierFromTask: «рефакторинг всего проекта» -> campaign (FEEDBACK v3.3, symptom table)", () => {
  assert.equal(chooseTierFromTask("рефакторинг всего проекта"), "campaign");
  assert.equal(chooseTierFromTask("отрефактори все обработчики"), "campaign");
});

test("chooseTierFromTask: everything else (and empty) -> deep", () => {
  assert.equal(chooseTierFromTask("fix the DST off-by-one in the scheduler"), "deep");
  assert.equal(chooseTierFromTask(""), "deep");
  // long-ish mechanical text is NOT quick — length gates the shortcut
  assert.equal(chooseTierFromTask(`rename a symbol ${"with lots of context ".repeat(10)}`), "deep");
});

test("applyTier(quick): sets flash/low, writes no env", () => {
  const env = {};
  const res = applyTier("quick", { model: null, effort: null, env });
  assert.equal(res.model, "flash");
  assert.equal(res.effort, "low");
  assert.deepEqual(res.envApplied, []);
  assert.deepEqual(env, {});
});

test("applyTier(campaign): fills unset env, lists what it wrote", () => {
  const env = {};
  const res = applyTier("campaign", { model: null, effort: null, env });
  assert.equal(res.effort, "xhigh");
  assert.equal(env.RECKON_SAMPLES, "3");
  assert.equal(env.RECKON_JUDGES, "on");
  assert.equal(env.RECKON_REVIEW_PANEL, "on");
  assert.ok(res.envApplied.includes("RECKON_SAMPLES=3"));
});

test("applyTier: explicit model/effort/env always win (non-destructive)", () => {
  const env = { RECKON_SAMPLES: "5" };
  const res = applyTier("campaign", { model: "flash", effort: "medium", env });
  assert.equal(res.model, "flash", "explicit --model wins");
  assert.equal(res.effort, "medium", "explicit --effort wins");
  assert.equal(env.RECKON_SAMPLES, "5", "pre-set env wins");
  assert.ok(!res.envApplied.some((s) => s.startsWith("RECKON_SAMPLES=")));
});

test("tier flags reference only real catalog entries with valid values", async () => {
  const { CONFIG_SCHEMA } = await import("../scripts/lib/config-catalog.mjs");
  const byName = new Map(CONFIG_SCHEMA.map((e) => [e.name, e]));
  for (const tier of Object.values(TIERS)) {
    for (const [name, value] of Object.entries(tier.flags)) {
      const entry = byName.get(name);
      assert.ok(entry, `${name} is a real RECKON_* catalog flag`);
      if (entry.type === "enum") {
        assert.ok(entry.values.includes(value), `${name}=${value} is a valid enum value`);
      }
    }
  }
});

// FEATURE (semantic classification, phase 2): the LLM-judged tier wins; regex routing is the fallback.
test("chooseTierFromTask: semantic tier wins when valid; invalid/null falls back to the regex router", async () => {
  const { chooseTierFromTask } = await import("../scripts/lib/tiers.mjs");
  assert.equal(chooseTierFromTask("подними сервис и перепиши всё", { tier: "quick" }), "quick");
  assert.equal(chooseTierFromTask("fix typo", { tier: "campaign" }), "campaign");
  assert.equal(chooseTierFromTask("fix typo in README", { tier: "vibes" }), "quick", "unknown semantic tier → regex path");
  assert.equal(chooseTierFromTask("fix typo in README", null), "quick", "no semantics → regex path");
});

// v3.160.0 — THE STRUCTURAL FLOOR. Measured on the 55-brief corpus: the keyword router sent two multi-part briefs
// to `quick` because a word from QUICK_RE (`bump`, `rename`) outweighed the structure. Quick is the run without the
// readiness review and the brief judge — exactly what a multi-part brief must not get. The engine already counted
// the requirements, detected the port and classified the open-ended ask; the router never asked.
test("tierFloor: the structure of a brief sets a floor — requirements, a port, an open-ended ask (v3.160.0)", () => {
  // The two corpus rows the keyword router sent to quick, verbatim (c03, h05).
  assert.deepEqual(tierFloor("Add retry, add tests, update the docs, and bump the version."), { tier: "campaign", why: "4 requirements" });
  assert.deepEqual(tierFloor("Rename the config loader. Update every caller to the new name."), { tier: "deep", why: "2 requirements" });
  assert.deepEqual(tierFloor("port the constant table from Go to Rust"), { tier: "deep", why: "a port" });
  assert.deepEqual(tierFloor("перенеси модуль констант с Go на Rust"), { tier: "deep", why: "a port" });
  assert.deepEqual(tierFloor("make the app's comment formatting nicer"), { tier: "deep", why: "an open-ended brief" });
  // One demand, no port, a concrete ask: the structure says nothing and the words decide, as before.
  assert.equal(tierFloor("fix the typo in the README header"), null);
  assert.equal(tierFloor("rename resolveUser to resolveAccount"), null);
  assert.equal(tierFloor(""), null);
});

test("the floor raises the router's answer — from the words AND from the meaning — and never lowers it (v3.160.0)", () => {
  const four = "Add retry, add tests, update the docs, and bump the version.";
  const two = "Rename the config loader. Update every caller to the new name.";
  // The words said quick (`bump`); the structure says four requirements.
  assert.deepEqual(chooseTierDetailed(four, null), { tier: "campaign", source: "keywords", floor: { tier: "campaign", why: "4 requirements" } });
  // The words said quick (`rename`); the structure says two.
  assert.deepEqual(chooseTierDetailed(two, null), { tier: "deep", source: "keywords", floor: { tier: "deep", why: "2 requirements" } });
  // The MEANING said quick: raised all the same — meaning-over-form holds only above the floor.
  assert.deepEqual(chooseTierDetailed(two, { tier: "quick" }), { tier: "deep", source: "meaning", floor: { tier: "deep", why: "2 requirements" } });
  // Above the floor the meaning stands untouched, and no floor is reported: a floor raises, it never lowers.
  assert.deepEqual(chooseTierDetailed(two, { tier: "campaign" }), { tier: "campaign", source: "meaning", floor: null });
  // At the floor exactly: nothing was raised, so nothing is reported.
  assert.deepEqual(chooseTierDetailed(two, { tier: "deep" }), { tier: "deep", source: "meaning", floor: null });
  // The port and open-ended floors bite on a brief whose words say quick.
  assert.equal(chooseTierFromTask("port the constant table from Go to Rust"), "deep");
  assert.equal(chooseTierFromTask("make the app's comment formatting nicer"), "deep");
  // The quick pins above still hold: a one-demand mechanical brief has no floor.
  assert.equal(chooseTierFromTask("rename resolveUser to resolveAccount"), "quick");
});

test("the corpus: no brief with structure routes to quick — the measurement that found the floor (v3.160.0)", () => {
  const rows = loadCorpus();
  assert.ok(rows.length >= 50, "the labelled corpus is the instrument");
  const onQuick = rows.filter((r) => tierFloor(r.brief) && chooseTierFromTask(r.brief) === "quick").map((r) => r.id);
  assert.deepEqual(onQuick, [], "quick is the run without the readiness review and the brief judge");
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(chooseTierFromTask(byId.c03.brief), "campaign", "c03 went to quick before the floor");
  assert.equal(chooseTierFromTask(byId.h05.brief), "deep", "h05 went to quick before the floor");
});

test("resolveDefaultTier: unset is no preset; a tier or auto is taken; a wrong value names its own setting (v3.160.0)", () => {
  assert.equal(resolveDefaultTier({}), null, "unset means what it always meant — no preset");
  assert.equal(resolveDefaultTier({ RECKON_TIER_DEFAULT: "" }), null);
  assert.equal(resolveDefaultTier({ RECKON_TIER_DEFAULT: "auto" }), "auto");
  assert.equal(resolveDefaultTier({ RECKON_TIER_DEFAULT: " Deep " }), "deep");
  assert.throws(() => resolveDefaultTier({ RECKON_TIER_DEFAULT: "mega" }), /RECKON_TIER_DEFAULT 'mega'.*quick, deep, campaign, auto/);
  assert.throws(() => resolveDefaultTier({ RECKON_TIER_DEFAULT: "mega" }), (e) => !/--tier/.test(e.message), "…and not the flag the operator never passed");
});

test("the heavy tiers buy judgment too: deep/campaign set RECKON_READINESS, quick does not (v3.90.0)", () => {
  assert.equal(TIERS.deep.flags.RECKON_READINESS, "1");
  assert.equal(TIERS.campaign.flags.RECKON_READINESS, "1");
  assert.equal(TIERS.quick.flags.RECKON_READINESS, undefined, "quick stays a fast mechanical pass");
  // The tier contract is non-destructive: it only fills what the operator left unset, so an explicit
  // RECKON_READINESS=0 in the env must survive tier application (the same rule every tier flag lives by).
  assert.match(fs.readFileSync(new URL("../scripts/lib/tiers.mjs", import.meta.url), "utf8"), /RECKON_READINESS=0 in the env wins/);
});
