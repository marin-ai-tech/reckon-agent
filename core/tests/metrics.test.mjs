// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { computeProjectMetrics, loadMetrics, saveMetrics, compareMetrics, renderMetricsPreamble, metricsEnabled } from "../scripts/lib/metrics.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// FEEDBACK ET: a stored baseline of project metrics (sizes + per-backend test counts) with a human-edited
// qualitative notes section, so the agent is told the state and asked not to worsen it.

const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

test("computeProjectMetrics: counts code files, LOC, the largest file, and per-backend tests", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "small.js"), lines(10), "utf8");
    fs.writeFileSync(path.join(cwd, "big.mjs"), lines(300), "utf8");
    fs.writeFileSync(path.join(cwd, "app.test.js"), "test('a', () => {});\nit('b', () => {});\n", "utf8");
    fs.mkdirSync(path.join(cwd, "server-py"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "server-py", "test_world.py"), "def test_x(self):\n    pass\ndef test_y(self):\n    pass\n", "utf8");
    // ignored dirs / non-code files don't count
    fs.mkdirSync(path.join(cwd, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "node_modules", "pkg", "huge.js"), lines(9999), "utf8");
    fs.writeFileSync(path.join(cwd, "README.md"), lines(500), "utf8");

    const m = computeProjectMetrics(cwd);
    assert.equal(m.files, 4, "small.js, big.mjs, app.test.js, test_world.py — not node_modules, not README");
    assert.equal(m.maxFile.path, "big.mjs");
    assert.equal(m.maxFile.lines, 300);
    assert.equal(m.tests.js, 2, "test + it");
    assert.equal(m.tests.py, 2, "two def test_");
  });
});

test("compareMetrics: flags largest-file growth and test-count drops, not plain LOC growth", () => {
  const before = { files: 10, loc: 1000, maxFile: { path: "a.js", lines: 200 }, tests: { js: 20, py: 15 } };
  // grew the largest file + dropped a python test, but added LOC (fine)
  const after = { files: 11, loc: 1400, maxFile: { path: "a.js", lines: 260 }, tests: { js: 22, py: 14 } };
  const regressions = compareMetrics(before, after);
  assert.equal(regressions.length, 2);
  assert.match(regressions.join("\n"), /largest file grew 200 → 260/);
  assert.match(regressions.join("\n"), /Python test count dropped 15 → 14/);
  // no regression when everything held or improved
  assert.deepEqual(compareMetrics(before, { ...before, loc: 2000, tests: { js: 25, py: 20 } }), []);
  assert.deepEqual(compareMetrics(null, after), []);
});

test("saveMetrics/loadMetrics: roundtrip and PRESERVE the human-edited notes", () => {
  return withTempWorkspace((cwd) => {
    saveMetrics(cwd, { files: 3, loc: 100, maxFile: { path: "a.js", lines: 50 }, tests: { js: 1, py: 0 } });
    // operator edits the qualitative notes
    const file = path.join(cwd, ".reckon", "metrics.json");
    const obj = JSON.parse(fs.readFileSync(file, "utf8"));
    obj.notes = ["keep systems decoupled", "no global mutable state"];
    fs.writeFileSync(file, JSON.stringify(obj), "utf8");
    // a later run saves fresh metrics — the notes must survive
    saveMetrics(cwd, { files: 4, loc: 140, maxFile: { path: "b.js", lines: 60 }, tests: { js: 2, py: 0 } });
    const reloaded = loadMetrics(cwd);
    assert.equal(reloaded.files, 4);
    assert.deepEqual(reloaded.notes, ["keep systems decoupled", "no global mutable state"]);
  });
});

test("renderMetricsPreamble: states the metrics + the don't-worsen rule + qualitative notes", () => {
  const text = renderMetricsPreamble(
    { files: 12, loc: 3000, maxFile: { path: "systems.mjs", lines: 3120 }, tests: { js: 200, py: 225 } },
    ["keep systems decoupled"]
  );
  assert.match(text, /do NOT worsen/);
  assert.match(text, /systems\.mjs \(3120 lines\)/);
  assert.match(text, /Node 200 · Python 225/);
  assert.match(text, /keep systems decoupled/);
});

test("metricsEnabled: on by default, off with RECKON_METRICS=0", () => {
  assert.equal(metricsEnabled({}), true);
  assert.equal(metricsEnabled({ RECKON_METRICS: "0" }), false);
  assert.equal(metricsEnabled({ RECKON_METRICS: "off" }), false);
  assert.equal(metricsEnabled({ RECKON_METRICS: "1" }), true);
});
