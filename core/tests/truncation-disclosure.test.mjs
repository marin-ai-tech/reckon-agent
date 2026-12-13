// SPDX-License-Identifier: AGPL-3.0-or-later
// PROPOSAL 1 (harness, at v3.151.0): "You already have a truncation convention. Two messages break it."
//
// v3.151.0 §3 cost 26 refusals and $1.63 in the field because ONE message stated a total and listed the first
// ten of it. The fix landed on `port-coverage` — and `port-hollow-type`, in the same `if` chain one block
// earlier, still did the old thing. The convention was already this project's own: `agent.mjs` discloses its
// cut one hold away from the cap that did not.
//
// So this is not a new rule. It is the existing one, made mechanical, because a convention that lives in a
// reviewer's memory lapses exactly where it is least visible — the sibling branch of the code you just fixed.
//
// THE SIGNATURE, deliberately narrow: a template that interpolates a collection's LENGTH and, nearby, lists a
// CAPPED SLICE of that same collection. That is the shape a reader can be misled by — "N exist" over a list of
// ten. A cap with no total stated beside it misleads nobody, and sha prefixes, prompt bodies and HTTP error
// bodies are not lists anyone acts on being complete. The harness's own first pass counted 47 by a looser
// signature and was right not to send it.
//
// THE SCOPE, stated because calibration ran into it: the total must be stated INDEPENDENTLY of the disclosure.
// A message whose only reference to the length is its own `…+N more` tail leaves this guard's scope the moment
// you delete that tail — and correctly so, because a list of six that never claims to be all of them misleads
// nobody. What this defends is the shape that cost $1.63: "N exist" printed over a list of ten.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");

function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (e.name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

// The three shapes a cut is legitimately disclosed in, all of them already used in this engine. Each is
// ANCHORED to the collection being cut — the first spelling of this predicate accepted any of these phrases
// anywhere in a ±14-line window, which made it green on the exact defects it was written for. Calibration
// caught that: a guard against silent truncation that itself passes silently is the class this file exists for.
//   1. inline ternary on the collection      `${xs.length > 6 ? ", …" : ""}`
//   2. a derived remainder from that length  `const more = xs.length - shown.length` … `${more} more`
//   3. a named locator for the complete list `the complete list is in \`${ref.locator}\``
export function disclosesCut(window, leaf) {
  // 1 — the collection's own length, compared or subtracted, where it FEEDS THE MESSAGE: inside an
  // interpolation, or in a ternary concatenated onto it. Anywhere else it is arithmetic, not a disclosure —
  // `const more = xs.length - shown.length` computes a remainder the message may never show, and the
  // counter-arm below pins that difference.
  if (new RegExp(String.raw`\$\{[^}]*\b${leaf}\.length\s*[>-]`).test(window)) return true;
  if (new RegExp(String.raw`\+\s*\(\s*[^)]*\b${leaf}\.length\s*[>-]`).test(window)) return true;
  // 2 — a remainder VARIABLE derived from that same length, and interpolated.
  for (const d of window.matchAll(new RegExp(String.raw`(?:const|let)\s+(\w+)\s*=\s*[\w.]*\b${leaf}\.length\s*-`, "g"))) {
    if (new RegExp(String.raw`\$\{\s*${d[1]}\b`).test(window)) return true;
  }
  // 3 — a locator naming where the complete list lives.
  return /complete list is in|more, in the |full catalog|help-config/i.test(window);
}

/**
 * Every `X.slice(0, N)` whose MESSAGE also states `X.length`, with whether the cut is disclosed. The window is
 * tight and anchored on the slice — a neighbouring statement's text is not this message's disclosure.
 */
export function cappedListSites() {
  const rows = [];
  for (const file of sourceFiles(SCRIPTS)) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/(\w+(?:\.\w+)*)\s*\.slice\(0,\s*(\d+)\)/g)) {
      const leaf = m[1].split(".").pop();
      // Clipped at the enclosing function: a SIBLING function that discloses its own cut over the same
      // collection is not this message's disclosure. Calibration found this — removing one function's tail
      // line left the guard green, because the function above it happened to disclose over `errors` too.
      const back = src.slice(Math.max(0, m.index - 400), m.index);
      const fnAt = back.search(/\n(?:export\s+)?(?:async\s+)?function\s/);
      const window = back.slice(fnAt === -1 ? 0 : fnAt) + src.slice(m.index, m.index + 500);
      if (!new RegExp(String.raw`\$\{[^}]*\b${leaf}\.length`).test(window)) continue; // no total stated with it
      rows.push({
        where: `${path.relative(SCRIPTS, file).replace(/\\/g, "/")}:${src.slice(0, m.index).split("\n").length}`,
        collection: m[1],
        cap: Number(m[2]),
        discloses: disclosesCut(window, leaf)
      });
    }
  }
  return rows;
}

test("no message states a total and then lists a capped subset of it in silence", () => {
  const rows = cappedListSites();
  // Not vacuous: the signature must still find the sites it is about, or a refactor that renames `.slice`
  // out of existence would leave this test green over a convention nobody applies.
  assert.ok(rows.length >= 20, `the signature found only ${rows.length} capped lists — it has gone stale`);
  assert.ok(rows.some((r) => r.where.startsWith("lib/agent.mjs")), "including the holds this rule came from");

  const silent = rows.filter((r) => !r.discloses).map((r) => `${r.where} — cap ${r.cap} on ${r.collection}`);
  assert.deepEqual(
    silent,
    [],
    "these state a total and list a capped subset without saying the list was cut. Disclose it the way the " +
      "engine already does elsewhere: a `…+N more` tail, a derived remainder, or a locator for the full list."
  );
});

// The detector is itself a claim, so it is calibrated in both directions: it must go red on the exact defect
// the harness found and green on each spelling of the disclosure.
test("the detector fires on the shape it is named for, and accepts every disclosure the engine uses", () => {
  const leaf = "hollow";
  const silent = "const shown = hollow.slice(0, 10);\nerror: `${hollow.length} type(s) have an EMPTY counterpart:\\n${shown}`";
  assert.equal(disclosesCut(silent, leaf), false, "the v3.151.0 defect, verbatim in shape");

  assert.ok(disclosesCut("`${hollow.slice(0, 6).join(\", \")}${hollow.length > 6 ? \", …\" : \"\"}`", leaf), "inline ternary");
  assert.ok(disclosesCut("const more = hollow.length - shown.length;\n`${shown}${more > 0 ? ` (+${more} more)` : \"\"}`", leaf), "derived remainder");
  assert.ok(disclosesCut("`${hollow.length} skipped — the complete list is in `${ref.locator}``", leaf), "a locator for the full list");
  assert.ok(disclosesCut('hollow.slice(0, 3).join(", ") + (hollow.length > 3 ? ", …" : "")\n`${hollow.length} related`', leaf), "a ternary concatenated onto the message, not interpolated into it");
  // The remainder must come from THIS collection and must actually be interpolated — the first spelling took
  // any nearby phrase as disclosure, which is how it passed on the defect.
  assert.equal(disclosesCut("const more = other.length - shown.length;\n`${more} more`\n`${hollow.length} of them`", leaf), false, "a remainder derived from a different collection");
  assert.equal(disclosesCut("const more = hollow.length - shown.length;\n`${hollow.length} type(s)`", leaf), false, "a remainder computed and never shown");
  assert.equal(disclosesCut("`${hollow.length} type(s)` + `see \\`the map\\`` + `…and more`", leaf), false, "prose near the message is not a disclosure of it");
});
