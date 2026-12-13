// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.174.0 (field, project A run 2, the 2026-09-23 field feedback R8): the operator's steer said
// the e2e red belonged to another change — "if only zz-runtime-install is red (103 passed, 1 failed), treat e2e as
// satisfied in substance" — and the engine judged the gate by its exit code for two more cycles, ≈46 minutes, to a
// verdict of NOT DONE. An allowance has to name a TEST, not an exit code: a step is allowed through only when every
// test it failed matches something the operator named, so the allowance can never widen to a red the operator did
// not see. That needs the failing tests read out of the runner's output, runner by runner.
//
// Each dialect below is pinned by the `failing` field of core/tests/fixtures/runner-tails.jsonl — the same corpus
// that pins the failure signature (v3.173.0): captured output where the runner is installed here, the field's own
// tail for Playwright, the reporter's documented format elsewhere. One identity per failing test, as the runner
// prints it (a path and a name; Playwright's `file:line:col › suite › title`), backslashes normalised, in output
// order, de-duplicated — a runner that lists a failure twice (the tree and the summary) names it once here. Only
// the summary forms a runner ALWAYS prints per failure are read, so one test never yields two identities that a
// single pattern could match only one of (that would turn an allowed red into a not-allowed one).

const norm = (s) => String(s ?? "").replace(/\\/g, "/").trim();

