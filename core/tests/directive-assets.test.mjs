// SPDX-License-Identifier: AGPL-3.0-or-later
// The directive prose — ~4.7k tokens across seventeen blocks, the single largest lever this engine has on model
// behaviour — now lives in core/prompts/directives/*.md instead of inside JS string arrays.
//
// Extraction is only safe if three things are checked rather than remembered:
//   1. the assets SHIP (a port that copies scripts/lib but not prompts/ produces an engine that cannot start),
//   2. the set the code asks for and the set on disk are the SAME set, in both directions, and
//   3. a missing asset FAILS LOUDLY — never "" — because a run that silently lost its methodology still reports
//      the methodology it did not follow, which is the exact silent degradation this engine exists to refuse.
// The last test is the one that keeps the extraction from unwinding: prose put back into a `*_DIRECTIVE`
// constant fails the suite.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DIRECTIVE_ASSETS, directivesDir, loadDirective } from "../scripts/lib/directive-assets.mjs";
import { interpolateTemplate } from "../scripts/lib/prompts.mjs";
import { methodologyDirective } from "../scripts/lib/methodology.mjs";
import { presentBuilders } from "../scripts/build-ports.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const LIB = path.join(ROOT, "core", "scripts", "lib");

test("the asset set and the code's expectations are the same set, in BOTH directions", () => {
  const onDisk = fs
    .readdirSync(directivesDir())
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""))
    .sort();
  const expected = Object.keys(DIRECTIVE_ASSETS).sort();
  // A name in the code with no file = a crash the first time an operator selects it.
  assert.deepEqual(expected.filter((n) => !onDisk.includes(n)), [], "declared but not shipped");
  // A file with no name in the code = prose nobody reads, drifting out of sync with the engine that ignores it.
  assert.deepEqual(onDisk.filter((n) => !expected.includes(n)), [], "shipped but unwired");
});

// The assets that are TEMPLATES on purpose: the engine interpolates {{VARS}} before the model sees them (the review-debate seats, v3.177.0).
const TEMPLATED = new Set(["retry-loop", "review-debate-critic", "review-debate-defender", "review-debate-judge", "task-refine"]);

test("every shipped directive is real prose, not an empty placeholder", () => {
  for (const name of Object.keys(DIRECTIVE_ASSETS)) {
    const text = loadDirective(name);
    assert.ok(text.length > 100, `${name}: ${text.length} chars — too short to be a directive`);
    assert.equal(text, text.trim(), `${name}: loader must hand back trimmed text`);
    assert.ok(!/\{\{[A-Z_]+\}\}/.test(text) || TEMPLATED.has(name), `${name}: unexpected unsubstituted placeholder`);
  }
});

test("a missing asset THROWS with an actionable message — it never degrades to an empty directive", () => {
  assert.throws(() => loadDirective("no-such-directive-xyz"), (err) => {
    assert.match(err.message, /Directive asset missing/);
    assert.match(err.message, /packaging error/);
    assert.match(err.message, /build:ports/, "the message must say how to fix it");
    return true;
  });
  // The failure mode this replaces: returning "" would leave the run reporting a methodology it never applied.
  assert.notEqual(
    (() => {
      try {
        return loadDirective("no-such-directive-xyz");
      } catch {
        return null;
      }
    })(),
    ""
  );
});

test("the templated directive substitutes exactly the placeholders the code supplies", () => {
  const raw = loadDirective("retry-loop");
  assert.match(raw, /\{\{NAME\}\}/);
  assert.match(raw, /\{\{LIMIT\}\}/);
  const filled = interpolateTemplate(raw, { NAME: "read_file", LIMIT: "3" });
  assert.match(filled, /`read_file` has failed with the SAME error 3 times/);
  assert.ok(!/\{\{/.test(filled), "no placeholder may survive substitution");
});

test("the methodology selector still returns the asset text for every mode", () => {
  for (const mode of ["tdd", "ddd", "bugfix", "reproduce", "measure", "optimize", "research"]) {
    const text = methodologyDirective(mode, { taskText: "", dualBackend: false });
    assert.equal(text, loadDirective(`methodology-${mode}`), `${mode}: selector and asset disagree`);
  }
  // The dual-backend clause is a one-sentence modifier of the block above it, so it stays in code — but it must
  // still be APPENDED to the asset, not replace it.
  const dual = methodologyDirective("tdd", { taskText: "", dualBackend: true });
  assert.ok(dual.startsWith(loadDirective("methodology-tdd")));
  assert.ok(dual.length > loadDirective("methodology-tdd").length);
});

test("every port archive ships the directives — an engine without them cannot start", () => {
  const builds = fs
    .readdirSync(path.join(ROOT, "ports"))
    .map((p) => path.join(ROOT, "ports", p, "scripts", "build-archive.mjs"))
    .filter((p) => fs.existsSync(p));
  // Every port in this checkout that bundles the engine as an archive (the others live on port/<name> branches).
  const archives = presentBuilders(ROOT).filter((b) => b.script.endsWith("build-archive.mjs"));
  assert.ok(builds.length >= 1 && builds.length === archives.length, "expected a build script per shipped port");
  for (const build of builds) {
    const text = fs.readFileSync(build, "utf8");
    assert.match(
      text,
      /copyDir\(path\.join\(CORE, "prompts"\)/,
      `${path.relative(ROOT, build)}: must copy core/prompts (the directives live under it)`
    );
  }
});

// --- the check that keeps prompt prose in assets --------------------------------------------------------------
test("no directive constant holds inline prose — the text lives in an asset", () => {
  const offenders = [];
  for (const file of fs.readdirSync(LIB).filter((f) => f.endsWith(".mjs"))) {
    const text = fs.readFileSync(path.join(LIB, file), "utf8");
    for (const m of text.matchAll(/^(?:export )?const ([A-Z][A-Z0-9_]*_DIRECTIVE) =([\s\S]{0,4000}?);\n/gm)) {
      const [, name, body] = m;
      if (body.includes("loadDirective(")) continue;
      // Measure the prose, not the code: how many characters sit inside string literals.
      const prose = (body.match(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g) ?? []).join("").length;
      if (prose > 300) offenders.push(`${file} :: ${name} (${prose} chars of inline prose)`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `move the text to core/prompts/directives/<name>.md and load it with loadDirective():\n  ${offenders.join("\n  ")}`
  );
});
