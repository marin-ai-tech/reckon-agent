// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA v3.6.5 B4 — the agent orphaned its own strongest test): on a dual-backend task the
// agent mirrored Python's filename convention onto a Node test (`test_powernet_solar.mjs` among
// `*.test.mjs` siblings), so its best 5-case suite was NEVER collected by the gate glob — the gate
// stayed green and "covered" while the strongest coverage sat inert. The mutation-check caught the
// SYMPTOM (weak gated coverage); this static, deterministic guard catches the CAUSE upstream: a
// NEWLY-CREATED test file must match the test-discovery convention its directory's existing sibling
// tests actually use. Advisory — no same-ecosystem siblings means no inference, no finding.

import fs from "node:fs";
import path from "node:path";

const JS_SUFFIX_RE = /\.(test|spec)\.(mjs|cjs|jsx?|tsx?)$/i; // canonical Node style: name.test.mjs
const JS_PREFIX_RE = /^test_[^/\\]*\.(mjs|cjs|jsx?|tsx?)$/i; // Python-style prefix carried onto a JS file
const PY_PREFIX_RE = /^test_[^/\\]*\.py$/i; // canonical pytest style: test_name.py
const PY_SUFFIX_RE = /(?:^|[^/\\])_test\.py$/i; // suffix style on a Python file

/** Classify a basename's test-naming convention, or null when it doesn't look like a test file. */
export function testNamingStyle(basename) {
  const name = String(basename ?? "");
  if (JS_SUFFIX_RE.test(name)) return { eco: "js", style: "suffix" };
  if (JS_PREFIX_RE.test(name)) return { eco: "js", style: "prefix" };
  if (PY_PREFIX_RE.test(name)) return { eco: "py", style: "prefix" };
  if (PY_SUFFIX_RE.test(name)) return { eco: "py", style: "suffix" };
  return null;
}

/** The conventional rename for a mis-styled test file (JS wants suffix style; Python wants prefix style). */
export function suggestTestRename(basename) {
  const name = String(basename ?? "");
  if (JS_PREFIX_RE.test(name)) {
    // test_powernet_solar.mjs -> powernet_solar.test.mjs
    const stem = name.replace(/^test_/i, "");
    const ext = path.extname(stem);
    return `${stem.slice(0, -ext.length)}.test${ext}`;
  }
  if (PY_SUFFIX_RE.test(name)) {
    // powernet_test.py -> test_powernet.py
    return `test_${name.replace(/_test\.py$/i, "")}.py`;
  }
  return name;
}

/**
 * Pure core: for each newly-created file that LOOKS like a test, compare its naming style with the
 * dominant style of the SAME-ecosystem sibling tests in its directory (`listSiblings(relDir)` returns
 * basenames; created files are excluded from the sibling sample). A mismatch = an orphan candidate.
 * Returns [{ file, expected, siblingStyle, siblingExample }].
 */
export function detectOrphanedTests(createdFiles, listSiblings) {
  const created = (Array.isArray(createdFiles) ? createdFiles : []).map((f) => String(f).replace(/\\/g, "/"));
  const createdBase = new Set(created.map((f) => path.posix.basename(f)));
  const findings = [];
  for (const rel of created) {
    const base = path.posix.basename(rel);
    const mine = testNamingStyle(base);
    if (!mine) continue;
    const dir = path.posix.dirname(rel);
    let siblings = [];
    try {
      siblings = listSiblings(dir) ?? [];
    } catch {
      siblings = [];
    }
    const styles = { suffix: [], prefix: [] };
    for (const s of siblings) {
      if (createdBase.has(s)) continue; // don't let this run's own files vote
      const st = testNamingStyle(s);
      if (st && st.eco === mine.eco) styles[st.style].push(s);
    }
    const dominant =
      styles.suffix.length > styles.prefix.length ? "suffix" : styles.prefix.length > styles.suffix.length ? "prefix" : null;
    if (!dominant || dominant === mine.style) continue; // no basis to infer, or already conforming
    const expected = suggestTestRename(base);
    if (expected === base) continue;
    findings.push({
      file: rel,
      expected: dir === "." ? expected : `${dir}/${expected}`,
      siblingStyle: dominant,
      siblingExample: styles[dominant][0]
    });
  }
  return findings;
}

/** Filesystem-backed wrapper over `workspaceRoot` (best-effort: [] on any error). */
export function detectOrphanedTestsFs(workspaceRoot, createdFiles) {
  const root = path.resolve(String(workspaceRoot ?? "."));
  return detectOrphanedTests(createdFiles, (relDir) => {
    const abs = path.resolve(root, relDir);
    if (!(abs === root || abs.startsWith(root + path.sep))) return [];
    return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  });
}
