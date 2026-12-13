// SPDX-License-Identifier: AGPL-3.0-or-later
// The host policy every web-search provider enforces: in eval-mode drop results from VCS hosts (where a
// benchmark's gold fix lives), and under RECKON_WEB_ALLOWLIST drop everything outside it.
//
// This existed twice — `tavily.mjs` and `keenable.mjs` each carried its own `hostOf`, `matchesHost`, key-env
// loop, and a filter body identical line for line. That is a bad thing to duplicate, because this filter is not
// a convenience: for Keenable it is the ONLY enforcement (that API has no domain lists, so nothing runs
// server-side), and for both providers it is what stops a benchmark run from reading the answer it is being
// scored on. Two copies means tightening one and leaving the other quietly permissive — a provider-dependent
// integrity boundary, which is no boundary at all.
//
// A third provider now inherits the policy by importing it rather than by someone remembering to copy it.

/** The lowercased host of a URL, or "" when it does not parse — an unparseable URL is never trusted. */
export const hostOf = (u) => {
  try {
    return new URL(String(u)).host.toLowerCase();
  } catch {
    return "";
  }
};

/** Does `host` equal, or sit under, any of `domains`? Subdomain-aware: gist.github.com matches github.com. */
export const matchesHost = (host, domains) => (domains ?? []).some((d) => host === d || host.endsWith(`.${d}`));

/**
 * Apply the host policy to a provider's results. Pure — unit-testable without the network.
 * Drops: anything without a parseable host; in eval-mode, VCS hosts; with an allowlist, everything outside it.
 */
export function filterByHostPolicy(results, { evalMode = false, vcsHosts = [], allowlist = [] } = {}) {
  return (results ?? []).filter((r) => {
    const host = hostOf(r?.url);
    if (!host) return false;
    if (evalMode && matchesHost(host, vcsHosts)) return false;
    if (allowlist.length && !matchesHost(host, allowlist)) return false;
    return true;
  });
}

/** First non-empty, trimmed value among `names` in `env`, else null — how every provider resolves its key. */
export function resolveKeyFromEnv(env, names) {
  for (const k of names ?? []) {
    const v = String(env?.[k] ?? "").trim();
    if (v) return v;
  }
  return null;
}
