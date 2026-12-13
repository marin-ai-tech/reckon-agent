// SPDX-License-Identifier: AGPL-3.0-or-later
// Migration mode: the source tree is the oracle.
//
// FEEDBACK (operator, product direction): language-to-language rewrites are the demanded task, and the field
// test was exactly one — a 1436-line Java facade plus fifteen domain clients, ported to Go through the Cursor
// port. Its ugliest failure was not a wrong line of Go: the run's gate (`go test ./...`) went green while the
// port was INCOMPLETE — `streamingGetListZip` simply did not exist in Go, and a human reviewer found that by
// reading both trees. A gate proves the target's self-consistency; it says nothing about coverage of the source.
//
// This module is the honest-gate answer: derive the source's public surface MECHANICALLY, reconcile it against
// the target tree MECHANICALLY, and let the finish hold refuse DONE while any source symbol is neither ported
// nor explicitly accounted for. The model's claims enter only through two narrow, verifiable declarations:
//   PORT-MAP:  <sourceSymbol> -> <targetSymbol>   (a rename — accepted only if the target symbol EXISTS)
//   PORT-SKIP: <sourceSymbol> — <reason>          (deliberately out of scope, with the reason recorded)
//
// Bias, stated: every extractor here UNDER-collects (public/exported surface only, conventional declaration
// forms only). A missed symbol means a quieter hold; an over-collected one means a false refusal. When the
// surface cannot be derived at all, the hold stays silent — undecidable is not evidence.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { forEachMatch, captureSet, countMatches } from "./regex-count.mjs";
import { looksLikeTestFile } from "./test-hint.mjs";
import { IGNORE_DIRS } from "./scan-filters.mjs";
import { mayDiscoverGit } from "./git.mjs";

// Languages the port machinery can NAME. Only those with an extractor below can anchor the coverage hold;
// naming one without an extractor yields a derivable-surface of zero and therefore silence.
export const PORT_LANGUAGES = Object.freeze({
  java: { exts: [".java"] },
  go: { exts: [".go"] },
  python: { exts: [".py"] },
  javascript: { exts: [".js", ".mjs", ".cjs", ".jsx"] },
  typescript: { exts: [".ts", ".tsx", ".mts"] },
  rust: { exts: [".rs"] },
  kotlin: { exts: [".kt"] },
  csharp: { exts: [".cs"] },
  ruby: { exts: [".rb"] },
  php: { exts: [".php"] }
});

const LANG_ALIASES = new Map([
  ["java", "java"],
  ["go", "go"], ["golang", "go"],
  ["python", "python"], ["py", "python"],
  ["javascript", "javascript"], ["js", "javascript"], ["node", "javascript"], ["nodejs", "javascript"],
  ["typescript", "typescript"], ["ts", "typescript"],
  ["rust", "rust"],
  ["kotlin", "kotlin"],
  ["csharp", "csharp"], ["c#", "csharp"],
  ["ruby", "ruby"],
  ["php", "php"]
]);

// Alias fragment for the direction regexes, longest first so "golang" wins over "go".
const ALIAS_FRAGMENT = [...LANG_ALIASES.keys()]
  .sort((a, b) => b.length - a.length)
  .join("|"); // `#` needs no escaping, and `\#` is an INVALID escape under the `u` flag

// The intent gate is an AND of three signals (the asksToOptimize precision pattern): a port/migrate verb, a
// TARGET language in a directional phrase, and a SOURCE language distinct from it. "Port the FAISS library"
// (no language pair) deliberately does NOT match — that is research-first territory and stays there.
const PORT_VERB_RE = /\b(?:port(?:ing|ed)?|migrat\w*|rewrit\w*|rewrote|translat\w*|convert\w*|reimplement\w*)\b|портиру|мигрир|миграц|перепи[сш]|перенес|перенос|перевед|перевод\p{L}*\s+(?:на|c)|конверт/iu;
// v3.147.0 (field, the second ECM run): the preposition is captured, because half of these are DIRECTIONAL
// ("port it TO Go") and half are LOCATIVE ("in Java the uuid may be null", «В Java uuid может быть null»).
// A locative mention states a fact about the language the code lives in; it is not a declaration of where the
// port is going. The reviewer's sentence «В Java uuid может быть null» declared Java the TARGET, the word
// «Go» three lines earlier became the SOURCE, and the run spent 33 iterations being told its Go functions had
// no Java counterparts. Same shape as v3.141.0's rigor axis: a circumstance read as a demand.
const TARGET_RE = new RegExp(
  `(\\bto|\\binto|\\bin|->|→|на|в)\\s+(?:an?\\s+|the\\s+)?(?:idiomatic\\s+|native\\s+|идиоматичн\\p{L}*\\s+|нативн\\p{L}*\\s+)?(${ALIAS_FRAGMENT})(?![\\w#])`,
  "giu"
);
// `to`/`into`/`->`/`→` mean direction and nothing else. `in`/«в»/«на» need the sentence to be ABOUT porting:
// a port verb within this many characters before the preposition — and the WHOLE verb has to fit inside the
// slice, so the distance that binds is measured from the verb's START. "Мигрируй проект с java на go" keeps
// its «на» (the verb starts 23 chars back); "В Java uuid может быть null" loses its «В» (no verb behind it).
//
// v3.148.0 — 90 → 40, and the reasoning that picked 90 was backwards. I had read the window as a permission
// that must be GENEROUS enough ("too small and a long preamble loses the target"); the harness measured it and
// the risk runs the other way. Re-measured here on the shipped code:
//
//   * only a LOCATIVE consults it, so every English brief bypasses it — this is a Russian-prose mechanism;
//   * a locative AFTER a correct declaration never flips anything (the first declaration wins — tested to a
//     400-character gap), so a long preamble was never the exposed case;
//   * the exposed case is the FIELD's order — locative first, verb behind it — and there the window is exactly
//     the span in which «В Java uuid может быть null» is believed. Measured as a hard step, not a gradient:
//     flipped at a 74-character gap, safe at 75.
//
// So the extra characters bought exposure, not recall.
//
// v3.148.1 — and the slack figure v3.148.0 published was measured at the wrong END. 13–15 characters is the
// gap from where the verb FINISHES, which is not what the slice bounds. Measured against the shipped detector,
// the three real briefs sit at 21–23 from the verb's start and each tolerates only +17 to +19 more characters
// before the target is lost: 40 leaves ~1.7×–1.9× slack, not the "~2.7×" that entry claimed. The value stands —
// 40 keeps all three and more than halves the span in which the field's shape can misread — but it is tighter
// than the number said, and it is still three real Russian briefs rather than a distribution.
const DIRECTIONAL_PREP_RE = /^(?:to|into|->|→)$/i;
const PORT_VERB_WINDOW = 40;
const SOURCE_RE = new RegExp(`(?:\\bfrom|из|с)\\s+(${ALIAS_FRAGMENT})(?![\\w#])`, "iu");
// A plain mention, for briefs like "Migrate the Java client to Go" where the source has no "from". Bare
// lowercase "go" is NOT a plain mention — "go test", "let's go" — it only counts in a directional phrase
// (TARGET_RE above) or capitalised/`golang`.
const PLAIN_MENTION_RE = new RegExp(`(?<![\\w#])(${ALIAS_FRAGMENT})(?![\\w#])`, "giu");

function aliasToLang(raw) {
  return LANG_ALIASES.get(String(raw ?? "").toLowerCase()) ?? null;
}

/** A language as the operator spells it (`golang`, `ts`, `py`) → the port language id, or null. */
export function normalizePortLanguage(raw) {
  return aliasToLang(raw);
}

/** { source, target } when the brief is a language-to-language port, else null. High precision by design. */
export function detectPortIntent(taskText) {
  const text = String(taskText ?? "");
  if (!PORT_VERB_RE.test(text)) return null;
  // The first target the text DECLARES — a directional preposition anywhere, or a locative one whose sentence
  // is about porting. A locative mention that fails the window is skipped, not fatal: a later declaration still
  // counts, which is what keeps "In Java the uuid may be null. Port it to Go." reading as java -> go.
  let target = null;
  for (const m of text.matchAll(TARGET_RE)) {
    const lang = aliasToLang(m[2]);
    if (!lang) continue;
    if (!DIRECTIONAL_PREP_RE.test(m[1])) {
      const before = text.slice(Math.max(0, m.index - PORT_VERB_WINDOW), m.index);
      if (!PORT_VERB_RE.test(before)) continue;
    }
    target = lang;
    break;
  }
  if (!target) return null;

  const sourceMatch = SOURCE_RE.exec(text);
  let source = sourceMatch ? aliasToLang(sourceMatch[1]) : null;
  if (source === target) source = null;
  if (!source) {
    for (const m of text.matchAll(PLAIN_MENTION_RE)) {
      const lang = aliasToLang(m[1]);
      if (!lang || lang === target) continue;
      if (lang === "go" && m[1].toLowerCase() === "go" && m[1] !== "Go") continue; // bare lowercase "go" is a verb
      source = lang;
      break;
    }
  }
  if (!source || source === target) return null;
  return { source, target };
}

// --- public-surface extraction -----------------------------------------------------------------------------------
// Line-anchored, conventional forms only. Java methods start lowercase by convention, which is also what
// excludes constructors (they carry the class's uppercase name). Go exports are capitalised by the language.

