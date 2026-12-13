#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { portPresent } from "./build-ports.mjs";

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const TARGETS = [
  // v3.203.0: the first server pass was functionally green, but help generation
  // rewrote this tracked version after the source seal. Admit it before builds.
  {
    file: "ports/idea/src/main/resources/help/guide.json",
    values: [{ label: "version", get: json => json.version, set: (json, version) => { json.version = version; } }]
  },
  {
    file: "package.json",
    values: [
      {
        label: "version",
        get: (json) => json.version,
        set: (json, version) => {
          json.version = version;
        }
      }
    ]
  },
  {
    file: "core/package.json",
    values: [
      {
        label: "version",
        get: (json) => json.version,
        set: (json, version) => {
          json.version = version;
        }
      }
    ]
  },
  {
    file: "ports/cli/package.json",
    values: [
      {
        label: "version",
        get: (json) => json.version,
        set: (json, version) => {
          json.version = version;
        }
      }
    ]
  },
  {
    file: "ports/acp/package.json",
    values: [
      {
        label: "version",
        get: (json) => json.version,
        set: (json, version) => {
          json.version = version;
        }
      }
    ]
  },
  {
    file: "publish/agent-manifest.json",
    values: [
      {
        label: "version",
        get: (json) => json.version,
        set: (json, version) => {
          json.version = version;
        }
      }
    ]
  },
  {
    file: ".claude-plugin/plugin.json",
    values: [
      {
        label: "version",
        get: (json) => json.version,
        set: (json, version) => {
          json.version = version;
        }
      }
    ]
  },
  {
    file: ".claude-plugin/marketplace.json",
    values: [
      {
        label: "metadata.version",
        get: (json) => json.metadata?.version,
        set: (json, version) => {
          requireObject(json.metadata, ".claude-plugin/marketplace.json metadata");
          json.metadata.version = version;
        }
      },
      {
        label: "plugins[reckon].version",
        get: (json) => findMarketplacePlugin(json).version,
        set: (json, version) => {
          findMarketplacePlugin(json).version = version;
        }
      }
    ]
  }
];

// Versions that do NOT live in JSON. The IntelliJ port keeps its in a Gradle properties file and in the
// plugin descriptor, and because this script only knew how to read JSON, neither ever moved: `gradle.properties`
// sat at 3.0.0 and `plugin.xml` at 1.0.0 while the engine shipped 3.81.0. The Gradle build derives the plugin
// version from the first (`version = prop("pluginVersion")`) and the Gradle-free `build-dist.mjs` reads it for
// the jar and zip names, so a stale value there mislabels every artifact that port produces.
//
// They are listed here rather than remembered, so `--check` fails on drift instead of a person noticing it.
const TEXT_TARGETS = [
  {
    file: "ports/idea/gradle.properties",
    label: "pluginVersion",
    re: /^(pluginVersion=)(.+)$/m
  },
  {
    file: "ports/idea/src/main/resources/META-INF/plugin.xml",
    label: "<version>",
    re: /(<version>)([^<]+)(<\/version>)/
  }
];

// A port's own manifests live on that port's branch (port/<name>); on the trunk the port is absent. A target under
// ports/ is owned by its port: absent port, nothing to check or bump. A target outside ports/ must always exist.
function present(root, target) {
  return !target.file.startsWith("ports/") || portPresent(root, target.file.split("/")[1]);
}

function readText(root, file) {
  return fs.readFileSync(path.join(root, file), "utf8");
}

function textVersion(target, text) {
  const m = target.re.exec(text);
  return m ? m[2].trim() : null;
}

function usage() {
  return [
    "Usage:",
    "  node core/scripts/bump-version.mjs <version>",
    "  node core/scripts/bump-version.mjs --check [version]",
    "",
    "Options:",
    "  --check       Verify manifest versions. Uses package.json when version is omitted.",
    "  --root <dir>  Run against a different repository root.",
    "  --help        Print this help."
  ].join("\n");
}

