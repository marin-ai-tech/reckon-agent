// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK ET (extended, operator design): advanced agents keep project RULES — conventions and anti-patterns
// — in a dedicated rules folder that the agent reads on every run (Cursor `.cursor/rules`, Aider
// CONVENTIONS.md, etc.). This module gives the Reckon plugin the same: a `.reckon/rules/` folder of `.md`
// files loaded into the agent's cacheable prefix. When the folder is absent we WRITE a task-aware starter
// `anti-patterns.md` (on a write task) so the project gets a persistent, user-editable rules file — and the
// agent is never without anti-pattern awareness. Operator caveats are baked into the starter text: only when
// the task does not dictate otherwise; reduce locally and safely; never over-engineer.

import fs from "node:fs";
import path from "node:path";

import { scanFileForRisks } from "./risk-scan.mjs";

const RULES_DIR = path.join(".reckon", "rules");
const STARTER_FILE = "anti-patterns.md";
const MAX_RULES_CHARS = 8000;

function rulesDirPath(workspaceRoot) {
  return path.join(workspaceRoot, RULES_DIR);
}

// v3.161.0: the same screen `AGENTS.md` has had since the opencode adoption. `.reckon/rules/*.md` arrives with a
// checkout exactly as `AGENTS.md` does, and it lands in a stricter place — the cacheable prefix, labelled
// "project rules". A file that carries an override phrase is skipped OUT LOUD (the caller prints `skipped`),
// never injected. Screening is not proof; unscreened injection into the prefix is worse.
const carriesInjectionMarkers = (name, raw) =>
  scanFileForRisks(name, "", raw).some((r) => r.kind === "prompt-injection marker in content");

// Load every `*.md` under `.reckon/rules/`, concatenated (sorted for stable ordering). Returns
// { text, files, skipped } or null when the folder is absent/empty — `skipped` names the files screened out.
export function loadProjectRules(workspaceRoot) {
  let entries;
  try {
    entries = fs.readdirSync(rulesDirPath(workspaceRoot));
  } catch {
    return null;
  }
  const mdFiles = entries.filter((f) => /\.md$/i.test(f)).sort();
  if (mdFiles.length === 0) return null;
  const parts = [];
  const files = [];
  const skipped = [];
  for (const f of mdFiles) {
    try {
      const t = fs.readFileSync(path.join(rulesDirPath(workspaceRoot), f), "utf8").trim();
      if (!t) continue;
      if (carriesInjectionMarkers(f, t)) {
        skipped.push(f);
        continue;
      }
      parts.push(t);
      files.push(f);
    } catch {
      /* skip unreadable */
    }
  }
  const text = parts.join("\n\n");
  if (!text && skipped.length === 0) return null;
  return { text, files, skipped };
}

