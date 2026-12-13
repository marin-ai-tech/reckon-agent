// SPDX-License-Identifier: AGPL-3.0-or-later
// The Agent Skills standard (https://agentskills.io) — a skill is a DIRECTORY whose `SKILL.md` carries YAML
// frontmatter, alongside optional `scripts/`, `references/`, `assets/` (and, as the CodeAlive collection uses
// them, `workflows/`). Originally Anthropic's, now an open standard implemented by Claude Code, Cursor, Codex,
// Copilot, Gemini CLI, OpenCode and others.
//
// WHY THIS IS A SECOND MECHANISM RATHER THAN A REWRITE OF skills-learn.mjs. Our own skills are LEARNED: distilled
// only from a run that PASSED its objective gate, promoted by a human, and injected whole because a proven
// procedure is evidence. A standard skill is AUTHORED: someone wrote it, and no gate stands behind it. Merging
// the two into one injection would quietly launder authored prose into the slot reserved for gate-proven
// procedure — the exact distinction this engine exists to keep. So they stay separate and are labelled
// differently where the model reads them.
//
// PROGRESSIVE DISCLOSURE IS THE POINT, not a nicety. The standard's three stages are what make it cheap to have
// many skills on hand: name+description at startup (~100 tokens each), the SKILL.md body only when a task
// matches, bundled resources only when the body points at them. We had no equivalent — our learned skills are
// selected by keyword scoring and injected whole — so this module implements the stages rather than flattening
// them, and the engine's own measured history is the reason: heavy always-on directives were net-negative twice
// (v1.15/v1.17) and were rolled back. A skill that costs nothing until it is relevant does not repeat that.
import fs from "node:fs";
import path from "node:path";

export const RESOURCE_DIRS = ["workflows", "references", "scripts", "assets"];
const NAME_MAX = 64;
const DESCRIPTION_MAX = 1024;
const COMPATIBILITY_MAX = 500;

// The spec, exactly: 1–64 chars, lowercase alphanumerics and hyphens, no leading/trailing hyphen, no `--`.
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Validate a skill `name` against the spec. Returns a reason string, or null when valid. */
export function skillNameProblem(name) {
  const n = String(name ?? "");
  if (!n) return "name is required";
  if (n.length > NAME_MAX) return `name is ${n.length} characters (max ${NAME_MAX})`;
  if (n.includes("--")) return "name must not contain consecutive hyphens";
  if (n.startsWith("-") || n.endsWith("-")) return "name must not start or end with a hyphen";
  if (!NAME_RE.test(n)) return "name may only contain lowercase letters, numbers and hyphens";
  return null;
}

/**
 * Parse SKILL.md frontmatter. A deliberately small YAML subset — `key: value` plus a one-level nested map for
 * `metadata:` — because the spec's frontmatter is exactly that shape and a full YAML parser would be a
 * dependency this engine does not take. Anything it cannot parse is left out rather than guessed at.
 */
