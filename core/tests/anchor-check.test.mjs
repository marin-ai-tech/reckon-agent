// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  extractReferencedPaths, extractReferencedPathsDetailed, expandBraceLists, BRACE_EXPANSION_LIMIT, briefAsksToCreate,
  missingAnchorDirective
} from "../scripts/lib/anchor-check.mjs";

// FEEDBACK DC5: a task that names a concrete file absent on disk made the agent fall to search_text and
// hallucinate the repo structure. Detect the named files so the agent is told they're absent.

test("extractReferencedPaths: picks concrete file references (with/without dirs, backticked)", () => {
  assert.deepEqual(
    extractReferencedPaths("прочитай корневой `CLAUDE.md` и companion-dashboard/README.md"),
    ["CLAUDE.md", "companion-dashboard/README.md"]
  );
  assert.deepEqual(extractReferencedPaths("update scripts/lib/gate.mjs and package.json").sort(), [
    "package.json",
    "scripts/lib/gate.mjs"
  ]);
  assert.deepEqual(extractReferencedPaths("strip the leading ./src/app.ts"), ["src/app.ts"]);
});

test("extractReferencedPaths: ignores prose, schemes, and non-file tokens (low false-positive)", () => {
  assert.deepEqual(extractReferencedPaths("read the dashboard and summarize what it does"), []);
  assert.deepEqual(extractReferencedPaths("import from node:assert/strict and node:test"), []);
  assert.deepEqual(extractReferencedPaths("see https://example.com/docs/readme.html for context"), [], "URLs are not disk paths");
});

// v3.173.0 (field, project A run 1): "11 referenced path(s) are not on disk" — eleven flags, eleven false.
// Six were the members of a `{a, b}` list the brief asked to CREATE under «новый», read as bare names; four were
// on disk (the by-name lookup skipped bare names); one was in the ЗАПРЕЩЕНО list. The brace list is one mention.
test("expandBraceLists: prefix/{a, b}, {a,b}/suffix, two groups in one line, no group", () => {
  assert.equal(expandBraceLists("plugins/x/{a.js, b.js}"), "plugins/x/a.js plugins/x/b.js");
  assert.equal(expandBraceLists("{proposal,design, specs}/spec.md"), "proposal/spec.md design/spec.md specs/spec.md");
  assert.equal(expandBraceLists("see src/{a.ts,b.ts} and docs/{x.md, y.md}"), "see src/a.ts src/b.ts and docs/x.md docs/y.md");
  assert.equal(expandBraceLists("no braces"), "no braces");
  assert.equal(expandBraceLists("an empty pair {} stays"), "an empty pair {} stays");
});

// A caller's brief carried its requirements as compact JSON: each object was read as a list, its neighbours as the
// prefix and suffix, and the run died with `Invalid string length` before its first step.
test("expandBraceLists: JSON stays as written, compact or nested, and a list beside or inside it still expands", () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ source: "spec.md", line: i, instruction: "text" }));
  const nested = { a: { b: [{ c: 1, d: { e: "x.md", f: [] } }, { c: 2, d: {} }] }, g: [[{ h: null, i: true }]] };
  for (const value of [rows, nested, [nested, nested, nested]]) {
    for (const json of [JSON.stringify(value), JSON.stringify(value, null, 1)]) assert.equal(expandBraceLists(json), json);
  }
  assert.equal(expandBraceLists("{line:1,text:2},{line:3,text:4}"), "{line:1,text:2},{line:3,text:4}", "unquoted keys");
  const json = JSON.stringify(rows);
  assert.equal(expandBraceLists(`${json} src/{a,b}.js`), `${json} src/a.js src/b.js`);
  assert.equal(expandBraceLists('[{"files":"src/{a,b}.js","n":1},{"n":2}]'), '[{"files":"src/a.js src/b.js","n":1},{"n":2}]');
  assert.deepEqual(extractReferencedPathsDetailed(json), [{ path: "spec.md", mention: "spec.md" }]);
});

