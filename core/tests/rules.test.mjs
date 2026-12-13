// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { loadProjectRules, defaultAntiPatternRulesMarkdown, ensureProjectRules, rulesTextFor, renderRulesPreamble } from "../scripts/lib/rules.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// FEEDBACK ET: a `.reckon/rules/` folder of conventions + anti-patterns, with a task-aware starter written
// when the project has none.

test("defaultAntiPatternRulesMarkdown: always carries the don't-worsen anti-patterns; dual-backend is task-aware", () => {
  const base = defaultAntiPatternRulesMarkdown("add a counter");
  assert.match(base, /Don't make the codebase worse/);
  assert.match(base, /cohesive module\/file/);
  // clean-code principles are baked in (condensed from Clean Code)
  assert.match(base, /\bDRY\b/);
  assert.match(base, /\bKISS\b/);
  assert.match(base, /\bYAGNI\b/);
  assert.match(base, /functions \*\*small\*\*/);
  assert.match(base, /F\.I\.R\.S\.T\./);
  assert.match(base, /Never comment out code/);
  // FEEDBACK FA2 + proposal #4: node:test idiom + don't-silently-guess
  assert.match(base, /node:test/);
  assert.match(base, /unspecified — don't silently guess/);
  assert.match(base, /record it in your final summary under `Assumptions:`/);
  // tester frontier C#2 (Live-SWE tool self-build) — automate bulk/repetitive work with a throwaway script
  assert.match(base, /Automate repetitive work with a throwaway script/);
  assert.match(base, /write a SHORT throwaway script/);
  assert.match(base, /delete the scratch script before finishing/);
  assert.doesNotMatch(base, /Multi-backend parity/, "single-backend task has no parity section");
  const dual = defaultAntiPatternRulesMarkdown("mirror the system in the Node and Python (.py) backends");
  assert.match(dual, /Multi-backend parity/);
});

test("loadProjectRules: reads every .md from .reckon/rules, sorted; null when absent", () => {
  return withTempWorkspace((cwd) => {
    assert.equal(loadProjectRules(cwd), null, "no folder -> null");
    const dir = path.join(cwd, ".reckon", "rules");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "b.md"), "Second rule.", "utf8");
    fs.writeFileSync(path.join(dir, "a.md"), "First rule.", "utf8");
    fs.writeFileSync(path.join(dir, "ignore.txt"), "not markdown", "utf8");
    const rules = loadProjectRules(cwd);
    assert.deepEqual(rules.files, ["a.md", "b.md"]);
    assert.equal(rules.text, "First rule.\n\nSecond rule.");
  });
});

test("ensureProjectRules: writes the starter on a write task when absent; not on read-only", () => {
  return withTempWorkspace((cwd) => {
    // read-only: must NOT scaffold files into the repo
    assert.equal(ensureProjectRules(cwd, "task", { write: false }), null);
    assert.ok(!fs.existsSync(path.join(cwd, ".reckon", "rules", "anti-patterns.md")));
    // write: creates the starter
    const created = ensureProjectRules(cwd, "task", { write: true });
    assert.ok(created?.text);
    assert.ok(fs.existsSync(path.join(cwd, ".reckon", "rules", "anti-patterns.md")));
    // an existing folder is reused verbatim, never overwritten
    fs.writeFileSync(path.join(cwd, ".reckon", "rules", "anti-patterns.md"), "MY CUSTOM RULES", "utf8");
    assert.equal(ensureProjectRules(cwd, "task", { write: true }).text, "MY CUSTOM RULES");
  });
});

test("rulesTextFor: project rules win; falls back to the ephemeral default without writing on read-only", () => {
  return withTempWorkspace((cwd) => {
    const def = rulesTextFor(cwd, "add a counter", { write: false });
    assert.match(def, /Don't make the codebase worse/);
    assert.ok(!fs.existsSync(path.join(cwd, ".reckon", "rules")), "read-only fallback writes nothing");
  });
});

test("renderRulesPreamble: prefixes a header and caps the size", () => {
  assert.equal(renderRulesPreamble(""), "");
  assert.match(renderRulesPreamble("be cohesive"), /^Project rules \(.reckon\/rules\/\)/);
  const big = "x".repeat(20000);
  assert.ok(renderRulesPreamble(big).includes("(rules truncated)"));
});
