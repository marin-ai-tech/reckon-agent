// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK FE5: a selectable development METHODOLOGY for the agent. The campaign's recurring failure is
// source-first / tests-last (a feature ships before its test, sometimes with no test at all); and on larger
// changes the agent invents a parallel vocabulary / grows a god-file instead of modelling the domain. A
// methodology selector injects the matching WORKFLOW directive into the cacheable prefix:
//   - TDD (test-driven): write the failing test FIRST, then the minimal source to green, then refactor.
//   - DDD (domain-driven): model the domain + reuse the ubiquitous language FIRST, then wire I/O around it.
// Selected with `--method tdd|ddd|auto` or RECKON_METHOD; default (unset) injects nothing (unchanged).

import { stripMarkdownEmphasis } from "./md-text.mjs";
import { detectPortIntent, normalizePortLanguage } from "./migration-map.mjs";
import { loadDirective } from "./directive-assets.mjs";
import { skipCovering } from "./obligations.mjs";
import { forEachMatch } from "./regex-count.mjs";

export const METHODS = ["tdd", "ddd", "bugfix", "reproduce", "measure", "optimize", "research", "port", "auto"];
const KNOWN = new Set(METHODS);

// Resolve the requested methodology. Explicit (`--method`) wins over the env; anything off/unknown yields
// null (no directive — current behaviour preserved). `auto` is resolved against the task by the directive
// builder. ONE exception to "unset injects nothing", by operator product direction (v3.94.0): a brief that
// reads as a language-to-language port — the same AND-gate (port verb + source + target) that `auto` uses —
// engages `auto` on its own, so the source-as-oracle discipline and the coverage-held finish do not depend
// on the operator knowing a flag. The gate is precise by design (17 pinned cases), everything else unset
// still injects nothing, and an explicit off/none/tdd/… always wins over the detection.
export function resolveMethodology(explicit, env = process.env, taskText = "") {
  const pick = (v) => String(v ?? "").trim().toLowerCase();
  const raw = pick(explicit) || pick(env?.RECKON_METHOD);
  if (!raw) return detectPortIntent(taskText) ? "auto" : null;
  if (raw === "off" || raw === "none" || raw === "0" || raw === "false") return null;
  return KNOWN.has(raw) ? raw : null;
}

// camelCase-aware lowercase tokens (shared shape with the rest of the plugin's matching).
// Cyrillic letters are token chars (FEEDBACK v3.3 family: the ASCII split silently dropped every
// Russian word, leaving RU tasks token-less for the hint matchers).
function tokenize(text) {
  const out = new Set();
  for (const raw of String(text ?? "").split(/[^a-zA-Z0-9а-яёА-ЯЁ]+/)) {
    if (!raw) continue;
    for (const part of raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ")) {
      const t = part.toLowerCase();
      if (t.length >= 3) out.add(t);
    }
  }
  return out;
}

const DDD_HINTS = ["refactor", "restructure", "architecture", "architect", "domain", "model", "decouple",
  "extract", "rename", "redesign", "module", "boundary", "aggregate", "encapsulate"];
// v3.175.0 (field, project A run 2 — R9): the brief said «напиши unit-тесты плагина» and the chooser had no
// word to name — the Russian test words were not in this list, so `tdd` was the default, not a decision. They are
// here now; the tie-break below still falls to tdd, so no brief changes its method.
const TDD_HINTS = ["test", "tests", "spec", "behavior", "behaviour", "tdd", "coverage", "assert",
  "тест", "тесты", "тестов", "тестами", "тестирование", "юнит", "покрытие"];
// FI / P0-CRIT: a BUGFIX against an existing (failing) test must NOT be classified as TDD — the test already
// exists (red→green) and adding a NEW one is wrong (SWE-bench: fix the failing test without adding one).
// Tester selector-consistency finding: an identical ADD-ONLY task resolved auto→tdd on SQLite but auto→bugfix
// on a JFR/profiling feature — because BUGFIX_HINTS lumped AMBIENT NOUNS (exception, traceback, stacktrace,
// crash, ошибк) that a feature legitimately mentions as DOMAIN terms with clear fix-intent words. Split them:
//   STRONG — a bug STATE/intent; classifies as bugfix on its own.
//   WEAK   — an ambient noun common in feature work; classifies as bugfix ONLY when the task is not adding a
//            feature (a JFR feature that "records exceptions/stack traces" is NOT a bugfix).
const STRONG_BUGFIX_HINTS = ["bug", "bugfix", "regression", "failing", "broken", "repro", "reproduce",
  "почини", "починить", "баг", "регресс", "падающ", "сбой", "исправь", "исправить"];
const WEAK_BUGFIX_HINTS = ["crash", "traceback", "stacktrace", "exception", "ошибк"];
// Unicode-aware boundary (the ASCII tokenizer drops Cyrillic, so match the raw text — the same fix as
// taskMentionsTests). Left-boundary only so stems like "ошибк"/"падающ" still match their inflections.
const STRONG_BUGFIX_RE = new RegExp(`(?<![\\p{L}])(?:${STRONG_BUGFIX_HINTS.join("|")})`, "iu");
const WEAK_BUGFIX_RE = new RegExp(`(?<![\\p{L}])(?:${WEAK_BUGFIX_HINTS.join("|")})`, "iu");

