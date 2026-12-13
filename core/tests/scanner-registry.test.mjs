// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { runScanners } from "../scripts/lib/scanner-registry.mjs";

// FEEDBACK (audit A/B — monolith/duplication): runScanners replaces ~10 copy-pasted try/catch scanner blocks in the
// companion. These pin its equivalence to the old wiring: same result per id, game-gating, best-effort catch→[], and
// the per-scanner extension filter passed straight through to scanImpl.
const fnA = () => "A";
const fnB = () => "B";
const throwing = () => { throw new Error("boom"); };

const ENTRIES = [
  { id: "alpha", fn: fnA },
  { id: "game1", fn: fnB, game: true },
  { id: "bad", fn: throwing },
  { id: "withExt", fn: fnA, extRe: /X/ },
];

// scanImpl stub records how it was called and returns the fn's value wrapped, so we can assert passthrough.
function makeScanImpl(calls) {
  return (ws, changed, fn, extRe) => {
    calls.push({ ws, changed, extRe });
    return [fn()];
  };
}

test("runScanners: game ON runs every entry; results keyed by id", () => {
  const calls = [];
  const out = runScanners(ENTRIES, { workspaceRoot: "/ws", changed: ["a"], game: true, scanImpl: makeScanImpl(calls) });
  assert.deepEqual(out.alpha, ["A"]);
  assert.deepEqual(out.game1, ["B"]);
  assert.deepEqual(out.withExt, ["A"]);
  assert.deepEqual(out.bad, [], "a throwing scanner degrades to [] (best-effort)");
});

test("runScanners: game OFF returns [] for game-only entries but still runs the rest", () => {
  const calls = [];
  const out = runScanners(ENTRIES, { workspaceRoot: "/ws", changed: ["a"], game: false, scanImpl: makeScanImpl(calls) });
  assert.deepEqual(out.game1, [], "game-only scanner skipped → [] (matches the old if(runGameScanners) skip)");
  assert.deepEqual(out.alpha, ["A"], "non-game scanner still runs");
  assert.ok(!calls.some((c) => c.ws === undefined), "scanImpl invoked with the workspace root");
});

test("runScanners: passes each entry's extRe straight through to scanImpl", () => {
  const calls = [];
  runScanners(ENTRIES, { workspaceRoot: "/ws", changed: ["a"], game: true, scanImpl: makeScanImpl(calls) });
  const withExtCall = calls.find((c) => c.extRe instanceof RegExp);
  assert.ok(withExtCall, "the entry with extRe forwarded a RegExp");
  assert.equal(withExtCall.extRe.source, "X");
  // entries without extRe pass undefined so scanChangedFiles falls back to its default filter
  assert.ok(calls.some((c) => c.extRe === undefined), "entries without extRe pass undefined (scanImpl uses its default)");
});

test("runScanners: game defaults to ON when unspecified", () => {
  const out = runScanners([{ id: "g", fn: fnA, game: true }], { workspaceRoot: "/ws", changed: [], scanImpl: makeScanImpl([]) });
  assert.deepEqual(out.g, ["A"]);
});
