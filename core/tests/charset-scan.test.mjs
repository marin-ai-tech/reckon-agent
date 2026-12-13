// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM skalesapp/skales, v3.47.0 — inverted. Their "remove invisible characters" toggle takes out "the
// zero-width spaces, text-direction marks and unusual spaces a model leaves behind" and is explicit that "code
// blocks and inline code are never touched by any of them". Right for a chat app; for us code is the only thing
// that matters, and there these characters are not cosmetic.
//
// The evidence, all from this repository:
//   * render.mjs carries a scrubber for DeepSeek's `<|DSML|>` markers whose bar is U+FF5C FULLWIDTH VERTICAL
//     LINE — proof our own model types fullwidth punctuation. We cleaned it out of the chat stream only.
//   * project-memory.mjs held a literal U+0000 as a Map-key separator, and `rg "SEED_MIN_COCHANGES"` over this
//     repo returned NOTHING for a symbol defined and used in that file.
//   * Python rejects U+00A0 / U+200B outright: `invalid non-printable character`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  charClass,
  charName,
  charsetViolations,
  charsetRejection,
  charsetWarning,
  guardWrittenContent,
  patchAddedText,
  patchAddedByFile,
  isTextPath,
  isCodePath,
  BLOCKING_CLASSES
} from "../scripts/lib/charset-scan.mjs";

const cp = (n) => String.fromCodePoint(n);
const NUL = cp(0x0000);
const ZWSP = cp(0x200b);
const NBSP = cp(0x00a0);
const RLO = cp(0x202e);
const BOM = cp(0xfeff);
const FW_PAREN = cp(0xff08);

const REPO = fileURLToPath(new URL("../..", import.meta.url));

// ── classification ────────────────────────────────────────────────────────────────────────────────

test("charClass: tab/LF/CR are text; every other C0 byte is a control character", () => {
  for (const ok of [0x09, 0x0a, 0x0d, 0x20, 0x41]) assert.equal(charClass(ok), null, `U+${ok.toString(16)}`);
  for (const bad of [0x00, 0x01, 0x08, 0x0b, 0x0c, 0x1b, 0x1f, 0x7f]) assert.equal(charClass(bad), "control");
  assert.equal(charClass(0x202e), "bidi", "Trojan Source overrides");
  assert.equal(charClass(0x2066), "bidi");
  assert.equal(charClass(0x200b), "invisible");
  assert.equal(charClass(0xfeff), "invisible");
  assert.equal(charClass(0x00a0), "space");
  assert.equal(charClass(0x3000), "space");
  assert.equal(charClass(0xff08), "fullwidth");
  assert.equal(charClass(0xff5c), "fullwidth", "the bar DeepSeek puts in its own tool-call markers");
  assert.equal(charClass(0x2014), null, "an em dash is visible typography, not a hidden character");
  assert.equal(charClass(0x0416), null, "ordinary non-Latin letters are text");
  assert.deepEqual([...BLOCKING_CLASSES].sort(), ["bidi", "control"]);
  assert.equal(charName(0x0000), "NULL");
  assert.equal(charName(0xff08), 'FULLWIDTH "("');
});

test("scoping: text files are guarded, code files are guarded harder, anything else is left alone", () => {
  assert.equal(isTextPath("src/a.py"), true);
  assert.equal(isTextPath("docs/README.md"), true);
  assert.equal(isTextPath("Dockerfile"), true);
  assert.equal(isTextPath("assets/logo.png"), false);
  assert.equal(isTextPath("fixtures/blob.bin"), false);
  assert.equal(isCodePath("src/a.py"), true);
  assert.equal(isCodePath("docs/README.md"), false, "prose legitimately holds em spaces and CJK punctuation");
});

// ── blocking: the classes with no legitimate raw form ─────────────────────────────────────────────

test("a raw control byte is REFUSED, with the harm and the lossless alternative named", () => {
  const guard = guardWrittenContent("src/store.py", `KEY = "a${NUL}b"\n`, null);
  assert.ok(guard.error, "a NUL in source must not land");
  assert.match(guard.error, /U\+0000 NULL/);
  assert.match(guard.error, /src\/store\.py at line 1/);
  assert.match(guard.error, /ripgrep and grep report it as binary/, "the operator's search goes blind");
  assert.match(guard.error, /search_text skips it silently/, "and so does this agent's own search");
  assert.match(guard.error, /skipped: binary file/, "and the reviewer never sees the file");
  assert.match(guard.error, /\\u0000/, "the escape that produces the identical value must be spelled out");
  assert.equal(guard.warning, undefined);
});

