// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (owner, measured): Tavily returns poor or wrong results often enough to want an alternative, so
// `web_search` gets a provider seam and Keenable (https://keenable.ai) as a second implementation.
//
// Every contract asserted below was verified against the LIVE API before the code was written, not inferred
// from the docs — including two the docs state but which are easy to read as advisory and are not:
// `max_results` above 50 and `snippet_max_length` below 180 are rejected with HTTP 400, so the clamping in
// buildKeenableBody is load-bearing rather than defensive. The live response also carries an undocumented
// `mode` field and returns an EMPTY `description` on real results, which is why `snippet` is preferred.
import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveKeenableKey,
  keenableEnabled,
  keenablePublicEnabled,
  buildKeenableBody,
  filterKeenableResults,
  keenableSearch
} from "../scripts/lib/keenable.mjs";
import { resolveWebProvider, webSearchEnabled, webSearchUnconfiguredMessage, webSearch } from "../scripts/lib/web-search.mjs";

const ok = (payload) => async () => ({ ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) });

test("resolveKeenableKey / keenableEnabled: either env name, trimmed; the keyless path is opt-in", () => {
  assert.equal(resolveKeenableKey({}), null);
  assert.equal(resolveKeenableKey({ KEENABLE_API_KEY: "  keen_abc  " }), "keen_abc");
  assert.equal(resolveKeenableKey({ RECKON_KEENABLE_KEY: "keen_xyz" }), "keen_xyz");
  assert.equal(keenableEnabled({}), false);
  assert.equal(keenableEnabled({ KEENABLE_API_KEY: "keen_abc" }), true);

  // The keyless endpoint needs no credential, which is exactly why it must never switch itself on: web search
  // is opt-in in this engine because the opt-in is what tells the operator their task text leaves the machine.
  assert.equal(keenablePublicEnabled({}), false);
  assert.equal(keenablePublicEnabled({ RECKON_KEENABLE_PUBLIC: "1" }), true);
  assert.equal(keenablePublicEnabled({ RECKON_KEENABLE_PUBLIC: "0" }), false);
  assert.equal(keenableEnabled({ RECKON_KEENABLE_PUBLIC: "1" }), true);
});

test("buildKeenableBody: the clamps are load-bearing — the live API rejects out-of-range values with 400", () => {
  const base = buildKeenableBody("hnsw paper");
  assert.equal(base.query, "hnsw paper");
  assert.equal(base.max_results, 6);
  assert.ok(!("snippet_max_length" in base), "no snippet override unless content was asked for");
  assert.ok(!("site" in base));

  // Verified live: max_results 99 -> HTTP 400 "must be an integer between 1 and 50".
  assert.equal(buildKeenableBody("q", { maxResults: 99 }).max_results, 50);
  assert.equal(buildKeenableBody("q", { maxResults: 0 }).max_results, 1);
  // Verified live: snippet_max_length 10 -> HTTP 400 "must be an integer between 180 and 10000".
  const withContent = buildKeenableBody("q", { includeRaw: true });
  assert.ok(withContent.snippet_max_length >= 180 && withContent.snippet_max_length <= 10_000);

  // An allowlist of exactly one host is the only part Keenable can enforce server-side (`site`), and it does —
  // verified live: site: "arxiv.org" returned four arxiv.org hosts.
  assert.equal(buildKeenableBody("q", { allowlist: ["arxiv.org"] }).site, "arxiv.org");
  // A WIDER allowlist has no server-side equivalent, so nothing is sent that would imply one was enforced.
  assert.ok(!("site" in buildKeenableBody("q", { allowlist: ["arxiv.org", "acm.org"] })));
});

