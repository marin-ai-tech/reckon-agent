#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// The P4 instrument (docs/completeness-proposal.md): a labelled corpus of briefs, and the two completeness
// oracles measured against it — the STRUCTURAL checklist (`briefParts` / `briefPartTargets`, offline, every
// run of this script) and the evidence-bound JUDGE (`brief-judge.mjs`, only for rows that carry a finished
// run's material and a label, and only when a key is set).
//
// DevAI (arXiv 2410.10934) and RuVerBench (2606.29920) exist because judges are calibrated on human labels. The
// engine's calibration so far is its own ten briefs plus the harness's sixteen; the operator's real briefs are
// what this file is for. One row per line, JSON:
//
//   { "id", "lang", "brief", "arm": true|false,           // must the completeness hold arm (>= 2 parts)?
//     "targets": ["README", "src/client.js"],              // paths / bare files / identifiers the brief names
//     "work": { "touchedFiles": [...], "diffExcerpt": "...", "gateTail": "..." },   // optional: a finished run
//     "labels": { "<checklist item text>": "satisfied"|"unsatisfied" } }               // optional: human labels
//
// Usage:
//   node core/scripts/analysis/brief-corpus.mjs [corpus.jsonl]            structural metrics (offline)
//   node core/scripts/analysis/brief-corpus.mjs --judge [corpus.jsonl]    + judge alignment on labelled rows
//
// What is measured, in the vocabulary of the survey:
//   arm precision   — of the briefs that armed, how many should have (a false arm is the silent direction:
//                     a completeness hold firing on a one-requirement brief)
//   arm recall      — of the briefs that should arm, how many did (a miss is the status quo before v3.154.0)
//   target recall   — of the addressable targets the labeller named, how many the parts name (DRFR's numerator)
//   judge alignment — of the labelled items, how many the judge answered the same way (undecidable counts
//                     against it: an abstention is honest and is still a miss against a human label)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { briefParts, briefPartTargets } from "../lib/methodology.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CORPUS = path.resolve(HERE, "..", "..", "tests", "fixtures", "brief-corpus.jsonl");

export function loadCorpus(file = DEFAULT_CORPUS) {
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      const row = JSON.parse(l);
      if (typeof row.brief !== "string" || typeof row.arm !== "boolean") throw new Error(`row ${i + 1}: needs "brief" and "arm"`);
      return { targets: [], ...row };
    });
}

/** The structural half, offline. */
export function measureStructural(rows) {
  const out = { rows: [], armed: 0, shouldArm: 0, truePos: 0, falseArm: 0, missed: 0, targets: 0, targetsHit: 0 };
  for (const row of rows) {
    const parts = briefParts(row.brief);
    const armed = parts.length >= 2;
    const named = new Set(parts.flatMap((p) => {
      const t = briefPartTargets(p);
      return [...t.paths, ...t.symbols].map((s) => s.toLowerCase());
    }));
    const hit = (row.targets ?? []).filter((t) => {
      const needle = String(t).toLowerCase();
      const base = needle.split("/").pop();
      return [...named].some((n) => n === needle || n === base || needle.endsWith(`/${n}`) || n.endsWith(`/${base}`));
    });
    if (armed) out.armed += 1;
    if (row.arm) out.shouldArm += 1;
    if (armed && row.arm) out.truePos += 1;
    if (armed && !row.arm) out.falseArm += 1;
    if (!armed && row.arm) out.missed += 1;
    // Target recall is a property of ARMING briefs: a one-demand brief yields no parts by construction, so a
    // target it names is nobody's to miss here (the named-test-file hold reads those). Counting it would
    // charge the decomposition for a row it is not supposed to see — the first run of this script did.
    if (row.arm) {
      out.targets += (row.targets ?? []).length;
      out.targetsHit += hit.length;
    }
    out.rows.push({ id: row.id, lang: row.lang, want: row.arm, armed, parts: parts.length, targets: (row.targets ?? []).length, targetsHit: hit.length, ok: armed === row.arm });
  }
  out.armPrecision = out.armed ? out.truePos / out.armed : null;
  out.armRecall = out.shouldArm ? out.truePos / out.shouldArm : null;
  out.targetRecall = out.targets ? out.targetsHit / out.targets : null;
  return out;
}

