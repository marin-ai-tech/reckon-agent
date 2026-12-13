// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.57.0 — the gate inference met a project shape it had never been checked against (Modular's Mojo repository,
// which builds and tests through Bazel). Two things came out of looking:
//
//   (a) FIVE conventional shapes were simply missing — Make, Elixir, Swift, Composer, .NET. Since v3.56.0 that is
//       not only "the advice does not print": the post-run check does not RUN, so a project that could have been
//       proved stays unproven.
//   (b) A THIRD STATE was missing, and Bazel is what forces it. Telling a repository full of BUILD files "no
//       gateable project here" is false. Inventing `bazel test //...` for it would be worse — v3.56.0 RUNS what
//       this returns, and that command can build the world. Recognised-but-undecided is the honest answer, and
//       `command: null` is the mechanism that keeps the auto-verify from firing on it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { inferGateCommand, gatelessAdvice } from "../scripts/lib/gate-infer.mjs";
import { shouldAutoVerify } from "../scripts/lib/auto-verify.mjs";
import { resolveGateChain } from "../scripts/lib/gate.mjs";

function workspace(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-gate-infer-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  return dir;
}

// ── (a) the conventional shapes that were missing ─────────────────────────────────────────────────

test("the five missing ecosystems each resolve to their conventional command", () => {
  const cases = [
    [{ "mix.exs": "defmodule X do end" }, "mix test", /mix\.exs/],
    [{ "Package.swift": "// swift-tools-version:5.9" }, "swift test", /Package\.swift/],
    [{ "App.csproj": "<Project/>" }, "dotnet test", /\.NET project\/solution file/],
    [{ "x.sln": "Microsoft Visual Studio Solution File" }, "dotnet test", /\.NET project\/solution file/],
    [{ "composer.json": JSON.stringify({ scripts: { test: "phpunit" } }) }, "composer test", /composer\.json/],
    [{ Makefile: "all:\n\tcc x.c\n\ntest:\n\t./run\n" }, "make test", /Makefile.*declares a `test` target/]
  ];
  for (const [files, command, why] of cases) {
    const inferred = inferGateCommand(workspace(files));
    assert.equal(inferred?.command, command, JSON.stringify(files).slice(0, 40));
    assert.match(inferred.why, why, "an inferred command the operator cannot audit is worse than none");
  }
});

test("a Makefile with NO test target infers nothing — the npm-stub lesson, applied", () => {
  // A Makefile on its own is a build helper. `make test` inferred from its mere existence would be a gate that is
  // red on every run forever, which is exactly the failure the npm placeholder taught us to check for.
  assert.equal(inferGateCommand(workspace({ Makefile: "all:\n\tcc x.c\n\nclean:\n\trm -f a.out\n" })), null);
  // A variable assignment named `test` is not a target either.
  assert.equal(inferGateCommand(workspace({ Makefile: "test := no\nall:\n\tcc x.c\n" })), null);
  // The other spellings count.
  assert.equal(inferGateCommand(workspace({ GNUmakefile: "test:\n\t./run\n" }))?.command, "make test");
});

test("the new shapes sit BEHIND the established seven — no precedence moved", () => {
  // A Rust project with a convenience Makefile still resolves to cargo, and a Node project with one still
  // resolves to npm. Adding shapes must not re-answer projects that already had an answer.
  assert.equal(inferGateCommand(workspace({ "Cargo.toml": "[package]", Makefile: "test:\n\t./x\n" }))?.command, "cargo test");
  assert.equal(
    inferGateCommand(workspace({ "package.json": JSON.stringify({ scripts: { test: "vitest" } }), Makefile: "test:\n\t./x\n" }))?.command,
    "npm test"
  );
});

// ── (b) recognised, and deliberately not decided ──────────────────────────────────────────────────

