// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  abstractFromInvertedIndex,
  openalexSearch,
  resolveOpenalexMailto,
  paperSearchEnabled
} from "../scripts/lib/openalex.mjs";

test("abstractFromInvertedIndex: positions out of order rebuild correctly; empty -> \"\"", () => {
  assert.equal(abstractFromInvertedIndex(null), "");
  assert.equal(abstractFromInvertedIndex(undefined), "");
  assert.equal(abstractFromInvertedIndex({}), "");
  // Positions deliberately out of order across keys
  const index = {
    world: [1],
    Hello: [0],
    "!": [2]
  };
  assert.equal(abstractFromInvertedIndex(index), "Hello world !");
  // Stable ties: same position, sorted by word
  assert.equal(abstractFromInvertedIndex({ b: [0], a: [0] }), "a b");
});

const FIXTURE = {
  results: [
    {
      id: "https://openalex.org/W111",
      doi: "https://doi.org/10.1234/hnsw",
      title: "Efficient HNSW Indexing",
      publication_year: 2016,
      cited_by_count: 9001,
      primary_location: {
        landing_page_url: "https://example.com/ignore-me",
        source: { display_name: "IEEE TPAMI" }
      },
      authorships: [
        { author: { display_name: "Alice" } },
        { author: { display_name: "Bob" } },
        { author: { display_name: "Carol" } },
        { author: { display_name: "Dave" } }
      ],
      abstract_inverted_index: (() => {
        // Build a long abstract so the snippet is cut at 600 on a word boundary
        const words = [];
        for (let i = 0; i < 200; i++) words.push("word" + i);
        const index = {};
        words.forEach((w, i) => {
          index[w] = [i];
        });
        return index;
      })()
    },
    {
      id: "https://openalex.org/W222",
      doi: null,
      title: "No DOI Work",
      publication_year: 2020,
      cited_by_count: 3,
      primary_location: {
        landing_page_url: "https://arxiv.org/abs/2001.00001",
        source: null
      },
      authorships: [{ author: { display_name: "Eve" } }],
      abstract_inverted_index: null
    }
  ]
};

function fakeFetch(payload, { ok = true, status = 200, throwNetwork = false } = {}) {
  return async (url) => {
    fakeFetch.lastUrl = String(url);
    if (throwNetwork) throw new Error("network down");
    return {
      ok,
      status,
      json: async () => payload,
      text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload))
    };
  };
}

test("openalexSearch: fixture shape, DOI preferred, et al., snippet <= 600, URL params", async () => {
  const fetchImpl = fakeFetch(FIXTURE);
  const r = await openalexSearch({
    query: "hnsw hierarchical",
    maxResults: 6,
    mailto: "ops@example.com",
    fetchImpl
  });
  assert.equal(r.error, undefined);
  assert.equal(r.results.length, 2);
  const first = r.results[0];
  assert.equal(first.title, "Efficient HNSW Indexing");
  assert.equal(first.url, "https://doi.org/10.1234/hnsw", "DOI URL preferred over landing_page");
  assert.equal(first.authors, "Alice, Bob, Carol et al.");
  assert.equal(first.year, 2016);
  assert.equal(first.citedBy, 9001);
  assert.equal(first.venue, "IEEE TPAMI");
  assert.equal(first.openalexId, "https://openalex.org/W111");
  assert.ok(first.snippet.length <= 600, "snippet cut at 600");
  assert.ok(!first.snippet.endsWith(" "), "trimmed on word boundary");
  assert.equal(r.results[1].url, "https://arxiv.org/abs/2001.00001", "falls back to landing_page");
  assert.equal(r.results[1].venue, null);
  assert.equal(r.results[1].snippet, "");
  assert.equal(r.results[1].authors, "Eve");

  const u = new URL(fakeFetch.lastUrl);
  assert.equal(u.origin + u.pathname, "https://api.openalex.org/works");
  assert.equal(u.searchParams.get("search"), "hnsw hierarchical");
  assert.equal(u.searchParams.get("per-page"), "6");
  assert.ok(u.searchParams.get("select").includes("abstract_inverted_index"));
  assert.equal(u.searchParams.get("mailto"), "ops@example.com");

  // mailto omitted when null
  await openalexSearch({ query: "q", fetchImpl: fakeFetch(FIXTURE) });
  assert.equal(new URL(fakeFetch.lastUrl).searchParams.get("mailto"), null);
});

test("openalexSearch: HTTP 429 and network errors", async () => {
  const rate = await openalexSearch({
    query: "q",
    fetchImpl: fakeFetch("slow down", { ok: false, status: 429 })
  });
  assert.match(rate.error, /429/);

  const net = await openalexSearch({
    query: "q",
    fetchImpl: fakeFetch(null, { throwNetwork: true })
  });
  assert.match(net.error, /network down/);
});

test("resolveOpenalexMailto / paperSearchEnabled matrix", () => {
  assert.equal(resolveOpenalexMailto({}), null);
  assert.equal(resolveOpenalexMailto({ RECKON_OPENALEX_MAILTO: "  a@b.co  " }), "a@b.co");

  assert.equal(paperSearchEnabled({}, { methodId: "research" }), true);
  assert.equal(paperSearchEnabled({}, { methodId: "tdd" }), false);
  assert.equal(paperSearchEnabled({ RECKON_PAPER_SEARCH: "0" }, { methodId: "research" }), false);
  assert.equal(paperSearchEnabled({ RECKON_PAPER_SEARCH: "1" }, { methodId: "tdd" }), true);
  assert.equal(paperSearchEnabled({ RECKON_PAPER_SEARCH: "true" }, { methodId: "tdd" }), true);
  assert.equal(paperSearchEnabled({ RECKON_PAPER_SEARCH: "off" }, { methodId: "research" }), false);
  // Eval mode never mounts — benchmark integrity
  assert.equal(paperSearchEnabled({ RECKON_EVAL_MODE: "1" }, { methodId: "research" }), false);
  assert.equal(
    paperSearchEnabled({ RECKON_EVAL_MODE: "1", RECKON_PAPER_SEARCH: "1" }, { methodId: "research" }),
    false
  );
});
