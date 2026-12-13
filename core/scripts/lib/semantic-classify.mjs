// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (operator directive, 2026-07-25 — classify the brief by MEANING, not by regex). The QA
// campaign kept proving the same lesson: regex classifiers are FORM-BOUND — the dead-Cyrillic family
// (tiers v3.3.2, open-ended in C9), near-miss phrasings, every new language a new hole. One cheap
// thinking-off LLM call now classifies the brief's semantics along every dimension the engine consumes,
// in ANY language, and the regex classifiers take two demoted roles they are actually good at:
//   • FALLBACK — the call failed / returned garbage → exact prior behavior, field by field;
//   • ENFORCEMENT FLOOR — a hold a regex fires (tests-requested, report-requested) can NEVER be
//     dropped by model opinion; the semantic signal can only ADD detections regexes miss.
// This mirrors the parity-oracle move: judge the MEANING (outputs), not the spelling (form).
// RECKON_SEMANTIC_CLASSIFY=0 restores pure-regex classification.

// "port" joined in v3.94.0 (operator product direction): the enum previously had NO way to answer "this is a
// language-to-language migration", so on an unset/auto method the classifier could only reroute a port brief
// to ddd/tdd — and the deterministic AND-gate floor was never consulted. "research" stays absent
// deliberately: unlike port it has no deterministic floor, so letting the classifier inject it would widen
// the unset default beyond briefs the engine can verify mechanically.
const METHODS = new Set(["tdd", "ddd", "bugfix", "reproduce", "measure", "optimize", "port"]);
const TIER_KEYS = new Set(["quick", "deep", "campaign"]);
const SCOPES = new Set(["node", "python", "both"]);
// v3.141.0: the two axes `--auto` tunes on. The advisor read them off English keywords alone ("carefully",
// "across the codebase"), so on a Russian brief every rigor-driven check stayed off — measured 8 → 0 flags on
// the same brief in the two languages. Same shape as the dead-Cyrillic tier bug (v3.3.2), one module over.
const RIGORS = new Set(["fast", "balanced", "max"]);
const SIZES = new Set(["normal", "large"]);

export function semanticClassifyEnabled(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.RECKON_SEMANTIC_CLASSIFY ?? "").trim());
}

export function buildClassifyPrompt(taskText) {
  return [
    "Classify this coding-task brief. The brief may be in ANY language — judge the MEANING, not keywords.",
    'Reply with STRICT JSON only (no prose): {"method": ..., "tier": ..., "backendScope": ..., "wantsTests": ...,',
    '"openEnded": ..., "liveAcceptance": ..., "integrationProne": ..., "requestsReport": ..., "rigor": ..., "size": ..., "removalTargets": ...}',
    "",
    "Field definitions (use null when unsure — null means 'no strong signal', never guess):",
    '- method: "tdd" (explicitly test-first / asks to write tests first), "bugfix" (fix a described defect/regression),',
    '  "reproduce" (reproduce an issue before fixing), "measure" (benchmark/profile something), "optimize" (make faster',
    '  with measurements), "ddd" (refactor/restructure/architecture work), "port" (rewrite/migrate code from one',
    '  programming language to another), or null (a plain feature build / unclear).',
    '- tier: "quick" (trivial mechanical change), "campaign" (long multi-part effort demanding maximum rigor), "deep"',
    "  (substantial single task), or null.",
    '- backendScope: "node" or "python" when the brief EXPLICITLY limits work to one backend, "both" when it explicitly',
    "  spans two mirrored backends, else null.",
    "- wantsTests: true ONLY if the brief explicitly asks for tests to be written/added; false if it explicitly forbids",
    "  them; null otherwise.",
    "- openEnded: true if the goal is subjective with no measurable criteria (\"make it prettier/better\"); false if the",
    "  brief carries concrete deliverables; null when unsure.",
    "- liveAcceptance: true if the brief demands REAL-execution acceptance (\"verify in the running app\", \"green unit",
    "  tests are not sufficient\"); else null.",
    "- integrationProne: true if the change spans subsystem interactions, a pipeline, two backends, or a render/canvas",
    "  path; else null.",
    "- requestsReport: true if the deliverable includes a written report/document (a named .md, «отчёт», an audit",
    "  write-up); else null.",
    '- rigor: "max" if the brief asks for care, thoroughness, production/critical stakes or "no regressions";',
    '  "fast" if it asks for a quick draft / prototype / throwaway; "balanced" when it says neither; null when unsure.',
    '- size: "large" if the work spans many files / modules / the whole codebase (a sweeping refactor, a migration);',
    '  "normal" for a change confined to one area; null when unsure.',
    '- removalTargets: up to 12 exact code identifiers the human explicitly asks to DELETE/REMOVE; [] if unsure.',
    '  Do not list symbols merely discussed, renamed, fixed, kept or removed from documentation. Never infer a target.',
    "",
    "TASK BRIEF:",
    String(taskText ?? "").slice(0, 4000)
  ].join("\n");
}

