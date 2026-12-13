// SPDX-License-Identifier: AGPL-3.0-or-later
// The web-search PROVIDER seam. Until now `web_search` was Tavily and the agent knew it — the tool description,
// the "not configured" error and the untrusted-result wrapper all named Tavily by hand. The operator measured
// Tavily returning poor results often enough to want an alternative, so the choice moves here and the agent
// asks for "a web search" instead of asking for Tavily.
//
// Selection is deliberately boring and predictable, because a search provider that changes under you is worse
// than a mediocre one: an explicit RECKON_WEB_PROVIDER wins; otherwise whichever is configured; if BOTH are
// configured, Keenable is preferred and the report says which ran. There is no automatic failover between
// them — a silent second call on a bad result would double the cost and hide which provider is actually
// serving, which is the thing the operator is trying to find out.
import { resolveTavilyKey, tavilySearch } from "./tavily.mjs";
import { resolveKeenableKey, keenablePublicEnabled, keenableSearch } from "./keenable.mjs";

export const PROVIDERS = ["keenable", "tavily"];

/**
 * Which provider this environment will use, and why. Returns { provider, key, public } or null when no web
 * search is configured at all. `reason` is carried so the "not configured" message can name what is missing
 * rather than naming one vendor's key.
 */
export function resolveWebProvider(env = process.env) {
  const tavilyKey = resolveTavilyKey(env);
  const keenableKey = resolveKeenableKey(env);
  const keenablePublic = keenablePublicEnabled(env);
  const asked = String(env?.RECKON_WEB_PROVIDER ?? "").trim().toLowerCase();

  if (asked === "tavily") return tavilyKey ? { provider: "tavily", key: tavilyKey, public: false } : null;
  if (asked === "keenable") {
    if (keenableKey) return { provider: "keenable", key: keenableKey, public: false };
    if (keenablePublic) return { provider: "keenable", key: null, public: true };
    return null;
  }
  // No explicit choice. A KEY beats the keyless endpoint on either side, and Keenable is preferred when both
  // are keyed — it is the provider the operator added because the incumbent was returning bad results.
  if (keenableKey) return { provider: "keenable", key: keenableKey, public: false };
  if (tavilyKey) return { provider: "tavily", key: tavilyKey, public: false };
  if (keenablePublic) return { provider: "keenable", key: null, public: true };
  return null;
}

export function webSearchEnabled(env = process.env) {
  return resolveWebProvider(env) !== null;
}

/** What to tell the model (and the operator) when nothing is configured — every option, not one vendor. */
export function webSearchUnconfiguredMessage() {
  return (
    "Web search is not configured. Set one of: `TAVILY_API_KEY` (Tavily), `KEENABLE_API_KEY` (Keenable), or " +
    "`RECKON_KEENABLE_PUBLIC=1` (Keenable's keyless endpoint — rate limited per IP, and it still sends your " +
    "query to a third party). `RECKON_WEB_PROVIDER=keenable|tavily` picks one when several are configured."
  );
}

/**
 * Run one search through the selected provider. `selection` comes from resolveWebProvider; everything else is
 * the same contract both providers already honour, so the caller renders one result shape.
 * Returns { provider, query, answer, results } or { provider, error }.
 */
export async function webSearch({ selection, query, maxResults, includeRaw, evalMode = false, vcsHosts = [], allowlist = [], signal, fetchImpl } = {}) {
  if (!selection) return { provider: null, error: webSearchUnconfiguredMessage() };
  const common = { query, maxResults, includeRaw, evalMode, vcsHosts, allowlist, signal };
  if (fetchImpl) common.fetchImpl = fetchImpl;
  const r =
    selection.provider === "keenable"
      ? await keenableSearch({ ...common, key: selection.key })
      : await tavilySearch({ ...common, key: selection.key });
  return { provider: selection.provider, ...r };
}
