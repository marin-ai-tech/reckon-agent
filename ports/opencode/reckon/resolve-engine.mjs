// GENERATED from core/port-kit/resolve-engine.mjs — do NOT edit here.
// Edit the canonical file, then run: node core/port-kit/sync.mjs
// SPDX-License-Identifier: AGPL-3.0-or-later
// CANONICAL engine locator shared by every port — the single source of truth. Ports ship byte-identical
// COPIES (a copy can't import core at runtime: locating core is this file's job), regenerated with
// `node core/port-kit/sync.mjs`; a drift between a port copy and this file fails `sync.mjs --check`
// (wired into the test suite). Port-agnostic by design: no port names in messages, no port paths.
//
// Resolution order (first hit wins):
//   1. $RECKON_COMPANION_ROOT                  — explicit override (engine root, or a repo root
//                                                  whose core/ is the engine)
//   2. ./engine-path.json  { "root": "..." }     — written by a port installer (root may be absolute,
//                                                  or relative to this file, so a pinned install relocates)
//   3. ./engine/                                 — a BUNDLED engine sibling (self-contained archive)
//   4. walk up from the workspace and from this file looking for scripts/reckon-companion.mjs
//
// "Engine root" means the directory that contains BOTH scripts/ and prompts/ — in the monorepo
// that is <repo>/core. Every lookup also probes <dir>/core, so pointing at the repo root works.

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COMPANION_REL = path.join("scripts", "reckon-companion.mjs");

export function isEngineRoot(dir) {
  try {
    return fs.existsSync(path.join(dir, COMPANION_REL));
  } catch {
    return false;
  }
}

// Accepts either the engine root itself or a repo root that carries the engine in core/.
export function normalizeEngineRoot(dir) {
  if (!dir) {
    return null;
  }
  if (isEngineRoot(dir)) {
    return dir;
  }
  const nested = path.join(dir, "core");
  return isEngineRoot(nested) ? nested : null;
}

function fromConfigFile() {
  const configPath = path.join(HERE, "engine-path.json");
  if (!fs.existsSync(configPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
    const root = typeof parsed?.root === "string" ? parsed.root : null;
    if (!root) {
      return null;
    }
    // A relative root is resolved against the config file's dir, so a pinned install stays
    // relocatable; an absolute root is used as-is.
    const resolved = path.isAbsolute(root) ? root : path.resolve(HERE, root);
    const found = normalizeEngineRoot(resolved);
    // A pin that no longer resolves is the same fact with a lifetime as an installed plugin's absolute
    // path: true on the machine that wrote it, silently false on the next. It is skipped here so a bundled
    // engine still wins, and NAMED in the not-found message so a tree with neither says why.
    stalePin = found ? null : resolved;
    return found;
  } catch {
    return null;
  }
}
let stalePin = null;

function fromBundled() {
  // A self-contained archive ships the engine at ./engine/ (sibling of this file), so the whole
  // tree relocates without any absolute path or env var.
  const bundled = path.join(HERE, "engine");
  return isEngineRoot(bundled) ? bundled : null;
}

function walkUp(startDir) {
  let dir = startDir;
  while (dir) {
    const found = normalizeEngineRoot(dir);
    if (found) {
      return found;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
  return null;
}

export function resolveEngineRoot(startDir = process.cwd()) {
  const fromEnv = normalizeEngineRoot(process.env.RECKON_COMPANION_ROOT);
  if (fromEnv) {
    return path.resolve(fromEnv);
  }
  const fromConfig = fromConfigFile();
  if (fromConfig) {
    return fromConfig;
  }
  const bundled = fromBundled();
  if (bundled) {
    return bundled;
  }
  return walkUp(path.resolve(startDir)) || walkUp(HERE) || null;
}

export function companionPath(engineRoot) {
  return path.join(engineRoot, COMPANION_REL);
}

// v3.188.0 (PORT-3): installers discover the selected engine before writing registration, without API traffic.
export function checkEngineCapabilities(engineRoot, cwd = process.cwd()) {
  if (!engineRoot) throw new Error(engineNotFoundMessage());
  // First install can target a directory not created yet; discovery must not create it to inspect the engine.
  if (!fs.existsSync(cwd)) cwd = engineRoot;
  const result = spawnSync(process.execPath, [companionPath(engineRoot), "capabilities", "--json", "--skip-api-check", "--cwd", cwd], {
    cwd, encoding: "utf8", windowsHide: true, timeout: 30_000, maxBuffer: 256 * 1024,
    env: { ...process.env, RECKON_API_KEY: "" }
  });
  if (result.status !== 0) throw new Error("Engine capability discovery failed; check the engine path and Node runtime.");
  let report;
  try { report = JSON.parse(result.stdout); } catch { throw new Error("Engine returned malformed capabilities."); }
  if (report?.schemaVersion !== 1 || typeof report?.engine?.version !== "string" || report?.api?.checked !== false) {
    throw new Error("Engine capability schema is unsupported; update the engine and port together.");
  }
  process.stdout.write(`Engine ${report.engine.version}; Node ${report.node?.detail ?? "unknown"}; API not checked (offline install).\n`);
  return report;
}

export function engineVersion(engineRoot) {
  try {
    return JSON.parse(fs.readFileSync(path.join(engineRoot, "package.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function engineNotFoundMessage() {
  return [
    "Could not locate the Reckon engine (scripts/reckon-companion.mjs).",
    ...(stalePin
      ? [`engine-path.json beside this launcher pins ${stalePin}, and that is not an engine root on this machine (moved, deleted, or never here) — fix or delete the pin.`]
      : []),
    "Fix one of:",
    "  - set RECKON_COMPANION_ROOT to the engine root (<repo>/core, the folder with scripts/ and prompts/) or the repo root, or",
    "  - run this port's install script with --engine <path-to-repo-root>, or",
    "  - use a self-contained archive (engine bundled under ./engine/ next to this file).",
  ].join("\n");
}
