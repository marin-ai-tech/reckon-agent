// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM repowise (`repowise distill`, docs/agent/DISTILL.md). Two things it does that our distiller did not:
//
//  1. A GUARANTEE — "every error/failure-classified line in the raw output appears in the distilled rendering",
//     enforced by tests. Ours is the same rule with its one honest condition stated: no failure is ever dropped in
//     FAVOUR of non-failure content, and what a finite budget cannot hold is counted exactly rather than dropped
//     quietly. Ours kept a head, a tail and up to TWENTY recognised signal lines from the
//     elided middle (`if (signal.length >= 20) break;`), so a run with fifty failing tests silently lost thirty of
//     them — and the reckon-office campaign's recurring complaint was exactly this: the traceback that mattered
//     was in the part we threw away. Failures now have first claim on the budget; the head and the tail are what
//     gets sacrificed when there is not enough room, never the other way round.
//
//  2. PER-COMMAND FILTERS — a test runner's dot parade, a package manager's resolver progress and a `git log`'s
//     bodies are predictable NOISE, and dropping them costs nothing. Their measured savings: pytest −61%,
//     `git log` −89%, `npm ci` −99.5%. Ours treated every command as an opaque blob and paid the same head/tail
//     tax on all of them — while our gate commands are almost always a test runner.
//
// Reversibility we already had (v3.34.0): the full output is spilled and the elision marker names the file, which
// is their `repowise expand <ref>` in the shape our own read tools already understand.

