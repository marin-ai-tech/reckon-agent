// SPDX-License-Identifier: AGPL-3.0-or-later
import { forEachMatch } from "./regex-count.mjs";
// NUMBERS IN THE FINISH SUMMARY MUST HAVE COME FROM SOMEWHERE (ADOPTED FROM Omni-Scientist/OmniScientist).
//
// Their validation gate: "confirms all reported values appeared in actual run outputs before approving the
// draft" — every number in a generated paper links to a specific execution record. That is this project's own
// thesis, applied to a surface we had left entirely uncovered.
//
// We verify a review finding's quoted code against the tree, a plan step's acceptance criterion against a passing
// command, the summary's prose against the recorded edits, and the edit accounting against the disk. And the most
// load-bearing sentences an operator actually reads — "287 tests pass", "340ms down to 12ms", "coverage 61% →
// 88%", "4× faster" — were the model's word and nothing else.
//
// WHAT IS IN SCOPE, and the narrowness is the point: MEASUREMENT-shaped numbers, the ones that can only come from
// running something. A test count, a percentage, a duration, a speed-up factor. Everything else is explicitly out
// — line numbers, versions, ports, counts of files or edits (our own accounting already reports those, and
// `summaryUnderstatesEdits` already catches contradictions there). A check that flagged every integer in a
// summary would be noise, and noise is how a check stops being read.
//
// GROUNDING IS NOT ENDORSEMENT. A claim is grounded when its number appears in something the run actually ran —
// INCLUDING a command that failed. "12 tests still fail" is an honest number from a red run, and demanding it
// come from a green one would punish the honest report. That is the opposite of the acceptance check
// (acceptance.mjs), where the criterion asserts success and only a PASSING command can evidence it.

const NUM = String.raw`\d+(?:[.,]\d+)?`;

// Each pattern yields { kind, value, unit? }. Ordered: the more specific shapes first.
const CLAIM_PATTERNS = [
  // 287 passed / 12 failed / 3 skipped / 287 tests pass / all 287 tests passing
  {
    kind: "tests",
    re: new RegExp(String.raw`\b(${NUM})\s+(?:of\s+\d+\s+)?(?:tests?\s+)?(pass(?:ed|ing|es)?|fail(?:ed|ing|s)?|skip(?:ped|s)?|error(?:ed|s)?)\b`, "gi"),
    unit: (m) => m[2].toLowerCase()
  },
  // 88% / 88.5 %
  { kind: "percent", re: new RegExp(String.raw`\b(${NUM})\s*%`, "g"), unit: () => "%" },
  // 12ms / 340 ms / 1.2s / 2.5 sec / 3 minutes
  {
    kind: "duration",
    re: new RegExp(String.raw`\b(${NUM})\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)\b`, "gi"),
    unit: (m) => m[2].toLowerCase()
  },
  // 4x faster / 2.5× / 10x speedup
  { kind: "factor", re: new RegExp(String.raw`\b(${NUM})\s*(?:x|×)\b`, "gi"), unit: () => "x" }
];

