// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.231.3 (field: "the result shows Markdown markup"): a run's report is Markdown. It is drawn as elements built with
// `h` (never as HTML): headings, paragraphs, lists, block quotes, fenced code, tables, rules, and inline code, bold,
// italic and links. A link is clickable only for http(s); anything else stays text. Unknown markup stays as written.

const INLINE_RE = /(`+)([^`]+?)\1|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|(?<![\p{L}\p{N}])_([^_\s][^_]*?)_(?![\p{L}\p{N}])|\[([^\]]+)\]\(([^)\s]+)\)/gu;

/** Inline Markdown as a list of nodes and strings. */
export function inline(h, text) {
  const out = [];
  let last = 0;
  const s = String(text ?? "");
  for (const m of s.matchAll(INLINE_RE)) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[2] !== undefined) out.push(h("code", {}, m[2]));
    else if (m[3] !== undefined || m[4] !== undefined) out.push(h("strong", {}, ...inline(h, m[3] ?? m[4])));
    else if (m[5] !== undefined || m[6] !== undefined) out.push(h("em", {}, ...inline(h, m[5] ?? m[6])));
    else if (/^https?:\/\//i.test(m[8])) out.push(h("a", { href: m[8], target: "_blank", rel: "noopener noreferrer" }, ...inline(h, m[7])));
    else out.push(...inline(h, m[7]));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

const tableRow = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const isRule = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

/** Block Markdown as a list of element nodes. */
export function renderMarkdown(h, text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i += 1;
      out.push(h("pre", { class: "md-code" }, h("code", {}, body.join("\n"))));
      continue;
    }
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const level = Math.min(6, heading[1].length + 2);
      out.push(h(`h${level}`, { class: "md-h" }, ...inline(h, heading[2])));
      i += 1;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(h("hr", {})); i += 1; continue; }
    if (line.includes("|") && i + 1 < lines.length && isRule(lines[i + 1])) {
      const head = tableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(tableRow(lines[i++]));
      out.push(h("div", { class: "md-table" }, h("table", {},
        h("thead", {}, h("tr", {}, ...head.map((c) => h("th", {}, ...inline(h, c))))),
        h("tbody", {}, ...rows.map((r) => h("tr", {}, ...head.map((_, k) => h("td", {}, ...inline(h, r[k] ?? "")))))))));
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) body.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
      out.push(h("blockquote", { class: "md-quote" }, ...renderMarkdown(h, body.join("\n"))));
      continue;
    }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      const ordered = /\d/.test(item[2]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (m && /\d/.test(m[2]) === ordered) {
          const task = m[3].match(/^\[([ xX])\]\s+(.*)$/);
          items.push({ depth: m[1].length, text: task ? `${task[1].trim() ? "☑" : "☐"} ${task[2]}` : m[3] });
          i += 1;
        } else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) {
          items[items.length - 1].text += ` ${lines[i].trim()}`;
          i += 1;
        } else break;
      }
      const base = items[0].depth;
      out.push(h(ordered ? "ol" : "ul", { class: "md-list" }, ...items.map((it) => h("li", { class: it.depth > base ? "md-sub" : null }, ...inline(h, it.text)))));
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|~~~|#{1,6}\s|>|([-*+]|\d+[.)])\s)/.test(lines[i]) && !(lines[i].includes("|") && i + 1 < lines.length && isRule(lines[i + 1]))) para.push(lines[i++].trim());
    if (!para.length) { para.push(lines[i++].trim()); }
    out.push(h("p", { class: "md-p" }, ...inline(h, para.join(" "))));
  }
  return out;
}

/** One plain line from Markdown (the pet's short result): no markup, the first meaningful line, at most `max` characters. */
export function plainLine(text, max = 140) {
  let fenced = false;
  let first = "";
  for (const raw of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) { fenced = !fenced; continue; }
    if (fenced || !l || /^([-*_]{3,}|\|?\s*:?-{2,})/.test(l)) continue;
    first = l;
    break;
  }
  const s = first
    .replace(/^#{1,6}\s+/, "").replace(/^>\s?/, "").replace(/^([-*+]|\d+[.)])\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|`+)/g, "").replace(/(?<![\p{L}\p{N}])[*_](\S[^*_]*?)[*_](?![\p{L}\p{N}])/gu, "$1")
    .replace(/\s*\|\s*/g, " · ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