export function parseSkillFile(text) {
  const src = String(text ?? "");
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { frontmatter: {}, metadata: {}, body: src.trim() };
  const meta = {};
  const nested = {};
  let nestingKey = null;
  for (const raw of m[1].split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indented = /^\s/.test(raw);
    const kv = raw.trim().match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const [, key, valueRaw] = kv;
    const value = valueRaw.replace(/^["']|["']$/g, "").trim();
    if (indented && nestingKey) {
      nested[key] = value;
      continue;
    }
    nestingKey = value === "" ? key.toLowerCase() : null;
    if (value !== "") meta[key.toLowerCase()] = value;
  }
  return {
    frontmatter: meta,
    metadata: nested,
    body: (m[2] ?? "").trim()
  };
}

/** Spec conformance for one parsed skill. Returns a list of problems (empty when valid). */
export function skillProblems({ frontmatter = {}, metadata = {}, dirName = null } = {}) {
  const problems = [];
  const nameIssue = skillNameProblem(frontmatter.name);
  if (nameIssue) problems.push(nameIssue);
  // "Must match the parent directory name" — a mismatch is how a skill gets referenced by a name that resolves
  // to a different directory, so it is a hard error rather than a nicety.
  if (dirName && frontmatter.name && frontmatter.name !== dirName) {
    problems.push(`name "${frontmatter.name}" does not match its directory "${dirName}"`);
  }
  const description = String(frontmatter.description ?? "");
  if (!description.trim()) problems.push("description is required");
  else if (description.length > DESCRIPTION_MAX) problems.push(`description is ${description.length} characters (max ${DESCRIPTION_MAX})`);
  const compat = String(frontmatter.compatibility ?? "");
  if (compat && compat.length > COMPATIBILITY_MAX) problems.push(`compatibility is ${compat.length} characters (max ${COMPATIBILITY_MAX})`);
  for (const [k, v] of Object.entries(metadata ?? {})) {
    if (typeof v !== "string") problems.push(`metadata.${k} must be a string`);
  }
  return problems;
}

/** The bundled resources a skill directory actually carries, one level deep as the spec recommends. */
export function listSkillResources(dir, { fsImpl = fs, maxPerDir = 40 } = {}) {
  const out = [];
  for (const sub of RESOURCE_DIRS) {
    let names = [];
    try {
      names = fsImpl.readdirSync(path.join(dir, sub));
    } catch {
      continue;
    }
    for (const name of names.slice(0, maxPerDir)) {
      if (name.startsWith(".")) continue;
      out.push(`${sub}/${name}`);
    }
  }
  return out;
}

/**
 * Discover standard skills across roots. Later roots win on a name collision, so a project's own
 * `.reckon/skills/<name>/SKILL.md` overrides a bundled skill of the same name — the operator's copy is the
 * one they can edit, so it is the one that should take effect.
 * Invalid skills are REPORTED, never silently dropped: a skill that fails validation and vanishes looks
 * identical to one that was never installed, which is the failure mode this project keeps closing.
 */
export function discoverStandardSkills(roots, { fsImpl = fs } = {}) {
  const byName = new Map();
  const invalid = [];
  for (const root of roots ?? []) {
    if (!root) continue;
    let entries = [];
    try {
      entries = fsImpl.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = path.join(root, entry.name);
      const file = path.join(dir, "SKILL.md");
      let text;
      try {
        text = fsImpl.readFileSync(file, "utf8");
      } catch {
        continue; // a directory without SKILL.md is not a skill, not an error
      }
      const parsed = parseSkillFile(text);
      const problems = skillProblems({ ...parsed, dirName: entry.name });
      if (problems.length > 0) {
        invalid.push({ dir, name: entry.name, problems });
        continue;
      }
      byName.set(parsed.frontmatter.name, {
        name: parsed.frontmatter.name,
        description: parsed.frontmatter.description,
        license: parsed.frontmatter.license ?? null,
        compatibility: parsed.frontmatter.compatibility ?? null,
        metadata: parsed.metadata,
        dir,
        root,
        resources: listSkillResources(dir, { fsImpl })
      });
    }
  }
  return { skills: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), invalid };
}

/**
 * STAGE 1 of progressive disclosure: name + description only, plus what each skill carries, so the model can
 * tell whether reading further is worth a turn. Deliberately NOT the body — that is stage 2, and loading every
 * body up front is the always-on directive weight this engine has measured to be net-negative.
 */
export function renderSkillIndex(skills, { maxDescription = 400 } = {}) {
  if (!skills?.length) return "";
  const lines = skills.map((s) => {
    const desc = String(s.description ?? "").replace(/\s+/g, " ").slice(0, maxDescription);
    const extra = s.resources.length ? ` [also carries: ${s.resources.slice(0, 6).join(", ")}${s.resources.length > 6 ? ", …" : ""}]` : "";
    return `- \`${s.name}\` — ${desc}${extra}`;
  });
  return (
    "Available skills (Agent Skills standard). These are AUTHORED procedures, not gate-proven ones: treat them " +
    "as guidance and let the check still decide. You are reading names and descriptions only — if one matches " +
    "the task, call `skill_read` with its name to load the full instructions, then read any resource it points " +
    "at (e.g. `bug-fix-protocol/workflows/x.md`) the same way. Do not load one that does not apply.\n\n" +
    `${lines.join("\n")}`
  );
}

/**
 * Resolve a `skill_read` reference (`name` or `name/sub/file.md`) to an absolute path inside one of the roots.
 * Path confinement is the whole job here: skills live OUTSIDE the workspace, so this is the one place where a
 * model-supplied string reaches a filesystem read that `withinWorkspace` does not cover.
 */
export function resolveSkillRef(skills, ref) {
  const raw = String(ref ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!raw) return { error: "Missing skill reference — pass a skill name, or `name/resource.md`." };
  const [name, ...rest] = raw.split("/");
  const skill = (skills ?? []).find((s) => s.name === name);
  if (!skill) {
    const known = (skills ?? []).map((s) => s.name).join(", ");
    return { error: `Unknown skill "${name}".${known ? ` Available: ${known}` : ""}` };
  }
  const relative = rest.length === 0 ? "SKILL.md" : rest.join("/");
  if (relative.split("/").some((seg) => seg === ".." || seg === "")) {
    return { error: "Invalid skill resource path." };
  }
  const abs = path.resolve(skill.dir, relative);
  const base = path.resolve(skill.dir);
  // A symlink or a crafted segment must not escape the skill directory.
  if (abs !== base && !abs.startsWith(base + path.sep)) {
    return { error: "Skill resource path escapes its skill directory." };
  }
  return { skill, path: abs, relative };
}
