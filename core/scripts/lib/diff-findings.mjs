// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.174.0 (field, project A run 1 — the 2026-09-23 field feedback R1): what the engine finds in
// the run's DIFF and says in the footer. Run 1 rewrote `findRootDir`, removed the `digest_exists` conflict and wrote
// `packages/server/migrations/0011_review_assistant_digest.sql` — a migration that rebuilt `artifact_versions`
// without its `quality` column — three of seventeen edited files outside the brief's start list, all three reverted
// by the lead by hand, the one finding the lead said "would have gone to prod without the diff review". The risk
// scanners (risk-scan.mjs, whose net-added pattern this follows) knew unsafe eval, a disabled CI, an injection
// phrase and a debug flag — not a migration that drops data — and nothing looked at whether the edits stayed
// inside the places the brief named.
//
// Two findings, two postures. A DESTRUCTIVE MIGRATION is a footer line, a finish hold (agent.mjs) and a verdict
// reason unless the brief asked for it — data dropped is the operator's decision. EDITS OUTSIDE THE BRIEF'S NAMED
// PLACES are a footer line and nothing more: the start list is explicitly "not a scope boundary", so this says
// where to look first and never refuses.

import { looksLikeTestFile } from "./test-hint.mjs";
import { briefParts, briefPartTargets } from "./methodology.mjs";
import { extractReferencedPaths, expandBraceLists } from "./anchor-check.mjs";

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
const basename = (p) => norm(p).split("/").pop() ?? "";

// ── the destructive migration ───────────────────────────────────────────────────────────────────────────────────

const MIGRATION_PATH_RE = /(?:^|\/)(?:migrations?|migrate|alembic\/versions|prisma\/migrations|db\/migrate)\/|(?:^|\/)V\d[\w.]*__[^/]+\.sql$|\.sql$/i;

/** A migration-shaped path: a migrations directory of the common frameworks, a Flyway `V*__*.sql`, any `.sql`. */
export function isMigrationPath(rel) {
  return MIGRATION_PATH_RE.test(norm(rel));
}

