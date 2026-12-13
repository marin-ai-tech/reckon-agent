// SPDX-License-Identifier: AGPL-3.0-or-later
// Keenable (https://keenable.ai) as a SECOND web-search provider, added because the operator measured Tavily
// returning poor or wrong results often enough to want an alternative. Same shape as tavily.mjs — pure builders
// plus one injectable-fetch call — so `web-search.mjs` can dispatch to either without the agent knowing which.
//
// ONE DIFFERENCE THAT MATTERS, and it is a safety difference rather than a quality one. Tavily takes
// `include_domains` / `exclude_domains`, so our eval-mode VCS block and RECKON_WEB_ALLOWLIST are enforced on
// the SERVER and the client-side filter is defence in depth. Keenable's API has no domain lists — only a single
// `site` — so for this provider the client-side filter is the ONLY enforcement. It is therefore applied
// unconditionally here, and the one case that CAN be pushed server-side (an allowlist of exactly one host) is,
// because a filter that never runs on the wire still costs a round trip of leaked query.
import { filterByHostPolicy, resolveKeyFromEnv } from "./web-host-filter.mjs";

const SEARCH_URL = "https://api.keenable.ai/v1/search";
const PUBLIC_SEARCH_URL = "https://api.keenable.ai/v1/search/public";
const KEY_ENVS = ["KEENABLE_API_KEY", "RECKON_KEENABLE_KEY"];

// Keenable's snippet bounds, from the API reference. A request outside them is rejected, so clamping is not a
// nicety: an unclamped `include_content` would turn a heavier search into a 400.
const SNIPPET_MIN = 180;
const SNIPPET_MAX = 10_000;
const SNIPPET_WITH_CONTENT = 4000; // what `include_content: true` asks for — Keenable has no raw_content field
const MAX_RESULTS_CAP = 50;

export function resolveKeenableKey(env = process.env) {
  return resolveKeyFromEnv(env, KEY_ENVS);
}

/**
 * The keyless endpoint is deliberately NOT auto-enabled. Web search in this engine has always been opt-in
 * behind a key, and that opt-in is what tells the operator their task text leaves the machine. A provider that
 * needs no key would start sending queries to a third party the moment it shipped, which is a decision for the
 * operator to make explicitly — hence RECKON_KEENABLE_PUBLIC=1 rather than a fallback.
 */
export function keenablePublicEnabled(env = process.env) {
  const raw = String(env?.RECKON_KEENABLE_PUBLIC ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "on" || raw === "yes";
}

export function keenableEnabled(env = process.env) {
  return Boolean(resolveKeenableKey(env)) || keenablePublicEnabled(env);
}


/**
 * Build the request body. `site` carries an allowlist of exactly one host server-side; anything wider is left
 * to `filterKeenableResults`, because Keenable has no multi-domain filter and inventing one client-side that
 * pretends to be server-side would misreport what was actually enforced.
 */
export function buildKeenableBody(query, { maxResults = 6, includeRaw = false, allowlist = [] } = {}) {
  const body = {
    query: String(query ?? "").slice(0, 400),
    max_results: Math.min(MAX_RESULTS_CAP, Math.max(1, maxResults))
  };
  if (includeRaw) {
    body.snippet_max_length = Math.min(SNIPPET_MAX, Math.max(SNIPPET_MIN, SNIPPET_WITH_CONTENT));
  }
  if (allowlist.length === 1) body.site = allowlist[0];
  return body;
}

/** Identical policy to the Tavily filter — the only difference is that here it is the sole enforcement. */
export function filterKeenableResults(results, { evalMode = false, vcsHosts = [], allowlist = [] } = {}) {
  return filterByHostPolicy(results, { evalMode, vcsHosts, allowlist });
}

/**
 * One Keenable search. Returns { query, answer, results } in the SAME shape tavilySearch returns, so the
 * caller renders one thing. `answer` is always null: Keenable returns ranked pages, not a synthesised answer,
 * and fabricating one from the snippets would be exactly the kind of prose this engine refuses to manufacture.
 * `score` is 0 for the same reason — the API exposes rank order, not a score, and a made-up number would read
 * as a measurement.
 */
export async function keenableSearch({
  query,
  key = null,
  appTitle = "reckon-agent",
  maxResults,
  includeRaw,
  evalMode = false,
  vcsHosts = [],
  allowlist = [],
  signal,
  fetchImpl = fetch
} = {}) {
  const usePublic = !key;
  const url = usePublic ? PUBLIC_SEARCH_URL : SEARCH_URL;
  const headers = { "content-type": "application/json" };
  if (usePublic) headers["X-Keenable-Title"] = String(appTitle || "reckon-agent").slice(0, 120);
  else headers["X-API-Key"] = key;

  const body = buildKeenableBody(query, { maxResults, includeRaw, allowlist });
  let res;
  try {
    res = await fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal });
  } catch (e) {
    return { error: `Keenable request failed: ${e?.message ?? e}` };
  }
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    return { error: `Keenable HTTP ${res.status}${detail ? `: ${detail}` : ""}` };
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    return { error: `Keenable returned non-JSON: ${e?.message ?? e}` };
  }
  const results = filterKeenableResults(Array.isArray(data?.results) ? data.results : [], {
    evalMode,
    vcsHosts,
    allowlist
  }).map((r) => {
    // `snippet` is the longer excerpt and `description` the short summary; prefer whichever is present so a
    // result is never rendered as a bare URL.
    const content = String(r?.snippet ?? "").trim() || String(r?.description ?? "").trim();
    const dated = r?.published_at ? ` (published ${String(r.published_at).slice(0, 10)})` : "";
    return {
      title: String(r?.title ?? ""),
      url: String(r?.url ?? ""),
      content: `${content}${dated}`,
      score: 0
    };
  });
  return { query: String(data?.query ?? query ?? ""), answer: null, results };
}
