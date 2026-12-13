// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM BuilderIO/micro-agent (`src/helpers/get-test-command.ts`): do not make the operator spell the test
// command — read the project and work it out. Their whole loop is our honest gate in miniature ("write a test, then
// produce code that passes that test"), and the one piece of it we did not have is this: the gate command was
// always the operator's to type.
//
// What that cost us is on the record. Our presets were hard-coded npm conventions (`npm test`, `npm run lint`), so
// on the field's Python/Qt project every single dispatch carried a hand-written `cd vm_capture && pytest -q`, and
// the campaign's own recommendation to us was "ship a gate preset for Windows Python". A run with no gate is the
// worse case: the verdict says "no objective check ran" and, until now, did not say what to run instead.
//
// Two deliberate differences from theirs:
//   * DETERMINISTIC. They ask an LLM to read the dependency file and answer with a command. The evidence is on
//     disk — a `[tool.pytest]` section, a `test` script, a `Cargo.toml` — so a model call here would add cost,
//     latency and variance to a question that has a lookup answer.
//   * The npm STUB is handled. `npm init` writes `"test": "echo \\"Error: no test specified\\" && exit 1"`, and a
//     gate inferred from that fails every run forever. Their own docs note they do not check for it.

import fs from "node:fs";
import path from "node:path";

import { IGNORE_DIRS } from "./scan-filters.mjs";

const MAX_SUBDIRS = 12; // a bounded look one level down — enough for `vm_capture/`, not a repo walk

function read(root, rel) {
  try {
    return fs.readFileSync(path.join(root, rel), "utf8");
  } catch {
    return null;
  }
}

function exists(root, rel) {
  try {
    return fs.existsSync(path.join(root, rel));
  } catch {
    return false;
  }
}

// npm's placeholder script. A gate inferred from it is red on every run, forever.
const NPM_TEST_STUB = /no test specified/i;

// A make target at the start of a line: `test:` / `test :` / `.PHONY`-declared. Comments and recipe lines
// (which are TAB-indented by definition) cannot match, so this is a fact read off the file rather than a guess.
const MAKE_TEST_TARGET = /^[ ]*test[ ]*:(?![=])/m;

/** Does any file directly in `dir` match? Bounded to one readdir — never a walk. */
function hasFileMatching(root, dir, re) {
  try {
    return fs
      .readdirSync(dir ? path.join(root, dir) : root, { withFileTypes: true })
      .some((e) => e.isFile() && re.test(e.name));
  } catch {
    return false;
  }
}

function hasTestFiles(root, dir) {
  try {
    const abs = path.join(root, dir);
    return fs
      .readdirSync(abs, { withFileTypes: true })
      .some((e) => e.isFile() && /^test_.*\.py$|_test\.py$/.test(e.name));
  } catch {
    return false;
  }
}

/**
 * The evidence-ordered probe for ONE directory. Returns { command, why } or null.
 * Every branch names the file that proved it — an inferred command the operator cannot audit is worse than none.
 */
