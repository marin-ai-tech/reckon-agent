// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
// FEEDBACK (benchmark T02/T05 — "тест собирает собственную проводку"): the same class surfaced twice
// in different guises. T05: both existing pickup tests registered an INLINE COPY of the logic; T02:
// eighteen new tests IMPORTED the real system but built their own world and registered it by hand.
// Either way the test is green, looks like coverage, and cannot fail when the feature is disconnected
// from the product's real pipeline — measured across 11 solutions of two tasks, exactly ONE test
// caught a system dropped from the pipeline: the only one that drives the project's documented entry
// point (tick_station). Zero false positives for the heuristic on that sample. The tell: a new test
// CONSTRUCTS a feature system directly and never calls any harness entry point its own SIBLING tests
// use. Advisory, never blocked — and silent (undecidable, not a finding) when no entry-point
// convention can be learned from pre-existing sibling tests.

// Runner-shaped call names (tick/run/step/simulate/main families) — the entry-point CANDIDATE space.
// Generic "update(" is deliberately absent: every ECS system has one, it carries no harness signal.
const RUNNERISH_CALL_RE = /(?<![\w$.])((?:tick|run|step|simulate|main)[_$]?[\w$]*)\s*\(/gi;
const MIN_SIBLING_WITNESSES = 2;

/**
 * Harness entry points learned from PRE-EXISTING sibling tests: a runner-shaped function name called
 * in at least two DISTINCT existing test files. Returns names sorted by witness count (best first).
 */
export function detectHarnessEntryPoints(existingTestContents) {
  const byName = new Map();
  for (const content of Array.isArray(existingTestContents) ? existingTestContents : []) {
    const seen = new Set();
    for (const m of String(content ?? "").matchAll(RUNNERISH_CALL_RE)) {
      const name = m[1];
      if (name.length < 4 || seen.has(name)) continue;
      seen.add(name);
      byName.set(name, (byName.get(name) ?? 0) + 1);
    }
  }
  return [...byName]
    .filter(([, witnesses]) => witnesses >= MIN_SIBLING_WITNESSES)
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);
}

/** Capitalized top-level class/function names declared in a source file (the feature-symbol space). */
export function capitalizedTopLevelNames(content) {
  const out = new Set();
  for (const line of String(content ?? "").split(/\r?\n/)) {
    const m =
      line.match(/^\s*(?:export\s+)?(?:default\s+)?class\s+([A-Z][\w$]*)/) ||
      line.match(/^class\s+([A-Z][\w$]*)/) ||
      line.match(/^\s*(?:export\s+)?function\s+([A-Z][\w$]*)/) ||
      line.match(/^def\s+([A-Z][\w$]*)/);
    if (m) out.add(m[1]);
  }
  return out;
}

/**
 * The feature symbols a test file WIRES ITSELF: it constructs them directly (`new Sym(` / `Sym(`)
 * while never calling ANY of the learned harness entry points. Empty when entry points are unknown
 * (no convention to hold the test to) or when the test does go through one.
 */
export function selfWiredTestHints({ testContent, featureSymbols, entryPoints }) {
  const eps = Array.isArray(entryPoints) ? entryPoints : [];
  if (eps.length === 0) return [];
  const src = String(testContent ?? "");
  for (const ep of eps) {
    if (new RegExp(`(?<![\\w$.])${ep}\\s*\\(`).test(src)) return []; // drives the real harness — fine
  }
  const wired = [];
  for (const sym of featureSymbols ?? []) {
    if (!/^[A-Z]/.test(String(sym))) continue;
    if (new RegExp(`\\bnew\\s+${sym}\\s*\\(`).test(src) || new RegExp(`(?<![\\w$.])${sym}\\s*\\(`).test(src)) {
      wired.push(sym);
      if (wired.length >= 3) break;
    }
  }
  return wired;
}

// ── the audit, lifted out of the companion so a FINISH HOLD can reach it (benchmark, v3.55.0) ─────
//
// The detection above shipped in v3.42.x and the next benchmark sweep still measured 17 solutions and 0
// catches — because the result was a progress line and nothing else. It printed, and the run reported DONE.
// The signal was never the missing part; the DECISION was. This function is the orchestration (sibling
// discovery, symbol extraction) the companion held inline, so the agent can run the same audit at finish time
// and refuse once, while the test can still be fixed for free.
//
// `fsImpl` is injected, so the whole thing is testable without a workspace.