function parseArgs(argv) {
  const options = {
    check: false,
    root: process.cwd(),
    version: null
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--check") {
      options.check = true;
    } else if (arg === "--root") {
      const root = argv[i + 1];
      if (!root) {
        throw new Error("--root requires a directory.");
      }
      options.root = root;
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (options.version) {
      throw new Error(`Unexpected extra argument: ${arg}`);
    } else {
      options.version = arg;
    }
  }

  options.root = path.resolve(options.root);
  return options;
}

function validateVersion(version) {
  if (!VERSION_PATTERN.test(version)) {
    throw new Error(`Expected a semver-like version such as 0.33.0, got: ${version}`);
  }
}

function requireObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected ${label} to be an object.`);
  }
}

function findMarketplacePlugin(json) {
  const plugin = json.plugins?.find((entry) => entry?.name === "reckon");
  requireObject(plugin, ".claude-plugin/marketplace.json plugins[reckon]");
  return plugin;
}

function readJson(root, file) {
  const filePath = path.join(root, file);
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(root, file, json) {
  const filePath = path.join(root, file);
  fs.writeFileSync(filePath, `${JSON.stringify(json, null, 2)}\n`);
}

function readPackageVersion(root) {
  const packageJson = readJson(root, "package.json");
  if (typeof packageJson.version !== "string") {
    throw new Error("package.json version must be a string.");
  }
  validateVersion(packageJson.version);
  return packageJson.version;
}

function checkVersions(root, expectedVersion) {
  const mismatches = [];

  for (const target of TARGETS.filter((t) => present(root, t))) {
    const json = readJson(root, target.file);
    for (const value of target.values) {
      const actual = value.get(json);
      if (actual !== expectedVersion) {
        mismatches.push(`${target.file} ${value.label}: expected ${expectedVersion}, found ${actual ?? "<missing>"}`);
      }
    }
  }

  for (const target of TEXT_TARGETS.filter((t) => present(root, t))) {
    const actual = textVersion(target, readText(root, target.file));
    if (actual !== expectedVersion) {
      mismatches.push(`${target.file} ${target.label}: expected ${expectedVersion}, found ${actual ?? "<missing>"}`);
    }
  }

  return mismatches;
}

function bumpVersion(root, version) {
  const changedFiles = [];

  for (const target of TARGETS.filter((t) => present(root, t))) {
    const json = readJson(root, target.file);
    const before = JSON.stringify(json);

    for (const value of target.values) {
      value.set(json, version);
    }

    if (JSON.stringify(json) !== before) {
      writeJson(root, target.file, json);
      changedFiles.push(target.file);
    }
  }

  for (const target of TEXT_TARGETS.filter((t) => present(root, t))) {
    const text = readText(root, target.file);
    if (!target.re.test(text)) {
      throw new Error(`${target.file}: no ${target.label} to set — the anchor moved, so the version would silently not be bumped.`);
    }
    // `replace` passes (match, ...groups, offset, string). Taking the third positional argument as "the tail"
    // binds it to the OFFSET when the pattern has only two groups — which produced `pluginVersion=3.81.048`
    // the first time this ran. Slice the groups off by count instead of trusting position.
    const next = text.replace(target.re, (...args) => {
      const groups = args.slice(1, args.length - 2);
      return `${groups[0]}${version}${groups[2] ?? ""}`;
    });
    if (next !== text) {
      fs.writeFileSync(path.join(root, target.file), next, "utf8");
      changedFiles.push(target.file);
    }
  }

  return changedFiles;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  const version = options.version ?? (options.check ? readPackageVersion(options.root) : null);
  if (!version) {
    throw new Error(`Missing version.\n\n${usage()}`);
  }
  validateVersion(version);

  if (options.check) {
    const mismatches = checkVersions(options.root, version);
    if (mismatches.length > 0) {
      throw new Error(`Version metadata is out of sync:\n${mismatches.join("\n")}`);
    }
    console.log(`All version metadata matches ${version}.`);
    return;
  }

  const changedFiles = bumpVersion(options.root, version);
  const touched = changedFiles.length > 0 ? changedFiles.join(", ") : "no files changed";
  console.log(`Set version metadata to ${version}: ${touched}.`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
