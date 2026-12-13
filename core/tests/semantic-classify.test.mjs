// SPDX-License-Identifier: AGPL-3.0-or-later
// Operator directive: classify the brief by MEANING (LLM), not by regex. The module is the semantic
// authority; regexes stay as fallback + enforcement floor — so the parse must be strict (a garbage
// field degrades to null → regex fallback, never a crash) and the call must fail open.
import test from "node:test";
import assert from "node:assert/strict";

import {
  semanticClassifyEnabled,
  buildClassifyPrompt,
  parseClassification,
  classifyTask,
  summarizeClassification
} from "../scripts/lib/semantic-classify.mjs";

test("semanticClassifyEnabled: default on, off for 0/false/off", () => {
  assert.equal(semanticClassifyEnabled({}), true);
  assert.equal(semanticClassifyEnabled({ RECKON_SEMANTIC_CLASSIFY: "0" }), false);
  assert.equal(semanticClassifyEnabled({ RECKON_SEMANTIC_CLASSIFY: "off" }), false);
});

test("buildClassifyPrompt: strict-JSON demand, all fields defined, brief embedded and capped", () => {
  const p = buildClassifyPrompt("почини баг в round_morale и добавь тесты");
  assert.match(p, /STRICT JSON only/);
  for (const f of ["method", "tier", "backendScope", "wantsTests", "openEnded", "liveAcceptance", "integrationProne", "requestsReport", "rigor", "size"]) {
    assert.ok(p.includes(f), `prompt defines ${f}`);
  }
  assert.match(p, /ANY language/);
  assert.match(p, /почини баг/);
  // The property is "the brief is capped at 4 000 chars", not a total under a magic number — the definitions
  // grow as fields are added (rigor/size in v3.141.0 tipped the old `< 6000`).
  const overhead = buildClassifyPrompt("").length;
  assert.ok(buildClassifyPrompt("x".repeat(9000)).length - overhead <= 4000, "brief capped at 4000 chars");
  assert.equal(buildClassifyPrompt("x".repeat(9000)).length - overhead, 4000, "…and exactly there, not shorter");
});

test("parseClassification: valid profile parses; enums validated; unknown values degrade to null", () => {
  const parsed = parseClassification(
    'noise before {"method":"bugfix","tier":"deep","backendScope":"both","wantsTests":true,"openEnded":false,"liveAcceptance":null,"integrationProne":true,"requestsReport":false} noise after'
  );
  assert.deepEqual(parsed, {
    method: "bugfix",
    tier: "deep",
    backendScope: "both",
    wantsTests: true,
    openEnded: false,
    liveAcceptance: null,
    integrationProne: true,
    requestsReport: false,
    rigor: null,
    size: null,
    removalTargets: []
  });
  // v3.141.0: the two axes `--auto` tunes on ride the same call, enum-validated like the rest.
  const tuned = parseClassification('{"rigor":"max","size":"large"}');
  assert.equal(tuned.rigor, "max");
  assert.equal(tuned.size, "large");
  const offEnum = parseClassification('{"rigor":"extreme","size":"huge"}');
  assert.equal(offEnum.rigor, null, "an unknown rigor is no signal, not a guess");
  assert.equal(offEnum.size, null);
  // Garbage enum / non-boolean values degrade FIELD-BY-FIELD (the regex fallback takes over per field).
  const junk = parseClassification('{"method":"vibes","tier":9,"wantsTests":"yes","openEnded":true}');
  assert.equal(junk.method, null);
  assert.equal(junk.tier, null);
  assert.equal(junk.wantsTests, null, "a string 'yes' is NOT a boolean signal");
  assert.equal(junk.openEnded, true);
});

test("parseClassification: no JSON / broken JSON / non-object → null (full regex fallback)", () => {
  assert.equal(parseClassification("I think this is a bugfix."), null);
  assert.equal(parseClassification('{"method": "bugfix"'), null);
  assert.equal(parseClassification('[1,2,3]'), null);
});

test("classifyTask: injected call round-trips; a throwing call fails open to null; empty brief skips", async () => {
  const ok = await classifyTask({
    taskText: "fix the failing wrap test",
    call: async () => ({ message: { content: '{"method":"bugfix","wantsTests":null}' } })
  });
  assert.equal(ok.method, "bugfix");
  assert.equal(await classifyTask({ taskText: "x", call: async () => { throw new Error("api down"); } }), null);
  assert.equal(await classifyTask({ taskText: "   ", call: async () => ({}) }), null);
  assert.equal(await classifyTask({ taskText: "x" }), null, "no call injected → null");
});

test("summarizeClassification: only fired signals, empty for null", () => {
  assert.equal(summarizeClassification(null), "");
  const s = summarizeClassification({ method: "bugfix", tier: null, wantsTests: true, openEnded: false });
  assert.equal(s, "method=bugfix · wantsTests=true");
});