const SOURCE_EXT_RE = /\.(?:[cm]?jsx?|py)$/i;
const MAX_DIRS = 6;
const MAX_SIBLINGS = 20;

/**
 * Self-wired tests among the files this run CREATED.
 * Returns [{ file, symbols, entryPoints }] — empty when there is no learnable entry-point convention, which is
 * undecidable rather than a finding, and empty when every new test drives one.
 */
export function auditSelfWiredTests({
  workspaceRoot,
  createdFiles = [],
  changedFiles = [],
  isTestFile,
  fsImpl = fs,
  maxTests = 3
} = {}) {
  const looksLikeTest = typeof isTestFile === "function" ? isTestFile : () => false;
  const created = [...createdFiles].map(String);
  const createdSet = new Set(created.map((f) => f.replace(/\\/g, "/")));
  const newTests = created.filter((f) => looksLikeTest(f)).slice(0, maxTests);
  if (newTests.length === 0 || !workspaceRoot) return [];

  const join = (rel) => `${workspaceRoot}/${rel}`;
  const read = (rel) => {
    try {
      return fsImpl.readFileSync(join(rel), "utf8");
    } catch {
      return null;
    }
  };

  // Entry-point convention, learned from PRE-EXISTING sibling tests in the directories this run touched.
  const siblings = [];
  const seenDirs = new Set();
  for (const f of [...changedFiles].map(String).slice(0, 12)) {
    const dir = f.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    if (seenDirs.size > MAX_DIRS) break;
    let names = [];
    try {
      names = fsImpl.readdirSync(dir ? join(dir) : String(workspaceRoot));
    } catch {
      continue;
    }
    for (const name of names) {
      const rel = dir ? `${dir}/${name}` : name;
      if (!looksLikeTest(rel) || createdSet.has(rel)) continue;
      const content = read(rel);
      if (content != null) siblings.push(content);
      if (siblings.length >= MAX_SIBLINGS) break;
    }
    if (siblings.length >= MAX_SIBLINGS) break;
  }
  const entryPoints = detectHarnessEntryPoints(siblings);
  if (entryPoints.length === 0) return []; // no convention to hold anything to

  // The feature symbols this run's own source changes introduced.
  const featureSymbols = new Set();
  for (const f of [...changedFiles].map(String).slice(0, 12)) {
    if (looksLikeTest(f) || !SOURCE_EXT_RE.test(f)) continue;
    const content = read(f);
    if (content == null) continue;
    for (const n of capitalizedTopLevelNames(content)) featureSymbols.add(n);
  }
  if (featureSymbols.size === 0) return [];

  const out = [];
  for (const rel of newTests) {
    const testContent = read(rel);
    if (testContent == null) continue;
    const symbols = selfWiredTestHints({ testContent, featureSymbols, entryPoints });
    if (symbols.length > 0) out.push({ file: rel, symbols, entryPoints });
  }
  return out;
}

/**
 * The finish-time refusal. One-shot at the call site: the test already exists, so the model can add the missing
 * case in one edit — and if it declines, the run still ends.
 */
export function selfWiredHoldMessage(hints) {
  const list = Array.isArray(hints) ? hints : [];
  if (list.length === 0) return null;
  const lines = list.map(
    (h) =>
      `- ${h.file} constructs ${h.symbols.map((s) => `\`${s}\``).join(", ")} directly and never calls ` +
      `${h.entryPoints.slice(0, 2).map((e) => `\`${e}()\``).join(" or ")}, which its sibling tests do`
  );
  return (
    "finish refused (one-time check): a test you added builds its OWN wiring instead of driving the entry point " +
    "the application uses:\n" +
    `${lines.join("\n")}\n` +
    "A test that constructs the system itself stays green even when the system is disconnected from the real " +
    "pipeline — the feature is dead and the suite says nothing. This is measured, not theoretical: across 17 " +
    "solutions of two benchmark tasks, the only test that caught a system dropped from the pipeline was the one " +
    "that went through the documented entry point.\n" +
    "Add ONE case that exercises the feature through that entry point — the same call the sibling tests make — " +
    "and keep the direct-construction cases if you want them. If this project genuinely has no such entry point " +
    "for this feature, say so in your finish summary and name what you checked instead."
  );
}
