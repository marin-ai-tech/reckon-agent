// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  buildProjectMap,
  renderProjectMapPreamble,
  shouldBuildProjectMap,
  codegraphPresent,
  findMonolithFiles,
  buildCodegraphMonolithPreamble,
} from "../scripts/lib/projectmap.mjs";
import { withTempWorkspace } from "./helpers.mjs";

// COGNITIVE-ARCH Part 1: a built-in symbol/file index in the prefix so the agent locates edits without paging
// whole files. Advisory fallback; skipped by default when CodeGraph already serves it.

test("buildProjectMap: extracts top-level JS + Python symbols with line numbers; ignores nested/ignored", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(
      path.join(cwd, "a.mjs"),
      [
        "import x from 'y';",
        "export function alpha() {",
        "  function nestedHidden() {}", // indented -> not a top-level symbol
        "}",
        "const beta = () => 1;",
        "export class Gamma {",
        "  method() {}", // method -> skipped
        "}",
      ].join("\n"),
      "utf8"
    );
    fs.mkdirSync(path.join(cwd, "pkg"), { recursive: true });
    fs.writeFileSync(
      path.join(cwd, "pkg", "svc.py"),
      ["class Service:", "    def helper(self):", "        pass", "def top_level():", "    return 1"].join("\n"),
      "utf8"
    );
    // ignored dirs must not appear
    fs.mkdirSync(path.join(cwd, "node_modules", "dep"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "node_modules", "dep", "index.js"), "function shouldNotAppear() {}", "utf8");

    const map = buildProjectMap(cwd);
    const byPath = Object.fromEntries(map.files.map((f) => [f.path, f.symbols]));

    assert.ok(byPath["a.mjs"], "a.mjs indexed");
    const aNames = byPath["a.mjs"].map((s) => `${s.name}:${s.kind}:${s.line}`);
    assert.deepEqual(aNames, ["alpha:fn:2", "beta:const:5", "Gamma:class:6"]);

    const pyNames = byPath["pkg/svc.py"].map((s) => `${s.name}:${s.kind}:${s.line}`);
    assert.deepEqual(pyNames, ["Service:class:1", "top_level:def:4"]);

    assert.ok(!byPath["node_modules/dep/index.js"], "node_modules ignored");
    assert.ok(map.files.every((f) => !f.path.includes("nestedHidden")));
  });
});

test("buildProjectMap: caps symbols per file and reports the overflow", () => {
  return withTempWorkspace((cwd) => {
    const lines = [];
    for (let i = 0; i < 10; i += 1) lines.push(`function f${i}() {}`);
    fs.writeFileSync(path.join(cwd, "big.mjs"), lines.join("\n"), "utf8");
    const map = buildProjectMap(cwd, { perFileCap: 3 });
    const f = map.files.find((x) => x.path === "big.mjs");
    assert.equal(f.symbols.length, 3);
    assert.equal(f.extra, 7);
  });
});

test("renderProjectMapPreamble: header + name:line, classes marked, richest file first, char-capped", () => {
  const map = {
    files: [
      { path: "small.mjs", symbols: [{ name: "only", kind: "fn", line: 3 }], extra: 0 },
      {
        path: "core.mjs",
        symbols: [
          { name: "Engine", kind: "class", line: 10 },
          { name: "run", kind: "fn", line: 40 },
        ],
        extra: 2,
      },
    ],
    truncated: false,
  };
  const text = renderProjectMapPreamble(map);
  assert.match(text, /Project map/);
  // richest file first
  assert.ok(text.indexOf("core.mjs") < text.indexOf("small.mjs"));
  assert.match(text, /\*Engine:10/); // class marker
  assert.match(text, /run:40/);
  assert.match(text, /\+2 more/);

  // char cap forces truncation note
  const many = { files: [], truncated: false };
  for (let i = 0; i < 400; i += 1) {
    many.files.push({ path: `file${i}.mjs`, symbols: [{ name: `sym${i}`, kind: "fn", line: 1 }], extra: 0 });
  }
  const capped = renderProjectMapPreamble(many, { maxChars: 500 });
  assert.ok(capped.length <= 600);
  assert.match(capped, /map truncated —/);

  assert.equal(renderProjectMapPreamble({ files: [], truncated: false }), "");
});