// The default anti-pattern + clean-code rules, written when the project has none. Task-aware: adds the
// dual-backend parity rule when the task clearly spans two runtimes. Encodes the operator's caveats verbatim.
// The clean-code principles are a condensed adaptation of Robert C. Martin's "Clean Code" (via
// luongnv89/claude-howto clean-code-rules.md) — kept terse so the cacheable prefix stays lean.
export function defaultAntiPatternRulesMarkdown(taskText = "") {
  const t = String(taskText ?? "");
  const dualBackend = /\bpython\b|\.py\b/i.test(t) && /\bnode\b|\bjavascript\b|\.[cm]?[jt]sx?\b/i.test(t);
  const lines = [
    "# Project rules: clean code & anti-patterns",
    "",
    "_Auto-generated default (condensed from Clean Code / clean-code-rules). Edit freely — the agent reads",
    "every `.md` in `.reckon/rules/` on each run._",
    "",
    "Apply these ONLY when the task does not dictate otherwise, and only when a change is local and safe.",
    "Do not over-engineer, and do not refactor the whole project on a whim.",
    "",
    "## Don't make the codebase worse than you found it (Boy Scout rule)",
    "- Leave the code at least as clean as you found it; reduce a local mess when it's safe.",
    "- **DRY** — no duplicated logic/tests. **KISS** — avoid unnecessary complexity. **YAGNI** — don't build",
    "  for hypothetical futures.",
    "- Prefer a new **cohesive module/file** for new functionality over appending to an already-large file",
    "  (roughly >1500 lines) — keep files small and focused; a smaller surface is safer to edit.",
    "- When you split EXISTING code/tests out into a new file, **MOVE** it (delete it from the original) — do",
    "  NOT leave a copy in both places. A split is a move, not an add.",
    "- Don't increase **coupling** where the new code can stand alone; favour composition over inheritance.",
    "- Never delete or weaken an existing passing test, and never reduce the project's test count.",
    "- Never comment out code to 'keep' it — delete it (version control has the history).",
    "",
    "## Names & functions",
    "- Intention-revealing names: classes are nouns, methods are verbs; pronounceable and searchable.",
    "- Keep functions **small** and doing **one thing** (single responsibility), at one level of abstraction.",
    "- Limit arguments (0–2 ideal, 3 max); avoid boolean flag arguments; separate commands from queries.",
    "",
    "## Comments & errors",
    "- Prefer self-explanatory code over comments; a needed comment often signals code that should be refactored.",
    "- Use exceptions, not error codes/flags; put context in the message. Don't return or pass `null`.",
    "",
    "## Code smells to avoid",
    "- Long functions/classes, duplicate code, dead code (unused vars/functions/params), long parameter lists,",
    "  feature envy / inappropriate intimacy between classes, temporary fields used only sometimes.",
    "",
    "## Tests",
    "- If the task asks for tests, write them for the new behaviour BEFORE finishing (don't leave them last).",
    "- F.I.R.S.T. (Fast, Independent, Repeatable, Self-validating, Timely); Arrange-Act-Assert; one concept per",
    "  test; readable names. Use the target language's idioms and mirror an existing test in the same suite.",
    "- Node tests use the `node:test` idiom — `import test from 'node:test'` + `test('name', () => {…})` (or",
    "  `it`), NOT a hand-rolled `function testX()` + throw + `process.exit` runner; the latter is invisible to",
    "  `node --test` discovery and the test scanners. Match the existing `*.test.mjs` files.",
    "",
    "## When something is unspecified — don't silently guess",
    "- For a non-obvious decision the task didn't pin down (a serialization key, a name, a contract shape, a",
    "  test framework/idiom), FOLLOW the existing convention — mirror a neighbouring file. If you still must",
    "  choose, pick a sensible default AND record it in your final summary under `Assumptions:`. If a decision",
    "  is genuinely BLOCKING (you can't proceed correctly without it), state it as an open question rather than",
    "  guessing. Don't ask about routine defaults — only real, blocking ambiguity.",
    "",
    "## Refactoring",
    "- Refactor in small steps with tests passing before AND after; don't mix a big refactor into a feature.",
    "",
    "## Automate repetitive work with a throwaway script",
    "- When a task means the SAME mechanical change across many files/sites (a rename, a codemod, a bulk format",
    "  fix), or generating code from a schema/spec, or transforming a data file — write a SHORT throwaway script",
    "  and RUN it (write_file + run_command), verify the result, then delete the scratch script before finishing.",
    "  Match the project's language so it just runs. A 10-line script beats 40 hand edits — fewer mistakes, and",
    "  the diff is the real change, not the tool. (For a one-off only; don't add a permanent tool the task didn't ask for.)"
  ];
  if (dualBackend) {
    lines.push(
      "",
      "## Multi-backend parity",
      "- This project has parallel backends. Mirror every change — code AND tests — in BOTH; don't leave one",
      "  side updated and the other stale. Run both suites from a clean state before finishing."
    );
  }
  return `${lines.join("\n")}\n`;
}

// Return the project's rules, creating the starter file first when none exist. The starter is only WRITTEN on
// a write task (we don't scaffold files into a repo during a read-only run); a read-only run still gets the
// default text in-memory via `rulesTextFor`.
export function ensureProjectRules(workspaceRoot, taskText, { write = false } = {}) {
  const existing = loadProjectRules(workspaceRoot);
  if (existing) return existing;
  if (!write) return null;
  try {
    fs.mkdirSync(rulesDirPath(workspaceRoot), { recursive: true });
    fs.writeFileSync(path.join(rulesDirPath(workspaceRoot), STARTER_FILE), defaultAntiPatternRulesMarkdown(taskText), "utf8");
  } catch {
    return null;
  }
  return loadProjectRules(workspaceRoot);
}

// The rules to inject for this run — `{ text, skipped }`: the project's own rules if present, else the (ephemeral)
// task-aware default, so the agent always has anti-pattern awareness even when nothing was written to disk.
// `skipped` names the workspace files screened out for injection markers, for the caller to say so.
export function rulesFor(workspaceRoot, taskText, { write = false } = {}) {
  const ensured = ensureProjectRules(workspaceRoot, taskText, { write });
  const skipped = ensured?.skipped ?? [];
  if (ensured?.text) return { text: ensured.text, skipped };
  return { text: defaultAntiPatternRulesMarkdown(taskText), skipped };
}

export function rulesTextFor(workspaceRoot, taskText, { write = false } = {}) {
  return rulesFor(workspaceRoot, taskText, { write }).text;
}

// Format the rules for the system prefix (capped so a big rules folder can't bloat the cacheable prefix).
export function renderRulesPreamble(rulesText) {
  const text = String(rulesText ?? "").trim();
  if (!text) return "";
  const body = text.length > MAX_RULES_CHARS ? `${text.slice(0, MAX_RULES_CHARS)}\n…(rules truncated)` : text;
  return `Project rules (.reckon/rules/) — follow these conventions and AVOID these anti-patterns:\n\n${body}`;
}
