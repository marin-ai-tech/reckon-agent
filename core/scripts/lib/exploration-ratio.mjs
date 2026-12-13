// SPDX-License-Identifier: AGPL-3.0-or-later
// EXPLORATION-TO-EDIT RATIO (benchmark T02 collapse analysis).
//
// The measured finding: T02 is the only task in the corpus that ever collapses, and the collapses are NOT budget
// exhaustion. The failing run had MORE iterations than the passing one and spent them reading:
//
//   run          score   iter   edits   reads   searches   explore:edit
//   3.42.1 r1     6/7      44      14       8          2       0.7 : 1
//   3.31.0        6/7     137      36       3          3       0.2 : 1
//   3.42.1 r3     6/7     156      30      19         12       1.0 : 1
//   3.42.1 r2     1/7      58       2      50         24      37   : 1
//   3.32.0 r3     1/7      26       0       4          9        inf
//
// WHY THE EXISTING GUARD DOES NOT SEE IT. `stuckWindow` aborts after ~10 iterations with no edit, and the loop
// detector nudges on repeated identical calls. Both measure a CONSECUTIVE STREAK. r2 applied two edits somewhere
// in its 58 iterations, and each one reset the streak — so a run at 37:1 never tripped a streak guard even once.
// The failure mode is a RATIO, and nothing was measuring one.
//
// THE THRESHOLD IS DELIBERATELY LOOSE. Every passing run in the corpus sits at or below 1.0:1; the failures are
// at 37:1 and infinity. Anything from 3 to 20 separates them, so the default is 8 — eight times worse than the
// WORST passing run, and still four times better than the best failing one. Tuning it to the boundary would be
// fitting five data points; a false trip costs a real run, so the loose end is the right one to be on.

export const DEFAULT_EXPLORATION_RATIO = 8;
// Below this many read/search calls the ratio is noise: a task that reads four files and edits one is 4:1 and
// entirely healthy. Both corpus successes with few edits (r1 at 10 calls, 3.31.0 at 6) never reach the floor.
export const EXPLORATION_FLOOR = 12;
// reproduce / tdd / bugfix legitimately read and run a repro BEFORE the first source edit — the same reason
// `stuckWindow` widens for them. A higher floor, not a disabled check.
export const EXPLORATION_FLOOR_VERIFY_FIRST = 20;

/** RECKON_EXPLORATION_RATIO: the limit; 0 disables the guard entirely. */
export function resolveExplorationRatio(env = process.env) {
  const raw = String(env?.RECKON_EXPLORATION_RATIO ?? "").trim();
  if (raw === "") return DEFAULT_EXPLORATION_RATIO;
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_EXPLORATION_RATIO;
  return n; // 0 = off
}

/**
 * Read+search calls per applied edit. Zero edits divides by one, so "12 reads and nothing to show" scores 12
 * rather than infinity — the guard needs an orderable number, not a special case.
 */
export function explorationRatio({ reads = 0, searches = 0, edits = 0 } = {}) {
  const explored = (Number(reads) || 0) + (Number(searches) || 0);
  return explored / Math.max(1, Number(edits) || 0);
}

/**
 * Whether this run is researching instead of changing. Write runs only, past a volume floor, and only when the
 * guard is armed. Pure — the caller supplies the counters.
 */
export function explorationStalled({ reads = 0, searches = 0, edits = 0, limit = DEFAULT_EXPLORATION_RATIO, verifyFirst = false } = {}) {
  if (!(limit > 0)) return false;
  const explored = (Number(reads) || 0) + (Number(searches) || 0);
  const floor = verifyFirst ? EXPLORATION_FLOOR_VERIFY_FIRST : EXPLORATION_FLOOR;
  if (explored < floor) return false;
  return explorationRatio({ reads, searches, edits }) > limit;
}

/**
 * The turn the model gets. It states the measurement rather than scolding, names what is about to be constrained,
 * and — this matters — says exactly how to lift it, because a constraint with no exit is how a run stalls.
 */
export function explorationDirective({ reads = 0, searches = 0, edits = 0, limit = DEFAULT_EXPLORATION_RATIO } = {}) {
  const explored = (Number(reads) || 0) + (Number(searches) || 0);
  const ratio = explorationRatio({ reads, searches, edits });
  return (
    `STOP RESEARCHING — you are ${ratio.toFixed(0)}:1 on exploration. This run has made ${reads} file read(s) and ` +
    `${searches} search(es) for ${edits} applied edit(s); a healthy run of this task sits near 1:1, and past ` +
    `${limit}:1 no run in the measured corpus has ever recovered by reading more.\n` +
    "You already know enough to be wrong usefully. Apply the SMALLEST edit you believe is correct NOW — one " +
    "concrete change to one file — and let the result tell you what you got wrong. If you genuinely cannot name a " +
    "target, say so and finish with what you found; do not spend the rest of the budget confirming it.\n" +
    "Until an edit lands, whole-file reads return a DEFINITION OUTLINE instead of full text. Range reads " +
    "(start_line/end_line) and code_search still return verbatim text, so nothing you need to make an edit is out " +
    "of reach — only the flood is."
  );
}
