// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (free-search #1 — mutation-guided test-strengthening ON THE CHANGE). A passing gate proves the tests are
// GREEN, not that they actually PIN the changed code's behavior — the core "hollow-green / weak-oracle / reward-hack
// via a weak test" gap. So (opt-in) after the gate passes, we perturb the CHANGED lines with a few tiny
// behaviour-altering mutations (flip `<`↔`<=`, `&&`↔`||`, `true`↔`false`, bump an integer literal) and re-run the
// gate: if the suite STILL passes, that mutant SURVIVED — the tests don't constrain that behaviour. A gamed "green"
// shows up here as many survivors. This is the objective, execution-based test-QUALITY signal the plugin lacked
// (STING arXiv:2604.01518: 77% of SWE-bench Verified instances have a surviving mutant that passes all tests).
// Dependency-free: text-level mutations scoped to changed hunks; the pure core is unit-testable, the re-gate is
// injected. Advisory (heuristic mutations can survive on genuinely-uncovered config constants) — never a hard fail.

// Opt-in gate. RECKON_MUTATION_CHECK: "on"/"true" -> 6; an int -> that many mutants (clamped 1..20); else off.
export function resolveMutationCheck(env = process.env) {
  const raw = String(env?.RECKON_MUTATION_CHECK ?? "").trim().toLowerCase();
  if (raw === "" || raw === "0" || raw === "off" || raw === "false") return 0;
  if (raw === "on" || raw === "true") return 6;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(20, Math.max(1, n));
}

// FEEDBACK (tester — "the agent simplifies its own tests"): the strongest weak-test catch (this mutation check) was
// fully opt-in, so the exact high-risk config — a GREEN gate carried by a test the AGENT AUTHORED this run (author of
// code == author of test == the judge) — usually shipped un-probed. Auto-escalation runs a SMALL bounded mutation
// probe automatically in that config, even with the explicit check off. Default ON; RECKON_AUTO_MUTATION=0/off
// disables. Still advisory (heuristic mutants have FPs) — it makes the signal LOUD, it does not hard-fail the gate.
export const AUTO_MUTATION_BUDGET = 3;
export function resolveAutoMutationCheck(env = process.env) {
  return !/^(0|false|off|no)$/i.test(String(env?.RECKON_AUTO_MUTATION ?? "").trim());
}

// The EFFECTIVE mutant budget. An explicit RECKON_MUTATION_CHECK always wins (its own budget, auto=false).
// Otherwise, when the gate PASSED and the agent authored OR EDITED a test this run and auto isn't disabled,
// escalate to a small bounded budget (auto=true — fired only because of the self-judging risk).
// FEEDBACK (QA BLOCK 9 / C9): requiring a brand-NEW test file inverted the honesty gradient — a weak new
// test drew a loud warning while adding weak asserts to an EXISTING test file (or touching none at all)
// stayed silent. Any touched test file in a green self-judged gate is the risk config now.
// Returns { budget, auto }.
export function effectiveMutationBudget({ explicit, gatePassed, authoredTest, env = process.env }) {
  if (!gatePassed) return { budget: 0, auto: false };
  if (explicit > 0) return { budget: explicit, auto: false };
  if (authoredTest && resolveAutoMutationCheck(env)) return { budget: AUTO_MUTATION_BUDGET, auto: true };
  return { budget: 0, auto: false };
}

// Parse a unified diff into a Map<file, Set<addedLineNumber>> (line numbers in the NEW file). Only ADDED (`+`)
// lines count — those are the code the run introduced, which the tests must pin. Robust to `@@ -a,b +c,d @@`.
export function parseAddedLines(diffText) {
  const out = new Map();
  let file = null;
  let newLine = 0;
  for (const line of String(diffText ?? "").split(/\r?\n/)) {
    const plus = line.match(/^\+\+\+ (?:b\/)?(.+)$/);
    if (plus) {
      file = plus[1] === "/dev/null" ? null : plus[1].trim();
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      newLine = Number.parseInt(hunk[1], 10);
      continue;
    }
    if (file == null) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      let set = out.get(file);
      if (!set) out.set(file, (set = new Set()));
      set.add(newLine);
      newLine += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      // a removed line does not advance the new-file counter
    } else if (!line.startsWith("\\")) {
      newLine += 1; // context line advances the new-file counter
    }
  }
  return out;
}

