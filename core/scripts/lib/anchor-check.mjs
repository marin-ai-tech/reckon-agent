// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK DC5: when a task explicitly names a concrete file/path that is NOT on disk, the agent silently
// falls back to search_text and can HALLUCINATE the surrounding repo structure (smoke run: asked to read a
// root CLAUDE.md that lives only in the host's injected rules, the agent invented monorepo subprojects).
// Cheap safeguard: detect the named paths up front, and if any are absent, tell the agent so it states the
// absence instead of reconstructing structure from guesses. Provider-agnostic; the class is most visible
// where context lives outside the disk (e.g. Cursor rules), but it's the same class in Claude Code.

// File extensions we treat as a concrete file reference. A bare directory or a non-file token (e.g.
// `node:assert/strict`) is intentionally NOT matched — requiring an extension keeps false positives low.
const PATHY_EXT =
  /\.(md|markdown|txt|mjs|cjs|jsx?|tsx?|json5?|jsonc|ya?ml|toml|ini|cfg|conf|env|lock|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|php|swift|scala|sh|bash|zsh|sql|html?|css|scss|sass|less|xml|svg|vue|svelte|astro|gradle|mk|dockerfile)$/i;

// v3.173.0 (field, project A run 1): a brief that writes `plugins/review-assistant/{fieldtrial-plugin.json,
// index.js, runner.js}` names three paths, and the scanner below read each member as a bare name — six of the
// eleven "not on disk" flags that run printed. Every `prefix{a, b}suffix` group is expanded into its members
// before anything looks for paths; protected-paths.mjs reads its FORBIDDEN block through this too.
//
// Only a list of path members is a group: names of at most 400 characters split by commas, one level of nesting.
// A brief also carries JSON, and `{"line":1,"text":"x"}` was read as such a list with the neighbouring objects as
// its prefix and suffix, so every pass multiplied the text until the run died with `Invalid string length`. A
// quote, a colon or a space inside a member means it is not a list. A comma outside a group and a double quote end
// the word a group belongs to, so a neighbour is never copied into the members.
const groupOf = (member) => String.raw`\{[^\S\n]*(?:${member}{1,400}[^\S\n]*)?(?:,[^\S\n]*(?:${member}{1,400}[^\S\n]*)?)*\}`;
const MEMBER_CHAR = "[^\\s{},:\"'`<>|]";
const FLAT_GROUP = groupOf(MEMBER_CHAR);
const GROUP = groupOf(`(?:${MEMBER_CHAR}|${FLAT_GROUP})`);
const GROUP_RE = new RegExp(GROUP, "g");
const WORD_RE = new RegExp(String.raw`(?:[^\s{},"]+|${GROUP})+`, "g");
const MEMBER_RE = new RegExp(`(?:${MEMBER_CHAR}|${FLAT_GROUP})+`, "g");
// `{a,b}{a,b}…` is a legitimate product that doubles with every group. All expansions of one text together may add
// this many characters; a word that does not fit stays as the brief wrote it.
export const BRACE_EXPANSION_LIMIT = 64 * 1024;

/** Every path one word stands for, or null when they need more than `room` characters. */
function expandWord(word, room) {
  let rows = [""];
  let last = 0;
  const total = (list) => list.reduce((n, x) => n + x.length + 1, 0);
  const append = (tails) => {
    if (rows.length * total(tails) + tails.length * total(rows) > room) return false;
    rows = rows.flatMap((row) => tails.map((tail) => row + tail));
    return true;
  };
  for (const g of word.matchAll(GROUP_RE)) {
    const members = [];
    for (const [member] of g[0].slice(1, -1).matchAll(MEMBER_RE)) {
      const paths = member.includes("{") ? expandWord(member, room) : [member];
      if (!paths) return null;
      for (const path of paths) members.push(path);
    }
    if (!append([word.slice(last, g.index)]) || !append(members.length > 0 ? members : [g[0]])) return null;
    last = g.index + g[0].length;
  }
  return append([word.slice(last)]) ? rows : null;
}

/** The text cut at its brace lists: `{ text, mention }`, `mention` being the list as written, null for the rest. */
function braceSegments(s) {
  const segments = [];
  let last = 0;
  let room = BRACE_EXPANSION_LIMIT;
  for (const m of s.matchAll(WORD_RE)) {
    if (!m[0].includes("{")) continue;
    const text = expandWord(m[0], room + m[0].length)?.join(" ");
    if (text === undefined || text === m[0]) continue;
    room -= Math.max(0, text.length - m[0].length);
    if (m.index > last) segments.push({ text: s.slice(last, m.index), mention: null });
    segments.push({ text, mention: m[0] });
    last = m.index + m[0].length;
  }
  if (last < s.length) segments.push({ text: s.slice(last), mention: null });
  return segments;
}

/** The text with every brace list written out; at most BRACE_EXPANSION_LIMIT characters longer than it came. */
export function expandBraceLists(text) {
  return braceSegments(String(text ?? "")).map((seg) => seg.text).join("");
}

