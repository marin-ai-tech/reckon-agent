// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator): "users can write in ANY language — singling Russian out is not logical, the base is
// English. And if the brief could not be classified because the model was unavailable, the logical thing is to
// STOP so it can be run again later."
//
// The first half is measurable, and the measurement is why this module exists. The same brief — "make the UI
// prettier and add tests, verify it live in the running app" — scored, with no model in the loop:
//
//     English   2/5      Spanish   0/5
//     Russian   2/5      German    0/5
//                        Chinese   0/5
//                        Japanese  0/5
//
// Coverage is not a property of the task. It is a property of which languages someone happened to write
// patterns for. And NOTHING REPORTED IT: a run on a Chinese brief with the classifier down proceeded with no
// brief-level detection at all, and looked exactly like a run that had nothing to detect.
//
// The second half is the honest-gate thesis applied to classification. A run that could not be classified is a
// run whose signals are UNKNOWN, not absent. Proceeding pretends the difference does not exist; stopping states
// it. The halt is before the first edit, so nothing has been spent and "resume" is running the command again.
//
// WHAT WAS CONSIDERED AND NOT DONE: deleting the Russian alternatives, so that no language is special-cased.
// The inventory said otherwise. Several predicates have NO classifier field to fall back on —
// `briefLimitsWriteTargets` (which files a brief allows the run to touch), `briefParts` (the multi-part-brief
// hold, which fired in 5 of 6 runs on the last sweep), and the count-claim parser (which reads the MODEL's
// reply, in whatever language it answers) — so their Russian cannot be removed at all. Removing it only from
// the predicates the classifier does cover would leave an arbitrary split: an English-only `taskIsOpenEnded`
// beside a bilingual `briefLimitsWriteTargets`. That is less consistent than either end, so the floor stays as
// it is, and the gate covers what nothing covered before: the languages with no patterns whatsoever.

// What the fallback predicates actually contain alternatives for. Stated as a value rather than left implicit,
// because every message below quotes it and because the non-Latin set is defined as its complement.
export const FLOOR_SCRIPTS = "English or Russian";

// Scripts this engine has NO patterns for. Cyrillic is deliberately ABSENT from this list: the fallback
// predicates carry Russian alternatives, so a Russian brief IS readable by the floor and halting it would be
// false. The list is a statement about what the patterns actually contain, and it has to be corrected whenever
// that changes — which is why the coverage probe that produced it lives in the test beside this module.
const NON_LATIN_RE = /[Ͱ-Ͽ֐-׿؀-ۿऀ-ॿ฀-๿぀-ヿ㐀-鿿가-힯]/u;
const LATIN_LETTER_RE = /[A-Za-z]/;

/**
 * How much of the brief is in a script the floor has no patterns for. Measured as a SHARE, because a brief that
 * is English prose quoting one Chinese string literal is an English brief.
 */
export function scriptProfile(taskText) {
  const text = String(taskText ?? "");
  let latin = 0;
  let nonLatin = 0;
  for (const ch of text) {
    if (LATIN_LETTER_RE.test(ch)) latin += 1;
    else if (NON_LATIN_RE.test(ch)) nonLatin += 1;
  }
  const letters = latin + nonLatin;
  return {
    latin,
    nonLatin,
    letters,
    // Dominant, not merely present: an identifier or a quoted string must not halt an English brief.
    nonLatinShare: letters === 0 ? 0 : nonLatin / letters
  };
}

/**
 * Can the fallback floor plausibly read this brief at all? Provable only in the negative.
 *
 * The floor covers ENGLISH AND RUSSIAN — see FLOOR_SCRIPTS. That is why Cyrillic is absent from the non-Latin
 * set: a Russian brief IS readable and halting it would be a false stop. This wording is load-bearing. The QA
 * harness read an earlier version of this comment, which said "the English regex floor", and filed the Cyrillic
 * omission as a bug (§AO1b) — correctly reasoning from what the code said about itself. The behaviour was
 * right and the description was stale, which is the same class of defect this engine refuses everywhere else:
 * a claim the code does not support.
 */
export function floorCanRead(taskText, { threshold = 0.4 } = {}) {
  const profile = scriptProfile(taskText);
  if (profile.letters === 0) return { readable: true, why: null, profile };
  if (profile.nonLatinShare >= threshold) {
    return {
      readable: false,
      why: `the brief is ${Math.round(profile.nonLatinShare * 100)}% in a script the fallback patterns do not cover (they cover ${FLOOR_SCRIPTS})`,
      profile
    };
  }
  return { readable: true, why: null, profile };
}

export function allowUnclassified(env = process.env) {
  const raw = String(env?.RECKON_ALLOW_UNCLASSIFIED ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "on" || raw === "yes";
}

/**
 * The decision, made BEFORE the run starts so that nothing has been spent when it halts.
 *
 * Halts only on the case that can be proven: the classifier did not answer AND the brief is in a script the
 * fallback contains no patterns for. Everything else proceeds — including a Latin-script brief in another
 * language, which is equally uncovered but cannot be established from the text without guessing.
 */
export function classificationGate({ semantics, taskText, env = process.env } = {}) {
  const classified = Boolean(semantics);
  if (classified) return { halt: false, warn: null, reason: "classified" };

  const read = floorCanRead(taskText);
  if (read.readable) return { halt: false, warn: null, reason: "fallback-readable", profile: read.profile };

  if (allowUnclassified(env)) {
    return {
      halt: false,
      reason: "override",
      warn:
        `The brief could not be classified (the model did not answer) and ${read.why}. ` +
        "Proceeding under RECKON_ALLOW_UNCLASSIFIED=1: this run has NO brief-level signal detection — " +
        "open-ended, live-acceptance, integration and tests-requested holds will not fire from the brief."
    };
  }

  return {
    halt: true,
    reason: "unclassified",
    warn: null,
    message:
      "Stopped before starting: the brief could not be classified.\n\n" +
      `The semantic classifier did not answer (model unavailable, or RECKON_SEMANTIC_CLASSIFY=0), and ${read.why}. ` +
      "Running now would proceed with NO brief-level signal detection at all — whether the task is open-ended, " +
      "demands live acceptance, spans subsystems, or asks for tests would all read as 'no signal', which is " +
      "indistinguishable from a brief that genuinely has none.\n\n" +
      "Nothing has been changed and nothing has been spent. Either:\n" +
      "  - run the same command again once the model is reachable, or\n" +
      `  - re-state the brief in ${FLOOR_SCRIPTS}, which the fallback patterns can read, or\n` +
      "  - set RECKON_ALLOW_UNCLASSIFIED=1 to proceed knowingly without those signals."
  };
}