// A line that reports a FAILURE. This set decides what can never be dropped, so it is deliberately broad — a false
// positive costs one retained line, a miss costs the one line the operator needed.
const ERROR_LINE_RE =
  /(\bFAILED\b|\bFAIL\b|\bERROR\b|\bError\b|Exception|Traceback|AssertionError|\bassert\b|panicked|\bpanic:|^E\s|^\s*--- FAIL|✕|✗|\berror\[|\bERR!|\d+\s+(failed|error(?:s|ed)?)\b|\bfailures=\d|^\s*at .+\(.+:\d+:\d+\)|^\s*File ".+", line \d+)/;

/** Is this line a failure/error report (the class that must survive distillation)? */
export function isErrorLine(line) {
  return ERROR_LINE_RE.test(String(line ?? ""));
}

// Predictable per-command boilerplate. Every pattern here describes PROGRESS or a PASS, never a diagnosis — and
// nothing is dropped by these rules until `isErrorLine` has already said no.
const NOISE = {
  // pytest/jest/vitest/node --test/go test: the pass parade and the per-test chatter.
  test: [
    /^[.sFExX]{8,}(\s+\[\s*\d+%\])?$/, // pytest's dot parade (with or without its percentage)
    /^\s*(?:PASS|ok)\s+\S+/i, // jest PASS lines, node tap `ok 3 - name`
    /\bPASSED\b/,
    /^\s*✓\s/, // jest/vitest green ticks
    /^\s*--- PASS:/, // go test
    /^\s*=== RUN\s/,
    /^\s*(?:collected|collecting)\s+\d+\s+items?/i,
    /^\s*#\s*subtests\b/, // v3.193.0: measured pass/skip/duration totals are evidence, not boilerplate.
    /^\s*(?:cached|Downloading|Using cached)\b/i
  ],
  // npm/pnpm/yarn/pip: resolver and download progress. This is the family repowise measured at 99.5%.
  install: [
    /^\s*(?:added|removed|changed|audited)\s+\d+\s+packages?/i,
    /^\s*(?:Collecting|Downloading|Using cached|Requirement already satisfied|Preparing metadata|Building wheel)\b/i,
    /^\s*(?:npm\s+)?(?:notice|warn deprecated|WARN deprecated)\b/i,
    /^\s*(?:⠋|⠙|⠹|⠸|⠼|⠴|⠦|⠧|⠇|⠏|\[[=\s-]+\])/, // spinners and progress bars
    /^\s*(?:idealTree|reify|timing)\b/,
    /^\s*resolved \d+ /i
  ],
  // git log / git status: bodies and index chatter; subjects and file names carry the signal.
  git: [
    /^\s*(?:Author|Date|Commit|AuthorDate|CommitDate):\s/,
    /^\s*\(use "git .+"/,
    /^\s*(?:no changes added to commit|nothing to commit)/i
  ],
  // linters: the "this file is clean" chatter.
  lint: [/^\s*(?:Checking|Analyzing|Linting|Scanning)\s+\S+/i, /^\s*\d+ files? (?:checked|scanned|unchanged)/i]
};

/**
 * Which filter family a command belongs to. Deliberately conservative: an unrecognised command gets the generic
 * treatment (head/tail only), never a filter that might eat its content.
 */
export function classifyCommand(command) {
  const c = String(command ?? "").toLowerCase();
  if (!c.trim()) return "generic";
  // `--test` is matched separately: a leading \b cannot hold before a dash, so folding it into the alternation
  // below silently excluded `node --test …` — one of our own gate commands.
  if (/(?:^|\s)--test(?:\s|$)/.test(c)) return "test";
  if (/\b(?:pytest|jest|vitest|mocha|ava|tap|go test|cargo test|dotnet test|rspec|phpunit|npm (?:run )?test|pnpm test|yarn test)\b/.test(c)) return "test";
  if (/\b(?:npm (?:ci|i|install)|pnpm (?:i|install)|yarn (?:install|add)|pip install|poetry (?:install|add)|uv (?:pip|sync)|bundle install|cargo (?:build|fetch)|go mod download)\b/.test(c)) return "install";
  if (/^\s*git\b/.test(c)) return "git";
  if (/\b(?:eslint|ruff|flake8|pylint|mypy|tsc|clippy|golangci-lint|prettier|black)\b/.test(c)) return "lint";
  return "generic";
}

/** Drop the predictable boilerplate of `kind` — never touching a line `isErrorLine` claims. */
export function stripNoise(lines, kind) {
  const patterns = NOISE[kind];
  if (!patterns) return { kept: lines, dropped: 0 };
  const kept = [];
  let dropped = 0;
  for (const line of lines) {
    if (!isErrorLine(line) && patterns.some((re) => re.test(line))) {
      dropped += 1;
      continue;
    }
    kept.push(line);
  }
  return { kept, dropped };
}

function budgetedJoin(lines, budget) {
  const out = [];
  let used = 0;
  for (const line of lines) {
    const cost = line.length + 1;
    if (used + cost > budget) break;
    out.push(line);
    used += cost;
  }
  return { text: out.join("\n"), used, taken: out.length };
}

/**
 * Compress command output to `limit` characters.
 *
 * The order is the guarantee: noise for this command family goes first, then EVERY error line is placed, and only
 * the remaining budget buys head and tail context. `note` (the spill locator) is appended so what was dropped is
 * still retrievable — omissions are reversible, not lost.
 */
export function distillOutput(text, { limit = 8000, command = "", note = "", exitCode = null } = {}) {
  const str = text == null ? "" : String(text);
  if (str.length <= limit) return str;

  // v3.193.0 (ENG-11): only a measured exit 0 earns a format-specific GREEN summary. Unknown/running/red
  // commands and error-bearing output keep the existing failure-first renderer. Counts, warnings and file names
  // are copied from output, never inferred from the command or from a model's success claim.
  if (exitCode === 0) {
    const green = greenSummary(str, command, note, limit);
    if (green !== null) return green;
  }

  const kind = classifyCommand(command);
  const rawLines = str.split("\n");
  const { kept, dropped: noiseDropped } = stripNoise(rawLines, kind);
  // Filtering alone may have brought it under the limit — then nothing else needs to be cut, and the operator
  // sees a clean, complete output instead of an elided one. (repowise: distill only when it measurably shrinks.)
  const filtered = kept.join("\n");
  if (filtered.length <= limit) {
    return noiseDropped > 0
      ? `${filtered}\n...[${noiseDropped} boilerplate line(s) removed — no error line is ever removed]`
      : filtered;
  }

  // Errors have FIRST claim: at most 70% of the budget, so a wall of failures still leaves room for the context
  // that makes them readable. Nothing is ever dropped in FAVOUR of non-failure content, and whatever the budget
  // cannot hold is COUNTED — the count is what makes the claim honest, since the budget is finite.
  const errorIdx = [];
  for (let i = 0; i < kept.length; i += 1) {
    if (isErrorLine(kept[i])) errorIdx.push(i);
  }
  const errorBudget = Math.floor(limit * 0.7);
  const placed = budgetedJoin(errorIdx.map((i) => kept[i]), errorBudget);
  const rest = Math.max(0, limit - placed.used);
  const headBudget = Math.floor(rest / 2);
  const head = budgetedJoin(kept, headBudget);
  const tail = budgetedJoin([...kept].reverse(), rest - head.used);
  const tailText = tail.text.split("\n").reverse().join("\n");

  // FEEDBACK (harness v3.41.0 §3): the old count was `errors.length - placed.taken`, which ignored that the head
  // and the tail are drawn from the SAME array and already carry some of those failure lines — so it reported
  // lines as missing while they were on screen (overstated by 5 at a 2 000-char budget, by 21 at 10 000, the
  // error growing with the budget because a bigger head/tail overlaps more). The direction was safe (it never
  // claimed more survived than did), but a number an operator reads has to reconcile. Count what is genuinely
  // absent: the failure lines whose index is in neither the head, the tail, nor the error block.
  const shown = new Set();
  for (let i = 0; i < head.taken; i += 1) shown.add(i);
  for (let i = Math.max(0, kept.length - tail.taken); i < kept.length; i += 1) shown.add(i);
  for (let k = 0; k < placed.taken; k += 1) shown.add(errorIdx[k]);
  const errorsOmitted = errorIdx.filter((i) => !shown.has(i)).length;

  const parts = [];
  if (head.text) parts.push(head.text);
  const elided = kept.length - head.taken - tail.taken;
  const noiseNote = noiseDropped > 0 ? `, ${noiseDropped} boilerplate line(s) filtered` : "";
  const missingNote = errorsOmitted > 0
    ? ` (${errorsOmitted} more failure line(s) did not fit this budget${note ? " — they are in the saved output below" : ""})`
    : "";
  parts.push(
    placed.taken > 0
      ? `...[${Math.max(0, elided)} line(s) elided${noiseNote} — the failure lines follow${missingNote}:]`
      : `...[${Math.max(0, elided)} line(s) elided${noiseNote}]`
  );
  if (placed.text) parts.push(placed.text);
  if (tailText) parts.push("...[tail of the output:]", tailText);
  if (note) parts.push(note);
  return parts.join("\n");
}

function greenSummary(text, command, note, limit) {
  if (/[&|;<>\r\n]/.test(command)) return null;
  const lines = text.split("\n");
  if (lines.some(isErrorLine)) return null;
  let format, kept;
  if (/^\s*node(?:\.exe)?\s+--test(?:\s|$)/i.test(command)) {
    const number = key => lines.find(line => new RegExp(`^# ${key} \\d+\\s*$`).test(line))?.match(/\d+/)?.[0];
    const counts = ["tests", "pass", "fail", "cancelled", "skipped", "todo"].map(number);
    if (counts.some(v => v === undefined) || counts[2] !== "0" || counts[3] !== "0" || Number(counts[0]) !== Number(counts[1]) + Number(counts[4]) + Number(counts[5])) return null;
    format = "node TAP";
    kept = lines.filter(line => !/^\s*(?:ok \d+\b|# Subtest:|---\s*$|\.\.\.\s*$|duration_ms:|type:)/.test(line));
  } else if (/^\s*(?:python(?:3|\.exe)?\s+-m\s+)?pytest(?:\s|$)/i.test(command)) {
    if (!lines.some(line => /^=+.*\d+ passed.*=+\s*$/.test(line))) return null;
    format = "pytest";
    kept = lines.filter(line => !/^\s*(?:[.sXx]{8,}(?:\s+\[\s*\d+%\])?|\S+::\S+\s+PASSED(?:\s+\[.*\])?)\s*$/.test(line));
  } else if (/^\s*npm(?:\.cmd)?\s+(?:ci|i|install)(?:\s|$)/i.test(command)) {
    if (!lines.some(line => /\b(?:added|audited|up to date).*\d+ package/.test(line))) return null;
    format = "npm install";
    kept = lines.filter(line => !/^\s*(?:idealTree|reify|timing|Downloading|Using cached|resolved \d+ |[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏])/.test(line));
  } else if (/^\s*git\s+status(?:\s|$)/i.test(command)) {
    if (!lines.some(line => /^(?:On branch |## |Changes |Untracked files:|nothing to commit)/.test(line))) return null;
    format = "git status";
    kept = lines.filter(line => !/^\s*\(use "git /.test(line)).map(line => line.replace(/^\s+(modified|new file|deleted|renamed):\s+/, (_, state) => ({ modified: "M ", "new file": "A ", deleted: "D ", renamed: "R " })[state]));
  } else if (/^\s*git\s+diff\s+(?:(?:--cached|--staged)\s+)?--stat(?:\s|$)/i.test(command)) {
    if (!lines.some(line => /^\s*\d+ files? changed\b/.test(line))) return null;
    format = "git diff --stat";
    kept = lines.map(line => line.replace(/(\|\s*\d+)\s+[+\-]+\s*$/, "$1"));
  } else return null;
  const body = kept.filter(line => line.trim()).join("\n");
  const result = `[GREEN ${format} summary]\n${body}${note ? `\n${note}` : ""}`;
  return result.length < text.length && result.length <= limit ? result : null;
}
