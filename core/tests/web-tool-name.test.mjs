// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA harness, MEASURED): v3.131.0 added a stuck-path clause naming the web tool in this run's list,
// and v3.133.0's note disclosed the matcher as "a false-positive surface I put there and did not test". The
// harness tested it, and it was worse than the disclosure: with first-match-wins over the forwarded registry,
// SIX OF TEN plausible MCP servers made the engine name a non-web tool — the two worst being the two most
// commonly connected servers in existence. A stuck model would be told to "call `search_files` and look it up",
// pointed at a local file search as if it were the internet.
//
// Their table is the fixture below, verbatim. It is also the counter-arm: the two rows that SHOULD match still
// do, so this is not a check that passes by refusing everything.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { looksLikeWebTool } from "../scripts/lib/mcp.mjs";

test("the harness's table, verbatim — six that must not match, two that must", () => {
  const mustNot = [
    ["filesystem (official)", "search_files"],
    ["github (official)", "search_issues"],
    ["sentry", "search_issues"],
    ["slack", "search_messages"],
    ["memory / knowledge-base", "search_nodes"],
    ["our own example", "fetch_config"]
  ];
  for (const [server, tool] of mustNot) {
    assert.equal(looksLikeWebTool(tool), false, `${server}: \`${tool}\` is not the internet`);
  }
  const must = [
    ["playwright", "browser_navigate"],
    ["a real web server", "web_search"]
  ];
  for (const [server, tool] of must) {
    assert.equal(looksLikeWebTool(tool), true, `${server}: \`${tool}\` is`);
  }
});

test("what still counts: a protocol, an act only performable against the web, or a named service", () => {
  for (const name of ["web_fetch", "fetch_url", "http_request", "open_url", "scrape_page", "crawl_site", "google_search", "arxiv_search", "tavily-search", "brave_web_search", "wikipedia_lookup"]) {
    assert.equal(looksLikeWebTool(name), true, name);
  }
});

test("the bias is toward MISSING a web tool, never toward inventing one", () => {
  // A miss costs the clause v3.131.0 added and leaves the behaviour of every release before it. A false
  // positive misdirects a run that has already said it is stuck — so these stay out even though some of them
  // could be web tools under some server's naming.
  for (const name of ["search", "fetch_page", "query_index", "lookup_symbol", "code_search", "search_text", "memory_search", "grep_repo", "read_file", ""]) {
    assert.equal(looksLikeWebTool(name), false, name);
  }
  assert.equal(looksLikeWebTool(null), false);
  assert.equal(looksLikeWebTool(undefined), false);
});

// v3.143.0 — the harness named the false negative the trade had bought: the OFFICIAL modelcontextprotocol/servers
// fetch server's only tool is named exactly `fetch`. Exact-matching the whole name brings it back and keeps every
// `fetch_*` out; `webhook` contains `web` and is the opposite of a web lookup.
test("the official fetch server is visible again — exactly — and a webhook is not the web", () => {
  assert.equal(looksLikeWebTool("fetch"), true, "the official fetch server: one tool, named fetch, takes a URL");
  assert.equal(looksLikeWebTool("Fetch"), true, "case is not a signal");
  for (const name of ["fetch_config", "fetch_row", "fetch_pull_request", "prefetch", "fetch_page"]) {
    assert.equal(looksLikeWebTool(name), false, `${name}: the damage was always fetch_*, never fetch`);
  }
  for (const name of ["create_webhook", "list_webhooks", "delete_webhook"]) {
    assert.equal(looksLikeWebTool(name), false, `${name}: API-wrapping servers ship these, and none of them look anything up`);
  }
  assert.equal(looksLikeWebTool("web_search"), true, "…while `web` on its own still counts");
  // Still missed, disclosed rather than fixed: a named service the token list does not know.
  assert.equal(looksLikeWebTool("kagi_search_fetch"), false);
});

test("BOTH consumers use it — the counter was wrong in the same way the steering was", () => {
  // `ctx.webLookups` fed the research footer's "N web lookup(s) — the approach was researched, not guessed".
  // With the old matcher an agent that only grepped the disk could earn that sentence; the harness's table
  // exposed it without either of us naming it.
  const src = fs.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.match(src, /const isWebTool = looksLikeWebTool\(name\);/, "the research counter");
  assert.match(src, /\.find\(\(n\) => looksLikeWebTool\(n\)\)/, "the stuck-path steering");
  assert.doesNotMatch(src, /WEB_TOOL_RE/, "one predicate, one place — two copies would drift apart again");
});