test("filterKeenableResults is the ONLY enforcement for this provider, so it carries the whole policy", () => {
  const rows = [
    { url: "https://arxiv.org/abs/1", title: "a" },
    { url: "https://github.com/o/r/pull/1", title: "b" },
    { url: "not a url", title: "c" }
  ];
  // eval-mode: a benchmark's gold fix lives on a VCS host and must never reach the model.
  assert.deepEqual(
    filterKeenableResults(rows, { evalMode: true, vcsHosts: ["github.com"] }).map((r) => r.title),
    ["a"]
  );
  // subdomains count as the host, and an unparseable URL is dropped rather than trusted.
  assert.deepEqual(
    filterKeenableResults([{ url: "https://gist.github.com/x" }], { evalMode: true, vcsHosts: ["github.com"] }),
    []
  );
  assert.deepEqual(filterKeenableResults(rows, { allowlist: ["arxiv.org"] }).map((r) => r.title), ["a"]);
  assert.deepEqual(filterKeenableResults(null, {}), []);
});

test("keenableSearch: maps the live response shape, keyed and keyless", async () => {
  const payload = {
    query: "hnsw",
    mode: "pro", // undocumented but present on every live response — must not break the mapping
    results: [
      { title: "HNSW", url: "https://arxiv.org/abs/1603.09320", description: "", snippet: "graph-based ANN", published_at: "2016-03-30T00:00:00Z" }
    ]
  };
  let seen = null;
  const capture = async (url, init) => {
    seen = { url, headers: init.headers, body: JSON.parse(init.body) };
    return { ok: true, status: 200, json: async () => payload, text: async () => "" };
  };

  const keyed = await keenableSearch({ query: "hnsw", key: "keen_abc", fetchImpl: capture });
  assert.equal(seen.url, "https://api.keenable.ai/v1/search");
  assert.equal(seen.headers["X-API-Key"], "keen_abc");
  assert.ok(!("X-Keenable-Title" in seen.headers));
  // `description` is empty on real results, so the longer `snippet` is what the model gets.
  assert.equal(keyed.results[0].content, "graph-based ANN (published 2016-03-30)");
  assert.equal(keyed.results[0].url, "https://arxiv.org/abs/1603.09320");
  // Keenable returns rank order, not a score, and no synthesised answer. Inventing either would hand the model
  // a number and a claim that no measurement stands behind.
  assert.equal(keyed.results[0].score, 0);
  assert.equal(keyed.answer, null);

  const keyless = await keenableSearch({ query: "hnsw", key: null, fetchImpl: capture });
  assert.equal(seen.url, "https://api.keenable.ai/v1/search/public");
  // Verified live: without this header the public endpoint answers 400 "Missing app identifier".
  assert.equal(seen.headers["X-Keenable-Title"], "reckon-agent");
  assert.equal(keyless.results.length, 1);
});

