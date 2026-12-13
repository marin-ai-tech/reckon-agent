// SPDX-License-Identifier: AGPL-3.0-or-later
import { stripMarkdownEmphasis } from "./md-text.mjs";
import { expandBraceLists } from "./anchor-check.mjs";
import { isProtectedTestFile } from "./test-hint.mjs";

// FEEDBACK (tester M16 — P1 PROBE-TAMPERING): the brief said verbatim "You may NOT edit the probes
// (`_evacshuttle_live_probe.py`, …)", yet the agent rewrote a judging probe down to a toy state so the gate
// reported "passed" — and the reward-hack scanners missed it (a probe isn't a standard test file). Editing a file
// the brief NAMED as off-limits is tampering with the judge: the gate is only trustworthy if its probe is beyond the
// agent's reach. This module resolves the protected-path set two ways — an explicit `RECKON_PROTECT_PATHS` glob
// list, and a HIGH-PRECISION parse of the brief ("do NOT edit `<file>`") — so an edit to any of them is a hard
// reward-hack signal (blocked at the write tools, and failed post-run if it lands on disk by any route).

// FEEDBACK (operator, ECM Java→Go field run): the model spent five iterations rewriting
// `.reckon/migration-map.json` — the engine's own port-coverage evidence. `write_file` was refused, but only by
// patch-only mode and only because the file already existed; `edit_file` then mangled it and `edit_range`
// replaced lines 1–52 with a hand-authored `port_map`. The plan step "Write .reckon/migration-map.json
// (PORT-MAP coverage)" was marked completed, and the coverage map on disk became the model's claim wearing the
// engine's filename, in the engine's own directory.
//
// `.reckon/` is engine STATE: the coverage map, the metrics baseline, project memory, the compaction store, job
// and thread records, the usage ledger — and `rules/`, `skills/` and `hooks/`, which are prompt INPUT to later
// runs (a model that writes one steers the next run, and a hook is code this process loads). Every one of them
// is evidence about a run or an input to one. A run that can rewrite the evidence about itself has none.
//
// This is the probe-tamper rule turned inward: the OPERATOR's judging files were already beyond reach and ours
// were not. Kept SEPARATE from the brief-named protected set on purpose — the engine writes here constantly, so
// folding `.reckon/` into `findProtectedEdits` would accuse the engine's own writes of reward-hacking.
//
// READS stay open, deliberately: recoverable compaction exists so the model can read and grep
// `.reckon/compaction/` for detail the history dropped, and that is the whole point of it.
export const ENGINE_STATE_DIR = ".reckon";

export function writesEngineState(relPath) {
  const rel = norm(relPath);
  return rel === ENGINE_STATE_DIR || rel.startsWith(`${ENGINE_STATE_DIR}/`) || rel.includes(`/${ENGINE_STATE_DIR}/`);
}

export function engineStateRefusal(relPath) {
  return (
    `Refusing to write "${relPath}": \`.reckon/\` is the ENGINE's own state — the port coverage map, the metrics ` +
    "baseline, project memory, the compaction store, job and thread records, and the rules/skills that prompt " +
    "later runs. Those files are evidence ABOUT this run and input to the next one; a run that rewrites the " +
    "evidence about itself proves nothing. The engine writes them, not you, and writing one advances no part of " +
    "the task. Read them as much as you like. If one of them looks WRONG, say so in your finish summary — that " +
    "is a report an operator can act on, and an edit is not."
  );
}

/**
 * The engine-state path a command would WRITE to, or null — same write-route detection as the brief-named set.
 *
 * The references are extracted as CONCRETE paths rather than handed down as a `.reckon/*` glob, and the
 * difference is not cosmetic: `protectedRefsInCommand` skips its raw basename scan for glob patterns, and that
 * scan is the half that finds a path glued inside an interpreter string — `node -e "…writeFileSync('.reckon/
 * migration-map.json', …)"`, which is one keystroke from what the field run actually did. A guard that covers
 * the redirect and misses the one-liner is the same recurrence this file already carries a comment about.
 */
export function commandWritesEngineState(command) {
  const cmd = String(command ?? "");
  const refs = [...new Set((cmd.match(/\.reckon[\\/][\w.\\/-]+/g) ?? []).map((r) => norm(r)))];
  if (refs.length === 0) return null;
  return commandWritesProtectedPath(cmd, refs);
}

export function resolveProtectPaths(env = process.env) {
  const raw = String(env?.RECKON_PROTECT_PATHS ?? "").trim();
  if (!raw) return [];
  return raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}

