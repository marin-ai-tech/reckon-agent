// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "bump-version.mjs");

function writeJson(filePath, json) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function runNode(args) {
  return spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "reckon-bump-"));
}

function writeText(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, "utf8");
}

function makeVersionFixture() {
  const root = makeTempDir();
  writeJson(path.join(root, "ports/idea/src/main/resources/help/guide.json"), { v: 1, version: "0.33.0", topics: [] });

  // The IntelliJ port keeps its version OUTSIDE json — a Gradle properties file and the plugin descriptor.
  // Those were invisible to the bumper until 3.82.0, and sat 81 and 80 minor versions behind while
  // `--check` reported everything in sync. The fixture carries them so the non-JSON path is exercised here.
  writeText(
    path.join(root, "ports", "idea", "gradle.properties"),
    ["pluginGroup=com.artena.reckon", "pluginVersion=0.33.0", "platformType=IC", ""].join(String.fromCharCode(10))
  );
  writeText(
    path.join(root, "ports", "idea", "src", "main", "resources", "META-INF", "plugin.xml"),
    ["<idea-plugin>", "    <id>com.artena.reckon</id>", "    <version>0.33.0</version>", "</idea-plugin>", ""].join(String.fromCharCode(10))
  );

  writeJson(path.join(root, "package.json"), {
    name: "@community/reckon-agent",
    version: "0.33.0"
  });
  writeJson(path.join(root, "core", "package.json"), {
    name: "@community/reckon-core",
    version: "0.33.0"
  });
  writeJson(path.join(root, "ports", "cli", "package.json"), {
    name: "@community/reckon-cli",
    version: "0.33.0"
  });
  writeJson(path.join(root, "ports", "acp", "package.json"), {
    name: "@community/reckon-acp",
    version: "0.33.0"
  });
  writeJson(path.join(root, "publish", "agent-manifest.json"), {
    name: "reckon-listing",
    version: "0.33.0"
  });
  writeJson(path.join(root, ".claude-plugin", "plugin.json"), {
    name: "reckon",
    version: "0.33.0"
  });
  writeJson(path.join(root, ".claude-plugin", "marketplace.json"), {
    metadata: {
      version: "0.33.0"
    },
    plugins: [
      {
        name: "reckon",
        version: "0.33.0"
      }
    ]
  });

  return root;
}

test("bump-version updates every release manifest", () => {
  const root = makeVersionFixture();

  const result = runNode([SCRIPT, "--root", root, "0.34.0"]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readJson(path.join(root,"ports/idea/src/main/resources/help/guide.json")).version,"0.34.0");
  assert.equal(readJson(path.join(root, "package.json")).version, "0.34.0");
  assert.equal(readJson(path.join(root, "core", "package.json")).version, "0.34.0");
  assert.equal(readJson(path.join(root, "ports", "cli", "package.json")).version, "0.34.0");
  assert.equal(readJson(path.join(root, "publish", "agent-manifest.json")).version, "0.34.0");
  assert.equal(readJson(path.join(root, ".claude-plugin", "plugin.json")).version, "0.34.0");
  assert.equal(readJson(path.join(root, ".claude-plugin", "marketplace.json")).metadata.version, "0.34.0");
  assert.equal(readJson(path.join(root, ".claude-plugin", "marketplace.json")).plugins[0].version, "0.34.0");
});

test("bump-version check mode reports stale metadata", () => {
  const root = makeVersionFixture();
  writeJson(path.join(root, "package.json"), {
    name: "@community/reckon-agent",
    version: "0.33.1"
  });

  const result = runNode([SCRIPT, "--root", root, "--check"]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /\.claude-plugin\/plugin\.json version/);
  assert.match(result.stderr, /\.claude-plugin\/marketplace\.json metadata\.version/);
  assert.match(result.stderr, /help\/guide\.json version/);
});