test("a bidirectional override is REFUSED as Trojan Source", () => {
  const guard = guardWrittenContent("src/auth.js", `// admin${RLO} check\n`, null);
  assert.match(guard.error, /U\+202E RIGHT-TO-LEFT OVERRIDE/);
  assert.match(guard.error, /DISPLAY differently from how it EXECUTES/);
  assert.match(guard.error, /CVE-2021-42574/);
});

test("blocking covers prose too — a NUL in Markdown blinds grep exactly the same", () => {
  assert.ok(guardWrittenContent("docs/notes.md", `text${NUL}here`, null).error);
  // ...but a file that is not text at all is none of this guard's business.
  assert.deepEqual(guardWrittenContent("fixtures/payload.bin", `${NUL}${RLO}`, null), {});
  assert.deepEqual(guardWrittenContent("fixtures/img.png", NUL, null), {});
});

// ── warning: the classes that need judgement ──────────────────────────────────────────────────────

test("fullwidth punctuation LANDS but is reported in the same turn", () => {
  const guard = guardWrittenContent("src/app.py", `print${FW_PAREN}"hi"${cp(0xff09)}\n`, null);
  assert.equal(guard.error, undefined, "a visible character with legitimate uses is never a refusal");
  assert.match(guard.warning, /U\+FF08 FULLWIDTH "\("/);
  assert.match(guard.warning, /is not `\(`/, "the model is shown the two characters side by side");
  assert.match(guard.warning, /cheaper to find here than in a gate failure/);
});

test("an exotic space or zero-width character warns in code and is silent in prose", () => {
  assert.match(guardWrittenContent("src/a.py", `x =${NBSP}1\n`, null).warning, /U\+00A0 NO-BREAK SPACE/);
  assert.match(guardWrittenContent("src/a.py", `x${ZWSP} = 1\n`, null).warning, /U\+200B ZERO WIDTH SPACE/);
  // Documentation may legitimately hold them — a warning on every em space in prose is noise, not a check.
  assert.deepEqual(guardWrittenContent("docs/guide.md", `a${NBSP}b ${ZWSP}`, null), {});
});

test("a BOM at the very start of a file is an encoding mark, not a stray character", () => {
  assert.deepEqual(guardWrittenContent("src/a.py", `${BOM}x = 1\n`, null), {});
  assert.match(guardWrittenContent("src/a.py", `x = 1${BOM}\n`, null).warning, /U\+FEFF/, "anywhere else it is not");
});

// ── only what the edit INTRODUCES ─────────────────────────────────────────────────────────────────

test("a character the file already had is not re-flagged — or every future edit would deadlock", () => {
  const previous = `KEY = "a${NUL}b"\nold line\n`;
  const next = `KEY = "a${NUL}b"\nold line\nnew line\n`;
  assert.deepEqual(guardWrittenContent("src/store.py", next, previous), {}, "an untouched legacy NUL stays");
  // Adding ANOTHER one is still refused: the subtraction is per codepoint, not a boolean.
  assert.ok(guardWrittenContent("src/store.py", `${next}X = "c${NUL}d"\n`, previous).error);
  // And a new file has no previous, so everything in it counts.
  assert.ok(guardWrittenContent("src/store.py", next, null).error);
});

test("charsetViolations: positions point at the first introduced occurrence, in line order", () => {
  const v = charsetViolations(`line one\nline${NBSP}two\nline${ZWSP}three\n`, { path: "src/a.py" });
  assert.deepEqual(v.map((x) => [x.cp, x.line]), [[0x00a0, 2], [0x200b, 3]]);
  assert.equal(v[0].column, 5);
  assert.equal(charsetRejection("src/a.py", v), null, "neither is a blocking class");
  assert.match(charsetWarning("src/a.py", v), /2 non-ASCII character\(s\)/);
  assert.equal(charsetWarning("src/a.py", []), null);
  assert.deepEqual(charsetViolations("", { path: "src/a.py" }), []);
  assert.deepEqual(charsetViolations(null, { path: "src/a.py" }), []);
});

test("guardWrittenContent never throws — a fault in the guard must not block a legitimate write", () => {
  assert.deepEqual(guardWrittenContent(null, null, null), {});
  assert.deepEqual(guardWrittenContent("src/a.py", { not: "a string" }, null), {});
  assert.deepEqual(guardWrittenContent("src/a.py", "clean = 1\n", "clean = 1\n"), {});
});