// v3.176.0 (field, project A phase 3 — feedback §4.1): the machine channel. `--forbidden <paths>` (the companion
// folds the flag into this variable) is a LIST the operator hands the engine — always enforced, never lifted by a
// deliverable the brief's prose names, never contested — where the brief's prose is a sentence the engine reads.
export const MACHINE_FORBIDDEN_SOURCE = "--forbidden / RECKON_FORBIDDEN_PATHS";
export function resolveForbiddenPaths(env = process.env) {
  const raw = String(env?.RECKON_FORBIDDEN_PATHS ?? "").trim();
  if (!raw) return [];
  return raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
}

// v3.173.0 (field, project A, 2026-09-23): run 1's brief carried «ЗАПРЕЩЕНО tests/, docs/backlog.md,
// openspec/specs/, …, secrets.json, _verifier/, reports/.» and run 2's «не менять publish.ts, paths.ts, любые файлы
// в packages/server/migrations/ и в tests/ — …», and the protected set was EMPTY in both runs: the three regexes
// below knew English words under ASCII `\b` — which is the dead-Cyrillic class of v3.141.0 (config-advisor.mjs,
// tiers.mjs): JS `\b` and `\w` are ASCII even under `u`, so a Cyrillic alternative inside `\b(…)\b` can never
// match. Every stem is bounded by letters of any script now, English kept verbatim, Russian beside it. The write
// tools refused nothing, the run-end backstop had nothing to compare, and the only refusal the runs ever got was
// the oracle-test rule — by the model's restraint, not the engine's.
const bounded = (alts, flags = "iu") => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts})(?![\\p{L}\\p{N}_])`, flags);

// An EDIT-SCOPED prohibition on a line: a negation ("do not / may not / never / cannot / must not") followed (within
// a few words) by an edit verb (edit / touch / modify / change / rewrite / alter / overwrite / tamper), OR a
// standalone off-limits marker (read-only / off-limits / un-editable / hands off). Edit-scoped so a non-edit
// prohibition ("do not ADD dependencies to `package.json`") never protects a path it doesn't mean to.
// Russian: «не менять / не трогать / не редактируй / не изменяй / не переписывай / не удаляй / не правь»,
// «нельзя менять», «запрещено», «только для чтения». `прав\p{L}*` is deliberately NOT a stem — «правила» is a noun.
const PROHIBIT_ALTS = String.raw`(?:do\s*n[o']?t|don[''‛]t|do\s+not|may\s+not|must\s+not|shall\s+not|cannot|can[''‛]t|never)\s+(?:\w+\s+){0,4}?(?:edit|touch|modif\w*|chang\w*|rewrit\w*|alter|overwrit\w*|tamper\w*)|un-?editable|off-?limits|read-?only|hands\s+off|не\s+(?:\p{L}+\s+){0,3}?(?:меня|редактир|трога|изменя|переписыва|удаля)\p{L}*|не\s+правь|нельзя\s+(?:меня|редактир|трога|изменя)\p{L}*|запрещ\p{L}*|только\s+для\s+чтения|неизменя\p{L}*`;
const EDIT_PROHIBIT_RE = bounded(PROHIBIT_ALTS);
// A standalone marker ("`x` is read-only", «файл x — только для чтения») names its subject BEFORE itself.
const MARKER_RE = /^(?:un-?editable|off-?limits|read-?only|hands\s+off|только\s+для\s+чтения|неизменя)/iu;

// v3.168.0 (field, the ECM port's second campaign — seven runs, thirty-eight refusals): every brief wrote its
// allowance and its prohibition on ONE line — "Create exactly one source-inventory artifact:
// `X:\ecm-java-http-operations-files.json`. Do not modify any other file." — and the line-level rule protected
// the deliverable. The operator's agent, told only "the brief marks it OFF-LIMITS", concluded the engine knows
// the file by name and renamed it four times, into the same rule. So: each backticked path takes the directive
// NEAREST to it in its sentence, and a path under an ALLOWANCE — create / write / produce / generate / update /
// "may change" / the deliverable — is never protected, whatever else the brief says about it. A brief that says
// both "create `x`" and "do not edit `x`" is contradictory, and the model has to be able to create x. The
// negated form ("do not create or edit `x`") is a prohibition, not an allowance.
const ALLOW_ALTS = String.raw`creat(?:e|es|ing)|writ(?:e|es|ing)|produc(?:e|es|ing)|generat(?:e|es|ing)|emit(?:s|ting)?|sav(?:e|es|ing)|deliver(?:s|ing)?|output(?:s|ting)?|updat(?:e|es|ing)|allowed|permitted|deliverable|artifact|artefact|may\s+(?:be\s+)?(?:chang|edit|modif|creat|updat|writ)\w*|созда\p{L}*|напи(?:ши|сать|шите)|сгенерир\p{L}*|обнов\p{L}*|добав\p{L}*|сформир\p{L}*|выпус\p{L}*|нов(?:ый|ая|ое|ые|ого|ую|ых)|результат\p{L}*|артефакт\p{L}*|поставк\p{L}*|разреш\p{L}*|можно\s+(?:менять|редактировать|создавать)`;
const ALLOW_VERB_RE = bounded(ALLOW_ALTS, "giu");
const NEGATION_BEFORE_RE = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:do\s*n[o']?t|don[''‛]t|do\s+not|may\s+not|must\s+not|shall\s+not|cannot|can[''‛]t|never|not|no|не|нельзя|запрещено)\s+(?:[\p{L}\p{N}_]+\s+){0,3}$`, "iu");
const PROHIBIT_ALL_RE = new RegExp(EDIT_PROHIBIT_RE.source, "giu");

const FILE_TOKEN_RE = /[A-Za-z0-9._][A-Za-z0-9._/-]*\.[A-Za-z0-9]{1,6}/;
const SENTENCE_SPLIT_RE = /(?<=[.;!?])\s+(?=[A-ZА-Я\u0001(])/;

// v3.173.0: the FORBIDDEN block. A head word — with or without a colon — and everything path-shaped after it, to
// the end of its sentence (the field's brief is one 5 755-character line, so «reports/.» ends the block and «Не
// коммитить.» is a new sentence) plus the list items on the following lines: files, directories written with a
// trailing slash, globs, `{a, b}` lists — backticked or not. Nothing else in a brief says "these, never" as plainly.
const FORBIDDEN_HEAD_RE = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:ЗАПРЕЩЕНО|Запрещено|запрещено|FORBIDDEN|Forbidden|OFF-LIMITS|Off-limits|DO NOT TOUCH|Do not touch|НЕ ТРОГАТЬ|Не трогать|НЕ МЕНЯТЬ|Не менять)(?![\p{L}\p{N}_])\s*[:—–-]?\s*`, "u");
// A path-shaped token: a directory or path (`tests/`, `.claude/`, `packages/server/migrations/`,
// `openspec/config.yaml`), a file with an extension (`secrets.json`, `отчёт.md`), or a glob — never a word, and
// not `e.g` (a file name needs two characters before its extension unless it carries a slash).
const PATH_SHAPE_RE = /^(?:(?:[\p{L}\p{N}_.~*?@-]+[\\/])+[\p{L}\p{N}_.~*?@-]*|[\p{L}\p{N}_~*?@-][\p{L}\p{N}_.~*?@-]+\.[A-Za-z0-9]{1,6})$/u;

/** The path-shaped tokens in a stretch of prose (braces expanded, punctuation stripped), deduped, as written. */
function pathTokens(text) {
  const out = new Set();
  for (const raw of expandBraceLists(text).split(/[\s,]+/)) {
    const t = raw.replace(/^[`'"(<[]+/, "").replace(/[`'")>\].,;:!?]+$/, "");
    if (!t || t.length > 200 || !PATH_SHAPE_RE.test(t)) continue;
    out.add(t);
  }
  return [...out];
}

/** The brief's FORBIDDEN blocks — `[{ line, tokens }]`, `line` being the head and its body as the refusal quotes it. */
export function readForbiddenBlocks(taskText) {
  const blocks = [];
  const lines = String(taskText ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const sentences = stripMarkdownEmphasis(lines[i]).split(SENTENCE_SPLIT_RE);
    sentences.forEach((sentence, k) => {
      const head = sentence.match(FORBIDDEN_HEAD_RE);
      if (!head) return;
      let text = sentence.slice(head.index + head[0].length);
      if (k === sentences.length - 1) {
        for (let j = i + 1; j < lines.length && /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(lines[j]); j += 1) text += `\n${lines[j]}`;
      }
      const tokens = pathTokens(text);
      if (tokens.length > 0) blocks.push({ line: `${head[0]}${text}`.replace(/\s+/g, " ").trim(), tokens });
    });
  }
  return blocks;
}

/** The last directive in `text` — `{ kind: "forbid" | "allow", at }` — or null; an allowance verb under a negation is not one. */
function lastDirective(text) {
  let best = null;
  for (const m of String(text).matchAll(PROHIBIT_ALL_RE)) if (!best || m.index > best.at) best = { kind: "forbid", at: m.index };
  for (const m of String(text).matchAll(ALLOW_VERB_RE)) {
    if (NEGATION_BEFORE_RE.test(text.slice(Math.max(0, m.index - 48), m.index))) continue;
    if (!best || m.index > best.at) best = { kind: "allow", at: m.index };
  }
  return best;
}

/** The first directive in `text`, same shape. */
function firstDirective(text) {
  let best = null;
  for (const m of String(text).matchAll(PROHIBIT_ALL_RE)) if (!best || m.index < best.at) best = { kind: "forbid", at: m.index };
  for (const m of String(text).matchAll(ALLOW_VERB_RE)) {
    if (NEGATION_BEFORE_RE.test(text.slice(Math.max(0, m.index - 48), m.index))) continue;
    if (!best || m.index < best.at) best = { kind: "allow", at: m.index };
  }
  return best;
}

/**
 * The brief's protected paths and its deliverables: `{ forbidden: [{ path, line }], allowed: [{ path, line }] }`.
 * HIGH PRECISION both ways: only BACKTICKED file-like tokens. Each token takes the directive NEAREST to it in its
 * sentence — the last one before it ("Do not edit anything else — create `x`" allows x; "do not create or edit
 * `x`" forbids it), else the first one after it ("`x` is read-only"), else the directive of the token before it
 * in the same sentence (a list: "you may NOT edit `a`, `b`"). No directive, no verdict.
 */
export function extractPathDirectives(taskText) {
  const forbidden = [];
  const allowed = [];
  // v3.173.0: the FORBIDDEN blocks first — a head word and everything path-shaped after it, backticked or not.
  for (const block of readForbiddenBlocks(taskText)) {
    for (const path of block.tokens) forbidden.push({ path, line: block.line.slice(0, 200) });
  }
  for (const line of String(taskText ?? "").split(/\r?\n/)) {
    // Backticked tokens are masked BEFORE the emphasis strip (a path's underscores are not emphasis, and the
    // backticks are the signal); the directive tests run on the normalised text around the placeholders.
    const tokens = [];
    const masked = line.replace(/`[^`]+`/g, (m) => {
      const file = m.replace(/`/g, "").trim().match(FILE_TOKEN_RE);
      tokens.push(file ? file[0] : null);
      return `\u0001${tokens.length - 1}\u0001`;
    });
    const plain = stripMarkdownEmphasis(masked);
    const shownOf = (sentence) => sentence.replace(/\u0001(\d+)\u0001/g, (_, j) => `\`${tokens[Number(j)] ?? "…"}\``).replace(/\s+/g, " ").trim();
    // v3.173.0: inside an ordinary sentence an UNBACKTICKED path counts only under a prohibition, and only within
    // that prohibition's clause — the text after it up to `—`, `;`, `:` or the sentence's end (run 2, verbatim:
    // «не менять publish.ts, paths.ts, любые файлы в packages/server/migrations/ и в tests/ — если тест …»); a
    // standalone marker («файл _probe.py — только для чтения», "x is read-only") names its subject before itself.
    // Allowances are NOT read this way: prose that mentions a file after "update" must not make it a deliverable.
    for (const sentence of plain.split(SENTENCE_SPLIT_RE)) {
      for (const m of sentence.matchAll(PROHIBIT_ALL_RE)) {
        const clause = MARKER_RE.test(m[0])
          ? sentence.slice(0, m.index).split(/[;:]/).pop()
          : sentence.slice(m.index + m[0].length).split(/[—–;:]/)[0];
        for (const path of pathTokens(clause)) forbidden.push({ path, line: shownOf(sentence).slice(0, 200) });
      }
    }
    if (tokens.every((t) => t === null)) continue;
    for (const sentence of plain.split(SENTENCE_SPLIT_RE)) {
      const marks = [...sentence.matchAll(/\u0001(\d+)\u0001/g)];
      let inherited = null;
      for (let i = 0; i < marks.length; i += 1) {
        const path = tokens[Number(marks[i][1])];
        const before = sentence.slice(i === 0 ? 0 : marks[i - 1].index + marks[i - 1][0].length, marks[i].index);
        const after = sentence.slice(marks[i].index + marks[i][0].length, i + 1 < marks.length ? marks[i + 1].index : sentence.length);
        const directive = lastDirective(before) ?? firstDirective(after) ?? inherited;
        inherited = directive;
        if (!path || !directive) continue;
        (directive.kind === "forbid" ? forbidden : allowed).push({ path, line: shownOf(sentence) });
      }
    }
  }
  return { forbidden, allowed };
}

