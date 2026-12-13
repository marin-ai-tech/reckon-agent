// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM waku-agent (`evals/helpers.py`): its test factory pins feature flags off so a test "describes its own
// world", on the stated principle that "a test that reads the developer's machine is not deterministic".
//
// OUR DEFECT, found through that lens (v3.36.1): the live e2e suites were armed by the PRESENCE OF A KEY, and
// `npm test` globs `core/tests/*.test.mjs` — which matches the e2e files. So on any machine with `RECKON_API_KEY`
// configured (every real user of the plugin, and the maintainer) the default gate silently became a live, billable,
// minutes-long run against the DeepSeek API, whose assertions depend on a model's output. It flaked exactly that way
// once mid-campaign: `e2e-workflow.test.mjs` failed on a structured-JSON assertion and passed on the re-run.
// Meanwhile CONTRIBUTING.md promised these were "excluded from the default gate".
//
// The category is "the default gate must be hermetic BY CONSTRUCTION, not by remembering a flag". These tests pin it
// from both ends: the arming predicate, and the promise the docs make about it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { e2eSkip } from "./e2e-helpers.mjs";
import { HEAVY, plan } from "../scripts/run-suite.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("e2eSkip: a KEY alone never arms the live suite — opting in is explicit", () => {
  // The exact shape of the defect: a developer with a working key ran `npm test` and got a live, paid run.
  const withKeyOnly = e2eSkip({ RECKON_API_KEY: "sk-real-key" });
  assert.equal(withKeyOnly.skip, true, "a configured key must NOT arm live tests");
  assert.match(withKeyOnly.reason, /opt-in/i);
  assert.match(withKeyOnly.reason, /RECKON_E2E=1/, "the reason has to say how to run them on purpose");

  // Nothing at all: still skipped, same opt-in reason.
  assert.equal(e2eSkip({}).skip, true);

  // Armed but unusable: a DISTINCT reason, so "you forgot the flag" and "you forgot the key" are not confused.
  const armedNoKey = e2eSkip({ RECKON_E2E: "1" });
  assert.equal(armedNoKey.skip, true);
  assert.match(armedNoKey.reason, /RECKON_API_KEY/);

  // Deliberately armed WITH a key: the only combination that runs.
  assert.deepEqual(e2eSkip({ RECKON_E2E: "1", RECKON_API_KEY: "sk-real-key" }), { skip: false });
  for (const on of ["true", "on", "yes", "1", " 1 ", "TRUE"]) {
    assert.equal(e2eSkip({ RECKON_E2E: on, RECKON_API_KEY: "k" }).skip, false, `${JSON.stringify(on)} arms it`);
  }
  // The old opt-out still reads as off, and so does any other value.
  for (const off of ["0", "false", "off", "", "no", "maybe"]) {
    assert.equal(e2eSkip({ RECKON_E2E: off, RECKON_API_KEY: "k" }).skip, true, `${JSON.stringify(off)} stays off`);
  }
});

test("the default gate is hermetic: `npm test` matches the e2e files, so their skip is what protects it", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const gate = String(pkg.scripts?.test ?? "");
  // v3.187.0 (chat-polish, TEST-1): `npm test` is now the canonical scheduler `node core/scripts/run-suite.mjs`, which
  // replaces the shell glob by discovering every core/tests/*.test.mjs itself. The guarantee is unchanged and is pinned
  // on the real scheduler inventory instead of a command string: every test file - the opt-in live e2e files included -
  // is scheduled exactly once, and those files' own off-by-default guard is what keeps the gate hermetic.
  assert.equal(gate, "node core/scripts/run-suite.mjs", "the gate is the canonical scheduler over every test file");
  const testsDir = path.join(ROOT, "core", "tests");
  const all = fs.readdirSync(testsDir).filter((f) => f.endsWith(".test.mjs")).map((f) => `core/tests/${f}`).sort();
  const p = plan(testsDir);
  assert.deepEqual([...p.parallel, ...p.heavy].sort(), all, "the scheduler's inventory is every test file");
  assert.equal(new Set([...p.parallel, ...p.heavy]).size, all.length, "each scheduled once");
  const listed = spawnSync(process.execPath, [path.join(ROOT, "core", "scripts", "run-suite.mjs"), "--list"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(listed.status, 0, listed.stderr);
  const listedFiles = listed.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.replace(/^(parallel|heavy) /, ""));
  assert.deepEqual([...listedFiles].sort(), all, "the real `--list` child schedules the same inventory");
  for (const file of ["e2e.test.mjs", "e2e-workflow.test.mjs"]) {
    assert.ok(HEAVY.includes(file) && p.heavy.includes(`core/tests/${file}`), `${file} is scheduled by the canonical gate`);
    const src = fs.readFileSync(path.join(testsDir, file), "utf8");
    assert.match(src, /const \{ skip, reason \} = e2eSkip\(\);/, `${file} still takes its skip from e2eSkip()`);
    assert.match(src, /\{ skip, timeout: TEST_TIMEOUT_MS \}/, `${file}'s live test is still guarded by that skip`);
  }
  assert.equal(e2eSkip({ RECKON_API_KEY: "sk-real-key" }).skip, true, "and that guard is still off by default");
  // Since the glob DOES match e2e*.test.mjs, hermeticity rests entirely on the predicate above. If someone ever
  // narrows the glob instead, this test should be updated deliberately — not silently satisfied by both paths.
  for (const file of ["e2e.test.mjs", "e2e-workflow.test.mjs"]) {
    assert.ok(fs.existsSync(path.join(ROOT, "core", "tests", file)), `${file} exists and is matched by the gate glob`);
  }
  // The live suites must be reachable ON PURPOSE, through a runner that arms them itself (portable: no POSIX-only
  // `VAR=1 cmd` prefix, no cross-env dependency in a zero-dependency project).
  assert.match(String(pkg.scripts?.["test:e2e"] ?? ""), /run-e2e\.mjs/);
  assert.match(String(pkg.scripts?.["test:e2e:workflow"] ?? ""), /run-e2e\.mjs workflow/);
  const runner = fs.readFileSync(path.join(ROOT, "core", "scripts", "run-e2e.mjs"), "utf8");
  assert.match(runner, /RECKON_E2E: "1"/, "the runner is what arms them");
});

test("the docs describe the gate that exists (the false promise was half the defect)", () => {
  const contributing = fs.readFileSync(path.join(ROOT, "CONTRIBUTING.md"), "utf8");
  assert.match(contributing, /RECKON_E2E=1/, "CONTRIBUTING must name the opt-in flag, not just claim exclusion");
  assert.doesNotMatch(
    contributing,
    /needs a `RECKON_API_KEY`; it is optional and excluded from the default gate/,
    "the old wording said the key made them optional — which was exactly backwards"
  );
});