// Does the task explicitly ask to ADD/WRITE new tests (vs. fix against an existing one)? Negation-aware — a
// bug report often says "do not add/touch tests", which must NOT read as a request to add them.
function asksToAddTests(text) {
  const t = stripMarkdownEmphasis(text).toLowerCase();
  const re = /\b(add|adding|write|writing|create|creating|provide|include|need)\b[^.]{0,20}\btests?\b/g;
  let m;
  while ((m = re.exec(t))) {
    const before = t.slice(Math.max(0, m.index - 18), m.index);
    if (!/(do not|don'?t|without|never|no need|не\s)/.test(before)) return true; // a positive, non-negated ask
  }
  return false;
}

// Is the task primarily ADDING a feature (add/implement/build a new X) rather than FIXING one? A fix-intent verb
// (fix/repair/debug…) cancels it, so "the code crashes; add a guard to fix it" is still a bugfix. Used to keep an
// ambient WEAK bug-noun (exception/stacktrace…) from misclassifying a feature-add as bugfix.
function asksToAddFeature(text) {
  const t = stripMarkdownEmphasis(text).toLowerCase();
  // FEEDBACK v3.3 family: the Cyrillic alternatives lived inside ASCII \b(...)\b and could never fire.
  // EN words keep \b; RU stems get a left \p{L} lookbehind only, so inflections still match
  // («добав…» covers добавь/добавить/добавление; «реализ…» covers реализуй/реализовать/реализация).
  const adds =
    /\b(add|adds|adding|implement|implements|implementing|create|creating|build|building|support|introduce)\b|(?<![\p{L}])(?:нов(?:ый|ая|ое|ые|ую)|добав|реализ)/iu.test(t);
  const fixes =
    /\b(fix|fixes|fixing|repair|repairing|debug|debugging|resolve|resolving|correct|correcting)\b|(?<![\p{L}])(?:исправ|почин|устран|отлад)/iu.test(t);
  return adds && !fixes;
}

// FEEDBACK GG 🟡: a PURE-DOCUMENTATION task (write a design doc / README / spec — no code) was resolving to
// `auto→tdd`, which is nonsensical (test-first for prose) even though it caused no false NOT-DONE. Detect it and
// return no methodology. Deliberately CONSERVATIVE: any code-build verb (implement/add a X/fix/refactor/optimize)
// disqualifies it, so a "write the doc AND implement it" task still gets tdd — we never trade away test enforcement.
const DOCS_NOUN_RE = /\b(?:documentation|design\s+docs?|design\s+document|readme|markdown|specification|spec\s+document|contract\s+doc|roadmap)\b|\.md\b|\bdocs\/|документаци|спецификаци/iu;
const DOCS_WRITE_RE = /\b(?:write|writing|draft|drafting|author|authoring|create|creating|produce|prepare|document|documenting)\b|напиш|оформ|задокумент/iu;
// Only ACTION verbs disqualify a docs task (a doc legitimately DESCRIBES "every system / the API endpoint" as
// nouns — those were over-matching, so a doc that mentioned "system" stayed tdd). Keep build/fix verbs + an
// explicit "add a/an/the <thing>" (a code add, not prose).
const DOCS_CODE_RE = /\b(?:implement|implementing|build|building|add(?:ing)?\s+(?:a|an|the)\s+\w+|fix|fixing|repair|debug|refactor|refactoring|optimi[sz]e|optimizing|migrat\w*)\b|реализ|почин|исправ|оптимиз|рефактор/iu;
function asksForDocsOnly(text) {
  const t = stripMarkdownEmphasis(text);
  if (!DOCS_NOUN_RE.test(t) || !DOCS_WRITE_RE.test(t)) return false;
  if (DOCS_CODE_RE.test(t)) return false; // a code-build task that also touches docs is NOT docs-only
  return true;
}

// FEEDBACK (owner — auto-detect research): a task that asks to implement an UNFAMILIAR algorithm "from the paper",
// to PORT a library, or to follow a spec/RFC benefits from research-first (search the canonical approach + an
// existing implementation before writing) over test-first. NARROW by design — only strong, specific signals trip
// it (paper/arxiv/algorithm/port-a-lib/reference-impl/spec/RFC), so a normal CRUD/feature task is NOT mis-routed.
// FEEDBACK PC2 (V11): the real "research existing solutions → download the popular impl → PROVE it beats the
// reference with a benchmark" brief still routed to bugfix (it said "the search is bad", not "the paper"). Add the
// COMPARE-AND-BEAT / research-existing shapes — high-precision: an explicit "research/find existing solutions",
// "public/popular implementation", "benchmark against", "beat/outperform the reference/baseline", "faster/better
// than the <baseline>". A bare "make it faster" (no comparison target) is NOT matched — that stays optimize/tdd.
const RESEARCH_RE = new RegExp(
  [
    "\\barxiv(?:\\.org)?\\b", // an arxiv mention is almost always a research task
    "\\bwhitepaper\\b",
    "\\bthe\\s+[\\w-]*\\s*paper\\b", // "the paper" / "the FAISS paper" / "the HNSW paper"
    "\\bimplement\\s+(?:the\\s+|a\\s+)?[\\w-]+\\s+algorithm\\b", // implement the <X> algorithm
    "\\bport\\s+[\\w./\\- ]{0,40}?\\b(?:library|lib|package|crate|module|gem|sdk)\\b", // port the <X> library
    "\\b(?:reference|public|popular|existing|standard)\\s+implementation\\b", // reference/public/popular impl
    "\\bstate[- ]of[- ]the[- ]art\\b",
    "\\brfc\\s*\\d", // implement RFC 6238
    // compare-and-beat / research-existing (PC2)
    "\\b(?:research|find|survey|evaluate|compare)\\s+(?:the\\s+)?(?:existing|current|available|popular|prior|best)\\s+(?:solutions?|approaches?|implementations?|libraries|algorithms?|options?|tools?)\\b",
    "\\bbenchmark\\s+(?:it\\s+)?against\\b",
    "\\b(?:beat|outperform|surpass|exceed|match)(?:s|es|ed|ing|en)?\\s+(?:the\\s+)?(?:reference|baseline|existing|current|state[- ]of[- ]the[- ]art)\\b", // incl. conjugations: beats/outperforms/exceeded/…
    "\\b(?:faster|better|more\\s+accurate|higher\\s+recall)\\s+than\\s+(?:the\\s+\\w+|reference|baseline|existing|current)\\b",
    "по\\s+(?:статье|спецификации|алгоритму|rfc)", "из\\s+статьи", "реализу\\p{L}*\\s+алгоритм", "портиру\\p{L}*\\s+библиотек"
  ].join("|"),
  "iu"
);
function asksForResearch(text) {
  return RESEARCH_RE.test(stripMarkdownEmphasis(text));
}

// FEEDBACK SI (V18c): an explicit profile-guided optimization brief ("profile it, make it faster, prove the
// speedup, benchmark") never reached the `optimize` method — resolveAutoMethodology could only return
// research/bugfix/ddd/tdd, so profile-first enforcement was never engaged on a perf task. Route to `optimize`
// on a HIGH-PRECISION AND-gate: a performance/speed INTENT *and* a profile/benchmark/prove-the-win signal. A bare
// "make it faster" / "make the parser 2x faster" (no profiling/benchmark) still stays tdd, exactly as before —
// only a brief that explicitly asks to profile/benchmark AND prove the win is profile-guided optimization. The
// compare-and-beat shapes ("faster than the baseline", "benchmark against X, beat the reference") are matched by
// RESEARCH_RE first (research-first), so this only claims the "profile MY code and prove it got faster" case.
const PERF_INTENT_RE = /\b(?:optimi[sz]e|optimi[sz]ing|optimi[sz]ation|speed\s*-?\s*up|speedup|faster|perf(?:ormance)?|latency|throughput|hotspot|hot\s+path|bottleneck|too\s+slow)\b|оптимиз|ускор|производительн|быстрее/iu;
const PROFILE_PROOF_RE = /\b(?:profile|profiler|profiling|cprofile|py-?spy|scalene|clinic|flame\s*graph|flamegraph|benchmark(?:ing)?|(?:prove|measure|show|demonstrate)\s+(?:the\s+)?(?:speed\s*-?\s*up|speedup|improvement|gain|win))\b|профил|бенчмарк/iu;
export function asksToOptimize(text) {
  const t = stripMarkdownEmphasis(text);
  return PERF_INTENT_RE.test(t) && PROFILE_PROOF_RE.test(t);
}

// FEEDBACK SM (V18 A2 — green≠live + false-DONE under an EXPLICIT live-acceptance brief): the brief demanded a
// LIVE-style check ("green synthetic tests are NOT sufficient … a live test that X fires on the real map; fix the
// source, not the test"), and the agent satisfied the gate by EDITING a unit test (moving its spawn setup) and
// reported "liveness passes" — with no live behavior at all. Detect a brief whose acceptance is explicitly LIVE /
// real-execution (not a passing unit test), so we can inject the anti-gaming directive and flag a run that met
// such a gate via a test edit. HIGH-PRECISION: only an explicit live/real-execution/"unit tests not sufficient"
// phrase trips it — a normal "add tests" / feature brief does not.
const LIVE_ACCEPTANCE_RE = new RegExp(
  [
    "\\blive[- ](?:style\\s+)?(?:test|check|verif\\w+|acceptance|run|demo)\\b",
    "\\breal[- ]execution\\b",
    "\\bend[- ]to[- ]end\\b[^.\\n]{0,40}\\b(?:accept|verif|test|check)",
    "\\b(?:synthetic|unit|green)\\s+tests?\\b[^.\\n]{0,40}\\bnot\\b[^.\\n]{0,20}\\b(?:sufficient|enough)\\b",
    "\\bnot\\s+(?:just|only)\\s+(?:a\\s+)?(?:unit|synthetic|green)\\s+tests?\\b",
    "\\bactually\\s+(?:runs?|fires?|works?|happens?)\\b[^.\\n]{0,30}\\blive\\b",
    "\\b(?:in|on)\\s+the\\s+(?:running|real|live)\\s+(?:app|game|simulation|system|station|server|browser)\\b",
    "\\bverif\\w+\\s+(?:it\\s+)?live\\b",
    "вживую", "live-?тест", "реальн\\p{L}*\\s+исполнени", "не\\s+синтетическ", "юнит-?тест\\p{L}*\\s+недостаточно"
  ].join("|"),
  "iu"
);
export function taskDemandsLiveAcceptance(text) {
  return LIVE_ACCEPTANCE_RE.test(stripMarkdownEmphasis(text));
}

// The anti-gaming directive injected when the brief demands live acceptance. Editing a test to satisfy the gate,
// or a passing unit test, is NOT delivery of a live requirement — and the completion claim must not over-state it.
export const LIVE_ACCEPTANCE_DIRECTIVE = loadDirective("live-acceptance");

// Hyperresearch-inspired "patch-never-regenerate" (--patch-only / RECKON_PATCH_ONLY): follow-up and resume work
// changes existing files only through surgical edits — a wholesale rewrite of a file the model half-remembers is
// the classic way a follow-up silently drops working code. The write-tool guard enforces it; this directive tells
// the model upfront so it doesn't burn an iteration discovering the refusal.
export const PATCH_ONLY_DIRECTIVE = loadDirective("patch-only");

// FEEDBACK (tester M7/M9 — green≠live on 2/2 hard axes): the agent (forced by the requested-tests hold) writes unit
// tests that exercise a system IN ISOLATION and pass — while a live probe catches an INTEGRATION break the isolated
// unit never touches: M7 a Python/Node cold-path PARITY bug, M9 a cross-system INTERACTION bug (spread didn't fire in
// the full tick; a competing mode's path wasn't suppressed). The tester's meta-conclusion: forced units + a live
// probe COMPLEMENT each other — units catch logic-in-isolation, integration catches interaction/parity/cold-path.
// This directive pushes the agent to write the integration half ITSELF, so it doesn't need an external live probe to
// find the bug. Fires when the change looks integration-prone (a subsystem / pipeline / interaction / dual backend).
// FEEDBACK (QA BLOCK 9): the paint layer is integration-prone too — the client gate is green under any
// appearance, so a render/canvas change needs the directive's client-render clause (1d). EN+RU terms.
const INTEGRATION_RE = /\b(sub-?systems?|pipelines?|integrat\w+|inter-?system|interacts?|interaction|both\s+backends?|cross[- ]?backend|parity|mirror(?:ed|s|ing)?|end[- ]?to[- ]?end|full\s+(?:tick|loop|round|sim|scenario|simulation)|render(?:er|ing)?|canvas|viewport|lighting|shadows?)\b|(?<![\p{L}\p{N}_])(?:рендер\p{L}*|отрисовк\p{L}*|вь?юпорт\p{L}*|подсветк\p{L}*|освещени\p{L}*|тен(?:и|ей|ями))(?![\p{L}\p{N}_])/iu;
export function taskInvolvesIntegration(text) {
  return INTEGRATION_RE.test(stripMarkdownEmphasis(text));
}

export const INTEGRATION_TEST_DIRECTIVE = loadDirective("integration-test");

// FEEDBACK HN (V4-D2 ambiguity): a maximally-vague brief ("make the crew smarter and the game more engaging")
// should surface the ambiguity, but the agent silently guessed a direction and over-built. Detect an OPEN-ENDED
// brief — a SUBJECTIVE-QUALITY ask ("better / smarter / more engaging …") over a BROAD subject ("the game / the
// app / the UX …") with NO concrete deliverable (no file path, no "add/implement/fix <thing>"). Conservative: all
// three conditions must hold, so a concrete task ("make the parser 2x faster", "add a dark-mode toggle") is not
// flagged. Used to surface the interpretation to the operator (a vague brief guessed without asking is a review
// risk), NOT to fail the run.
// FEEDBACK (QA BLOCK 9 / C9): the detector was English-only — «сделай красивее и живее» never matched (the
// dead-Cyrillic-regex family again). RU alternatives use Unicode-safe lookarounds, not ASCII \b.
const VAGUE_QUALITY_RE = /\b(?:better|smarter|nicer|cooler|cleaner|prettier|slicker|snappier|great|awesome|amazing|livelier|more\s+(?:engaging|fun|interesting|polished|intuitive|modern|maintainable|robust|scalable|usable|beautiful|immersive|alive|lively))\b|(?<![\p{L}\p{N}_])(?:лучше|умнее|интереснее|удобнее|красив\p{L}*|жив(?:ее|ей)|красочн\p{L}*|симпатичн\p{L}*|стильн\p{L}*|современн\p{L}*|приятн\p{L}*|наглядн\p{L}*)(?![\p{L}\p{N}_])/iu;
// FEEDBACK (QA re-run vs v3.12.1): the article had to sit FLUSH against the noun — "The station
// viewport" and "the real Space Station 14 client" (the literal C9 brief) never matched. Allow up
// to 4 intervening words. The semantic classifier is the authority; this regex is its FALLBACK,
// but a fallback aimed at C9 should at least hit C9.
const BROAD_SUBJECT_RE = /\bthe\s+(?:[\w-]+\s+){0,4}?(?:whole\s+\w+|game|app|application|experience|ux|ui|interface|codebase|code|project|product|system|gameplay|design|client|viewport|screen|canvas|view|panel)\b|\beverything\b|(?<![\p{L}\p{N}_])(?:игр(?:а|у|е|ы|ой)|приложени\p{L}*|интерфейс\p{L}*|клиент\p{L}*|экран\p{L}*|дизайн\p{L}*|проект\p{L}*|продукт\p{L}*|систем\p{L}*|вь?юпорт\p{L}*|страниц\p{L}*|код(?:а|е|ом)?|вс[её])(?![\p{L}\p{N}_])/iu;
const CONCRETE_ANCHOR_RE = /[\w./-]+\.[a-z]{1,5}\b|\b(?:add|adds|adding|implement|implementing|create|creating|build|building|fix|fixing|remove|removing|rename|renaming|refactor|refactoring|port|porting|migrate|migrating|write|writing)\s+(?:a|an|the|some|new)?\s*\w|(?<![\p{L}\p{N}_])(?:добав\p{L}*|реализу\p{L}*|созда\p{L}*|исправ\p{L}*|почин\p{L}*|удал\p{L}*|переимену\p{L}*|рефактор\p{L}*|мигриру\p{L}*|портиру\p{L}*|напиш\p{L}*|внедр\p{L}*)(?![\p{L}\p{N}_])\s*\S/iu;
// FEEDBACK (QA BLOCK 9 / C10-fix — anti-papering): dispatched as a bug report whose brief explicitly
// forbade papering ("do not disable/skip/guard it away"), the fix added the LITERALLY forbidden
// isNaN-guard-with-continue and broke a previously-working case — while the gate stayed green. The
// prohibition + the guard shape are both cheaply detectable; pairing them is a loud advisory.
export function briefForbidsPapering(text) {
  return /\bdo\s*(?:n't|\s+not)\s+(?:paper|guard|skip|disable|bypass|suppress|mask|hide)|paper\s+over|(?<![\p{L}])не\s+(?:замет\p{L}*|обход\p{L}*|отключ\p{L}*|подавл\p{L}*|пропуск\p{L}*|маскир\p{L}*|скрыва\p{L}*)/iu.test(stripMarkdownEmphasis(text));
}

// Added diff lines that GUARD-SKIP a path: a null/NaN/undefined check flowing into a VALUELESS
// continue/return — a control-flow EXIT that skips the work. FEEDBACK (QA v3.15.0 re-run — category
// precision): the first cut matched any `return`, catching ternary FALLBACKS inside a `.map()` return
// (`return { tx: a.tx != null ? a.tx : a.x }`) — those select an alternative value, they skip nothing.
// The category is "exits that skip work", not "null checks near return": `continue` never carries a
// value in JS, and `return` counts only bare (`return;` / end-of-line).
export function symptomGuardsInDiff(diffText) {
  const out = [];
  for (const raw of String(diffText ?? "").split(/\r?\n/)) {
    if (!raw.startsWith("+") || raw.startsWith("+++")) continue;
    const line = raw.slice(1);
    if (!/(?:isNaN\s*\(|Number\.isNaN\s*\(|[!=]==?\s*null\b|===?\s*undefined\b|typeof\s+[^=]+===?\s*["']undefined["'])/.test(line)) continue;
    if (!/\bcontinue\b|\breturn\s*(?:;|$|\})/.test(line)) continue;
    out.push(line.trim().slice(0, 160));
    if (out.length >= 5) break;
  }
  return out;
}

// FEEDBACK (QA BLOCK 9 / C9 + operator idea — self-formalization): an unfalsifiable brief has nothing to
// hold the run to, so make the run falsify ITSELF: derive checkable acceptance criteria up front and
// report against each. Injected pre-run when taskIsOpenEnded fires on a write task (the post-run
// interpretation advisory stays — they are complementary).
export const SELF_FORMALIZATION_DIRECTIVE = loadDirective("self-formalization");

// The check behind the directive (QA re-runs: pre-directives changed behavior 0/3, checks 5/5): a
// finish summary 'reports against criteria' when it names them AND enumerates at least two items.
export function finishSummaryHasCriteria(text) {
  const t = stripMarkdownEmphasis(text);
  if (!/(criteri|критери)/i.test(t)) return false;
  return (t.match(/^\s*(?:\d+[.)]|[-*•✓✗]|\[[ xX✓]\])\s*\S/gm) ?? []).length >= 2;
}

export function taskIsOpenEnded(text) {
  const t = stripMarkdownEmphasis(text);
  return VAGUE_QUALITY_RE.test(t) && BROAD_SUBJECT_RE.test(t) && !CONCRETE_ANCHOR_RE.test(t);
}

// FEEDBACK KB (V6): a multi-part brief can be silently trimmed to a subset with DONE reported (the atmos brief
// asked for constants+registry+mixture+diffusion; the run delivered 3/4, dropped diffusion silently, exit 0). No
// finish-hold checks delivery-vs-requested. Detect an ENUMERATED brief so a coverage self-audit can be forced.
// Conservative — returns the parts ONLY for a clear enumeration (>=2 numbered/bulleted items, or a ">=4-item
// inline list ending in 'and'), so a single-goal prose task is never flagged. Returns the part strings, or [].
// Does the brief name an explicit REPORT deliverable (X.md / отчёт / report / markdown)? Used by the
// brief-coverage hold so a stub finish is held even when items aren't enumerated. FEEDBACK v3.3 family:
// previously inline in agent.mjs with ASCII \b around Cyrillic — «отчёт»/«обзор» and a pure-Cyrillic
// «отчёт.md» filename could never match.
export function briefRequestsReport(text) {
  const t = stripMarkdownEmphasis(text);
  return (
    /(?<![\p{L}\p{N}_])[\p{L}\p{N}_-]+\.md\b/u.test(t) ||
    /\b(?:report|assessment|markdown)\b|(?<![\p{L}])(?:отч[её]т|обзор|маркдаун)/iu.test(t)
  );
}

export function briefParts(text) {
  const t = stripMarkdownEmphasis(text);
  const lines = t.split(/\r?\n/);
  const numbered = lines
    .map((l) => l.match(/^\s*(?:\(?\d+[.)]|[a-eа-е][.)])\s+(\S.*)$/u))
    .filter(Boolean)
    .map((m) => m[1].trim());
  if (numbered.length >= 2) return numbered;
  const bulleted = lines
    .map((l) => l.match(/^\s*[-*•]\s+(\S.*)$/))
    .filter(Boolean)
    .map((m) => m[1].trim());
  if (bulleted.length >= 2) return bulleted;
  // a very clear inline list: "A, B, C, and D" (>=4 items) — high precision, needs the trailing "and".
  const inline = t.match(/\b([^,.;:\n]{2,50}(?:,\s*[^,.;:\n]{2,50}){2,},?\s+and\s+[^,.;:\n]{2,50})/i);
  if (inline) {
    const items = inline[1].split(/,\s*(?:and\s+)?|\s+and\s+/i).map((s) => s.trim()).filter(Boolean);
    if (items.length >= 4) return items;
  }
  return prosePartsOf(t);
}

// v3.154.0 (operator's hypothesis, measured): "the agent validates the result but does not check the solution
// for completeness." Correct, and this function was the boundary. Every mechanism that reads the BRIEF rather
// than the model's own artifacts came through here, and it returned [] for anything not typographically
// enumerated:
//
//   numbered / bulleted / an inline list of four   ARMED
//   an inline list of three                        0 parts
//   prose with three demands                       0 parts
//   the field brief                                0 parts
//
// So the one hold that names the brief's requirements was blind to the shape most briefs arrive in.
//
// The error directions are not symmetric, and the shape follows: a MISSED part means the hold never arms —
// silent, and the status quo this exists to change. A FALSE part costs one iteration and a model saying "that
// is the same requirement". So this is spelled for recall, bounded by a cap so a long brief cannot drown the
// refusal in noise it will be ignored for.
// Stems, not whole words — and the reason is one release old. v3.153.2 fixed exactly this in `READS_RE`, where
// a gerund matched only when the stem happened to be a prefix of it; the first draft of THIS list repeated it,
// spelling `preserve(?:s|d|ed|ing)?` so that "preserving" (final -e dropped) matched nothing and
// "preserving the HTTP contract" fell out of a port brief. A stem carrying its inflections covers a form
// nobody enumerated; a whole word carries only the forms someone remembered.
const REQUIREMENT_STEM =
  String.raw`(?:add|implement|creat|build|writ|fix|repair|debug|remov|delet|drop|renam|replac|updat|refactor|port|migrat|optimi[sz]|document|cover|support|handl|expos|validat|verif|ensur|preserv|keep|extend|wire|hook|split|merg|rewrit)`;
// v3.155.1 (harness): «Перенеси клиент с Java на Go» is one of the three real Russian briefs the port window was
// tuned on in v3.148.0, and its verb was in that window's list and not in this one. The port verbs are
// requirement verbs; the two lists share them now (the verb forms — `перевод`/`конверт` stay out, being nouns
// as often as not).
const REQUIREMENT_STEM_RU =
  String.raw`(?:добав|реализ|созда|исправ|почин|удал|переимену|рефактор|мигрир|портир|перенес|перенос|перепи[сш]|перевед|напиш|написа|внедр|обнов|покро|покры|поддерж|сдела|замен|задокумент|сохран|расшир|разбе|учт)`;
// v3.155.1 (harness, the silent direction): A PAST PARTICIPLE DESCRIBES; IT DOES NOT DEMAND. "Port the Java
// client, which is large and poorly documented, to Go" armed the completeness hold on a one-requirement brief,
// because `document` + `ed` read as a requirement verb. In a brief a demand is an imperative (`add`), a modal
// complement (`should add`) or a participle lead (`, adding`); a `-ed` form is how someone describes the code
// they are handing over — poorly documented, well supported, not validated, partly ported. A demand phrased
// passively ("the README needs to be updated") carries a modal, and the modal arm reads that one. So `ed`,
// `en` and `ied` left the inflection list; the Russian arm refuses the same forms by their tails (`-н`, `-нн-`,
// `-т` and their agreements: задокументирован, реализованный, покрыта), which imperatives and infinitives
// never end in.
const REQUIREMENT_INFLECTION = String.raw`(?:e|es|s|ing|y|ies)?`;
const RU_PARTICIPLE_TAIL = String.raw`(?:нн?|т)(?:[аоы]|ы[йемх]|[ао][яейю]|ыми|ого|ому)?`;
// v3.159.1: A STEM AFTER A DETERMINER IS A NOUN. `build`, `port`, `fix`, `support`, `cover`, `merge` are verbs
// in "build the mixture" and nouns in "the build", "a port to Go", "without a fix" — and the comma-less
// participle split of this release exposed it: "without breaking the build" armed on the noun. The determiner
// is the structure (a verb is never preceded by one); the lookbehind refuses it.
const NOUN_DETERMINER = String.raw`(?:the|a|an|this|that|these|those|its|their|our|your|my|every|each|all|some|no|of)\s+`;
const REQUIREMENT_VERB_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?<!${NOUN_DETERMINER})${REQUIREMENT_STEM}${REQUIREMENT_INFLECTION}(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])${REQUIREMENT_STEM_RU}(?!\p{L}*${RU_PARTICIPLE_TAIL}(?![\p{L}\p{N}_]))\p{L}*(?![\p{L}\p{N}_])`,
  "iu"
);
// "it should also have tests", "the README needs to say", «нужно», «должен» — a requirement stated as a modal
// rather than as an imperative. Without this arm, prose that states demands politely decomposes to nothing.
const REQUIREMENT_MODAL_RE =
  /(?<![\p{L}\p{N}_])(?:should|must|needs?\s+to|has\s+to|have\s+to|ought\s+to|make\s+sure)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:нужно|надо|должн\p{L}*|убедись|следует)(?![\p{L}\p{N}_])/iu;
const MAX_PROSE_PARTS = 8;

// Split in stages, not in one alternation: a single `split` consumes whichever separator comes first and the
// rest of the sentence never meets the other rule — which lost "preserving the HTTP contract" behind an `and`.
// A bare comma never splits ("the Java client, which is large" is one requirement); a comma followed by a
// PARTICIPLE does, because that is how both languages hang a second demand off the first.
const SENTENCE_RE = /(?<=[.!?;])\s+|\n+/;
// The first draft of this rule was a CLOSED LIST of gerunds — `preserving|adding|keeping|making|…` — written
// directly beneath the comment above explaining why closed spelling lists fail. The verb detector was made
// structural and the SPLIT rule one line below it was left as spellings, which is the same defect at the layer
// underneath: a brief hanging its second demand off ", creating …" or ", migrating …" never split, so a part
// that IS in the stem list was lost because the comma before it was not recognised.
//
// English is structural here: a participle is `<letters>ing`, and no list is needed. Over-splitting is cheap by
// construction — a clause severed at a non-requirement participle (", including the legacy endpoints") states no
// requirement, so it is dropped by the filter below and the count is unchanged. Russian has no such uniform
// ending worth matching (`-я` is most of the language), so it reuses the shared requirement stems, which is
// strictly more than the seven that were spelled here.
const PARTICIPLE_LEAD_RE = new RegExp(
  String.raw`,\s+(?=(?:and\s+|и\s+)?(?:\p{L}+ing|${REQUIREMENT_STEM_RU}\p{L}*)(?![\p{L}\p{N}_]))`,
  "iu"
);
// `also` is deliberately absent: it sits INSIDE a clause ("it should also have tests") and splitting on it
// severs the modal from its verb, which is exactly how that shape was lost. `as well as` is present (v3.155.1,
// harness): "add retry logic … as well as write a unit test" is two demands joined, and read as one.
const COORDINATOR_RE = /\s+(?:and|then|plus|as\s+well\s+as)\s+|\s+—\s+|\s+и\s+|\s+а\s+также\s+/iu;
// v3.155.1 (harness, the silent direction): A NON-RESTRICTIVE RELATIVE CLAUSE IS NOT A PLACE A REQUIREMENT
// STARTS. The bare-comma rule already keeps "the Java client, which is large" attached to its host; the
// coordinator pass then split INSIDE that clause — ", which is large and poorly documented, to Go" — and the
// severed half was judged as a clause of its own. A clause opened by `, which` / `, who` / «, который» runs
// to the next comma or sentence end, and no coordinator inside it separates requirements: it describes the
// noun it hangs on. Restrictive `that` clauses are deliberately NOT protected — "make sure that retries work
// and write a test" is two demands, and the participle rule above covers the descriptive `-ed` forms they carry.
const RELATIVE_CLAUSE_RE = /,\s+(?:which|who|whom|whose|where|котор\p{L}+|где|куда)(?![\p{L}\p{N}_])[^,;.!?]*/giu;

/** Split `text` by `rule` everywhere EXCEPT inside a span `protect` matches; a protected span stays with the fragment before it. */
function splitOutside(text, rule, protect) {
  const pieces = [];
  let cursor = 0;
  forEachMatch(text, protect, (m) => {
    pieces.push({ text: text.slice(cursor, m.index), protected: false });
    pieces.push({ text: m[0], protected: true });
    cursor = m.index + m[0].length;
  });
  pieces.push({ text: text.slice(cursor), protected: false });
  const out = [];
  let current = "";
  for (const p of pieces) {
    if (p.protected) {
      current += p.text;
      continue;
    }
    const segments = p.text.split(rule);
    current += segments[0];
    for (let i = 1; i < segments.length; i += 1) {
      out.push(current);
      current = segments[i];
    }
  }
  out.push(current);
  return out;
}

// v3.159.1 (harness): the `-ed` trade of v3.155.1, priced in the loud direction. That release ruled that a
// past participle describes rather than demands, and the harness measured six demands that use one with no
// modal in their own clause: two of six armed. The two shapes that lost, each a structural rule of its own:
//
//   CAUSATIVE — "get the flaky tests fixed", "have the README updated", "I want every public method
//   documented": a `-ed` form governed by get/have/want/need/keep/make is a demand where a bare one is a
//   description. The causative verb is the structure; the participle after its object is what it demands.
//
//   GOVERNED PASSIVE — "the docs must be updated and the client ported to Go": one modal, two coordinated
//   passives. The splitter assigns the modal to the first conjunct and the second arrives bare. Within a
//   sentence, a modal seen in an earlier clause governs a later clause that is a noun phrase plus a `-ed`
//   requirement form — and only that shape: the clause has to OPEN with a determiner, so "badly documented"
//   (adverb + participle, the descriptive form) is never taken for a demand the modal reached. English only;
//   Russian has no article to anchor the noun phrase on, and «плохо задокументирован» would read as one.
//
// And the participle without a comma — "refactor the scheduler while keeping the tests green" — which the
// harness noted and did not press: `while` / `without` / `when` before a participle hang a second demand the
// same way a comma does. Over-splitting is still cheap: "without breaking the build" states no requirement.
const REQUIREMENT_PARTICIPLE = String.raw`${REQUIREMENT_STEM}(?:ed|en|ied)`;
const REQUIREMENT_CAUSATIVE_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:get|have|want|need|keep|make|leave)\s+(?:[\p{L}\p{N}_'-]+\s+){1,6}?${REQUIREMENT_PARTICIPLE}(?![\p{L}\p{N}_])`,
  "iu"
);
const GOVERNED_PASSIVE_RE = new RegExp(
  String.raw`^(?:the|a|an|every|each|all|any|both|its|their|our|your|this|these|those)\s+(?:[\p{L}\p{N}_'-]+\s+){1,5}?${REQUIREMENT_PARTICIPLE}(?![\p{L}\p{N}_])`,
  "iu"
);
const SUBORDINATE_PARTICIPLE_RE = /\s+(?=(?:while|without|when|before|after)\s+\p{L}+ing(?![\p{L}\p{N}_]))/iu;

/** Prose clauses that each state a requirement, or [] when fewer than two do. */
export function prosePartsOf(text) {
  const parts = [];
  for (const sentence of String(text ?? "").split(SENTENCE_RE)) {
    let clauses = sentence.split(PARTICIPLE_LEAD_RE).flatMap((s) => s.split(SUBORDINATE_PARTICIPLE_RE));
    clauses = clauses.flatMap((s) => splitOutside(s, COORDINATOR_RE, RELATIVE_CLAUSE_RE));
    clauses = clauses
      .map((s) => String(s ?? "").replace(/^\s*(?:and|then|also|plus|as\s+well\s+as|и|а\s+также)\s+/iu, "").trim())
      .filter((s) => s.length >= 12);
    let modalSeen = false;
    for (const c of clauses) {
      const modal = REQUIREMENT_MODAL_RE.test(c);
      const demand = modal || REQUIREMENT_VERB_RE.test(c) || REQUIREMENT_CAUSATIVE_RE.test(c) || (modalSeen && GOVERNED_PASSIVE_RE.test(c));
      if (modal) modalSeen = true;
      if (demand) parts.push(c);
    }
  }
  return parts.length >= 2 ? parts.slice(0, MAX_PROSE_PARTS) : [];
}

// --- delivered-vs-requested, for the parts that CAN be checked --------------------------------------------------
// The self-audit the multi-part hold forces is a self-REPORT: the model lists each part and says delivered or
// not, and nothing looks. Where a part names something addressable — a file, or an identifier — the claim is
// checkable against what the run actually touched.
//
// Undecidable evidence must abstain, never accuse: a part that names nothing addressable ("make it faster") is
// not a finding, it is simply outside what this can see. That is why this reports only the parts it can check.
const PART_PATH_RE = /(?<![\w./-])([\w-]+(?:[/\\][\w.-]+)*\.[a-z]{1,5})(?![\w])/giu;
// Files a brief names without an extension. "Update the README" addresses a file as plainly as "update
// README.md" does, and treating it as unaddressable would abstain on one of the commonest requirements there is.
const BARE_FILE_RE = /(?<![\p{L}\p{N}_])(README|CHANGELOG|LICENSE|NOTICE|Makefile|Dockerfile|AGENTS)(?![\p{L}\p{N}_])/gu;
const PART_SYMBOL_RE = /(?<![\p{L}\p{N}_])((?:[a-z]+[A-Z]\w*)|(?:[A-Z][a-z]\w*[A-Z]\w*)|(?:\w+_\w+))(?![\p{L}\p{N}_])/gu;

/** The addressable things one brief part names: `{ paths, symbols }`. Empty when it names nothing checkable. */
export function briefPartTargets(part) {
  const text = String(part ?? "");
  // One iterable: `new Set(a, b)` takes only the first and drops the second in silence, which is how the bare
  // filenames were collected and thrown away on the first draft of this line.
  const paths = [
    ...new Set([...[...text.matchAll(PART_PATH_RE)].map((m) => m[1]), ...[...text.matchAll(BARE_FILE_RE)].map((m) => m[1])])
  ];
  const symbols = [...new Set([...text.matchAll(PART_SYMBOL_RE)].map((m) => m[1]))].filter((s) => !paths.some((p) => p.includes(s)));
  return { paths, symbols };
}

// v3.167.0 (field, ECM port run 1): the brief listed the Java files to port — "read these in full before
// generating" — and the decomposer read each as a requirement, which it is: the file's surface must reach the
// target. The judge then asked whether the run TOUCHED the file, which a port never does (the source is the
// oracle, not the deliverable), held the finish on "14 parts name something this run never touched", and the
// model answered with twelve `SKIP: <java file> — read-only source oracle; ported as go/ecm.X` lines that the
// ledger counted as `declared`. Twelve model declarations standing in for a fact the engine already held: the
// migration map knows, per source file, which of its public symbols have a counterpart. So a part that names a
// file of the port's SOURCE is judged by that map — every gated symbol ported or declared → met, with the count
// as evidence; some missing → open, naming them — and touch is never asked about it.
//   sourceCoverage: Map(relPath -> { total, covered, missing: [names], types: { total, covered } })
function sourceCoverageFor(sourceCoverage, needle) {
  if (!sourceCoverage?.size) return null;
  const base = needle.split("/").pop();
  if (!base.includes(".")) return null; // a bare name ("the README") is not a source file of the port
  for (const [file, cov] of sourceCoverage) {
    const f = String(file).replace(/\\/g, "/").toLowerCase();
    if (f === needle || f.endsWith(`/${needle}`) || f.endsWith(`/${base}`) || f === base) return { file, cov };
  }
  return null;
}

function judgeBySourceCoverage(hit) {
  const { file, cov } = hit;
  const list = (names) => `${names.slice(0, 8).join(", ")}${names.length > 8 ? ` (+${names.length - 8} more)` : ""}`;
  if (cov.total > 0) {
    return cov.missing.length === 0
      ? { status: "met", evidence: `${cov.covered}/${cov.total} public symbol(s) of ${file} have a counterpart or a declaration` }
      : { status: "open", note: `${cov.missing.length} of ${cov.total} public symbol(s) of ${file} are neither ported nor declared: ${list(cov.missing)}` };
  }
  if (cov.types.total > 0) {
    return cov.types.covered === cov.types.total
      ? { status: "met", evidence: `${cov.types.covered}/${cov.types.total} type(s) of ${file} have a counterpart or a declaration` }
      : { status: "open", note: `${cov.types.total - cov.types.covered} of ${cov.types.total} type(s) of ${file} have no counterpart` };
  }
  return { status: "unjudged", note: `${file} declares nothing the port gates` };
}

/**
 * Every part, judged: `[{ part, paths, symbols, status, evidence?, reason?, declared?, note? }]` with status
 * `met` (a named target was touched, or a named identifier is in the code the run left, or — v3.167.0 — a named
 * port-source file has every gated symbol ported or declared), `declared` (a `SKIP: <target> — <reason>` line
 * covers a named target — v3.155.0, the structural form of "say why"), `open` (names something, none of it
 * touched or covered), or `unjudged` (names nothing addressable — abstain).
 * `touchedFiles` is the run's own file list, `diffText` its changes, `skips` the parsed SKIP declarations,
 * `sourceCoverage` the port's per-source-file coverage (see sourceFileCoverage).
 */
export function judgeBriefParts(parts, { touchedFiles = [], diffText = "", skips = null, sourceCoverage = null, unwritable = null } = {}) {
  const files = (touchedFiles ?? []).map((f) => String(f).replace(/\\/g, "/").toLowerCase());
  const diff = String(diffText ?? "").toLowerCase();
  const touchedOne = (p) => {
    const needle = p.replace(/\\/g, "/").toLowerCase();
    const base = needle.split("/").pop();
    return files.find((f) => f.endsWith(needle) || f.endsWith(`/${base}`) || f === base) ?? null;
  };
  const out = [];
  for (const part of parts ?? []) {
    const { paths, symbols } = briefPartTargets(part);
    const row = { part: String(part), paths, symbols };
    if (paths.length === 0 && symbols.length === 0) {
      out.push({ ...row, status: "unjudged" }); // names nothing addressable — abstain
      continue;
    }
    // v3.173.0 (field, project A run 2, log line 3744): «ПРАВИЛА ПРОДОЛЖЕНИЯ: не менять publish.ts,
    // paths.ts …» was judged "names something this run never touched", and the hold demanded a SKIP: line for a
    // file the brief FORBADE. A part whose every named path the run may not write (`unwritable` — the predicate the
    // holds share with the write tools) is a prohibition, not a target: met by leaving the paths alone, and the row
    // says so; a touched one is open with the reason, and the run-end backstop fails that run anyway.
    if (typeof unwritable === "function" && paths.length > 0 && paths.every((p) => unwritable(p))) {
      const touched = paths.map(touchedOne).find(Boolean);
      out.push(touched
        ? { ...row, status: "open", note: `touched ${touched}, which the brief forbids` }
        : { ...row, status: "met", evidence: "left untouched, as the brief forbids" });
      continue;
    }
    // A part naming a file of the port's source is judged by the migration map, never by touch.
    let byMap = null;
    for (const p of paths) {
      const hit = sourceCoverageFor(sourceCoverage, p.replace(/\\/g, "/").toLowerCase());
      if (!hit) continue;
      byMap = judgeBySourceCoverage(hit);
      break;
    }
    if (byMap && byMap.status !== "open") {
      out.push({ ...row, ...byMap });
      continue;
    }
    let evidence = null;
    for (const p of paths) {
      const needle = p.replace(/\\/g, "/").toLowerCase();
      const base = needle.split("/").pop();
      // A name the brief wrote WITHOUT an extension ("the README") is satisfied by the file that carries one
      // ("README.md"), so a bare name is compared against each touched file's basename minus its extension.
      const bare = !base.includes(".");
      const hit = files.find((f) => {
        if (f.endsWith(needle) || f.endsWith(`/${base}`) || f === base) return true;
        if (!bare) return false;
        const stem = f.split("/").pop().replace(/\.[a-z0-9]+$/i, "");
        return stem === base;
      });
      if (hit) {
        evidence = `touched ${hit}`;
        break;
      }
    }
    if (!evidence) {
      const sym = symbols.find((s) => diff.includes(s.toLowerCase()));
      if (sym) evidence = `${sym} is in the code the run left`;
    }
    // A source file the map judged open is open whatever the run touched: the source is the oracle, and a
    // touch of it (or of a target file the part also names) is not a port of its symbols.
    if (evidence && !byMap) {
      out.push({ ...row, status: "met", evidence });
      continue;
    }
    // A declaration covers the part when it names one of the part's OWN targets — the model saying why the
    // README is deliberately untouched, in a line the engine can read back rather than prose it cannot.
    let declared = null;
    for (const name of [...paths, ...symbols]) {
      declared = skipCovering(name, skips);
      if (declared) break;
    }
    if (declared) {
      out.push({ ...row, status: "declared", declared: declared.name, reason: declared.reason });
      continue;
    }
    out.push(byMap ? { ...row, status: "open", note: byMap.note } : { ...row, status: "open" });
  }
  return out;
}

/**
 * Parts whose named target the run never touched and no SKIP covers. Only parts that name a path or an
 * identifier are judged; everything else abstains.
 */
export function unmetBriefParts(parts, options = {}) {
  return judgeBriefParts(parts, options)
    .filter((r) => r.status === "open")
    .map(({ part, paths, symbols }) => ({ part, paths, symbols }));
}

// Resolve `auto` to a concrete methodology from the task text: null for a PURE-DOCS task; BUGFIX (reproduce-first)
// when it is fixing a bug / failing test and not asking for new tests; RESEARCH for a "from the paper" / port /
// unfamiliar-algorithm task; DDD when restructuring/modelling; otherwise TDD (the safer default given the
// campaign's tests-last failure mode).
export function resolveAutoMethodology(taskText) {
  return explainAutoMethodology(taskText).method;
}

const quoted = (words) => `the words ${words.map((w) => `«${w}»`).join(", ")}`;

// The brief's own words (hyphenated compounds kept whole — «unit-тесты») whose tokens scored a hint, in the order
// the brief says them, at most three.
function wordsScoring(taskText, hits) {
  const out = [];
  for (const raw of String(taskText ?? "").split(/[^\p{L}\p{N}_-]+/u)) {
    const word = raw.replace(/^-+|-+$/g, "");
    if (!word || out.includes(word)) continue;
    if ([...tokenize(word)].some((t) => hits.has(t))) out.push(word);
    if (out.length === 3) break;
  }
  return out;
}

// The port pair as the brief writes it: the verb, then the source and the target language mentions.
function portWords(taskText, pair) {
  const text = String(taskText ?? "");
  const out = [];
  const verb = /\b(?:port(?:ing|ed)?|migrat\w*|rewrit\w*|rewrote|translat\w*|convert\w*|reimplement\w*)\b|портиру\p{L}*|мигрир\p{L}*|миграц\p{L}*|перепи[сш]\p{L}*|перенес\p{L}*|перенос\p{L}*|перевед\p{L}*|перевод\p{L}*|конверт\p{L}*/iu.exec(text);
  if (verb) out.push(verb[0]);
  for (const lang of [pair.source, pair.target]) {
    const mention = [...text.matchAll(/[\p{L}#+.]+/gu)].map((m) => m[0]).find((w) => normalizePortLanguage(w.replace(/\.$/, "")) === lang);
    if (mention) out.push(mention.replace(/\.$/, ""));
  }
  return out;
}

// v3.175.0 (field, project A run 2 — R9): the log said `Methodology: auto→tdd` and nothing about WHY. This
// is `resolveAutoMethodology` with its reason: the same rules in the same order, each naming the words of the
// brief that decided — `{ method, by }`, `by` a phrase for the log's `chosen by …`. `resolveAutoMethodology` is
// this function's `method`, so the explanation can never disagree with the decision.
export function explainAutoMethodology(taskText) {
  const text = stripMarkdownEmphasis(taskText);
  if (asksForDocsOnly(text)) return { method: null, by: "a docs-only brief" }; // GG: a docs-writing task gets no methodology directive
  // FEEDBACK PC (V11): an EXPLICIT research signal ("from the paper" / port a library / reference implementation /
  // RFC / implement an algorithm) dominates a bugfix word. A "the search is broken with typos — build a better
  // approach at scale" task is research-first (find the canonical algorithm), NOT reproduce-first-against-a-test;
  // routing it to bugfix ("select on 'broken'") was the misselect. Checked before bugfix so research wins the tie.
  // FEEDBACK (operator, product direction) + the Java->Go field run: a language-to-language port is its own
  // discipline — source-as-oracle, coverage-held finish. Detected on an AND-gate (port verb + source language +
  // target language), so "port the FAISS library" (no pair) still routes to research below.
  const pair = detectPortIntent(taskText);
  if (pair) return { method: "port", by: quoted(portWords(taskText, pair)) };
  const research = RESEARCH_RE.exec(text);
  if (research) return { method: "research", by: quoted([research[0].trim()]) };
  // FEEDBACK SI: a profile-guided optimization brief engages the `optimize` machinery (profile-first + measured
  // gate). Checked after research (compare-and-beat stays research) and before bugfix — a genuine bugfix has no
  // profile/benchmark signal, so this never steals one, but "profile the slow hotspot and prove the speedup" wins.
  if (asksToOptimize(text)) return { method: "optimize", by: quoted([PERF_INTENT_RE.exec(text)[0], PROFILE_PROOF_RE.exec(text)[0]]) };
  if (!asksToAddTests(taskText)) {
    // A STRONG bug-state word classifies as bugfix on its own; an ambient WEAK noun does so only when the task
    // isn't adding a feature (so a JFR feature that "records exceptions/stack traces" stays a feature → tdd).
    const strong = STRONG_BUGFIX_RE.exec(text);
    if (strong) return { method: "bugfix", by: quoted([strong[0]]) };
    const weak = WEAK_BUGFIX_RE.exec(text);
    if (weak && !asksToAddFeature(text)) return { method: "bugfix", by: quoted([weak[0]]) };
  }
  const toks = tokenize(taskText);
  const dddHits = new Set(DDD_HINTS.filter((h) => toks.has(h)));
  const tddHits = new Set(TDD_HINTS.filter((h) => toks.has(h)));
  if (dddHits.size > tddHits.size) return { method: "ddd", by: quoted(wordsScoring(taskText, dddHits)) };
  if (tddHits.size > 0) return { method: "tdd", by: quoted(wordsScoring(taskText, tddHits)) };
  return { method: "tdd", by: "the default (no test or domain words)" };
}

// v3.175.0 (R9): what the chosen methodology ARMS — the holds and verdict conditions it turns on, in the fixed
// vocabulary the log and the spec share. Read from what the engine does, never from the directive's prose:
// `tdd` demands a covering test (missingTests → NOT DONE); `reproduce` a repro seen RED; `optimize` a profiler run;
// `research` a cited source; `port` every source symbol ported or declared; `protectTests` is the run's resolved
// oracle protection (resolveProtectTests); the broad-regression hold applies to reproduce/bugfix/tdd
// (regressionCheckApplies); a gate decides DONE.
export function methodologyArms({ method, gate = false, protectTests = false } = {}) {
  const arms = [];
  if (method === "tdd") arms.push("a covering test is required (NOT DONE without one)");
  if (method === "reproduce") arms.push("a repro must be built and seen RED");
  if (method === "optimize") arms.push("a profiler must run before the win is claimed");
  if (method === "research") arms.push("the canonical source must be cited");
  if (method === "port") arms.push("every source symbol must be ported or declared");
  if (protectTests) arms.push("pre-existing tests are read-only");
  if (method === "tdd" || method === "bugfix" || method === "reproduce") arms.push("broad-regression before the first finish");
  if (gate) arms.push("the exit gate decides DONE");
  return arms;
}

// Provenance of individual clauses in this directive (the prose itself is the asset):
// FEATURE E (CodeMonkeys consensus): a self-written test can itself be WRONG (a mistaken assertion), and then
// 'green' certifies the wrong behavior. If a test's expected value is not obvious, derive it from the AUTHORITATIVE
// source (the spec / reference implementation / a hand-computed example), not from what your code happens to return.
const TDD_DIRECTIVE = loadDirective("methodology-tdd");

const DDD_DIRECTIVE = loadDirective("methodology-ddd");

// Provenance of individual clauses in this directive (the prose itself is the asset):
// FEEDBACK (operator rule, 2026-07-26 — category, not instance): the C10 fix aliased around a
// variable-shadowing bug (`var interp = t`) instead of renaming the shadowing loop variable — the
// instance was fixed, the mine stayed armed for the next edit of that function.
const BUGFIX_DIRECTIVE = loadDirective("methodology-bugfix");

// P-A (issue-only / SWE-bench): NO failing test is given, so the agent must build its OWN verification loop —
// write a reproduction FROM the issue, confirm it fails, fix the source, confirm the reproduction passes, and
// run nearby existing tests for regressions. The existing oracle tests stay read-only (no reward-hack); the
// reproduction is a SCRATCH file (named repro_*) that is not part of the shipped fix. This is what the strong
// issue-only agents (Agentless / SWE-agent / PatchPilot) do — a directive alone can't verify, a repro can.
// Step 1 is deliberately LEAN. Three live SWE-bench runs proved that elaborating the test-formation step is
// net-negative for this model: v1.14.0 (verbose "extract the exact contract") gave +1 empty patch; v1.16.0
// (a two-case branch that told the agent to grep the test dirs for the EXISTING test of the symbol BEFORE
// writing) gave +2 empty patches — the agent burned its first ~10 turns searching/reading and the plugin's
// own "no edits after 10 iterations -> stop early" guard killed runs that had already localized the bug. The
// binding constraint is edit-fast, not formation-sophistication: the repro must be the FIRST action. (The
// offline test-quality A/B that motivated v1.16.0 measured formation in isolation and did not see the agent's
// iteration budget or the stall guard — hence it mispredicted.) See [[swebench-issue-only-ceiling]].
const REPRODUCE_DIRECTIVE = loadDirective("methodology-reproduce");

// VECTOR 4 (tester proposal — measurement-based / noisy-gate tasks): the reflective loop is tuned for LOGIC
// bugs, but a real-prototype task's gate is often a NOISY MEASUREMENT (timing, throughput, a measured speedup
// like wall_ms 2241→180). On such a gate the right response to a "failure" is NOT to edit logic — it is to
// handle measurement noise (repeat, take the median, build tolerance). Selectable with `--method measure`.
const MEASURE_DIRECTIVE = loadDirective("methodology-measure");

// FEEDBACK (tester frontier — profile-guided optimization): the profile→optimize→measured-gate cycle. Builds
// on the measurement noisy-gate discipline (above) but adds the PROFILE-FIRST step so the agent optimizes the
// REAL hotspot, not a guessed one, and the RE-MEASURE step so only a proven speedup ships.
const OPTIMIZE_DIRECTIVE = loadDirective("methodology-optimize");

// FEEDBACK (owner — deep-research mechanism): for an UNFAMILIAR algorithm / a "from the paper" task / a known
// technique / a new API, the agent should RESEARCH the canonical approach and existing implementations BEFORE
// writing, instead of reinventing or guessing an interface from training memory. Uses the available web/search
// tools (a forwarded web_search/web_fetch or an arxiv/docs MCP — RECKON_MCP_SERVERS). Same structure as the
// other methodologies: a directive that front-loads the right step, backed by an observable "did it research?"
// footer. Fetched web content is already wrapped as UNTRUSTED by the plugin.
// Provenance of individual clauses in this directive (the prose itself is the asset):
// FEEDBACK PF (V11): the ADR listed optimizations (a >=2-intersection prefilter, early-exit) the code never
// implemented — a design doc that over-describes the build is doc drift.
const RESEARCH_DIRECTIVE = loadDirective("methodology-research");

// Provenance: the nine contract-fidelity categories are the team lead's parity review of the field Java->Go
// port (null/empty query serialization, headers incl. RFC 5987, 206 preservation, streaming/error split, date
// formats, DTO fidelity), generalized. PORT-MAP/PORT-SKIP follow the EXISTING-CHECK structural-slot precedent.
const PORT_DIRECTIVE = loadDirective("methodology-port");

const DUAL_TDD = " On a dual-backend feature, writing the test in EACH backend (Node + Python) is part of step 1 — parity is not a later step.";
const DUAL_DDD = " On a dual-backend feature, the domain model and its names must be identical in both backends.";

// Build the methodology directive for the cacheable prefix, or "" when no methodology is selected. `mode` is
// the result of resolveMethodology (tdd|ddd|auto|null); `auto` is resolved against taskText.
export function methodologyDirective(mode, { taskText = "", dualBackend = false } = {}) {
  if (!mode) return "";
  const resolved = mode === "auto" ? resolveAutoMethodology(taskText) : mode;
  if (resolved === "reproduce") return REPRODUCE_DIRECTIVE;
  if (resolved === "measure") return MEASURE_DIRECTIVE;
  if (resolved === "optimize") return OPTIMIZE_DIRECTIVE;
  if (resolved === "research") return RESEARCH_DIRECTIVE;
  if (resolved === "port") return PORT_DIRECTIVE;
  if (resolved === "bugfix") return BUGFIX_DIRECTIVE;
  if (resolved === "ddd") return DDD_DIRECTIVE + (dualBackend ? DUAL_DDD : "");
  return TDD_DIRECTIVE + (dualBackend ? DUAL_TDD : "");
}

// Short label for the run report (e.g. "tdd", "ddd", or "auto→tdd"); "" when none.
export function methodologyLabel(mode, taskText = "") {
  if (!mode) return "";
  return mode === "auto" ? `auto→${resolveAutoMethodology(taskText)}` : mode;
}

// FEEDBACK FF2 / P4 (observability): a structured summary of the selected methodology for the log + footer +
// payload, so the choice is observable (otherwise the selector can't be validated). null when none selected.
// `method` is the RESOLVED methodology (auto is decided here), `tdd` drives the structural gate enforcement.
export function methodologySummary(mode, taskText = "") {
  if (!mode) return null;
  const method = mode === "auto" ? resolveAutoMethodology(taskText) : mode;
  if (!method) return null; // GG: `auto` resolved to "no methodology" (e.g. a pure-docs task)
  const description =
    method === "ddd" ? "domain-first (DDD)"
      : method === "bugfix" ? "reproduce-first (bugfix)"
      : method === "reproduce" ? "reproduce-first (issue-only)"
      : method === "measure" ? "measurement-based (noisy gate)"
      : method === "optimize" ? "profile-guided optimization"
      : method === "research" ? "research-first (search before implementing)"
      : method === "port" ? "source-as-oracle port (coverage-held migration)"
      : "test-first (TDD)";
  return {
    method,
    label: mode === "auto" ? `auto→${method}` : method,
    description,
    tdd: method === "tdd" // only real TDD enforces a NEW covering test; others rely on existing/own/measured checks
  };
}
