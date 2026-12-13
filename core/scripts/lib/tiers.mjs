// SPDX-License-Identifier: AGPL-3.0-or-later
// Tier presets (hyperresearch-inspired tier-adaptive routing): one word instead of a hand-picked flag
// combination. `--tier quick` = a fast cheap mechanical pass, `--tier deep` = the heavy single
// trajectory with panels, `--tier campaign` = the multi-trajectory siege (best-of-N + judges).
// `--tier auto` classifies the task text. NON-DESTRUCTIVE like the config advisor: a tier only fills
// what the user left unset — an explicit --model/--effort or an already-set RECKON_* env var always wins.

import { briefParts, taskIsOpenEnded } from "./methodology.mjs";
import { detectPortIntent } from "./migration-map.mjs";

export const TIERS = {
  quick: {
    label: "quick — fast mechanical pass (flash, thinking off, no panels)",
    model: "flash",
    effort: "low",
    flags: {}
  },
  deep: {
    label: "deep — heavy single trajectory (pro, max thinking, plan+review panels, readiness review)",
    model: null, // keep the default (pro)
    effort: "xhigh",
    flags: {
      RECKON_PLAN_PANEL: "on",
      RECKON_REVIEW_PANEL: "on",
      // FEEDBACK (operator, v3.89.0 follow-up): the heavy tiers buy judgment as well as trajectory — a DONE
      // write run gets the readiness review (anchored concerns, industry standards). Non-destructive as ever:
      // an explicit RECKON_READINESS=0 in the env wins.
      RECKON_READINESS: "1",
      // v3.157.0 (P2): and the brief judge — a checklist derived from the brief before the run, judged against
      // the diff after it, every answer anchored to a quote. Advisory, like the readiness review.
      RECKON_BRIEF_JUDGE: "1"
    }
  },
  campaign: {
    label: "campaign — multi-trajectory siege (deep + best-of-3 with a judge panel, wider budget, readiness review; a port is judged strictly)",
    model: null,
    effort: "xhigh",
    flags: {
      RECKON_PLAN_PANEL: "on",
      RECKON_REVIEW_PANEL: "on",
      RECKON_SAMPLES: "3",
      RECKON_JUDGES: "on",
      RECKON_MAX_ITERATIONS: "40",
      RECKON_READINESS: "1",
      RECKON_BRIEF_JUDGE: "1",
      // v3.170.0 (docs/port-pipeline-proposal.md §4.3): strict completeness for a PORT at this tier — `auto`
      // is strict when the run's method is port and the default otherwise, so the campaign's other briefs are
      // judged as before. The field's campaign was a port at this tier, and it said DONE with `types 1/35`.
      RECKON_COMPLETENESS: "auto"
    }
  }
};

// v3.141.0 — provenance for what auto-configuration wrote. A tier (and `--auto`) fills unset RECKON_* flags by
// writing them into the env, which is exactly how an operator sets them — so downstream nothing could tell a
// preset's tuned number from an explicit choice. Measured on the port budget: `--tier auto` on a migration
// brief picks campaign, campaign writes RECKON_MAX_ITERATIONS=40, and the port-mode check that scales the
// budget to the source volume ("unless the operator set one explicitly, which always wins") read that 40 as
// the operator's cap — 40 steps for a 4 000-line port that would otherwise have had 250. The record travels
// with the env into the detached background worker (spawned with `env: process.env`), so it survives the
// process boundary the tier itself never crosses. Written only when something was actually filled; a
// pre-set env var (the operator's) is never listed.
export const AUTO_APPLIED_ENV = "RECKON_AUTO_APPLIED";

