// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { stripComments, stripCommentsAndStrings } from "../scripts/lib/code-text.mjs";

// FEEDBACK BR3/BV3: a tokenizing scrub shared by every scanner so identifiers in comments/strings
// can't be read as code. A `//` inside a string is not a comment; a quote inside a comment is not a string.

test("stripComments: removes comments, keeps strings (and a // inside a string survives)", () => {
  assert.equal(stripComments(`const u = "http://x"; // trailing`).trim(), `const u = "http://x";`);
  assert.match(stripComments(`a /* b */ c`), /a\s+c/);
  // A quote inside a line comment must not start a string and eat the next line.
  const out = stripComments(`// it's fine\nlet x = 1;`);
  assert.match(out, /let x = 1;/);
});

test("stripCommentsAndStrings: removes both comments and string/template literals", () => {
  const out = stripCommentsAndStrings("a + 'str' + \"two\" + `t${x}` /* c */ // line");
  assert.doesNotMatch(out, /str|two/);
  assert.match(out, /a \+/);
});

test("stripCommentsAndStrings: keeps template-literal ${...} interpolation as code (FEEDBACK DH #3)", () => {
  const out = stripCommentsAndStrings("res.write(`data: ${payload}\\n\\n`);");
  assert.match(out, /\bpayload\b/, "the interpolated read survives");
  assert.doesNotMatch(out, /data:/, "the literal text is blanked");
  // a call inside an interpolation survives too.
  assert.match(stripCommentsAndStrings("x = `${fn(a)}`;"), /fn\(a\)/);
});

test("stripCommentsAndStrings: a regex literal with a quote does not swallow the file (FEEDBACK DK3)", () => {
  // `.replace(/"/g, …)` — the `"` inside the regex must NOT be read as a string start (it used to eat the
  // rest of the file, making every later var/fn look unused → mass false positive across all scanners).
  const out = stripCommentsAndStrings("var s = x.replace(/\"/g, 'Q').replace(/'/g, 'A'); var keep = 1; use(keep);");
  assert.match(out, /\bkeep\b/, "code after the regex survives");
  assert.match(out, /\buse\b/);
  assert.doesNotMatch(out, /Q|A/, "the replacement strings are still blanked");
});

test("stripCommentsAndStrings: HTML close tags and real division are not mistaken for regex (FEEDBACK DK3)", () => {
  // `</script>` — the `/` after `<` is a close tag, not a regex; it must not swallow the script body.
  const html = stripCommentsAndStrings("<script>function f(){ realCall(); }</script></body>");
  assert.match(html, /realCall/);
  // division stays as-is.
  assert.equal(stripCommentsAndStrings("var r = a / b / c; use(r);"), "var r = a / b / c; use(r);");
});

test("scrub: a keyword inside a comment does not survive as code", () => {
  assert.doesNotMatch(stripComments(`// let cleared = 0\nlet y = 1;`).replace(/let y = 1;/, ""), /\blet\b/);
});