// Strict, enum-validated parse — a garbage field degrades to null (fallback to the regex), never throws.
export function parseClassification(text) {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let raw;
  try {
    raw = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const pickEnum = (v, set) => (typeof v === "string" && set.has(v.trim().toLowerCase()) ? v.trim().toLowerCase() : null);
  const pickBool = (v) => (v === true ? true : v === false ? false : null);
  return {
    method: pickEnum(raw.method, METHODS),
    tier: pickEnum(raw.tier, TIER_KEYS),
    backendScope: pickEnum(raw.backendScope, SCOPES),
    wantsTests: pickBool(raw.wantsTests),
    openEnded: pickBool(raw.openEnded),
    liveAcceptance: pickBool(raw.liveAcceptance),
    integrationProne: pickBool(raw.integrationProne),
    requestsReport: pickBool(raw.requestsReport),
    rigor: pickEnum(raw.rigor, RIGORS),
    size: pickEnum(raw.size, SIZES),
    // v3.194.0 (Z21): advice only; a semantic removal never grants permission to rewrite its protected oracle.
    removalTargets: Array.isArray(raw.removalTargets) ? [...new Set(raw.removalTargets.filter(v => typeof v === "string" && /^[A-Za-z_$][\w$]{0,127}$/.test(v)))].slice(0, 12) : []
  };
}

// One classification call. `call(messages) → { message }` is injected (a thinking-off flash-default
// streamChatCompletion in production). Returns the parsed profile or null — the caller falls back to
// regexes exactly as before. Never throws.
export async function classifyTask({ taskText, call } = {}) {
  const brief = String(taskText ?? "").trim();
  if (!brief || typeof call !== "function") return null;
  try {
    const res = await call([{ role: "user", content: buildClassifyPrompt(brief) }]);
    return parseClassification(res?.message?.content ?? "");
  } catch {
    return null;
  }
}

/**
 * v3.144.0 — the classification that picks a TIER gets the second chance the rest of the run already had. The
 * harness traced it: at both entries a declined classification fell straight into `chooseTierFromTask(text,
 * null)`, the keyword router defaulted to `deep`, and `applyTier` wrote model, effort and — for campaign — the
 * step budget on that basis, without a word. The companion re-classifies later (so rigor gets its second chance
 * and its abstention line); the tier had already been applied by then, and that was the one decision never
 * revisited. The harness measured 4 of 22 disagreements between two draws as `null` against an answer — so one
 * more cheap call resolves most declines. Returns the first profile that answers the tier, else the last profile
 * (which may be null), and says how many calls it took and whether the tier was declined in the end.
 */
export async function classifyTaskForTier({ taskText, call, attempts = 2 } = {}) {
  let last = null;
  let calls = 0;
  for (let i = 0; i < Math.max(1, attempts); i += 1) {
    calls += 1;
    const profile = await classifyTask({ taskText, call });
    if (profile) last = profile;
    if (profile?.tier) return { semantics: profile, calls, declined: false };
  }
  return { semantics: last, calls, declined: true };
}

// Compact progress line: only the signals that actually fired.
export function summarizeClassification(semantics) {
  if (!semantics) return "";
  const bits = [];
  for (const [k, v] of Object.entries(semantics)) {
    if (Array.isArray(v) && !v.length) continue;
    if (v !== null && v !== false) bits.push(`${k}=${v}`);
  }
  return bits.join(" · ");
}
