// SPDX-License-Identifier: AGPL-3.0-or-later
import { CONFIG_SCHEMA } from "./config-catalog.mjs";
import { validateValue } from "./config-schema.mjs";
import { stripMarkdownEmphasis } from "./md-text.mjs";
import { detectPortIntent } from "./migration-map.mjs";

// FEEDBACK (feature — auto-config): the plugin has ~120 flags (the catalog is the count); most users can't (and
// shouldn't have to) pick them.
// This advisor recommends a small, sensible set of RECKON_* flags for a task, two ways:
//   • AUTONOMOUS — classify the task text and pick flags automatically (CONSERVATIVE: it sets the methodology and
//     cheap quality checks, but never turns on N×-compute modes — best-of-N / evolution — without an explicit ask).
//   • INTERACTIVE — a short series of questions whose answers map to flags (this is where the expensive modes are
//     opt-in, behind a clear "compute budget" question).
// Every recommended flag is validated against the CONFIG_SCHEMA catalog, so the advisor can only ever emit a real,
// correctly-typed flag. A recommendation is { flags: {NAME: "value"}, rationale: [{flag, value, why}], signals? }.

const CATALOG_BY_NAME = new Map(CONFIG_SCHEMA.map((s) => [s.name, s]));

// v3.141.0 — the dead-Cyrillic class, one module over. tiers.mjs learned in v3.3.2 that JS `\b`/`\w` are
// ASCII-only even under /u, so every Cyrillic alternative inside `\b(...)\b` was dead and every Russian task
// routed to "deep". This module had the same shape with a worse outcome: its kind / rigor / size regexes were
// English keywords, so a Russian brief classified as feature/balanced/normal whatever it said, and `--auto`
// recommended NOTHING for it — measured on eight brief pairs, 8 → 0, 6 → 0, 1 → 0 flags. The semantic profile
// (phase 2) supplied only the METHOD, so the rigor-driven checks never fired for that operator at all.
//
// Two fixes, in the order the engine consumes them: the semantic profile now carries `rigor` and `size` and is
// the authority when it speaks (any language), and the regex fallback below is Unicode-bounded with Russian
// stems beside the English ones — lookarounds over \p{L}\p{N}_ give every stem a real boundary in every script,
// with `_` kept so ASCII's identifier semantics survive ("fix" inside `prefix_fix_case` is not a fix).
const bounded = (alts) => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts})(?![\\p{L}\\p{N}_])`, "iu");

const RE = {
  review: bounded(String.raw`review|audit|find (?:bugs|issues)|code[ -]?review|ревью|аудит|проверь код|найди (?:баги|ошибки|проблемы|уязвимост\p{L}*)`),
  explain: bounded(String.raw`explain\p{L}*|understand\p{L}*|what (?:does|is)|how (?:does|do)|describ\p{L}*|summar[iy]\p{L}*|объясни\p{L}*|расскажи\p{L}*|опиши\p{L}*|разбер\p{L}*|как (?:работает|устроен\p{L}*)|что делает`),
  // A write verb beside an explain verb ("explain the bug, then fix it") is a write task, as before.
  writes: bounded(String.raw`add|implement|fix|refactor|writ\p{L}*|creat\p{L}*|change|migrat\p{L}*|build|optimi\p{L}*|добав\p{L}*|реализ\p{L}*|исправ\p{L}*|почин\p{L}*|рефактор\p{L}*|напиш\p{L}*|созда\p{L}*|измен\p{L}*|мигр\p{L}*|перенес\p{L}*|перепи\p{L}*|собер\p{L}*|оптимиз\p{L}*`),
  optimize: bounded(String.raw`optimi[sz]\p{L}*|speed[ -]?up|faster|performance|profil\p{L}*|latency|throughput|too slow|оптимизир\p{L}*|ускор\p{L}*|быстрее|производительн\p{L}*|профилир\p{L}*|задержк\p{L}*|пропускн\p{L}*|слишком медленн\p{L}*|тормоз\p{L}*`),
  reproduce: bounded(String.raw`reproduce|repro|failing test|make the test pass|red[ -]?green|воспроизвед\p{L}*|воспроизвести|падающ\p{L}* тест\p{L}*|красн\p{L}*[ -]зел[её]н\p{L}*`),
  bugfix: bounded(String.raw`fix(?:es|ing)?|bugs?|regressions?|broken|crash(?:es|ing)?|defects?|not working|исправ\p{L}*|почин\p{L}*|баг\p{L}*|ошибк\p{L}*|регресси\p{L}*|сломан\p{L}*|не работает|падает|крэш\p{L}*|краш\p{L}*|дефект\p{L}*`),
  newFeature: bounded(String.raw`add (?:a |an )?(?:new )?feature|добав\p{L}* (?:нов\p{L}* )?(?:фич\p{L}*|функци\p{L}*|возможност\p{L}*)`),
  tests: bounded(String.raw`tdd|test[ -]?driven|add\s+(?:\w+\s+){0,2}tests?|write\s+(?:\w+\s+){0,2}tests?|test coverage|(?:добав|напиш|созда|покро)\p{L}*\s+(?:\S+\s+){0,2}(?:юнит[- ]?)?тест\p{L}*|покрыти\p{L}*\s+тест\p{L}*|тестов\p{L}*\s+покрыти\p{L}*`),
  research: bounded(String.raw`research|from the paper|arxiv|canonical (?:approach|algorithm)|state[ -]of[ -]the[ -]art|исследуй|по статье|из статьи|канонич\p{L}*|эталонн\p{L}* (?:подход|алгоритм)`),
  // v3.143.0 — DEMANDS only. The harness measured this axis both ways ($0.017, 110 calls): the semantic path reads
  // "asks for" correctly (0 of 7 briefs flipped on "It shows up in production."), while this fallback flipped on
  // 20 of 20 — deterministically, on any sentence stating WHERE a bug appears or WHO noticed. The old list mixed
  // two groups: words about how the work should be done (thorough, careful, no regressions, тщательно,
  // аккуратно) and words about the world the code lives in (production, critical, important, важно, в проде,
  // надёжность). Only the first group is a rigor signal; the second is mentioned for a dozen reasons that have
  // nothing to do with rigor, and one of them is in half the bug reports ever written. `make sure` / `убедись`
  // went with the second group — "make sure nothing else references it" is a mechanical caution, not a demand
  // for care. Stems here take no comparative: «важнее» ("matters more than") is a ranking of two things.
  rigorMax: bounded(String.raw`thorough\p{L}*|careful\p{L}*|rigorous\p{L}*|meticulous\p{L}*|must be correct|no regressions?|whatever it takes|bullet[ -]?proof|double[ -]?check\p{L}*|тщательн\p{L}*|аккуратн\p{L}*|внимательн\p{L}*|скрупул[её]зн\p{L}*|строг\p{L}*|без регресси\p{L}*|должн\p{L}* быть (?:корректн\p{L}*|правильн\p{L}*)`),
  // Nothing maps to `fast` today: it only matters when `max` did not fire, and then it sets no flag. So this
  // alternation cannot fail a run, and its Russian «просто» is a very common word — the day this axis is wired
  // to a flag, that word goes first.
  rigorFast: bounded(String.raw`quick|quickly|draft|prototype|rough|just a|simple|trivial|scratch|throwaway|быстр\p{L}*|черновик\p{L}*|черново\p{L}*|прототип\p{L}*|наброс\p{L}*|просто|тривиальн\p{L}*|одноразов\p{L}*|на скорую руку|по-быстрому`),
  large: bounded(String.raw`across the (?:codebase|repo|project)|multi[ -]?(?:file|module)|many files|whole (?:codebase|project)|large (?:refactor|migration)|sweeping|everywhere|по всему (?:проекту|репозиторию|коду|репо)|по всей (?:кодовой базе|базе кода)|во вс[её]м проекте|весь проект|вся кодовая база|много файлов|многих файлах|множеств\p{L}* (?:файлов|модулей)|масштабн\p{L}*|сквозн\p{L}*|повсюду|везде`)
};

// Classify a free-text task into the signals that drive flag selection. Order matters — most specific first.
// This is the KEYWORD path: the fallback under the semantic profile (see resolveSignals), never the authority.
// Named for what it is (v3.143.0): the semantic classifier in semantic-classify.mjs is also `classifyTask`, and
// two exports of one name across two modules cost the harness a wrong grep.
export function classifyByKeywords(text = "") {
  // Markdown-emphasis category: "add **real** tests" must classify like the plain spelling.
  const t = stripMarkdownEmphasis(text).toLowerCase();
  const has = (re) => re.test(t);

  let kind = "feature";
  // A language-to-language port is the one kind with a deterministic floor of its own (v3.94.0's AND-gate);
  // reuse it rather than grow a second, weaker spelling of the same thing here.
  if (detectPortIntent(t)) kind = "port";
  else if (has(RE.review)) kind = "review";
  else if (has(RE.explain) && !has(RE.writes)) kind = "explain";
  else if (has(RE.optimize)) kind = "optimize";
  else if (has(RE.reproduce)) kind = "reproduce";
  else if (has(RE.bugfix) && !has(RE.newFeature)) kind = "bugfix";
  else if (has(RE.tests)) kind = "tests";
  else if (has(RE.research)) kind = "research";

  let rigor = "balanced";
  if (has(RE.rigorMax)) rigor = "max";
  else if (has(RE.rigorFast)) rigor = "fast";

  const size = has(RE.large) ? "large" : "normal";

  return { kind, rigor, size };
}

const RIGORS = new Set(["fast", "balanced", "max"]);
const SIZES = new Set(["normal", "large"]);

// The signals a recommendation is made from: the semantic profile where it speaks (any language), the regex
// hints where it is silent — field by field, the contract every other consumer of the profile keeps.
export function resolveSignals(text = "", semantics = null) {
  const signals = classifyByKeywords(text);
  // Which classifier answered each axis. The harness found the handoff to be the defect, not either
  // classifier: `null` is the most common semantic verdict, it routes the axis to the keyword path — and until
  // v3.143.0 nothing said so. Now every consumer can name the source beside the decision.
  signals.sources = { kind: "keywords", rigor: "keywords", size: "keywords" };
  // v3.145.0 — three worlds, not two: a meaning profile that ANSWERED the axis, one that DECLINED it (a null
  // field), and NO profile at all (RECKON_SEMANTIC_CLASSIFY=0, no key, the call failed, or a path that never
  // classifies, like `advise` without a key). The harness observed "the meaning classifier declined" printed for
  // a classifier that was switched off; `sources` says which router answered, `profile` says why.
  signals.profile = semantics ? "answered" : "absent";
  // FEATURE (semantic classification, phase 2): the LLM-judged method overrides the regex KIND when
  // present — the hint classifier stays the fallback. Methods without an advisor kind keep the regex.
  const kindByMethod = { bugfix: "bugfix", reproduce: "reproduce", tdd: "tests", optimize: "optimize", port: "port" };
  if (semantics?.method && kindByMethod[semantics.method]) {
    signals.kind = kindByMethod[semantics.method];
    signals.sources.kind = "meaning";
  }
  if (RIGORS.has(semantics?.rigor)) {
    signals.rigor = semantics.rigor;
    signals.sources.rigor = "meaning";
  }
  if (SIZES.has(semantics?.size)) {
    signals.size = semantics.size;
    signals.sources.size = "meaning";
  }
  return signals;
}

// AUTONOMOUS recommendation — conservative (never enables N×-compute automatically).
export function recommendFromTask(text = "", semantics = null) {
  const signals = resolveSignals(text, semantics);
  const flags = {};
  const rationale = [];
  const set = (name, value, why) => { flags[name] = String(value); rationale.push({ flag: name, value: String(value), why }); };

  const methodByKind = { bugfix: "bugfix", reproduce: "reproduce", tests: "tdd", optimize: "optimize", research: "research", port: "port" };
  if (methodByKind[signals.kind]) set("RECKON_METHOD", methodByKind[signals.kind], `task reads like a ${signals.kind}`);

  if (signals.rigor === "max") {
    const rigorSource =
      signals.sources?.rigor === "meaning"
        ? ""
        : signals.profile === "answered"
          ? " (rigor read from keywords — the meaning classifier declined this axis)"
          : " (rigor read from keywords — no meaning profile: the classifier is off, has no key, or was not run)";
    set("RECKON_MUTATION_CHECK", "on", `high-rigor task${rigorSource} — mutation-test the change to expose weak/missing assertions`);
    if (signals.kind === "bugfix" || signals.kind === "reproduce") {
      set("RECKON_LUCKY_PASS_CHECK", "1", "prove the bugfix gate has teeth (revert + re-run must fail without the fix)");
    }
    // An INDEPENDENT test author for a high-rigor WRITE task: catches a spec branch the agent's own tests never
    // exercised — a gap mutation (which only perturbs COVERED lines) can't see. Scoped to kinds that produce
    // spec-verifiable behavior (not explain / review / optimize / research). Fires only when a gate is set.
    if (["feature", "bugfix", "reproduce", "tests"].includes(signals.kind)) {
      set("RECKON_DIVERSE_TESTS", "1", "high-rigor build/fix — an INDEPENDENT model author writes acceptance tests from the TASK (not the impl) and runs them against your code");
      // Cheap and no execution: a REASONING directive to derive metamorphic relations (inverse / idempotence /
      // order-independence …), disambiguate the spec, and add oracle-free relation tests. `spec` only (the heavier
      // differential-execution `check` mode is an explicit compute choice, not an autonomous default).
      set("RECKON_METAMORPHIC", "spec", "high-rigor — derive metamorphic RELATIONS to disambiguate the spec and add oracle-free relation tests (a directive, no execution)");
      set("RECKON_DIAGNOSTICS", "1", "high-rigor — run the project's own typecheck/lint (tsc/ruff/node --check/pyflakes) on the changed files for ground-truth errors a test gate misses");
      // Runtime companion to the static typecheck: load each changed JS file in a VM and flag a ReferenceError —
      // catches an undefined/misspelled symbol a green suite never exercises. No model call; no-op on non-JS changes.
      set("RECKON_SMOKE", "on", "high-rigor — headless runtime smoke: load each changed JS file and flag a ReferenceError (an undefined symbol static lint can miss)");
    } else if (signals.kind === "port") {
      // A port's spec is its source tree and its acceptance is the coverage hold: an independent author writing
      // tests from the BRIEF ("port X to Go") has nothing to derive them from, and the metamorphic directive is
      // for a spec that needs disambiguating. Ground-truth lint on the changed files still pays.
      set("RECKON_DIAGNOSTICS", "1", "high-rigor port — run the project's own typecheck/lint on the changed files for ground-truth errors the port gate misses");
    }
    // A write-run fallback: heavier structural re-reasoning if the run STALLS. Only fires on a stall (free otherwise),
    // and pulls a hard task back on track instead of thrashing — the thinking-depth lever the architect-test flagged.
    // Scoped away from the read-only-in-spirit kinds (explain/review), where there is no write run to reflect on.
    if (!["explain", "review"].includes(signals.kind)) {
      set("RECKON_DEEP_REASON", "1", "high-rigor — allow heavier structural re-reasoning if the write run stalls (fires only on a stall; free otherwise)");
    }
  }
  // Boomerang sub-tasks split ONE context into several. Port mode already splits itself into dependency-ordered
  // blocks (RECKON_PORT_BLOCKS), and two decompositions of the same work fight over it — so a large port keeps
  // the one that knows the source tree.
  if (signals.size === "large" && signals.kind !== "port") {
    set("RECKON_SUBTASKS", "3", "large / multi-module task — split into fresh-context sub-tasks so one context doesn't degrade");
  }
  // explain / review are read-only in spirit — leave the write-tuning flags alone (run with --read-only). But raise the
  // read-only reasoning effort: the architect stress-test showed a terse read-only brief runs thinking-OFF at the `low`
  // default → confident-but-wrong prose (invented symbols, inverted facts), while the same task at high effort reasons
  // deeply + searches to GROUND its claims. The v2.61 grounding directive makes claims checkable; high RO_EFFORT is what
  // gives the model the reasoning budget to actually check them. Only affects read-only runs (RO_EFFORT is inert on writes).
  if (["explain", "review"].includes(signals.kind)) {
    set("RECKON_RO_EFFORT", "high", "read-only analysis/review — reason deeply and search to ground every claim (the `low` default runs thinking-off and hallucinates on terse briefs)");
  }
  return { flags, rationale, signals };
}

// INTERACTIVE — a short questionnaire. Each option carries the flags it selects. The expensive N×-compute modes live
// under the explicit "compute" question, so they are only ever chosen deliberately.
export const INTERVIEW_QUESTIONS = [
  {
    id: "kind",
    question: "What kind of task is this?",
    options: [
      { value: "feature", label: "Build a feature / implement something", flags: {} },
      { value: "bugfix", label: "Fix a bug / broken behavior", flags: { RECKON_METHOD: "bugfix" } },
      { value: "tests", label: "Add tests / test-driven", flags: { RECKON_METHOD: "tdd" } },
      { value: "optimize", label: "Optimize performance", flags: { RECKON_METHOD: "optimize" } },
      { value: "research", label: "Unfamiliar algorithm / from a paper", flags: { RECKON_METHOD: "research" } },
      { value: "review", label: "Review / audit existing code (read-only)", flags: { RECKON_RO_EFFORT: "high" } }
    ]
  },
  {
    id: "rigor",
    question: "How should it trade rigor against speed & cost?",
    options: [
      { value: "fast", label: "Fast — a single quick pass", flags: {} },
      { value: "balanced", label: "Balanced — mutation-test the change", flags: { RECKON_MUTATION_CHECK: "on" } },
      { value: "max", label: "Maximum rigor — mutation + lucky-pass + independent test author + metamorphic relations + typecheck/lint + runtime smoke + deep-reason", flags: { RECKON_MUTATION_CHECK: "on", RECKON_LUCKY_PASS_CHECK: "1", RECKON_DIVERSE_TESTS: "1", RECKON_METAMORPHIC: "spec", RECKON_DIAGNOSTICS: "1", RECKON_SMOKE: "on", RECKON_DEEP_REASON: "1" } }
    ]
  },
  {
    id: "compute",
    question: "Compute budget? (best-of-N and evolution cost N× the tokens)",
    options: [
      { value: "single", label: "Single run — cheapest", flags: {} },
      { value: "best-of-3", label: "Best-of-3 — run 3 tries, keep the gate-passer, judge them for faithfulness", flags: { RECKON_SAMPLES: "3", RECKON_JUDGES: "3" } },
      { value: "evolve", label: "Evolutionary — breed candidates (hardest tasks only)", flags: { RECKON_SAMPLES: "4", RECKON_EVOLVE: "1" } }
    ]
  },
  {
    id: "tests",
    question: "Must the change ship with tests?",
    options: [
      { value: "required", label: "Yes — require a covering test", flags: {} },
      { value: "optional", label: "Not required for this change", flags: { RECKON_ALLOW_MISSING_TESTS: "1" } }
    ]
  }
];

export function recommendFromAnswers(answers = {}) {
  const flags = {};
  const rationale = [];
  for (const q of INTERVIEW_QUESTIONS) {
    const ans = answers?.[q.id];
    if (ans == null) continue;
    const opt = q.options.find((o) => o.value === ans);
    if (!opt) continue;
    for (const [name, value] of Object.entries(opt.flags)) {
      flags[name] = String(value);
      rationale.push({ flag: name, value: String(value), why: `${q.id} = ${ans} (${opt.label})` });
    }
  }
  return { flags, rationale };
}

// Guard: every recommended flag must be a real, correctly-typed catalog entry. Returns a list of problems ([] = ok).
export function validateRecommendation(flags = {}) {
  const problems = [];
  for (const [name, value] of Object.entries(flags)) {
    const spec = CATALOG_BY_NAME.get(name);
    if (!spec) { problems.push(`${name}: not in the config catalog`); continue; }
    const p = validateValue(spec, value);
    if (p && p.level === "error") problems.push(`${name}=${value}: ${p.msg}`);
  }
  return problems;
}

// Shell-friendly rendering: rationale as comments + `export NAME=value` lines the user can eval.
export function formatRecommendationShell(rec) {
  const lines = [];
  if (!rec.rationale.length) {
    lines.push("# No tuning recommended — the defaults fit this task.");
    return lines.join("\n");
  }
  for (const r of rec.rationale) lines.push(`# ${r.flag}=${r.value} — ${r.why}`);
  for (const [name, value] of Object.entries(rec.flags)) lines.push(`export ${name}=${value}`);
  return lines.join("\n");
}