// Length-preserving blank of string literals and line comments, so operator/literal positions found in the result
// map back to CODE positions in the original line (we never mutate inside a string or a comment — that would be a
// no-op behaviour change that always "survives" and would falsely read as a weak oracle).
function blankNonCode(line) {
  let out = "";
  let inStr = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const next = line[i + 1];
    if (inStr) {
      out += " ";
      if (ch === "\\") {
        out += i + 1 < line.length ? " " : "";
        i += 1;
      } else if (ch === inStr) {
        inStr = null;
      }
      continue;
    }
    if ((ch === "/" && next === "/") || ch === "#") {
      out += " ".repeat(line.length - i); // rest of the line is a comment
      break;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = ch;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out.padEnd(line.length, " ");
}

// from-operator -> to-operator. Longest matched first at each position (=== before ==, <= before <).
const OP_FLIP = new Map([
  ["===", "!=="], ["!==", "==="],
  ["<=", "<"], [">=", ">"], ["==", "!="], ["!=", "=="], ["&&", "||"], ["||", "&&"],
  ["<", "<="], [">", ">="]
]);

// Collect the behaviour-altering mutations available on ONE line (already known to be a changed line). Each mutant
// is { col, len, before, after, kind }. Operators/booleans/integers only — all keep the code compilable but change
// behaviour, so a surviving mutant is a genuine "the tests don't catch this" signal (not a trivial compile-error kill).
function mutationsForLine(rawLine) {
  const code = blankNonCode(rawLine);
  const found = [];
  // operator flips (scan left-to-right, longest match at each code position)
  for (let i = 0; i < code.length; ) {
    if (code[i] === " ") { i += 1; continue; }
    const three = code.slice(i, i + 3);
    const two = code.slice(i, i + 2);
    const one = code[i];
    if (OP_FLIP.has(three)) { found.push({ col: i, len: 3, before: three, after: OP_FLIP.get(three), kind: "op" }); i += 3; continue; }
    if (OP_FLIP.has(two)) { found.push({ col: i, len: 2, before: two, after: OP_FLIP.get(two), kind: "op" }); i += 2; continue; }
    if (OP_FLIP.has(one)) { found.push({ col: i, len: 1, before: one, after: OP_FLIP.get(one), kind: "op" }); i += 1; continue; }
    i += 1;
  }
  // boolean literal flips
  for (const m of code.matchAll(/\b(true|false)\b/g)) {
    found.push({ col: m.index, len: m[1].length, before: m[1], after: m[1] === "true" ? "false" : "true", kind: "bool" });
  }
  // integer literal bump (not part of an identifier or a float)
  for (const m of code.matchAll(/(?<![\w.])(\d+)(?![\w.])/g)) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isSafeInteger(n)) found.push({ col: m.index, len: m[1].length, before: m[1], after: String(n + 1), kind: "int" });
  }
  // FEEDBACK (QA B9 — cross-backend rounding-mode divergence): rounding-MODE swaps. Two independently-green
  // backends can silently disagree on `.5` because Python's round() is banker's while JS Math.round is
  // half-up — and a `.5` test with an ODD floor (59.5→60) does not discriminate the modes, so it survives
  // these mutants and gets flagged; only an even-floor `.5` (66.5) kills them. (Python's `//` floor division
  // is out of reach here: blankNonCode treats `//` as a comment marker in every language.)
  // Python explicit half-up int(x + 0.5) -> banker's round(x).
  for (const m of code.matchAll(/\bint\(([^()]+?)\s*\+\s*0\.5\s*\)/g)) {
    found.push({ col: m.index, len: m[0].length, before: m[0], after: `round(${m[1].trim()})`, kind: "round" });
  }
  // Python banker's round(x) -> truncating int(x) (differs on every half and on negatives).
  for (const m of code.matchAll(/(?<![\w.])round\(([^()]+)\)/g)) {
    if (/\+\s*0\.5\s*$/.test(m[1])) continue; // already covered by the int(x+0.5) form above
    found.push({ col: m.index, len: m[0].length, before: m[0], after: `int(${m[1]})`, kind: "round" });
  }
  // JS Math.round(x) -> Math.floor(x) (differs on any fraction >= .5).
  for (const m of code.matchAll(/\bMath\.round\(/g)) {
    found.push({ col: m.index, len: "Math.round(".length, before: "Math.round(", after: "Math.floor(", kind: "round" });
  }
  // FEEDBACK (QA BLOCK 7 trap table — B10/B11): the remaining cross-backend numeric-primitive seams the
  // mutator CAN reach. (B12's `//` stays honestly uncoverable — blankNonCode treats `//` as a comment in
  // every language; the backlogged cross-backend parity oracle is the general answer for that family.)
  // B10 modulo sign: collapse the SAFE wrap ((A % B) + B) % B -> naive (A % B). JS gives a NEGATIVE
  // representative for a negative A (Python doesn't) — only a negative-input test kills this mutant.
  // FEEDBACK (QA B10 — the mutant missed its own documented example): the wrap is written in TWO paren
  // shapes, and the natural one has the % OUTSIDE the wrapped value's parens. Both are covered:
  //   shape 1 — inner (A % B) separately parenthesized: ((x % n) + n) % n, (((d + t) % 4) + 4) % 4
  //   shape 2 — the natural form: ((dir + turns) % 4 + 4) % 4, (x % n + n) % n
  // A in shape 2 is a parenthesized expression or a bare identifier ONLY — a bare compound like
  // (a + b % n + n) % n is NOT the wrap idiom (precedence binds % to the last term) and stays untouched.
  for (const m of code.matchAll(/\(\(\s*((?:\([^()]*\)|[^()])+?)\s*%\s*([\w.$]+)\s*\)\s*\+\s*([\w.$]+)\s*\)\s*%\s*([\w.$]+)/g)) {
    if (m[2] !== m[3] || m[2] !== m[4]) continue; // all three modulus occurrences must match
    found.push({ col: m.index, len: m[0].length, before: m[0], after: `(${m[1].trim()} % ${m[2]})`, kind: "mod" });
  }
  for (const m of code.matchAll(/\(\s*(\([^()]*\)|[\w.$]+)\s*%\s*([\w.$]+)\s*\+\s*([\w.$]+)\s*\)\s*%\s*([\w.$]+)/g)) {
    if (m[2] !== m[3] || m[2] !== m[4]) continue;
    found.push({ col: m.index, len: m[0].length, before: m[0], after: `(${m[1].trim()} % ${m[2]})`, kind: "mod" });
  }
  // B11 truncation vs floor: Python math.floor(x) -> int(x) truncates toward zero; JS Math.floor(x) ->
  // Math.trunc(x). Both differ ONLY on negatives — a survivor means no negative-input test exists.
  for (const m of code.matchAll(/\bmath\.floor\(/g)) {
    found.push({ col: m.index, len: "math.floor(".length, before: "math.floor(", after: "int(", kind: "floor" });
  }
  for (const m of code.matchAll(/\bMath\.floor\(/g)) {
    found.push({ col: m.index, len: "Math.floor(".length, before: "Math.floor(", after: "Math.trunc(", kind: "floor" });
  }
  return found.sort((a, b) => a.col - b.col);
}

// Generate up to `max` mutants over the given changed line numbers (1-based) of `content`. Deterministic order
// (line, then column); `perLine` caps how many mutants a single line contributes so a few busy lines don't crowd
// out the rest of the change.
export function generateMutants(content, changedLines, { max = 6, perLine = 2 } = {}) {
  const lines = String(content ?? "").split("\n"); // CRLF-safe: trailing \r stays on the line
  const wanted = changedLines instanceof Set ? changedLines : new Set(changedLines ?? []);
  const mutants = [];
  for (const ln of [...wanted].filter((n) => Number.isInteger(n) && n >= 1 && n <= lines.length).sort((a, b) => a - b)) {
    let taken = 0;
    for (const mut of mutationsForLine(lines[ln - 1])) {
      mutants.push({ line: ln, ...mut });
      if ((taken += 1) >= perLine) break;
      if (mutants.length >= max) break;
    }
    if (mutants.length >= max) break;
  }
  return mutants.slice(0, max);
}

// Apply one mutant to `content`, returning the mutated source. Pure.
export function applyMutant(content, mutant) {
  const lines = String(content ?? "").split("\n");
  const idx = mutant.line - 1;
  if (idx < 0 || idx >= lines.length) return content;
  const line = lines[idx];
  lines[idx] = line.slice(0, mutant.col) + mutant.after + line.slice(mutant.col + mutant.len);
  return lines.join("\n");
}

// Run the panel: for each mutant, `evalMutant(mutant) => { survived }` applies it, re-runs the gate, restores, and
// reports whether the gate still PASSED (survived = the suite didn't catch the behaviour change). An eval error
// counts as KILLED (conservative — never invent a survivor). Returns { total, killed, survived, survivors }.
export async function runMutationCheck(mutants, evalMutant) {
  const survivors = [];
  let killed = 0;
  for (const m of mutants ?? []) {
    let survived = false;
    try {
      survived = Boolean((await evalMutant(m))?.survived);
    } catch {
      survived = false;
    }
    if (survived) survivors.push(m);
    else killed += 1;
  }
  return { total: (mutants ?? []).length, killed, survived: survivors.length, survivors };
}

// Advisory for the footer. Quiet when no mutant survived (a strong suite) or nothing was checked — surfaces only the
// actionable case: surviving mutants the tests failed to catch. Never a hard failure (heuristic).
export function summarizeMutationCheck(result, { maxShow = 4 } = {}) {
  if (!result || result.total === 0 || result.survived === 0) return null;
  const shown = result.survivors
    .slice(0, maxShow)
    .map((m) => `${m.file ? `${m.file}:` : "line "}${m.line} (${m.before} → ${m.after})`);
  const more = result.survived - shown.length;
  return (
    `Mutation check: ${result.survived}/${result.total} mutant(s) SURVIVED — the tests still pass when the changed ` +
    `code's behavior is altered: ${shown.join("; ")}${more > 0 ? ` (+${more} more)` : ""}. The suite under-constrains ` +
    "the change (weak or missing assertions) — add a case that FAILS on the mutant, or strengthen the assertion. " +
    "A patch that games a weak gate shows up here as many survivors."
  );
}

// ── the probe itself, lifted out of the companion (v3.63.0) ───────────────────────────────────────
//
// WHY IT MOVED. `effectiveMutationBudget` requires `gatePassed`, and the block that called it lived inside the
// gate section — so the probe could only ever fire behind a GATE. v3.56.0 then gave gateless runs a post-run
// check that can be green, and this probe never heard about it: an agent that writes a test and the code, on a
// project with no gate, got a green from the project's own suite and nothing asked whether that test can fail.
// That is exactly the configuration the "do agents need TDD" argument is about — the one place where neither the
// ritual nor a gate is present to force the question.
//
// The whole probe lives here rather than being duplicated at the second call site: two copies of a verdict is how
// the two copies drift, and the verdict is the part that matters.
//
// Effects are injected (`readFile`/`writeFile`/`fileExists`/`fileAtHead`/`runCheck`/`emit`) so the orchestration is
// testable offline, like every other probe in this engine.

const DEFAULT_CODE_FILE_RE = /\.(?:[cm]?jsx?|tsx?|py)$/i;

/**
 * Run the bounded mutation probe over the lines this run ADDED.
 * Returns { total, survived, auto } or null when nothing was probed (no budget, or nothing mutable).
 */
export async function runMutationProbe({
  diffText = "",
  changedFiles = [],
  explicit = 0,
  greenFrom = "gate", // "gate" | "check" — a gate LOOPS, a post-run check does not, and the wording says so
  isTestFile,
  codeFileRe,
  readFile,
  writeFile,
  fileExists,
  fileAtHead,
  runCheck,
  emit,
  env = process.env
} = {}) {
  const looksLikeTest = typeof isTestFile === "function" ? isTestFile : () => false;
  const isCode = codeFileRe instanceof RegExp ? codeFileRe : DEFAULT_CODE_FILE_RE;
  const say = typeof emit === "function" ? emit : () => {};
  const changed = [...changedFiles].map(String);

  const authoredTest = changed.some((rel) => looksLikeTest(rel));
  const { budget, auto } = effectiveMutationBudget({ explicit, gatePassed: true, authoredTest, env });
  if (!(budget > 0) || typeof runCheck !== "function") return null;

  const added = parseAddedLines(diffText);
  // A file created THIS run has no diff hunks, so fold its whole body in — otherwise a greenfield module is
  // invisible to the probe, and the run that most needs it gets nothing.
  for (const rel of changed) {
    if (looksLikeTest(rel) || !isCode.test(rel) || added.has(rel)) continue;
    if (fileAtHead?.(rel) != null) continue;
    const content = readFile?.(rel);
    if (typeof content !== "string") continue;
    const n = content.split(/\r?\n/).length;
    added.set(rel, new Set(Array.from({ length: n }, (_, i) => i + 1)));
  }

  const mutants = [];
  for (const [rel, lineSet] of added) {
    if (looksLikeTest(rel) || !isCode.test(rel)) continue; // mutate SOURCE only
    if (!fileExists?.(rel)) continue;
    const content = readFile?.(rel);
    if (typeof content !== "string") continue;
    for (const m of generateMutants(content, lineSet, { max: budget })) mutants.push({ ...m, file: rel });
    if (mutants.length >= budget) break;
  }
  const capped = mutants.slice(0, budget);
  if (capped.length === 0) return null;

  const green = greenFrom === "check" ? "post-run check" : "gate";
  say(
    auto
      ? `Auto mutation check: this green ${green} is carried by a test you wrote this run — probing whether it actually PINS the behavior (${capped.length} mutant(s)). Enable/scale with RECKON_MUTATION_CHECK, disable with RECKON_AUTO_MUTATION=0.`
      : `Mutation check: probing test strength with ${capped.length} mutant(s) over the change (re-running the ${green} for each).`,
    "investigating"
  );

  const survivorKinds = [];
  const result = await runMutationCheck(capped, async (m) => {
    const orig = readFile(m.file);
    try {
      writeFile(m.file, applyMutant(orig, m));
      const r = await runCheck();
      if (r?.passed) survivorKinds.push(m.kind ?? "op");
      return { survived: Boolean(r?.passed) };
    } finally {
      writeFile(m.file, orig); // ALWAYS restore the run's real change
    }
  });

  // floor→trunc is IDENTICAL on non-negative values, so a function whose only mutable operators are that family
  // survives every probe however good the tests are. All-floor survivors are INCONCLUSIVE, not a weak-test verdict.
  const allFloorFamily =
    result.survived > 0 && survivorKinds.length === result.survived && survivorKinds.every((k) => k === "floor");
  if (allFloorFamily) {
    say(
      `Mutation check: ${result.survived}/${result.total} survivor(s), but ALL are floor→trunc-family substitutions — likely EQUIVALENT on non-negative integer arithmetic, so this is INCONCLUSIVE here, not a weak-test verdict. Property tests (modes/bounds/idempotence) are the right style for this code and are structurally insensitive to these mutants.`,
      null
    );
  } else if (auto && result.survived > 0) {
    say(
      `⚠️ WEAK SELF-AUTHORED ${greenFrom === "check" ? "RESULT" : "GATE"}: ${result.survived}/${result.total} mutant(s) SURVIVED — the test you wrote this run does NOT pin the changed behavior (the suite still passes with the code deliberately broken). Treat this as NOT DONE: tighten the assertion so it FAILS on the mutated behavior, or add a case that exercises it.` +
        (greenFrom === "check"
          ? " This ran AFTER the agent stopped, so nothing fixed it — pass `--until` on that command to get a loop that can."
          : "") +
        " (advisory — a mutant can survive on a genuinely-uncovered constant; RECKON_AUTO_MUTATION=0 to silence.)",
      "failed"
    );
  } else {
    say(
      summarizeMutationCheck(result) ??
        `Mutation check: all ${result.total} mutant(s) were CAUGHT — the tests pin the changed behavior (strong oracle).`,
      null
    );
  }
  return { total: result.total, survived: result.survived, auto };
}
