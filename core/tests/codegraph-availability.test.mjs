// SPDX-License-Identifier: AGPL-3.0-or-later
// Three different facts had been collapsed into one: a `.codegraph` index EXISTS on disk, a tool is OFFERED to
// the model, and a tool can actually RUN. `hasCodeIndex` is true from the directory alone, and stood in for all
// three — so a field run where `code_recall` was never offered (no MCP) and `code_search` could not have
// executed (no CLI, no MCP) was told it had ignored both, and pointed at a prompt fix for a wiring problem.
//
// The run's own reasoning at iteration 100 is the argument: "I need to use code_recall or code_search instead"
// — and the very next call is `search_text`. It reached for what it had been told to use, did not find it in
// its list, and substituted. The engine builds that list; it knows which of the three cases it is.
import test from "node:test";
import assert from "node:assert/strict";

import { buildTaskFooter } from "../scripts/lib/render.mjs";

const PAGED = { reads: 17, searches: 6 };
const footer = (codegraph) => buildTaskFooter({ codegraph, paging: PAGED }).join("\n");

test("tools offered AND usable but never called — the original finding still fires", () => {
  const out = footer({ available: true, usable: true, offered: { search: true, recall: true }, calls: 0 });
  assert.match(out, /⚠️ CodeGraph unused/);
  assert.match(out, /code_search \/ code_recall were offered and called 0 times/);
  assert.match(out, /17 read\(s\) \+ 6 text search\(es\)/);
  assert.match(out, /use code_recall first/, "the advice names a tool the run actually had");
});

test("with no `offered` field the advice keeps its original wording — absent knowledge changes nothing", () => {
  // The back-compat rule, and the one I broke first time round: an older payload tells us nothing about what
  // was offered, so it must read exactly as it did before this release.
  const out = footer({ available: true, calls: 0 });
  assert.match(out, /use code_search first/);
  assert.doesNotMatch(out, /use code_recall first/);
});

test("the index is there but nothing could run it — a wiring gap, said as one", () => {
  const out = footer({ available: true, usable: false, offered: { search: true, recall: false }, calls: 0 });
  assert.match(out, /NOT usable this run/);
  assert.match(out, /no `codegraph` CLI was on PATH and no codegraph MCP server was connected/);
  assert.match(out, /wiring gap, not a model choice/);
  assert.match(out, /No prompt change will help until then/, "the old advice would have been actively wrong here");
  assert.doesNotMatch(out, /CodeGraph unused/, "not an accusation — the run never had the tools");
});

test("only code_search was offered — the advice does not name the tool the run lacked", () => {
  const out = footer({ available: true, usable: true, offered: { search: true, recall: false }, calls: 0 });
  assert.match(out, /code_search was offered and called 0 times/);
  assert.match(out, /use code_search first/);
  assert.doesNotMatch(out, /code_recall/, "naming a tool that was not in the list is what sent the field run to search_text");
});

test("neither tool was offered — say that, rather than blaming the run", () => {
  const out = footer({ available: true, usable: true, offered: { search: false, recall: false }, calls: 0 });
  assert.match(out, /neither code_search nor code_recall was offered to the model this run/);
  assert.match(out, /the tools were never in its list/);
});

test("a payload from an older engine keeps the original wording — no new accusation from absent fields", () => {
  // `usable`/`offered` absent = we do not know, and not-knowing must not become "it was usable".
  const out = footer({ available: true, calls: 0 });
  assert.match(out, /⚠️ CodeGraph unused/);
  assert.match(out, /code_search\/code_recall were offered/);
});

test("the note stays silent when the tools WERE used, or the paging was light", () => {
  assert.doesNotMatch(footer({ available: true, usable: true, offered: { search: true, recall: true }, calls: 3 }), /CodeGraph/);
  const light = buildTaskFooter({
    codegraph: { available: true, usable: false, offered: { search: true, recall: false }, calls: 0 },
    paging: { reads: 2, searches: 1 }
  }).join("\n");
  assert.doesNotMatch(light, /CodeGraph/, "three lookups is not a navigation-heavy run");
});

test("no index at all — nothing to say in any wording", () => {
  assert.doesNotMatch(footer({ available: false, usable: false, offered: { search: false, recall: false }, calls: 0 }), /CodeGraph/);
  assert.doesNotMatch(buildTaskFooter({ paging: PAGED }).join("\n"), /CodeGraph/);
});
