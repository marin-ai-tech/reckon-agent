// SPDX-License-Identifier: AGPL-3.0-or-later
// INVISIBLE AND CONFUSABLE CHARACTERS IN WRITTEN SOURCE (ADOPTED FROM skalesapp/skales, inverted).
//
// skales ships a "remove invisible characters" toggle — "the zero-width spaces, text-direction marks and unusual
// spaces a model leaves behind" — and is explicit that "code blocks and inline code are never touched by any of
// them". For a chat app that scoping is right: there the characters are cosmetic. For us code is the ONLY thing
// that matters, and there they are not cosmetic at all.
//
// WHY THIS IS NOT HYPOTHETICAL, all verified in this repository before the module was written:
//
//   * Our own model emits them. render.mjs carries a whole scrubber for DeepSeek's <|DSML|> tool-call markers,
//     and that bar is not an ASCII pipe: it is U+FF5C FULLWIDTH VERTICAL LINE. We already knew the model types
//     fullwidth punctuation - and we only cleaned it out of the CHAT STREAM. Nothing looked at the files it writes.
//   * A raw NUL erases a file from every text tool while it still compiles. `core/scripts/lib/project-memory.mjs`
//     used a literal U+0000 as a Map-key separator, and `rg "SEED_MIN_COCHANGES"` over this repo returned NOTHING
//     for a symbol defined and used in that file. Worse, it is not just the operator's grep: `isProbablyText()`
//     treats a NUL byte as binary, so the file is silently skipped by this agent's OWN `search_text` (agent.mjs)
//     and rendered as "(skipped: binary file)" in the review context (git.mjs) — the reviewer never sees it.
//   * They are hard syntax errors. Python: `invalid non-printable character U+00A0` / `U+200B`.
//   * No scanner in this engine looked at character classes at all (no `codePointAt`/`charCodeAt` in any *-scan).
//
// TWO SEVERITIES, split on one principle: does a lossless correct alternative always exist?
//
//   BLOCKING (control, bidi) — a raw C0 byte or a bidirectional override has NO legitimate raw form in source: the
//     escape (a literal backslash-u sequence in the source) produces the identical value at runtime and stays
//     reviewable. Bidi overrides are the "Trojan Source" class (CVE-2021-42574): the code DISPLAYS differently
//     from how it EXECUTES.
//   WARNING (invisible, space, fullwidth) — these DO have legitimate raw uses: a ZWJ in an emoji sequence, an NBSP
//     in a UI string, fullwidth punctuation inside CJK text. Judgement is required, so the write lands and the
//     model is told what it just typed, in the same turn, while it can still fix it cheaply.
//
// Only what the edit INTRODUCES is reported: a file that already contained the character keeps it, or the guard
// would deadlock every future edit to that file.

const C0_ALLOWED = new Set([0x09, 0x0a, 0x0d]); // tab, LF, CR