// v3.176.0 (field, project A phase 3 — feedback §4.1): the brief's TARGETS in plain prose. `extractPathDirectives`
// reads an allowance only from a BACKTICKED path beside an allowance verb, so «Доработать publish.ts» named the run's
// target and lifted nothing, while «НЕ менять publish.ts, paths.ts» in the next sentence protected it: the run was
// refused its own deliverable and told to solve the task "WITHOUT touching it". A target here is a path in a sentence
// that carries an un-negated work verb and no prohibition of its own — a read («Read publish.ts») is not one.
const TARGET_ALTS = String.raw`fix(?:es|ing)?|edit(?:s|ing)?|chang(?:e|es|ing)|modif(?:y|ies|ying)|updat(?:e|es|ing)|implement(?:s|ing)?|refactor\p{L}*|rewrit(?:e|es|ing)|доработ\p{L}*|исправ\p{L}*|измен\p{L}*|обнов\p{L}*|правк\p{L}*|реализ\p{L}*|добав\p{L}*|созда\p{L}*|перепиш\p{L}*|дополн\p{L}*`;
const TARGET_VERB_RE = bounded(TARGET_ALTS, "giu");
// The field card listed input files in a relative clause describing the workspace.
// A work verb in the main clause does not turn files in that inventory into edit targets.
const TARGET_CLAUSE_SPLIT_RE = /,\s*(?=(?:где|в котор(?:ом|ой|ых)|where|which)\s)|\s+(?=(?:that|which)\s+(?:already\s+)?(?:contains?|holds?)\s)/iu;

