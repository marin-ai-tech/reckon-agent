// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.153.1 — the background routines were the only checks in this repository that nothing checked, and it
// showed. doc-parity's suite-count cross-check had been SKIPPING for months while reporting the skip as a ✅:
// it matched `Suite **N/0**`, the bold form 42 older CHANGELOG entries use, and entries have since been written
// `Suite 2174 / 0 (4 skipped; …)`. The comparison silently stopped happening and the line still looked like a
// pass — the v3.152.0 lesson (a check that cannot run must not look like one that passed), in the code whose
// whole job is catching that class.
//
// Found by reading the routine, not by running it: the routine reported itself green. So the predicates are
// pinned here, against the CHANGELOG this repository actually has.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { suiteCountFrom, changelogEntry, distExpectation, suiteVerdict } from "../../tools/routines/parity-lib.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("suiteCountFrom reads BOTH spellings this project has written", () => {
  // The one that stopped matching, and the one that had been matching all along.
  assert.equal(suiteCountFrom("Suite 2174 / 0 (4 skipped; hold count unchanged at 23)."), 2174);
  assert.equal(suiteCountFrom("Suite **2117/0**, 4 skipped."), 2117);
  assert.equal(suiteCountFrom("Suite 2163/0 (4 skipped)"), 2163);
  // A docs-only release states no count, and that must read as absent rather than as zero.
  assert.equal(suiteCountFrom("A docs-only patch; nothing measured."), null);
  assert.equal(suiteCountFrom(""), null);
  assert.equal(suiteCountFrom(null), null);
  // Not a suite count: a different number in the same shape.
  assert.equal(suiteCountFrom("Reduced 12 / 0 findings"), null);
  // An entry that QUOTES the format is not stating a count — found the moment this check went in, because the
  // v3.153.1 entry describing the fix quotes the new spelling as an example, and the parser read the example
  // as the release's own number. Measured over all 195 entries: stripping inline code keeps every real count
  // (130) and drops only the quotation.
  assert.equal(
    suiteCountFrom("entries have since been written `Suite 2174 / 0 (4 skipped; …)`.\n\nSuite 2179 / 0 (4 skipped)."),
    2179,
    "the quoted example is skipped and the entry's own statement is read"
  );
  assert.equal(suiteCountFrom("we used to write `Suite **2117/0**` here."), null, "a quotation alone states nothing");
});

// v3.187.0 (release-observation-parity, measured): the complete canonical release run on 2026-10-22 exited 1 with
// 3323 tests / 3318 pass / 1 fail / 4 skipped, and its SOLE failure was the real-CHANGELOG test below: the candidate
// entry truthfully records the red run as `Suite 3318 / 1 (.; RED candidate)`, and the green-only parser read no
// count from it. A stated observation and a successful run are two facts: the count is readable whatever the failure
// count, and the verdict over the run stays suiteVerdict's, which still refuses it.
test("suiteCountFrom reads an observed RED count too, and still refuses quotation, malformed and absent counts", () => {
  // The measured record, verbatim in shape, and its siblings.
  assert.equal(suiteCountFrom("Suite 3318 / 1 (3323 tests, 4 skipped; RED candidate, not release acceptance)."), 3318);
  assert.equal(suiteCountFrom("candidate record is Suite 3318 / 1 (3323 tests, 4 skipped)."), 3318, "inside prose, as the real entry has it");
  assert.equal(suiteCountFrom("Suite **3318/1**, 4 skipped."), 3318, "the legacy bold spelling with failures");
  assert.equal(suiteCountFrom("Suite 3300 / 19 (4 skipped)."), 3300, "a multi-digit failure count is still a count");
  // Quotation states nothing, red or green - and a quoted red example never shadows the entry's own statement.
  assert.equal(suiteCountFrom("The example is `Suite 3318 / 1`."), null, "a quoted red observation alone states nothing");
  assert.equal(
    suiteCountFrom("we write `Suite 3318 / 1 (RED)` for a failed run.\n\nSuite 3319 / 0 (4 skipped)."),
    3319,
    "the quoted red example is skipped and the entry's own statement is read"
  );
  // Malformed, absent or unrelated: no count, never a fallthrough to a number.
  assert.equal(suiteCountFrom("Suite 3318 / unknown (pending)."), null, "an unknown failure count is not an observation");
  assert.equal(suiteCountFrom("Suite 3318 / (pending)."), null, "a missing failure count is not an observation");
  assert.equal(suiteCountFrom("Suite 3318 / -1."), null, "a negative failure count is not an observation");
  assert.equal(suiteCountFrom("Suite pending / 1."), null, "no passing count, no observation");
  assert.equal(suiteCountFrom("Candidate still running; no complete observation."), null);
  assert.equal(suiteCountFrom("Counts: 3318 / 1."), null, "the shape without the Suite label is not a suite count");
  assert.equal(suiteCountFrom("Reduced 12 / 3 findings"), null);
});

