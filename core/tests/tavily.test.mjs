// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { resolveTavilyKey, tavilyEnabled, buildTavilyBody, filterTavilyResults, tavilySearch } from "../scripts/lib/tavily.mjs";

test("resolveTavilyKey / tavilyEnabled: TAVILY_API_KEY (or RECKON_TAVILY_KEY), trimmed", () => {
  assert.equal(resolveTavilyKey({}), null);
  assert.equal(tavilyEnabled({}), false);
  assert.equal(resolveTavilyKey({ TAVILY_API_KEY: "  tvly-abc  " }), "tvly-abc");
  assert.equal(resolveTavilyKey({ RECKON_TAVILY_KEY: "tvly-xyz" }), "tvly-xyz");
  assert.equal(tavilyEnabled({ TAVILY_API_KEY: "tvly-abc" }), true);
});

test("buildTavilyBody: defaults; eval-mode excludes VCS; allowlist restricts; max_results clamped", () => {
  const base = buildTavilyBody("hnsw paper");
  assert.equal(base.query, "hnsw paper");
  assert.equal(base.search_depth, "advanced");
  assert.equal(base.max_results, 6);
  assert.equal(base.include_raw_content, false);
  assert.ok(!("exclude_domains" in base) && !("include_domains" in base));
  // eval-mode -> exclude the VCS hosts
  const ev = buildTavilyBody("q", { evalMode: true, vcsHosts: ["github.com", "gitlab.com"] });
  assert.deepEqual(ev.exclude_domains, ["github.com", "gitlab.com"]);
  // allowlist -> include only those
  const al = buildTavilyBody("q", { allowlist: ["arxiv.org"], maxResults: 99 });
  assert.deepEqual(al.include_domains, ["arxiv.org"]);
  assert.equal(al.max_results, 20, "clamped to 20");
  // include raw content
  assert.equal(buildTavilyBody("q", { includeRaw: true }).include_raw_content, "markdown");
});

test("filterTavilyResults: eval-mode drops VCS hosts; allowlist drops non-allowed; bad URLs dropped", () => {
  const results = [
    { url: "https://arxiv.org/abs/1", title: "a" },
    { url: "https://github.com/x/y", title: "b" },
    { url: "https://raw.githubusercontent.com/x", title: "c" },
    { url: "not a url", title: "d" }
  ];
  // eval-mode: github.com + its subdomain are dropped, arxiv stays; bad url dropped
  assert.deepEqual(
    filterTavilyResults(results, { evalMode: true, vcsHosts: ["github.com", "githubusercontent.com"] }).map((r) => r.title),
    ["a"]
  );
  // allowlist: only arxiv.org
  assert.deepEqual(
    filterTavilyResults(results, { allowlist: ["arxiv.org"] }).map((r) => r.title),
    ["a"]
  );
  // no filters: all real URLs pass
  assert.deepEqual(filterTavilyResults(results, {}).map((r) => r.title), ["a", "b", "c"]);
});

function fakeFetch(payload, { ok = true, status = 200 } = {}) {
  return async (url, init) => {
    fakeFetch.lastCall = { url, init };
    return {
      ok,
      status,
      json: async () => payload,
      text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload))
    };
  };
}

test("tavilySearch: no key -> error; success -> normalized results; HTTP error surfaced", async () => {
  assert.match((await tavilySearch({ query: "q", key: null })).error, /TAVILY_API_KEY/);

  const fetchImpl = fakeFetch({
    query: "hnsw",
    answer: "HNSW is a graph index.",
    results: [
      { title: "HNSW paper", url: "https://arxiv.org/abs/1603.09320", content: "small-world graphs", score: 0.9, raw_content: "full text" },
      { title: "leak", url: "https://github.com/gold/fix", content: "x", score: 0.5 }
    ]
  });
  const ok = await tavilySearch({ query: "hnsw", key: "tvly-k", evalMode: true, vcsHosts: ["github.com"], fetchImpl });
  assert.equal(ok.error, undefined);
  assert.equal(ok.answer, "HNSW is a graph index.");
  assert.equal(ok.results.length, 1, "the github result was filtered in eval-mode");
  assert.equal(ok.results[0].url, "https://arxiv.org/abs/1603.09320");
  assert.equal(ok.results[0].raw_content, "full text");
  // the request carried the Bearer auth header
  assert.match(fakeFetch.lastCall.init.headers.authorization, /^Bearer tvly-k$/);

  const bad = await tavilySearch({ query: "q", key: "tvly-k", fetchImpl: fakeFetch("rate limited", { ok: false, status: 429 }) });
  assert.match(bad.error, /Tavily HTTP 429/);
});
