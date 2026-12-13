// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.179.0 (task-refine, D1 / D7): the FACTS the engine gathers before the one model request of `refine`. The model
// is not to be asked what the workspace already answers (which command is the gate, does `src/x.ts` exist, what the
// rough task itself forbids), and the card it returns is checked against these same facts afterwards — so they are
// gathered here, deterministically, without a model and without writing anything.
//
// What this module deliberately does NOT hand on: an environment value (the fact block goes into a prompt, and a
// key in a prompt is a leaked key), and the content of any file. The one file it reads is `package.json`, and from
// it only the script NAMES and their command strings — the lint checks `npm run <s>` against all of them.
// Everything is bounded (40 scripts, 200 characters, 80 tree entries, depth 2), and nothing here throws: a missing
// or odd workspace is a fact too ("nothing there"), not a crash in front of the operator.

import fs from "node:fs";
import path from "node:path";

import { extractReferencedPaths, isAbsolutePath, resolveReferencedPath } from "./anchor-check.mjs";
import { inferGateCommand } from "./gate-infer.mjs";
import { contestedPaths, extractPathDirectives, extractTargetedPaths } from "./protected-paths.mjs";

/** Directories the tree never lists, at any level — generated, vendored, engine state or editor noise. */
export const FACTS_IGNORED_DIRS = Object.freeze([
  "node_modules",
  ".git",
  ".reckon",
  ".codegraph",
  "dist",
  "build",
  "target",
  "__pycache__",
  ".venv",
  ".idea",
  ".vscode",
  "coverage"
]);

const IGNORED = new Set(FACTS_IGNORED_DIRS);
const MAX_SCRIPTS = 40;
const MAX_COMMAND_CHARS = 200;
const MAX_TREE_ENTRIES = 80;
// Of the dot-directories only `.github` says something about how the project is checked (its workflows); every other
// one is tool state the model has no use for.
const KEPT_DOT_DIRS = new Set([".github"]);

const toSlash = (p) => String(p).replace(/\\/g, "/");

function uniqueStrings(values) {
  const out = [];
  const seen = new Set();
  for (const v of values) {
    const s = String(v ?? "");
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** `package.json` scripts as name -> command string, in file order; anything unreadable is `{}`. */
function readScripts(root) {
  if (!root) return {};
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  } catch {
    return {};
  }
  const scripts = pkg && typeof pkg === "object" ? pkg.scripts : null;
  if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return {};
  const entries = [];
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== "string") continue;
    entries.push([name, command.slice(0, MAX_COMMAND_CHARS)]);
    if (entries.length >= MAX_SCRIPTS) break;
  }
  // fromEntries defines own data properties, so a script named `__proto__` stays a script, never a prototype.
  return Object.fromEntries(entries);
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** One directory's entries: directories first, then files, each in code-unit order (stable on every platform). */
function listLevel(absDir) {
  let entries;
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return null; // unreadable or missing: skipped, never thrown
  }
  const dirs = [];
  const files = [];
  for (const e of entries) {
    // An ignored NAME is skipped whatever its type: in a git worktree `.git` is a FILE pointing at the main
    // repository, and it is the same noise as the directory.
    if (IGNORED.has(e.name)) continue;
    if (e.isDirectory()) {
      if (e.name.startsWith(".") && !KEPT_DOT_DIRS.has(e.name)) continue;
      dirs.push(e);
    } else {
      files.push(e);
    }
  }
  dirs.sort(byName);
  files.sort(byName);
  return { dirs: dirs.map((e) => e.name), files: files.map((e) => e.name) };
}

/** The tree to depth two, breadth-first, at most 80 entries: root entries, then each root directory's children. */
function readTree(root) {
  if (!root) return [];
  const out = [];
  const push = (rel) => {
    if (out.length >= MAX_TREE_ENTRIES) return false;
    out.push(rel);
    return true;
  };
  const top = listLevel(root);
  if (!top) return [];
  for (const d of top.dirs) if (!push(`${d}/`)) return out;
  for (const f of top.files) if (!push(f)) return out;
  for (const d of top.dirs) {
    const level = listLevel(path.join(root, d));
    if (!level) continue;
    for (const c of level.dirs) if (!push(`${d}/${c}/`)) return out;
    for (const c of level.files) if (!push(`${d}/${c}`)) return out;
  }
  return out;
}

/**
 * Lexical containment, decided BEFORE anything touches the disk: a path that resolves outside the workspace is
 * reported `exists: false` and is never stat'ed — the facts describe this workspace and nothing else on the machine.
 */
function insideWorkspace(root, abs) {
  if (!root) return false;
  const resolved = path.resolve(abs);
  if (resolved === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return resolved.startsWith(prefix);
}

function referencedPaths(root, roughTask) {
  const out = [];
  const seen = new Set();
  for (const raw of extractReferencedPaths(roughTask)) {
    const shown = toSlash(raw);
    if (seen.has(shown)) continue;
    seen.add(shown);
    let exists = false;
    if (root) {
      const abs = isAbsolutePath(raw) ? path.resolve(raw) : path.resolve(resolveReferencedPath(raw, root, path.join));
      if (insideWorkspace(root, abs)) {
        try {
          exists = fs.existsSync(abs);
        } catch {
          exists = false;
        }
      }
    }
    out.push({ path: shown, exists });
  }
  return out;
}

function readDirectives(roughTask) {
  const { forbidden, allowed } = extractPathDirectives(roughTask);
  return {
    forbidden: uniqueStrings(forbidden.map((d) => d.path)),
    allowed: uniqueStrings(allowed.map((d) => d.path)),
    targeted: uniqueStrings(extractTargetedPaths(roughTask).map((d) => d.path)),
    contested: contestedPaths(roughTask)
  };
}

function safeGate(root) {
  if (!root) return null;
  try {
    return inferGateCommand(root) ?? null;
  } catch {
    return null;
  }
}

/**
 * The facts of `refine`: `{ gate, scripts, tree, paths, directives }` — read-only, bounded, no model, no environment
 * value, no file content. The key order is part of the contract (the card renderer and the orchestrator read it).
 */
export function gatherFacts(workspaceRoot, roughTask) {
  const given = String(workspaceRoot ?? "");
  // An empty root must not silently become the process cwd through path.resolve("").
  const root = given ? path.resolve(given) : "";
  const task = String(roughTask ?? "");
  return {
    gate: safeGate(root),
    scripts: readScripts(root),
    tree: readTree(root),
    paths: referencedPaths(root, task),
    directives: readDirectives(task)
  };
}
