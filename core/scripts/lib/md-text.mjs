// SPDX-License-Identifier: AGPL-3.0-or-later

// FEEDBACK (benchmark T01 — markdown emphasis silently disarms brief matchers): the brief said
// "Create a **new** test file in `client/`" and taskMentionsTests saw the token `**new**`, which its
// filler word-list could never contain — so the brief read as "never asked for tests": the missing-tests
// hold (EM1) was disarmed and a false "scope creep" advisory fired on the correctly-created test file.
// The category is bigger than one function: EVERY multi-token keyword sequence over brief/summary prose
// (`only\s+python`, `do\s+not\s+edit`, `no\s+edits\s+were\s+applied`, `add\s+\w+\s+tests`) breaks the
// same way, because `\s+`/`\w+` cannot cross `**`/`*`/backticks. The tester's rule, adopted verbatim:
// NORMALISE the text before matching — never grow the word lists (they'd never be complete, and emphasis
// forms aren't words).
//
// Deliberately NOT a markdown parser — three hard constraints keep it safe for the texts we match:
//   • underscores are LEFT ALONE — stripping `_`/`__` would weld `snake_case` / `__init__.py` into
//     different tokens (the tester's dispatched fix made the same call);
//   • a span never crosses a newline — a bullet list's `* item` asterisks are LIST MARKERS, and a
//     cross-line "italic" match would weld two bullets together (briefParts counts those lines);
//   • an opener followed by whitespace or a closer preceded by whitespace is not emphasis (CommonMark),
//     which keeps `2 * 3`, `a * b * c` and glob spellings like `*.js` intact.
// Idempotent in practice: after one pass no paired markers remain, so double application is harmless.
export function stripMarkdownEmphasis(text) {
  let s = String(text ?? "");
  if (!/[*`]/.test(s)) return s;
  s = s.replace(/\*\*(?![\s*])([^*\n]+?)(?<![\s*])\*\*/g, "$1");
  s = s.replace(/(?<!\*)\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?!\*)/g, "$1");
  s = s.replace(/`([^`\n]+)`/g, "$1");
  return s;
}
