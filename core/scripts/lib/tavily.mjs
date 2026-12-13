// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (owner — deep research on Tavily): a NATIVE web-search tool backed by Tavily (https://tavily.com), so
// the research methodology / `research` command work out of the box without configuring a forwarded web MCP.
// Dependency-free: a single `fetch` POST to the documented REST endpoint. Activated only when an API key is set
// (TAVILY_API_KEY / RECKON_TAVILY_KEY). The eval-mode VCS block and RECKON_WEB_ALLOWLIST are honored here too —
// both server-side (include_domains / exclude_domains) and as a client-side filter (defense in depth).
import { filterByHostPolicy, resolveKeyFromEnv } from "./web-host-filter.mjs";

const SEARCH_URL = "https://api.tavily.com/search";
const KEY_ENVS = ["TAVILY_API_KEY", "RECKON_TAVILY_KEY"];

export function resolveTavilyKey(env = process.env) {
  return resolveKeyFromEnv(env, KEY_ENVS);
}

export function tavilyEnabled(env = process.env) {
  return Boolean(resolveTavilyKey(env));
}


// Build the request body, honoring eval-mode (exclude VCS hosts where a benchmark's gold fix lives) and the web
// allowlist (restrict to those hosts). `search_depth: advanced` gives the agent richer snippets per source.
export function buildTavilyBody(query, { maxResults = 6, includeRaw = false, evalMode = false, vcsHosts = [], allowlist = [] } = {}) {
  const body = {
    query: String(query ?? "").slice(0, 400),
    search_depth: "advanced",
    max_results: Math.min(20, Math.max(1, maxResults)),
    include_answer: false,
    include_raw_content: includeRaw ? "markdown" : false
  };
  if (allowlist.length) body.include_domains = allowlist.slice(0, 300);
  if (evalMode && vcsHosts.length) body.exclude_domains = vcsHosts.slice(0, 150);
  return body;
}

// Drop any result that slipped past the server-side domain filters: in eval-mode a VCS-host result, or (with an
// allowlist) a non-allowlisted host. Pure — unit-testable without the network.
export function filterTavilyResults(results, { evalMode = false, vcsHosts = [], allowlist = [] } = {}) {
  return filterByHostPolicy(results, { evalMode, vcsHosts, allowlist });
}

// Run one Tavily search. `fetchImpl` is injectable for tests. Returns { query, answer, results } or { error }.
export async function tavilySearch({ query, key, maxResults, includeRaw, evalMode = false, vcsHosts = [], allowlist = [], signal, fetchImpl = fetch } = {}) {
  if (!key) return { error: "No Tavily API key — set TAVILY_API_KEY to enable web search." };
  const body = buildTavilyBody(query, { maxResults, includeRaw, evalMode, vcsHosts, allowlist });
  let res;
  try {
    res = await fetchImpl(SEARCH_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal
    });
  } catch (e) {
    return { error: `Tavily request failed: ${e?.message ?? e}` };
  }
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    return { error: `Tavily HTTP ${res.status}${detail ? `: ${detail}` : ""}` };
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    return { error: `Tavily returned non-JSON: ${e?.message ?? e}` };
  }
  const results = filterTavilyResults(Array.isArray(data?.results) ? data.results : [], { evalMode, vcsHosts, allowlist }).map((r) => ({
    title: String(r?.title ?? ""),
    url: String(r?.url ?? ""),
    content: String(r?.content ?? ""),
    score: Number(r?.score) || 0,
    ...(r?.raw_content ? { raw_content: String(r.raw_content) } : {})
  }));
  return { query: String(data?.query ?? query ?? ""), answer: data?.answer ? String(data.answer) : null, results };
}