// The path tokens in one stretch of text — the DC5 scanner, unchanged.
function scanPathTokens(s) {
  const out = [];
  // FEEDBACK (field, Java->Go port): the class below had no `:`, so a Windows absolute path matched from
  // AFTER the drive letter and `D:\work\…\Client.java` was reported as `\work\…\Client.java`.
  // The optional `[A-Za-z]:` prefix keeps the drive; URLs are already blanked above, so it cannot swallow one.
  for (const m of s.matchAll(/(?:[A-Za-z]:)?[\w.@~/\\-]*[\w@~-]\.[A-Za-z0-9]{1,8}/g)) {
    let t = m[0].trim();
    // strip surrounding markup/punctuation the regex may have caught
    t = t.replace(/^[`'"(<[]+/, "").replace(/[`'")>\].,;:]+$/, "").replace(/^\.[/\\]/, "");
    if (!t || t.length > 200) continue;
    if (/^[a-z]+:\/\//i.test(t)) continue; // URLs
    if (!PATHY_EXT.test(t)) continue;
    out.push(t);
  }
  return out;
}

/**
 * Extract concrete file paths a task explicitly references, each with the MENTION the brief wrote — `[{ path,
 * mention }]`. High-signal by design: only tokens that end in a known file extension (with or without directory
 * parts), so `CLAUDE.md` and `companion-dashboard/README.md` are caught while prose and bare directory/scheme
 * tokens are not. A brace group is ONE mention: its members are the paths, and anything that asks how the brief
 * wrote a path (the create-word check) sees the group as written, since «новый» stands before the group once.
 */
export function extractReferencedPathsDetailed(text) {
  const out = [];
  const seen = new Set();
  // Blank out URLs first so a `https://host/x.html` doesn't leave a path-like `//host/x.html` token.
  const s = String(text ?? "").replace(/[a-z][\w+.-]*:\/\/\S+/gi, " ");
  for (const seg of braceSegments(s)) {
    const mention = seg.mention?.replace(/^[`'"(<[]+/, "").replace(/[`'")>\].,;:]+$/, "");
    for (const t of scanPathTokens(seg.text)) {
      if (seen.has(t)) continue;
      seen.add(t);
      out.push({ path: t, mention: mention ?? t });
    }
  }
  return out;
}

/** The referenced paths as strings — what the DC5 callers and tests read. */
export function extractReferencedPaths(text) {
  return extractReferencedPathsDetailed(text).map((r) => r.path);
}

/** Is this an absolute path — a drive letter, a UNC share, or a POSIX root? */
export function isAbsolutePath(p) {
  const t = String(p ?? "");
  return /^[A-Za-z]:[/\\]/.test(t) || /^[/\\][/\\]/.test(t) || /^\//.test(t);
}

/**
 * Where a referenced path should be looked for. An absolute path is checked AS ITSELF — joining it to the
 * workspace root is what turned an existing file into a phantom. A relative one is resolved against the root.
 */
export function resolveReferencedPath(rel, workspaceRoot, join) {
  return isAbsolutePath(rel) ? String(rel) : join(workspaceRoot, rel);
}

/**
 * Does the brief ask the RUN to produce this path, rather than to read it?
 *
 * The field report flagged `README.md` among "29 referenced paths not on disk" — the brief named it only as a
 * deliverable. Counting an output as a missing input is a false alarm that costs the operator trust in the
 * whole list. Matched on the words immediately around the mention, not on the brief as a whole, so a task that
 * both creates one file and reads another is not blanket-excused.
 */
// v3.173.0 (field, project A run 1): «новый plugins/review-assistant/{…}» — six files asked for, six
// reported absent. The verbs were English and `\w`-bounded: `new` was not among them, and «новый» could not match
// at all, because JS `\w` and `\b` are ASCII (the dead-Cyrillic class of v3.141.0). Stems bounded by letters of
// any script, English and Russian side by side; `rel` is the MENTION as the brief wrote it (a brace group is one).
const CREATE_VERBS = String.raw`creat\p{L}*|produc\p{L}*|generat\p{L}*|writ\p{L}*|add|new|emit|output|deliver\p{L}*|scaffold\p{L}*|нов\p{L}*|созда\p{L}*|напи\p{L}*|добав\p{L}*|сгенерир\p{L}*|сформир\p{L}*|выпус\p{L}*|результат\p{L}*|артефакт\p{L}*|поставк\p{L}*`;
const CREATE_BEFORE_RE = new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${CREATE_VERBS})(?![\p{L}\p{N}_])[^.\n]{0,60}$`, "iu");
export function briefAsksToCreate(text, rel) {
  const brief = String(text ?? "");
  const needle = String(rel ?? "");
  if (!brief || !needle) return false;
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let at = brief.indexOf(needle);
  while (at >= 0) {
    const before = brief.slice(Math.max(0, at - 90), at);
    if (CREATE_BEFORE_RE.test(before)) return true;
    at = brief.indexOf(needle, at + 1);
  }
  // "…as the deliverable", "…is the artifact to produce" — the verb can also follow the name.
  return new RegExp(String.raw`${esc}[^.\n]{0,60}(?<![\p{L}\p{N}_])(?:as (?:the |a )?(?:deliverable|artifact|output)|is (?:the |a )?(?:deliverable|artifact|output))`, "iu").test(brief);
}

// The directive injected when referenced paths are missing on disk. Deliberately SOFT and write-safe: it
// forbids inventing contents/structure for paths the agent was asked to READ, but explicitly excuses the
// case where the task is to CREATE such a file (so it doesn't misfire on "create foo.js").
export function missingAnchorDirective(missingPaths) {
  const list = missingPaths.map((p) => `\`${p}\``).join(", ");
  return (
    `Note: the task references path(s) that do NOT exist on disk in this workspace: ${list}. ` +
    "If you were asked to read or inspect them, state plainly that they are ABSENT — do NOT invent their " +
    "contents or reconstruct the surrounding directory structure from guesses. If you infer anything via " +
    "search_text/list_directory, say explicitly that the named path is absent and that you are reconstructing " +
    "from search. (If the task is to CREATE such a file, ignore this note.)"
  );
}
