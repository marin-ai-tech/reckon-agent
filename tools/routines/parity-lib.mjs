// SPDX-License-Identifier: AGPL-3.0-or-later
// The routines' PREDICATES, apart from the scripts that report them — so the suite can test them.
//
// v3.153.1: the routines were the only checks in this project that nothing checked, and it showed. doc-parity's
// suite-count cross-check had been skipping for months while reporting the skip as a ✅: it matched
// `Suite **N/0**`, the bold form 42 older CHANGELOG entries use, and entries have since been written
// `Suite 2174 / 0 (4 skipped; …)`. The comparison silently stopped happening, and the line kept looking like a
// pass. That is the v3.152.0 lesson — a check that cannot run must not look like one that passed — one
// directory over, in the code whose whole job is catching exactly that.
//
// A script is awkward to import (its body runs on load), so the predicates live here and both the script and
// the test read them from one place. That is also what stops the test from re-implementing the routine and
// agreeing with itself.
import fs from "node:fs";
import path from "node:path";

/**
 * The suite count a CHANGELOG entry states, or null. Accepts both spellings this project has used:
 * `Suite **2117/0**` (42 older entries) and `Suite 2174 / 0 (4 skipped; …)`.
 *
 * Inline code is stripped first, because an entry that QUOTES the format is not stating a count. That is not
 * hypothetical: the v3.153.1 entry — the one describing this very fix — quotes `Suite 2174 / 0 (…)` as an
 * example of the new spelling, and the parser read the example as the release's own number. The test caught
 * it. Anchoring to the start of a line would also have worked for that entry and would have lost 23 others
 * whose count sits inside a bullet, so the rule is about quotation rather than position: measured over all
 * 195 entries, stripping inline code keeps every count the loose pattern finds and drops only the example.
 *
 * v3.187.0 (release-observation-parity, measured): the complete canonical release run on 2026-10-22 exited 1 with
 * 3323 tests / 3318 pass / 1 fail / 4 skipped, and its sole failure was this parser - it accepted only a `/ 0` failure
 * count, so a candidate entry that truthfully records a RED run (`Suite 3318 / 1 (.; RED candidate)`) stated no
 * readable count, and parity could only be met by inventing a green number. The count read here is the OBSERVED
 * passing count, with zero or nonzero failures. It is documentation parity, never acceptance: suiteVerdict below
 * stays the predicate over the actual run and refuses any failure, nonzero exit, timeout or missing aggregate.
 * Quotation, an unknown or absent failure count, and the shape without the `Suite` label still state nothing.
 */