// ── apply_patch: the only content that never reaches disk through us ───────────────────────────────

test("a patch is judged by the lines it ADDS, attributed to the file each hunk targets", () => {
  const patch = [
    "diff --git a/src/a.py b/src/a.py",
    "--- a/src/a.py",
    "+++ b/src/a.py",
    "@@ -1,2 +1,3 @@",
    " context line",
    `-removed${NUL}line`,
    `+added${NBSP}line`,
    "diff --git a/docs/x.md b/docs/x.md",
    "--- a/docs/x.md",
    "+++ b/docs/x.md",
    "@@ -1 +1 @@",
    "+plain doc line"
  ].join("\n");
  const byFile = patchAddedByFile(patch);
  assert.deepEqual(byFile.map((f) => f.path), ["src/a.py", "docs/x.md"]);
  assert.equal(byFile[0].added, `added${NBSP}line`, "context and REMOVED lines introduce nothing");
  assert.ok(!byFile[0].added.includes(NUL), "a NUL being deleted is not a NUL being added");
  assert.match(guardWrittenContent(byFile[0].path, byFile[0].added, null).warning, /U\+00A0/);
  assert.deepEqual(guardWrittenContent(byFile[1].path, byFile[1].added, null), {});
  // The `+++` header is not an added line.
  assert.ok(!patchAddedText(patch).includes("b/src/a.py"));
  assert.deepEqual(patchAddedByFile(""), []);
});

// ── the repository must pass its own check ────────────────────────────────────────────────────────

test("no tracked text file carries a control or bidi character (the rule with no exception)", () => {
  const listed = spawnSync("git", ["ls-files", "-z"], { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = String(listed.stdout ?? "").split("\0").filter(Boolean);
  assert.ok(files.length > 100, `expected a populated git index, got ${files.length} files`);
  const offenders = [];
  for (const rel of files) {
    if (!isTextPath(rel)) continue;
    let text;
    try {
      text = fs.readFileSync(path.join(REPO, rel), "utf8");
    } catch {
      continue;
    }
    for (const v of charsetViolations(text, { path: rel })) {
      if (BLOCKING_CLASSES.has(v.cls)) offenders.push(`${rel}:${v.line} ${v.name}`);
    }
  }
  assert.deepEqual(offenders, [], "a raw control byte erases the file from grep, ripgrep and the review context");
});

test("the original case, pinned: project-memory.mjs is readable by text tooling again", () => {
  const rel = "core/scripts/lib/project-memory.mjs";
  const raw = fs.readFileSync(path.join(REPO, rel), "utf8");
  assert.ok(!raw.includes(NUL), "the separator is written as an escape now, not as a raw byte");
  assert.match(raw, /const PAIR_SEP = "\\u0000";/, "and it is still the same separator");
  // The exact command that exposed it: ripgrep returned nothing for a symbol defined in this file.
  const rg = spawnSync("rg", ["-n", "SEED_MIN_COCHANGES", rel], { cwd: REPO, encoding: "utf8" });
  if (rg.error) return; // ripgrep is not guaranteed on every machine; the byte-level assertion above is the check
  assert.match(String(rg.stdout ?? ""), /SEED_MIN_COCHANGES = 3/, "the file is no longer skipped as binary");
  assert.ok(!String(rg.stdout ?? "").includes("binary file matches"));
});

test("the typography table names its characters with escapes, because raw ones cannot be reviewed", () => {
  const raw = fs.readFileSync(path.join(REPO, "core/scripts/lib/agent.mjs"), "utf8");
  const table = raw.slice(raw.indexOf("const TYPOGRAPHIC_VARIANTS"), raw.indexOf("function findFuzzyEditMatch"));
  assert.match(table, /\\u00a0", "\\u2002"/, "seven identical-looking spaces are unreadable as raw characters");
  assert.match(table, /\["\\u200b", ""\]/);
  assert.match(table, /\["\\ufeff", ""\]/);
  for (const ch of [NBSP, ZWSP, BOM, cp(0x2002), cp(0x2003), cp(0x202f)]) {
    assert.ok(!table.includes(ch), `the table still holds a raw ${charName(ch.codePointAt(0))}`);
  }
  assert.ok(table.includes("—"), "VISIBLE typography stays raw — an em dash reviews itself");
});
