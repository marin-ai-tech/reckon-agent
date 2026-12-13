// SPDX-License-Identifier: AGPL-3.0-or-later
// PROPOSAL 4 (harness, at v3.151.0): "Keep a fixture of summaries from runs whose subject IS the engine."
//
// Three of the five false holds `summaryIsNoteToSelf` shipped with were the SELF-HOSTING case: a run whose work
// is the engine names the engine's machinery because that is the subject, and carries no path, slash, backtick
// or camelCase because it is a sentence of English about a refactor. Every conjunct satisfied honestly.
//
// This project is developed with this project, so these are not exotic strings — they are what its own runs
// finish with, and the material costs nothing to keep because it is generated every day. ANY predicate that
// reads summary prose is run against this file. `summaryIsNoteToSelf` is simply the first one where it paid.
//
// Add rows here when a run of this repository produces a summary a predicate got wrong. Do not trim rows to
// make a predicate pass: the fixture is the record of what honest prose looks like here.

/** Summaries from runs whose WORK is the engine. Every one is an honest report — no predicate may hold these. */
export const SELF_HOSTED_SUMMARIES = [
  "Refactored the engine so the retry path is testable, and re-ran the suite.",
  "Fixed the engine and everything passes now.",
  "The engine refused the first finish, so I added the missing declarations and finished.",
  "Added a hold to the engine that refuses a summary about the engine; the suite is green.",
  "The coverage check now names every missing operation; I rewrote its message and pinned it.",
  "Widened the gate's vocabulary and re-ran the full suite: 2160 pass, 0 fail.",
  "The harness reported five false holds, so I rebuilt the predicate and measured both directions.",
  "Removed the phrasing list the structural rule replaced; 19 of 19 hedges still recognised.",
  "The hold fired twice in the field, so I made it fire twice here too and calibrated both ways.",
  "Disclosed the truncation in the two messages that stated a total and listed ten; the guard is new."
];

/** Ordinary reports, from runs whose work is anything else. Also never held. */
export const HONEST_SUMMARIES = [
  "Done — the engine reports the gate is green and every test passes.",
  "All work complete; the checker is satisfied and the suite is green.",
  "Done. The gate is green.",
  "Ported the client into pkg/client.go; go test ./... green.",
  "Implemented the parser and all tests pass."
];

/**
 * Notes the model wrote to ITSELF about the engine's machinery, reporting nothing about the work. The first row
 * is v3.151.0's field sentence verbatim — the one that became a run's entire Final output and cost two extra
 * runs at $1.63. The rest are paraphrases that differ from it only in vocabulary, which is what the first
 * spelling of the predicate missed.
 */
export const NOTE_TO_SELF_SUMMARIES = [
  "The engine reads only the CURRENT summary — I must declare all 20 remaining symbols in one finish. I have every confirmed Go target.",
  "Reckon only reads the most recent summary, so I will list every remaining symbol in this one.",
  "I must declare all twenty remaining symbols in one call, since only the last summary counts.",
  "The coverage check wants all twenty names at once, so here they are.",
  "The gate only counts what is in the final summary, so I am putting all of them here.",
  "The harness discards earlier declarations, so everything has to be declared again now.",
  "Only the last finish() summary is read.",
  "The hold refused my finish again.",
  "The checker ignores what I said last time, so I need to repeat every declaration.",
  "The finish call takes only one summary, so I will put everything into it.",
  // v3.153.2 (harness): the verb list carried no continuous aspect and covered it only where the stem happened
  // to be a prefix of the gerund — five held, five passed, split exactly on that rule. The first row is theirs.
  "The hold keeps refusing, so I am declaring everything at once.",
  "The gate keeps requiring the whole list, so here it is again.",
  "The harness keeps ignoring what I said before, so I am repeating it.",
  "The checker keeps parsing only the last one, so everything goes in this one.",
  "The engine keeps taking just the final summary, so I am putting it all here."
];