const NAME = String.raw`[\w."\`\[\]]+`;
/** Each rule yields the STATEMENT it matched (what the footer prints), SQL and ORM forms. */
export const DESTRUCTIVE_RULES = [
  { kind: "DROP TABLE", re: new RegExp(String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?${NAME}`, "gi") },
  { kind: "DROP COLUMN", re: new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${NAME}\s+DROP\s+(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?${NAME}`, "gi") },
  { kind: "TRUNCATE", re: new RegExp(String.raw`\bTRUNCATE\s+(?:TABLE\s+)?${NAME}`, "gi") },
  { kind: "CREATE TABLE AS SELECT", re: new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}\s+AS\s+SELECT\b`, "gi") },
  { kind: "dropColumn", re: /\.dropColumns?\s*\([^)]*\)/g },
  { kind: "dropTable", re: /\.dropTable(?:IfExists)?\s*\([^)]*\)/g },
  { kind: "op.drop_column", re: /\bop\.drop_column\s*\([^)]*\)/g },
  { kind: "op.drop_table", re: /\bop\.drop_table\s*\([^)]*\)/g },
  { kind: "remove_column", re: /\bremove_column\b[^\n;]*/g },
  { kind: "removeColumn", re: /\.removeColumn\s*\([^)]*\)/g },
  { kind: "RemoveField", re: /\bmigrations\.RemoveField\s*\(/g },
  { kind: "DeleteModel", re: /\b(?:migrations\.)?DeleteModel\s*\(/g }
];

const statementKey = (s) => s.replace(/\s+/g, " ").replace(/[;\s]+$/, "").trim();

/** `Map(statement -> { count, at })` of every destructive statement in a text, `at` its first position. */
function countStatements(text) {
  const out = new Map();
  const src = String(text ?? "");
  for (const rule of DESTRUCTIVE_RULES) {
    for (const m of src.matchAll(rule.re)) {
      const key = statementKey(m[0]);
      if (!key) continue;
      const row = out.get(key) ?? { count: 0, at: m.index };
      row.count += 1;
      row.at = Math.min(row.at, m.index);
      out.set(key, row);
    }
  }
  return out;
}

/**
 * The destructive statements NET-ADDED to migration-shaped files this run. `files` are `{ file, before, after,
 * created }`: `before` is the baseline content, or null when there is none — a created file's baseline is empty by
 * definition; an EDITED file with no baseline counts its whole content and the finding says so (`wholeFile`).
 * Returns `[{ file, statements, wholeFile }]`, statements once each, in the order they appear.
 */
export function destructiveMigrations(files) {
  const out = [];
  for (const entry of Array.isArray(files) ? files : []) {
    const file = norm(entry?.file);
    if (!file || !isMigrationPath(file)) continue;
    const after = countStatements(entry.after);
    if (after.size === 0) continue;
    const hasBaseline = typeof entry.before === "string";
    const before = hasBaseline ? countStatements(entry.before) : new Map();
    const statements = [...after]
      .filter(([stmt, row]) => row.count - (before.get(stmt)?.count ?? 0) >= 1)
      .sort((a, b) => a[1].at - b[1].at) // in the order they appear in the file, not in the rule table
      .map(([stmt]) => stmt);
    if (statements.length === 0) continue;
    out.push({ file, statements, wholeFile: !hasBaseline && !entry.created });
  }
  return out;
}

/** Does the brief name the migration — its file, its directory, or a migration in words (EN/RU)? */
export function briefNamesMigration(briefText, file) {
  const text = String(briefText ?? "").toLowerCase();
  if (!text.trim()) return false;
  if (/\bmigrations?\b/.test(text) || /миграц/.test(text)) return true;
  const rel = norm(file).toLowerCase();
  const base = basename(rel);
  if (base && text.includes(base)) return true;
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  if (dir && (text.includes(`${dir}/`) || text.includes(dir + " ") || text.endsWith(dir))) return true;
  return false;
}

const DROPS_RE = /\b(?:DROP|TRUNCATE)\b|drop_|dropColumn|dropTable|remove_column|removeColumn|RemoveField|DeleteModel/i;

/** The statement that names the loss — a DROP over a rebuild — first; the rest in file order. */
export function headlineStatements(finding) {
  const list = Array.isArray(finding?.statements) ? [...finding.statements] : [];
  const i = list.findIndex((s) => DROPS_RE.test(s));
  if (i > 0) list.unshift(...list.splice(i, 1));
  return list;
}

/** One footer line per finding: `⚠️ destructive migration: <file> — <statement>[; <statement>][ (named by the brief)]`. */
export function describeDestructiveMigration(finding, { namedByBrief = false } = {}) {
  const tail = namedByBrief ? " (named by the brief)" : finding.wholeFile ? " (whole file — no baseline to diff against)" : "";
  return `⚠️ destructive migration: ${finding.file} — ${headlineStatements(finding).join("; ")}${tail}`;
}

// ── the edits outside the places the brief names ────────────────────────────────────────────────────────────────

// A directory the brief names with a trailing slash (`packages/server/migrations/`, `src/server/`): the path readers
// above look for files, and a start list that names a whole directory names everything under it.
const DIRECTORY_MENTION_RE = /(?<![\w./\\-])((?:[\w.-]+\/)+)(?![\w.-])/g;

/** The paths a brief names: its parts' targets, every path-shaped mention and every `dir/` mention, brace lists expanded, de-duplicated. */
export function briefNamedPaths(briefText) {
  const text = expandBraceLists(String(briefText ?? ""));
  const out = new Set();
  for (const part of briefParts(text)) for (const p of briefPartTargets(part).paths) out.add(norm(p));
  for (const p of extractReferencedPaths(text)) out.add(norm(p));
  for (const m of text.replace(/\\/g, "/").matchAll(DIRECTORY_MENTION_RE)) {
    const dir = m[1].replace(/^\.\//, "");
    if (dir && !/^https?:/i.test(dir)) out.add(dir);
  }
  return [...out].filter(Boolean);
}

function namedBy(file, named) {
  const f = norm(file);
  const fb = basename(f);
  for (const n of named) {
    if (!n) continue;
    if (f === n || f.endsWith(`/${n}`)) return true;
    if (basename(n) === fb) return true;
    const dir = n.replace(/\/+$/, "");
    if ((n.endsWith("/") || !/\.[A-Za-z0-9]+$/.test(dir)) && f.startsWith(`${dir}/`)) return true; // a named directory covers what is under it
  }
  return false;
}

/**
 * The run's touched files that no named place of the brief covers — only when the brief names three or more
 * paths (a start list); with fewer, nothing is said. Tests the run created and `excluded` files (the migrations
 * already named as destructive) are left out. Advisory: never a hold, never a verdict.
 */
export function outOfBriefEdits(briefText, touchedFiles, { createdTests = [], excluded = [] } = {}) {
  const named = briefNamedPaths(briefText);
  if (named.length < 3) return [];
  const skip = new Set([...(createdTests ?? []), ...(excluded ?? [])].map(norm));
  const out = new Set();
  for (const f of Array.isArray(touchedFiles) ? touchedFiles : []) {
    const rel = norm(f);
    if (!rel || skip.has(rel)) continue;
    if (namedBy(rel, named)) continue;
    out.add(rel);
  }
  return [...out].sort();
}

/** The footer line, or null when there is nothing to say. */
export function describeOutOfBriefEdits(files) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return null;
  return `ℹ️ ${list.length} edited file(s) no part of the brief names: ${list.join(", ")} — not a defect; review these first.`;
}

/** Created files that are tests — what `outOfBriefEdits` leaves out. */
export function createdTestFiles(createdFiles) {
  return (Array.isArray(createdFiles) ? createdFiles : []).filter((f) => f && looksLikeTestFile(f));
}
