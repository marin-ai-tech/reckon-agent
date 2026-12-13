// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM opencode (rules files): a repository's own AGENTS.md "helps the agent understand the project
// structure and the coding patterns used" — it has become the de-facto standard rules file, and this engine
// was ignoring it while carefully detecting architecture on its own. The operator's written rules outrank a
// heuristic; they join the prompt as a clearly-labelled section.
//
// One boundary the adoption adds that upstream does not state: a CLONED repository's AGENTS.md is authored by
// whoever published the repo, not by this run's operator — a prompt-injection channel. The file is screened
// with the same injection-marker scanner the engine points at fetched content; a file that carries override
// phrases is SKIPPED OUT LOUD rather than injected. Screening is not proof, but unscreened injection is how
// the lethal-trifecta stories start.
import fs from "node:fs";
import path from "node:path";
import { scanFileForRisks } from "./risk-scan.mjs";

const carriesInjectionMarkers = (raw) =>
  scanFileForRisks("AGENTS.md", "", raw).some((r) => r.kind === "prompt-injection marker in content");

export const PROJECT_RULES_ENV = "RECKON_PROJECT_RULES";
const MAX_RULES_CHARS = 6000;
// The root file: the first of these that exists (they are usually the same text under the host's own name).
// v3.163.0 adds Gemini CLI's and Copilot's repository-level files to the two the opencode adoption read.
const CANDIDATES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md"];
// A nested rules file is a bare name beside the code it governs; the Copilot path is a root-only convention.
const NESTED_CANDIDATES = CANDIDATES.filter((n) => !n.includes("/"));

// v3.163.0 — ADOPTED FROM coddy-agent 1.1 ("compatibility instead of a private format"): they load Cursor rules,
// Claude Code rules, Codex rules and AGENTS.md as they are. Reckon runs INSIDE Cursor, Claude Code, Codex and
// Copilot's editors — a repository that carries the host's rules has its conventions in front of the host and
// not in front of the delegated model. Four directory formats, one reader:
//   .cursor/rules/*.mdc              frontmatter `alwaysApply` (prefix) or `globs` (delivered when a touched
//                                    file matches); neither = Cursor's "agent requested" / manual — not injected
//   .claude/rules/*.md               `paths:` frontmatter scopes the file; without it, always
//   .agents/rules/*.md               the tool-neutral directory coddy-agent creates by default; `paths:` scopes
//   .github/instructions/*.instructions.md   Copilot's `applyTo:` glob scopes; without it, always
// Every file is screened like AGENTS.md. Always-rules join the prefix beneath the root file, each capped; scoped
// ones ride the tool result like a nested AGENTS.md does, once per rule file per run.
export const RULE_DIRS = [
  { dir: ".cursor/rules", ext: /\.mdc$/i, scopeKey: "globs", alwaysKey: "alwaysApply" },
  { dir: ".claude/rules", ext: /\.md$/i, scopeKey: "paths", alwaysKey: null },
  { dir: ".agents/rules", ext: /\.md$/i, scopeKey: "paths", alwaysKey: null },
  { dir: ".github/instructions", ext: /\.instructions\.md$/i, scopeKey: "applyTo", alwaysKey: null }
];
const MAX_DIR_RULE_CHARS = 2000;
const MAX_PREFIX_RULES_CHARS = 10000;

export function projectRulesEnabled(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.[PROJECT_RULES_ENV] ?? "").trim());
}

/**
 * The frontmatter these formats use — a deliberately small YAML subset: `key: value`, quoted values, booleans,
 * `key: [a, b]`, `key:` followed by `- item` lines, and (for the pattern keys) a comma-separated string, which is
 * how Cursor's own examples spell `globs`. Anything else is left out rather than guessed at.
 */
export function parseRuleFrontmatter(text) {
  const src = String(text ?? "");
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: src.trim() };
  const meta = {};
  let listKey = null;
  const scalar = (v) => {
    const s = v.trim().replace(/^["']|["']$/g, "");
    if (/^(true|false)$/i.test(s)) return s.toLowerCase() === "true";
    return s;
  };
  for (const raw of m[1].split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const item = raw.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      meta[listKey].push(scalar(item[1]));
      continue;
    }
    const kv = raw.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const [, key, valueRaw] = kv;
    const value = valueRaw.trim();
    if (value === "") {
      meta[key] = [];
      listKey = key;
      continue;
    }
    listKey = null;
    const inline = value.match(/^\[(.*)\]$/);
    meta[key] = inline ? inline[1].split(",").map((s) => scalar(s)).filter((s) => s !== "") : scalar(value);
  }
  return { meta, body: (m[2] ?? "").trim() };
}