export function suiteCountFrom(text) {
  const prose = String(text ?? "").replace(/`[^`]*`/g, " ");
  const m = prose.match(/Suite \*{0,2}(\d+)\s*\/\s*\d+\b/);
  return m ? Number(m[1]) : null;
}

/** One CHANGELOG entry's body, from its `## <version> —` heading to the next heading. */
export function changelogEntry(changelog, version) {
  const text = String(changelog ?? "");
  const start = text.indexOf(`## ${version} —`);
  if (start === -1) return "";
  const next = text.indexOf("\n## ", start + 4);
  return next === -1 ? text.slice(start) : text.slice(start, next);
}

/**
 * What a suite run's captured output SAYS — and, when it says nothing, why.
 *
 * v3.172.1 (routine catch, canary-2026-09-17): the canary killed `npm test` at its 10-minute budget — the suite
 * had grown past it with v3.172.0's end-to-end cases — and reported `suite: pass=NaN fail=NaN`. NaN is not a
 * verdict: a killed run and a red run rendered the same, and the report's tail showed a passing test as the
 * last line, so the reader had to infer the cause. A check that cannot finish must say so, with what it did
 * see (v3.152.0's rule, once more).
 *
 *   { ok: true,  line: "N pass / 0 fail" }
 *   { ok: false, line: "N pass / M fail" }
 *   { ok: false, line: "TIMED OUT after S s with no summary — K test(s) had reported; last: …" }
 *   { ok: false, line: "no summary (exit X) — K test(s) had reported; last: …" }
 */
// v3.187.0 (chat-polish, TEST-1): `npm test` is now core/scripts/run-suite.mjs, which runs two groups and announces
// `SUITE start groups 2`. After that marker only the final combined `SUITE tests N pass P fail F skipped S` counts; a
// group's own summary never stands in for the run, and a run that ended without the aggregate is "no combined suite
// summary" with its outcome. In every form a supplied nonzero exit or a timeout is never green, even with zero failures.
export const SUITE_START_MARKER = "SUITE start groups 2";
const SUITE_AGGREGATE_RE = /^SUITE tests (\d+) pass (\d+) fail (\d+) skipped (\d+)\s*$/gm;

export function suiteVerdict(out, { status = null, timedOut = false, timeoutMs = null } = {}) {
  const text = String(out ?? "");
  const g = (re) => {
    const m = text.match(re);
    return m ? Number(m[1]) : null;
  };
  const after = Number.isFinite(timeoutMs) ? ` after ${Math.round(timeoutMs / 1000)} s` : "";
  const failedOutcome = timedOut ? `TIMED OUT${after}` : status !== null && status !== 0 ? `exit ${status}` : null;
  const markerAt = text.search(/^SUITE start groups 2\s*$/m);
  if (markerAt >= 0) {
    const agg = [...text.slice(markerAt).matchAll(SUITE_AGGREGATE_RE)].at(-1);
    if (!agg) return { ok: false, line: `no combined suite summary (${failedOutcome ?? `exit ${status ?? "?"}`})` };
    const [pass, fail] = [Number(agg[2]), Number(agg[3])];
    const line = `${pass} pass / ${fail} fail`;
    if (failedOutcome) return { ok: false, line: `${line} (${failedOutcome})` };
    return { ok: fail === 0, line };
  }
  const pass = g(/ℹ pass (\d+)/);
  const fail = g(/ℹ fail (\d+)/);
  if (pass !== null && fail !== null) {
    if (failedOutcome) return { ok: false, line: `${pass} pass / ${fail} fail (${failedOutcome})` };
    return { ok: fail === 0, line: `${pass} pass / ${fail} fail` };
  }
  const reported = (text.match(/^[✔✖﹣] /gm) ?? []).length;
  const last = [...text.matchAll(/^([✔✖﹣] .+?)(?: \([\d.]+ms\))?(?: # SKIP)?\s*$/gm)].at(-1)?.[1] ?? "(nothing)";
  const seen = `${reported} test(s) had reported; last: ${last.slice(0, 120)}`;
  if (timedOut) {
    const s = Number.isFinite(timeoutMs) ? ` after ${Math.round(timeoutMs / 1000)} s` : "";
    return { ok: false, line: `TIMED OUT${s} with no summary — ${seen}` };
  }
  return { ok: false, line: `no summary (exit ${status ?? "?"}) — ${seen}` };
}

/**
 * What a missing distribution artifact MEANS, which the canary previously did not ask.
 *
 * The IntelliJ zip needs the IntelliJ Community SDK, absent from this machine, so the canary went red for it
 * every single day — and a signal that is always red carries nothing when something new breaks. But "we cannot
 * build it here" and "we could build it and the build is now stale" are different facts and are mechanically
 * distinguishable: if the port's distribution directory holds no build at all, it has never been built here;
 * if it holds an OLDER artifact, the toolchain exists and the build fell behind, which IS a regression.
 *
 *   "present"     the artifact for this version is there
 *   "stale"       the directory holds other builds but not this version  → a finding
 *   "never-built" the directory holds no build of this artifact at all   → known-absent, not a finding
 */
export function distExpectation(root, rel, version) {
  const abs = path.join(root, rel);
  if (fs.existsSync(abs)) return "present";
  const dir = path.dirname(abs);
  const base = path.basename(rel);
  // The artifact's family: everything before the version, e.g. `Reckon-` or `reckon-cursor-v`.
  const stem = base.includes(version) ? base.slice(0, base.indexOf(version)) : base.replace(/\.zip$/, "");
  let siblings = [];
  try {
    siblings = fs.readdirSync(dir).filter((f) => f !== base && f.startsWith(stem) && f.endsWith(".zip"));
  } catch {
    return "never-built"; // no directory at all — the port has never been built on this machine
  }
  return siblings.length > 0 ? "stale" : "never-built";
}