/** [{ re, pick }] — each yields one identity per match, or null to skip. Global + multiline, so one pass per dialect. */
const DIALECTS = [
  // node:test, TAP reporter: top-level `not ok N - name` (a subtest line is indented; a `# SKIP`/`# TODO` directive is not a failure).
  { re: /^not ok \d+ - (.+?)(?:\s+# (?:SKIP|TODO)\b.*)?$/gm, pick: (m) => (/\s# (?:SKIP|TODO)\b/i.test(m[0]) ? null : m[1]) },
  // node:test, spec reporter: top-level `✖ name (1.2ms)` — the tree line and the "failing tests" section both.
  { re: /^✖ (.+?)(?: \(\d+(?:\.\d+)?ms\))?$/gm, pick: (m) => (/^failing tests:?$/i.test(m[1]) ? null : m[1]) },
  // Jest: the `● suite › name` header of every failure block (the verbose `✕` tree line is deliberately not read).
  { re: /^\s*● (.+?)\s*$/gm, pick: (m) => (/^(?:Test suite failed to run|Console)\b/.test(m[1]) ? null : m[1]) },
  // Vitest: ` FAIL  file > suite > name` — once per failing test, whatever the reporter's tree shows.
  { re: /^ ?FAIL {1,2}(\S.+?)\s*$/gm, pick: (m) => (m[1].includes(">") ? m[1] : null) },
  // Playwright: the lines under `N failed` / `N flaky` (`path:line:col › suite › title`), and the numbered header of each
  // failure block (`1) [project] › path:line:col › suite › title ───`); the project tag is dropped so the two agree.
  { re: /^\s*(?:\d+\)\s+)?(?:\[[\w-]+\] › )?(\S+\.(?:spec|test)\.[cm]?[jt]sx?:\d+:\d+ › .+?)\s*─*\s*$/gm, pick: (m) => m[1] },
  // pytest: `FAILED path::name[ - reason]`.
  { re: /^FAILED (\S+::\S+)/gm, pick: (m) => m[1] },
  // go test: `--- FAIL: TestName (0.01s)`, subtests indented.
  { re: /^\s*--- FAIL: (\S+)/gm, pick: (m) => m[1] },
  // RSpec: `rspec ./spec/x_spec.rb:12 # description` (the "Failed examples" list).
  { re: /^rspec (\S+:\d+) # (.+?)\s*$/gm, pick: (m) => `${m[1].replace(/^\.\//, "")} # ${m[2]}` },
  // cargo test (libtest): `test name ... FAILED`, the `---- name stdout ----` block header, the `failures:` list entries.
  { re: /^test (\S+) \.\.\. FAILED$/gm, pick: (m) => m[1] },
  { re: /^---- (\S+) stdout ----$/gm, pick: (m) => m[1] }
];

/** The failing tests' printed identities, in output order, de-duplicated. `[]` when nothing is recognised. */
export function failingTests(output) {
  const text = String(output ?? "");
  const found = new Map(); // identity -> first index
  for (const d of DIALECTS) {
    for (const m of text.matchAll(d.re)) {
      const id = d.pick(m);
      if (!id) continue;
      const key = norm(id);
      if (!key) continue;
      if (!found.has(key)) found.set(key, m.index);
    }
  }
  // libtest's trailing `failures:` list — the entries after the LAST `failures:` header, until the blank line.
  const lastFailures = text.lastIndexOf("\nfailures:\n");
  if (lastFailures >= 0) {
    const at = lastFailures + "\nfailures:\n".length;
    for (const line of text.slice(at).split(/\r?\n/)) {
      const m = line.match(/^\s+([\w:]+)\s*$/);
      if (!m) break;
      if (!found.has(m[1])) found.set(m[1], at);
    }
  }
  // Mocha: the numbered list after `N failing` — `1) suite` with the title on the next line(s), ending in `:` — read
  // only there, because the same numbers mark the tree above it without the suite.
  const failingAt = text.search(/^\s*\d+ failing\s*$/m);
  if (failingAt >= 0) {
    const lines = text.slice(failingAt).split(/\r?\n/).slice(1);
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^\s*\d+\) (.+?)\s*$/);
      if (!m) continue;
      const parts = [m[1]];
      for (let j = i + 1; j < lines.length && !/:$/.test(parts.at(-1)) && /^\s+\S/.test(lines[j]) && !/^\s*\d+\) /.test(lines[j]); j += 1) {
        parts.push(lines[j].trim());
      }
      const id = norm(parts.join(" ").replace(/:$/, ""));
      if (id && !found.has(id)) found.set(id, failingAt + i);
    }
  }
  return [...found.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

/**
 * The operator-facing name of a failing test: the FILE for a `path:line:col › suite › title` identity (Playwright),
 * the identity itself otherwise, capped. What the chain trail, the verdict line and the job record print — the
 * full identity stays in the note the model reads, where the exact test matters.
 */
export function shortRedName(identity) {
  const id = norm(identity);
  const located = id.match(/^(\S+?):\d+:\d+ › /);
  if (located) return located[1];
  return id.length > 100 ? `${id.slice(0, 97)}…` : id;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does one operator pattern — a case-insensitive substring, or a `*` glob, matched anywhere — name this identity? */
export function allowFailPatternMatches(pattern, identity) {
  const p = norm(pattern).toLowerCase();
  const id = norm(identity).toLowerCase();
  if (!p || !id) return false;
  if (p.includes("*")) return new RegExp(p.split("*").map(esc).join(".*"), "s").test(id);
  return id.includes(p);
}

/**
 * Split a step's failing tests by the operator's patterns. `{ allowed, notAllowed, unused }` — `unused` is every
 * pattern that named no failing test, reported so a typo in an allowance is never silent.
 */
export function matchAllowFail(reds, patterns) {
  const pats = [...new Set((Array.isArray(patterns) ? patterns : []).map((p) => String(p ?? "").trim()).filter(Boolean))];
  const used = new Set();
  const allowed = [];
  const notAllowed = [];
  for (const red of Array.isArray(reds) ? reds : []) {
    const hit = pats.find((p) => allowFailPatternMatches(p, red));
    if (hit) {
      used.add(hit);
      allowed.push(red);
    } else {
      notAllowed.push(red);
    }
  }
  return { allowed, notAllowed, unused: pats.filter((p) => !used.has(p)) };
}

/** The comma-separated env form (`RECKON_GATE_ALLOW_FAIL`) and the repeatable flag, as one de-duplicated list. */
export function resolveAllowFailPatterns({ env = process.env, flags = [], extra = [] } = {}) {
  const fromEnv = String(env?.RECKON_GATE_ALLOW_FAIL ?? "").split(",");
  const all = [...(Array.isArray(flags) ? flags : [flags]), ...fromEnv, ...(Array.isArray(extra) ? extra : [])];
  return [...new Set(all.map((p) => String(p ?? "").trim()).filter(Boolean))];
}
