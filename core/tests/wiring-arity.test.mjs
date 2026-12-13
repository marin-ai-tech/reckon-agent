// SPDX-License-Identifier: AGPL-3.0-or-later
// Benchmark 3.28.0-sweep wave (v3.31.0): call-arity mismatch, self-wired tests, and the
// unfinished-run tests warning tied to its CONDITION rather than one stop branch.
import test from "node:test";
import assert from "node:assert/strict";

import { callArities, newCallArityMismatches } from "../scripts/lib/arity-scan.mjs";
import { detectHarnessEntryPoints, capitalizedTopLevelNames, selfWiredTestHints } from "../scripts/lib/test-wiring-scan.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";

// ---- arity: the literal T02 prop-r1 shape --------------------------------------------------------

const EVENT_BUS_BEFORE = [
  "function logToEventsLog(world, data) { world.eventsLog.push(data); }",
  "eventBus.emit('meteorStrike', world, { room });",
  "eventBus.emit('powerSurge', world, { grid });",
  "eventBus.emit('hullLeak', world, { deck });"
].join("\n");

test("newCallArityMismatches: the literal prop-r1 case — a 2-arg emit beside three 3-arg emits is named", () => {
  const added = ["    eventBus.emit('crewDistress', { tick, description, crewId, room });"];
  const out = newCallArityMismatches(EVENT_BUS_BEFORE, added);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { name: "emit", args: 2, expected: 3, witnesses: 3 });
});

test("newCallArityMismatches: no convention, matching arity, or too few witnesses — silence", () => {
  // Matching arity — fine.
  assert.deepEqual(newCallArityMismatches(EVENT_BUS_BEFORE, ["eventBus.emit('x', world, { a: 1 });"]), []);
  // Existing calls already disagree — no convention to break.
  const varied = "emit('a', 1);\nemit('b', 1, 2);";
  assert.deepEqual(newCallArityMismatches(varied, ["emit('c', 1, 2, 3);"]), []);
  // A single witness is not a convention.
  assert.deepEqual(newCallArityMismatches("emit('a', world, d);", ["emit('b', d);"]), []);
  // Generic callees never carry a convention.
  assert.deepEqual(newCallArityMismatches("console.log(1, 2);\nconsole.log(3, 4);", ["console.log(5);"]), []);
});

test("callArities: counts depth-0 args through nested structures and strings; declarations are not calls", () => {
  const calls = callArities("register(new Thing({ a: 1, b: [2, 3] }), 'x,y', third)");
  assert.deepEqual(calls.find((c) => c.name === "register"), { name: "register", args: 3 });
  assert.equal(callArities("function emit(name, world, data) {}").some((c) => c.name === "emit"), false,
    "a declaration is a signature, not a call");
  assert.deepEqual(callArities("done()").find((c) => c.name === "done"), { name: "done", args: 0 });
});

// ---- self-wired tests: the T02/T05 class ---------------------------------------------------------

const SIBLING_A = "import { tickStation } from '../sim.mjs';\ntest('round', () => { tickStation(world); });";
const SIBLING_B = "const { tickStation } = require('../sim.mjs');\nit('runs', () => { tickStation(world); });";

test("detectHarnessEntryPoints: a runner-shaped call in two sibling tests is the convention; one witness is not", () => {
  assert.deepEqual(detectHarnessEntryPoints([SIBLING_A, SIBLING_B]), ["tickStation"]);
  assert.deepEqual(detectHarnessEntryPoints([SIBLING_A]), [], "one witness is coincidence, not a convention");
  assert.deepEqual(detectHarnessEntryPoints([]), []);
});

test("selfWiredTestHints: a test constructing the system directly, never driving the harness, is named", () => {
  const featureSymbols = capitalizedTopLevelNames("export class CrewDistressSystem {\n  update(world) {}\n}");
  assert.ok(featureSymbols.has("CrewDistressSystem"));
  const selfWired = [
    "import { CrewDistressSystem } from '../systems.mjs';",
    "const sys = new CrewDistressSystem();",
    "sys.update(myHandBuiltWorld);"
  ].join("\n");
  assert.deepEqual(
    selfWiredTestHints({ testContent: selfWired, featureSymbols, entryPoints: ["tickStation"] }),
    ["CrewDistressSystem"]
  );
  // The single catching shape from the 11-solution measurement: the test that DRIVES the entry point.
  const throughHarness = `${selfWired}\nimport { tickStation } from '../sim.mjs';\ntickStation(world);`;
  assert.deepEqual(selfWiredTestHints({ testContent: throughHarness, featureSymbols, entryPoints: ["tickStation"] }), []);
  // No learnable convention -> undecidable -> silence, never a guess.
  assert.deepEqual(selfWiredTestHints({ testContent: selfWired, featureSymbols, entryPoints: [] }), []);
});

// ---- unfinished-run tests warning follows the CONDITION, not the stop branch ---------------------

test("footer: a budget-capped unfinished run with test files among the changes carries the RED-tests warning (r2 case)", () => {
  const footer = buildTaskFooter({
    exitStatus: 1,
    summary: "partial",
    stopReason: "max_iterations",
    iterations: 30,
    maxIterations: 30,
    write: true,
    editsApplied: 5,
    touchedFiles: ["server/distress.mjs", "server/distress.test.mjs", "server-py/test_distress.py"]
  }).join("\n");
  assert.match(footer, /reached the 30-step limit/);
  assert.match(footer, /almost certainly RED/, "the warning belongs to the condition, not the stalled branch");
  assert.match(footer, /distress\.test\.mjs/);

  const noTests = buildTaskFooter({
    exitStatus: 1,
    summary: "partial",
    stopReason: "max_iterations",
    iterations: 30,
    maxIterations: 30,
    write: true,
    editsApplied: 2,
    touchedFiles: ["server/distress.mjs"]
  }).join("\n");
  assert.ok(!noTests.includes("almost certainly RED"), "no test files -> no warning");
});
