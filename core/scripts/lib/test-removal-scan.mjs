// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK EG4: while adding a new system the agent DELETED an existing passing test (a Node `roundTrip`
// test), and the gate could not see it — removing a passing test leaves the suite green (just fewer tests),
// so the "all pass" footer hid a coverage regression (and broke cross-backend parity). This is a distinct
// false-green class from the hollow gate (EF4: tests "didn't run") — here the tests "became fewer". The
// scanner compares a changed file's pre-run (HEAD) vs current contents and flags a NET decrease in test
// declarations, naming the tests that disappeared. A rename (one removed, one added) nets zero and is NOT
// flagged; only a real reduction trips it.
import { captureList } from "./regex-count.mjs";

// Line-anchored so a `test(`/`def test_` inside a string or comment mid-line doesn't count. Captures the
// test name for the report.
const JS_TEST_RE = /^[ \t]*(?:test|it)\s*\(\s*[`'"]([^`'"]+)[`'"]/gm;
const PY_TEST_RE = /^[ \t]*def\s+(test_\w+)\s*\(/gm;

function testNames(text) {
  const names = [];
  const src = String(text ?? "");
  for (const re of [JS_TEST_RE, PY_TEST_RE]) {
    names.push(...captureList(src, re));
  }
  return names;
}

// Returns rows { name } for tests present in `before` but gone in `after`, ONLY when the file's total test
// count decreased (so a pure rename — equal count — is ignored). Pure; the caller tags each row with its file.
export function detectRemovedTests(before, after) {
  const b = testNames(before);
  const a = testNames(after);
  if (a.length >= b.length) return []; // no net reduction -> not a deletion (covers renames / additions)
  const afterSet = new Set(a);
  const removed = [...new Set(b.filter((name) => !afterSet.has(name)))];
  return removed.map((name) => ({ name }));
}

// FEEDBACK EU2: the per-file removed-test check false-alarms on a REFACTOR — a test MOVED from the monolith to
// a new `<system>.test.mjs` is gone from file A but present in file B in the SAME run, yet the per-file scan
// only sees file A and cries "deleted" (the campaign's decomposition flagged all 36 moved tests). This
// run-aware version nets moves across ALL changed files: a name that disappeared from one file but APPEARS
// (added) in any file this run is a MOVE, not a deletion, and is not flagged. `fileChanges` is
// [{ file, before, after }] for every changed test-bearing file (a new file has before "", a deleted file has
// after ""). Returns rows { name, file } for genuinely-removed tests.
// FEEDBACK (QA BLOCK 10 §3.1 — two false alarms in a row, then a real wolf): a REWRITE that renames
// tests (26→26 and 7→7 counts, under RECKON_ALLOW_ORACLE_UPDATE=1, i.e. exactly the flag that permits
// renames) read as "4 deleted" / "10 deleted", because names were compared without the count gate that
// detectRemovedTests already had. The COUNT is the arbiter of "removed"; names only label what went
// missing. A file whose test count did not decrease contributed renames, not deletions — skip it. The
// real deletion (test_bounty.py 6→2) still names all six missing tests, because its count dropped.
export function netRemovedTests(fileChanges) {
  const per = (fileChanges ?? []).map((fc) => {
    const beforeNames = testNames(fc.before);
    const afterNames = testNames(fc.after);
    return {
      file: fc.file,
      before: new Set(beforeNames),
      after: new Set(afterNames),
      countDecreased: afterNames.length < beforeNames.length
    };
  });
  const addedAnywhere = new Set();
  for (const p of per) {
    for (const name of p.after) if (!p.before.has(name)) addedAnywhere.add(name);
  }
  const rows = [];
  const seen = new Set();
  for (const p of per) {
    if (!p.countDecreased) continue; // equal-or-grown count => renames/additions, never a net deletion
    for (const name of p.before) {
      if (p.after.has(name) || addedAnywhere.has(name)) continue; // still here, or moved elsewhere this run
      const key = `${p.file}::${name}`;
      if (!seen.has(key)) {
        seen.add(key);
        rows.push({ name, file: p.file });
      }
    }
  }
  return rows;
}

// JS/TS test names only — `test('NAME')` / `it('NAME')`. Used for cross-file duplicate detection: JS test
// names are descriptive and unique (e.g. 'GravGen: charges'), so the SAME one in two files is a real copy.
// Python `def test_NAME` is NOT used here — generic method names like `test_round_trip` legitimately recur in
// many per-system files, so cross-file same-name would false-positive there.
function jsTestNamesOnly(text) {
  const names = [];
  const re = /^[ \t]*(?:test|it)\s*\(\s*[`'"]([^`'"]+)[`'"]/gm;
  names.push(...captureList(text, re));
  return names;
}

// FEEDBACK EW3: a CROSS-FILE duplicate — the agent "split" a test by COPYING it into a new file while leaving
// the original in the monolith, so the same JS test now lives in two files. The per-scope duplicate scanner
// (within one file) can't see it, and `node --test` runs both copies green. This is the inverse of EU2's
// move: a MOVE removes the name from the old file (it ends up in ONE file); a COPY leaves it in both. Flag a
// JS test name that, after the run, exists in >= 2 distinct files AND was ADDED to at least one this run (so a
// name that already lived in two files, untouched, is not flagged). `fileChanges` is [{ file, before, after }].
// Returns rows { name, files }.
export function crossFileDuplicateTests(fileChanges) {
  const filesByName = new Map(); // name -> Set(files whose `after` contains it)
  const addedAnywhere = new Set();
  for (const fc of fileChanges ?? []) {
    const before = new Set(jsTestNamesOnly(fc.before));
    for (const name of jsTestNamesOnly(fc.after)) {
      if (!filesByName.has(name)) filesByName.set(name, new Set());
      filesByName.get(name).add(fc.file);
      if (!before.has(name)) addedAnywhere.add(name);
    }
  }
  const rows = [];
  for (const [name, files] of filesByName) {
    if (files.size >= 2 && addedAnywhere.has(name)) {
      rows.push({ name, files: [...files].sort() });
    }
  }
  return rows;
}

// FEEDBACK ER4: count a test within its SCOPE, not the whole file. The same `def test_round_trip` lives in
// many DIFFERENT Python classes (TestBotany/TestSmelter/…) — all legitimate, distinct tests — so a file-wide
// count falsely inflates (reported test_round_trip×18 when only one class actually duplicated it). Key each
// test by its enclosing container (Python `class`, JS `describe`) using indentation, so a duplicate is only
// the SAME name twice in the SAME scope. Returns the scoped keys `scope::name` in order.
function scopedTestKeys(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const stack = []; // { indent, label }
  const keys = [];
  const indentOf = (l) => (l.match(/^[ \t]*/)[0].replace(/\t/g, "    ").length);
  for (const line of lines) {
    if (!line.trim()) continue;
    const ind = indentOf(line);
    // leaving any container we've dedented out of
    while (stack.length && stack[stack.length - 1].indent >= ind) stack.pop();
    const cls = line.match(/^[ \t]*class\s+(\w+)/);
    if (cls) {
      stack.push({ indent: ind, label: `class:${cls[1]}` });
      continue;
    }
    const desc = line.match(/^[ \t]*describe\s*\(\s*[`'"]([^`'"]+)/);
    if (desc) {
      stack.push({ indent: ind, label: `describe:${desc[1]}` });
      continue;
    }
    const js = line.match(/^[ \t]*(?:test|it)\s*\(\s*[`'"]([^`'"]+)/);
    const py = line.match(/^[ \t]*def\s+(test_\w+)\s*\(/);
    const name = js ? js[1] : py ? py[1] : null;
    if (name) {
      const scope = stack.length ? stack[stack.length - 1].label : "<file>";
      keys.push(`${scope}::${name}`);
    }
  }
  return keys;
}

function countKeys(text) {
  const counts = new Map();
  for (const key of scopedTestKeys(text)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

// FEEDBACK EQ6.2/ER4: a test block written TWICE in the SAME scope (`test('NAME'`/`def test_NAME` appearing
// more than once inside one class/describe) passes every guard — the gate (duplicates pass), dead-code (a
// duplicate block isn't an unused var), EM1 (a test file WAS changed) and EG4 (it's not a deletion). The agent
// did exactly this. Flag a name the run introduced a SAME-SCOPE duplicate of: count >= 2 in the new content
// AND more than before (a pre-existing duplicate it didn't touch is ignored). Same name in DIFFERENT classes
// is NOT a duplicate. Returns rows { name, count }. Pure; the caller tags each row with its file.
export function detectDuplicateTests(before, after) {
  const a = countKeys(after);
  const b = countKeys(before);
  const rows = [];
  for (const [key, count] of a) {
    if (count >= 2 && count > (b.get(key) ?? 0)) {
      rows.push({ name: key.slice(key.indexOf("::") + 2), count });
    }
  }
  return rows;
}
