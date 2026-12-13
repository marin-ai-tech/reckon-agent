// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator, after benchmark B1): "for spec-reproduction, go the standard way — take the task and
// decompose it in analysis and design as finely as possible into blocks, build prototypes, evaluate them, and
// grow the functionality from the prototype until the full expanded description is met."
//
// B1's measurement is what this attacks: route COVERAGE was complete (54 implemented of 53 documented) while
// the DESCRIBED semantics were thin — 63% against behaviour the docs actually describe, with every real
// shortfall being a unit whose own docstring stated the behaviour ("responds to If-None-Match … appropriately")
// that the implementation skipped. So the decomposition is by DOCUMENTED UNITS (routes/endpoints, parsed
// mechanically from the referenced spec — never model-guessed), the first block is an explicit PROTOTYPE, the
// evaluation of each block is its own gate step, and each unit's test must be derived from that unit's own
// documented sentence. The sequence is driven by the same first-failing-step gate-chain machinery the port
// blocks use; DONE still means every gate green, the operator's product gate last.

import { forEachMatch } from "./regex-count.mjs";

export const DEFAULT_SPEC_BLOCK_UNITS = 8;
export const SPEC_UNITS_MIN = 10; // below this, one pass needs no decomposition

// A documented unit: a route-ish path on its own line context — a table row, a heading, or a backticked
// mention. Conservative: must start with `/`, sane charset, length-capped; duplicates collapse in doc order.
const SPEC_UNIT_RE = /(?:^|[|\s(`])(\/[a-z0-9_:<>{}.\-][a-z0-9_:<>{}.\-/]{0,60})(?=[`)|\s,]|$)/gim;
// A command-style unit (benchmarks §3 open-defect #2): an FTP/SMTP/CLI spec enumerates UPPERCASE commands,
// not routes — B3's reference documents 46 FTP commands and the route pattern saw 4 filesystem paths from a
// tutorial. Conservative: 3–10 uppercase chars opening a structured line (list item, table cell, heading,
// backtick), so prose acronyms mid-sentence stay out.
const SPEC_COMMAND_RE = /^[\t ]*(?:[-*>|#]+[\t ]*)*`?([A-Z][A-Z0-9]{2,9})`?(?=[\t :,|`]|$)/gm;
// A line that looks STRUCTURED — a table row, a heading, or carrying backticks. A route mentioned only in
// running prose (a tutorial's `/home/user`) is an example, not a documented unit.
const STRUCTURED_LINE_RE = /^[\t ]*(?:#|\|)|`/;

function collect(specText, re, group = 1) {
  const seen = new Set();
  const out = [];
  forEachMatch(String(specText ?? ""), re, (m) => {
    const unit = m[group].replace(/[.,;:]+$/, "");
    if (unit.length < 2 || seen.has(unit)) return;
    seen.add(unit);
    out.push(unit);
    if (out.length >= 400) return;
  });
  return out;
}

/**
 * Both unit families, and the CHOSEN one. Routes count only when some occurrence sits on a structured line;
 * the winning family must clear SPEC_UNITS_MIN and dominate the other 2:1 — a spec that enumerates nothing
 * clearly chooses nothing, and the decomposition declines rather than building a gate chain on noise
 * (benchmarks §3 #2: "a spec mentioning ten or more paths would decompose by those paths").
 */
export function extractSpecUnitFamilies(specText) {
  const text = String(specText ?? "");
  const structured = new Set(
    text.split("\n").filter((l) => STRUCTURED_LINE_RE.test(l)).join("\n").split("\n")
  );
  const structuredBlob = [...structured].join("\n");
  const routes = collect(structuredBlob, SPEC_UNIT_RE);
  const commands = collect(text, SPEC_COMMAND_RE).filter((c) => !["GET", "PUT", "POST", "HEAD", "PATCH", "DELETE", "OPTIONS", "TRACE", "HTTP", "HTTPS", "JSON", "YAML", "TODO", "NOTE", "API"].includes(c));
  const pick = (units, kind, other) => (units.length >= SPEC_UNITS_MIN && units.length >= 2 * other.length ? { kind, units } : null);
  const chosen = pick(routes, "routes", commands) ?? pick(commands, "commands", routes) ?? null;
  return { routes, commands, chosen };
}

/** Ordered, deduplicated documented ROUTE units — kept for compatibility; the chooser above is the caller. */
export function extractSpecUnits(specText) {
  return collect(String(specText ?? ""), SPEC_UNIT_RE);
}

/**
 * Plan the build as ordered blocks of documented units. Block 1 is the PROTOTYPE (the skeleton plus the
 * first units — the thing to evaluate before growing); later blocks expand it. Deterministic from
 * (units, maxUnits, attempts): a block whose key failed a full run re-packs at half size on the next plan —
 * the same "it grew, decompose further" contract the port blocks carry.
 */
export function planSpecBlocks(units, { maxUnits = DEFAULT_SPEC_BLOCK_UNITS, attempts = {} } = {}) {
  const list = (units ?? []).filter((u) => typeof u === "string" && u.length > 1);
  if (list.length === 0) return [];
  const pack = (seq, size) => {
    const blocks = [];
    for (let i = 0; i < seq.length; i += size) {
      const slice = seq.slice(i, i + size);
      blocks.push({ units: slice, key: slice[0] });
    }
    return blocks;
  };
  const base = pack(list, Math.max(2, maxUnits));
  const out = [];
  for (const block of base) {
    const tries = Number(attempts?.[block.key]) || 0;
    if (tries > 0 && block.units.length > 2) {
      out.push(...pack(block.units, Math.max(2, Math.floor(Math.max(2, maxUnits) / 2 ** tries))));
    } else {
      out.push(block);
    }
  }
  if (out.length > 0) out[0].prototype = true;
  return out;
}

// Scaffolding-free per-block test runners — same contract as the port blocks, spec-specific paths.
const SPEC_RUNNERS = {
  javascript: { path: (i) => `reckon_spec_tests/spec_block_${i}.test.mjs`, command: (p) => `node --test ${p}` },
  typescript: { path: (i) => `reckon_spec_tests/spec_block_${i}.test.mjs`, command: (p) => `node --test ${p}` },
  python: { path: (i) => `reckon_spec_tests/test_spec_block_${i}.py`, command: (p) => `python ${p}` }
};

export function specBlockGate(targetLang, index) {
  const r = SPEC_RUNNERS[String(targetLang ?? "").toLowerCase()];
  if (!r) return null;
  const p = r.path(index);
  return { path: p, command: r.command(p) };
}

/** One gate step per block, the operator's product gate last; null when synthesis has no business existing. */
export function synthesizeSpecGateChain({ blocks, targetLang, operatorChain } = {}) {
  if (!Array.isArray(blocks) || blocks.length < 2) return null;
  if (Array.isArray(operatorChain) && operatorChain.length > 1) return null;
  const steps = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const g = specBlockGate(targetLang, i + 1);
    if (!g) return null;
    steps.push({ name: `spec-block-${i + 1}`, command: g.command });
  }
  const product = Array.isArray(operatorChain) && operatorChain.length === 1 ? operatorChain[0] : null;
  if (product) steps.push({ name: product.name && product.name !== product.command ? product.name : "product", command: product.command });
  return steps;
}

/** The staged-build directive: analysis first, prototype, evaluate, expand — the operator's process, named. */
export function renderSpecBlocksBrief(blocks, targetLang) {
  const lines = [
    "SPEC BLOCKS — this build is decomposed by its own documented units. The process:",
    "1. ANALYSIS FIRST: before writing code for a block, read each of its units' documentation and write down",
    "   (in your plan) the observable behaviour it states — status codes, headers, response fields.",
    "2. Block 1 is the PROTOTYPE: the minimal running skeleton plus its listed units, evaluated by its own",
    "   test file below. Do not grow past the prototype until its gate step is green.",
    "3. Then EXPAND block by block, in order. Do not touch a later block's units before the current gate is",
    "   green.",
    "4. Each unit's test must be DERIVED FROM THAT UNIT'S OWN DOCUMENTED SENTENCE — if the doc says a route",
    "   \"responds to If-None-Match\", the test sends If-None-Match and asserts the documented response. Do not",
    "   test only that the route exists; the described behaviour is the deliverable.",
    "5. If a block turns out larger than it looks, say so plainly and finish what fits — the next resume will",
    "   split that block automatically.",
    ""
  ];
  blocks.forEach((b, i) => {
    const g = specBlockGate(targetLang, i + 1);
    lines.push(`Block ${i + 1}${b.prototype ? " (PROTOTYPE)" : ""}: ${b.units.join(", ")}`);
    if (g) lines.push(`  test file: ${g.path}   gate step: ${g.command}`);
  });
  return lines.join("\n");
}
