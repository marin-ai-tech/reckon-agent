// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM repowise, v3.41.0 — two things, and the second one is adopted from its NEGATIVE result:
//   * `repowise distill`: an absolute guarantee ("every error/failure-classified line appears in the distilled
//     rendering") plus per-command filters. Ours kept at most TWENTY recognised lines from the elided middle, so a
//     run with fifty failures silently lost thirty — the reckon-office complaint about the traceback that was in
//     the part we threw away.
//   * `repowise risk`: they measured their own churn/size score at 0 of 47 dangerous-vs-boring pairs while fix
//     density alone got 46/47. So we compute no score — only the fix history, with a lift test our own repository
//     forced (release-metadata files ride in every commit and would otherwise top the list).
import test from "node:test";
import assert from "node:assert/strict";

import { distillOutput, classifyCommand, stripNoise, isErrorLine } from "../scripts/lib/output-distill.mjs";
import { parseFixHistory, fixMagnets, renderFixMagnets, looksLikeFixCommit, RECORD_SEP, FIELD_SEP } from "../scripts/lib/fix-history.mjs";

// ── distill ───────────────────────────────────────────────────────────────────────────────────────

const dots = Array.from({ length: 60 }, () => "........................................ [ 42%]");
const passes = Array.from({ length: 400 }, (_, i) => `tests/test_misc.py::test_ok_${i} PASSED`);
const failures = Array.from({ length: 50 }, (_, i) => `FAILED tests/test_kb.py::test_case_${i} - AssertionError: expected 3, got 4`);
const PYTEST = [...dots, ...passes, ...failures, "", "=== 50 failed, 400 passed in 12.3s ==="].join("\n");

test("distill: EVERY failure line survives — the guarantee the old twenty-line cap could not make", () => {
  const out = distillOutput(PYTEST, { limit: 4000, command: "python -m pytest -q" });
  const kept = out.split("\n").filter((l) => l.startsWith("FAILED ")).length;
  assert.equal(kept, 50, "a run with fifty failures used to lose thirty of them");
  assert.match(out, /50 failed, 400 passed/, "and the summary line is still there");
  assert.ok(out.length < PYTEST.length / 2, "while still being a large saving");
});

test("distill: a filter never eats an error, and only the boilerplate it knows", () => {
  assert.deepEqual(stripNoise(["........", "FAILED x", "PASS ok", "real content"], "test").kept, ["FAILED x", "real content"]);
  // A line that LOOKS like boilerplate but reports a failure stays, whatever the filter says.
  assert.deepEqual(stripNoise(["PASS suite", "ok 1 - but FAILED inside"], "test").kept, ["ok 1 - but FAILED inside"]);
  // An unknown command family filters nothing at all.
  assert.equal(stripNoise(["........", "PASS ok"], "generic").kept.length, 2);
});

test("distill: filtering alone can be enough — then nothing is elided at all", () => {
  const out = distillOutput(PYTEST, { limit: 8000, command: "pytest" });
  assert.ok(!out.includes("line(s) elided"), "no elision when the noise filter got it under the limit");
  assert.match(out, /boilerplate line\(s\) removed/);
  assert.equal(out.split("\n").filter((l) => l.startsWith("FAILED ")).length, 50);
});

test("distill: an install log is the extreme case (repowise measured 99.5% on `npm ci`)", () => {
  const npm = [...Array.from({ length: 500 }, (_, i) => `added ${i} packages in 2s`), "npm ERR! peer dep missing: react@18"].join("\n");
  const out = distillOutput(npm, { limit: 2000, command: "npm ci" });
  assert.ok(out.length < npm.length / 50, `expected a large saving, got ${out.length} of ${npm.length}`);
  assert.match(out, /npm ERR! peer dep missing/, "the one line that mattered is the one line kept");
});

