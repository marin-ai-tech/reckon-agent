// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator, after benchmark B1): "decompose in analysis and design as finely as possible into
// blocks, build prototypes, evaluate them, and grow from the prototype to the full described behaviour."
// B1's split is the why: 54/53 routes implemented, 63% against DESCRIBED behaviour — every real shortfall was
// a unit whose own docstring stated what got skipped. The decomposition is mechanical (the spec's own
// enumerable units), the prototype is block 1, evaluation is each block's own gate step, and every unit's
// test must be derived from that unit's documented sentence.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  extractSpecUnits, extractSpecUnitFamilies, planSpecBlocks, specBlockGate, synthesizeSpecGateChain,
  renderSpecBlocksBrief, DEFAULT_SPEC_BLOCK_UNITS, SPEC_UNITS_MIN
} from "../scripts/lib/spec-blocks.mjs";

const API_MD = [
  "# httpbin-ish API",
  "| route | method | notes |",
  "| --- | --- | --- |",
  "| `/get` | GET | Returns GET data. |",
  "| `/post` | POST | Returns POST data. |",
  "| `/status/<int:codes>` | GET | Returns given status. |",
  "### /etag/<etag>",
  "Assumes the resource has the given etag and responds to If-None-Match and If-Match headers appropriately.",
  "### /range/<int:numbytes>",
  "Streams n bytes, allows Range requests.",
  "Plain prose mentioning `/cache` and `/cache/<int:value>` inline, plus /anything and /anything/<path:anything>.",
  "| `/delay/<delay>` | GET | Delayed response. |",
  "| `/drip` | GET | Drips data. |",
  "| `/get` | GET | duplicate row — must collapse |",
  "Not a route: 3/4 of users, a/b testing, and a bare / alone."
].join("\n");

test("extractSpecUnits: routes from tables, headings and prose — deduplicated, in doc order, no bare slash", () => {
  const units = extractSpecUnits(API_MD);
  assert.deepEqual(units, [
    "/get", "/post", "/status/<int:codes>", "/etag/<etag>", "/range/<int:numbytes>",
    "/cache", "/cache/<int:value>", "/anything", "/anything/<path:anything>", "/delay/<delay>", "/drip"
  ]);
  assert.ok(units.length >= SPEC_UNITS_MIN, "the fixture crosses the engagement threshold");
  assert.deepEqual(extractSpecUnits("no routes here, just 1/2 fractions"), []);
});

test("planSpecBlocks: block 1 is the prototype; packing, determinism, and the attempts split", () => {
  const units = extractSpecUnits(API_MD);
  const blocks = planSpecBlocks(units, { maxUnits: 4 });
  assert.equal(blocks[0].prototype, true, "the first block is the PROTOTYPE — evaluate before growing");
  assert.ok(blocks.every((b) => b.units.length <= 4));
  assert.equal(blocks[0].key, "/get", "a block's identity is its first unit");
  assert.deepEqual(planSpecBlocks(units, { maxUnits: 4 }), blocks, "deterministic on resume");
  const split = planSpecBlocks(units, { maxUnits: 4, attempts: { [blocks[1].key]: 1 } });
  assert.ok(split.length > blocks.length, "the failed block decomposed further");
  assert.deepEqual(split.flatMap((b) => b.units), units, "same units, same order — only finer");
  assert.deepEqual(planSpecBlocks([], {}), []);
});

test("spec gates: scaffolding-free runners; the chain is blocks + product last, or nothing at all", () => {
  assert.deepEqual(specBlockGate("python", 1), { path: "reckon_spec_tests/test_spec_block_1.py", command: "python reckon_spec_tests/test_spec_block_1.py" });
  assert.deepEqual(specBlockGate("javascript", 2), { path: "reckon_spec_tests/spec_block_2.test.mjs", command: "node --test reckon_spec_tests/spec_block_2.test.mjs" });
  assert.equal(specBlockGate("ruby", 1), null, "no scaffolding-free runner — no synthesized chain, stated");
  const blocks = planSpecBlocks(extractSpecUnits(API_MD), { maxUnits: 4 });
  const chain = synthesizeSpecGateChain({ blocks, targetLang: "python", operatorChain: [{ name: "product", command: "python -m pytest -q" }] });
  assert.equal(chain[0].name, "spec-block-1");
  assert.equal(chain[chain.length - 1].name, "product", "each block its own gate, one product gate for the whole — the direction verbatim");
  assert.equal(chain.length, blocks.length + 1);
  assert.equal(synthesizeSpecGateChain({ blocks: [blocks[0]], targetLang: "python", operatorChain: [] }), null, "one block needs no decomposition");
  assert.equal(synthesizeSpecGateChain({ blocks, targetLang: "python", operatorChain: [{ name: "a", command: "x" }, { name: "b", command: "y" }] }), null, "an explicit multi-step chain is the operator's sequencing");
});