const BIDI = new Set([0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);
const INVISIBLE = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
const EXOTIC_SPACE = new Set([0x00a0, 0x1680, 0x202f, 0x205f, 0x3000]);

const NAMES = new Map([
  [0x0000, "NULL"],
  [0x0008, "BACKSPACE"],
  [0x000b, "LINE TABULATION"],
  [0x000c, "FORM FEED"],
  [0x001b, "ESCAPE"],
  [0x007f, "DELETE"],
  [0x00a0, "NO-BREAK SPACE"],
  [0x00ad, "SOFT HYPHEN"],
  [0x1680, "OGHAM SPACE MARK"],
  [0x200b, "ZERO WIDTH SPACE"],
  [0x200c, "ZERO WIDTH NON-JOINER"],
  [0x200d, "ZERO WIDTH JOINER"],
  [0x200e, "LEFT-TO-RIGHT MARK"],
  [0x200f, "RIGHT-TO-LEFT MARK"],
  [0x202a, "LEFT-TO-RIGHT EMBEDDING"],
  [0x202b, "RIGHT-TO-LEFT EMBEDDING"],
  [0x202c, "POP DIRECTIONAL FORMATTING"],
  [0x202d, "LEFT-TO-RIGHT OVERRIDE"],
  [0x202e, "RIGHT-TO-LEFT OVERRIDE"],
  [0x202f, "NARROW NO-BREAK SPACE"],
  [0x205f, "MEDIUM MATHEMATICAL SPACE"],
  [0x2060, "WORD JOINER"],
  [0x2066, "LEFT-TO-RIGHT ISOLATE"],
  [0x2067, "RIGHT-TO-LEFT ISOLATE"],
  [0x2068, "FIRST STRONG ISOLATE"],
  [0x2069, "POP DIRECTIONAL ISOLATE"],
  [0x3000, "IDEOGRAPHIC SPACE"],
  [0xfeff, "ZERO WIDTH NO-BREAK SPACE (BOM)"]
]);

export function charName(cp) {
  if (NAMES.has(cp)) return NAMES.get(cp);
  if (cp >= 0xff01 && cp <= 0xff5e) return `FULLWIDTH "${String.fromCodePoint(cp - 0xfee0)}"`;
  if (cp >= 0x2000 && cp <= 0x200a) return "EN/EM-CLASS SPACE";
  if (cp < 0x20) return "CONTROL";
  return "UNKNOWN";
}

/** The class a codepoint belongs to, or null when it is ordinary text. */
export function charClass(cp) {
  if (cp < 0x20 || cp === 0x7f) return C0_ALLOWED.has(cp) ? null : "control";
  if (BIDI.has(cp)) return "bidi";
  if (INVISIBLE.has(cp)) return "invisible";
  if (EXOTIC_SPACE.has(cp) || (cp >= 0x2000 && cp <= 0x200a)) return "space";
  if (cp >= 0xff01 && cp <= 0xff5e) return "fullwidth";
  return null;
}

// A raw control byte or a bidi override is never the right way to write source. Everything else needs a human.
export const BLOCKING_CLASSES = new Set(["control", "bidi"]);

// Files whose bytes are meant to be read as text by humans and tools. A `.bin`/`.png`/unknown extension is exempt
// entirely — an agent writing a binary fixture is doing something else.
const TEXT_EXT =
  /\.(mjs|cjs|js|jsx|ts|tsx|py|pyi|rb|go|rs|java|kt|kts|swift|m|mm|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|ps1|psm1|sql|json|jsonc|ya?ml|toml|ini|cfg|conf|xml|html|htm|css|scss|sass|less|md|markdown|mdx|txt|rst|adoc|csv|tsv|env|gradle|proto|graphql|gql|vue|svelte|astro|tf|dockerfile|makefile|lua|pl|r|jl|dart|ex|exs|erl|hs|clj|scala|groovy|bat|cmd)$/i;

// The narrower set where an exotic space or fullwidth bracket is a defect rather than prose. Markdown, plain text
// and CSV live outside it: an em space or a fullwidth colon in documentation is someone writing, not a bug.
const CODE_EXT =
  /\.(mjs|cjs|js|jsx|ts|tsx|py|pyi|rb|go|rs|java|kt|kts|swift|m|mm|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|ps1|psm1|sql|json|jsonc|ya?ml|toml|gradle|proto|graphql|gql|vue|svelte|astro|tf|lua|pl|r|jl|dart|ex|exs|erl|hs|clj|scala|groovy|bat|cmd)$/i;

export function isTextPath(relPath) {
  const p = String(relPath ?? "");
  return TEXT_EXT.test(p) || /(^|[/\\])(Dockerfile|Makefile|\.gitignore|\.env)[^/\\]*$/i.test(p);
}

export function isCodePath(relPath) {
  return CODE_EXT.test(String(relPath ?? ""));
}

// Per-codepoint occurrence counts, so "what this edit INTRODUCED" is a subtraction rather than a diff.
function countOffenders(text) {
  const counts = new Map();
  for (const ch of String(text ?? "")) {
    const cp = ch.codePointAt(0);
    if (!charClass(cp)) continue;
    counts.set(cp, (counts.get(cp) ?? 0) + 1);
  }
  return counts;
}

/**
 * Offending characters `next` introduces over `previous`, scoped to what the path's file type makes meaningful.
 * Returns [{ cls, cp, name, count, line, column }] — line/column point at the FIRST introduced occurrence.
 * `previous` of null means a new file: everything counts.
 */
export function charsetViolations(next, { previous = null, path: relPath = "" } = {}) {
  const text = String(next ?? "");
  if (!text || !isTextPath(relPath)) return [];
  const code = isCodePath(relPath);
  const before = previous == null ? new Map() : countOffenders(previous);
  const after = countOffenders(text);
  const introduced = new Map();
  for (const [cp, n] of after) {
    const delta = n - (before.get(cp) ?? 0);
    if (delta > 0) introduced.set(cp, delta);
  }
  if (introduced.size === 0) return [];

  // Locate each introduced codepoint's first occurrence, for a message that points somewhere.
  const positions = new Map();
  let line = 1;
  let column = 1;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (introduced.has(cp) && !positions.has(cp)) positions.set(cp, { line, column });
    if (ch === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }

  const out = [];
  for (const [cp, count] of introduced) {
    const cls = charClass(cp);
    // A BOM at the very start of a file is a legitimate encoding mark, not a stray invisible character.
    if (cp === 0xfeff && text.codePointAt(0) === 0xfeff && count === 1) continue;
    if (!BLOCKING_CLASSES.has(cls) && !code) continue; // prose may legitimately hold these
    const at = positions.get(cp) ?? { line: 1, column: 1 };
    out.push({ cls, cp, name: charName(cp), count, line: at.line, column: at.column });
  }
  return out.sort((a, b) => a.line - b.line || a.cp - b.cp);
}

/** Only the lines a unified diff ADDS — the sole part of a patch that introduces anything. */
export function patchAddedText(patch) {
  return String(patch ?? "")
    .split("\n")
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
    .map((l) => l.slice(1))
    .join("\n");
}

/**
 * Added lines grouped by the file each hunk targets: [{ path, added }]. apply_patch shells out to `git apply`, so
 * there is no post-write content to inspect — the patch text is the only place to look, and attributing added
 * lines to the RIGHT file is what makes the per-extension scoping (and the message's line numbers) mean anything.
 */
export function patchAddedByFile(patch) {
  const out = [];
  let current = null;
  for (const line of String(patch ?? "").split("\n")) {
    const header = /^\+\+\+ (?:b\/)?(.+?)\s*$/.exec(line);
    if (header) {
      current = header[1] === "/dev/null" ? null : { path: header[1], added: [] };
      if (current) out.push(current);
      continue;
    }
    if (/^(?:---|diff |index |@@)/.test(line)) continue;
    if (current && line.startsWith("+")) current.added.push(line.slice(1));
  }
  return out.map((f) => ({ path: f.path, added: f.added.join("\n") })).filter((f) => f.added);
}

const asU = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
const escapeFor = (cp) => (cp > 0xffff ? `\\u{${cp.toString(16)}}` : `\\u${cp.toString(16).padStart(4, "0")}`);

/**
 * The rejection message for the blocking classes, or null when nothing blocks. Names the character, where it is,
 * what it costs, and the exact lossless alternative — a guard the model cannot act on is just a wall.
 */
export function charsetRejection(relPath, violations) {
  const blocking = (violations ?? []).filter((v) => BLOCKING_CLASSES.has(v.cls));
  if (blocking.length === 0) return null;
  const first = blocking[0];
  const rest = blocking.length > 1 ? ` (+${blocking.length - 1} more offending character(s) in this content)` : "";
  const harm =
    first.cls === "control"
      ? "A raw control byte makes the whole file invisible to text tooling while it still compiles: ripgrep and grep " +
        "report it as binary and skip it, this agent's own search_text skips it silently, and the review context " +
        "renders it as \"(skipped: binary file)\" — the reviewer never sees the file at all."
      : "A bidirectional override makes the source DISPLAY differently from how it EXECUTES — the Trojan Source " +
        "class (CVE-2021-42574). No reviewer can see what this code actually does.";
  return (
    `Write rejected: this content puts a raw ${first.cls === "control" ? "control character" : "bidirectional control character"} ` +
    `${asU(first.cp)} ${first.name} into ${relPath} at line ${first.line}, column ${first.column}${rest}. ` +
    `${harm} ` +
    `Write it as an ESCAPE instead — \`${escapeFor(first.cp)}\` inside a string literal produces the identical ` +
    "value at runtime and stays visible to every tool and reviewer. If you need the raw byte in a data file, " +
    "give the file an extension that is not source (this guard only covers text/source files)."
  );
}

/**
 * The advisory note for the non-blocking classes, or null. Returned with a SUCCESSFUL write so the model sees what
 * it typed while the context is still cheap — these characters have legitimate uses, so they are never a refusal.
 */
export function charsetWarning(relPath, violations) {
  const soft = (violations ?? []).filter((v) => !BLOCKING_CLASSES.has(v.cls));
  if (soft.length === 0) return null;
  const listed = soft
    .slice(0, 4)
    .map((v) => `${asU(v.cp)} ${v.name}${v.count > 1 ? ` x${v.count}` : ""} (line ${v.line})`)
    .join(", ");
  const more = soft.length > 4 ? `, +${soft.length - 4} more` : "";
  const fullwidth = soft.some((v) => v.cls === "fullwidth");
  return (
    `Heads-up: this write introduced ${soft.length} non-ASCII character(s) into ${relPath} that are easy to miss — ` +
    `${listed}${more}. ` +
    (fullwidth
      ? `Fullwidth punctuation looks like ASCII in most fonts but is a different character: \`${String.fromCodePoint(0xff08)}\` is not \`(\`, and it ` +
        "is a syntax error in every language here. "
      : "An invisible or exotic space is a syntax error in Python and a silent bug elsewhere. ") +
    "If these were meant to be ordinary ASCII, fix them now — they are far cheaper to find here than in a gate " +
    "failure. If they are intentional (CJK text, an emoji sequence, a deliberate separator), leave them."
  );
}

/**
 * One call for a write site: `{ error }` when the content must be refused, `{ warning }` when it lands with a note,
 * or `{}` when it is clean. Never throws — a fault in the guard must not block a legitimate write.
 */
export function guardWrittenContent(relPath, next, previous = null) {
  try {
    const violations = charsetViolations(next, { previous, path: relPath });
    if (violations.length === 0) return {};
    const error = charsetRejection(relPath, violations);
    if (error) return { error, violations };
    return { warning: charsetWarning(relPath, violations), violations };
  } catch {
    return {};
  }
}
