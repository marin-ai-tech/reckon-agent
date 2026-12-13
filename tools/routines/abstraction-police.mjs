// SPDX-License-Identifier: AGPL-3.0-or-later
// Background routine #3 — the ABSTRACTION POLICE (operator direction, expansion after the routines' first
// verified catch): the first MODEL-BACKED routine, still strictly REPORT-ONLY. Two stages:
//   1. deterministic, free — the engine's own shape machinery (dup-abstraction-scan) swept over the engine's
//      own tree: normalised function bodies that appear under ≥2 distinct (file, name) homes are candidate
//      duplicated abstractions. This is exactly the sweep that found 14 copies in v3.79/3.80.
//   2. one cheap model call — a judge over the candidates: unify-worthy vs deliberate divergence vs
//      coincidence, with a one-line rationale and a suggested home. No key / a failed call degrades to the
//      deterministic report, marked unjudged. NOTHING is ever edited: landing a unification stays with an
//      interactive session and the full release discipline.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT_DIR = path.join(ROOT, ".reckon", "routines");
const today = new Date().toISOString().slice(0, 10);

const lib = (name) => pathToFileURL(path.join(ROOT, "core", "scripts", "lib", name)).href;
const { topLevelFunctions, normaliseShape, MIN_SHAPE } = await import(lib("dup-abstraction-scan.mjs"));

// --- stage 1: the deterministic sweep ---------------------------------------------------------------------------
const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".mjs")) files.push(p);
  }
})(path.join(ROOT, "core", "scripts"));

const byShape = new Map();
for (const abs of files) {
  const rel = path.relative(ROOT, abs).split(path.sep).join("/");
  let text;
  try {
    text = fs.readFileSync(abs, "utf8");
  } catch {
    continue;
  }
  for (const fn of topLevelFunctions(text)) {
    const shape = normaliseShape(fn.body);
    if (shape.length < MIN_SHAPE) continue;
    if (!byShape.has(shape)) byShape.set(shape, []);
    byShape.get(shape).push({ rel, name: fn.name, body: fn.body });
  }
}
const groups = [...byShape.values()]
  .map((members) => {
    const homes = new Set(members.map((m) => `${m.rel}#${m.name}`));
    return homes.size >= 2 ? members : null;
  })
  .filter(Boolean)
  .sort((a, b) => b[0].body.length - a[0].body.length);

// --- stage 2: the judge (one call, capped) ----------------------------------------------------------------------
const CAP = 12;
let judgments = null;
let judgeNote = "";
if (groups.length > 0 && process.env.RECKON_API_KEY) {
  try {
    const { chatCompletion, resolveRuntime } = await import(lib("llm.mjs"));
    const rt = resolveRuntime(null, "low");
    const listing = groups.slice(0, CAP).map((g, i) => {
      const members = g.map((m) => `${m.rel} :: ${m.name}()`).join(", ");
      const snippet = g[0].body.split("\n").slice(0, 40).join("\n");
      return `GROUP ${i + 1} — homes: ${members}\nrepresentative body:\n${snippet}`;
    }).join("\n\n");
    const res = await chatCompletion({
      model: rt.model,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            "You are the abstraction police for a zero-dependency JS engine. For each GROUP of structurally " +
            "identical top-level functions living under different homes, judge: \"unify\" (one implementation " +
            "should be shared — name the module it belongs in), \"deliberate\" (the copies are intentionally " +
            "independent — say why that is plausible), or \"coincidence\" (the shape match is not a shared " +
            "abstraction). Reply with STRICT JSON only: an array of {\"group\": n, \"verdict\": \"unify\"|" +
            "\"deliberate\"|\"coincidence\", \"rationale\": \"one line\", \"suggestedHome\": \"path or null\"}."
        },
        { role: "user", content: listing }
      ]
    });
    const raw = res?.choices?.[0]?.message?.content ?? "";
    const start = raw.indexOf("[");
    const end = raw.lastIndexOf("]");
    if (start >= 0 && end > start) judgments = JSON.parse(raw.slice(start, end + 1));
    if (!Array.isArray(judgments)) throw new Error("no JSON array in the reply");
    judgeNote = `judged by one model call (${rt.model}, ${Math.min(groups.length, CAP)} group(s) sent)`;
  } catch (error) {
    judgments = null;
    judgeNote = `model judge unavailable (${error instanceof Error ? error.message : String(error)}) — deterministic candidates below are UNJUDGED`;
  }
} else if (groups.length > 0) {
  judgeNote = "no RECKON_API_KEY in this environment — deterministic candidates below are UNJUDGED";
}

// --- report -----------------------------------------------------------------------------------------------------
const lines = [`# Abstraction police — ${today}`, ""];
if (groups.length === 0) {
  lines.push("**CLEAN** — no top-level function shape (≥" + MIN_SHAPE + " normalised chars) lives under two homes in `core/scripts`.");
} else {
  lines.push(`**${groups.length} candidate group(s)** across the engine tree. ${judgeNote}`, "");
  groups.slice(0, CAP).forEach((g, i) => {
    const j = judgments?.find((x) => Number(x?.group) === i + 1);
    const verdict = j ? `${String(j.verdict).toUpperCase()}${j.suggestedHome && j.verdict === "unify" ? ` → ${j.suggestedHome}` : ""} — ${j.rationale}` : "(unjudged)";
    lines.push(`## Group ${i + 1} — ${verdict}`);
    for (const m of g) lines.push(`- ${m.rel} :: \`${m.name}()\` (${m.body.split("\n").length} lines)`);
    lines.push("");
  });
  if (groups.length > CAP) lines.push(`… and ${groups.length - CAP} more group(s) beyond the judge cap.`);
  lines.push("", "REPORT-ONLY: landing a unification is an interactive session's job, with tests and the release discipline.");
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, `abstraction-police-${today}.md`), lines.join("\n") + "\n", "utf8");

const unify = judgments?.filter((j) => j?.verdict === "unify").length ?? null;
const statusLine =
  groups.length === 0
    ? "CLEAN"
    : `REVIEW — ${groups.length} candidate group(s)${unify != null ? `, ${unify} judged unify-worthy` : " (unjudged)"}`;
const statusPath = path.join(OUT_DIR, "STATUS.md");
let status = "";
try {
  status = fs.readFileSync(statusPath, "utf8");
} catch {}
const block = `## abstraction-police\n${today}: ${statusLine}\n`;
fs.writeFileSync(statusPath, status.includes("## abstraction-police") ? status.replace(/## abstraction-police\n[^\n]*\n/, block) : status + block, "utf8");

for (const f of fs.readdirSync(OUT_DIR)) {
  const m = /^abstraction-police-(\d{4}-\d{2}-\d{2})\.md$/.exec(f);
  if (m && Date.now() - Date.parse(m[1]) > 45 * 86400000) fs.unlinkSync(path.join(OUT_DIR, f));
}

console.log(`ABSTRACTION POLICE ${statusLine}; see ${path.join(OUT_DIR, `abstraction-police-${today}.md`)}`);