/** The RECKON_* names auto-configuration filled in this env, as a Set (empty when nothing was). */
export function autoAppliedNames(env = process.env) {
  return new Set(
    String(env?.[AUTO_APPLIED_ENV] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

/** Did auto-configuration (not the operator) write this flag? */
export function autoApplied(env, name) {
  return autoAppliedNames(env).has(String(name ?? ""));
}

/** Record that auto-configuration filled these flags. Union with what is already recorded; sorted for stability. */
export function recordAutoApplied(env, names = []) {
  const have = autoAppliedNames(env);
  for (const name of names) {
    const n = String(name ?? "").trim();
    if (n) have.add(n);
  }
  if (have.size > 0 && env) env[AUTO_APPLIED_ENV] = [...have].sort().join(",");
  return have;
}

export function resolveTier(name) {
  const key = String(name ?? "").trim().toLowerCase();
  if (!key) return null;
  if (key === "auto") return "auto";
  if (Object.hasOwn(TIERS, key)) return key;
  throw new Error(`Unknown --tier '${name}'. Use: ${[...Object.keys(TIERS), "auto"].join(", ")}.`);
}

// PLUGIN-DEV-FEEDBACK-v3.3 (P2): JS `\b` and `\w` are ASCII-only EVEN under /u, so every Cyrillic
// alternative inside `\b(...)\b` was dead — `--tier auto` routed all Russian tasks to "deep".
// Unicode-aware word boundaries via lookarounds + `\p{L}` word chars. Stems cover noun AND verb
// forms: «мигр…» catches both «миграция» and «мигрировать» (they share only «мигр» — the tester's
// probe caught the narrower «мигра…» missing the verb); «констант…» covers the declensions the old
// `константу?` + trailing boundary rejected.
// Boundary classes include `_` to keep ASCII \b's identifier semantics: "typo" INSIDE
// `handle_typo_case` must not classify the task as quick.
// Mechanical one-liners: rename/typo/bump/log tweaks — short AND trivially-scoped.
const QUICK_RE =
  /(?<![\p{L}\p{N}_])(typo|rename|перенос|опечатк\p{L}*|bump|comment|коммент\p{L}*|log(?:ging)? line|add a log|remove console|whitespace|format(?:ting)?|констант\p{L}*|constant)(?![\p{L}\p{N}_])/iu;
// Sprawling multi-part work: migrations, cross-cutting rewrites, explicit multi-step lists.
// «(ре)рефактор…/refactor… + весь/все/всего» and «мигр…» cover both noun and verb forms.
const CAMPAIGN_RE =
  /(?<![\p{L}\p{N}_])(migrat\p{L}+|мигр\p{L}+|rewrite|перепи\p{L}+|(?:refactor|(?:от)?рефактор)\p{L}* (?:all|every|весь|вс[её]\p{L}*)|across (?:the )?(?:codebase|repo|project)|по всему (?:проекту|репозиторию)|end[- ]to[- ]end|полность\p{L}*)(?![\p{L}\p{N}_])/iu;

// v3.160.0 — THE STRUCTURAL FLOOR. Measured on the 55-brief corpus: the keyword router sent two multi-part
// briefs to `quick` — "Add retry, add tests, update the docs, and BUMP the version" (four requirements) and
// "RENAME the config loader. Update every caller to the new name" (two) — because a word from QUICK_RE outweighed
// the structure. Quick means flash, thinking off, no readiness, no judge: exactly the run a multi-part brief must
// not get, since completeness is the risk there. The engine already decomposes the brief, detects a port and
// classifies an open-ended request; the router simply never asked. It asks now, and the answer is a FLOOR:
//   >= 4 requirements                          campaign  (the same bar as >= 3 numbered steps)
//   >= 2 requirements, a port, or open-ended   deep      (readiness and the judge are what those briefs need)
// A floor raises and never lowers, and it applies after BOTH routers: the meaning classifier keeps the
// meaning-over-form contract for everything above the floor, but a four-requirement brief is not `quick`
// whatever it is judged to mean.
const TIER_ORDER = ["quick", "deep", "campaign"];

/** The structural floor for a brief — `{ tier, why }` — or null when the structure says nothing. */
export function tierFloor(text) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  const parts = briefParts(t).length;
  if (parts >= 4) return { tier: "campaign", why: `${parts} requirements` };
  if (parts >= 2) return { tier: "deep", why: `${parts} requirements` };
  if (detectPortIntent(t)) return { tier: "deep", why: "a port" };
  if (taskIsOpenEnded(t)) return { tier: "deep", why: "an open-ended brief" };
  return null;
}

function raiseToFloor(tier, floor) {
  if (!floor) return { tier, floored: false };
  const below = TIER_ORDER.indexOf(tier) < TIER_ORDER.indexOf(floor.tier);
  return below ? { tier: floor.tier, floored: true } : { tier, floored: false };
}

/**
 * v3.144.0 — the tier decision with its SOURCE. `chooseTierFromTask` defaults to "deep", so a declined meaning
 * classification does not degrade to "no tier" — it degrades to a specific one, and until now nothing said which
 * router chose it. The same `sources` idea the advisor's signals carry since v3.143.0. v3.160.0: `floor` says
 * when the structure raised the router's answer, and to what.
 */
export function chooseTierDetailed(text, semantics = null) {
  const semTier = semantics?.tier;
  const floor = tierFloor(text);
  if (typeof semTier === "string" && Object.prototype.hasOwnProperty.call(TIERS, semTier)) {
    const raised = raiseToFloor(semTier, floor);
    return { tier: raised.tier, source: "meaning", floor: raised.floored ? floor : null };
  }
  const raised = raiseToFloor(keywordTier(text), floor);
  return { tier: raised.tier, source: "keywords", floor: raised.floored ? floor : null };
}

/** The keyword router alone — what the words say, before the structure has its say. */
function keywordTier(text) {
  const t = String(text ?? "").trim();
  if (!t) return "deep";
  const numberedSteps = (t.match(/^\s*(?:\d+[.)]|[-*])\s+/gm) ?? []).length;
  if (CAMPAIGN_RE.test(t) || t.length > 600 || numberedSteps >= 3) return "campaign";
  if (t.length < 140 && QUICK_RE.test(t)) return "quick";
  return "deep";
}

/** Classify the task text into a tier key. Bias: default to "deep" — misjudging heavy work as quick costs more than the reverse. */
export function chooseTierFromTask(text, semantics = null) {
  return chooseTierDetailed(text, semantics).tier;
}

/**
 * v3.160.0 — the tier a run gets when the operator named none. Unset means what it always meant: no preset, no
 * panels, no judgment (the operator's decision, standing since the `deep`-default question was first raised).
 * `RECKON_TIER_DEFAULT=auto` makes the router run for every task that did not say; a tier key names one.
 */
export function resolveDefaultTier(env = process.env) {
  const raw = String(env?.RECKON_TIER_DEFAULT ?? "").trim().toLowerCase();
  if (!raw) return null;
  if (raw === "auto" || Object.hasOwn(TIERS, raw)) return raw;
  // Named by its own setting: the CLI's "--tier" wording would send the operator to a flag they never passed.
  throw new Error(`Unknown RECKON_TIER_DEFAULT '${raw}'. Use: ${[...Object.keys(TIERS), "auto"].join(", ")}, or unset it.`);
}

/**
 * Apply a tier non-destructively. Inputs: the resolved tier key, the user's explicit model/effort
 * (null when unset), and the live env. Returns { model, effort, envApplied: ["NAME=value", ...] } —
 * envApplied lists only the flags actually written (unset ones), for the observability line.
 */
export function applyTier(tierKey, { model = null, effort = null, env = process.env } = {}) {
  const tier = TIERS[tierKey];
  if (!tier) {
    return { model, effort, envApplied: [] };
  }
  const envApplied = [];
  for (const [name, value] of Object.entries(tier.flags)) {
    if (env[name] !== undefined && String(env[name]).trim() !== "") continue; // explicit env wins
    env[name] = value;
    envApplied.push(`${name}=${value}`);
  }
  // The provenance record is not itself a tuning flag: it is deliberately absent from envApplied (the ⚙ line).
  if (envApplied.length > 0) recordAutoApplied(env, envApplied.map((s) => s.split("=")[0]));
  return {
    model: model ?? tier.model,
    effort: effort ?? tier.effort,
    envApplied
  };
}