test("distill: under the limit the output is returned untouched, and the spill note rides along when elided", () => {
  assert.equal(distillOutput("short output", { limit: 100, command: "pytest" }), "short output");
  const noisy = Array.from({ length: 2000 }, (_, i) => `unrecognised line ${i} with content that cannot be filtered`).join("\n");
  const out = distillOutput(noisy, { limit: 1500, command: "node build.mjs", note: "...[full output: .reckon/spill/r/001.txt]" });
  assert.match(out, /\.reckon\/spill\/r\/001\.txt/, "omissions stay REVERSIBLE — the locator is the recovery path");
  assert.ok(out.length <= 1800);
});

test("classifyCommand: the families we actually run, and no guessing beyond them", () => {
  assert.equal(classifyCommand("python -m pytest tests/ -q"), "test");
  assert.equal(classifyCommand("npm test"), "test");
  assert.equal(classifyCommand("node --test core/tests/x.test.mjs"), "test");
  assert.equal(classifyCommand("npm ci"), "install");
  assert.equal(classifyCommand("pip install -r requirements.txt"), "install");
  assert.equal(classifyCommand("git log --oneline -n 20"), "git");
  assert.equal(classifyCommand("ruff check ."), "lint");
  assert.equal(classifyCommand("node build.mjs"), "generic", "an unknown command gets no filter, only head/tail");
  assert.equal(classifyCommand(""), "generic");
  assert.equal(isErrorLine("  File \"a.py\", line 12"), true, "a traceback frame is an error line");
  assert.equal(isErrorLine("everything is fine"), false);
});

// ── fix history ───────────────────────────────────────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 7, 25);
const commit = (daysAgo, subject, files) =>
  `${RECORD_SEP}${Math.floor((NOW - daysAgo * DAY) / 1000)}${FIELD_SEP}${subject}\n${files.join("\n")}`;

const LOG = [
  commit(2, "fix: stats window never opens after health closes", ["src/ui_thread.py", "CHANGELOG.md"]),
  commit(9, "fix(ui): qt thread restart", ["src/ui_thread.py", "CHANGELOG.md"]),
  commit(20, "fix: tray exit hangs the process", ["src/ui_thread.py", "src/tray.py", "CHANGELOG.md"]),
  commit(30, "feat: kb editor", ["src/kb_editor.py", "CHANGELOG.md"]),
  commit(35, "feat: search ui", ["src/kb_search_ui.py", "CHANGELOG.md"]),
  commit(40, "feat: deep research", ["src/kb_deep_research.py", "CHANGELOG.md"]),
  commit(50, "docs: configuration", ["docs/CONFIGURATION.md", "CHANGELOG.md"]),
  commit(60, "feat: graph kb", ["src/kb_graph.py", "CHANGELOG.md"]),
  commit(400, "fix: ancient crash nobody remembers", ["src/legacy.py", "CHANGELOG.md"])
].join("");

test("looksLikeFixCommit: a conventional type wins over a stray word in the description", () => {
  assert.equal(looksLikeFixCommit("fix: stats window never opens"), true);
  assert.equal(looksLikeFixCommit("fix(ui): qt thread restart"), true);
  assert.equal(looksLikeFixCommit("feat: fix the layout gap while adding the panel"), false, "a feature that says 'fix' is not a fix");
  assert.equal(looksLikeFixCommit("resolve the crash on exit"), true);
  assert.equal(looksLikeFixCommit("closes #412"), true);
  assert.equal(looksLikeFixCommit("feat: add search"), false);
  assert.equal(looksLikeFixCommit("docs: configuration"), false);
});

test("parseFixHistory: fixes are recency-weighted; every commit counts toward the denominator", () => {
  const h = parseFixHistory(LOG, { now: NOW });
  assert.equal(h.commits, 9);
  assert.equal(h.fixCommits, 4);
  const ui = h.files.get("src/ui_thread.py");
  assert.equal(ui.fixes, 3);
  assert.equal(ui.commits, 3);
  const legacy = h.files.get("src/legacy.py");
  assert.equal(legacy.fixes, 1);
  assert.ok(ui.weighted > legacy.weighted * 3, "a fix from last week outweighs one from over a year ago");
});