test("shouldBuildProjectMap: auto = only without CodeGraph; explicit on/off override", () => {
  // auto (unset): fallback only when CodeGraph absent
  assert.equal(shouldBuildProjectMap({ env: {}, hasCodegraph: false }), true);
  assert.equal(shouldBuildProjectMap({ env: {}, hasCodegraph: true }), false);
  // explicit off
  assert.equal(shouldBuildProjectMap({ env: { RECKON_PROJECT_MAP: "0" }, hasCodegraph: false }), false);
  assert.equal(shouldBuildProjectMap({ env: { RECKON_PROJECT_MAP: "off" }, hasCodegraph: false }), false);
  // explicit on even with CodeGraph
  assert.equal(shouldBuildProjectMap({ env: { RECKON_PROJECT_MAP: "1" }, hasCodegraph: true }), true);
  assert.equal(shouldBuildProjectMap({ env: { RECKON_PROJECT_MAP: "force" }, hasCodegraph: true }), true);
});

test("codegraphPresent: detects the .codegraph index dir", () => {
  return withTempWorkspace((cwd) => {
    assert.equal(codegraphPresent(cwd), false);
    fs.mkdirSync(path.join(cwd, ".codegraph"), { recursive: true });
    assert.equal(codegraphPresent(cwd), true);
  });
});

// FEEDBACK (tester M15/M18): codegraph present → built-in map skipped → still page big files. findMonolithFiles +
// preamble point the agent at code_search/code_recall for exactly the repo's large files.
test("findMonolithFiles: returns only large code files, biggest first, honoring minLines + ignore dirs", () => {
  return withTempWorkspace((cwd) => {
    const bigLines = 900;
    const midLines = 850;
    fs.writeFileSync(path.join(cwd, "big.mjs"), "x;\n".repeat(bigLines), "utf8"); // >=800 lines, >minBytes
    fs.writeFileSync(path.join(cwd, "mid.mjs"), "y;\n".repeat(midLines), "utf8");
    fs.writeFileSync(path.join(cwd, "small.mjs"), "z;\n".repeat(20), "utf8"); // below threshold
    fs.writeFileSync(path.join(cwd, "notes.txt"), "a\n".repeat(2000), "utf8"); // not code
    // ignored dir must not surface even if huge
    fs.mkdirSync(path.join(cwd, "node_modules", "dep"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "node_modules", "dep", "huge.js"), "q;\n".repeat(5000), "utf8");

    const monos = findMonolithFiles(cwd);
    const paths = monos.map((m) => m.path);
    assert.deepEqual(paths, ["big.mjs", "mid.mjs"], "only >=800-line code files, biggest first");
    assert.ok(monos[0].lines >= monos[1].lines, "sorted descending by lines");
    assert.ok(!paths.some((p) => p.includes("node_modules")), "ignored dirs excluded");
    assert.ok(!paths.some((p) => p.endsWith(".txt")), "non-code excluded");
  });
});

test("findMonolithFiles: honors max cap", () => {
  return withTempWorkspace((cwd) => {
    for (let i = 0; i < 5; i += 1) {
      fs.writeFileSync(path.join(cwd, `f${i}.mjs`), "x;\n".repeat(801 + i), "utf8");
    }
    const monos = findMonolithFiles(cwd, { max: 2 });
    assert.equal(monos.length, 2);
  });
});

test("buildCodegraphMonolithPreamble: directive lists files; empty when none", () => {
  assert.equal(buildCodegraphMonolithPreamble([]), "");
  assert.equal(buildCodegraphMonolithPreamble(undefined), "");
  const text = buildCodegraphMonolithPreamble([
    { path: "scripts/lib/agent.mjs", lines: 5400 },
    { path: "scripts/reckon-companion.mjs", lines: 3700 },
  ]);
  assert.match(text, /code_search/);
  assert.match(text, /code_recall/);
  assert.match(text, /Do NOT read these large files whole/);
  assert.match(text, /agent\.mjs.*~5400/);
  assert.match(text, /reckon-companion\.mjs.*~3700/);
});
