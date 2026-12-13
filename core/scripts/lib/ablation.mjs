// SPDX-License-Identifier: AGPL-3.0-or-later
// ABLATION — the instrument, not a feature.
//
// From Boris Cherny's account of how Claude Code's harness is actually built: "you delete the entire system
// prompt and then you bring it back line by line to figure out what is the impact of each individual line…
// an ablation essentially is an eval where you delete things to figure out the impact." Claude Code ships an
// undocumented `CLAUDE_CODE_SIMPLE=1` that strips every system prompt including the tools', used exactly this
// way — and the reported finding is that the model is *slightly more intelligent* without them.
//
// Held against this engine, that is not an interesting idea — it is an indictment. A field run injects
// **≈6198 tokens of directive** into its cacheable prefix, we ship eighteen finish holds, and not one of them
// has ever been tested by removal. v3.66.0 gave every hold a counter because "you cannot optimise what you do
// not measure", and that release said plainly that nothing yet acts on the counts. Counting is the weaker
// half: a hold that fires often can still be worthless, and only deleting it and measuring the outcome can
// tell the difference. We could not delete it. This module is the missing switch.
//
// It is deliberately an operator instrument with `autoMode: never`: the point is to run the benchmark with a
// group removed and compare, not to tune a production run. And an ablated run SAYS SO, everywhere it reports —
// a measurement whose configuration is not recorded beside it is how a sweep gets attributed to the wrong
// thing, which this project has already had happen once and wrote down.

/** The removable groups. Each maps to one real injection point, so a result attributes to something specific. */
export const ABLATION_GROUPS = Object.freeze({
  rules: "the DRY/KISS/YAGNI + project-convention preamble",
  method: "the methodology directive for the selected --method",
  metrics: "the baseline-metrics preamble",
  map: "the project map / monolith preamble",
  arch: "the detected-architecture preamble",
  contract: "the contract/API preamble",
  skills: "learned-skill injection and the Agent Skills index"
});

// NOT ablatable, and named here so the gap is visible rather than merely absent: the eighteen finish holds.
// Each site is `heldFinish(...)` followed by its own tool-result push and `continue`, and the guards are not
// uniform (the 0-edit rejection has no one-shot flag at all), so removing them is per-site work rather than one
// switch. Passing `holds` is answered with that, not silently accepted — an instrument that reports removing
// something it did not remove would produce exactly the false measurement it exists to prevent.
const DECLARED_UNSUPPORTED = { holds: "finish holds cannot be ablated by a flag yet — each of the eighteen sites needs its own gate, and the guards are not uniform" };

const ALIASES = { all: Object.keys(ABLATION_GROUPS), prompts: ["rules", "method", "metrics", "map", "arch", "contract", "skills"] };

/**
 * Parse RECKON_ABLATE. Unknown names are RETURNED, not ignored: a typo that silently ablates nothing would
 * produce a "no effect" result that reads as evidence about the directive rather than about the typo.
 */
export function resolveAblation(env = process.env) {
  const raw = String(env?.RECKON_ABLATE ?? "").trim();
  if (!raw) return { groups: new Set(), unknown: [], raw: "" };
  const groups = new Set();
  const unknown = [];
  const unsupported = [];
  for (const piece of raw.split(/[,\s]+/).filter(Boolean)) {
    const key = piece.toLowerCase();
    if (ALIASES[key]) {
      for (const g of ALIASES[key]) groups.add(g);
    } else if (key in DECLARED_UNSUPPORTED) {
      unsupported.push(key);
    } else if (key in ABLATION_GROUPS) {
      groups.add(key);
    } else {
      unknown.push(piece);
    }
  }
  return { groups, unknown, unsupported, raw };
}

export function isAblated(ablation, group) {
  return Boolean(ablation?.groups?.has(group));
}

/** Blank a preamble when its group is ablated. The single call every injection point goes through. */
export function ablatePreamble(ablation, group, text) {
  return isAblated(ablation, group) ? "" : text;
}

/**
 * The line every surface prints when anything is ablated. Loud on purpose: an ablated run is an experiment,
 * and a reader who does not know that will read its output as the product's normal behaviour.
 */
export function ablationNote(ablation) {
  const parts = [];
  if (ablation?.unknown?.length) {
    parts.push(
      `RECKON_ABLATE: unknown group(s) ${ablation.unknown.join(", ")} — ignored. Valid: ${Object.keys(ABLATION_GROUPS).join(", ")}, all, prompts.`
    );
  }
  for (const u of ablation?.unsupported ?? []) {
    parts.push(`RECKON_ABLATE: ${DECLARED_UNSUPPORTED[u]}. Nothing was removed for "${u}".`);
  }
  const groups = [...(ablation?.groups ?? [])].sort();
  if (groups.length > 0) {
    parts.push(
      `ABLATION RUN — ${groups.length} directive group(s) REMOVED: ${groups.join(", ")}. ` +
        "This is an experiment, not normal behaviour: compare it against an un-ablated run on the same task " +
        "before concluding anything, and do not read this run's result as the product's."
    );
  }
  return parts.join(" ");
}

/** Machine-readable, for a benchmark's provenance record — a sweep must be able to state what it measured. */
export function ablationSummary(ablation) {
  return {
    ablated: [...(ablation?.groups ?? [])].sort(),
    unknown: [...(ablation?.unknown ?? [])],
    active: (ablation?.groups?.size ?? 0) > 0
  };
}
