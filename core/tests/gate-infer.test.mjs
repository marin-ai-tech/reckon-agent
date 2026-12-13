// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM BuilderIO/micro-agent (`src/helpers/get-test-command.ts`), v3.43.0: do not make the operator spell
// the test command — read the project and work it out. Their loop is our honest gate in miniature, and this was
// the one piece of it we did not have.
//
// What it cost us is on the record: our presets were hard-coded npm conventions, so the field's Python/Qt project
// carried a hand-written `cd vm_capture && pytest -q` on every dispatch, and the campaign asked us for "a gate
// preset for Windows Python" in as many words. Two deliberate differences from theirs: ours is DETERMINISTIC (the
// evidence is on disk; they ask an LLM), and it handles npm's `no test specified` stub, which they note they do
// not — a gate inferred from that placeholder is red on every run, forever.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { inferGateCommand, gatelessAdvice } from "../scripts/lib/gate-infer.mjs";
import { resolveGateCommand, resolveGateChain } from "../scripts/lib/gate.mjs";

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-gate-infer-"));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return root;
}

function infer(files) {
  const root = project(files);
  try {
    return inferGateCommand(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("inferGateCommand: the ecosystems we actually meet, each naming its evidence", () => {
  assert.equal(infer({ "package.json": JSON.stringify({ scripts: { test: "vitest run" } }) }).command, "npm test");
  assert.equal(infer({ "pyproject.toml": "[tool.pytest.ini_options]\naddopts='-q'\n" }).command, "python -m pytest -q");
  assert.equal(infer({ "pytest.ini": "[pytest]\n" }).command, "python -m pytest -q");
  assert.equal(infer({ "tests/test_kb.py": "def test_x():\n    pass\n" }).command, "python -m pytest tests/ -q");
  assert.equal(infer({ "Cargo.toml": "[package]\n" }).command, "cargo test");
  assert.equal(infer({ "go.mod": "module x\n" }).command, "go test ./...");
  assert.equal(infer({ "pom.xml": "<project/>" }).command, "mvn -q test");
  assert.equal(infer({ "build.gradle.kts": "" }).command, "gradle test");
  assert.equal(infer({ Gemfile: "source 'x'", "spec/a_spec.rb": "" }).command, "bundle exec rspec");
  // An inferred command the operator cannot audit is worse than none: every hit names the file that proved it.
  assert.match(infer({ "Cargo.toml": "[package]\n" }).why, /Cargo\.toml/);
  assert.match(infer({ "pyproject.toml": "[tool.pytest]\n" }).why, /pytest configuration/);
});

test("inferGateCommand: `python -m pytest`, never bare `pytest`", () => {
  // The field's "the gate ran without PyYAML" report came down to which interpreter ran the suite. The module
  // form runs under the interpreter on PATH — the one our venv-augmented child env resolves.
  for (const files of [{ "pyproject.toml": "[tool.pytest]\n" }, { "tests/test_a.py": "def test_a(): pass\n" }]) {
    assert.match(infer(files).command, /^python -m pytest\b/);
  }
});

test("inferGateCommand: npm's `no test specified` stub is not a gate", () => {
  // micro-agent's own docs note it does not check for this. A gate inferred from the placeholder fails forever.
  const stub = 'echo "Error: no test specified" && exit 1';
  assert.equal(infer({ "package.json": JSON.stringify({ scripts: { test: stub } }) }), null);
  // …but a project with the stub AND a real build still has an objective check available.
  const withBuild = infer({ "package.json": JSON.stringify({ scripts: { test: stub, build: "tsc" } }) });
  assert.equal(withBuild.command, "npm run build");
  assert.match(withBuild.why, /no usable `test` script/);
  // A malformed manifest is not a crash and not a guess.
  assert.equal(infer({ "package.json": "{not json" }), null);
});

test("inferGateCommand: the field shape — a package one level down", () => {
  const found = infer({ "vm_capture/pyproject.toml": "[tool.pytest.ini_options]\n", "README.md": "docs" });
  assert.equal(found.command, "cd vm_capture && python -m pytest -q");
  assert.equal(found.dir, "vm_capture");
  assert.match(found.why, /in vm_capture\//);
});

test("inferGateCommand: silence where the answer is not decidable", () => {
  assert.equal(infer({ "README.md": "just docs" }), null);
  // A monorepo has several candidates and no way to know which one the operator means — guessing there would
  // gate the run on someone else's package.
  assert.equal(
    infer({ "a/package.json": JSON.stringify({ scripts: { test: "jest" } }), "b/Cargo.toml": "[package]\n" }),
    null
  );
  assert.equal(inferGateCommand(""), null);
  assert.equal(inferGateCommand(path.join(os.tmpdir(), "definitely-not-here-9137")), null);
});

test("--gate-preset auto: resolves from the project, and fails LOUDLY when it cannot", () => {
  const root = project({ "pyproject.toml": "[tool.pytest.ini_options]\n" });
  try {
    const resolved = resolveGateCommand({ preset: "auto", workspaceRoot: root }, {});
    assert.equal(resolved.command, "python -m pytest -q");
    assert.equal(resolved.source, "preset:auto");
    const chain = resolveGateChain({ preset: "auto", workspaceRoot: root }, {});
    assert.equal(chain.length, 1);
    assert.equal(chain[0].command, "python -m pytest -q");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  const bare = project({ "README.md": "x" });
  try {
    // Loud, like an unknown preset: a silent no-gate run is the exact failure this preset exists to prevent.
    assert.throws(() => resolveGateCommand({ preset: "auto", workspaceRoot: bare }, {}), /no gateable project/i);
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
  assert.throws(() => resolveGateCommand({ preset: "nonsense" }, {}), /Known presets: auto,/);
});

test("gatelessAdvice: says what to run, or says plainly that nothing will prove the run", () => {
  const withHit = gatelessAdvice({ command: "cd vm_capture && python -m pytest -q", why: "a pytest configuration section in vm_capture/" });
  assert.match(withHit, /NO exit gate/);
  assert.match(withHit, /--until "cd vm_capture && python -m pytest -q"/);
  assert.match(withHit, /--gate-preset auto/);
  const without = gatelessAdvice(null);
  assert.match(without, /NO exit gate/);
  assert.match(without, /--until/);
  assert.doesNotMatch(without, /looks gateable/, "with nothing inferred it must not pretend to know a command");
});