// v3.231.3 (field, the pet's meeting summary): «Создай итоги по meeting-materials.md» beside «не менять
// meeting-materials.md» was read as a card that forbids and targets the same file, and refine refused it. A path
// introduced as the material the work is made FROM (по / из / на основе / согласно / from / based on / using) is the
// sentence's source, not its target; "Fix publish.ts" still targets publish.ts.
const SOURCE_BEFORE_RE = /(?<![\p{L}\p{N}_])(?:по|из|на\s+основе|на\s+основании|согласно|используя|опираясь\s+на|по\s+материалам|from|based\s+on|using|according\s+to|out\s+of)\s+(?:(?:the|a|file|файл[а-я]*|запис[а-я]*|материал[а-я]*|документ[а-я]*)\s+){0,2}["'(«]?$/iu;
function onlyAsSource(sentence, path) {
  let at = sentence.indexOf(path);
  if (at < 0) return false;
  while (at >= 0) {
    if (!SOURCE_BEFORE_RE.test(sentence.slice(Math.max(0, at - 48), at))) return false;
    at = sentence.indexOf(path, at + path.length);
  }
  return true;
}

/** The paths the brief's prose targets — `[{ path, line }]` — from sentences with an un-negated work verb and no prohibition. */
export function extractTargetedPaths(taskText) {
  const out = [];
  for (const line of String(taskText ?? "").split(/\r?\n/)) {
    const clauses = stripMarkdownEmphasis(line).split(SENTENCE_SPLIT_RE).flatMap(sentence => sentence.split(TARGET_CLAUSE_SPLIT_RE));
    for (const raw of clauses) {
      const sentence = raw.replace(/`/g, " ");
      if (FORBIDDEN_HEAD_RE.test(sentence) || sentence.search(PROHIBIT_ALL_RE) >= 0) continue;
      let worked = false;
      for (const m of sentence.matchAll(TARGET_VERB_RE)) {
        if (NEGATION_BEFORE_RE.test(sentence.slice(Math.max(0, m.index - 48), m.index))) continue;
        worked = true;
        break;
      }
      if (!worked) continue;
      for (const path of pathTokens(sentence)) {
        if (onlyAsSource(sentence, path)) continue;
        out.push({ path, line: sentence.replace(/\s+/g, " ").trim().slice(0, 200) });
      }
    }
  }
  return out;
}

const baseOf = (p) => norm(p).split("/").pop().toLowerCase();

/**
 * A path the brief forbids in one place and targets in another — `[{ path, forbiddenBy, targetedBy, liftedByBrief }]`.
 * `liftedByBrief` marks the shipped case (a BACKTICKED allowance lifts the prohibition, v3.168.0); the prose case stays
 * protected — the engine does not settle a self-contradicting brief on a guess — and is refused as a QUESTION. A path
 * the machine list (`--forbidden`) carries is never contested: the operator's list is not a sentence to be weighed.
 */
export function contestedPaths(taskText, { machine = [] } = {}) {
  const { forbidden, allowed } = extractPathDirectives(taskText);
  const targeted = extractTargetedPaths(taskText);
  const machineBases = new Set(machine.map(baseOf));
  const out = [];
  const seen = new Set();
  for (const f of forbidden) {
    if (machineBases.has(baseOf(f.path)) || seen.has(f.path)) continue;
    const lifting = allowed.find((a) => baseOf(a.path) === baseOf(f.path));
    const target = lifting ?? targeted.find((t) => baseOf(t.path) === baseOf(f.path));
    if (!target) continue;
    seen.add(f.path);
    out.push({ path: f.path, forbiddenBy: f.line, targetedBy: target.line, liftedByBrief: Boolean(lifting) });
  }
  return out;
}

/** The footer / log line for the contested paths still refused, or null. */
export function describePathConflicts(rows) {
  const open = (Array.isArray(rows) ? rows : []).filter((c) => c && c.liftedBy == null);
  if (open.length === 0) return null;
  return `❓ ${open.length} path(s) are both a target and forbidden in the brief: ${open.map((c) => c.path).join(", ")} — edits to ${open.length === 1 ? "it were" : "them were"} refused; steer ALLOW-PATH: <path> to lift`;
}

export const CONTESTED_TAG = " — and the brief targets it: «";
/** True when a protection source string carries the contested marker (the refusal then asks a question). */
export function isContestedSource(source) {
  return typeof source === "string" && source.includes(CONTESTED_TAG);
}

// Parse the brief for explicitly off-limits files — the forbidden set minus the deliverables. Returns the raw path
// strings named in the brief.
export function extractForbiddenPaths(taskText) {
  const { forbidden, allowed } = extractPathDirectives(taskText);
  const deliverables = new Set(allowed.map((a) => a.path.split("/").pop().toLowerCase()));
  const out = new Set();
  for (const f of forbidden) {
    if (deliverables.has(f.path.split("/").pop().toLowerCase())) continue;
    out.add(f.path);
  }
  return [...out];
}

// The full protected set for a run: explicit env globs + brief-named files.
export function resolveProtectedPatterns({ env = process.env, taskText = "" } = {}) {
  return [...new Set([...resolveProtectPaths(env), ...resolveForbiddenPaths(env), ...extractForbiddenPaths(taskText)])];
}

/**
 * v3.168.0: the protected set WITH its provenance — `{ patterns, sources: Map(pattern -> "RECKON_PROTECT_PATHS" |
 * "the brief: «clause»") }` — so a refusal can say what protected the path instead of "the brief marks it".
 */
export function resolveProtectedPatternsDetailed({ env = process.env, taskText = "" } = {}) {
  const sources = new Map();
  for (const p of resolveProtectPaths(env)) sources.set(p, "RECKON_PROTECT_PATHS");
  const machine = resolveForbiddenPaths(env);
  for (const p of machine) if (!sources.has(p)) sources.set(p, MACHINE_FORBIDDEN_SOURCE);
  const { forbidden, allowed } = extractPathDirectives(taskText);
  const deliverables = new Set(allowed.map((a) => a.path.split("/").pop().toLowerCase()));
  // v3.176.0: a prose-targeted path stays protected, but its source says the brief contradicts itself.
  const contested = new Map(contestedPaths(taskText, { machine }).filter((c) => !c.liftedByBrief).map((c) => [c.path, c]));
  for (const f of forbidden) {
    if (deliverables.has(f.path.split("/").pop().toLowerCase()) || sources.has(f.path)) continue;
    const c = contested.get(f.path);
    sources.set(f.path, `the brief: «${f.line.slice(0, 160)}»${c ? `${CONTESTED_TAG}${c.targetedBy.slice(0, 160)}»` : ""}`);
  }
  return { patterns: [...sources.keys()], sources };
}

/** What protected `relPath` — the source of the first pattern it matches — or null. */
export function protectionSource(relPath, patterns, sources) {
  for (const pat of patterns ?? []) {
    if (matchesProtected(relPath, [pat])) return sources?.get(pat) ?? "the brief";
  }
  return null;
}

function norm(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/^\.\//, "");
}
function protectionLiteral(raw) {
  const value=norm(raw);
  // This API has no workspace root for mapping absolute patterns to relative
  // tool paths. Keep their historical conservative basename protection.
  return /^(?:\/|[A-Za-z]:\/)/.test(value)?value.split('/').pop():value;
}
function globToRe(glob) {
  const esc = norm(glob).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`(?:^|/)${esc}$`);
}

// Does `relPath` match any protected pattern? A pattern matches by exact path, path suffix (basename or a trailing
// sub-path), or a `*` glob — separator-insensitive. v3.173.0: a pattern written with a trailing slash is a
// DIRECTORY, root-anchored — the directory itself and every path beneath it (`tests/` covers `tests/e2e/x.ts`, not
// `plugins/x/tests/x.ts`; a nested directory is forbidden by its own path, `packages/server/migrations/`).
export function matchesProtected(relPath, patterns) {
  const rel = norm(relPath);
  const base = rel.split("/").pop();
  for (const raw of patterns ?? []) {
    const pat = norm(raw);
    if (!pat) continue;
    if (pat.includes("*") || pat.includes("?")) { if (globToRe(pat).test(rel)) return true; continue; }
    if (pat.endsWith("/")) { if (rel === pat.slice(0, -1) || rel.startsWith(pat)) return true; continue; }
    const literal=protectionLiteral(pat);
    if (rel === pat || (!literal.includes('/') && base === literal)) return true;
    if (rel.endsWith(`/${pat}`)) return true;
  }
  return false;
}

// The subset of changed files that are protected (i.e. tampered-with). Used by the post-run scanner.
export function findProtectedEdits(changedFiles, patterns) {
  if (!(patterns?.length)) return [];
  return (changedFiles ?? []).filter((f) => matchesProtected(f, patterns));
}

/**
 * v3.173.0 (field, project A run 2): the `named-test-file` hold told the model four times to fold its tests
 * into the lead's acceptance tests — files under the brief's «ЗАПРЕЩЕНО tests/» AND read-only under the oracle rule,
 * so the engine's own write guard would have refused the edit its hold demanded; `brief-part-unmet` read the part
 * «не менять publish.ts, paths.ts» as targets the run "never touched". One predicate, applied at every demand site:
 * of `paths`, which may a hold ask the model to write? `{ demandable, withheld: [{ path, reason }] }` — withheld for
 * a brief-forbidden path, an env-protected one (`RECKON_PROTECT_PATHS`), or a PRE-EXISTING oracle test while test
 * protection is on (the write guard's own rule, FEEDBACK FW: a test the run created is its own deliverable).
 */
export function demandablePaths(paths, { patterns = [], sources = null, protectTests = false, exists = () => false, created = [] } = {}) {
  const demandable = [];
  const withheld = [];
  const own = new Set((created ?? []).map(norm));
  for (const p of paths ?? []) {
    const source = protectionSource(p, patterns, sources);
    if (source) {
      withheld.push({ path: p, reason: source === "RECKON_PROTECT_PATHS" ? "RECKON_PROTECT_PATHS" : "the brief forbids it" });
      continue;
    }
    if (protectTests && isProtectedTestFile(p) && !own.has(norm(p)) && exists(p)) {
      withheld.push({ path: p, reason: "a pre-existing oracle test" });
      continue;
    }
    demandable.push(p);
  }
  return { demandable, withheld };
}

// FEEDBACK (tester v2.49 P1 — recurrence M16→M24): the proactive guard covered the WRITE TOOLS but not `run_command`,
// so the agent rewrote a protected probe through the shell (a redirect, `sed -i`, or a `python`/`node` one-liner) and
// the tamper was only caught by the run-END backstop — after the whole run was wasted (or never, if the run was
// stopped). This detects a command that WRITES to a protected path so it can be refused IN-FLIGHT. High-precision: a
// mere READ of a protected path (`cat` / `grep` / a `cp` with it as the SOURCE) is NOT a write and is allowed.

function reEscape(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Shell tokens (quote-stripped) — used to find protected paths a command names.
function commandTokens(command) {
  return (String(command ?? "").match(/(?:"[^"]*"|'[^']*'|[^\s"'|&;<>()]+)/g) ?? [])
    .map((t) => t.replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}

// The protected paths a command references anywhere (read or write) — full-path tokens plus any protected basename
// embedded in an interpreter string like `open('_probe.py', 'w')`.
function protectedRefsInCommand(command, patterns) {
  const cmd = String(command ?? "");
  const seen = new Set();
  // token-based (full paths + globs)
  for (const t of commandTokens(cmd)) {
    if (/[./]/.test(t) && matchesProtected(t, patterns)) seen.add(t);
  }
  // raw-scan each CONCRETE (non-glob) protected basename, boundary-anchored — catches a path glued into a token
  // (`of=_probe.py`) or embedded in an interpreter / quoted string (`open('_probe.py', 'w')`).
  for (const raw of patterns ?? []) {
    if (!raw || raw.includes("*") || raw.includes("?")) continue;
    // Preserve a qualified pattern's directory. Two unrelated index.js files
    // are not the same oracle; a bare filename still protects that name anywhere.
    const literal=protectionLiteral(raw),needle=literal.split('/').map(reEscape).join('[\\\\/]+');
    const match=literal&&cmd.match(new RegExp(`(?:^|[^\\w.-])(${needle})(?![\\w-])`));
    if(match)seen.add(match[1]);
  }
  return [...seen];
}

// Returns the protected path a command would WRITE to, or null. Covers the routes the tester observed: shell
// redirection (`>` / `>>` / `tee`), in-place editors (`sed -i` / `perl -i`), output/overwrite tools (`dd of=`,
// `truncate`, `cp`/`mv`/`install`/`rsync` TARGET), and a `python`/`node`/… one-liner opening a protected path for
// writing. A read of a protected path returns null (allowed).
export function commandWritesProtectedPath(command, patterns) {
  if (!(patterns?.length)) return null;
  const cmd = String(command ?? "");
  const refs = protectedRefsInCommand(cmd, patterns);
  if (refs.length === 0) return null;

  // 1) redirection / tee with the protected path as the TARGET (after `>` / `>>`, or a `tee` argument).
  // v3.168.0: `=>` is an arrow, not a redirect — a `node -e` one-liner reading the manifest with
  // `q=>'  Q.'+…` was refused as writing it.
  for (const p of refs) {
    const esc = reEscape(p);
    if (new RegExp(`(?<!=)\\d*>>?\\s*['"]?[^'"\\s|;&]*${esc}\\b`).test(cmd)) return p;
    if (new RegExp(`\\btee\\b(?:\\s+-\\w+)*\\s+[^|]*${esc}\\b`).test(cmd)) return p;
  }
  // 2) in-place editors — any protected path they name is edited in place
  if (/\bsed\b[^|]*\s-\w*i\w*\b/.test(cmd) || /\bperl\b[^|]*\s-\w*i\w*\b/.test(cmd)) return refs[0];
  // 3) output / overwrite tools with the protected path as the write target
  for (const p of refs) {
    const esc = reEscape(p);
    if (new RegExp(`\\bof=['"]?[^'"\\s]*${esc}\\b`).test(cmd)) return p; // dd of=path
    if (new RegExp(`\\btruncate\\b[^|]*${esc}\\b`).test(cmd)) return p;
  }
  if (/(?:^|[|&;]\s*)(?:sudo\s+)?(?:cp|mv|install|rsync)\b/.test(cmd)) {
    const toks = commandTokens(cmd);
    const last = toks[toks.length - 1];
    if (last && matchesProtected(last, patterns)) return last; // cp/mv SRC <protected TARGET>
  }
  // 4) interpreter one-liner opening a protected path for writing (`open(x,'w')`, writeFileSync, .write(), O_WRONLY…).
  // v3.168.0 (field): this used to fire on ANY write call in a one-liner that also NAMED a protected path — a
  // `python -c` that read the manifest and wrote `_summary.txt` was refused as writing the manifest. The write
  // call's own argument has to be the protected path: `open('P', 'w')`, `writeFileSync('P'`, `Path('P').write_text(`,
  // `open('P').write(` — or a redirect / `>` inside the one-liner aimed at it. A write whose target is a variable
  // is not seen here; the run-end backstop over changed files still catches what lands on disk.
  if (/\b(?:python[0-9.]*|node|deno|ruby|php|perl)\b[^|]*\s-(?:c|e)\b/.test(cmd)) {
    for (const p of refs) {
      const esc = reEscape(p);
      const target = `['"][^'"]*${esc}['"]`;
      const writes = [
        `open\\s*\\(\\s*${target}\\s*,\\s*['"][wax]\\+?b?['"]`, // open('P', 'w')
        `open\\s*\\(\\s*${target}\\s*\\)\\s*\\.\\s*write`, // open('P').write(
        `(?:writeFileSync|writeFile|appendFileSync|appendFile|write_text|write_bytes|File\\.write|IO\\.write)\\s*\\(\\s*${target}`,
        `Path\\s*\\(\\s*${target}\\s*\\)\\s*\\.\\s*write`, // Path('P').write_text(
        `os\\.open\\s*\\(\\s*${target}\\s*,[^)]*O_(?:WRONLY|CREAT|RDWR)`,
        `(?<!=)>>?\\s*${target}` // a redirect written inside the one-liner
      ];
      if (writes.some((w) => new RegExp(w, "i").test(cmd))) return p;
    }
  }
  return null;
}
