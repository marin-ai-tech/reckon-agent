// SPDX-License-Identifier: AGPL-3.0-or-later
// Every port ships the SAME engine. Nothing enforced that, and it drifted.
//
// v3.71.0 added the Agent Skills directory and wired it into the four archive builds. The IntelliJ port's
// bundler was not touched, so that port shipped an engine with `core/skills/` simply absent — `listSkills`
// resolves the directory, fails to read it, catches, and returns nothing. No error, no footer line, no
// difference the operator could see: the bundled skills just did not exist on that port for ten releases.
// The same port's `gradle.properties` sat at 3.0.0 and its `plugin.xml` at 1.0.0 while the engine shipped
// 3.81.0, because the version bumper only knew how to read JSON. Both are the same failure: a second place
// that had to be remembered.
//
// This test is the check that replaces remembering. It compares what each port's build copies OUT OF core/,
// so adding a directory to some builds and not others fails here rather than shipping quietly.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { PORT_BUILDERS, portPresent, presentBuilders } from "../scripts/build-ports.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const has = (port) => portPresent(ROOT, port);

// Every port in THIS checkout that bundles a copy of the engine, and the script that does it - read from the one
// registry `npm run build:ports` runs (the plugin builds bundle the same engine as the archives: a directory added
// to some builders and not others is exactly how core/skills went missing from one port for ten releases). The
// trunk carries claude/codex/opencode; every other port brings its builders on its own branch, port/<name>.
const BUILDS = Object.fromEntries(presentBuilders(ROOT).filter((b) => b.engine).map((b) => [b.engine, b.script]));