function probeDirectory(root, dir) {
  const at = (rel) => (dir ? `${dir}/${rel}` : rel);
  const where = dir ? ` in ${dir}/` : "";

  const pkgRaw = read(root, at("package.json"));
  if (pkgRaw) {
    try {
      const scripts = JSON.parse(pkgRaw)?.scripts ?? {};
      const testScript = typeof scripts.test === "string" ? scripts.test : "";
      if (testScript && !NPM_TEST_STUB.test(testScript)) {
        return { command: "npm test", why: `package.json${where} defines a \`test\` script (\`${testScript.slice(0, 60)}\`)` };
      }
      if (typeof scripts.build === "string" && scripts.build) {
        // A build is a weaker gate than a test suite, but it is still an objective check — and far better than none.
        return { command: "npm run build", why: `package.json${where} has no usable \`test\` script, but does define \`build\`` };
      }
    } catch {
      /* malformed package.json — fall through to the other ecosystems */
    }
  }

  // Python: a pytest configuration section, or a tests directory that pytest would collect.
  const pyproject = read(root, at("pyproject.toml"));
  const pytestCfg = read(root, at("pytest.ini")) ?? read(root, at("tox.ini")) ?? read(root, at("setup.cfg"));
  const pytestConfigured =
    (pyproject && /\[tool\.pytest/.test(pyproject)) || (pytestCfg && /\[pytest\]|\[tool:pytest\]/.test(pytestCfg));
  const testDir = ["tests", "test"].find((d) => hasTestFiles(root, at(d)));
  if (pytestConfigured || testDir) {
    // `python -m pytest`, never bare `pytest`: the module form runs under the interpreter that is on PATH, which
    // is the one our venv-augmented child env resolves — the exact shape the field's "gate ran without PyYAML"
    // report came down to.
    const target = testDir ? ` ${testDir}/` : "";
    return {
      command: `python -m pytest${target} -q`,
      why: pytestConfigured
        ? `a pytest configuration section${where}`
        : `a ${testDir}/ directory${where} holding test_*.py files`
    };
  }

  if (exists(root, at("Cargo.toml"))) return { command: "cargo test", why: `Cargo.toml${where}` };
  if (exists(root, at("go.mod"))) return { command: "go test ./...", why: `go.mod${where}` };
  if (exists(root, at("Gemfile")) && exists(root, at("spec"))) {
    return { command: "bundle exec rspec", why: `a Gemfile and spec/ directory${where}` };
  }
  // v3.192.0 (IDE field77e412bb): name the existing project wrapper, not an unavailable global Maven.
  if (exists(root, at("pom.xml"))) {
    const wrapper = process.platform === "win32" ? "mvnw.cmd" : "mvnw";
    const runner = exists(root, at(wrapper)) ? (process.platform === "win32" ? ".\\mvnw.cmd" : "./mvnw") : "mvn";
    return { command: `${runner} -q test`, why: `pom.xml${where}${runner === "mvn" ? "" : ", project wrapper"}` };
  }
  if (exists(root, at("build.gradle")) || exists(root, at("build.gradle.kts"))) {
    return { command: "gradle test", why: `a Gradle build file${where}` };
  }
  // FEEDBACK (Mojo open-source post — a project shape this inference had never been checked against). The seven
  // above were the ones the field handed us; these five are the same one-line lookup with an equally
  // conventional command, and each is a shape where v3.56.0's post-run check would otherwise stay silent on a
  // project that could have been proved. Deliberately AFTER the existing seven, so no established precedence
  // moves (a Rust repo with a convenience Makefile still resolves to `cargo test`).
  // Bun (v1.4 release notes — a runtime, but a project shape). `bun test` AUTO-DISCOVERS `*.test.*` with no
  // configuration, so a Bun project is gateable even with no npm `test` script — which is what the npm branch
  // above would otherwise have to find. Requires a Bun marker AND a test file: a repo that merely has a
  // bun.lock has not proved it has tests.
  if (
    (exists(root, at("bun.lock")) || exists(root, at("bun.lockb")) || exists(root, at("bunfig.toml"))) &&
    (hasFileMatching(root, dir, /\.(?:test|spec)\.[cm]?[jt]sx?$/i) || hasTestFiles(root, at("tests")) || hasFileMatching(root, at("test"), /\.[cm]?[jt]sx?$/i))
  ) {
    return { command: "bun test", why: `a Bun project${where} with test files (\`bun test\` discovers them itself)` };
  }
  if (exists(root, at("mix.exs"))) return { command: "mix test", why: `mix.exs${where}` };
  if (exists(root, at("Package.swift"))) return { command: "swift test", why: `Package.swift${where}` };
  const composerRaw = read(root, at("composer.json"));
  if (composerRaw) {
    try {
      const scripts = JSON.parse(composerRaw)?.scripts ?? {};
      if (scripts.test) return { command: "composer test", why: `composer.json${where} defines a \`test\` script` };
    } catch {
      /* malformed composer.json — fall through */
    }
  }
  if (hasFileMatching(root, dir, /\.(?:sln|csproj|fsproj)$/i)) {
    return { command: "dotnet test", why: `a .NET project/solution file${where}` };
  }
  // A Makefile counts ONLY when it actually declares a `test` target. A Makefile on its own is a build helper
  // and proves nothing about a suite — inferring `make test` from its mere existence would produce a gate that
  // is red on every run, which is the same defect as the npm stub.
  for (const name of ["Makefile", "makefile", "GNUmakefile"]) {
    const mk = read(root, at(name));
    if (mk && MAKE_TEST_TARGET.test(mk)) {
      return { command: "make test", why: `${name}${where} declares a \`test\` target` };
    }
  }
  return null;
}

/**
 * (b) THE THIRD STATE — a build system we RECOGNISE whose command we will not guess.
 *
 * Bazel is the case that forces this to exist. The project obviously has tests, and the command genuinely is not
 * inferable: it needs a target pattern, projects routinely ship a wrapper (`./bazelw`) and a `--config` flag, and
 * a naive `bazel test //...` can build for hours. CMake is the same shape — `ctest` needs a CONFIGURED build
 * directory that may not exist yet.
 *
 * Saying "no gateable project here" to a repository full of BUILD files is simply false, and inventing a command
 * for it would be worse: v3.56.0's post-run check RUNS what this returns. So the honest answer is a third state —
 * recognised, not decided — and `command: null` is what keeps the auto-verify from firing on it.
 */
function probeUndecidable(root, dir) {
  const at = (rel) => (dir ? `${dir}/${rel}` : rel);
  const where = dir ? ` in ${dir}/` : "";

  const bazelMarker = ["MODULE.bazel", "WORKSPACE.bazel", "WORKSPACE"].find((f) => exists(root, at(f)));
  if (bazelMarker || hasFileMatching(root, dir, /^BUILD(?:\.bazel)?$/)) {
    const wrapper = ["bazelw", "bazelisk", "bazel"].find((w) => exists(root, at(w))) ?? null;
    const runner = wrapper ? `./${wrapper}` : "bazel";
    return {
      command: null,
      why: `${bazelMarker ?? "BUILD"} file${where} — a Bazel workspace`,
      undecidable:
        `this is a Bazel workspace, and its test command is not something to guess: it needs a target pattern` +
        `${wrapper ? `, and this repo ships a \`./${wrapper}\` wrapper` : ""} and often a \`--config\` flag. ` +
        `\`${runner} test //...\` can build the world. Pass the target you mean: ` +
        `\`--until "${runner} test //your/target/..."\`.`
    };
  }
  if (exists(root, at("CMakeLists.txt"))) {
    return {
      command: null,
      why: `CMakeLists.txt${where} — a CMake project`,
      undecidable:
        "this is a CMake project, and `ctest` needs a CONFIGURED build directory, which may not exist yet — " +
        "configuring one from scratch is not something to do behind your back. Pass the invocation this project " +
        'uses, e.g. `--until "ctest --test-dir build --output-on-failure"`.'
    };
  }
  return null;
}

