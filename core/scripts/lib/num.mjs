// SPDX-License-Identifier: AGPL-3.0-or-later
// "WAS A NUMBER PROVIDED?" — the one question `Number()` cannot answer.
//
// FEEDBACK (harness v3.60.0, §1). `remapScores` promised that a missing slot "contributes nothing rather than
// shifting every score onto the wrong candidate". It held for a short array and for `undefined`, and not for
// `null` — because `Number(null)` is `0`, `0` is finite, and the guard let it through. A judge that declines to
// score one candidate writes `{"scores": [8, null, 7]}` — a well-formed reply, and the natural way to say "no
// score" in JSON, where `undefined` does not exist at all. That candidate then carried the LOWEST possible score
// into its average.
//
// The tester found one instance. The class is `Number.isFinite(Number(x))` doing double duty as both "is this a
// number" and "was this provided", where only the first reading is right:
//
//   `Number(null)` === 0        `Number("")` === 0        `Number([])` === 0        `Number(true)` === 1
//
// Three sites carried it, and the worst was not the one reported: `recordCommandEvidence` computed
// `ok = Number(exitCode) === 0`, and a command killed by a signal or by our own TIMEOUT has `status: null`
// (verified: spawnSync on timeout returns `{status: null, signal: "SIGTERM", error: ETIMEDOUT}`). So a command
// that never finished was recorded as one that PASSED — and then stood as evidence that an acceptance criterion
// was met and that a reported number came from a successful run. A type coercion was quietly issuing the one
// thing this engine exists to refuse: a pass that never happened.

/**
 * The finite number that was actually provided, or null. `null`, `undefined`, `""`, whitespace, `[]`, booleans
 * and anything non-finite are ABSENT — not zero. A numeric string counts, because JSON and CLI arguments deliver
 * numbers that way and refusing them would be pedantry rather than safety.
 */
export function providedNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** `true` only when a finite number was provided AND it equals `expected`. `null` is never equal to anything. */
export function providedNumberIs(value, expected) {
  const n = providedNumber(value);
  return n !== null && n === expected;
}