/** The `core/…` paths a build script copies, as posix-ish strings — `scripts/lib`, `prompts`, `skills`, … */
function bundledFromCore(text) {
  const out = new Set();
  for (const m of text.matchAll(/path\.join\(CORE,\s*((?:"[^"]+"\s*,?\s*)+)\)/g)) {
    const parts = [...m[1].matchAll(/"([^"]+)"/g)].map((p) => p[1]);
    out.add(parts.join("/"));
  }
  return out;
}

test("every port bundles the same engine surface out of core/", () => {
  const surfaces = Object.fromEntries(
    Object.entries(BUILDS).map(([port, rel]) => {
      const file = path.join(ROOT, rel);
      assert.ok(fs.existsSync(file), `${rel}: build script is missing`);
      return [port, bundledFromCore(fs.readFileSync(file, "utf8"))];
    })
  );

  // The reference is an engine ARCHIVE build (as it was the Cursor archive before the split): the plugin builds add
  // their own port-kit files on top of the same engine surface.
  const referencePort = Object.keys(surfaces).find((port) => !port.endsWith("-plugin"));
  const reference = surfaces[referencePort];
  assert.ok(reference.size >= 4, "the reference build should copy several things out of core/");
  assert.ok(reference.has("skills"), "core/skills is part of the engine surface");
  assert.ok(reference.has("prompts"), "core/prompts carries the directive assets");

  for (const [port, surface] of Object.entries(surfaces)) {
    if (port === referencePort) continue;
    const missing = [...reference].filter((p) => !surface.has(p));
    assert.deepEqual(
      missing,
      [],
      `${BUILDS[port]} does not bundle ${missing.join(", ")} — that port would ship an engine missing it, silently`
    );
  }
});

test("the version bumper covers the ports whose version does NOT live in JSON", () => {
  // The IntelliJ port keeps its version in a Gradle properties file and in the plugin descriptor. The bumper
  // read only JSON, so `npm run check-version` reported "all version metadata matches" while those two sat 81
  // and 80 minor versions behind. A check that cannot see a file cannot report it stale.
  const bumper = fs.readFileSync(path.join(ROOT, "core/scripts/bump-version.mjs"), "utf8");
  for (const needed of ["ports/idea/gradle.properties", "ports/idea/src/main/resources/META-INF/plugin.xml"]) {
    assert.ok(bumper.includes(needed), `bump-version.mjs must own ${needed}, or it drifts unnoticed`);
  }

  // And those files must actually agree with package.json right now (on the branch that carries the port).
  if (!has("idea")) return;
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  const gradle = fs.readFileSync(path.join(ROOT, "ports/idea/gradle.properties"), "utf8");
  assert.match(gradle, new RegExp(`^pluginVersion=${version.replace(/\./g, "\\.")}$`, "m"), "gradle.properties pluginVersion");
  const pluginXml = fs.readFileSync(path.join(ROOT, "ports/idea/src/main/resources/META-INF/plugin.xml"), "utf8");
  assert.ok(pluginXml.includes(`<version>${version}</version>`), "plugin.xml <version>");
});

test("build:ports builds every port that bundles an engine", () => {
  // The IntelliJ bundler existed and was in no build command, so its engine.zip was whatever someone last ran
  // by hand — in practice a July build of 3.0.0.
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts;
  assert.equal(scripts["build:ports"], "node core/scripts/build-ports.mjs", "build:ports runs the one registry");
  const registered = new Set(PORT_BUILDERS.map((b) => b.script));
  for (const [port, rel] of Object.entries(BUILDS)) {
    assert.ok(registered.has(rel), `build:ports must run ${rel} (${port}), or that port ships a stale engine`);
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `${rel}: build script is missing`);
  }
  // A port directory with an engine builder on disk that the registry does not know is the class this test exists for.
  for (const dir of fs.readdirSync(path.join(ROOT, "ports")).filter(has)) {
    for (const name of ["build-archive.mjs", "build-plugin.mjs", "bundle-engine.mjs"]) {
      const rel = `ports/${dir}/scripts/${name}`;
      if (fs.existsSync(path.join(ROOT, rel))) assert.ok(registered.has(rel), `${rel} is not in core/scripts/build-ports.mjs`);
    }
  }
});

test("no port writes its own archive — Compress-Archive produced malformed zips", () => {
  // The ZIP format requires forward slashes in entry names. `Compress-Archive` in Windows PowerShell 5.1 writes
  // BACKSLASHES, and all five ports used it, so every archive this repository produced on Windows had entry
  // names like `Reckon\lib\reckon-intellij-3.82.0.jar` — which a Java zip reader, the IntelliJ plugin
  // installer among them, sees as ONE filename rather than a path. `jar tf` on the distribution printed exactly
  // that single backslashed line, so the plugin had no layout the installer could recognise.
  //
  // It survived because the tooling that made the archives also tolerated them: Windows Explorer and
  // PowerShell's own Expand-Archive both read backslash entries happily.
  for (const [port, rel] of Object.entries({ ...BUILDS })) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const calls = text.split(String.fromCharCode(10)).filter((l) => l.includes("Compress-Archive") && !l.trim().startsWith("//"));
    assert.deepEqual(calls, [], `${port}: writes its own archive — use zipDirectory from core/port-kit/zip.mjs`);
    assert.ok(text.includes("port-kit/zip.mjs"), `${port}: must build its archive through the shared writer`);
  }
});

test("every port's build-output dir is ignored, and none of it is tracked", () => {
  // v3.106.0 committed the ACP port's ENTIRE dist staging tree plus the zip: .gitignore lists each port's
  // dist/ one line at a time, so a new port ships its build outputs into history unless someone remembers
  // the line — the same "second place that had to be remembered" class as the version bumper above.
  const gitignore = fs.readFileSync(path.join(ROOT, ".gitignore"), "utf8");
  const outputDirs = [
    "ports/cursor/dist/", "ports/cline/dist/", "ports/codex/dist/", "ports/cli/dist/", "ports/acp/dist/",
    "ports/opencode/dist/", "ports/idea/build/"
  ];
  for (const dir of outputDirs) {
    assert.ok(gitignore.includes(dir), `${dir} is missing from the root .gitignore — the next build gets committed`);
  }
  // And nothing under any of them is in the index right now (skipped where this tree is not a git checkout —
  // an installed copy runs this suite too, and has no index to check).
  const r = spawnSync("git", ["ls-files", "--", ...outputDirs.map((d) => d.replace(/\/$/, ""))], {
    cwd: ROOT,
    encoding: "utf8"
  });
  if (r.status === 0) {
    assert.equal(r.stdout.trim(), "", `build outputs are tracked:\n${r.stdout.trim().split("\n").slice(0, 5).join("\n")}`);
  }
});

test("the Cursor plugin build is addable as a FOLDER — the marketplace manifest exists", () => {
  // Field error at v3.108.0: Cursor's "Add plugins from folder" refused the extracted build — "No marketplace
  // manifest found in …\reckon-cursor-plugin (expected .cursor-plugin/marketplace.json or
  // .claude-plugin/marketplace.json)". The docs' local-plugins-dir flow needs only plugin.json, but the UI's
  // folder-add treats the selected folder as a MARKETPLACE. The build therefore ships as a one-plugin
  // marketplace of its own flavour, source "." — both install gestures work on the same directory.
  if (!has("cursor")) return; // the Cursor port lives on port/cursor
  const cursorRoot = path.join(ROOT, "ports/cursor/dist/reckon-cursor-plugin");
  if (!fs.existsSync(cursorRoot)) return; // no build in this tree — the builder pin below still holds
  const mp = path.join(cursorRoot, ".cursor-plugin", "marketplace.json");
  assert.ok(fs.existsSync(mp), "reckon-cursor-plugin/.cursor-plugin/marketplace.json must exist — add-from-folder refuses the build without it");
  const m = JSON.parse(fs.readFileSync(mp, "utf8"));
  assert.equal(m.plugins?.length, 1, "a one-plugin marketplace");
  // FEEDBACK (field, v3.110.0 install): Cursor rendered every component and still showed "Error loading
  // plugin — Failed to resolve git ref HEAD for git@:d:/projects.git … ls-remote --symref". The source was
  // `"."`, which matches NO documented form: a string source must start with `./` (relative to the
  // marketplace root), and a bare name with no `/` is the pluginRoot form. Unable to read it as a path, the
  // host fell through to resolving it as a git remote and composed a bogus SSH URL out of the install path.
  // The documented same-directory form is `"./"`. v3.109.0's pin asserted the implementation's `"."` instead
  // of the docs — the same way a wrong $schema id became spec one release earlier.
  assert.equal(m.plugins[0].source, "./", "the documented same-directory source form (a string source must start with ./)");
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  assert.equal(m.plugins[0].version, version, "marketplace entry version tracks the release");
  assert.ok(fs.existsSync(path.join(cursorRoot, ".cursor-plugin", "plugin.json")), "the plugin manifest the marketplace resolves to still exists");
});

test("this repository's own marketplace manifest uses a documented source form too", () => {
  // The same defect, in the manifest Claude Code installs from: `/plugin marketplace add
  // marin-ai-tech/reckon-agent` has a real git repo behind it, so a host guessing "git" happened to land on
  // something that works — which is exactly why it went unnoticed until a host without a repo tried.
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, ".claude-plugin", "marketplace.json"), "utf8"));
  for (const plugin of m.plugins ?? []) {
    assert.ok(
      typeof plugin.source === "object" || /^\.\//.test(plugin.source),
      `${plugin.name}: a string source must start with "./" (got ${JSON.stringify(plugin.source)})`
    );
  }
});