const EXTRACTORS = {
  java(text) {
    const out = [];
    const type = /^[\t ]*(?:@[\w.]+(?:\([^)]*\))?[\t ]+)*public[\t ]+(?:final[\t ]+|abstract[\t ]+|static[\t ]+|sealed[\t ]+)*(?:class|interface|enum|record)[\t ]+([A-Za-z_$][\w$]*)/gm;
    forEachMatch(text, type, (m) => out.push({ name: m[1], kind: "type" }));
    const method = /^[\t ]*(?:@[\w.]+(?:\([^)]*\))?[\t ]+)*public[\t ]+(?:static[\t ]+|final[\t ]+|synchronized[\t ]+|native[\t ]+|abstract[\t ]+|default[\t ]+)*(?:<[^>\n]{0,120}>[\t ]+)?[\w$][\w$<>\[\],.?\t &]*?[\t ]+([a-z]\w*)[\t ]*\(/gm;
    forEachMatch(text, method, (m) => out.push({ name: m[1], kind: "method" }));
    return out;
  },
  go(text) {
    const out = [];
    forEachMatch(text, /^func[\t ]+(?:\([^)]*\)[\t ]+)?([A-Z]\w*)[\t ]*\(/gm, (m) => out.push({ name: m[1], kind: "func" }));
    forEachMatch(text, /^type[\t ]+([A-Z]\w*)[\t ]/gm, (m) => out.push({ name: m[1], kind: "type" }));
    return out;
  },
  python(text) {
    const out = [];
    forEachMatch(text, /^(?:async[\t ]+)?def[\t ]+([A-Za-z]\w*)[\t ]*\(/gm, (m) => out.push({ name: m[1], kind: "func" }));
    // FEEDBACK (migration benchmark A2 §6): both anchors sat at column 0, so `class Parser:` surfaced as a
    // type and its methods were never seen at all — and since types are informational, NOTHING gated a class-
    // based API. The same treatment the JS extractor got in T1: methods of top-level classes are surface.
    // The block ends at the next column-0 line; only the first indentation level counts, so a nested class's
    // internals stay out (the under-collect bias holds).
    forEachMatch(text, /^class[\t ]+([A-Za-z]\w*)[^\n]*\n?/gm, (m, re) => {
      out.push({ name: m[1], kind: "type" });
      const rest = text.slice(re.lastIndex);
      const endAt = rest.search(/^(?=[^\s])/m);
      const body = endAt === -1 ? rest : rest.slice(0, endAt);
      let methodIndent = null;
      forEachMatch(body, /^([\t ]+)(?:async[\t ]+)?def[\t ]+([A-Za-z]\w*)[\t ]*\(/gm, (mm) => {
        if (methodIndent === null) methodIndent = mm[1];
        if (mm[1] === methodIndent) out.push({ name: mm[2], kind: "method" });
      });
    });
    return out.filter((e) => !e.name.startsWith("_"));
  },
  javascript(text) {
    // FEEDBACK (local T1, live run): this extractor saw only `export class StoreClient` and NOT its methods,
    // so the target index held ONE symbol for an idiomatic class-based port — every correctly ported method
    // read as MISSING, and the model's natural `PORT-MAP: getItem -> StoreClient.getItem` could not resolve
    // either. The run burnt 15+ iterations reverse-engineering the refusal; the per-turn reasoning log showed
    // it verbatim ("Now I understand the engine's mechanism precisely"). Methods of EXPORTED classes are
    // surface; methods of unexported classes stay out — the source-side under-collection bias holds.
    //
    // FEEDBACK (migration benchmark A2 §2): that regex recognised 3 of the 9 real export forms — only ones
    // that DECLARE inline. `export default Parser;`, `export { a, b }`, re-export barrels, and all three
    // CommonJS spellings were invisible. As a target that made the index empty, so the hold's only exit was
    // "declare all 33 skipped" (a rubber stamp) and the map on disk said `"ported": 0` about a port scoring
    // 98.5% on a held-out corpus; as a source, commonmark.js surfaced 1 symbol — a polyfill — while Parser
    // and the four renderers were invisible. Names exported by reference are resolved against their local
    // declaration: a class contributes its methods (same as inline-exported ones), everything else gates as
    // a callable export; a re-export barrel's names gate too (they ARE the package's public API).
    const out = [];
    const seen = new Set();
    const push = (name, kind) => {
      const key = `${name}:${kind}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ name, kind });
      }
    };
    const NOT_METHOD = new Set(["constructor", "if", "for", "while", "switch", "catch", "return", "function", "do", "else", "try", "new"]);
    const classMethods = (openBraceAt) => {
      let i = text.indexOf("{", openBraceAt);
      if (i === -1) return;
      const start = i;
      let depth = 0;
      for (; i < text.length; i += 1) {
        if (text[i] === "{") depth += 1;
        else if (text[i] === "}") {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      const body = text.slice(start, i + 1);
      // QA v3.100 §3: the pattern required `){` with nothing between, so a TypeScript RETURN-TYPE ANNOTATION
      // (`): void {`) made the method invisible — and in a typed codebase that annotation is on nearly every
      // method: parse5's Parser exposed 18 public methods and extracted ONE symbol. Optional TS modifiers,
      // method generics and the `: ReturnType` tail are allowed now; `private`/`protected` are deliberately
      // NOT in the modifier list, so a typed private method stays out of the surface (the under-collect bias).
      forEachMatch(body, /^[\t ]+(?:(?:public|static|override|async)[\t ]+)*(?:\*[\t ]*)?([A-Za-z_$][\w$]*)(?:<[^>\n]{0,80}>)?[\t ]*\([^)]*\)[\t ]*(?::[\t ]*[^{;\n]{1,120}?)?[\t ]*\{/gm, (mm) => {
        const name = mm[1];
        if (!NOT_METHOD.has(name) && !name.startsWith("_")) push(name, "method");
      });
    };
    // A referenced name resolves against its local declaration: `class N` → a type whose methods are surface;
    // anything else (function/const/require/absent) → a callable export. Identifier chars only, `$` escaped.
    const referenced = (name) => {
      const id = name.replace(/\$/g, "\\$");
      const cls = new RegExp(`^[\\t ]*(?:export[\\t ]+(?:default[\\t ]+)?)?class[\\t ]+${id}\\b`, "m");
      const at = text.search(cls);
      if (at >= 0) {
        push(name, "type");
        classMethods(at);
        return;
      }
      push(name, "export");
    };
    // v3.167.0: `export interface` / `export type X =` / `export enum` / `export abstract class` are TYPES —
    // a Java DTO ported to TypeScript lands as an interface, and a type obligation is met by a type. Before
    // this they were invisible, which the port-types hold would have turned into a wall.
    const decl = /^export[\t ]+(?:default[\t ]+)?(?:async[\t ]+)?(?:function[\t ]*\*?[\t ]*([A-Za-z_$][\w$]*)|(?:abstract[\t ]+)?class[\t ]+([A-Za-z_$][\w$]*)|(?:const|let)[\t ]+([A-Za-z_$][\w$]*)[\t ]*=|(?:interface|enum|(?:declare[\t ]+)?type)[\t ]+([A-Za-z_$][\w$]*)(?![\w$])[^=\n]*(?:=|\{|extends|$))/gm;
    forEachMatch(text, decl, (m) => {
      const name = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (name) push(name, m[2] || m[4] ? "type" : "export");
    });
    forEachMatch(text, /^export[\t ]+(?:default[\t ]+)?class[\t ]+[A-Za-z_$][\w$]*[^{\n]*\{/gm, (m) => classMethods(m.index));
    // export default <identifier>; (an inline `export default class/function` is the decl form above)
    forEachMatch(text, /^export[\t ]+default[\t ]+(?!class\b|function\b|async\b|new\b)([A-Za-z_$][\w$]*)[\t ]*;?[\t ]*$/gm, (m) => referenced(m[1]));
    // export { a, b as c, default as D } [from "…"] — the exported spelling is the name after `as`.
    forEachMatch(text, /^export[\t ]*\{([^}]*)\}/gm, (m) => {
      for (const raw of m[1].split(",")) {
        const member = raw.trim();
        if (!member) continue;
        const as = /^([A-Za-z_$][\w$]*)[\t ]+as[\t ]+([A-Za-z_$][\w$]*)$/.exec(member);
        const name = as ? as[2] : /^[A-Za-z_$][\w$]*$/.test(member) ? member : null;
        if (name && name !== "default") referenced(name);
      }
    });
    // CommonJS: exports.x = / module.exports.x =
    forEachMatch(text, /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)[\t ]*=/gm, (m) => referenced(m[1]));
    // CommonJS: module.exports = Parser; — the whole-module export idiom commonmark uses per file (a fifth
    // form beside the report's four: the reference resolves like any other, so a class brings its methods).
    forEachMatch(text, /^module\.exports[\t ]*=[\t ]*([A-Za-z_$][\w$]*)[\t ]*;?[\t ]*$/gm, (m) => referenced(m[1]));
    // CommonJS: module.exports = { a, b: impl, … } — the exported name is the KEY.
    forEachMatch(text, /^module\.exports[\t ]*=[\t ]*\{([^}]*)\}/gm, (m) => {
      for (const raw of m[1].split(",")) {
        const member = raw.trim();
        if (!member) continue;
        const mm = /^(?:['"])?([A-Za-z_$][\w$]*)(?:['"])?[\t ]*(?::[\t ]*([A-Za-z_$][\w$]*))?$/.exec(member);
        if (mm) referenced(mm[1]);
      }
    });
    return out;
  },
  rust(text) {
    const out = [];
    forEachMatch(text, /^[\t ]*pub[\t ]+(?:async[\t ]+)?fn[\t ]+([a-z_]\w*)/gm, (m) => out.push({ name: m[1], kind: "func" }));
    forEachMatch(text, /^[\t ]*pub[\t ]+(?:struct|enum|trait)[\t ]+([A-Za-z_]\w*)/gm, (m) => out.push({ name: m[1], kind: "type" }));
    return out;
  }
};
EXTRACTORS.typescript = EXTRACTORS.javascript;

// The four below close a measured parity gap: every language the intent detector can NAME had to gain an
// extractor, because a detectable target with an empty index turns the coverage hold into a wall — a correct
// port reads as all-missing and every PORT-MAP is rejected against nothing. A parity test now asserts the
// invariant: PORT_LANGUAGES and EXTRACTORS are the same set.
EXTRACTORS.kotlin = function kotlin(text) {
  const out = [];
  forEachMatch(text, /^[\t ]*(?:public[\t ]+)?(?:suspend[\t ]+)?fun[\t ]+(?:<[^>]{0,60}>[\t ]+)?([A-Za-z_][\w]*)[\t ]*\(/gm, (m) => out.push({ name: m[1], kind: "func" }));
  forEachMatch(text, /^[\t ]*(?:public[\t ]+)?(?:data[\t ]+|sealed[\t ]+|open[\t ]+|abstract[\t ]+)*(?:class|interface|object)[\t ]+([A-Za-z_][\w]*)/gm, (m) => out.push({ name: m[1], kind: "type" }));
  // Kotlin is public by default; 'private fun' / 'internal fun' lines never matched above because the modifier
  // sits where 'fun' is anchored — under-collection bias preserved.
  return out;
};
EXTRACTORS.csharp = function csharp(text) {
  const out = [];
  forEachMatch(text, /^[\t ]*public[\t ]+(?:static[\t ]+|async[\t ]+|virtual[\t ]+|override[\t ]+|sealed[\t ]+)*[\w<>\[\],.?]+[\t ]+([A-Za-z_][\w]*)[\t ]*\(/gm, (m) => out.push({ name: m[1], kind: "method" }));
  forEachMatch(text, /^[\t ]*public[\t ]+(?:static[\t ]+|abstract[\t ]+|sealed[\t ]+|partial[\t ]+)*(?:class|interface|struct|record)[\t ]+([A-Za-z_][\w]*)/gm, (m) => out.push({ name: m[1], kind: "type" }));
  return out;
};
EXTRACTORS.ruby = function ruby(text) {
  const out = [];
  forEachMatch(text, /^[\t ]*def[\t ]+(?:self\.)?([a-z_][\w]*[?!]?)/gm, (m) => out.push({ name: m[1].replace(/[?!]$/, ""), kind: "func" }));
  forEachMatch(text, /^[\t ]*(?:class|module)[\t ]+([A-Z][\w]*)/gm, (m) => out.push({ name: m[1], kind: "type" }));
  return out.filter((e) => !e.name.startsWith("_"));
};
EXTRACTORS.php = function php(text) {
  const out = [];
  forEachMatch(text, /^[\t ]*(?:public[\t ]+)?(?:static[\t ]+)?function[\t ]+([A-Za-z_][\w]*)[\t ]*\(/gm, (m) => out.push({ name: m[1], kind: "func" }));
  forEachMatch(text, /^[\t ]*(?:final[\t ]+|abstract[\t ]+)*(?:class|interface|trait)[\t ]+([A-Za-z_][\w]*)/gm, (m) => out.push({ name: m[1], kind: "type" }));
  // 'private function' / 'protected function' never match — the modifier occupies the 'function' anchor.
  return out.filter((e) => !e.name.startsWith("_")); // drops __construct and friends with it
};

/** Does this language have a surface extractor? The hold must go SILENT for one that does not. */
export function hasExtractor(lang) {
  return typeof EXTRACTORS[lang] === "function";
}

/** The public symbols of one source text, or [] when the language has no extractor (silence, not guesses). */
export function publicSurface(text, lang) {
  const extract = EXTRACTORS[lang];
  if (!extract) return [];
  const seen = new Set();
  const out = [];
  for (const entry of extract(String(text ?? ""))) {
    if (seen.has(entry.name)) continue; // overloads collapse by name — the team-lead review accepts that
    seen.add(entry.name);
    out.push(entry);
  }
  return out;
}

/** Does this path carry the given language? */
export function isLanguageFile(relPath, lang) {
  const exts = PORT_LANGUAGES[lang]?.exts ?? [];
  const p = String(relPath ?? "").toLowerCase();
  return exts.some((e) => p.endsWith(e));
}

const TEST_DIR_RE = /(^|[\\/])(?:tests?|it|integration|integration-tests?|e2e|spec|__tests__)([\\/]|$)/i;

// Build output and tool state a source walk must never descend into. `target` is Maven's and Cargo's output
// directory and holds GENERATED sources — reading it would inflate the surface with symbols nobody wrote — and
// it was missing from the shared set; the rest are editor/tool state that no port has business reading.
const WALK_SKIP_DIRS = new Set([...IGNORE_DIRS, "target", "bin", "obj", ".idea", ".codegraph", ".cursor", ".gradle", ".mvn"]);

/**
 * Files of `lang` under `workspaceRoot`, by walking the tree. Bounded, and the same exclusions as the git list.
 * `includeTests` (v3.155.0) keeps the test trees and test files in — the test-parity layer needs exactly what
 * the surface excludes.
 */
export function walkLanguageFiles(workspaceRoot, lang, { maxFiles = 300, readdirImpl = fs.readdirSync, includeTests = false } = {}) {
  const out = [];
  const stack = [""];
  while (stack.length > 0 && out.length < maxFiles) {
    const rel = stack.pop();
    let entries;
    try {
      entries = readdirImpl(rel ? path.join(workspaceRoot, rel) : workspaceRoot, { withFileTypes: true });
    } catch {
      continue; // unreadable directory — it simply contributes nothing
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (WALK_SKIP_DIRS.has(entry.name) || (!includeTests && TEST_DIR_RE.test(entry.name))) continue;
        stack.push(childRel);
        continue;
      }
      if (!entry.isFile() || !isLanguageFile(childRel, lang)) continue;
      if (!includeTests && (looksLikeTestFile(childRel) || TEST_DIR_RE.test(childRel))) continue;
      out.push(childRel);
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

// --- test cases: the source's tests are part of its surface ------------------------------------------------------
// v3.155.0 (docs/completeness-proposal.md, L4). The field brief said «покрыв тестами», the run's tests were the
// model's choice, and nothing counted the source's. A source test case is an obligation like an operation:
// met by a target test whose name carries the same tokens (`testGetUuid` / `TestGetUuid` / `test_get_uuid`),
// declared by `PORT-SKIP: <testName> — reason`, open otherwise. Names are unstable across languages in a way
// operation names are not — Go table-driven tests, JS sentence names — so the HOLD fires only on the loud case
// (the source has tests, the target has none at all) and the ledger reports the rest as a fraction.
//
// Extractors read the conventional forms only (under-collect): a `@Test` on the lines above a `void name(`, a
// `func TestX(`, a `def test_x(`, an `it("…")`. A language without one yields nothing, and nothing is silence.
const LANG_TEST_FILE_RE = Object.freeze({
  go: /_test\.go$/i,
  java: /(?:Test|Tests|IT|TestCase)\.java$|(?:^|[\\/])Test\w*\.java$/,
  kotlin: /(?:Test|Tests|Spec)\.kt$/,
  python: /(?:^|[\\/])test_[^\\/]+\.py$|_test\.py$/i,
  javascript: /\.(?:test|spec)\.[cm]?jsx?$/i,
  typescript: /\.(?:test|spec)\.[cm]?tsx?$/i,
  rust: /\.rs$/, // in-file `#[cfg(test)]` modules: every file is a candidate, and the extractor decides
  csharp: /Tests?\.cs$/,
  ruby: /_(?:spec|test)\.rb$/,
  php: /Test\.php$/
});

/** Does this path carry `lang` AND look like a test file for it? */
export function isTestPath(relPath, lang) {
  const p = String(relPath ?? "");
  if (!isLanguageFile(p, lang)) return false;
  return looksLikeTestFile(p) || TEST_DIR_RE.test(p) || (LANG_TEST_FILE_RE[lang]?.test(p) ?? false);
}

/** Test files of `lang`, bounded — git first, the walk as the floor, the same way the surface is listed. */
export function listLanguageTestFiles(workspaceRoot, lang, { run = spawnSync, maxFiles = 300, walkImpl = walkLanguageFiles } = {}) {
  if (!workspaceRoot) return [];
  let result;
  try {
    if (run !== spawnSync || mayDiscoverGit(workspaceRoot)) result = run("git", ["ls-files"], { cwd: workspaceRoot, encoding: "utf8", timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
  } catch {
    result = null;
  }
  const out = [];
  if (result?.status === 0 && typeof result.stdout === "string") {
    for (const line of result.stdout.split("\n")) {
      const rel = line.trim();
      if (!rel || !isTestPath(rel, lang)) continue;
      out.push(rel);
      if (out.length >= maxFiles) break;
    }
  }
  if (out.length > 0) return out;
  return walkImpl(workspaceRoot, lang, { maxFiles, includeTests: true }).filter((rel) => isTestPath(rel, lang));
}

const STRING_NAME = String.raw`(['"\x60])((?:\\.|(?!\1)[^\\\n])*)\1`;
// An annotation and its method may share a line (`@Test fun plain()`, `@Test public void x()`) or sit up to
// three lines apart (`@Test`, `@DisplayName("…")`, then the signature): the line group is lazy from ZERO.
const TEST_CASE_EXTRACTORS = Object.freeze({
  java: [{ re: /@(?:Test|ParameterizedTest|RepeatedTest)\b(?:[^\n]*\n){0,3}?[^\n]*?\bvoid\s+(\w+)\s*\(/g, pick: (m) => m[1] }],
  kotlin: [{ re: /@(?:Test|ParameterizedTest|RepeatedTest)\b(?:[^\n]*\n){0,3}?[^\n]*?\bfun\s+(?:`([^`\n]+)`|(\w+))\s*\(/g, pick: (m) => m[1] ?? m[2] }],
  python: [{ re: /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/gm, pick: (m) => m[1] }],
  go: [
    { re: /^func\s+(Test\w+)\s*\(/gm, pick: (m) => m[1] },
    { re: new RegExp(String.raw`\bt\.Run\(\s*${STRING_NAME}`, "g"), pick: (m) => m[2] }
  ],
  javascript: [{ re: new RegExp(String.raw`^\s*(?:it|test)(?:\.(?:only|skip|concurrent))?\s*\(\s*${STRING_NAME}`, "gm"), pick: (m) => m[2] }],
  typescript: [{ re: new RegExp(String.raw`^\s*(?:it|test)(?:\.(?:only|skip|concurrent))?\s*\(\s*${STRING_NAME}`, "gm"), pick: (m) => m[2] }],
  rust: [{ re: /#\[(?:tokio::)?test(?:\([^)]*\))?\](?:[^\n]*\n){0,2}?[^\n]*?\bfn\s+(\w+)\s*\(/g, pick: (m) => m[1] }],
  csharp: [{ re: /\[(?:Fact|Theory|Test|TestMethod|TestCase[^\]]*)\](?:[^\n]*\n){0,2}?[^\n]*?\b(?:void|Task(?:<[^>]*>)?)\s+(\w+)\s*\(/g, pick: (m) => m[1] }],
  ruby: [
    { re: new RegExp(String.raw`^\s*(?:it|test|specify)\s*\(?\s*${STRING_NAME}`, "gm"), pick: (m) => m[2] },
    { re: /^\s*def\s+(test_\w+)/gm, pick: (m) => m[1] }
  ],
  php: [{ re: /\bfunction\s+(test\w+)\s*\(/g, pick: (m) => m[1] }]
});

/** The test case names of one text, in order, de-duplicated; [] for a language with no extractor. */
export function testCases(text, lang) {
  const rules = TEST_CASE_EXTRACTORS[lang];
  if (!rules) return [];
  const out = [];
  const seen = new Set();
  for (const { re, pick } of rules) {
    forEachMatch(String(text ?? ""), re, (m) => {
      const name = String(pick(m) ?? "").trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      out.push(name);
    });
  }
  return out;
}

// v3.168.0 (field, the ECM port's second campaign): v3.167.0 held a source test with no counterpart BY NAME, and
// run 1 satisfied it in four edit_file calls — `TestUploadDownloadDelete` renamed to
// `TestShouldUploadThenDownloadAndFinallyDeleteFile`, and three more. `tests 6/6`, and no evidence about what
// the tests exercise. A counterpart is judged by what it CALLS: the operations the source test exercises must
// have their counterparts called in the target test's body. The body is the text from a case's declaration to
// the next case's; the calls are the identifiers before a `(` — noise is harmless, because parity intersects
// them with the operation names of the map.
const CALL_RE = /\b([A-Za-z_][\w]*)\s*\(/g;

/** The test cases of one text WITH their bodies and calls: `[{ name, calls: Set(lowercase) }]`. */
export function testCaseBodies(text, lang) {
  const rules = TEST_CASE_EXTRACTORS[lang];
  const src = String(text ?? "");
  if (!rules) return [];
  const found = [];
  const seen = new Set();
  for (const { re, pick } of rules) {
    forEachMatch(src, re, (m) => {
      const name = String(pick(m) ?? "").trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      found.push({ name, at: m.index });
    });
  }
  found.sort((a, b) => a.at - b.at);
  return found.map((f, i) => {
    const body = src.slice(f.at, i + 1 < found.length ? found[i + 1].at : src.length);
    const calls = new Set();
    forEachMatch(body, CALL_RE, (m) => calls.add(m[1].toLowerCase()));
    calls.delete(f.name.toLowerCase());
    return { name: f.name, calls };
  });
}

/** Test cases across files: `[{ name, file, calls }]`, first file wins per name. */
export function collectTestCases(workspaceRoot, lang, files) {
  const out = [];
  const seen = new Set();
  for (const rel of files ?? []) {
    let text;
    try {
      const abs = path.join(workspaceRoot, rel);
      if (fs.statSync(abs).size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    for (const { name, calls } of testCaseBodies(text, lang)) {
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ name, file: rel, calls });
    }
  }
  return out;
}

// `test`/`should`/`it` carry no identity: `testGetUuid`, `TestGetUuid`, `should get uuid` and `it("gets uuid")`
// are one case. Dropped from BOTH sides before the token match. And a sentence-named test conjugates where a
// camel-cased one does not — `returns null` against `ReturnNull` — so a trailing `s` on a token of four or
// more letters is dropped too, on both sides alike (`gets`/`get`, `returns`/`return`; `class` keeps its `ss`).
// Test names only: operations keep `symbolTokens` exact, where a plural can be identity (`items` vs `item`).
const TEST_NOISE = new Set(["test", "tests", "should", "it"]);
const testKey = (name) =>
  symbolTokens(name)
    .filter((t) => !TEST_NOISE.has(t))
    .map((t) => (t.length >= 4 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t))
    .join(",");

/**
 * Source test cases against the target's: `{ entries: [{ name, file, status, target?, via?, reason?, note? }],
 * total, met, declared, open, targetTotal }`. Declarations reuse PORT-MAP / PORT-SKIP by test name.
 *
 * v3.168.0: with `reconciled` (the migration map) a counterpart — matched by name or named by a PORT-MAP — is
 * judged by what it EXERCISES: the operations the source test calls must have their ported counterparts
 * called in the target test's body. A test that carries the name and calls none of them is `open` with the
 * note "a rename, not a port". A source test that calls no operation of the map is judged by name alone.
 */
export function testParity(sourceTests, targetTests, declarations = { skips: new Map(), maps: new Map() }, { reconciled = null } = {}) {
  const byKey = new Map();
  const byFlat = new Map();
  const targetByName = new Map();
  for (const t of targetTests ?? []) {
    if (!byFlat.has(flatKey(t.name))) byFlat.set(flatKey(t.name), t.name);
    const k = testKey(t.name);
    if (k && !byKey.has(k)) byKey.set(k, t.name);
    if (!targetByName.has(t.name)) targetByName.set(t.name, t);
  }
  const lookup = (name) => byFlat.get(flatKey(name)) ?? (testKey(name) ? byKey.get(testKey(name)) : null) ?? null;
  // operation (lowercase) -> its ported target (lowercase), from the map; skipped operations owe no call.
  const portedTarget = new Map();
  for (const e of reconciled?.entries ?? []) {
    if (e.kind === "type" || e.status !== "ported" || !e.target) continue;
    portedTarget.set(String(e.name).toLowerCase(), String(e.target).toLowerCase());
  }
  // What a counterpart owes: `{ ok, exercised: [op -> Target], missing: [...] }` — or null when nothing is owed.
  const exercises = (source, targetName) => {
    if (!portedTarget.size || !(source.calls instanceof Set) || source.calls.size === 0) return null;
    const owed = [];
    for (const call of source.calls) {
      const t = portedTarget.get(call);
      if (t) owed.push({ op: call, target: t });
    }
    if (owed.length === 0) return null;
    const target = targetByName.get(targetName);
    const targetCalls = target?.calls instanceof Set ? target.calls : null;
    if (!targetCalls) return null; // the target's calls were not read — abstain
    const called = owed.filter((o) => targetCalls.has(o.target));
    return { ok: called.length > 0, owed, called };
  };
  const renameNote = (targetName, ex) =>
    `${targetName} carries the name and calls none of the operations the source test exercises (${ex.owed.slice(0, 5).map((o) => `${o.op} → ${o.target}`).join(", ")}${ex.owed.length > 5 ? ", …" : ""}) — a rename, not a port`;
  const entries = [];
  for (const s of sourceTests ?? []) {
    const lower = String(s.name).toLowerCase();
    const mapped = declarations.maps.get(lower);
    if (mapped) {
      const real = lookup(mapped);
      if (!real) {
        entries.push({ name: s.name, file: s.file, status: "open", note: `PORT-MAP names \`${mapped}\`, which is not a test in the target` });
        continue;
      }
      const ex = exercises(s, real);
      if (ex && !ex.ok) entries.push({ name: s.name, file: s.file, status: "open", target: real, via: "PORT-MAP", note: `PORT-MAP names ${renameNote(real, ex)}` });
      else entries.push({ name: s.name, file: s.file, status: "declared", target: real, via: "PORT-MAP", ...(ex ? { evidence: `calls ${ex.called.map((o) => o.target).join(", ")}` } : {}) });
      continue;
    }
    const found = lookup(s.name);
    if (found) {
      const ex = exercises(s, found);
      if (ex && !ex.ok) entries.push({ name: s.name, file: s.file, status: "open", target: found, note: renameNote(found, ex) });
      else entries.push({ name: s.name, file: s.file, status: "met", target: found, ...(ex ? { evidence: `calls ${ex.called.map((o) => o.target).join(", ")}` } : {}) });
      continue;
    }
    if (declarations.skips.has(lower)) {
      entries.push({ name: s.name, file: s.file, status: "declared", via: "PORT-SKIP", reason: declarations.skips.get(lower) });
      continue;
    }
    entries.push({ name: s.name, file: s.file, status: "open" });
  }
  const count = (st) => entries.filter((e) => e.status === st).length;
  return { entries, total: entries.length, met: count("met"), declared: count("declared"), open: count("open"), targetTotal: (targetTests ?? []).length };
}

/**
 * Files of `lang` in the workspace, bounded. Test trees are excluded — porting them is not required.
 *
 * FEEDBACK (field, ECM Java→Go): this returned NOTHING on a tree holding 27 Java files, and it takes the whole
 * port apparatus down with it — the coverage hold, the block plan and the scaled iteration budget all rest on
 * this one list. The run said so honestly ("could not derive a java surface — the coverage hold is OFF"), then
 * proceeded with no source-as-oracle discipline at all, and the reviewer found in the artifact exactly what the
 * hold exists to refuse. The same workspace had yielded 140 symbols across 27 files a day earlier.
 *
 * The cause was the single point of failure: `git ls-files` lists TRACKED files, so an untracked tree — or one
 * that is not a repository at all — reads as "no source". Measured both ways on real directories before this
 * was written. And the brief's own pointer does not save it: `extractReferencedPaths` requires a file EXTENSION
 * by design ("a bare directory is intentionally NOT matched"), so `Source: src/main/java/com/example/app`
 * contributes zero paths — deliberately, and correctly for the anchor check that owns it.
 *
 * Git stays FIRST: it is deterministic, it honours .gitignore, and on a tracked tree it is the right answer.
 * The walk is the floor under it, never a replacement — it runs only when git found nothing.
 */
export function listLanguageFiles(workspaceRoot, lang, { run = spawnSync, maxFiles = 300, walkImpl = walkLanguageFiles } = {}) {
  if (!workspaceRoot) return [];
  let result;
  try {
    if (run !== spawnSync || mayDiscoverGit(workspaceRoot)) result = run("git", ["ls-files"], { cwd: workspaceRoot, encoding: "utf8", timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
  } catch {
    result = null;
  }
  const out = [];
  if (result?.status === 0 && typeof result.stdout === "string") {
    for (const line of result.stdout.split("\n")) {
      const rel = line.trim();
      if (!rel || !isLanguageFile(rel, lang)) continue;
      if (looksLikeTestFile(rel) || TEST_DIR_RE.test(rel)) continue;
      out.push(rel);
      if (out.length >= maxFiles) break;
    }
  }
  if (out.length > 0) return out;
  return walkImpl(workspaceRoot, lang, { maxFiles });
}

/**
 * v3.143.0 — how much of the on-disk tree the listed surface files cover. The harness measured the two ways the
 * list above is silently smaller than the tree: git found DISPROPORTIONATELY few (1 tracked of 27 → the hold saw
 * 4% of the symbols) and the cap (300 of 350 → 86%, and a fixed 300 of whatever is there). Neither is a crash;
 * both passed as complete. A bounded walk — readdir only, no file reads — counted beside the list is what turns
 * an absent measurement into a stated one. Git keeps the surface; this only says what it left out.
 */
export function surfaceCoverage(workspaceRoot, lang, listed, { maxFiles = 300, walkImpl = walkLanguageFiles } = {}) {
  const n = Array.isArray(listed) ? listed.length : 0;
  let onDisk = n;
  try {
    onDisk = Math.max(n, walkImpl(workspaceRoot, lang, { maxFiles: Math.max(maxFiles * 10, n + 1) }).length);
  } catch {
    onDisk = n;
  }
  return { listed: n, onDisk, capped: n >= maxFiles, ratio: onDisk > 0 ? Math.min(1, n / onDisk) : 1 };
}

/** The line an operator reads when the surface is smaller than the tree, or null when it is not. */
export function surfaceCoverageNote(lang, coverage) {
  if (!coverage || !(coverage.onDisk > coverage.listed)) return null;
  const pct = Math.round(coverage.ratio * 100);
  if (coverage.capped) {
    return `Port mode: the ${lang} surface is capped at ${coverage.listed} files (${coverage.onDisk} on disk) — the coverage hold covers ${pct}% of the tree.`;
  }
  return (
    `Port mode: ${coverage.onDisk} ${lang} files on disk, ${coverage.listed} tracked — the coverage hold is armed ` +
    `against the tracked file(s) only (${pct}% of the tree; git is the surface — track the rest to widen it).`
  );
}

const MAX_FILE_BYTES = 512 * 1024;
const MAX_SURFACE_SYMBOLS = 500;

/**
 * The source surface the hold anchors on: `{ entries: [{ name, kind, file }], files, tooLarge }`.
 * `tooLarge` means the tree exceeds what a coverage hold can honestly judge — the caller goes silent.
 */
export function deriveSourceSurface(workspaceRoot, sourceLang, { run, referencedFiles = [] } = {}) {
  // Validated against the field artifacts: the WHOLE Java tree yields 133 symbols of which 70 have no Go
  // counterpart in the tree the reviewer ACCEPTED — config classes, Spring plumbing, the domain-client classes
  // a Go port legitimately collapses. The reviewer judged coverage of the FACADE the brief named. So when the
  // brief references source files (the 3.84.0 path extraction), they ARE the scope; the whole tree is the
  // fallback for briefs that name none.
  const referenced = referencedFiles.filter((f) => isLanguageFile(f, sourceLang));
  const files = referenced.length > 0 ? referenced : listLanguageFiles(workspaceRoot, sourceLang, run ? { run } : {});
  const entries = [];
  const seen = new Set();
  for (const rel of files) {
    let text;
    try {
      const abs = path.join(workspaceRoot, rel);
      if (fs.statSync(abs).size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    for (const sym of publicSurface(text, sourceLang)) {
      if (seen.has(sym.name)) continue; // one row per name across the tree, first file wins
      seen.add(sym.name);
      entries.push({ ...sym, file: rel });
      if (entries.length > MAX_SURFACE_SYMBOLS) return { entries: [], files: files.length, tooLarge: true };
    }
  }
  return { entries, files: files.length, tooLarge: false };
}

// --- type SHAPE: what a type CONTAINS, not just that it exists ---------------------------------------------------
// FEEDBACK (reviewer, ECM Java→Go port): "FileInfoDTO, ZipFileInfoDTO, ZipEntryInfoDTO — empty structs. After
// upload you cannot read the uuid." The coverage hold could not see that, twice over. `matchTargetSymbol`
// matches by NAME, so `type FileInfoDTO struct{}` is as good a counterpart as a populated one; and types are
// excluded from the hold entirely, because a port renames them wholesale and a missing type name is not
// evidence of anything.
//
// Neither exclusion covers this case: the counterpart EXISTS, the name is right, and it carries nothing. That
// is decidable without interpreting a line of logic — a struct with no fields cannot hold the data its source
// held — so it is the one content property worth reading, and the only one this file claims.
//
// Read for java and go only. Elsewhere the map comes back empty and every check downstream abstains, which is
// the same under-collection bias the rest of this module carries: a missed shape is a quieter hold.

/** The text between a declaration's braces, or null when there are none (an alias, an interface-less decl). */
function braceBody(text, from) {
  const start = text.indexOf("{", from);
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return null; // unbalanced — undecidable, and undecidable is not a finding
}

const stripBlockComments = (s) => String(s ?? "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[\t ]*\/\/[^\n]*$/gm, "");

// A FIELD, not a method: the declaration ends at `;` with no parameter list, so `public void run() {` cannot
// match. A constant (`public static final String X = "a";`) counts — it is state the type carries.
const JAVA_FIELD_RE =
  /^[\t ]*(?:@[\w.]+(?:\([^)]*\))?[\t ]*)*(?:public|private|protected)[\t ]+(?:static[\t ]+|final[\t ]+|transient[\t ]+|volatile[\t ]+)*[\w$<>[\],.?][\w$<>[\],.?\t ]*?[\t ]+([A-Za-z_$][\w$]*)[\t ]*(?:=[^;\n]*)?;/gm;
const JAVA_TYPE_RE =
  /^[\t ]*(?:@[\w.]+(?:\([^)]*\))?[\t ]+)*(?:public[\t ]+)?(?:final[\t ]+|abstract[\t ]+|static[\t ]+|sealed[\t ]+)*(?:class|interface|enum|record)[\t ]+([A-Za-z_$][\w$]*)([^\n{]*)/gm;
// `Name Type`, or a comma-separated group of names before one type. An embedded field (a bare `sync.Mutex`)
// does not match, which only ever lowers a count — never invents one.
const GO_FIELD_RE = /^[\t ]*(?:[A-Za-z_]\w*[\t ]*,[\t ]*)*[A-Za-z_]\w*[\t ]+[^\n]+$/gm;
const GO_STRUCT_RE = /^type[\t ]+([A-Za-z_]\w*)[\t ]+struct\b/gm;

/**
 * `Map(typeName -> { fields, names, empty })` for one text. `empty` means the body carries no non-comment
 * content at all — the property the hollow check rests on; `fields` is the count the SOURCE side is judged by;
 * `names` (v3.155.0) are the field names, the unit the THIN check compares one by one.
 */
export function typeShapes(text, lang) {
  const out = new Map();
  const src = String(text ?? "");
  if (lang === "java") {
    forEachMatch(src, JAVA_TYPE_RE, (m) => {
      // The header pattern stops before `{`, so the end of the match is where the body begins looking.
      const body = braceBody(src, m.index + m[0].length);
      if (body == null) return;
      const clean = stripBlockComments(body);
      // A record carries its state in the header parens: `record FileInfoDTO(String uuid, UUID id)`. The name
      // is the last word of each component, whatever annotations and generics precede it.
      const header = String(m[2] ?? "");
      const params = /\(([^)]*)\)/.exec(header)?.[1]?.trim() ?? "";
      const recordNames = params
        ? params.split(",").map((p) => p.trim().split(/\s+/).pop()).filter((n) => n && /^[A-Za-z_$][\w$]*$/.test(n))
        : [];
      const declared = [...captureSet(clean, JAVA_FIELD_RE)];
      const names = [...new Set([...recordNames, ...declared])];
      out.set(m[1], { fields: names.length, names, empty: clean.trim() === "" && recordNames.length === 0 });
    });
    return out;
  }
  if (lang === "go") {
    forEachMatch(src, GO_STRUCT_RE, (m) => {
      const body = braceBody(src, m.index + m[0].length);
      if (body == null) return;
      const clean = stripBlockComments(body);
      // A Go field line IS the unit: `Name Type`, or `A, B Type` — the names are the comma-joined identifiers
      // before the type, which is the first token that does not end in a comma.
      const names = [];
      forEachMatch(clean, GO_FIELD_RE, (f) => {
        const toks = f[0].trim().split(/\s+/);
        for (let i = 0; i < toks.length; i += 1) {
          for (const id of toks[i].split(",").map((s) => s.trim())) {
            if (/^[A-Za-z_]\w*$/.test(id) && !names.includes(id)) names.push(id);
          }
          if (!toks[i].endsWith(",")) break;
        }
      });
      out.set(m[1], { fields: countMatches(clean, [GO_FIELD_RE]), names, empty: clean.trim() === "" });
    });
    return out;
  }
  return out;
}

// --- field parity: a counterpart that carries SOME of the source's state ---------------------------------------------
// v3.155.0 (docs/completeness-proposal.md, L2). The hollow check judged one depth under the name: an EMPTY
// counterpart. Finding 3 of the survey says an oracle gets built to one level below where it looks, and the
// level below "not empty" is "three of twelve fields". So the fields are compared by NAME, one by one — the
// same token match that pairs `streamingGetListZip` with `GetListZipStream` pairs `fileName` with `FileName`
// and `uuid` with `UUID` — and a matched type keeping under half of the source's fields is THIN. Declarations
// keep their shape with a dotted name: `PORT-SKIP: FileInfoDTO.legacyFlag — reason`, `PORT-MAP: FileInfoDTO.uuid
// -> FileInfo.ID`. Under-collect bias as everywhere here: a type with one field is hollow or complete, never
// thin, and a language without a shape reader abstains.
export const THIN_FIELD_RATIO = 0.5;

/**
 * Per matched type, every source field judged: `{ pairs: [{ name, target, file, fields: [{ name, status, target?,
 * reason? }] }], thin: [{ name, target, file, sourceFields, closed, missing: [names] }] }`. Only types the
 * reconciliation matched (`ported`, not hollow) are judged; hollow ones belong to the hollow hold.
 */
export function fieldParity(reconciled, sourceShapes, targetShapes, declarations = { skips: new Map(), maps: new Map() }) {
  const pairs = [];
  const thin = [];
  if (!sourceShapes || !targetShapes) return { pairs, thin };
  for (const e of reconciled?.entries ?? []) {
    if (e.kind !== "type" || e.status !== "ported" || e.hollow || !e.target) continue;
    const src = sourceShapes.get(e.name);
    const tgt = targetShapes.get(e.target);
    if (!src || !tgt || !Array.isArray(src.names) || !Array.isArray(tgt.names) || src.names.length === 0) continue;
    const targetKeys = new Map(tgt.names.map((n) => [tokenKey(n), n]));
    const targetFlat = new Map(tgt.names.map((n) => [flatKey(n), n]));
    const fields = [];
    for (const name of src.names) {
      const dotted = `${e.name}.${name}`.toLowerCase();
      const mapped = declarations.maps.get(dotted);
      if (mapped) {
        const leaf = mapped.includes(".") ? mapped.split(".").pop() : mapped;
        const real = targetFlat.get(flatKey(leaf)) ?? targetKeys.get(tokenKey(leaf)) ?? null;
        fields.push(real ? { name, status: "declared", target: real, via: "PORT-MAP" } : { name, status: "open", note: `PORT-MAP names \`${mapped}\`, which is not a field of ${e.target}` });
        continue;
      }
      const found = targetFlat.get(flatKey(name)) ?? targetKeys.get(tokenKey(name)) ?? null;
      if (found) {
        fields.push({ name, status: "met", target: found });
        continue;
      }
      if (declarations.skips.has(dotted)) {
        fields.push({ name, status: "declared", via: "PORT-SKIP", reason: declarations.skips.get(dotted) });
        continue;
      }
      fields.push({ name, status: "open" });
    }
    pairs.push({ name: e.name, target: e.target, file: e.file, fields });
    const closed = fields.filter((f) => f.status !== "open").length;
    if (src.names.length >= 2 && closed / src.names.length < THIN_FIELD_RATIO) {
      thin.push({ name: e.name, target: e.target, file: e.file, sourceFields: src.names.length, closed, missing: fields.filter((f) => f.status === "open").map((f) => f.name) });
    }
  }
  return { pairs, thin };
}

/** Merge the shapes of many texts — first declaration of a name wins, as everywhere else here. */
export function mergeTypeShapes(texts, lang) {
  const out = new Map();
  for (const text of texts ?? []) {
    for (const [name, shape] of typeShapes(text, lang)) if (!out.has(name)) out.set(name, shape);
  }
  return out;
}

// --- symbol matching ---------------------------------------------------------------------------------------------
// A port renames: Java `streamingGetListZip` became Go `GetListZipStream` in the field, and the reviewer
// accepted it. Order-insensitive token matching absorbs that mechanically; true renames go through PORT-MAP.

const NOISE_TOKENS = new Set(["dto", "impl"]);

/** camelCase/snake_case split, lowercased, `ing` stemmed on long tokens, noise dropped, sorted. */
export function symbolTokens(name) {
  const parts = String(name ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/) // no letter→digit split: it would tear `v1` into `v`+`1`, past the version filter
    .map((t) => t.toLowerCase())
    .filter(Boolean)
    .map((t) => (t.length >= 6 && t.endsWith("ing") ? t.slice(0, -3) : t))
    // `v1`/`v2` are API-plumbing, not identity: the field port renamed `deleteFolder` to `DeleteFolderV1` and
    // `getFileInfos` to `GetFileInfosV1`. Dropping them can merge two source ops that differ only in version —
    // an under-blocking bias, accepted and stated.
    .filter((t) => !NOISE_TOKENS.has(t) && !/^v\d+$/.test(t));
  return parts.sort();
}

const flatKey = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const tokenKey = (name) => symbolTokens(name).join(",");

// v3.151.0 (field, ECM port run 3): the model added `compat_aliases.go` — one-line wrappers carrying the Java
// names — so that the coverage check resolved them by name, and the map then recorded `revoke -> Revoke` while
// the README said `revoke -> RevokeFolderPermission`. The alias is a legitimate shim; a map that calls it the
// port is not. A target whose whole body is `return X(...)` delegates to X, and the entry says so. Go only,
// where the field found it; other languages record nothing (under-collect bias, never a false claim).
const GO_DELEGATION_RE = /^func[\t ]+(?:\([^)]*\)[\t ]+)?([A-Z]\w*)[\t ]*\([^)]*\)[^{\n]*\{[\t ]*\n?[\t ]*return[\t ]+(?:\w+\.)?([A-Z]\w*)[\t ]*\(/gm;
export function delegationsIn(text, lang) {
  const out = [];
  if (lang !== "go") return out;
  forEachMatch(String(text ?? ""), GO_DELEGATION_RE, (m) => {
    if (m[1] !== m[2]) out.push([m[1], m[2]]);
  });
  return out;
}

/** Index of a target tree's symbols, matchable two ways: exact-normalized and token-set. */
export function buildTargetIndex(texts, targetLang) {
  const flat = new Map();
  const tokens = new Map();
  const delegations = new Map();
  // v3.167.0: the KIND of each target symbol, because a type obligation is met by a type — `FolderDTO` token-
  // matches a function `Folder` as readily as a struct `Folder`, and the function is not a typed counterpart.
  const kinds = new Map();
  for (const text of texts) {
    for (const sym of publicSurface(text, targetLang)) {
      if (!flat.has(flatKey(sym.name))) flat.set(flatKey(sym.name), sym.name);
      if (!tokens.has(tokenKey(sym.name))) tokens.set(tokenKey(sym.name), sym.name);
      if (!kinds.has(sym.name)) kinds.set(sym.name, sym.kind);
    }
    for (const [alias, callee] of delegationsIn(text, targetLang)) {
      if (!delegations.has(alias)) delegations.set(alias, callee);
    }
  }
  // Shapes ride along because the hollow check needs the counterpart's CONTENT, and this is already the one
  // pass over every target text.
  return { flat, tokens, size: flat.size, shapes: mergeTypeShapes(texts, targetLang), delegations, kinds };
}

/** The target TYPE a source type matches, or null — a function carrying the name is not a typed counterpart. */
export function matchTargetType(sourceName, index) {
  const isType = (name) => name && (index.kinds ? index.kinds.get(name) === "type" : true);
  const exact = index.flat.get(flatKey(sourceName));
  if (isType(exact)) return exact;
  const byTokens = index.tokens.get(tokenKey(sourceName));
  return isType(byTokens) ? byTokens : null;
}

/** The target symbol a source symbol matches, or null. */
export function matchTargetSymbol(sourceName, index) {
  return index.flat.get(flatKey(sourceName)) ?? index.tokens.get(tokenKey(sourceName)) ?? null;
}

// --- the model's two declarations --------------------------------------------------------------------------------
// The structural-slot pattern (FEEDBACK BM2 precedent: EXISTING-CHECK). Prose is unreliable; a named line is
// parseable, and PORT-MAP is VERIFIED against the target index rather than trusted.

// A name is a symbol (`getItem`, `FileInfoDTO.uuid`, `testGetUuid`) or, since v3.158.0, a QUOTED contract
// literal — `PORT-SKIP: "/v1/legacy" — reason`, `PORT-MAP: "/v1/items" -> "/v2/items"` — because a path, a
// header or a wire field name carries characters a symbol never does. v3.169.0 (L7): an operation's OWN wire
// literal is the dotted-quoted form — `PORT-SKIP: updateFile."archive" — reason`, `PORT-MAP:
// getListZip."/files/list" -> "/files/zip"` — keyed as `updatefile."archive"`, the quotes kept so it never
// collides with a symbol.
const DECL_NAME = String.raw`(?:([\w$]+\."[^"\n]+")|"([^"\n]+)"|([\w$.]+))`;
const PORT_SKIP_RE = new RegExp(String.raw`^[\t >*-]*PORT-SKIP\s*:\s*${DECL_NAME}\s*(?:[—–-]+\s*(.+?))?\s*$`, "gim");
const PORT_MAP_RE = new RegExp(String.raw`^[\t >*-]*PORT-MAP\s*:\s*${DECL_NAME}\s*(?:->|→|=>)\s*${DECL_NAME}\s*$`, "gim");
const declKey = (dotted, quoted, plain) => (dotted ?? quoted ?? plain).toLowerCase();

/** { skips: Map(lowerName -> reason), maps: Map(lowerName -> declaredTargetName) } from a finish summary. */
export function parsePortDeclarations(text) {
  const skips = new Map();
  const maps = new Map();
  forEachMatch(String(text ?? ""), PORT_SKIP_RE, (m) => skips.set(declKey(m[1], m[2], m[3]), (m[4] ?? "").trim() || "(no reason given)"));
  forEachMatch(String(text ?? ""), PORT_MAP_RE, (m) => maps.set(declKey(m[1], m[2], m[3]), m[4] ?? m[5] ?? m[6]));
  return { skips, maps };
}

/**
 * Reconcile the derived surface against the target tree plus the model's declarations.
 * A PORT-MAP whose declared target does not exist stays MISSING — a mapping to a phantom is not a port.
 */
export function reconcileMigrationMap(surface, targetIndex, declarations = { skips: new Map(), maps: new Map() }, { sourceShapes = null } = {}) {
  // A ported TYPE whose counterpart carries nothing. Decided only when BOTH sides are known: the source type
  // has at least one field, and the target's body is provably empty. Either side unknown → no finding, because
  // "we could not read the shape" is not "the shape is wrong".
  const hollowFor = (name, target) => {
    if (!sourceShapes || !targetIndex?.shapes) return false;
    const src = sourceShapes.get(name);
    const tgt = targetIndex.shapes.get(target);
    return Boolean(src && src.fields > 0 && tgt && tgt.empty === true);
  };
  const entries = [];
  // v3.167.0: a TYPE is matched to a type — `FolderDTO` token-matches a function `Folder` (`dto` is noise) as
  // readily as a struct, and a function is not a counterpart the port-types hold can accept.
  const match = (name, kind) => (kind === "type" ? matchTargetType(name, targetIndex) : matchTargetSymbol(name, targetIndex));
  for (const sym of surface) {
    const lower = sym.name.toLowerCase();
    const mapped = declarations.maps.get(lower);
    if (mapped) {
      // A model naturally writes the qualified form (`StoreClient.getItem`) for a class member — the live T1
      // run did exactly that. Resolve the full spelling first, then the last dot-segment.
      const leaf = mapped.includes(".") ? mapped.split(".").pop() : null;
      const real = match(mapped, sym.kind) ?? (leaf ? match(leaf, sym.kind) : null);
      if (real) {
        const hollow = sym.kind === "type" && hollowFor(sym.name, real);
        const delegatesTo = targetIndex.delegations?.get(real) ?? null;
        entries.push({ ...sym, status: "ported", target: real, via: "PORT-MAP", ...(delegatesTo ? { delegatesTo } : {}), ...(hollow ? { hollow: true } : {}) });
        continue;
      }
      entries.push({ ...sym, status: sym.kind === "type" ? "not-gated" : "missing", note: sym.kind === "type" ? `PORT-MAP names \`${mapped}\`, which is not a type in the target` : `PORT-MAP names \`${mapped}\`, which does not exist in the target` });
      continue;
    }
    const found = match(sym.name, sym.kind);
    if (found) {
      const hollow = sym.kind === "type" && hollowFor(sym.name, found);
      const delegatesTo = targetIndex.delegations?.get(found) ?? null;
      entries.push({ ...sym, status: "ported", target: found, ...(delegatesTo ? { delegatesTo } : {}), ...(hollow ? { hollow: true } : {}) });
      continue;
    }
    if (declarations.skips.has(lower)) {
      entries.push({ ...sym, status: "skipped", reason: declarations.skips.get(lower) });
      continue;
    }
    // Types are informational: a port renames them wholesale (`RestClient` -> `Client`), and the field review's
    // coverage table judged OPERATIONS. Only callable symbols gate the finish.
    //
    // v3.151.0 (field, ECM port): the map said `missing: 0` at the top and carried 26 type entries marked
    // `missing` below — the summary counted operations, the entries did not say so, and a reader of the file
    // saw two surfaces disagree inside one artifact. An entry the gate ignores must SAY it is ignored.
    // v3.167.0: …unless a public signature names it — then it is a signature type, judged beside the ones a
    // sibling artifact declares, and `port-types` holds on it. The row here keeps the map's vocabulary; the
    // signature-type judgement reads it and says which.
    if (sym.kind === "type") {
      entries.push({ ...sym, status: "not-gated", note: "a type is informational unless a public signature names it — a port renames types wholesale; its operations are gated individually" });
      continue;
    }
    entries.push({ ...sym, status: "missing" });
  }
  const by = (s) => entries.filter((e) => e.status === s);
  const missing = by("missing");
  // A type whose counterpart exists and is EMPTY is a different finding from a missing one, and the exclusion
  // above does not cover it: the name matched, so no rename is in question — the thing simply carries nothing.
  const hollow = entries.filter((e) => e.hollow === true);
  const typeEntries = entries.filter((e) => e.kind === "type");
  const types = { total: typeEntries.length, notGated: by("not-gated").length };
  return { entries, ported: by("ported").length, skipped: by("skipped").length, missing, hollow, types };
}

// --- contract literals -------------------------------------------------------------------------------------------
// The team-lead review's defects were CONTRACT defects: a path, a header, a query key present in Java and absent
// in Go. Full behavioural equivalence is not statically checkable and is not claimed; the presence of the
// source's distinctive contract literals in the target IS, and catches the loud half of that class. High
// precision: path-shaped strings, URLs, and known header names only — bare words would drown it in noise.

const HEADER_NAMES = new Set([
  "authorization", "content-type", "content-disposition", "content-md5", "content-length",
  "etag", "accept", "range", "content-range", "location", "x-request-id"
]);
const STRING_LITERAL_RE = /(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;

// v3.158.0 (docs/completeness-proposal.md L3): the WIRE FIELD NAMES — the one contract class a wholesale type
// rename does not excuse. `@JsonProperty("file_name")` in Java, `json:"file_name"` in Go, `#[serde(rename =
// "file_name")]` in Rust, `[JsonPropertyName("file_name")]` in C#: what a caller sees on the wire, whatever the
// struct is called. Read where the annotation form is unambiguous; a language without one contributes nothing.
const WIRE_NAME_RES = Object.freeze({
  java: /@(?:JsonProperty|JsonAlias|SerializedName|JsonbProperty)\(\s*(?:value\s*=\s*)?"([^"\n]+)"/g,
  kotlin: /@(?:JsonProperty|JsonAlias|SerializedName|SerialName)\(\s*(?:value\s*=\s*)?"([^"\n]+)"/g,
  go: /\bjson:"([^",\n]+)/g,
  rust: /#\[serde\([^)\n]*\brename\s*=\s*"([^"\n]+)"/g,
  csharp: /\[(?:JsonPropertyName|JsonProperty|DataMember\(Name\s*=)\s*\(?\s*"([^"\n]+)"/g
});

/** The wire field names one source text declares through serialization annotations; [] where the language has no reader. */
export function wireFieldNames(text, lang) {
  const re = WIRE_NAME_RES[lang];
  if (!re) return [];
  const out = [];
  forEachMatch(String(text ?? ""), re, (m) => {
    const name = m[1].trim();
    if (name && name !== "-" && !out.includes(name)) out.push(name);
  });
  return out;
}

/** The contract-shaped literals of one source text — and, when `lang` is given, its wire field names. */
export function contractLiterals(text, lang = null) {
  const out = new Set();
  forEachMatch(String(text ?? ""), STRING_LITERAL_RE, (m) => {
    const lit = m[2];
    if (!lit || lit.length < 2 || lit.length > 120 || lit.includes(" ")) return;
    const isPath = lit.startsWith("/") && !lit.startsWith("//") && /[a-z]/i.test(lit);
    const isUrl = /^[a-z][\w+.-]*:\/\//i.test(lit);
    const isHeader = HEADER_NAMES.has(lit.toLowerCase());
    if (isPath || isUrl || isHeader) out.add(lit);
  });
  for (const name of wireFieldNames(text, lang)) out.add(name);
  return out;
}

/** Source literals absent from the whole target tree, `[{ literal, file }]`, bounded. */
// T1-bis live catch: the advisory flagged `/items/%s` as unmatched while the JS tree carried the SAME path as
// a template literal. `%s` is Java's formatting artifact, not contract — so a literal WITH placeholders is
// judged by its STATIC SEGMENTS: every piece of length >= 2 around the placeholders must appear in the target.
const PLACEHOLDER_RE = /%[sdbxf]|\{\d*\}|\$\{[^}]*\}/g;
function literalPresent(lit, targetBlob) {
  const key = lit.toLowerCase();
  if (targetBlob.includes(key)) return true;
  const segments = key.split(PLACEHOLDER_RE).filter((seg) => seg.length >= 2);
  if (segments.length === 0 || segments.join("") === key) return false; // no placeholders — exact match only
  return segments.every((seg) => targetBlob.includes(seg));
}

export function missingContractLiterals(sourceFiles, targetTexts, { cap = 20 } = {}) {
  const targetBlob = targetTexts.join("\n").toLowerCase();
  const out = [];
  const seen = new Set();
  for (const { file, text } of sourceFiles) {
    for (const lit of contractLiterals(text)) {
      const key = lit.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (!literalPresent(lit, targetBlob)) out.push({ literal: lit, file });
      if (out.length >= cap) return out;
    }
  }
  return out;
}

/**
 * v3.158.0 (L3): every contract literal of the source as an obligation — `met` when it is in the target tree
 * (placeholders judged by their static segments, as above), `declared` by a QUOTED `PORT-SKIP: "/v1/legacy" —
 * reason` or `PORT-MAP: "/v1/x" -> "/v2/x"` (the mapped literal must itself be in the target), `open` otherwise.
 * `{ entries: [{ literal, file, status, target?, via?, reason?, note? }], total, met, declared, open }`.
 */
export function contractParity(sourceFiles, targetTexts, declarations = { skips: new Map(), maps: new Map() }, { lang = null, cap = 400 } = {}) {
  const targetBlob = (targetTexts ?? []).join("\n").toLowerCase();
  const entries = [];
  const seen = new Set();
  for (const { file, text } of sourceFiles ?? []) {
    for (const lit of contractLiterals(text, lang)) {
      const key = lit.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const mapped = declarations.maps.get(key);
      if (mapped) {
        entries.push(
          literalPresent(mapped, targetBlob)
            ? { literal: lit, file, status: "declared", target: mapped, via: "PORT-MAP" }
            : { literal: lit, file, status: "open", note: `PORT-MAP names \`${mapped}\`, which is not in the target` }
        );
      } else if (literalPresent(lit, targetBlob)) {
        entries.push({ literal: lit, file, status: "met" });
      } else if (declarations.skips.has(key)) {
        entries.push({ literal: lit, file, status: "declared", via: "PORT-SKIP", reason: declarations.skips.get(key) });
      } else {
        entries.push({ literal: lit, file, status: "open" });
      }
      if (entries.length >= cap) break;
    }
    if (entries.length >= cap) break;
  }
  const count = (s) => entries.filter((e) => e.status === s).length;
  return { entries, total: entries.length, met: count("met"), declared: count("declared"), open: count("open") };
}

// --- L1: types the ported operations REFERENCE ------------------------------------------------------------------
// v3.159.0 (docs/completeness-proposal.md L1). Types are informational — a port renames them wholesale, and 26
// "missing" types confused a reader in v3.151.0. The middle ground: a type that appears in the SIGNATURE of a
// gated operation — the DTO a ported method returns, the options struct it takes — is not a wholesale rename
// the caller can shrug at; it is the shape of the call. Those are named when absent, in the footer and the
// ledger; never held (the operator's order: a footer line first). Read for java and go; a fully qualified or
// package-prefixed name (`java.util.List`, `context.Context`) is skipped by the lookbehind, and the JDK's and
// Go's own types by the list — under-collect, as everywhere here.
const JAVA_SIGNATURE_RE =
  /^[\t ]*(?:@[\w.]+(?:\([^)]*\))?[\t ]+)*public[\t ]+(?:static[\t ]+|final[\t ]+|synchronized[\t ]+|native[\t ]+|abstract[\t ]+|default[\t ]+)*(?:<[^>\n]{0,120}>[\t ]+)?([\w$][\w$<>\[\],.?\t &]*?)[\t ]+[a-z]\w*[\t ]*\(([^)]*)\)/gm;
const GO_SIGNATURE_RE = /^func[\t ]+(?:\([^)]*\)[\t ]+)?[A-Z]\w*[\t ]*\(([^)]*)\)[\t ]*(\([^)\n]*\)|[^{\n]*)/gm;
const TYPE_TOKEN_RE = /(?<![\w.$])([A-Z][\w$]+)/g;
const BUILTIN_TYPES = new Set([
  // java
  "String", "Integer", "Long", "Short", "Byte", "Double", "Float", "Boolean", "Character", "Object", "Void", "Number",
  "List", "ArrayList", "Map", "HashMap", "Set", "HashSet", "Collection", "Iterable", "Iterator", "Optional", "Stream",
  "Future", "CompletableFuture", "Exception", "Throwable", "Runnable", "Callable", "Path", "File", "URI", "URL",
  "Instant", "Duration", "LocalDate", "LocalDateTime", "BigDecimal", "BigInteger", "UUID", "Date", "Enum",
  "CharSequence", "StringBuilder", "InputStream", "OutputStream", "Reader", "Writer", "Consumer", "Supplier",
  "Function", "BiFunction", "Predicate", "Override", "Deprecated", "Class", "Comparable", "Thread",
  // go (exported stdlib types written unqualified are rare; the qualified ones are skipped by the lookbehind)
  "Context", "Reader", "Writer", "Duration", "Time"
]);

/** The project types referenced by public operation signatures in one text; [] where the language has no reader. */
export function signatureTypeRefs(text, lang) {
  const out = new Set();
  const src = String(text ?? "");
  const take = (chunk) => {
    for (const name of captureSet(chunk ?? "", TYPE_TOKEN_RE)) {
      if (name.length >= 2 && !BUILTIN_TYPES.has(name)) out.add(name);
    }
  };
  if (lang === "java") forEachMatch(src, JAVA_SIGNATURE_RE, (m) => { take(m[1]); take(m[2]); });
  else if (lang === "go") forEachMatch(src, GO_SIGNATURE_RE, (m) => { take(m[1]); take(m[2]); });
  return [...out];
}

// --- L1, read again after the field (v3.167.0) ------------------------------------------------------------------
// The ECM port's first run said DONE with `types 3/4` in its footer while the reviewing agent found "DTOs almost
// absent — FileInfoDTO three fields, the rest RawDTO / any". Measured on that tree: 53 types are named by public
// signatures, 51 of them are NOT declared in the source tree, and the first `referencedTypeParity` dropped every
// one with "not a public type of the source — nothing to judge". Thirty-three were the domain's own DTOs from a
// sibling artifact (`com.ddt.ecm.dto`, a Maven dependency of the source); eighteen were framework types
// (Spring, Apache HC, lombok). The port replaced the DTOs with `any`, and the footer could not see it.
//
// A type a public signature names is an obligation for the TARGET whether or not its declaration is in the
// tree: the caller of the ported operation gets that shape back. What differs is who can judge it:
//   source     declared in the tree — judged as before (met / hollow / thin / open)
//   domain     imported from a package under the source's own organization root (`com.ddt.*` for a source in
//              `com.ddt.ecm`) — a sibling artifact's type; the target owes a typed counterpart by name, or a
//              PORT-MAP to the type that stands in, or a PORT-SKIP with a reason; `any` / a raw map is none
//   framework  imported from another root — the target's own library stands in (`ResponseEntity` → the
//              target's response type); listed, never held
//   unknown    neither declared nor imported (an inner class, a same-package type in a file the surface did not
//              read) — abstained on, named
// Read for java and kotlin, where an import line names the package. Elsewhere an external type is not visible at
// all (Go writes it qualified, and the token reader skips qualified names by design) — stated, not hidden.
const JAVA_TYPE_IMPORT_RE = /^[\t ]*import[\t ]+(?:static[\t ]+)?([\w.]+)\.([A-Z]\w*)[\t ]*;?[\t ]*$/gm;

/** `Map(typeName -> package)` for every imported type of the texts; the first import of a name wins. */
export function typeOrigins(texts, lang) {
  const out = new Map();
  if (lang !== "java" && lang !== "kotlin") return out;
  for (const { text } of texts ?? []) {
    forEachMatch(String(text ?? ""), JAVA_TYPE_IMPORT_RE, (m) => {
      if (!out.has(m[2])) out.set(m[2], m[1]);
    });
  }
  return out;
}

/** The source's own organization roots — `packageRoot` of its `package` declarations (`com.ddt`). */
export function ownPackageRoots(texts, lang) {
  const out = new Set();
  if (lang !== "java" && lang !== "kotlin") return out;
  for (const { text } of texts ?? []) for (const p of captureSet(String(text ?? ""), JAVA_PACKAGE_RE)) out.add(packageRoot(p));
  return out;
}

// --- the shape of a type the tree does not declare, as the source uses it (v3.168.0) ---------------------------
// The field's run 1 satisfied `port-types` with structs of one to four fields — `PermissionSharing` with only
// `id` — because a domain type has no declaration in the tree for `port-thin-type` to compare against. It has
// a USE: the source calls `fileInfo.getUuid()`, `getName()`, `getSize()`, builds `FolderDTO.builder().name(…)`,
// reads `dto.owner`. Those are the fields the caller of the ported operation reads and writes, and a counterpart
// missing them is thin the same way a declared type's is. What the source never touches cannot be held for —
// that stays with the schema the operator does not have.
const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** `Map(typeName -> Set(field))` — the fields the source's own code reads or writes on each of `typeNames`. */
export function domainTypeUsage(texts, lang, typeNames) {
  const out = new Map();
  if (lang !== "java" && lang !== "kotlin") return out;
  const blob = (texts ?? []).map((t) => String(t.text ?? "")).join("\n");
  for (const type of typeNames ?? []) {
    const fields = new Set();
    const T = escapeRe(type);
    // variables, parameters and fields declared with the type — `FolderDTO folder`, `List<FolderDTO> xs` is not one
    const vars = new Set();
    forEachMatch(blob, new RegExp(`\\b${T}(?:<[^>\\n]*>)?[\\t ]+([a-z]\\w*)\\s*(?:[=;,):]|$)`, "gm"), (m) => vars.add(m[1]));
    for (const v of vars) {
      const V = escapeRe(v);
      forEachMatch(blob, new RegExp(`\\b${V}\\.(?:get|is|set)([A-Z]\\w*)\\s*\\(`, "g"), (m) => fields.add(lowerFirst(m[1])));
      forEachMatch(blob, new RegExp(`\\b${V}\\.([a-z]\\w*)\\b(?!\\s*\\()`, "g"), (m) => fields.add(m[1]));
    }
    // a builder chain and a method reference name the field directly
    forEachMatch(blob, new RegExp(`\\b${T}\\.builder\\(\\)((?:\\s*\\.\\w+\\([^()]*\\))+)`, "g"), (m) => {
      forEachMatch(m[1], /\.(\w+)\(/g, (f) => {
        if (f[1] !== "build") fields.add(f[1]);
      });
    });
    forEachMatch(blob, new RegExp(`\\b${T}::(?:get|is|set)([A-Z]\\w*)`, "g"), (m) => fields.add(lowerFirst(m[1])));
    if (fields.size > 0) out.set(type, fields);
  }
  return out;
}

/** Where a referenced type comes from — `{ origin: source|domain|framework|unknown, from }` — given what the tree declares and imports. */
export function classifyReferencedType(name, { declared, origins, ownRoots }) {
  if (declared?.has(name)) return { origin: "source", from: null };
  const from = origins?.get(name) ?? null;
  if (!from) return { origin: "unknown", from: null };
  return { origin: ownRoots?.has(packageRoot(from)) ? "domain" : "framework", from };
}

/**
 * The referenced types against the reconciliation and the target tree: `{ entries: [{ name, origin, from?, status,
 * target?, via?, reason?, note? }], total, met, declared, open, framework, unknown }`. `total` counts the types
 * the engine JUDGES — source-declared and domain — while framework and unknown ones are listed and abstained on.
 * A domain type is met by a typed counterpart in the target (by name, the matcher operations use), declared by a
 * verified PORT-MAP or a PORT-SKIP, and open otherwise; an empty counterpart is open too.
 */
export function referencedTypeParity(referenced, reconciled, { targetIndex = null, declarations = null, origins = null, ownRoots = null, usage = null } = {}) {
  const byName = new Map((reconciled?.entries ?? []).filter((e) => e.kind === "type").map((e) => [e.name, e]));
  const declared = new Set(byName.keys());
  const skips = declarations?.skips ?? new Map();
  const maps = declarations?.maps ?? new Map();
  // v3.168.0: a domain type's counterpart against the fields the source USES — thin under half, like a declared
  // type's; a dotted PORT-SKIP / PORT-MAP closes a field the way it does for a declared type.
  const shapeAgainstUse = (name, found) => {
    const used = usage?.get(name);
    const shape = targetIndex?.shapes?.get(found);
    if (!used || used.size === 0 || !shape || !Array.isArray(shape.names)) return null;
    const have = new Set(shape.names.map((n) => flatKey(n)));
    const missing = [];
    let closed = 0;
    for (const field of used) {
      const key = `${name}.${field}`.toLowerCase();
      const mapped = maps.get(key);
      if (have.has(flatKey(field)) || skips.has(key) || (mapped && have.has(flatKey(mapped.includes(".") ? mapped.split(".").pop() : mapped)))) closed += 1;
      else missing.push(field);
    }
    return { used: used.size, closed, missing, thin: missing.length > 0 && closed < used.size / 2 };
  };
  const entries = [];
  for (const name of referenced ?? []) {
    const e = byName.get(name);
    if (e) {
      if (e.status === "ported") entries.push({ name, origin: "source", file: e.file, status: e.via === "PORT-MAP" ? "declared" : "met", target: e.target, via: e.via ?? null });
      else if (e.status === "skipped") entries.push({ name, origin: "source", file: e.file, status: "declared", via: "PORT-SKIP", reason: e.reason });
      else entries.push({ name, origin: "source", file: e.file, status: "open", note: `declared in ${e.file}; no counterpart in the target` });
      continue;
    }
    const { origin, from } = classifyReferencedType(name, { declared, origins, ownRoots });
    if (origin === "framework") {
      entries.push({ name, origin, from, status: "unjudged", note: `framework type from ${packageRoot(from)} — the target's own library stands in` });
      continue;
    }
    if (origin === "unknown") {
      entries.push({ name, origin, status: "unjudged", note: "neither declared in the source tree nor imported — an inner or package-private type" });
      continue;
    }
    // domain: a sibling artifact's type. The target owes a typed counterpart.
    const lower = name.toLowerCase();
    const mapped = maps.get(lower);
    if (mapped) {
      const leaf = mapped.includes(".") ? mapped.split(".").pop() : null;
      const real = targetIndex ? (matchTargetType(mapped, targetIndex) ?? (leaf ? matchTargetType(leaf, targetIndex) : null)) : null;
      entries.push(real ? { name, origin, from, status: "declared", target: real, via: "PORT-MAP" } : { name, origin, from, status: "open", note: `PORT-MAP names \`${mapped}\`, which is not a type in the target` });
      continue;
    }
    const found = targetIndex ? matchTargetType(name, targetIndex) : null;
    if (found) {
      const shape = targetIndex?.shapes?.get(found);
      const use = shapeAgainstUse(name, found);
      if (shape?.empty === true) entries.push({ name, origin, from, status: "open", target: found, note: `counterpart ${found} is an empty type` });
      else if (use?.thin) entries.push({ name, origin, from, status: "open", target: found, usage: use, note: `counterpart ${found} carries ${use.closed} of the ${use.used} field(s) the source reads or writes on ${name} (missing: ${use.missing.join(", ")})` });
      else entries.push({ name, origin, from, status: "met", target: found, ...(use ? { usage: use } : {}) });
      continue;
    }
    if (skips.has(lower)) {
      entries.push({ name, origin, from, status: "declared", via: "PORT-SKIP", reason: skips.get(lower) });
      continue;
    }
    entries.push({ name, origin, from, status: "open", note: `from ${from} — a dependency of the source, not in the tree; no typed counterpart in the target` });
  }
  const judged = entries.filter((x) => x.origin === "source" || x.origin === "domain");
  const count = (s) => judged.filter((x) => x.status === s).length;
  return {
    entries,
    total: judged.length,
    met: count("met"),
    declared: count("declared"),
    open: count("open"),
    framework: entries.filter((x) => x.origin === "framework").length,
    unknown: entries.filter((x) => x.origin === "unknown").length
  };
}

/**
 * Per source file, how much of its gated surface the target covers: `Map(file -> { total, covered, missing:
 * [names], types: { total, covered } })`. Operations are the gated unit; a file with no operations is judged by
 * its types (ported or declared → covered; one a public signature names and the target lacks → not covered,
 * since `port-types` holds on it); a file whose types are all not-gated has nothing to judge.
 * v3.167.0: what the brief judge reads for a part that names a source file — see judgeBriefParts.
 */
export function sourceFileCoverage(reconciled, { referencedTypes = null } = {}) {
  const gatedOpen = new Set((referencedTypes?.entries ?? []).filter((r) => r.origin === "source" && r.status === "open").map((r) => r.name));
  const out = new Map();
  for (const e of reconciled?.entries ?? []) {
    if (!e?.file) continue;
    const row = out.get(e.file) ?? { total: 0, covered: 0, missing: [], types: { total: 0, covered: 0 } };
    const covered = e.status === "ported" || e.status === "skipped";
    if (e.kind === "type") {
      if (e.status !== "not-gated" || gatedOpen.has(e.name)) {
        row.types.total += 1;
        if (covered) row.types.covered += 1;
      }
    } else {
      row.total += 1;
      if (covered) row.covered += 1;
      else row.missing.push(e.name);
    }
    out.set(e.file, row);
  }
  return out;
}

// --- a ported field nobody reads (v3.167.0) ----------------------------------------------------------------------
// The field port carried `SocketTimeout` in its Go config — the name matched, the field was there, and nothing in
// the module read it: the timeout Java applied was never applied in Go. Field parity judged the SHAPE and was
// satisfied. One level down: a field the SOURCE's own code reads (applies, forwards, checks) that the target's
// code never reads is a name without the behaviour behind it. The source's reading is the criterion, not the
// field's existence: a DTO field the source only declares and a codec fills is not an obligation of this kind —
// the first draft judged every matched field and would have accused every untagged wire struct in Go, whose
// encoder reads fields by name. A declaration is not a read; an assignment is not a read; a field carrying a
// wire tag is read by the codec. Java, Kotlin and Go have readers; another language abstains. A footer line and
// ledger rows, not a hold: a field read by reflection, or by a caller outside the tree, is a false accusation
// this cannot rule out.
const WIRE_TAG_RE = /`[^`]*\b(?:json|yaml|xml|toml|form|mapstructure|env|query|bson|gorm|db):/;
const FIELD_READERS = new Set(["java", "kotlin", "go"]);
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fieldDeclRe(name, lang) {
  const n = escapeRe(name);
  if (lang === "go") return new RegExp(`^[\\t ]*${n}(?:,[\\t ]*\\w+)*[\\t ]+[^\\n]*$`, "gm");
  if (lang === "kotlin") return new RegExp(`^[\\t ]*(?:(?:private|protected|internal|public|override|open|lateinit|const)[\\t ]+)*(?:val|var)[\\t ]+${n}\\b[^\\n]*$`, "gm");
  return new RegExp(`^[\\t ]*(?:(?:public|private|protected|final|static|volatile|transient)[\\t ]+)*[\\w<>\\[\\],.? ]+[\\t ]+${n}[\\t ]*(?:=[^;]*)?;[^\\n]*$`, "gm");
}

/** Does the code read `name` — outside its declaration and outside assignments to it? `own` is the text that declares the type (a bare name counts there); `blob` the whole tree. */
function fieldIsRead(name, lang, { blob, own }) {
  const n = escapeRe(name);
  const strip = (text) => String(text ?? "")
    .replace(fieldDeclRe(name, lang), "")
    // the left-hand side of an assignment is a write: `this.x = …`, `c.X = …`, `x = …` — `x == …` is a read
    .replace(new RegExp(`(?:\\b\\w+\\.|\\bthis\\.)?\\b${n}\\b[\\t ]*=(?![=>])`, "g"), "=");
  const tree = strip(blob);
  if (lang === "go") return new RegExp(`\\.${n}\\b`).test(tree);
  const cap = name[0].toUpperCase() + name.slice(1);
  if (new RegExp(`(?:\\.${n}\\b|\\b(?:get|is)${escapeRe(cap)}[\\t ]*\\()`).test(tree)) return true;
  // inside the declaring class the field is read bare — `timeout` in a method body
  return own ? new RegExp(`\\b${n}\\b`).test(strip(own)) : false;
}

function textDeclaring(typeName, texts) {
  const re = new RegExp(`\\b(?:type|class|record|interface|object|struct)[\\t ]+${escapeRe(typeName)}\\b`);
  return (texts ?? []).find((t) => re.test(t)) ?? null;
}

/**
 * The matched fields of `parity.pairs` that the source's code reads and the target's never does:
 * `[{ type, target, field, targetField, file }]`. `sourceTexts` is `[{ file, text }]`, `targetTexts` a string list.
 */
export function unreadTargetFields(parity, { sourceTexts = [], sourceLang, targetTexts = [], targetLang } = {}) {
  if (!FIELD_READERS.has(sourceLang) || !FIELD_READERS.has(targetLang)) return [];
  const sourceBlob = (sourceTexts ?? []).map((t) => t.text ?? "").join("\n");
  const targetBlob = (targetTexts ?? []).join("\n");
  const out = [];
  for (const pair of parity?.pairs ?? []) {
    const sourceOwn = (sourceTexts ?? []).find((t) => t.file === pair.file)?.text ?? textDeclaring(pair.name, (sourceTexts ?? []).map((t) => t.text ?? ""));
    const targetOwn = textDeclaring(pair.target, targetTexts);
    for (const f of pair.fields) {
      if (f.status === "open" || !f.target) continue;
      if (!fieldIsRead(f.name, sourceLang, { blob: sourceBlob, own: sourceOwn })) continue; // the source never reads it either — no behaviour to owe
      const decls = [...targetBlob.matchAll(fieldDeclRe(f.target, targetLang))];
      if (targetLang === "go" && decls.some((d) => WIRE_TAG_RE.test(d[0]))) continue; // a codec reads it
      if (fieldIsRead(f.target, targetLang, { blob: targetBlob, own: targetOwn })) continue;
      out.push({ type: pair.name, target: pair.target, field: f.name, targetField: f.target, file: pair.file });
    }
  }
  return out;
}

// --- L5: third-party dependencies ------------------------------------------------------------------------------
// v3.159.0 (L5). Nothing mechanical maps `com.fasterxml.jackson` to `encoding/json`; the model declares it —
// `PORT-MAP: "com.fasterxml.jackson" -> "encoding/json"` — or declares it gone. So the source's third-party
// roots are listed, the declarations are read, and the rest is reported undeclared. A footer line, never a
// hold. Java imports by their first two segments, Go imports by their module path; the JDK, Go's stdlib and
// the source's OWN packages are not dependencies.
const JAVA_IMPORT_RE = /^[\t ]*import[\t ]+(?:static[\t ]+)?([\w.]+)/gm;
const JAVA_PACKAGE_RE = /^[\t ]*package[\t ]+([\w.]+)/gm;
const GO_IMPORT_RE = /^[\t ]*(?:import[\t ]+)?"([^"\n]+)"/gm;
const GO_MODULE_RE = /^module[\t ]+(\S+)/m;
// v3.167.0: a root is the reverse-domain prefix plus one segment (`org.springframework`, `com.ddt`), or the
// first segment alone when there is no such prefix (`lombok`, `jakarta` — the field ledger listed `lombok.NonNull`
// and `lombok.RequiredArgsConstructor` as two dependencies, which is the class name read as an organization).
const REVERSE_DOMAIN_PREFIXES = new Set(["com", "org", "net", "io", "dev", "de", "ru", "co", "me", "edu", "gov", "uk", "us", "eu", "fr", "it", "es", "nl", "ch", "at", "se", "no", "fi", "pl", "cz", "br", "jp", "cn", "kr", "in", "au", "ca", "biz", "info", "app", "tech", "ai", "sh", "gg", "javax", "jakarta", "android", "androidx"]);
export function packageRoot(pkg) {
  const segs = String(pkg ?? "").split(".").filter(Boolean);
  if (segs.length === 0) return "";
  return REVERSE_DOMAIN_PREFIXES.has(segs[0]) && segs.length >= 2 ? `${segs[0]}.${segs[1]}` : segs[0];
}

/** The third-party dependency roots of a source tree: `[{ root, file }]`, first file wins. */
export function sourceDependencies(texts, lang, { goModule = null } = {}) {
  const out = [];
  const seen = new Set();
  if (lang === "java" || lang === "kotlin") {
    const own = new Set();
    for (const { text } of texts ?? []) for (const p of captureSet(text, JAVA_PACKAGE_RE)) own.add(packageRoot(p));
    for (const { file, text } of texts ?? []) {
      for (const imp of captureSet(text, JAVA_IMPORT_RE)) {
        const root = packageRoot(imp);
        if (/^(?:java|javax|jdk|sun|kotlin|kotlinx)\./.test(imp) || own.has(root) || seen.has(root)) continue;
        seen.add(root);
        out.push({ root, file });
      }
    }
  } else if (lang === "go") {
    for (const { file, text } of texts ?? []) {
      for (const imp of captureSet(text, GO_IMPORT_RE)) {
        if (!imp.split("/")[0].includes(".")) continue; // stdlib has no dot in its first segment
        const root = imp.split("/").slice(0, 3).join("/");
        if ((goModule && imp.startsWith(goModule)) || seen.has(root)) continue;
        seen.add(root);
        out.push({ root, file });
      }
    }
  }
  return out;
}

/** The go.mod module path, when a tree has one. */
export function goModulePath(workspaceRoot) {
  try {
    const dir = goModuleDir(workspaceRoot);
    const text = fs.readFileSync(path.join(dir ?? workspaceRoot, "go.mod"), "utf8");
    return GO_MODULE_RE.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Dependencies against the declarations: declared (PORT-MAP / PORT-SKIP by quoted root) or open. */
export function dependencyParity(deps, declarations = { skips: new Map(), maps: new Map() }) {
  const entries = (deps ?? []).map((d) => {
    const key = d.root.toLowerCase();
    if (declarations.maps.has(key)) return { root: d.root, file: d.file, status: "declared", via: "PORT-MAP", target: declarations.maps.get(key) };
    if (declarations.skips.has(key)) return { root: d.root, file: d.file, status: "declared", via: "PORT-SKIP", reason: declarations.skips.get(key) };
    return { root: d.root, file: d.file, status: "open" };
  });
  const count = (s) => entries.filter((x) => x.status === s).length;
  return { entries, total: entries.length, declared: count("declared"), open: count("open") };
}

// --- L6, the zero-runtime form: the source's golden fixtures ---------------------------------------------------
// v3.159.0 (L6-lite). The proposal's L6 is contract cassettes — the SOURCE client's recorded traffic replayed
// against the target — and recording that needs the source's runtime, which only the operator has. The
// zero-runtime form ships first: the golden fixtures under the source's test resources are sample payloads,
// which is to say contract material, and each one is an obligation a target test consumes — by referencing its
// basename, or by the target tree carrying a file of that name. A footer line, never a hold.
const FIXTURE_DIR_RE = /(^|[\\/])(?:src[\\/]test[\\/]resources|test[\\/]resources|testdata|fixtures|__fixtures__|golden|testfiles)([\\/]|$)/i;
const FIXTURE_EXT_RE = /\.(?:json|xml|ya?ml|csv|txt|golden|snap|html|properties|toml)$/i;

/** Fixture files of the tree, bounded — git first, the walk as the floor. */
export function listFixtureFiles(workspaceRoot, { run = spawnSync, maxFiles = 300, readdirImpl = fs.readdirSync } = {}) {
  if (!workspaceRoot) return [];
  const isFixture = (rel) => FIXTURE_DIR_RE.test(rel) && FIXTURE_EXT_RE.test(rel);
  let result;
  try {
    if (run !== spawnSync || mayDiscoverGit(workspaceRoot)) result = run("git", ["ls-files"], { cwd: workspaceRoot, encoding: "utf8", timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
  } catch {
    result = null;
  }
  const out = [];
  if (result?.status === 0 && typeof result.stdout === "string") {
    for (const line of result.stdout.split("\n")) {
      const rel = line.trim();
      if (rel && isFixture(rel)) out.push(rel);
      if (out.length >= maxFiles) break;
    }
  }
  if (out.length > 0) return out;
  const stack = [""];
  while (stack.length > 0 && out.length < maxFiles) {
    const rel = stack.pop();
    let entries;
    try {
      entries = readdirImpl(rel ? path.join(workspaceRoot, rel) : workspaceRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!WALK_SKIP_DIRS.has(entry.name)) stack.push(childRel);
        continue;
      }
      if (entry.isFile() && isFixture(childRel)) out.push(childRel);
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

/**
 * Source fixtures against the target: met when a target test text mentions the basename or the target tree
 * carries a file of that name, declared by a quoted PORT-SKIP, open otherwise.
 */
export function fixtureParity(fixtures, { targetTestTexts = [], targetFiles = [] } = {}, declarations = { skips: new Map(), maps: new Map() }) {
  const blob = (targetTestTexts ?? []).join("\n").toLowerCase();
  const names = new Set((targetFiles ?? []).map((f) => String(f).replace(/\\/g, "/").split("/").pop().toLowerCase()));
  const entries = (fixtures ?? []).map((rel) => {
    const base = String(rel).replace(/\\/g, "/").split("/").pop();
    const key = base.toLowerCase();
    if (blob.includes(key) || names.has(key)) return { fixture: base, file: rel, status: "met" };
    if (declarations.skips.has(key)) return { fixture: base, file: rel, status: "declared", via: "PORT-SKIP", reason: declarations.skips.get(key) };
    return { fixture: base, file: rel, status: "open" };
  });
  const count = (s) => entries.filter((x) => x.status === s).length;
  return { entries, total: entries.length, met: count("met"), declared: count("declared"), open: count("open") };
}

// --- block decomposition (operator direction, v3.97.0) -----------------------------------------------------------
// FEEDBACK (operator, after benchmark A3): "the collapse from A1 to A3 comes from attempting the whole task at
// once — first plan BLOCKS of no more than 3-4k lines and migrate them sequentially; if a block grows beyond
// the estimate, decompose it further. And acceptance of a large task cannot rest on one gate: each block needs
// its own gate plus one product gate." The measurement behind it: 97.7% at 3 295 source lines, 58.8% at 9 600.
//
// The mechanics reuse what already exists rather than invent an orchestrator: the plan is DERIVED (files are
// atomic, packed dependency-first up to the cap — never model-guessed), and the sequence is DRIVEN by the gate
// chain — one synthesized step per block plus the operator's product gate last, so the existing
// first-failing-step machinery walks the blocks in order and DONE still means "every gate green". The plan is
// deterministic from the source tree, so a resume recomputes the same blocks; the one piece of memory is the
// per-block attempts counter in the persisted map, which is what makes "it grew — split it" reproducible.

export const DEFAULT_PORT_BLOCK_LINES = 3000; // under the last measured-good size (A2: 3 295 lines, 97.7%)

/**
 * The source files a port WORKS ON. QA v3.97 §3 (third generation of one root cause): both the block planner
 * and the port budget derived their file list from `surface.entries` — files that yielded a recognised public
 * symbol — so a file whose exports the extractor missed, or whose symbols ride a barrel, silently vanished
 * from "the source". On parse5 that left 40% of the tree (the tokenizer among it) in no block, behind no
 * gate, while the directive said "do not touch a later block's files". `deriveSourceSurface` keeps its one
 * job — deciding what the coverage hold HOLDS; this decides what the work IS: the files the brief named
 * (language-filtered), else the tracked source tree, else — only then — the surface's own files.
 */
export function portSourceFiles(workspaceRoot, sourceLang, referenced = [], { run } = {}) {
  const named = (referenced ?? []).filter((rel) => isLanguageFile(rel, sourceLang));
  if (named.length > 0) return [...new Set(named)];
  const tracked = listLanguageFiles(workspaceRoot, sourceLang, run ? { run } : {});
  return [...new Set(tracked)];
}

// `using` added for C# (tester pin BQ1): "using" does not hit the \b after "use", so a C# file's imports
// were not import-ish lines at all and the presenter could be planned ahead of the window it depends on.
const IMPORTISH_LINE_RE = /^[\t ]*(?:import|from|require|use|using|include)\b[^\n]*$/gm;

/**
 * Dependency edges from import-ish lines. QA v3.97 §4: keys used to be BASENAMES with the extension
 * stripped, so parse5's four index.ts files collapsed onto one arbitrary survivor and every
 * `./parser/index.js` import resolved to the serializer — a dependent could be ordered ahead of its
 * dependency, the exact thing this graph exists to prevent, on the most common JS/TS layout there is
 * (directory-per-module). Keys are PATHS now: a quoted specifier is resolved against the importing file's
 * directory (`./x`, `../y/z`, `pkg/mod` tails, `…/index` conventions), a python dotted module resolves
 * through its package dir, and the old whole-word basename match survives ONLY for basenames unique in the
 * tree — an ambiguous name maps to nothing rather than to whichever file was indexed last.
 */
function dependencyEdges(files) {
  const noExt = (p) => p.replace(/\.[A-Za-z]+$/, "");
  const pathIndex = new Map(files.map((f) => [noExt(f.file), f.file]));
  const baseCount = new Map();
  for (const f of files) {
    const b = noExt(f.file.split("/").pop() ?? "");
    baseCount.set(b, (baseCount.get(b) ?? 0) + 1);
  }
  const uniqueBase = new Map();
  for (const f of files) {
    const b = noExt(f.file.split("/").pop() ?? "");
    if (b && baseCount.get(b) === 1) uniqueBase.set(b, f.file);
  }
  const normalize = (parts) => {
    const out = [];
    for (const p of parts) {
      if (!p || p === ".") continue;
      if (p === "..") out.pop();
      else out.push(p);
    }
    return out.join("/");
  };
  const lookup = (cand) => {
    if (!cand) return null;
    if (pathIndex.has(cand)) return pathIndex.get(cand);
    if (pathIndex.has(`${cand}/index`)) return pathIndex.get(`${cand}/index`);
    const tails = files.filter((f) => noExt(f.file).endsWith(`/${cand}`));
    if (tails.length === 1) return tails[0].file;
    const tailsIdx = files.filter((f) => noExt(f.file).endsWith(`/${cand}/index`));
    if (tailsIdx.length === 1) return tailsIdx[0].file;
    return null;
  };
  const resolveSpec = (fromFile, rawSpec) => {
    const spec = noExt(String(rawSpec ?? "").trim());
    if (!spec) return null;
    const fromDir = fromFile.split("/").slice(0, -1);
    if (rawSpec.startsWith(".")) return lookup(normalize([...fromDir, ...spec.split("/")]));
    return lookup(spec) ?? lookup(normalize([...fromDir, ...spec.split("/")]));
  };
  // NAMESPACE index (tester pin BQ1): C#'s `using App.Views;` and Java's `import app.views.X;` reference a
  // DECLARED namespace/package, not a path — so declarations are indexed and an ambiguous namespace (two
  // files declaring the same one) maps to nothing, same rule as ambiguous basenames.
  const nsCount = new Map();
  const nsOwner = new Map();
  for (const f of files) {
    forEachMatch(f.text, /^[\t ]*(?:namespace|package)[\t ]+([A-Za-z_][\w.]*)/gm, (m) => {
      nsCount.set(m[1], (nsCount.get(m[1]) ?? 0) + 1);
      nsOwner.set(m[1], f.file);
    });
  }
  const nsLookup = (ns) => {
    for (let cand = ns; cand; cand = cand.includes(".") ? cand.slice(0, cand.lastIndexOf(".")) : "") {
      if (nsCount.get(cand) === 1) return nsOwner.get(cand);
      if (nsCount.has(cand)) return null; // ambiguous — never guess an owner
    }
    return null;
  };
  const edges = new Map(files.map((f) => [f.file, new Set()]));
  for (const f of files) {
    forEachMatch(f.text, IMPORTISH_LINE_RE, (m) => {
      const line = m[0];
      let resolvedAny = false;
      {
        const um = /^[\t ]*(?:using|import)[\t ]+(?:static[\t ]+)?([A-Za-z_][\w.]*)[\t ]*;/.exec(line);
        if (um) {
          const target = nsLookup(um[1]);
          if (target && target !== f.file) {
            edges.get(f.file).add(target);
            resolvedAny = true;
          }
        }
      }
      for (const q of line.matchAll(/['"]([^'"\n]+)['"]/g)) {
        const target = resolveSpec(f.file, q[1]);
        if (target && target !== f.file) {
          edges.get(f.file).add(target);
          resolvedAny = true;
        }
      }
      if (!resolvedAny) {
        const pm = /^[\t ]*(?:from|import)[\t ]+([.\w]+)/.exec(line);
        if (pm) {
          const dots = (pm[1].match(/^\.+/) ?? [""])[0].length;
          const rest = pm[1].slice(dots).replace(/\./g, "/");
          const fromDir = f.file.split("/").slice(0, -1);
          const baseDir = dots > 0 ? fromDir.slice(0, Math.max(0, fromDir.length - (dots - 1))) : fromDir;
          const target = lookup([...baseDir, ...rest.split("/")].filter(Boolean).join("/")) ?? (dots === 0 ? lookup(rest) : null);
          if (target && target !== f.file) {
            edges.get(f.file).add(target);
            resolvedAny = true;
          }
        }
      }
      if (!resolvedAny) {
        for (const [base, target] of uniqueBase) {
          if (target !== f.file && new RegExp(`\\b${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(line)) {
            edges.get(f.file).add(target);
          }
        }
      }
    });
  }
  return edges;
}

/** Kahn topo sort, dependencies first; ties and cycles keep the original (stable) order. */
function dependencyOrder(files) {
  const edges = dependencyEdges(files);
  const order = [];
  const placed = new Set();
  let remaining = files.map((f) => f.file);
  while (remaining.length > 0) {
    const ready = remaining.filter((f) => [...edges.get(f)].every((d) => placed.has(d)));
    const batch = ready.length > 0 ? ready : [remaining[0]]; // a cycle: break it in stable order
    for (const f of batch) placed.add(f);
    order.push(...batch);
    remaining = remaining.filter((f) => !placed.has(f));
  }
  const byFile = new Map(files.map((f) => [f.file, f]));
  return order.map((f) => byFile.get(f));
}

function packSequence(seq, maxLines) {
  const blocks = [];
  let cur = null;
  for (const f of seq) {
    const lines = f.text.split("\n").length;
    if (lines > maxLines) {
      if (cur) blocks.push(cur);
      blocks.push({ files: [f.file], lines, key: f.file, oversized: true });
      cur = null;
      continue;
    }
    if (!cur || cur.lines + lines > maxLines) {
      if (cur) blocks.push(cur);
      cur = { files: [f.file], lines, key: f.file };
    } else {
      cur.files.push(f.file);
      cur.lines += lines;
    }
  }
  if (cur) blocks.push(cur);
  return blocks;
}

/**
 * Plan the port as ordered blocks of source files. Deterministic from (sourceFiles, maxLines, attempts):
 * files are atomic; a single file over the cap becomes its own block, flagged; a block whose key carries
 * attempts > 0 (it failed a full run) is re-packed at maxLines/2^attempts — the operator's "if we misjudged
 * and the block grew, decompose it further", reproducible on every resume because the counter lives in the
 * persisted map.
 */
export function planPortBlocks(sourceFiles, { maxLines = DEFAULT_PORT_BLOCK_LINES, attempts = {}, surfaceByFile = null, sourceLang = null } = {}) {
  const files = (sourceFiles ?? []).filter((f) => f && typeof f.file === "string" && typeof f.text === "string");
  if (files.length === 0) return [];
  const seq = dependencyOrder(files);
  const base = packSequence(seq, maxLines);
  const byFile = new Map(files.map((f) => [f.file, f]));
  const out = [];
  for (const block of base) {
    const tries = Number(attempts?.[block.key]) || 0;
    if (tries > 0 && block.files.length > 1) {
      const finer = Math.max(500, Math.floor(maxLines / 2 ** tries));
      out.push(...packSequence(block.files.map((f) => byFile.get(f)), finer));
    } else {
      out.push(block);
    }
  }
  // OPERATOR QUESTION (after v3.98): "а большие файлы, которые больше блока?" A single file over the cap
  // used to be one flagged block that the attempts-split skipped (`files.length > 1`) — the "if it grew,
  // decompose further" promise died exactly where it mattered most. The file STAYS one block (a file is
  // atomic — the tester's §BD2 invariant holds), but the block gains PARTS: its public symbols, sliced into
  // ceil(lines/cap) groups, each part carrying its own gate step and test file. A red part halves the
  // slicing on the next resume via the same attempts counter. When the extractor knows no symbols for the
  // file, the block stays whole and flagged — undecidable is not evidence, stated rather than guessed.
  // QA v3.100 BI2 (the tester's own reproduction): their call passed no surfaceByFile and got 0 parts — a
  // planner that only works when the caller remembers an optional argument is a coupling waiting to bite
  // (the §3 lesson, one layer up). The planner is self-sufficient now: an explicit map wins, then an explicit
  // sourceLang, then the language inferred from the file's own extension — the texts are already in hand.
  const langByExt = (rel) => {
    const ext = (rel.match(/\.[A-Za-z]+$/) ?? [""])[0].toLowerCase();
    for (const [lang, cfg] of Object.entries(PORT_LANGUAGES)) if (cfg.exts.includes(ext)) return lang;
    return null;
  };
  const surfaceFor = (file) => {
    const fromMap = surfaceByFile?.get?.(file) ?? surfaceByFile?.[file];
    if (Array.isArray(fromMap)) return fromMap;
    const lang = sourceLang ?? langByExt(file);
    const f = byFile.get(file);
    return lang && f ? publicSurface(f.text, lang) : [];
  };
  for (const block of out) {
    if (!block.oversized) continue;
    const symbols = surfaceFor(block.files[0])
      .filter((s) => s && s.kind !== "type")
      .map((s) => s.name);
    if (symbols.length < 2) continue;
    const tries = Number(attempts?.[block.key]) || 0;
    const partCount = Math.min(symbols.length, Math.ceil(block.lines / maxLines) * 2 ** tries);
    if (partCount < 2) continue;
    const per = Math.ceil(symbols.length / partCount);
    block.parts = [];
    for (let i = 0; i < symbols.length; i += per) block.parts.push({ symbols: symbols.slice(i, i + per) });
  }
  return out;
}

// Per-target block test conventions: the path the directive names and the runner the gate step executes.
// Only targets whose runner needs no project scaffolding are listed — an absent entry means "no synthesized
// chain for this target" (the operator's own gate still applies), stated rather than guessed.
const BLOCK_RUNNERS = {
  javascript: { path: (i) => `reckon_port_tests/block_${i}.test.mjs`, command: (p) => `node --test ${p}` },
  typescript: { path: (i) => `reckon_port_tests/block_${i}.test.mjs`, command: (p) => `node --test ${p}` },
  python: { path: (i) => `reckon_port_tests/test_block_${i}.py`, command: (p) => `python ${p}` }
};

/**
 * The Go module's directory relative to the workspace root: "" when `go.mod` is at the root, a one-level
 * subdirectory when it lives there, null when it cannot be located or is AMBIGUOUS (two modules, and picking
 * one would be a guess). One level only — the bias is the same under-collection the rest of this module has.
 */
export function goModuleDir(workspaceRoot, { existsImpl = fs.existsSync, readdirImpl = fs.readdirSync } = {}) {
  if (!workspaceRoot) return null;
  try {
    if (existsImpl(path.join(workspaceRoot, "go.mod"))) return "";
    const found = [];
    for (const entry of readdirImpl(workspaceRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
      if (existsImpl(path.join(workspaceRoot, entry.name, "go.mod"))) found.push(entry.name);
      if (found.length > 1) return null; // two modules — undecidable, and undecidable is not a runner
    }
    return found.length === 1 ? found[0] : null;
  } catch {
    return null;
  }
}

/**
 * FEEDBACK (operator, after the ECM field run): every Go port ran DIRECTIVE-ONLY — *"no scaffolding-free test
 * runner for go"* — so the operator's own v3.97.0 direction, that acceptance of a large task cannot rest on one
 * gate, was unavailable for the language they actually port to. Go was the gap because it is the one target
 * whose test command depends on where `go.mod` is: a path outside the main module is not a package, so a fixed
 * `reckon_port_tests/` is wrong the moment the module sits in a subdirectory — which is exactly the field
 * layout (`go/go.mod`). `go -C <dir>` supplies the missing piece without a shell `cd`, whose `&&` is a parse
 * error in Windows PowerShell (v3.125.0, the same campaign).
 *
 * A block gets its OWN directory rather than a file in a shared one, because `go test <dir>` runs every test
 * file in that directory: with one directory, block 2's gate would pass on block 1's tests — a step that cannot
 * distinguish "this block works" from "an earlier block did".
 *
 * `moduleDir` is REQUIRED for go: without it there is no honest command, and `blockGate("go", n)` keeps
 * returning null exactly as it did before. The caller establishes it (and that `go` is on PATH) rather than
 * this function assuming a layout.
 *
 * MEASURED (harness BLOCK 30, Go 1.27.1, the field layout with go.mod one level down, driving the command strings
 * this function returns rather than retyped ones): a block directory that was NEVER written exits 1
 * (`[setup failed]`); a written block in its own package importing the ported code by module path compiles and
 * passes under `go -C`; a block whose test fails exits 1; and a directory that EXISTS but holds no test files also
 * exits 1 — stronger than v3.136.0 claimed, because `mkdir` alone does not satisfy a block. Block 1 stays green
 * while block 3 is red, so a directory per block is independent as intended. Still by documentation rather than
 * measurement: the 1.20 floor for `-C` (the failure mode is a clear `flag provided but not defined: -C`).
 */
export function blockGate(targetLang, index, { moduleDir = null } = {}) {
  const lang = String(targetLang ?? "").toLowerCase();
  const safe = String(index).replace(/\./g, "_");
  if (lang === "go") {
    if (moduleDir == null) return null;
    const dir = String(moduleDir).replace(/\\/g, "/").replace(/^\.?\/+|\/+$/g, "");
    const pkg = `reckon_port_tests/block_${safe}`;
    return {
      path: dir ? `${dir}/${pkg}/block_test.go` : `${pkg}/block_test.go`,
      command: dir ? `go -C ${dir} test ./${pkg}/` : `go test ./${pkg}/`,
      pkg: `block_${safe}`
    };
  }
  const r = BLOCK_RUNNERS[lang];
  if (!r) return null;
  const p = r.path(safe);
  return { path: p, command: r.command(p) };
}

/**
 * Synthesize the gate chain the operator direction asks for: one step per block — an oversized block's PARTS
 * each get their own step (`port-block-3.2`) — the product gate last. Returns null, and changes nothing, when
 * there is only one block, when the target has no scaffolding-free runner, or when the operator already gave
 * a multi-step chain (an explicit chain is their sequencing).
 */
export function synthesizePortGateChain({ blocks, targetLang, operatorChain, moduleDir = null } = {}) {
  if (!Array.isArray(blocks) || blocks.length < 2) return null;
  if (Array.isArray(operatorChain) && operatorChain.length > 1) return null;
  const steps = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const parts = Array.isArray(blocks[i].parts) && blocks[i].parts.length > 1 ? blocks[i].parts.length : 0;
    if (parts) {
      for (let p = 1; p <= parts; p += 1) {
        const g = blockGate(targetLang, `${i + 1}.${p}`, { moduleDir });
        if (!g) return null;
        steps.push({ name: `port-block-${i + 1}.${p}`, command: g.command });
      }
    } else {
      const g = blockGate(targetLang, i + 1, { moduleDir });
      if (!g) return null;
      steps.push({ name: `port-block-${i + 1}`, command: g.command });
    }
  }
  const product = Array.isArray(operatorChain) && operatorChain.length === 1 ? operatorChain[0] : null;
  if (product) steps.push({ name: product.name && product.name !== product.command ? product.name : "product", command: product.command });
  return steps;
}

/**
 * The directive that puts the plan in front of the model — blocks, exact test paths, and the sequence rule.
 * `gated: false` renders the DIRECTIVE-ONLY form (operator question after v3.98: "а если тестов нет?"):
 * when no scaffolding-free runner exists for the target, or the brief explicitly forbids tests, the
 * decomposition itself must survive — the sequencing discipline stays, the per-block gates are stated as
 * absent, and the operator's product gate remains the only objective check.
 */
export function renderPortBlocksBrief(blocks, targetLang, { gated = true, moduleDir = null } = {}) {
  const isGo = String(targetLang ?? "").toLowerCase() === "go";
  const lines = [
    "PORT BLOCKS — this migration is sized beyond one clean pass, so it is decomposed for you. The rules:",
    gated
      ? "1. Port the blocks IN ORDER. Do not touch a later block's files until the current block's gate step is green."
      : "1. Port the blocks IN ORDER. Do not start a later block until the current block's files are fully ported.",
    ...(gated
      ? [
          "2. For each block, port its files and write its test file at EXACTLY the path named below (self-running:",
          "   plain asserts / unittest.main() for python, node:test for javascript). The gate chain runs it — that",
          "   file green is what advances you to the next block.",
          ...(isGo
            ? [
                "   GO: each block's test file is its OWN package in its OWN directory — declare `package block_<n>`",
                "   (matching the directory name) and import the code you ported by the module path declared in",
                "   go.mod. The gate runs that directory alone, so a test left in another block's directory does",
                "   not count for this one."
              ]
            : []),
          "3. Tests must exercise the block's PUBLIC symbols against behaviour derived from the source (the source is",
          "   the oracle) — not restate the implementation."
        ]
      : [
          "2. No per-block gate could be synthesized for this target (no scaffolding-free test runner, or tests",
          "   were explicitly declined) — the block list below is the WORK PLAN, and the product gate at the end",
          "   is the only objective check. State per block, in your summary, what was ported and what remains."
        ]),
    "4. If a block turns out larger than it looks, say so plainly and finish what fits — the next resume will",
    "   split that block automatically.",
    ""
  ];
  blocks.forEach((b, i) => {
    lines.push(`Block ${i + 1} (~${b.lines} source lines)${b.oversized ? " [single oversized file]" : ""}: ${b.files.join(", ")}`);
    if (Array.isArray(b.parts) && b.parts.length > 1) {
      b.parts.forEach((part, p) => {
        const g = gated ? blockGate(targetLang, `${i + 1}.${p + 1}`, { moduleDir }) : null;
        lines.push(`  Part ${i + 1}.${p + 1} — symbols: ${part.symbols.join(", ")}`);
        if (g) lines.push(`    test file: ${g.path}   gate step: ${g.command}`);
      });
    } else if (gated) {
      const g = blockGate(targetLang, i + 1, { moduleDir });
      if (g) lines.push(`  test file: ${g.path}   gate step: ${g.command}`);
    }
  });
  return lines.join("\n");
}

/** Bump the attempts counter for the block whose gate step failed — read-modify-write, tolerant. */
export function bumpBlockAttempt(workspaceRoot, blockKey) {
  try {
    const file = migrationMapPath(workspaceRoot);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    data.blockAttempts = data.blockAttempts && typeof data.blockAttempts === "object" ? data.blockAttempts : {};
    data.blockAttempts[blockKey] = (Number(data.blockAttempts[blockKey]) || 0) + 1;
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return data.blockAttempts[blockKey];
  } catch {
    return null;
  }
}

export function readBlockAttempts(workspaceRoot) {
  try {
    const data = JSON.parse(fs.readFileSync(migrationMapPath(workspaceRoot), "utf8"));
    return data?.blockAttempts && typeof data.blockAttempts === "object" ? data.blockAttempts : {};
  } catch {
    return {};
  }
}

// WHY (OpenResearch repair cap): a block that fails exactly as an earlier block failed is the same
// setup problem — splitting it into parts will not change that. Persist the failure signature so a
// later red block can recognise the duplicate and skip the bump/split.
export function recordBlockFailure(workspaceRoot, blockKey, signature) {
  try {
    const file = migrationMapPath(workspaceRoot);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    data.blockFailures = data.blockFailures && typeof data.blockFailures === "object" ? data.blockFailures : {};
    data.blockFailures[blockKey] = { hash: signature?.hash ?? null, step: signature?.step ?? null };
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return data.blockFailures[blockKey];
  } catch {
    return null;
  }
}

/** Return the key of another block that recorded the same failure hash, or null. */
export function blockWithSameFailure(workspaceRoot, blockKey, hash) {
  try {
    const data = JSON.parse(fs.readFileSync(migrationMapPath(workspaceRoot), "utf8"));
    const failures = data?.blockFailures;
    if (!failures || typeof failures !== "object" || !hash) return null;
    for (const [k, v] of Object.entries(failures)) {
      if (k !== blockKey && v && v.hash === hash) return k;
    }
    return null;
  } catch {
    return null;
  }
}

/** Record the current plan in the persisted map so the operator can see the decomposition. */
export function writeBlocksSection(workspaceRoot, blocks) {
  try {
    const file = migrationMapPath(workspaceRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let data = {};
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
    } catch {
      // fresh map
    }
    data.blocks = blocks.map((b, i) => ({
      n: i + 1,
      ...(Number.isFinite(b.lines) ? { lines: b.lines } : {}),
      ...(Array.isArray(b.files) ? { files: b.files } : {}),
      ...(Array.isArray(b.units) ? { units: b.units } : {}),
      ...(b.oversized ? { oversized: true } : {}),
      ...(b.prototype ? { prototype: true } : {})
    }));
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  } catch {
    // best-effort
  }
}

// --- persistence -------------------------------------------------------------------------------------------------
// The field ask, verbatim: continue "без потери карты методов". The map is written on every finish attempt —
// held or not — so a cut-off run leaves the coverage state on disk for the resume and for the operator.

export const migrationMapPath = (workspaceRoot) => path.join(workspaceRoot, ".reckon", "migration-map.json");

export function writeMigrationMap(workspaceRoot, { source, target, reconciled }) {
  try {
    const file = migrationMapPath(workspaceRoot);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Block decomposition state (v3.97.0) survives the rebuild: the plan is the operator's visibility into
    // the sequence, and the attempts counter is what makes the re-decomposition deterministic on resume.
    let carried = {};
    try {
      const prev = JSON.parse(fs.readFileSync(file, "utf8"));
      if (prev && typeof prev === "object") {
        if (Array.isArray(prev.blocks)) carried.blocks = prev.blocks;
        if (prev.blockAttempts && typeof prev.blockAttempts === "object") carried.blockAttempts = prev.blockAttempts;
      }
    } catch {
      // no previous map, or unreadable — nothing to carry
    }
    const payload = {
      ...carried,
      source,
      target,
      updated: new Date().toISOString(),
      ported: reconciled.ported,
      skipped: reconciled.skipped,
      missing: reconciled.missing.length,
      hollow: (reconciled.hollow ?? []).length,
      ...(reconciled.types ? { types: reconciled.types } : {}),
      entries: reconciled.entries.map(({ name, kind, file: f, status, target: t, reason, via, note, hollow, thin, delegatesTo }) => ({
        name, kind, file: f, status, ...(t ? { target: t } : {}), ...(delegatesTo ? { delegatesTo } : {}), ...(reason ? { reason } : {}), ...(via ? { via } : {}), ...(note ? { note } : {}), ...(hollow ? { hollow: true } : {}), ...(thin ? { thin: true } : {})
      })),
      // v3.158.0 (L3): the contract literals ride in the same record, so a quoted declaration accepted once is
      // read back on the next attempt like a symbol's — v3.151.0's rule, one layer over.
      ...(reconciled.contract
        ? {
            contract: reconciled.contract.entries.map(({ literal, file: f, status, target: t, via, reason, note }) => ({
              literal, file: f, status, ...(t ? { target: t } : {}), ...(via ? { via } : {}), ...(reason ? { reason } : {}), ...(note ? { note } : {})
            }))
          }
        : {})
    };
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    return file;
  } catch {
    return null; // best-effort — the hold's decision never depends on the write
  }
}

/** The map on disk, or null. Never throws: the hold's decision must not depend on a readable file. */
export function readMigrationMap(workspaceRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(migrationMapPath(workspaceRoot), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// v3.151.0 (field, ECM port — three runs, 26 coverage refusals): declarations were read from the CURRENT finish
// summary only, so every attempt had to restate every one of them, and an attempt that restated fewer sent the
// count back UP (10 -> 20, 1 -> 20). The model wrote the rule down for itself — "the engine reads only the
// CURRENT summary — I must declare all 20 remaining symbols in one finish" — and the second run opened by
// re-declaring twenty lines it had already declared. A declaration is a fact about the port, not about one
// finish attempt: once accepted it is in the map, and the map is what the next attempt reads first.
/** The declarations an earlier finish already recorded in the map — same direction only, else nothing. */
export function recordedDeclarations(map, { source = null, target = null } = {}) {
  const skips = new Map();
  const maps = new Map();
  if (!map || !Array.isArray(map.entries)) return { skips, maps };
  if ((source && map.source !== source) || (target && map.target !== target)) return { skips, maps };
  for (const e of map.entries) {
    const lower = String(e?.name ?? "").toLowerCase();
    if (!lower) continue;
    if (e.status === "skipped") skips.set(lower, String(e.reason ?? "(no reason given)"));
    else if (e.status === "ported" && e.via === "PORT-MAP" && typeof e.target === "string" && e.target) maps.set(lower, e.target);
  }
  // The contract literals' declarations (v3.158.0), keyed the way the parser keys a quoted name.
  for (const c of Array.isArray(map.contract) ? map.contract : []) {
    const lower = String(c?.literal ?? "").toLowerCase();
    if (!lower || c.status !== "declared") continue;
    if (c.via === "PORT-SKIP") skips.set(lower, String(c.reason ?? "(no reason given)"));
    else if (c.via === "PORT-MAP" && typeof c.target === "string" && c.target) maps.set(lower, c.target);
  }
  return { skips, maps };
}

/** Recorded declarations under the current summary's — the current attempt wins where both speak. */
export function mergeDeclarations(recorded, current) {
  return {
    skips: new Map([...(recorded?.skips ?? new Map()), ...(current?.skips ?? new Map())]),
    maps: new Map([...(recorded?.maps ?? new Map()), ...(current?.maps ?? new Map())])
  };
}

/**
 * The declarations the engine ACCEPTED, for the report. Field, ECM port run 1: the engine took eleven
 * PORT-SKIPs from the model's chat message, printed a one-line summary as the final output, and the operator's
 * agent — reading only that — concluded twenty symbols were still undeclared and ordered a second run. What
 * the engine accepts, the operator sees, from the engine's own record rather than the model's prose.
 */
export function portDeclarationLines(portMap, { cap = 40 } = {}) {
  if (!portMap) return [];
  const lines = [];
  const group = (title, items, render) => {
    if (!Array.isArray(items) || items.length === 0) return;
    lines.push(`   ${title} (${items.length}):`);
    for (const item of items.slice(0, cap)) lines.push(`     · ${render(item)}`);
    if (items.length > cap) lines.push(`     · … and ${items.length - cap} more, in the map`);
  };
  group("Declared skips", portMap.skips, (s) => `${s.name} — ${s.reason}`);
  group("Declared renames", portMap.maps, (m) => `${m.name} -> ${m.target}`);
  group("Resolved through an alias", portMap.aliases, (a) => `${a.name} -> ${a.target}, which only delegates to ${a.delegatesTo}`);
  return lines;
}

/** One footer line: `Port coverage: 34/36 ported · 1 skipped (declared) · java → go`. */
export function portCoverageLine(portMap) {
  if (!portMap) return null;
  const total = portMap.ported + portMap.skipped + (portMap.missingCount ?? portMap.missing?.length ?? 0);
  const missing = portMap.missingCount ?? portMap.missing?.length ?? 0;
  const parts = [`Port coverage: ${portMap.ported}/${total} ported`];
  if (portMap.skipped > 0) parts.push(`${portMap.skipped} skipped (declared)`);
  if (missing > 0) parts.push(`${missing} MISSING`);
  // v3.158.0: the contract layer as a fraction beside the operations — it used to be an advisory count.
  if (portMap.contract && portMap.contract.total > 0) {
    const c = portMap.contract;
    parts.push(`contract ${c.met + c.declared}/${c.total}${c.declared ? ` (${c.declared} declared)` : ""}${c.open ? ` · ${c.open} unmatched` : ""}`);
  }
  // The denominator is OPERATIONS. The run announced "133 public symbols" and reported "99/107", and the 26
  // between were types dropped in silence; they are named here instead.
  if (portMap.types?.notGated > 0) parts.push(`${portMap.types.notGated} type(s) not gated`);
  // v3.159.0 (L1): …except the ones a ported operation's signature names — those are the shape of the call.
  // v3.167.0: as a fraction, counting the sibling artifact's types the signatures name, with the framework ones
  // the engine abstains on beside it — the field run's footer said `types 3/4` about a surface naming 53.
  const rt = portMap.referencedTypes;
  if (rt && rt.total > 0) {
    const bits = [];
    if (rt.declared) bits.push(`${rt.declared} declared`);
    if (rt.framework) bits.push(`${rt.framework} framework, not judged`);
    parts.push(`signature types ${rt.met + rt.declared}/${rt.total}${bits.length ? ` (${bits.join(", ")})` : ""}${rt.open > 0 ? ` · ${rt.open} with no typed counterpart: ${(rt.missing ?? []).slice(0, 6).join(", ")}` : ""}`);
  } else if (rt && rt.framework > 0) {
    parts.push(`${rt.framework} framework type(s) in signatures, not judged`);
  }
  if (portMap.unreadFields?.total > 0) parts.push(`${portMap.unreadFields.total} ported field(s) the target never reads: ${(portMap.unreadFields.names ?? []).slice(0, 4).join(", ")}`);
  // v3.169.0 (L7): the wire shape per operation, as a fraction; the operations off the source's wire by name.
  if (portMap.wire && portMap.wire.total > 0) {
    const w = portMap.wire;
    parts.push(`wire ${w.met + w.declared}/${w.total}${w.declared ? ` (${w.declared} declared)` : ""}${w.open > 0 ? ` · ${(w.offOps ?? []).length} op(s) off the source's wire: ${(w.offOps ?? []).slice(0, 5).join(", ")}` : ""}${w.abstainedOps ? ` · ${w.abstainedOps} op(s) not judged` : ""}`);
  }
  parts.push(`${portMap.source} → ${portMap.target}`);
  return parts.join(" · ");
}