test("a Bazel workspace is RECOGNISED and its command is refused, not guessed", () => {
  const inferred = inferGateCommand(workspace({ "MODULE.bazel": 'module(name="x")', BUILD: "filegroup()" }));
  assert.equal(inferred.command, null, "command: null is what stops the post-run check from running it");
  assert.match(inferred.why, /a Bazel workspace/);
  assert.match(inferred.undecidable, /needs a target pattern/);
  assert.match(inferred.undecidable, /can build the world/);
  assert.match(inferred.undecidable, /--until "bazel test \/\/your\/target\/\.\.\."/);
  // The wrapper the repo actually ships is named, because that is the command the operator would type.
  const wrapped = inferGateCommand(workspace({ "WORKSPACE": "", bazelw: "#!/bin/sh", BUILD: "filegroup()" }));
  assert.match(wrapped.undecidable, /ships a `\.\/bazelw` wrapper/);
  assert.match(wrapped.undecidable, /--until "\.\/bazelw test/);
  // BUILD files alone are enough — a modern Bazel repo may have no WORKSPACE at all.
  assert.match(inferGateCommand(workspace({ "BUILD.bazel": "filegroup()" }))?.why, /a Bazel workspace/);
});

test("CMake is the same shape: ctest needs a build directory that may not exist", () => {
  const inferred = inferGateCommand(workspace({ "CMakeLists.txt": "project(x)" }));
  assert.equal(inferred.command, null);
  assert.match(inferred.undecidable, /CONFIGURED build directory/);
  assert.match(inferred.undecidable, /ctest --test-dir build/);
});

test("a RUNNABLE answer anywhere beats a recognised-but-undecided root", () => {
  // A monorepo with Bazel at the top and one gateable package inside is better served by the package: a command
  // that can actually run is worth more than a correct refusal.
  const monorepo = workspace({
    "MODULE.bazel": 'module(name="x")',
    "svc/package.json": JSON.stringify({ scripts: { test: "vitest" } })
  });
  assert.equal(inferGateCommand(monorepo)?.command, "cd svc && npm test");
  // With TWO gateable packages there is no single runnable answer, so the Bazel root is what to say.
  const ambiguous = workspace({
    "MODULE.bazel": 'module(name="x")',
    "a/package.json": JSON.stringify({ scripts: { test: "vitest" } }),
    "b/package.json": JSON.stringify({ scripts: { test: "jest" } })
  });
  const inferred = inferGateCommand(ambiguous);
  assert.equal(inferred.command, null);
  assert.match(inferred.why, /a Bazel workspace/);
  // And a shape found only in a subdirectory is still named rather than swallowed.
  assert.match(inferGateCommand(workspace({ "sub/CMakeLists.txt": "project(x)" }))?.why, /a CMake project/);
});

// ── the two consumers must both behave ────────────────────────────────────────────────────────────

test("the post-run check does NOT run on a recognised-but-undecided project", () => {
  // The whole reason `command: null` is the representation: shouldAutoVerify already required a command, so the
  // dangerous case is excluded by construction rather than by a rule someone has to remember.
  const bazel = inferGateCommand(workspace({ "MODULE.bazel": 'module(name="x")' }));
  const base = { enabled: true, write: true, hasGate: false, recordedEdits: 3 };
  assert.equal(shouldAutoVerify({ ...base, inferred: bazel }), false, "`bazel test //...` must never run behind the operator");
  assert.equal(shouldAutoVerify({ ...base, inferred: inferGateCommand(workspace({ "mix.exs": "x" })) }), true);
});

test("`--gate-preset auto` refuses with the SHAPE, not with 'nothing here'", () => {
  const bazel = workspace({ "MODULE.bazel": 'module(name="x")' });
  assert.throws(
    () => resolveGateChain({ preset: "auto", workspaceRoot: bazel }, {}),
    (err) => {
      assert.match(err.message, /a Bazel workspace/);
      assert.match(err.message, /needs a target pattern/);
      assert.ok(!err.message.includes("found no gateable project here"), "that sentence was the false one");
      return true;
    }
  );
  // An unrecognisable project still gets the plain refusal — and it now lists the shapes that were added.
  assert.throws(
    () => resolveGateChain({ preset: "auto", workspaceRoot: workspace({ "README.md": "hi" }) }, {}),
    /found no gateable project here[\s\S]*Makefile with a `test` target/
  );
  // A newly-recognised shape resolves through the preset like any other.
  assert.equal(resolveGateChain({ preset: "auto", workspaceRoot: workspace({ "mix.exs": "x" }) }, {})[0].command, "mix test");
});

test("gatelessAdvice states the shape and hands the decision back", () => {
  const bazel = inferGateCommand(workspace({ "WORKSPACE": "", BUILD: "filegroup()" }));
  const advice = gatelessAdvice(bazel);
  assert.match(advice, /This project IS gateable/);
  assert.match(advice, /the command is not something to infer/);
  assert.match(advice, /needs a target pattern/);
  assert.ok(!advice.includes("re-run with `--until \"null\"`"), "no invented command reaches the operator");
  // The decided and the unrecognised branches are untouched.
  assert.match(gatelessAdvice(inferGateCommand(workspace({ "mix.exs": "x" }))), /re-run with `--until "mix test"`/);
  assert.match(gatelessAdvice(null), /Add one with `--until "<command>"`/);
});

// ── Bun (v1.4 release notes — a runtime announcement, but a project shape), v3.60.0 ────────────────

test("a Bun project with test files is gateable even with no npm test script", () => {
  // `bun test` auto-discovers `*.test.*` with no configuration, so the shape is decidable without a script.
  assert.equal(inferGateCommand(workspace({ "bun.lock": "", "x.test.ts": "test(1)" }))?.command, "bun test");
  assert.equal(inferGateCommand(workspace({ "bun.lockb": "", "a.spec.js": "test(1)" }))?.command, "bun test");
  assert.equal(inferGateCommand(workspace({ "bunfig.toml": "[test]", "test/a.ts": "test(1)" }))?.command, "bun test");
  assert.match(inferGateCommand(workspace({ "bun.lock": "", "x.test.ts": "t" })).why, /`bun test` discovers them itself/);
});

test("a Bun marker WITHOUT test files proves nothing, and a declared script still wins", () => {
  // A repo that merely has a bun.lock has not shown it has tests — inferring `bun test` there would be a gate
  // that is red on every run, the same defect as the npm placeholder and the target-less Makefile.
  assert.equal(inferGateCommand(workspace({ "bun.lock": "" })), null);
  assert.equal(inferGateCommand(workspace({ "bunfig.toml": "[install]" })), null);
  // An explicit npm `test` script is the operator's own declaration and keeps precedence, even on a Bun repo.
  assert.equal(
    inferGateCommand(workspace({ "bun.lock": "", "x.test.ts": "t", "package.json": JSON.stringify({ scripts: { test: "bun test --coverage" } }) }))?.command,
    "npm test"
  );
});
