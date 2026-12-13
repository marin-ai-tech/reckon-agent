// SPDX-License-Identifier: AGPL-3.0-or-later

// FEEDBACK (audit A/B — monolith / duplication): the companion wired ~10 uniform structural scanners as a wall of
// identical `try { X = scanChangedFiles(ws, changed, detectFn[, extRe]) } catch { X = [] }` blocks — the exact
// repetition the audit flagged (adding one meant editing several places in lockstep). This is the declarative
// alternative: a table of { id, fn, extRe?, game? } entries and one runner. Behavior is byte-identical to the old
// blocks — same detect fn, same extension filter, same best-effort catch→[], and the same game-profile gate (a
// game-only scanner returns [] when game scanners are off, matching the old `if (runGameScanners)` skip that left
// the []-initialized variable untouched).
//
// The ENTRIES live in the companion (where the detect fns are imported); this module is the pure, testable runner.
// The bespoke per-file scanners (removed-tests, lookup-table, hollow-test, god-file — each with custom HEAD+current
// reads and filters) are intentionally NOT in this table; they don't fit the uniform shape and stay inline.

export function runScanners(entries, { workspaceRoot, changed, game = true, scanImpl }) {
  const out = {};
  for (const entry of entries) {
    if (entry.game && !game) {
      out[entry.id] = []; // game-profile off → same as the old `if (runGameScanners)` skip (var stays [])
      continue;
    }
    try {
      out[entry.id] = scanImpl(workspaceRoot, changed, entry.fn, entry.extRe);
    } catch {
      out[entry.id] = []; // best-effort — never fail the run on a scan
    }
  }
  return out;
}