test("expandBraceLists: products, nested lists and neighbours; the growth is bounded for any input", () => {
  assert.equal(expandBraceLists("{a,b}/{c,d}.js"), "a/c.js a/d.js b/c.js b/d.js");
  assert.equal(expandBraceLists("src/{a,{b,c}/d}.js"), "src/a.js src/b/d.js src/c/d.js");
  assert.equal(expandBraceLists("x/{a,b}.md,y/{c,d}.js"), "x/a.md x/b.md,y/c.js y/d.js", "a neighbour is not a suffix");
  const wide = `{${Array.from({ length: 3000 }, (_, i) => `m${i}`).join(",")}}`;
  const adjacent = "{a,b}".repeat(500);
  assert.equal(expandBraceLists(`${adjacent} src/{a,b}.js`), `${adjacent} src/a.js src/b.js`, "one that does not fit stays; the next still expands");
  for (const text of [adjacent, "{a,b}/".repeat(12), `${"{a,b}".repeat(10)} `.repeat(300), `${wide}/${wide}`,
    `${"p".repeat(5000)}${wide}`, `{${"{a,b}".repeat(500)}}`, "{".repeat(50_000), "{a,".repeat(20_000), "x".repeat(200_000), `{${"x".repeat(20_000_000)}`]) {
    const out = expandBraceLists(text);
    assert.ok(out.length <= text.length + BRACE_EXPANSION_LIMIT, `${text.slice(0, 20)}…: ${text.length} → ${out.length}`);
  }
});

test("extractReferencedPathsDetailed: a brace list is one path per member, all carrying the mention the brief wrote", () => {
  const rows = extractReferencedPathsDetailed("read src/api/{client.ts, types.ts} and new docs/{guide.md,faq.md}");
  assert.deepEqual(rows.map((r) => r.path), ["src/api/client.ts", "src/api/types.ts", "docs/guide.md", "docs/faq.md"]);
  assert.equal(rows[0].mention, "src/api/{client.ts, types.ts}");
  assert.equal(rows[3].mention, "docs/{guide.md,faq.md}");
  assert.equal(extractReferencedPathsDetailed("read CLAUDE.md")[0].mention, "CLAUDE.md", "a plain path is its own mention");
  // The string form stays what the DC5 tests pin, braces expanded.
  assert.deepEqual(extractReferencedPaths("read src/api/{client.ts, types.ts}"), ["src/api/client.ts", "src/api/types.ts"]);
});

test("briefAsksToCreate: `new` and the Russian create words excuse a mention; a brace group is one mention (the field's start list)", () => {
  const brief = "Стартовый список файлов (вероятно неполный, не граница scope): новый plugins/review-assistant/{fieldtrial-plugin.json, index.js, runner.js, judge.js, tab.js, checklist.json}, packages/server/src/repo.ts (evidence).";
  const rows = extractReferencedPathsDetailed(brief);
  const members = rows.filter((r) => r.path.startsWith("plugins/review-assistant/"));
  assert.equal(members.length, 6);
  for (const r of members) assert.equal(briefAsksToCreate(brief, r.mention), true, `${r.path} is asked for under «новый»`);
  const repo = rows.find((r) => r.path === "packages/server/src/repo.ts");
  assert.equal(briefAsksToCreate(brief, repo.mention), false, "repo.ts is named as an input, not under a create word");
  assert.equal(briefAsksToCreate("new docs/{guide.md,faq.md} explain the API", "docs/{guide.md,faq.md}"), true);
  assert.equal(briefAsksToCreate("создай отчёт report.md по итогам", "report.md"), true);
  assert.equal(briefAsksToCreate("добавь файл notes.md с выводами", "notes.md"), true);
  assert.equal(briefAsksToCreate("read the root CLAUDE.md first", "CLAUDE.md"), false);
  assert.equal(briefAsksToCreate("прочитай CLAUDE.md и следуй ему", "CLAUDE.md"), false);
});

test("missingAnchorDirective: names the missing paths and stays write-safe", () => {
  const d = missingAnchorDirective(["CLAUDE.md", "foo/bar.js"]);
  assert.match(d, /`CLAUDE\.md`, `foo\/bar\.js`/);
  assert.match(d, /do NOT invent their contents or reconstruct the surrounding directory structure/);
  assert.match(d, /If the task is to CREATE such a file, ignore this note/);
});