test("the plugin builder emits the marketplace manifest and the right agent $schema", () => {
  // Both halves pinned at the SOURCE so they hold in a tree with no build present. The $schema half was
  // spotted while fixing the marketplace gap: the Agent Plugins manifest carried
  // ".../schemas/1.0.0/mcp.schema.json" where the documented plugin schema is plugin.schema.json — a strict
  // host validates the id and refuses the plugin.
  if (!has("cursor")) return; // the Cursor port lives on port/cursor
  const src = fs.readFileSync(path.join(ROOT, "ports/cursor/scripts/build-plugin.mjs"), "utf8");
  assert.ok(src.includes('"marketplace.json"'), "the cursor variant must write .cursor-plugin/marketplace.json");
  // Assert on the $schema ASSIGNMENT, not on the substring anywhere — the builder's comment legitimately
  // narrates the old wrong id, and a check that reads comments is the "form, not class" trap again.
  assert.match(
    src,
    /\$schema: "https:\/\/agent-plugins\.org\/schemas\/1\.0\.0\/plugin\.schema\.json"/,
    "the agent plugin.json $schema names the documented plugin schema"
  );
  assert.doesNotMatch(src, /\$schema:[^\n]*mcp\.schema\.json/, "the agent plugin.json $schema must not name the mcp schema");
});

test("any archive present on disk has spec-correct entry names", () => {
  // Built archives are gitignored, so this asserts on whatever happens to be there rather than requiring a
  // build. Scoped to the CURRENT version: `dist/` accumulates every historical archive, and those were written
  // by the old Compress-Archive path — they are frozen artifacts of past releases, not something this invariant
  // can retroactively fix. What must hold is that what we produce NOW is conformant.
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  const found = [];
  for (const rel of ["ports/cursor/dist", "ports/cline/dist", "ports/codex/dist", "ports/cli/dist", "ports/acp/dist", "ports/opencode/dist", "ports/idea/build/distributions"]) {
    const dir = path.join(ROOT, rel);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".zip") && n.includes(version))) found.push(path.join(dir, f));
  }
  if (found.length === 0) return; // no build in this tree — nothing to read
  for (const file of found) {
    const buf = fs.readFileSync(file);
    // Walk the local file headers (signature 0x04034b50); the name length and name sit at fixed offsets.
    let i = 0;
    let checked = 0;
    while (i + 30 <= buf.length && checked < 40) {
      if (buf.readUInt32LE(i) !== 0x04034b50) break;
      const nameLen = buf.readUInt16LE(i + 26);
      const extraLen = buf.readUInt16LE(i + 28);
      const compressed = buf.readUInt32LE(i + 18);
      const name = buf.toString("utf8", i + 30, i + 30 + nameLen);
      assert.ok(!name.includes("\\"), `${path.basename(file)}: entry "${name}" uses a backslash separator`);
      if (compressed === 0 && (buf.readUInt16LE(i + 6) & 0x08) !== 0) break; // streamed sizes — stop walking
      i += 30 + nameLen + extraLen + compressed;
      checked += 1;
    }
  }
});
