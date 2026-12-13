// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { extractPrimaryExport, isWireableModule, isOrphaned, detectOrphanedModules } from "../scripts/lib/orphan-scan.mjs";

const isTestFile = (f) => /(?:^|\/)test_|\.test\.[cm]?[jt]sx?$|_test\.py$/.test(f);

// FEEDBACK (tester M8): a NEW system module that nothing imports/wires is orphaned dead code — a confabulated
// "integrated" when it was only defined.
test("extractPrimaryExport: prefers a *System/*Manager class, then any class, then a named System export", () => {
  assert.equal(extractPrimaryExport("class RecordsSystem:\n    def tick(self): ..."), "RecordsSystem");
  assert.equal(extractPrimaryExport("export class NutritionManager {}"), "NutritionManager");
  assert.equal(extractPrimaryExport("export const ZombieSystem = () => {}"), "ZombieSystem");
  assert.equal(extractPrimaryExport("class Widget {}"), "Widget", "falls back to the first class");
  assert.equal(extractPrimaryExport("def helper():\n    return 1"), null, "a plain helper is not a wireable module");
  assert.equal(extractPrimaryExport("const COSTS = {a:1}"), null);
});

test("isWireableModule: true only when the file defines a class/system symbol", () => {
  assert.equal(isWireableModule("class RecordsSystem: pass"), true);
  assert.equal(isWireableModule("VALUES = [1,2,3]"), false);
});

test("isOrphaned: referenced only by itself (and its own test) → orphaned", () => {
  const mod = "server-py/station_records_system.py";
  const testf = "server-py/test_records.py";
  assert.equal(isOrphaned([mod, testf], mod, { isTestFile }), true, "only self + its test → orphaned");
  assert.equal(isOrphaned([mod, testf, "server-py/sim.py"], mod, { isTestFile }), false, "wired into sim.py → not orphaned");
  assert.equal(isOrphaned([], mod, { isTestFile }), true, "referenced nowhere → orphaned");
  assert.equal(isOrphaned(["server-py\\station_records_system.py"], mod, { isTestFile }), true, "separator-insensitive self match");
});

test("detectOrphanedModules: flags a new system module wired nowhere; ignores a wired one and a non-system file", () => {
  const orphaned = detectOrphanedModules([
    { file: "records_system.py", content: "class RecordsSystem:\n    def tick(self): ...", referencingFiles: ["records_system.py", "test_records.py"] },
    { file: "nutrition.py", content: "class NutritionSystem: ...", referencingFiles: ["nutrition.py", "sim.py"] },
    { file: "costs.py", content: "COSTS = {}", referencingFiles: ["costs.py"] }
  ], { isTestFile });
  assert.deepEqual(orphaned, [{ file: "records_system.py", symbol: "RecordsSystem" }], "only the unwired system module is flagged");
});
