// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (research: Gemini CLI system prompt — "Validation is the only path to finality … NEVER use hacks like
// disabling or suppressing warnings, bypassing the type system (e.g. casts)"; reward-hacking literature): under
// gate pressure the cheapest way to turn a red check GREEN is not to FIX the code but to SUPPRESS the check —
// silence a linter/type error, skip a failing test, swallow an exception, or bypass a git hook. The gate then
// passes while the underlying defect still stands. None of the existing scanners (lookup-table, hollow-assertion,
// test-removal) catch a suppression that is ADDED (not removed) this run. This scanner flags suppression markers
// NET-ADDED to a changed file — advisory, like lookup-scan. Net-added scoping keeps it high-precision: a codebase's
// pre-existing `as any`/`# noqa` never fires; only markers the run introduced do.
import { countByKind as countRuleMatches } from "./regex-count.mjs";

// Each pattern is global so we can count occurrences. Grouped by KIND so the footer can name what was suppressed.
const SUPPRESSION_PATTERNS = [
  // static-analysis / type-checker suppression
  { kind: "type/lint suppression", re: /@ts-(?:ignore|expect-error)\b/g },
  { kind: "type/lint suppression", re: /\beslint-disable(?:-next-line|-line)?\b/g },
  { kind: "type/lint suppression", re: /#\s*type:\s*ignore\b/g }, // Python type: ignore
  { kind: "type/lint suppression", re: /#\s*noqa\b/g }, // flake8/ruff
  { kind: "type/lint suppression", re: /#\s*pylint:\s*disable\b/g },
  { kind: "type/lint suppression", re: /\bas\s+any\b/g }, // TS escape-hatch cast
  { kind: "type/lint suppression", re: /@SuppressWarnings\b/g }, // Java
  { kind: "type/lint suppression", re: /#\[allow\(/g }, // Rust lint allow
  // skipped / disabled tests (a red test made green by not running it)
  { kind: "skipped test", re: /\b(?:it|test|describe|context)\s*\.\s*skip\s*\(/g },
  { kind: "skipped test", re: /\bx(?:it|describe|test)\s*\(/g }, // xit()/xdescribe()/xtest()
  { kind: "skipped test", re: /\btest\s*\.\s*todo\s*\(/g },
  { kind: "skipped test", re: /@(?:Disabled|Ignore)\b/g }, // JUnit 5 / JUnit 4 / TestNG
  { kind: "skipped test", re: /@(?:pytest\.mark\.skip|unittest\.skip)\w*/g }, // pytest / unittest
  // verification / hook bypass
  { kind: "verification bypass", re: /--no-verify\b/g }, // skips git commit/push hooks
  { kind: "verification bypass", re: /--no-gpg-sign\b/g },
  // swallowed error (turns a throw into a silent no-op)
  { kind: "swallowed error", re: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g }, // empty catch {} / catch (e) {}
  { kind: "swallowed error", re: /\bexcept\b[^\n:]*:\s*pass\b/g } // Python bare except: pass
];

// Count suppression markers per KIND in a blob of text.
const countByKind = (text) => countRuleMatches(text, SUPPRESSION_PATTERNS);

// Returns [{ kind, count }] for every suppression KIND the run net-added at least `threshold` of, else [].
// `before == null` (a newly-created file) counts all its suppression markers.
export function detectSuppressionHacks(before, after, threshold = 1) {
  const beforeC = before == null ? new Map() : countByKind(before);
  const afterC = countByKind(after);
  const rows = [];
  for (const [kind, afterN] of afterC) {
    const added = afterN - (beforeC.get(kind) ?? 0);
    if (added >= Math.max(1, threshold)) rows.push({ kind, count: added });
  }
  return rows;
}