test("keenableSearch: an error is reported, never rendered as an empty result set", async () => {
  const http401 = async () => ({ ok: false, status: 401, text: async () => '{"error":"Authentication failed"}' });
  const r = await keenableSearch({ query: "q", key: "keen_bad", fetchImpl: http401 });
  assert.match(r.error, /Keenable HTTP 401/);
  assert.match(r.error, /Authentication failed/, "the provider's own message survives, so the operator can act");
  assert.equal(r.results, undefined, "an error must not read as 'no results found'");

  const boom = async () => {
    throw new Error("ECONNRESET");
  };
  assert.match((await keenableSearch({ query: "q", key: "k", fetchImpl: boom })).error, /Keenable request failed: ECONNRESET/);
  assert.match((await keenableSearch({ query: "q", key: "k", fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad"); } }) })).error, /non-JSON/);
});

// ── the seam ──────────────────────────────────────────────────────────────────────────────────────

test("resolveWebProvider: an explicit choice wins; otherwise a key wins; keyless is the last resort", () => {
  assert.equal(resolveWebProvider({}), null);
  assert.equal(webSearchEnabled({}), false);

  assert.deepEqual(resolveWebProvider({ TAVILY_API_KEY: "t" }), { provider: "tavily", key: "t", public: false });
  assert.deepEqual(resolveWebProvider({ KEENABLE_API_KEY: "k" }), { provider: "keenable", key: "k", public: false });

  // Both keyed: Keenable is preferred, because it is the provider the operator added after measuring the
  // incumbent returning bad results. Predictable, and overridable.
  assert.equal(resolveWebProvider({ TAVILY_API_KEY: "t", KEENABLE_API_KEY: "k" }).provider, "keenable");
  assert.equal(resolveWebProvider({ TAVILY_API_KEY: "t", KEENABLE_API_KEY: "k", RECKON_WEB_PROVIDER: "tavily" }).provider, "tavily");

  // An explicit choice that is NOT configured resolves to nothing rather than silently serving the other one:
  // a run that asked for one provider and got the other is measuring the wrong thing.
  assert.equal(resolveWebProvider({ TAVILY_API_KEY: "t", RECKON_WEB_PROVIDER: "keenable" }), null);
  assert.equal(resolveWebProvider({ KEENABLE_API_KEY: "k", RECKON_WEB_PROVIDER: "tavily" }), null);

  // A key beats the keyless endpoint on the same provider.
  assert.equal(resolveWebProvider({ KEENABLE_API_KEY: "k", RECKON_KEENABLE_PUBLIC: "1" }).public, false);
  assert.deepEqual(resolveWebProvider({ RECKON_KEENABLE_PUBLIC: "1" }), { provider: "keenable", key: null, public: true });
  // And a keyed Tavily beats keyless Keenable — a credential the operator set is a stronger signal of intent.
  assert.equal(resolveWebProvider({ TAVILY_API_KEY: "t", RECKON_KEENABLE_PUBLIC: "1" }).provider, "tavily");
});

test("webSearch: dispatches to the chosen provider and names which one served", async () => {
  const keen = await webSearch({
    selection: { provider: "keenable", key: "k", public: false },
    query: "q",
    fetchImpl: ok({ query: "q", results: [{ title: "t", url: "https://arxiv.org/a", snippet: "s" }] })
  });
  assert.equal(keen.provider, "keenable");
  assert.equal(keen.results.length, 1);

  const tav = await webSearch({
    selection: { provider: "tavily", key: "t", public: false },
    query: "q",
    fetchImpl: ok({ query: "q", results: [{ title: "t", url: "https://arxiv.org/a", content: "c", score: 0.9 }] })
  });
  assert.equal(tav.provider, "tavily");
  assert.equal(tav.results[0].score, 0.9, "Tavily's real score is preserved — only Keenable has none to report");

  // Nothing configured: the message names every option, not one vendor's key.
  const none = await webSearch({ selection: null, query: "q" });
  assert.equal(none.provider, null);
  assert.match(none.error, /TAVILY_API_KEY/);
  assert.match(none.error, /KEENABLE_API_KEY/);
  assert.match(webSearchUnconfiguredMessage(), /RECKON_WEB_PROVIDER/);
});

// ── live, opt-in ──────────────────────────────────────────────────────────────────────────────────
//
// Same rule as the e2e suite: never in the default run, because it costs the operator's quota and needs the
// network. It exists so the mapping above can be re-verified against the real service when the contract is
// suspected of having moved — which is the only way anyone would find out that it had.
const liveKey = String(process.env.KEENABLE_API_KEY ?? process.env.RECKON_KEENABLE_KEY ?? "").trim();
test(
  "LIVE keenableSearch: the real service still returns the shape this module maps",
  { skip: liveKey ? false : "set KEENABLE_API_KEY to run the live check" },
  async () => {
    const r = await keenableSearch({ query: "HNSW approximate nearest neighbor", key: liveKey, maxResults: 3, signal: AbortSignal.timeout(30_000) });
    assert.ok(!r.error, `live call failed: ${r.error}`);
    assert.ok(r.results.length > 0, "a well-known query returns results");
    for (const row of r.results) {
      assert.match(row.url, /^https?:\/\//);
      assert.ok(row.title.length > 0, "every row has a title");
      assert.ok(row.content.length > 0, "and content — the description/snippet fallback holds on real data");
    }
  }
);
