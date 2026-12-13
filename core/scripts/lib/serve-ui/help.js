// SPDX-License-Identifier: AGPL-3.0-or-later
// Help registry: the same topic modules the page and the assistant service import. No DOM at load.
import { SECTIONS as SECTIONS_EN, TOPICS as TOPICS_EN, ACTIONS as ACTIONS_EN } from "./help/en.js";
import { DICT } from "./i18n.js";

// The Russian topics are optional: the public tree ships English only.
const RU = await import("./help/ru.js").then((m) => ({ SECTIONS: m.SECTIONS, TOPICS: m.TOPICS, ACTIONS: m.ACTIONS }), () => null);

export const HELP_BY_LANG = {
  en: { SECTIONS: SECTIONS_EN, TOPICS: TOPICS_EN, ACTIONS: ACTIONS_EN },
  ...(RU ? { ru: RU } : {})
};

/** Languages with both the dashboard strings and the help topics; the switch is shown only when there are two. */
export const LANGS = ["en", "ru"].filter((l) => DICT[l] && HELP_BY_LANG[l]);

export function helpFor(lang) {
  return HELP_BY_LANG[lang] ?? HELP_BY_LANG.en;
}

export const HELP_FOR_VIEW = {
  overview: "page-overview",
  jobs: "page-jobs",
  job: "page-job",
  sessions: "page-sessions",
  metrics: "page-metrics",
  setup: "page-setup",
  health: "page-health",
  agents: "page-agents",
  pet: "pet",
  help: "page-help"
};

/** Map a runDoctor check id (including disk:<path>, workspace:1, bind:<ip>) to its topic id. */
export function topicIdForCheck(id) {
  const raw = String(id ?? "");
  const base = raw.split(":")[0];
  return `check-${base}`;
}

export function missingTopics(a, b) {
  const ids = new Set((b ?? []).map((t) => t.id));
  return (a ?? []).filter((t) => !ids.has(t.id)).map((t) => t.id);
}

function blockText(block) {
  if (!Array.isArray(block) || block.length < 2) return "";
  const [kind, value] = block;
  if (kind === "p" || kind === "note" || kind === "code") return String(value ?? "");
  if (kind === "ul" || kind === "steps") return (value ?? []).map((v) => String(v)).join("\n");
  if (kind === "table") return (value ?? []).map((row) => (Array.isArray(row) ? row.join(" ") : String(row))).join("\n");
  return "";
}

/** Plain text of a topic (title, summary, blocks) — used by the assistant service and search. */
export function topicText(topic) {
  if (!topic) return "";
  const parts = [topic.title, topic.summary, ...(topic.blocks ?? []).map(blockText)];
  return parts.filter((p) => p && String(p).trim()).join("\n");
}

/** Topics in section order, then in the order they appear in the array. */
export function readingOrder(topics) {
  const list = (topics ?? []).map((topic, i) => ({ topic, i }));
  const sectionAt = new Map();
  for (const { topic } of list) {
    if (!sectionAt.has(topic.section)) sectionAt.set(topic.section, sectionAt.size);
  }
  list.sort((a, b) => {
    const sa = sectionAt.get(a.topic.section) ?? 0;
    const sb = sectionAt.get(b.topic.section) ?? 0;
    if (sa !== sb) return sa - sb;
    return a.i - b.i;
  });
  return list.map((x) => x.topic);
}

function fold(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase();
}

function words(s) {
  return fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function hayHasWord(hayWords, hayFolded, word) {
  if (hayWords.has(word)) return true;
  for (const w of hayWords) {
    if (w.includes(word) || word.includes(w)) return true;
  }
  return hayFolded.includes(word);
}

/** Word match on title, summary and text; case- and diacritics-insensitive; Cyrillic-aware; title hits first. */
export function searchTopics(topics, query) {
  const q = words(query);
  if (!q.length) return [];
  const scored = [];
  for (const topic of topics ?? []) {
    const titleFolded = fold(topic.title);
    const titleWords = new Set(words(topic.title));
    const text = topicText(topic);
    const hayFolded = fold(text);
    const hayWords = new Set(words(text));
    if (!q.every((w) => hayHasWord(hayWords, hayFolded, w))) continue;
    const titleHit = q.every((w) => hayHasWord(titleWords, titleFolded, w));
    scored.push({ topic, titleHit });
  }
  scored.sort((a, b) => Number(b.titleHit) - Number(a.titleHit));
  return scored.map((s) => s.topic);
}

export function retrieveTopics(topics, text, k = 4) {
  const q = new Set(words(text));
  if (!q.size) return (topics ?? []).slice(0, k);
  const scored = [];
  for (const topic of topics ?? []) {
    const tw = words(topicText(topic));
    let n = 0;
    for (const w of tw) if (q.has(w)) n += 1;
    if (n > 0) scored.push({ topic, n });
  }
  scored.sort((a, b) => b.n - a.n);
  return scored.slice(0, k).map((s) => s.topic);
}

/** data-action ids used in a source file (coverage helper). */
export function dataActionIds(source) {
  const ids = new Set();
  const re = /["']data-action["']\s*:\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(String(source ?? "")))) ids.add(m[1]);
  return [...ids];
}

/** Literal t("key") keys used in a source file (coverage helper). */
export function tKeysInSource(source) {
  const keys = new Set();
  const re = /\bt\(\s*["']([a-zA-Z0-9_.]+)["']/g;
  let m;
  while ((m = re.exec(String(source ?? "")))) keys.add(m[1]);
  return [...keys];
}