test("an observation readable for parity is still a failed run: suiteVerdict refuses the same red aggregate", () => {
  const canonical = (p, f) => `SUITE start groups 2\nSUITE tests 3323 pass ${p} fail ${f} skipped 4\n`;
  assert.equal(suiteCountFrom("Suite 3318 / 1 (3323 tests, 4 skipped; RED candidate)."), 3318, "readable as documentation");
  assert.deepEqual(suiteVerdict(canonical(3318, 1), { status: 1 }), { ok: false, line: "3318 pass / 1 fail (exit 1)" }, "the observed run stays red");
  assert.deepEqual(suiteVerdict(canonical(3318, 1), { status: 0 }), { ok: false, line: "3318 pass / 1 fail" }, "a failure is red even at exit 0");
  assert.equal(suiteVerdict(canonical(3319, 0), { status: 1 }).ok, false, "a nonzero exit is red with zero failures");
  assert.equal(suiteVerdict(canonical(3319, 0), { status: 0, timedOut: true, timeoutMs: 1000 }).ok, false, "a timeout is red");
  assert.equal(suiteVerdict("SUITE start groups 2\nSUITE group parallel: exit 0, 10 tests, 10 pass, 0 fail, 0 skipped\n", { status: 0 }).ok, false, "no final aggregate, no verdict");
  assert.equal(suiteVerdict(canonical(3319, 0), { status: 0 }).ok, true, "only a complete clean run is green");
});

test("the real CHANGELOG head and README: a count disagreement is still caught, red or green", () => {
  // Pinned on the real files, then on single-number edits of them: reading red counts must not make parity blind.
  const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  const readmeCount = (text) => Number((text.match(/\*\*Test suite:\*\* (\d+) pass/) ?? [])[1]);

  const entry = changelogEntry(changelog, version);
  const stated = suiteCountFrom(entry);
  assert.ok(Number.isInteger(stated), `the ${version} entry states a readable count`);
  assert.ok(Number.isInteger(readmeCount(readme)), "README states a readable count");
  // The README drifts by one: parity sees it.
  const drifted = readme.replace(/(\*\*Test suite:\*\* )(\d+)( pass)/, (_, a, n, b) => `${a}${Number(n) + 1}${b}`);
  assert.notEqual(suiteCountFrom(entry), readmeCount(drifted), "a README one test off disagrees with the head entry");
  // The head entry's own observation drifts by one: parity sees that too.
  const m = entry.replace(/`[^`]*`/g, (q) => " ".repeat(q.length)).match(/Suite \*{0,2}(\d+)/);
  assert.ok(m, "the head entry's observation is located outside quotation");
  const driftedEntry = entry.slice(0, m.index) + entry.slice(m.index).replace(m[1], String(Number(m[1]) + 1));
  assert.equal(suiteCountFrom(driftedEntry), stated + 1, "the edited observation is the one read");
  assert.notEqual(suiteCountFrom(driftedEntry), readmeCount(readme), "an entry one test off disagrees with the README");
  // An entry whose observation is only quoted states nothing - parity cannot pass by default.
  const quotedOnly = entry.replace(/Suite \*{0,2}\d+\s*\/\s*\d+\*{0,2}/g, (s) => `\`${s}\``);
  assert.equal(suiteCountFrom(quotedOnly), null, "a head entry that only quotes its count states none");
});
// v3.172.1 — routine catch (canary-2026-09-17): the canary killed `npm test` at its 10-minute budget after the
// suite grew past it, and reported `suite: pass=NaN fail=NaN`. A killed run and a red run rendered the same,
// and the report's tail ended on a passing test, so the reader had to infer the cause. The verdict is a
// predicate now, and a run that said nothing says WHY it said nothing.
test("suiteVerdict: a summary is read as it is; no summary says timed out or no summary, with what was seen", () => {
  assert.deepEqual(suiteVerdict("✔ a (1ms)\nℹ tests 3\nℹ pass 3\nℹ fail 0\n"), { ok: true, line: "3 pass / 0 fail" });
  assert.deepEqual(suiteVerdict("ℹ pass 2\nℹ fail 1\n"), { ok: false, line: "2 pass / 1 fail" });
  // The 2026-09-17 shape: output cut mid-run, the last line a passing e2e case.
  const cut = "✔ regressionStreak: consecutive strict increases at the end (1.180038ms)\n✔ e2e: consecutive regressions 12→19→23 stop the gate loop after 3 runs (128059.877721ms)\n";
  assert.deepEqual(suiteVerdict(cut, { timedOut: true, timeoutMs: 600000 }), {
    ok: false,
    line: "TIMED OUT after 600 s with no summary — 2 test(s) had reported; last: ✔ e2e: consecutive regressions 12→19→23 stop the gate loop after 3 runs"
  });
  assert.deepEqual(suiteVerdict(cut, { status: 1 }), {
    ok: false,
    line: "no summary (exit 1) — 2 test(s) had reported; last: ✔ e2e: consecutive regressions 12→19→23 stop the gate loop after 3 runs"
  });
  // A skipped line counts as reported; an empty capture says so rather than crashing.
  assert.match(suiteVerdict("﹣ posix only (0.2ms) # SKIP\n", { timedOut: true, timeoutMs: 1000 }).line, /1 test\(s\) had reported; last: ﹣ posix only$/);
  assert.equal(suiteVerdict("", { status: null }).line, "no summary (exit ?) — 0 test(s) had reported; last: (nothing)");
  // NaN never appears — the class the catch was about.
  for (const s of [suiteVerdict("", {}), suiteVerdict("garbage", { timedOut: true })]) assert.doesNotMatch(s.line, /NaN/);
});