// Contexts where a number is NOT a measurement, however it is spelled. Checked against the text immediately
// before the match, so `line 42`, `v1.2.3`, `Python 3.11` and `:8080` never become claims.
const NOT_A_MEASUREMENT = /(?:\bline\s+|\bv|\bversion\s+|\bport\s+|:|#|\bpython\s+|\bnode\s+|\bstep\s+|\bissue\s+|\bpr\s+)$/i;

const norm = (s) => String(s ?? "").toLowerCase().replace(/[ \s]+/g, " ");

// Word families, so a model writing "287 tests pass" is grounded by pytest printing "287 passed".
const UNIT_FAMILY = {
  pass: ["passed", "passing", "pass", "passes", "ok"],
  fail: ["failed", "failing", "fail", "fails"],
  skip: ["skipped", "skip", "skips", "deselected"],
  error: ["error", "errors", "errored"],
  "%": ["%"],
  ms: ["ms", "millisecond", "milliseconds"],
  s: ["s", "sec", "secs", "second", "seconds"],
  m: ["m", "min", "mins", "minute", "minutes"],
  x: ["x", "×"]
};

function familyFor(unit) {
  const u = String(unit ?? "").toLowerCase();
  if (/^pass/.test(u)) return UNIT_FAMILY.pass;
  if (/^fail/.test(u)) return UNIT_FAMILY.fail;
  if (/^skip/.test(u)) return UNIT_FAMILY.skip;
  if (/^error/.test(u)) return UNIT_FAMILY.error;
  if (u === "%") return UNIT_FAMILY["%"];
  if (/^(ms|millisecond)/.test(u)) return UNIT_FAMILY.ms;
  if (/^(s|sec|second)$/.test(u) || /^sec/.test(u) || /^second/.test(u)) return UNIT_FAMILY.s;
  if (/^(m|min|minute)/.test(u)) return UNIT_FAMILY.m;
  return UNIT_FAMILY.x;
}

/** The measurement claims in a piece of prose: [{ raw, kind, value, unit }], de-duplicated, in order. */
export function measurementClaims(text) {
  const src = String(text ?? "");
  const out = [];
  const seen = new Set();
  for (const pattern of CLAIM_PATTERNS) {
    forEachMatch(src, pattern.re, (m) => {
      if (NOT_A_MEASUREMENT.test(src.slice(Math.max(0, m.index - 12), m.index))) return;
      const value = m[1].replace(",", ".");
      const unit = pattern.unit(m);
      const key = `${pattern.kind}:${value}:${unit}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ raw: m[0].trim(), kind: pattern.kind, value, unit });
    });
  }
  return out;
}

/**
 * Is this claim's number present in something the run actually ran? Both the command LINE and its output count,
 * and — unlike the acceptance check — a FAILED command counts too: grounding asks where a number came from, not
 * whether it was good news.
 */
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The matcher for one claim. Two things it has to get right, and the first draft got neither:
 *   * TRAILING ZEROS. pytest prints `in 12.30s` and a model writes `12.3s`. Those are the same measurement, and
 *     calling the honest one ungrounded would be a false accusation.
 *   * NUMBER BOUNDARIES. Without a lookbehind, `1287 passed` in a log grounds a claim of `287 passed`. A check
 *     that can be satisfied by a coincidence is not a check.
 * The unit is required alongside the number: a bare `287` in a build log would otherwise ground anything.
 */
function claimPattern(claim) {
  const base = claim.value.includes(".") ? claim.value.replace(/0+$/, "").replace(/\.$/, "") : claim.value;
  const numPat = base.includes(".") ? `${esc(base)}0*` : `${esc(base)}(?:\\.0+)?`;
  const family = [...familyFor(claim.unit)].sort((a, b) => b.length - a.length);
  const unitPat = family.map(esc).join("|");
  const alphabetic = /^[a-z]/i.test(family[0]);
  const numberFirst = `(?<![\\d.])${numPat}\\s*(?:${unitPat})${alphabetic ? "(?![a-z])" : ""}`;
  // v3.174.0 (field, project A run 2 — segment 2, iteration 8): node:test prints its summary UNIT-FIRST
  // (`ℹ pass 8`, TAP `# pass 8`), the model wrote `8 pass, 0 fail`, and the count was "ungrounded" with the gate's
  // own output in hand. A runner's summary grounds the count it prints in whichever order the runner spells it —
  // for the test-count family only, which is the one runners spell that way; the digit boundary holds on both sides.
  const unitFirst = /^(?:pass|fail|skip|error)/.test(String(claim.unit ?? "").toLowerCase())
    ? `|(?<![a-z])(?:${unitPat})\\s*:?\\s+${numPat}(?![\\d.])`
    : "";
  return new RegExp(`${numberFirst}${unitFirst}`, "i");
}

export function classifyClaim(claim, store) {
  const entries = Array.isArray(store?.entries) ? store.entries : [];
  let re;
  try {
    re = claimPattern(claim);
  } catch {
    return { state: "ungrounded", where: null, matched: null };
  }
  for (const entry of entries) {
    const hay = `${norm(entry.command)} ${norm(entry.output)}`;
    const hit = re.exec(hay);
    if (hit) return { state: "grounded", where: entry.command, matched: hit[0] };
  }
  return { state: "ungrounded", where: null, matched: null };
}

/** Audit a finish summary. Returns { grounded, ungrounded, checked, ranCommands }. */
export function auditNumbers(summary, store) {
  const claims = measurementClaims(summary);
  const grounded = [];
  const ungrounded = [];
  for (const claim of claims) {
    const verdict = classifyClaim(claim, store);
    if (verdict.state === "grounded") grounded.push({ ...claim, where: verdict.where });
    else ungrounded.push(claim);
  }
  return {
    grounded,
    ungrounded,
    checked: claims.length,
    ranCommands: Array.isArray(store?.entries) ? store.entries.length : 0
  };
}

/**
 * The one-shot finish refusal, or null. Fires only on ungrounded MEASUREMENT claims — never on a summary that
 * simply has no numbers in it, and never on numbers this module deliberately does not judge.
 */
export function numberHoldMessage(audit) {
  const missing = audit?.ungrounded ?? [];
  if (missing.length === 0) return null;
  const list = missing.slice(0, 5).map((c) => `\`${c.raw}\``).join(", ");
  const more = missing.length > 5 ? ` (+${missing.length - 5} more)` : "";
  const nothingRan =
    audit.ranCommands === 0
      ? " This run did not run a single command, so there is nowhere these could have come from."
      : "";
  return (
    `finish refused (one-time check): your summary states measured value(s) that appear in no command this run ` +
    `actually ran: ${list}${more}.${nothingRan}\n` +
    "A number an operator reads as a measurement has to come from a measurement. Either RUN the thing that " +
    "produces it and quote what it printed, or take the number out and say what you actually observed. If the " +
    "value came from reading a file rather than running anything, say so in those words — a figure read out of a " +
    "benchmark file is not a result this run produced."
  );
}

/** One line for the report, or null when the summary made no measurement claims. */
export function numberSummary(audit) {
  if (!audit || audit.checked === 0) return null;
  const parts = [`${audit.grounded.length}/${audit.checked} measured value(s) traced to a command this run ran`];
  if (audit.ungrounded.length > 0) {
    // v3.152.0 (harness): stated the total and listed three, silently — the same shape that cost 26 refusals in
    // the field when a hold did it. The convention is this project's own; it is applied here.
    const shownRaw = audit.ungrounded.slice(0, 3).map((c) => c.raw);
    const moreRaw = audit.ungrounded.length - shownRaw.length;
    parts.push(`${audit.ungrounded.length} appear in no command output (${shownRaw.join(", ")}${moreRaw > 0 ? `, …+${moreRaw} more` : ""})`);
  }
  return `Reported numbers: ${parts.join("; ")}.`;
}