test("fixMagnets: the field case — the file that broke four releases in a row is named", () => {
  const h = parseFixHistory(LOG, { now: NOW });
  const magnets = fixMagnets(h, ["src/ui_thread.py", "src/kb_editor.py"]);
  assert.equal(magnets.length, 1);
  assert.equal(magnets[0].file, "src/ui_thread.py");
  assert.equal(magnets[0].fixes, 3);
  assert.ok(magnets[0].lift > 1.5);
  const note = renderFixMagnets(magnets, h);
  assert.match(note, /Bug magnet/);
  assert.match(note, /exit gate actually exercises/, "the advisory has to be actionable, not just alarming");
  assert.match(note, /not a prediction/, "history is not a risk score — repowise measured that distinction for us");
});

test("fixMagnets: a file that rides along with EVERY commit is not a bug magnet", () => {
  // Our own repository forced this test: CHANGELOG.md and the version manifests are touched by every release
  // commit, so raw fix counts put them at the top while they carry no signal at all.
  const h = parseFixHistory(LOG, { now: NOW });
  assert.equal(h.files.get("CHANGELOG.md").fixes, 4, "it really is in every fix commit");
  assert.deepEqual(fixMagnets(h, ["CHANGELOG.md"]), [], "and it is still not a magnet — its lift is 1");
});

test("fixMagnets: silence when there is nothing to say", () => {
  const h = parseFixHistory(LOG, { now: NOW });
  assert.deepEqual(fixMagnets(h, ["src/kb_graph.py"]), [], "a file with no fix history");
  assert.deepEqual(fixMagnets(h, ["src/legacy.py"]), [], "one old fix is not a pattern");
  assert.deepEqual(fixMagnets(h, []), []);
  assert.deepEqual(fixMagnets(parseFixHistory("", { now: NOW }), ["a.py"]), [], "an empty/unreadable log claims nothing");
  assert.equal(renderFixMagnets([], null), null);
});

// ── the harness's v3.41.0 findings ────────────────────────────────────────────────────────────────

test("distill: the 'did not fit' count reconciles with what is actually on screen", () => {
  // FEEDBACK (harness v3.41.0 §3): the count was `errors.length - placed.taken`, which ignored that the head and
  // the tail are drawn from the SAME array and already carry some of those failure lines — so it reported lines
  // as missing while they were on screen, overstating by 5 at a 2 000-char budget and by 21 at 10 000 (the error
  // grew with the budget, because a bigger head/tail overlaps more). Safe in direction, wrong as arithmetic: a
  // number an operator reads has to reconcile.
  const failures = Array.from({ length: 500 }, (_, i) => `FAILED tests/test_x.py::test_${i} - AssertionError: boom ${i}`);
  const raw = [...Array.from({ length: 50 }, (_, i) => `collected ${i} items`), ...failures, "=== 500 failed in 30s ==="].join("\n");
  for (const limit of [2000, 4000, 6000, 10000]) {
    const out = distillOutput(raw, { limit, command: "pytest -q" });
    const shown = new Set(out.split("\n").filter((l) => l.startsWith("FAILED ")));
    const stated = Number(/(\d+) more failure line\(s\) did not fit/.exec(out)?.[1] ?? 0);
    assert.equal(stated, failures.length - shown.size, `limit ${limit}: the stated count must equal what is genuinely absent`);
    assert.ok(shown.size > 0, `limit ${limit}: failures still lead the budget`);
  }
});

test("distill: with a spill note, the lines that did not fit are pointed AT it", () => {
  const failures = Array.from({ length: 300 }, (_, i) => `FAILED t.py::t_${i} - AssertionError: ${i}`);
  const out = distillOutput(failures.join("\n"), { limit: 1500, command: "pytest", note: "...[full output: .reckon/spill/r/1.txt]" });
  assert.match(out, /did not fit this budget — they are in the saved output below/);
  assert.match(out, /\.reckon\/spill\/r\/1\.txt/, "omissions stay reversible; the count tells you it is worth going there");
});