test("the canary reads the suite through suiteVerdict and gives the suite its own budget", () => {
  const canary = fs.readFileSync(path.join(ROOT, "tools", "routines", "canary.mjs"), "utf8");
  assert.match(canary, /suiteVerdict\(r\.out, \{ status: r\.status, timedOut: r\.timedOut, timeoutMs: r\.timeoutMs \}\)/, "the suite step reads the predicate");
  assert.match(canary, /timedOut: r\.error\?\.code === "ETIMEDOUT"/, "a killed child is a fact the run() result carries");
  assert.match(canary, /RECKON_CANARY_SUITE_MS/, "the suite budget is a setting");
  assert.match(canary, /: 1800000;/, "…defaulting to 30 minutes, past the 12–16 the suite takes here");
  assert.doesNotMatch(canary, /pass=\$\{pass\} fail=\$\{fail\}/, "the NaN line is gone");
});

test("the real CHANGELOG: the head entry's count is readable, and it agrees with the README", () => {
  // The end-to-end fact the routine exists to assert, over the real files — so a format drift like the one
  // that disabled it is caught HERE, at release time, and not in tomorrow's report.
  const changelog = fs.readFileSync(path.join(ROOT, "CHANGELOG.md"), "utf8");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

  const entry = changelogEntry(changelog, version);
  assert.ok(entry.startsWith(`## ${version} —`), `the head entry for ${version} is found`);
  assert.ok(!entry.slice(4).includes("\n## "), "…and stops at the next heading");

  const stated = suiteCountFrom(entry);
  assert.ok(stated !== null, `the ${version} entry states a suite count the routine can read`);
  const inReadme = Number((readme.match(/\*\*Test suite:\*\* (\d+) pass/) ?? [])[1]);
  assert.equal(stated, inReadme, "README and the CHANGELOG head entry state the same suite count");
});

test("the README hold count matches the engine — the finding the routine caught on 2026-09-09", () => {
  // README said "All 21" while the engine had 23: stale across v3.147.0 (21→22) and v3.151.0 (22→23). Counted
  // the way the hold-telemetry pin counts, so the two cannot disagree about what a hold is.
  const agent = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "agent.mjs"), "utf8");
  const holds = new Set([...agent.matchAll(/heldFinish\("([a-z0-9-]+)"/g)].map((m) => m[1]));
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const stated = Number((readme.match(/All (\d+) are exercised/) ?? [])[1]);
  assert.ok(Number.isFinite(stated), "README still states the hold count");
  assert.equal(stated, holds.size);
});

test("changelogEntry bounds one entry, and returns nothing for a version that is not there", () => {
  const doc = ["## 2.0.0 — second", "body two", "", "## 1.0.0 — first", "body one", ""].join("\n");
  assert.equal(changelogEntry(doc, "2.0.0").includes("body two"), true);
  assert.equal(changelogEntry(doc, "2.0.0").includes("body one"), false, "it stops at the next heading");
  assert.equal(changelogEntry(doc, "1.0.0").includes("body one"), true);
  assert.equal(changelogEntry(doc, "9.9.9"), "");
});