test("the brief carries the operator's process: analysis first, prototype, evaluate, expand — tests from the documented sentence", () => {
  const blocks = planSpecBlocks(extractSpecUnits(API_MD), { maxUnits: 4 });
  const brief = renderSpecBlocksBrief(blocks, "python");
  assert.match(brief, /ANALYSIS FIRST/);
  assert.match(brief, /Block 1 \(PROTOTYPE\)/);
  assert.match(brief, /DERIVED FROM THAT UNIT'S OWN DOCUMENTED SENTENCE/);
  assert.match(brief, /responds to If-None-Match/, "the B1 shortfall class is the brief's own example");
  assert.match(brief, /reckon_spec_tests\/test_spec_block_1\.py/);
  assert.match(brief, /the next resume will\s+split that block automatically/);
});

test("THE WIRING: the companion engages spec blocks only where they have business existing", () => {
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes('from "./lib/spec-blocks.mjs";'), "the module is imported by name");
  assert.ok(companion.includes("if (!portBlocks && Boolean(request.write) && methodInfo?.method !== \"port\""), "port mode owns its own decomposition — spec blocks never double up");
  assert.ok(companion.includes('String(runEnv?.RECKON_SPEC_BLOCKS ?? "").trim() !== "0"'), "the opt-out is honoured");
  assert.ok(companion.includes("units.length >= SPEC_UNITS_MIN && targetLang"), "engages only past the threshold and with a runnable target");
  assert.equal((companion.match(/request\.gateChain = chain;/g) || []).length, 2, "both decompositions install their chain through the same seam");
  assert.ok(companion.includes("/^(?:port|spec)-block-(\\d+)(?:\\.\\d+)?$/"), "a red spec block marks itself for the split too");
});

// FEEDBACK (benchmarks §3 #2): the unit extractor only understood HTTP routes — B3's FTP reference documents
// 46 commands and the route pattern saw 4 filesystem paths from a tutorial example. SPEC_UNITS_MIN declined
// by LUCK; a spec with ten incidental paths would have built its gate chain on noise. The family is chosen
// now, by dominance, or nothing is.
test("unit families: an FTP-style spec chooses COMMANDS; prose paths alone choose nothing", () => {
  const ftp = [
    "# FTP command reference",
    "| command | description |",
    "| --- | --- |",
    ...Array.from({ length: 14 }, (_, i) => "| `CMD" + String.fromCharCode(65 + i) + "` | does thing " + i + " |"),
    "See the tutorial at /home/user/ftp and /var/data for examples.",
    "GET is not a command here, and HTTP appears in prose."
  ].join("\n");
  const fam = extractSpecUnitFamilies(ftp);
  assert.equal(fam.chosen?.kind, "commands", "the dominant family wins");
  assert.ok(fam.chosen.units.length >= 14, "all documented commands collected");
  assert.ok(!fam.commands.includes("GET") && !fam.commands.includes("HTTP"), "HTTP verbs and acronyms stay out");
  assert.ok(!fam.routes.includes("/home/user/ftp"), "a prose tutorial path is an example, not a unit");

  const noise = "read /a/b then /c/d then /e/f then /g/h then /i/j then /k/l then /m/n then /o/p then /q/r then /s/t in prose.";
  assert.equal(extractSpecUnitFamilies(noise).chosen, null, "ten prose paths decompose NOTHING — no gates on noise");

  // The HTTP reference still chooses routes (the B1 shape):
  const http = [
    "| route | method |",
    "| --- | --- |",
    ...Array.from({ length: 12 }, (_, i) => "| `/thing" + i + "` | GET |")
  ].join("\n");
  assert.equal(extractSpecUnitFamilies(http).chosen?.kind, "routes");
  // THE WIRING: the companion consumes the chooser, not the raw route list.
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes("const units = families.chosen?.units ?? [];"), "no dominant family -> no decomposition");
});