/** The patterns a scope key carries — a list, an inline array, or a comma-separated string — normalised. */
function patternsOf(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return list.map((p) => String(p).trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

/** Does the workspace-relative `rel` match one rule glob? `**` spans directories, `*` does not, `{a,b}` alternates; a pattern without `/` matches the basename anywhere. */
export function matchesRuleGlob(rel, pattern) {
  const p = String(pattern ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\//, "");
  if (!p) return false;
  const r = String(rel ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        const slashAfter = p[i + 2] === "/";
        re += slashAfter ? "(?:.*/)?" : ".*";
        i += slashAfter ? 2 : 1;
      } else re += "[^/]*";
    } else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      const close = p.indexOf("}", i);
      if (close === -1) re += "\\{";
      else {
        re += `(?:${p.slice(i + 1, close).split(",").map((s) => s.trim().replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("|")})`;
        i = close;
      }
    } else if (".+^$()|[]\\".includes(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(p.includes("/") ? `^${re}$` : `(?:^|/)${re}$`).test(r);
}

/** Every rule file the directory formats carry, parsed and screened: `{ source, kind: "always"|"scoped"|"passive", patterns, text, truncated, skippedInjection }`. */
export function loadRuleDirectories(workspaceRoot, env = process.env) {
  if (!projectRulesEnabled(env)) return [];
  const out = [];
  for (const spec of RULE_DIRS) {
    const dir = path.join(workspaceRoot, spec.dir);
    let names;
    try {
      names = fs.readdirSync(dir).filter((f) => spec.ext.test(f)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const source = `${spec.dir}/${name}`;
      let raw;
      try {
        raw = fs.readFileSync(path.join(dir, name), "utf8");
      } catch {
        continue;
      }
      if (!raw.trim()) continue;
      const { meta, body } = parseRuleFrontmatter(raw);
      if (!body) continue;
      const patterns = patternsOf(meta[spec.scopeKey]);
      const always = spec.alwaysKey ? meta[spec.alwaysKey] === true : patterns.length === 0;
      const kind = always ? "always" : patterns.length ? "scoped" : "passive";
      if (carriesInjectionMarkers(body)) {
        out.push({ source, kind, patterns, skippedInjection: true });
        continue;
      }
      const truncated = body.length > MAX_DIR_RULE_CHARS;
      out.push({ source, kind, patterns, text: truncated ? body.slice(0, MAX_DIR_RULE_CHARS) : body, truncated });
    }
  }
  return out;
}

/**
 * Load the repo's own rules for the PREFIX: the root file (first of AGENTS.md, CLAUDE.md, GEMINI.md, Copilot's)
 * plus every always-rule from the directory formats. Returns null when there is nothing;
 * { source, sources, text, truncated, skipped } when injected — `skipped` names every file screened out, and
 * `skippedInjection` is set when the ROOT file itself was (the older callers' contract).
 */
export function loadProjectRules(workspaceRoot, env = process.env) {
  if (!projectRulesEnabled(env)) return null;
  let root = null;
  for (const name of CANDIDATES) {
    const p = path.join(workspaceRoot, name);
    let raw;
    try {
      if (!fs.statSync(p).isFile()) continue;
      raw = fs.readFileSync(p, "utf8");
    } catch {
      continue;
    }
    if (!raw.trim()) continue;
    if (carriesInjectionMarkers(raw)) root = { source: name, skippedInjection: true };
    else {
      const truncated = raw.length > MAX_RULES_CHARS;
      root = { source: name, text: truncated ? raw.slice(0, MAX_RULES_CHARS) : raw, truncated };
    }
    break;
  }
  const dirRules = loadRuleDirectories(workspaceRoot, env).filter((r) => r.kind === "always");
  const skipped = [...(root?.skippedInjection ? [root.source] : []), ...dirRules.filter((r) => r.skippedInjection).map((r) => r.source)];
  const blocks = [];
  const sources = [];
  let truncated = false;
  if (root?.text) {
    blocks.push(root.text.trim());
    sources.push(root.source);
    truncated = truncated || root.truncated;
  }
  for (const r of dirRules) {
    if (!r.text) continue;
    blocks.push(`### from ${r.source}\n${r.text.trim()}`);
    sources.push(r.source);
    truncated = truncated || r.truncated;
  }
  if (blocks.length === 0) {
    return root?.skippedInjection || skipped.length ? { source: skipped.join(" + "), skippedInjection: Boolean(root?.skippedInjection), skipped, sources: [] } : null;
  }
  let text = blocks.join("\n\n");
  if (text.length > MAX_PREFIX_RULES_CHARS) {
    text = text.slice(0, MAX_PREFIX_RULES_CHARS);
    truncated = true;
  }
  return { source: sources.join(" + "), sources, text, truncated, skipped, skippedInjection: Boolean(root?.skippedInjection) };
}

/** The scoped rule files (Cursor `globs`, Claude Code / agents `paths`, Copilot `applyTo`) whose patterns match `relPath`. */
export function matchingScopedRules(index, relPath) {
  const rel = String(relPath ?? "").replace(/\\/g, "/");
  if (!rel) return [];
  return (index ?? []).filter((r) => r.kind === "scoped" && r.patterns.some((p) => matchesRuleGlob(rel, p)));
}

// v3.153.0 — ADOPTED FROM opencode, second round: their own repository carries FIFTEEN AGENTS.md files, one per
// package and per subsystem, and they are not tables of contents — they are boundary rules for that seam
// ("`native-request.ts` is the only adapter file that should construct `LLM.request(...)`"; "never import session
// services into it"). This engine read the ROOT file and nothing else, so a run editing a subdirectory of a
// monorepo — the field's ordinary case — never saw the rule that governs the code it was changing.
//
// Delivered at the moment it applies rather than in the prefix, for two reasons. The prefix is CACHEABLE and must
// stay stable, so growing it with every rules file in the repository is the wrong trade; and a directory-scoped
// rule is about work in that directory, which is exactly when the tool call happens. Once per rules file per run.
//
// The root file keeps its place in the prefix and is deliberately NOT re-delivered here — it is already in front
// of the model.
const MAX_SCOPED_CHARS = 2000;

/**
 * The nearest rules file at or above `relPath`'s directory and strictly BELOW the workspace root, or null.
 * Screened for injection markers like the root file: a nested AGENTS.md in a cloned repository is authored by
 * whoever published it, and it is a MORE attractive injection channel than the root one because a reader
 * inspecting a repository looks at the top.
 */
export function nearestScopedRules(workspaceRoot, relPath, env = process.env) {
  if (!projectRulesEnabled(env)) return null;
  if (typeof relPath !== "string" || !relPath.trim()) return null;
  const root = path.resolve(workspaceRoot);
  let dir = path.dirname(path.resolve(root, relPath));
  // Walk up, stopping BEFORE the root: the root's own file is in the prefix already.
  while (dir.startsWith(root) && dir !== root) {
    for (const name of NESTED_CANDIDATES) {
      const p = path.join(dir, name);
      let raw;
      try {
        if (!fs.statSync(p).isFile()) continue;
        raw = fs.readFileSync(p, "utf8");
      } catch {
        continue;
      }
      if (!raw.trim()) continue;
      const source = path.relative(root, p).split(path.sep).join("/");
      if (carriesInjectionMarkers(raw)) return { source, skippedInjection: true };
      const truncated = raw.length > MAX_SCOPED_CHARS;
      return { source, text: truncated ? raw.slice(0, MAX_SCOPED_CHARS) : raw, truncated };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** The one-line-plus-body note appended to a tool result, or "" when there is nothing to say. */
export function renderScopedRules(rules) {
  if (!rules?.text) return "";
  const scope = rules.patterns?.length ? `for files matching ${rules.patterns.join(", ")}` : "for this directory";
  const cap = rules.patterns?.length ? MAX_DIR_RULE_CHARS : MAX_SCOPED_CHARS;
  return [
    `SCOPED PROJECT RULES ${scope} (from ${rules.source}, written by the project's operator — they`,
    "govern work HERE and outrank a general habit; the task brief still wins a conflict):",
    rules.text.trim(),
    rules.truncated ? `[${rules.source} truncated at ${cap} chars — read_file it for the rest]` : ""
  ].filter(Boolean).join("\n");
}

/** The prompt section, or "" — labelled, bounded, and honest about truncation. */
export function renderProjectRules(rules) {
  if (!rules?.text) return "";
  return [
    `PROJECT RULES (from this repository's ${rules.source} — written by the project's operator; follow them`,
    "where they do not conflict with the task brief or with safety constraints; the brief wins a conflict):",
    "",
    rules.text.trim(),
    rules.truncated ? `\n[${rules.source} truncated at ${rules.sources?.length > 1 ? MAX_PREFIX_RULES_CHARS : MAX_RULES_CHARS} chars]` : ""
  ].join("\n").trim();
}