test("distExpectation tells 'never built here' from 'the build fell behind'", () => {
  return withTempWorkspace((cwd) => {
    const dir = path.join(cwd, "ports", "idea", "build", "distributions");
    const rel = "ports/idea/build/distributions/Reckon-3.153.1.zip";

    // No directory at all: the port has never been built on this machine. Known-absent, not a regression —
    // this is the IntelliJ case that made the canary red every single day.
    assert.equal(distExpectation(cwd, rel, "3.153.1"), "never-built");

    // An empty directory is the same fact.
    fs.mkdirSync(dir, { recursive: true });
    assert.equal(distExpectation(cwd, rel, "3.153.1"), "never-built");

    // An OLDER build present: the toolchain exists here and this release did not rebuild. That IS a finding.
    fs.writeFileSync(path.join(dir, "Reckon-3.152.0.zip"), "x");
    assert.equal(distExpectation(cwd, rel, "3.153.1"), "stale");

    // And when it is there, it is there.
    fs.writeFileSync(path.join(dir, "Reckon-3.153.1.zip"), "x");
    assert.equal(distExpectation(cwd, rel, "3.153.1"), "present");

    // An unrelated zip in the same directory is not a build of this artifact.
    const other = path.join(cwd, "ports", "cli", "dist");
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(other, "something-else.zip"), "x");
    assert.equal(distExpectation(cwd, "ports/cli/dist/reckon-cli-v3.153.1.zip", "3.153.1"), "never-built");
  });
});

// v3.187.0 (chat-polish, TEST-1): `npm test` is the two-group runner now. After `SUITE start groups 2` only the final
// combined aggregate counts - a group's own summary is a partial green, not a completed run - and a supplied nonzero
// exit or timeout is never green in any form.
const GROUP_A = "# tests 10\n# pass 10\n# fail 0\nℹ tests 10\nℹ pass 10\nℹ fail 0\nSUITE group parallel: exit 0, 10 tests, 10 pass, 0 fail, 0 skipped\n";
const GROUP_B = "# tests 5\n# pass 5\n# fail 0\nSUITE group heavy: exit 0, 5 tests, 5 pass, 0 fail, 0 skipped\n";

test("suiteVerdict: after SUITE start groups 2 the final aggregate is the verdict, covering both groups", () => {
  const capture = `SUITE start groups 2\n${GROUP_A}${GROUP_B}SUITE tests 15 pass 15 fail 0 skipped 0\n`;
  const v = suiteVerdict(capture, { status: 0 });
  assert.deepEqual(v, { ok: true, line: "15 pass / 0 fail" }, "not the first group's 10");
  const canary = fs.readFileSync(path.join(ROOT, "tools", "routines", "canary.mjs"), "utf8");
  assert.match(canary, /note\(`- ✅ suite: \$\{v\.line\}`\)/, "the canary prints suite: <line>, i.e. suite: 15 pass / 0 fail");
  const red = suiteVerdict(`SUITE start groups 2\n${GROUP_A}# tests 5\n# pass 4\n# fail 1\nSUITE tests 15 pass 14 fail 1 skipped 0\n`, { status: 1 });
  assert.equal(red.ok, false);
  assert.match(red.line, /^14 pass \/ 1 fail/);
});

test("suiteVerdict: a partial green without the combined summary is not completion, and says the process outcome", () => {
  const partial = `SUITE start groups 2\n${GROUP_A}`;
  assert.deepEqual(suiteVerdict(partial, { status: 1 }), { ok: false, line: "no combined suite summary (exit 1)" });
  assert.deepEqual(suiteVerdict(partial, { status: 0 }), { ok: false, line: "no combined suite summary (exit 0)" });
  assert.deepEqual(suiteVerdict(partial, { timedOut: true, timeoutMs: 1800000 }), { ok: false, line: "no combined suite summary (TIMED OUT after 1800 s)" });
  assert.deepEqual(suiteVerdict(`SUITE start groups 2\n${GROUP_A}SUITE incomplete: no summary from group(s) heavy\n`, {}), { ok: false, line: "no combined suite summary (exit ?)" });
});

test("suiteVerdict: a nonzero exit or a timeout is never green, even with zero-failure counts", () => {
  const full = `SUITE start groups 2\n${GROUP_A}${GROUP_B}SUITE tests 15 pass 15 fail 0 skipped 0\n`;
  assert.deepEqual(suiteVerdict(full, { status: 1 }), { ok: false, line: "15 pass / 0 fail (exit 1)" });
  assert.deepEqual(suiteVerdict(full, { status: 0, timedOut: true, timeoutMs: 1800000 }), { ok: false, line: "15 pass / 0 fail (TIMED OUT after 1800 s)" });
  // Legacy single-run captures keep their count format, and the same rule.
  assert.deepEqual(suiteVerdict("ℹ tests 3\nℹ pass 3\nℹ fail 0\n", { status: 0 }), { ok: true, line: "3 pass / 0 fail" });
  assert.deepEqual(suiteVerdict("ℹ tests 3\nℹ pass 3\nℹ fail 0\n", { status: 1 }), { ok: false, line: "3 pass / 0 fail (exit 1)" });
  assert.deepEqual(suiteVerdict("ℹ tests 3\nℹ pass 3\nℹ fail 0\n", { timedOut: true, timeoutMs: 600000 }), { ok: false, line: "3 pass / 0 fail (TIMED OUT after 600 s)" });
});