/**
 * Work out an exit-gate command for this workspace from what is actually on disk, or null when nothing is
 * decidable. Looks at the root first, then ONE level down (bounded) — the field's shape is a package directory
 * inside the repo (`vm_capture/`), where the root itself proves nothing.
 *
 * A subdirectory hit carries its `cd` in the command, because the gate chain runs every step from the workspace
 * root; `&&` is correct there (the chain runs through the platform shell — cmd.exe on Windows, where it is valid).
 */
export function inferGateCommand(workspaceRoot) {
  const root = String(workspaceRoot ?? "");
  if (!root) return null;
  const atRoot = probeDirectory(root, "");
  if (atRoot) return { ...atRoot, dir: "" };
  // Remembered, not returned yet: a RUNNABLE command found one level down beats "recognised but undecided" at the
  // root — a monorepo with Bazel at the top and one gateable package inside is better served by the package.
  const undecidableAtRoot = probeUndecidable(root, "");

  let dirs = [];
  try {
    dirs = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !IGNORE_DIRS.has(e.name) && !e.name.startsWith("."))
      .slice(0, MAX_SUBDIRS)
      .map((e) => e.name);
  } catch {
    return undecidableAtRoot ?? null;
  }
  const hits = [];
  for (const dir of dirs) {
    const found = probeDirectory(root, dir);
    if (found) hits.push({ ...found, dir });
  }
  // Exactly one candidate is a decidable answer; several is a monorepo, where guessing which package the operator
  // means would be worse than saying nothing.
  if (hits.length !== 1) {
    // No single runnable answer. If the root is a shape we recognise but will not guess at, say THAT rather than
    // "nothing here" — and if a subdirectory is, say that instead of staying silent.
    if (undecidableAtRoot) return { ...undecidableAtRoot, dir: "" };
    for (const dir of dirs) {
      const u = probeUndecidable(root, dir);
      if (u) return { ...u, dir };
    }
    return null;
  }
  const hit = hits[0];
  return { command: `cd ${hit.dir} && ${hit.command}`, why: hit.why, dir: hit.dir };
}

/** The advisory for a write run that has no gate: name what this project looks like, and how to use it. */
export function gatelessAdvice(inferred) {
  if (!inferred) {
    return (
      "This run has NO exit gate, so nothing objective will prove it — the summary will be the model's word. " +
      "Add one with `--until \"<command>\"` (the test or build command this project already has); a run whose " +
      "gate is green is the only kind this plugin reports as DONE."
    );
  }
  if (!inferred.command) {
    // Recognised, not decided. Naming the shape is the useful half; inventing a command would be the harmful one.
    return (
      `This run has NO exit gate, so nothing objective will prove it. This project IS gateable — ${inferred.why} — ` +
      `but the command is not something to infer: ${inferred.undecidable} ` +
      "Until then the run is proved by nothing but the model's word."
    );
  }
  return (
    `This run has NO exit gate, so nothing objective will prove it. This project looks gateable: ${inferred.why} — ` +
    `re-run with \`--until "${inferred.command}"\` (or \`--gate-preset auto\`, which resolves to exactly that). ` +
    "A gate is what makes the difference between a proven change and the model's word for it."
  );
}