/** The judge half — only rows with `work` and `labels`, only with a key. `judge` is injected for tests. */
export async function measureJudge(rows, { judge }) {
  const labelled = rows.filter((r) => r.work && r.labels && Object.keys(r.labels).length > 0);
  const out = { rows: [], labelled: labelled.length, items: 0, agreed: 0, undecidable: 0 };
  for (const row of labelled) {
    const items = Object.keys(row.labels).map((text, i) => ({ id: `c${i + 1}`, text, checkable: true }));
    const result = await judge({ brief: row.brief, items, ...row.work });
    if (!result || result.errored) {
      out.rows.push({ id: row.id, errored: result?.errored ?? "no result" });
      continue;
    }
    let agreed = 0;
    let undecidable = 0;
    for (const j of result.items) {
      const want = row.labels[j.text];
      if (j.verdict === "undecidable") undecidable += 1;
      else if (j.verdict === want) agreed += 1;
    }
    out.items += result.items.length;
    out.agreed += agreed;
    out.undecidable += undecidable;
    out.rows.push({ id: row.id, items: result.items.length, agreed, undecidable });
  }
  out.alignment = out.items ? out.agreed / out.items : null;
  return out;
}

const pct = (x) => (x == null ? "n/a" : `${Math.round(x * 100)}%`);

async function main() {
  const args = process.argv.slice(2);
  const wantJudge = args.includes("--judge");
  const file = args.find((a) => !a.startsWith("--")) ?? DEFAULT_CORPUS;
  const rows = loadCorpus(file);
  const s = measureStructural(rows);
  console.log(`brief corpus: ${rows.length} row(s) from ${path.relative(process.cwd(), file)}\n`);
  console.log("STRUCTURAL (briefParts / briefPartTargets, offline)");
  console.log(`  arm precision  ${pct(s.armPrecision)}   (${s.truePos} right of ${s.armed} armed; ${s.falseArm} false arm(s) — the silent direction)`);
  console.log(`  arm recall     ${pct(s.armRecall)}   (${s.truePos} of ${s.shouldArm} that should arm; ${s.missed} missed)`);
  console.log(`  target recall  ${pct(s.targetRecall)}   (${s.targetsHit} of ${s.targets} labelled targets named by a part)`);
  const wrong = s.rows.filter((r) => !r.ok);
  if (wrong.length) {
    console.log("\n  rows the structural half gets wrong:");
    for (const r of wrong) console.log(`    ${r.id} (${r.lang})  want ${r.want ? "arm" : "blind"}  got ${r.armed ? "arm" : "blind"} (${r.parts} part(s))`);
  }
  if (wantJudge) {
    const labelled = rows.filter((r) => r.work && r.labels);
    if (labelled.length === 0) {
      console.log("\nJUDGE: no row carries `work` and `labels` — add finished runs with human labels to measure it.");
      return;
    }
    if (!process.env.RECKON_API_KEY) {
      console.log(`\nJUDGE: ${labelled.length} labelled row(s), but RECKON_API_KEY is not set — the judge needs a model.`);
      return;
    }
    const { judgeBrief } = await import("../lib/brief-judge.mjs");
    const { streamChatCompletion, thinkingFromEffort, resolveRuntime } = await import("../lib/llm.mjs");
    const rt = resolveRuntime(null);
    const j = await measureJudge(rows, {
      judge: (input) =>
        judgeBrief({
          ...input,
          ask: async (prompt) => {
            const out = await streamChatCompletion({ model: rt.model, thinking: thinkingFromEffort("low"), messages: [{ role: "system", content: "You judge whether finished work satisfies a checklist. Follow the HARD RULES exactly; output only the JSON object." }, { role: "user", content: prompt }] });
            return out.message.content;
          }
        })
    });
    console.log(`\nJUDGE (evidence-bound, ${j.labelled} labelled row(s))`);
    console.log(`  alignment      ${pct(j.alignment)}   (${j.agreed} of ${j.items} items answered as the label; ${j.undecidable} abstained)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err?.stack ?? String(err));
    process.exit(1);
  });
}
