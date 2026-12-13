// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA v3.6.5 B4): the agent orphaned its own strongest test by mirroring Python's filename
// prefix onto a Node test (`test_powernet_solar.mjs` among `*.test.mjs` siblings) — never collected
// by the gate glob. This scanner catches the CAUSE (the mutation-check already catches the symptom).
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  testNamingStyle,
  suggestTestRename,
  detectOrphanedTests,
  detectOrphanedTestsFs
} from "../scripts/lib/test-collection-scan.mjs";
import { deriveLessonsFromRun } from "../scripts/lib/project-memory.mjs";
import { withTempWorkspace } from "./helpers.mjs";

test("testNamingStyle: classifies both ecosystems' conventions; non-tests are null", () => {
  assert.deepEqual(testNamingStyle("powernet_solar.test.mjs"), { eco: "js", style: "suffix" });
  assert.deepEqual(testNamingStyle("test_powernet_solar.mjs"), { eco: "js", style: "prefix" });
  assert.deepEqual(testNamingStyle("test_powernet.py"), { eco: "py", style: "prefix" });
  assert.deepEqual(testNamingStyle("powernet_test.py"), { eco: "py", style: "suffix" });
  assert.equal(testNamingStyle("systems.mjs"), null);
  assert.equal(testNamingStyle("contest.py"), null, "'contest' is not a _test suffix");
});

test("suggestTestRename: converts to each ecosystem's canonical style", () => {
  assert.equal(suggestTestRename("test_powernet_solar.mjs"), "powernet_solar.test.mjs");
  assert.equal(suggestTestRename("powernet_test.py"), "test_powernet.py");
});

test("the literal B4 case: test_*.mjs among *.test.mjs siblings is flagged with the rename", () => {
  const siblings = { server: ["systems.mjs", "powernet_solar.test.mjs", "access.test.mjs"] };
  const findings = detectOrphanedTests(["server/test_powernet_solar.mjs"], (dir) => siblings[dir] ?? []);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].expected, "server/powernet_solar.test.mjs");
  assert.equal(findings[0].siblingStyle, "suffix");
  assert.match(findings[0].siblingExample, /\.test\.mjs$/);
});

test("precision: conforming names, no same-eco siblings, and non-test files produce no findings", () => {
  const siblings = {
    server: ["a.test.mjs"],
    "server-py": ["test_a.py"],
    fresh: ["util.mjs"]
  };
  const list = (dir) => siblings[dir] ?? [];
  assert.deepEqual(detectOrphanedTests(["server/b.test.mjs"], list), [], "conforming JS name");
  assert.deepEqual(detectOrphanedTests(["server-py/test_b.py"], list), [], "conforming PY name");
  assert.deepEqual(detectOrphanedTests(["fresh/test_b.mjs"], list), [], "no sibling tests -> no inference");
  assert.deepEqual(detectOrphanedTests(["server/systems.mjs"], list), [], "not a test file");
  // This run's own files don't vote: two created files can't validate each other.
  assert.equal(
    detectOrphanedTests(["server/test_x.mjs", "server/test_y.mjs"], (d) =>
      d === "server" ? ["a.test.mjs", "test_x.mjs", "test_y.mjs"] : []
    ).length,
    2
  );
});

test("py inverse: x_test.py among test_*.py siblings is flagged", () => {
  const findings = detectOrphanedTests(["server-py/powernet_test.py"], () => ["test_access.py", "test_events.py"]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].expected, "server-py/test_powernet.py");
});

test("fs wrapper reads real sibling files", () => {
  return withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, "server"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "server", "access.test.mjs"), "// t\n", "utf8");
    fs.writeFileSync(path.join(cwd, "server", "test_solar.mjs"), "// orphan\n", "utf8");
    const findings = detectOrphanedTestsFs(cwd, ["server/test_solar.mjs"]);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].expected, "server/solar.test.mjs");
  });
});

test("lessons: an orphaned test becomes a per-workspace lesson", () => {
  const lessons = deriveLessonsFromRun({ orphanedTests: [{ file: "server/test_x.mjs" }] });
  assert.ok(lessons.some((l) => /discovery convention/.test(l.text) && l.tags.includes("orphan")));
});

// FEEDBACK (QA v3.6.6 B5 — "shipped ≠ validated"): the two validation gaps the report named, closed
// in the shipped battery itself: the conforming-no-siblings edge case, and the footer advisory render.
test("edge case (B5 ask): a correctly-named test with NO sibling tests yet stays silent", () => {
  assert.deepEqual(detectOrphanedTests(["server/x.test.mjs"], () => ["util.mjs"]), []);
  assert.deepEqual(detectOrphanedTests(["server-py/test_x.py"], () => []), []);
});

test("footer advisory: meta.orphanedTests renders the ORPHANED warning with the rename", async () => {
  const { buildTaskFooter } = await import("../scripts/lib/render.mjs");
  const footer = buildTaskFooter({
    orphanedTests: [
      { file: "server/test_powernet_solar.mjs", expected: "server/powernet_solar.test.mjs", siblingStyle: "suffix", siblingExample: "access.test.mjs" }
    ]
  }).join("\n");
  assert.match(footer, /ORPHANED test file\(s\)/);
  assert.match(footer, /server\/test_powernet_solar\.mjs .*rename to server\/powernet_solar\.test\.mjs/);
  assert.match(footer, /do not mirror the OTHER backend's filename prefix/);
  assert.doesNotMatch(buildTaskFooter({ orphanedTests: [] }).join("\n"), /ORPHANED/);
});
