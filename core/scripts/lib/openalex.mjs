// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (adopted from alphaXiv/OpenResearch, agent-skills/orx-lit-review): a NATIVE paper_search tool
// over OpenAlex (https://api.openalex.org) so --method research can retrieve scholarly works BEFORE a
// general web provider. OpenResearch's lit-review rule is "use academic retrieval before web searches for
// academic queries"; a paper query on Tavily/Keenable returns blog posts and docs as readily as the paper.
// No API key; optional mailto opts into OpenAlex's polite pool. Dependency-free, fetchImpl-injectable like
// tavily.mjs / keenable.mjs.
import { resolveEvalMode } from "./mcp.mjs";

const SEARCH_URL = "https://api.openalex.org/works";
const SELECT =
  "id,doi,title,publication_year,cited_by_count,primary_location,authorships,abstract_inverted_index";
const SNIPPET_MAX = 600;

/**
 * OpenAlex stores abstracts as { word: [positions] }. Rebuild by ascending position; ties break
 * stably by word so the same index always yields the same string.
 */
export function abstractFromInvertedIndex(index) {
  if (!index || typeof index !== "object") return "";
  const tokens = [];
  for (const [word, positions] of Object.entries(index)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      const n = Number(pos);
      if (!Number.isFinite(n)) continue;
      tokens.push({ pos: n, word: String(word) });
    }
  }
  tokens.sort((a, b) => a.pos - b.pos || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
  return tokens.map((t) => t.word).join(" ");
}

function cutAtWordBoundary(text, max = SNIPPET_MAX) {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  const slice = s.slice(0, max);
  const lastSpace = slice.lastIndexOf(" ");
  return (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).trimEnd();
}

function doiUrl(doi) {
  const raw = String(doi ?? "").trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  return "https://doi.org/" + raw.replace(/^doi:/i, "");
}

function workUrl(work) {
  const fromDoi = doiUrl(work?.doi);
  if (fromDoi) return fromDoi;
  const landing = work?.primary_location?.landing_page_url;
  if (landing) return String(landing);
  return String(work?.id ?? "");
}

function formatAuthors(authorships) {
  const names = (Array.isArray(authorships) ? authorships : [])
    .map((a) => a?.author?.display_name)
    .filter(Boolean)
    .map(String);
  if (!names.length) return "";
  const head = names.slice(0, 3).join(", ");
  return names.length > 3 ? head + " et al." : head;
}

export function resolveOpenalexMailto(env = process.env) {
  const raw = String(env?.RECKON_OPENALEX_MAILTO ?? "").trim();
  return raw || null;
}

/**
 * Mount gate for paper_search.
 * RECKON_PAPER_SEARCH: 1/true/on -> on; 0/false/off -> off; unset/auto -> on only when methodId === "research".
 * Eval mode (RECKON_EVAL_MODE via resolveEvalMode) NEVER mounts - research-in-eval already refuses the web
 * for benchmark integrity (gold-fix leak on public issues / SWE-bench).
 */
export function paperSearchEnabled(env = process.env, { methodId } = {}) {
  if (resolveEvalMode(env)) return false;
  const raw = String(env?.RECKON_PAPER_SEARCH ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true" || raw === "on") return true;
  if (raw === "0" || raw === "false" || raw === "off") return false;
  return methodId === "research";
}

/**
 * One OpenAlex works search. fetchImpl is injectable for tests. Returns { results } or { error }.
 */
export async function openalexSearch({
  query,
  maxResults = 6,
  mailto = null,
  signal,
  fetchImpl = fetch
} = {}) {
  const q = String(query ?? "").trim();
  if (!q) return { error: "Missing search query" };
  const perPage = Math.min(20, Math.max(1, Number(maxResults) || 6));
  const params = new URLSearchParams();
  params.set("search", q);
  params.set("per-page", String(perPage));
  params.set("select", SELECT);
  if (mailto) params.set("mailto", String(mailto));
  const url = SEARCH_URL + "?" + params.toString();

  let res;
  try {
    res = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" }, signal });
  } catch (e) {
    return { error: "OpenAlex request failed: " + (e?.message ?? e) };
  }
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    return { error: "OpenAlex HTTP " + res.status + (detail ? ": " + detail : "") };
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    return { error: "OpenAlex returned non-JSON: " + (e?.message ?? e) };
  }
  const results = (Array.isArray(data?.results) ? data.results : []).map((work) => {
    const abstract = abstractFromInvertedIndex(work?.abstract_inverted_index);
    return {
      title: String(work?.title ?? ""),
      url: workUrl(work),
      year: work?.publication_year ?? null,
      authors: formatAuthors(work?.authorships),
      citedBy: Number(work?.cited_by_count) || 0,
      venue: work?.primary_location?.source?.display_name
        ? String(work.primary_location.source.display_name)
        : null,
      snippet: cutAtWordBoundary(abstract, SNIPPET_MAX),
      openalexId: String(work?.id ?? "")
    };
  });
  return { results };
}
