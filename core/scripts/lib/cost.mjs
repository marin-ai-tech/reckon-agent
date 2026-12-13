// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { resolveStateDir } from "./state.mjs";

// Idea from chutes-cursor-agent's token_tracker, extended: a $ cost estimate (it tracked tokens only)
// and a cumulative per-workspace ledger across runs. Costs are an ESTIMATE — the operator's actual
// contract price is authoritative, so every price is overridable via env. Defaults are published-
// DeepSeek-style prices (USD per 1,000,000 tokens) so the figure is reasonable out of the box.
const DEFAULT_PRICES = { inputHit: 0.07, inputMiss: 0.27, output: 1.1 };
// v3.187.0 (cost-cap, ENG-1): the table above is the engine's ONE configured basis and it describes the engine's own
// DeepSeek models - nothing else. It used to price every usage object whatever model or provider produced it, so a run
// on another model read as a DeepSeek-priced one, and summing different models' tokens assumed they share rates. The
// table now prices only these ids (the ones llm.mjs's aliases resolve to); any other model is UNKNOWN unless the
// operator sets a complete RECKON_PRICE_* trio (explicit 0 allowed). No price is fetched or invented during a run.
const ENGINE_PRICED_MODELS = new Set(["deepseek-v4-flash", "deepseek-v4-pro"]);
const PRICE_ENV = { inputHit: "RECKON_PRICE_INPUT_HIT", inputMiss: "RECKON_PRICE_INPUT_MISS", output: "RECKON_PRICE_OUTPUT" };
const DAILY_RETENTION_DAYS = 90;
// v3.187.0 (cost-cap, ENG-1 - correction round 2, the lead's counterexample #1 in review.mjs): the table describes ONE
// provider's prices, and a model id says nothing about who serves it - a proxy, a self-hosted gateway or a lookalike host
// can answer to `deepseek-v4-flash` and bill at its own rate. Round 1 priced by the id alone, so a capped run against
// https://unpriced.example.invalid/v1 was admitted at DeepSeek's rates. The table now applies only when the request's
// ORIGIN is the engine's own - https, the exact host api.deepseek.com, the default port, no userinfo, no query, and the
// root, /v1 or the strict-tools /beta path - parsed with URL, never matched as a substring or a suffix. Any other
// endpoint needs a complete operator RECKON_PRICE_* trio (explicit 0 stays valid for a free local provider).
const TRUSTED_ENGINE_HOST = "api.deepseek.com";
const TRUSTED_ENGINE_PATHS = new Set(["/", "/v1", "/v1/", "/beta", "/beta/"]);
const DEFAULT_ENGINE_BASE_URL = "https://api.deepseek.com";
const PRICE_DECIMAL = /^\+?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

const LEDGER_FILE = "usage-ledger.json";

function priceTable(env = process.env) {
  const num = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    inputHit: num(env.RECKON_PRICE_INPUT_HIT, DEFAULT_PRICES.inputHit),
    inputMiss: num(env.RECKON_PRICE_INPUT_MISS, DEFAULT_PRICES.inputMiss),
    output: num(env.RECKON_PRICE_OUTPUT, DEFAULT_PRICES.output)
  };
}

function readPriceOverrides(env = process.env) {
  const values = {};
  let count = 0;
  let invalid = false;
  for (const [key, name] of Object.entries(PRICE_ENV)) {
    const raw = env?.[name];
    if (raw === undefined || raw === null || String(raw).trim() === "") continue;
    // v3.187.0 (cost-cap, round 2): a decimal, not whatever Number() accepts ("0x10", "1_0" and " " are not rates).
    const text = String(raw).trim();
    const n = PRICE_DECIMAL.test(text) ? Number(text) : NaN;
    if (Number.isFinite(n) && n >= 0) {
      values[key] = n;
      count += 1;
    } else {
      invalid = true;
    }
  }
  return { values, count, invalid };
}

/**
 * v3.187.0 (cost-cap, round 2): the provider a request actually goes to - the call's own baseUrl, else the environment's
 * RECKON_BASE_URL, else the engine default (the same order llm.mjs's getBaseUrl uses; the strict-tools /beta default is
 * the same trusted origin).
 */
export function resolveProviderBaseUrl(baseUrl, env = process.env) {
  const given = typeof baseUrl === "string" ? baseUrl.trim() : "";
  if (given) return given;
  const fromEnv = typeof env?.RECKON_BASE_URL === "string" ? env.RECKON_BASE_URL.trim() : "";
  return fromEnv || DEFAULT_ENGINE_BASE_URL;
}

/** v3.187.0 (cost-cap, round 2): true only for the engine's own DeepSeek origin (see TRUSTED_ENGINE_HOST above). */
export function isTrustedEngineOrigin(baseUrl) {
  let url;
  try {
    url = new URL(String(baseUrl ?? ""));
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  if (url.hostname !== TRUSTED_ENGINE_HOST) return false;
  if (url.port !== "") return false;
  if (url.search !== "" || url.hash !== "") return false;
  return TRUSTED_ENGINE_PATHS.has(url.pathname);
}

/** The provider part of a ledger/budget key: the URL's host, or "unknown" when it cannot be parsed. */
export function providerLabel(baseUrl) {
  try {
    return new URL(String(baseUrl)).host || "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * v3.187.0 (cost-cap): the trusted price of one model, with where it came from - or null when there is none. A
 * complete RECKON_PRICE_* trio prices any model; the engine table prices only the engine's own models (a partial
 * override adjusts it); an override that is set but unreadable makes the price unknown rather than quietly default.
 * v3.187.0 (cost-cap, round 2): the price binds the model AND the provider - the engine table needs the trusted origin.
 */
export function resolvePricing(model, env = process.env, { baseUrl = "" } = {}) {
  const o = readPriceOverrides(env);
  if (o.invalid) return null;
  if (o.count === 3) return { rates: { ...o.values }, provenance: "RECKON_PRICE_* (operator rates, est.)" };
  const id = String(model ?? "").trim().toLowerCase();
  if (!ENGINE_PRICED_MODELS.has(id)) return null;
  if (!isTrustedEngineOrigin(resolveProviderBaseUrl(baseUrl, env))) return null;
  return {
    rates: { ...DEFAULT_PRICES, ...o.values },
    provenance: o.count > 0 ? "engine table + RECKON_PRICE_* (est.)" : "engine table (published DeepSeek rates, est.)"
  };
}

const isTokenCount = (v) => Number.isSafeInteger(v) && v >= 0;
const isMoney = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const LEDGER_MAX_MODELS = 256;

/**
 * v3.187.0 (cost-cap, round 2 - the lead's counterexamples #2 and #3): usage is validated BEFORE it is priced. Round 1
 * priced `{ prompt_tokens: 100 }` as a known bill with a free completion, and negative counts as a known NEGATIVE bill
 * that lowered the chain's spend. Both counts must be present, finite, non-negative integers; the optional cache counts
 * must be counts that fit inside the prompt (hit + miss = prompt when both are reported); a reported total cannot be
 * smaller than its parts. Anything else is not a measurement: `{ ok: false, reason }`, priced as unknown, never 0.
 */
export function validateUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return { ok: false, reason: "carried no usage" };
  for (const key of ["prompt_tokens", "completion_tokens"]) {
    if (usage[key] === undefined || usage[key] === null) return { ok: false, reason: `carried no ${key}` };
    if (!isTokenCount(usage[key])) return { ok: false, reason: `reported an invalid ${key} (${String(usage[key])})` };
  }
  for (const key of ["prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "total_tokens"]) {
    if (usage[key] !== undefined && usage[key] !== null && !isTokenCount(usage[key])) {
      return { ok: false, reason: `reported an invalid ${key} (${String(usage[key])})` };
    }
  }
  const prompt = usage.prompt_tokens;
  const hit = usage.prompt_cache_hit_tokens ?? null;
  const miss = usage.prompt_cache_miss_tokens ?? null;
  if (hit != null && hit > prompt) return { ok: false, reason: "reported more cache-hit tokens than prompt tokens" };
  if (miss != null && miss > prompt) return { ok: false, reason: "reported more cache-miss tokens than prompt tokens" };
  if (hit != null && miss != null && hit + miss !== prompt) return { ok: false, reason: "reported cache hit + miss tokens that do not add up to the prompt" };
  const total = usage.total_tokens ?? null;
  if (total != null && total < prompt + usage.completion_tokens) return { ok: false, reason: "reported a total below its prompt + completion tokens" };
  return { ok: true, reason: null };
}

/** Dollars for a VALIDATED usage object; null when the sum is not a finite non-negative amount (overflow, a bad rate). */
function costAt(usage, p) {
  const hit = usage.prompt_cache_hit_tokens ?? 0;
  const miss = usage.prompt_tokens - hit;
  const out = usage.completion_tokens;
  const dollars = (miss * p.inputMiss + hit * p.inputHit + out * p.output) / 1_000_000;
  return Number.isFinite(dollars) && dollars >= 0 ? dollars : null;
}

/**
 * v3.187.0 (cost-cap): one call's cost, model-aware. `{ costUsd, status, reason, provenance }` - costUsd is null (never 0)
 * when the response carried no usage or the model has no trusted price.
 */
export function priceUsage(usage, { model = "", env = process.env, baseUrl = "" } = {}) {
  const name = String(model ?? "").trim() || "model";
  const valid = validateUsage(usage);
  if (!valid.ok) {
    return { costUsd: null, status: "unknown", reason: `the ${name} response ${valid.reason}`, provenance: null };
  }
  const pricing = resolvePricing(model, env, { baseUrl });
  if (!pricing) {
    return { costUsd: null, status: "unknown", reason: unpricedReason(model, env, baseUrl), provenance: null };
  }
  const costUsd = costAt(usage, pricing.rates);
  if (costUsd == null) {
    return { costUsd: null, status: "unknown", reason: `the ${name} response's cost is not a finite amount`, provenance: null };
  }
  return { costUsd, status: "known", reason: null, provenance: pricing.provenance };
}

/** The named reason a model/provider pair has no trusted price (shared by preflight and recording). */
export function unpricedReason(model, env = process.env, baseUrl = "") {
  const name = String(model ?? "").trim() || "model";
  const provider = providerLabel(resolveProviderBaseUrl(baseUrl, env));
  return `the cost of a ${name} request is unknown (no trusted price for this model at ${provider})`;
}

// Reasoning ("thinking") tokens from a DeepSeek usage object — surfaced separately (idea #3). Handles
// both the flat `reasoning_tokens` and the nested `completion_tokens_details.reasoning_tokens` shapes.
export function reasoningTokens(usage) {
  if (!usage) return 0;
  const n = Number(usage.reasoning_tokens ?? usage.completion_tokens_details?.reasoning_tokens ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Estimated USD cost of a usage object, honoring the prefix-cache discount (cache-hit input is billed
// far cheaper). Returns null when usage is unusable.
// v3.187.0 (cost-cap): with a `model` it is model-aware (priceUsage) and null for a model with no trusted price; without
// one it keeps its historical meaning - the engine table, for callers that price the engine's own model.
// v3.187.0 (cost-cap, round 2): the legacy path keeps the engine table only where its trusted context is real - the
// environment's provider is the engine's own origin, or the operator set a complete RECKON_PRICE_* trio - and it prices
// only validated usage (a partial or negative usage object is null, not a number).
export function estimateCostUsd(usage, env = process.env, model = undefined) {
  if (!validateUsage(usage).ok) return null;
  if (model !== undefined) return priceUsage(usage, { model, env }).costUsd;
  if (readPriceOverrides(env).count < 3 && !isTrustedEngineOrigin(resolveProviderBaseUrl("", env))) return null;
  return costAt(usage, priceTable(env));
}

// A compact $ string: more decimals for sub-cent figures so a cheap run isn't shown as "$0.00".
export function formatUsd(value) {
  if (value == null || !Number.isFinite(value)) return null;
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}

const EMPTY_LEDGER = {
  runs: 0,
  prompt_tokens: 0,
  completion_tokens: 0,
  total_tokens: 0,
  cache_hit_tokens: 0,
  reasoning_tokens: 0,
  cost_usd: 0,
  // FEEDBACK (operator): "it would be useful to get an approximate cost per step count in the log", against a
  // line that announces a budget of 271 steps. The ledger could not answer it — it counted runs and dollars,
  // never steps.
  //
  // These three are kept SEPARATE from the totals above on purpose. A review is one model call, not a stepped
  // loop; folding its price into a per-step average would make every estimate wrong in the same direction, and
  // the operator would have no way to see why. Only runs that actually iterate contribute here.
  stepped_runs: 0,
  stepped_iterations: 0,
  stepped_cost_usd: 0,
  // FEEDBACK (field, Cursor): the engine handed one run a 271-step budget and a 60-minute clock, then killed
  // it at step 105 — 39% of the budget it had just granted. Two ceilings governed the same run: one scaled to
  // the task, one fixed at its default. Wall time per step is measured here for the same reason cost is, so
  // the two can be compared BEFORE the hour is spent rather than after.
  stepped_ms: 0,
  // v3.187.0 (cost-cap, ENG-1): a run whose cost is unknown used to be added as $0 (`Number(costUsd) || 0`), so an
  // unpriced run read as a free one. It is counted here instead, and its steps are kept out of the per-step rate.
  unpriced_runs: 0,
  stepped_unpriced_iterations: 0
};

function ledgerPath(cwd) {
  return path.join(resolveStateDir(cwd), LEDGER_FILE);
}

export function readUsageLedger(cwd) {
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath(cwd), "utf8"));
    return { ...EMPTY_LEDGER, ...parsed };
  } catch {
    return { ...EMPTY_LEDGER };
  }
}

function utcDate(now) {
  const d = now instanceof Date ? now : new Date(now ?? Date.now());
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
}

/** Keep the newest DAILY_RETENTION_DAYS dates (UTC) of a daily map; malformed keys are dropped. */
// v3.187.0 (cost-cap, round 2): the write always adds the run's own UTC date, so the newest row IS the write date and the
// window is the 90 days ending there (that date is day 1 of the 90) - an idle ledger is pruned on its next write. The
// read-only view applies the same window ending TODAY, so it never shows a day older than 90 days either.
function pruneDaily(daily) {
  const keys = Object.keys(daily ?? {}).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
  if (keys.length === 0) return {};
  const newest = Date.parse(`${keys[keys.length - 1]}T00:00:00Z`);
  const cutoff = newest - (DAILY_RETENTION_DAYS - 1) * 86_400_000;
  const out = {};
  for (const k of keys) if (Date.parse(`${k}T00:00:00Z`) >= cutoff) out[k] = daily[k];
  return out;
}

/**
 * v3.187.0 (cost-cap, ENG-1 - the view PET-4's budget guard needs): one row per UTC date. Written in the same write as
 * the run's totals, so a run is counted exactly once - never per call AND per footer. `accounting` is the run budget's
 * snapshot (per-model provenance, priced and unpriced calls); without it the row knows only the run's own cost.
 */
function addDailyRow(daily, { cost, accounting, now, corruptHistory = false }) {
  const date = utcDate(now);
  const at = (now instanceof Date ? now : new Date(now ?? Date.now())).toISOString();
  // v3.187.0 (cost-cap, round 2 - the lead's counterexample #6): an existing row that is not a valid row is NOT
  // continued - round 1 spread `{}` into a fresh row and the day read as a known $0. The day restarts from this run and
  // carries `integrity: "corrupt-history"`, so the view says the day's earlier spend is unknown instead of laundering it.
  const existing = daily[date];
  const existingValid = existing !== undefined && dailyRowProblem(existing) === null;
  const row = existingValid
    ? { ...existing, models: { ...existing.models } }
    : { runs: 0, known_cost_usd: 0, unpriced_runs: 0, partial_runs: 0, calls: 0, unpriced_calls: 0, models: {}, first_at: at, last_at: at };
  if ((existing !== undefined && !existingValid) || corruptHistory) row.integrity = "corrupt-history";
  // The run's own account is validated too: a non-count or a non-finite/negative amount is unknown, never a number.
  const knownSpend = accounting ? accounting.runSpentUsd : cost;
  const spendValid = isMoney(knownSpend);
  let status = accounting?.status ?? (cost == null ? "unknown" : "known");
  if (!["known", "partial", "unknown", "none"].includes(status)) status = "unknown";
  if (!spendValid && status === "known") status = "unknown";
  const callCount = isTokenCount(accounting?.calls) ? accounting.calls : 0;
  // If this run's amount itself is invalid, every counted call lacks a trustworthy price even when an inconsistent
  // snapshot called them known. Keep the day/model unknown counters coherent instead of laundering the bad snapshot.
  const unknownCalls = status === "unknown" ? callCount : isTokenCount(accounting?.unknownCalls) ? Math.min(accounting.unknownCalls, callCount) : 0;
  row.runs += 1;
  if (status === "unknown") row.unpriced_runs += 1;
  if (status === "partial") row.partial_runs += 1;
  const knownPart = spendValid && status !== "unknown" ? knownSpend : 0;
  const nextKnown = row.known_cost_usd + knownPart;
  row.known_cost_usd = Number.isFinite(nextKnown) ? nextKnown : row.known_cost_usd;
  if (!Number.isFinite(nextKnown)) row.integrity = "corrupt-history";
  row.calls += callCount;
  row.unpriced_calls += unknownCalls;
  for (const m of (Array.isArray(accounting?.models) ? accounting.models : []).slice(0, LEDGER_MAX_MODELS)) {
    const key = `${String(m?.provider ?? "unknown")}|${String(m?.model ?? "")}`;
    const prev = row.models[key] ?? { model: String(m?.model ?? ""), provider: String(m?.provider ?? "unknown"), provenance: m?.provenance ?? null, calls: 0, unpriced_calls: 0, cost_usd: 0 };
    const calls = isTokenCount(m?.calls) ? m.calls : 0;
    const unpriced = isTokenCount(m?.unpriced_calls) ? Math.min(m.unpriced_calls, calls) : calls;
    const dollars = isMoney(m?.cost_usd) ? m.cost_usd : 0;
    row.models[key] = {
      ...prev,
      provenance: m?.provenance ?? prev.provenance ?? null,
      calls: prev.calls + calls,
      unpriced_calls: prev.unpriced_calls + (isMoney(m?.cost_usd) ? unpriced : calls),
      cost_usd: prev.cost_usd + dollars
    };
  }
  row.first_at = row.first_at ?? at;
  row.last_at = at;
  return pruneDaily({ ...daily, [date]: row });
}

// Add one run's usage + cost to the cumulative per-workspace ledger and return the new cumulative.
// Best-effort: on any I/O error it returns the run's own totals so the caller still has something.
export function recordUsageLedger(cwd, usage, costUsd, { iterations = 0, elapsedMs = 0, accounting = null, now = new Date() } = {}) {
  const steps = Number(iterations) > 0 ? Math.floor(Number(iterations)) : 0;
  // v3.187.0 (cost-cap): unknown stays unknown - a null/absent cost adds no dollars and is counted as unpriced.
  const cost = costUsd == null || !Number.isFinite(Number(costUsd)) ? null : Number(costUsd);
  // v3.187.0 (cost-cap, round 2): a negative "cost" is not a refund - it is an invalid measurement, so unknown.
  if (cost != null && cost < 0) return recordUsageLedger(cwd, usage, null, { iterations, elapsedMs, accounting, now });
  const ms = Number(elapsedMs) > 0 ? Math.floor(Number(elapsedMs)) : 0;
  const add = {
    runs: 1,
    prompt_tokens: Number(usage?.prompt_tokens) || 0,
    completion_tokens: Number(usage?.completion_tokens) || 0,
    total_tokens: Number(usage?.total_tokens) || 0,
    cache_hit_tokens: Number(usage?.prompt_cache_hit_tokens) || 0,
    reasoning_tokens: reasoningTokens(usage),
    cost_usd: cost ?? 0,
    // A run with no step count (a review) contributes to the totals and to NOTHING here.
    stepped_runs: steps > 0 ? 1 : 0,
    stepped_iterations: steps,
    stepped_cost_usd: steps > 0 ? cost ?? 0 : 0,
    stepped_ms: steps > 0 ? ms : 0,
    unpriced_runs: cost == null ? 1 : 0,
    stepped_unpriced_iterations: cost == null ? steps : 0
  };
  try {
    // v3.187.0 (cost-cap, round 2): a ledger file that exists but cannot be read as a ledger is not an empty one. Its
    // history is unknown: the write restarts the totals from this run and SAYS so (`integrity`), instead of round 1's
    // silent overwrite that turned an unreadable history into a healthy total. A total that is not a finite non-negative
    // number is treated the same way - it is restarted and marked, never added to.
    const inspected = inspectLedgerFile(cwd);
    const current = inspected.state === "ok" ? { ...EMPTY_LEDGER, ...inspected.parsed } : { ...EMPTY_LEDGER };
    let corruptHistory = inspected.state === "corrupt";
    const next = {};
    for (const key of Object.keys(EMPTY_LEDGER)) {
      const base = current[key] ?? 0;
      if (!isMoney(base)) corruptHistory = true;
      next[key] = (isMoney(base) ? base : 0) + (add[key] || 0);
    }
    if (current.integrity === "corrupt-history" || corruptHistory) next.integrity = "corrupt-history";
    // v3.187.0 (cost-cap): a ledger that predates per-day accounting keeps its totals as a LEGACY baseline - shown as
    // such by the view, never spread over invented dates or attributed to a model.
    const hadDaily = Boolean(current.daily) && typeof current.daily === "object" && !Array.isArray(current.daily);
    if (current.daily !== undefined && !hadDaily) {
      corruptHistory = true;
      next.integrity = "corrupt-history";
    }
    if (current.legacy_baseline && typeof current.legacy_baseline === "object") next.legacy_baseline = current.legacy_baseline;
    else if (!hadDaily && (Number(current.runs) || 0) > 0) {
      next.legacy_baseline = { runs: Number(current.runs) || 0, cost_usd: Number(current.cost_usd) || 0, unpriced_runs: Number(current.unpriced_runs) || 0 };
    }
    next.daily = addDailyRow(hadDaily ? current.daily : {}, { cost, accounting, now, corruptHistory });
    writeLedgerAtomic(cwd, next);
    return next;
  } catch {
    return { ...EMPTY_LEDGER, ...add, ledgerUnavailable: true };
  }
}

/**
 * The run's price line and its ledger entry, for EVERY run class.
 *
 * FEEDBACK (field, Cursor v3.110.0 run): this arithmetic lived inline in the task path only, so a review
 * printed no price and the cumulative per-workspace ledger silently undercounted every review ever run —
 * while the port's skill told the agent to present a stats footer the runtime never produced. A number an
 * operator is told to look for has to exist for every run that spends money, not just the one we happened to
 * write it in. Best-effort by construction: a ledger that cannot be written never costs a run its line.
 */
/**
 * What a step budget is likely to cost, priced from THIS workspace's own stepped runs.
 *
 * Grounded rather than guessed: the rate is the operator's real spend divided by the steps that produced it,
 * at whatever contract prices they set. It abstains when there is no history — a first run has no basis, and a
 * fabricated number beside a real budget is worse than no number, because it reads exactly like a measurement.
 *
 * Returns null, or { perStep, total, runs, iterations, cost }.
 */
export function estimateBudgetCost(steps, ledger) {
  const budget = Number(steps);
  // v3.187.0 (cost-cap): steps of an unpriced run carry no dollars - dividing by them would understate the rate.
  const iterations = (Number(ledger?.stepped_iterations) || 0) - (Number(ledger?.stepped_unpriced_iterations) || 0);
  const cost = Number(ledger?.stepped_cost_usd) || 0;
  const runs = Number(ledger?.stepped_runs) || 0;
  if (!(budget > 0) || !(iterations > 0) || !(cost > 0)) return null;
  const perStep = cost / iterations;
  return { perStep, total: perStep * budget, runs, iterations, cost };
}

/**
 * The one-line note that rides beside a budget announcement. Says "if it uses the whole budget" because a
 * budget is a CAP, not a forecast — most runs finish well inside it, and calling this a prediction of the run
 * would overstate what the arithmetic knows. The basis is shown so the operator can judge the rate rather than
 * take it on faith.
 */
export function budgetCostNote(cwd, steps) {
  let ledger = null;
  try {
    ledger = readUsageLedger(cwd);
  } catch {
    return null;
  }
  const e = estimateBudgetCost(steps, ledger);
  if (!e) return null;
  const perStep = formatUsd(e.perStep);
  const total = formatUsd(e.total);
  if (!perStep || !total) return null;
  return (
    `≈${total} if it uses the whole budget — ${perStep}/step, from this workspace's ` +
    `${e.runs} stepped run${e.runs === 1 ? "" : "s"} (${formatUsd(e.cost)} over ${e.iterations} steps). ` +
    "Est.; a budget is a cap, not a forecast."
  );
}

/**
 * The compact parenthesised form, for a budget EXTENSION — which can fire several times in one run, so it
 * rides inline and states only the number. "" when there is no basis, so the caller can concatenate blindly.
 */
export function extendedBudgetPrice(cwd, extraSteps) {
  let ledger = null;
  try {
    ledger = readUsageLedger(cwd);
  } catch {
    return "";
  }
  const e = estimateBudgetCost(extraSteps, ledger);
  const total = e && formatUsd(e.total);
  return total ? ` (≈${total} for the extra ${Math.floor(Number(extraSteps))} steps, est.)` : "";
}

/**
 * Whether a step budget can physically fit inside the run's wall clock, priced from this workspace's measured
 * pace. Returns null when there is no pace to project from, or when the clock is disabled (0), or when the
 * budget fits — a warning that fires on the ordinary case is noise.
 *
 * The field case: a 271-step budget granted beside a 60-minute ceiling, killed at step 105. Both ceilings were
 * "correct" on their own; together they promised a budget the clock forbade. This is the same coherence rule
 * as v3.125.0's two contradictory verdicts, one layer earlier — say it BEFORE the hour is spent.
 */
export function budgetExceedsClock(steps, timeoutMs, ledger) {
  const budget = Number(steps);
  const clock = Number(timeoutMs);
  const iterations = Number(ledger?.stepped_iterations) || 0;
  const ms = Number(ledger?.stepped_ms) || 0;
  if (!(budget > 0) || !(clock > 0) || !(iterations > 0) || !(ms > 0)) return null;
  const perStepMs = ms / iterations;
  const projectedMs = perStepMs * budget;
  if (projectedMs <= clock) return null;
  return { perStepMs, projectedMs, clockMs: clock, reachableSteps: Math.max(0, Math.floor(clock / perStepMs)) };
}

export function buildRunCostLine(cwd, usage, { iterations = 0, elapsedMs = 0, accounting = null } = {}) {
  if (accounting) return buildAccountedCostLine(cwd, usage, { iterations, elapsedMs, accounting });
  if (!usage) return { costLine: null, costUsdEst: null };
  const runCost = estimateCostUsd(usage);
  const costUsdEst = Number.isFinite(runCost) ? runCost : null;
  let cumulative = null;
  try {
    cumulative = recordUsageLedger(cwd, usage, runCost, { iterations, elapsedMs });
    if (cumulative?.ledgerUnavailable) cumulative = null;
  } catch {
    cumulative = null;
  }
  const runStr = formatUsd(runCost);
  if (!runStr) return { costLine: null, costUsdEst };
  const total = formatUsd(cumulative?.cost_usd);
  return {
    costLine:
      `cost: ≈${runStr} this run` +
      (total && cumulative?.runs ? ` · ≈${total} across ${cumulative.runs} runs` : "") +
      " (est.; set RECKON_PRICE_* to your contract rates)",
    costUsdEst
  };
}

/**
 * v3.187.0 (cost-cap, ENG-1): the run's price line from its BUDGET - every call priced at its own model's rate as it
 * happened, judges and reviews included - instead of re-pricing the merged tokens with one table. An unpriced call makes
 * the run's cost "unknown" (with the priced part shown), never $0.
 */
function buildAccountedCostLine(cwd, usage, { iterations, elapsedMs, accounting }) {
  const status = accounting.status;
  if (status === "none" || !(Number(accounting.calls) > 0)) {
    return { costLine: null, costUsdEst: null, costStatus: "none", capLine: accountedCapLine(accounting) };
  }
  const runCost = status === "known" ? Number(accounting.runSpentUsd) || 0 : null;
  let cumulative = null;
  try {
    cumulative = recordUsageLedger(cwd, usage, runCost, { iterations, elapsedMs, accounting });
    if (cumulative?.ledgerUnavailable) cumulative = null;
  } catch {
    cumulative = null;
  }
  const calls = Number(accounting.calls) || 0;
  const unknown = Number(accounting.unknownCalls) || 0;
  let costLine;
  if (status === "known") {
    const unpriced = Number(cumulative?.unpriced_runs) || 0;
    const runs = Number(cumulative?.runs) || 0;
    const total = formatUsd(cumulative?.cost_usd);
    const across = total && runs
      ? unpriced > 0
        ? ` · ≈${total} across ${runs - unpriced} priced runs (${unpriced} unpriced)`
        : ` · ≈${total} across ${runs} runs`
      : "";
    costLine = `cost: ≈${formatUsd(runCost)} this run${across} (est.; set RECKON_PRICE_* to your contract rates)`;
  } else if (status === "partial") {
    costLine = `cost: unknown this run — ≈${formatUsd(Number(accounting.runSpentUsd) || 0)} priced, ${unknown} of ${calls} model call(s) unpriced`;
  } else {
    costLine = `cost: unknown this run (${unknown} of ${calls} model call(s) unpriced)`;
  }
  return { costLine, costUsdEst: runCost, costStatus: status, capLine: accountedCapLine(accounting) };
}

function accountedCapLine(accounting) {
  if (!(Number(accounting?.capUsd) > 0)) return null;
  return `cost cap: ≈${formatUsd(Number(accounting.chainSpentUsd) || 0)} of ${formatUsd(accounting.capUsd)} recorded on this chain (RECKON_MAX_USD)`;
}

const VIEW_SCHEMA = "reckon.cost-ledger/1";

const LEDGER_MAX_BYTES = 4 * 1024 * 1024;
const LEDGER_MAX_DAYS = 400;

/**
 * v3.187.0 (cost-cap, round 2 - the lead's counterexample #6): what makes a day row a ROW. Round 1 read every field with
 * `Number(x) || 0`, so `{}` (or `{ runs: "x", known_cost_usd: -3 }`) became a healthy known $0. Counts are non-negative
 * integers, the unpriced/partial counts fit inside the totals, amounts are finite and non-negative, the model map is
 * bounded and its entries are themselves valid. Returns null for a valid row, else the first problem found.
 */
function dailyRowProblem(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return "the row is not an object";
  for (const key of ["runs", "unpriced_runs", "partial_runs", "calls", "unpriced_calls"]) {
    if (!isTokenCount(row[key])) return `${key} is not a non-negative integer`;
  }
  if (row.runs < 1) return "the row records no run";
  if (row.unpriced_runs + row.partial_runs > row.runs) return "more unpriced and partial runs than runs";
  if (row.unpriced_calls > row.calls) return "more unpriced calls than calls";
  if (row.unpriced_calls > 0 && row.unpriced_runs + row.partial_runs === 0) return "unpriced calls contradict known runs";
  if (!isMoney(row.known_cost_usd)) return "known_cost_usd is not a finite non-negative amount";
  if (!row.models || typeof row.models !== "object" || Array.isArray(row.models)) return "models is not a map";
  const models = Object.values(row.models);
  let modelCalls = 0, modelUnknown = 0;
  if (models.length > LEDGER_MAX_MODELS) return "too many models";
  for (const m of models) {
    if (!m || typeof m !== "object" || Array.isArray(m)) return "a model entry is not an object";
    if (typeof m.model !== "string" || typeof m.provider !== "string") return "a model entry has no model/provider";
    if (!isTokenCount(m.calls) || !isTokenCount(m.unpriced_calls) || m.unpriced_calls > m.calls) return "a model entry's counts are invalid";
    if (!isMoney(m.cost_usd)) return "a model entry's cost is not a finite non-negative amount";
    modelCalls += m.calls;
    modelUnknown += m.unpriced_calls;
  }
  if (modelCalls > row.calls || modelUnknown > row.unpriced_calls) return "model counts contradict day counts";
  if (row.integrity !== undefined && row.integrity !== "corrupt-history") return "unknown integrity mark";
  for (const key of ["first_at", "last_at"]) {
    if (row[key] != null && (typeof row[key] !== "string" || !Number.isFinite(Date.parse(row[key])))) return `${key} is not a timestamp`;
  }
  return null;
}

function dayView(date, row) {
  const problem = dailyRowProblem(row);
  if (problem) {
    // Structurally corrupt: nothing in it is a measurement - unknown, with the reason, and no number synthesized.
    return {
      date,
      status: "unknown",
      cost_usd: null,
      known_cost_usd: null,
      integrity: "corrupt",
      reason: problem,
      runs: null,
      unpriced_runs: null,
      partial_runs: null,
      calls: null,
      unpriced_calls: null,
      models: [],
      first_at: null,
      last_at: null
    };
  }
  const runs = row.runs;
  const unpricedRuns = row.unpriced_runs;
  const partialRuns = row.partial_runs;
  const known = row.known_cost_usd;
  let status = unpricedRuns > 0 || partialRuns > 0 ? (unpricedRuns >= runs && known === 0 ? "unknown" : "partial") : "known";
  // A day whose earlier history was unreadable is never complete: the priced part is shown, the total is not.
  if (row.integrity === "corrupt-history" && status === "known") status = known > 0 ? "partial" : "unknown";
  return {
    date,
    status,
    cost_usd: status === "known" ? known : null,
    known_cost_usd: known,
    ...(row.integrity ? { integrity: row.integrity } : {}),
    runs,
    unpriced_runs: unpricedRuns,
    partial_runs: partialRuns,
    calls: row.calls,
    unpriced_calls: row.unpriced_calls,
    models: Object.values(row.models).map((m) => ({
      model: m.model,
      provider: m.provider,
      provenance: m.provenance ?? null,
      calls: m.calls,
      unpriced_calls: m.unpriced_calls,
      cost_usd: m.unpriced_calls > 0 ? null : m.cost_usd
    })),
    first_at: row.first_at ?? null,
    last_at: row.last_at ?? null
  };
}

const samePath = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

// v3.187.0 (cost-cap, lead recovery): inspectLedgerFile refused a junction, but the old writer treated refusal as an
// empty ledger then followed it, overwriting an outside sentinel. Check before creating child state and replace the
// destination entry atomically: writeFileSync on a regular hard-linked ledger also changes its OTHER name. Repeated
// path checks protect stable aliases; Node has no portable directory-fd rename here, so a hostile same-user parent
// swap between checks remains outside this guarantee.
function ledgerWriteLocation(cwd, create = false) {
  const dir = resolveStateDir(cwd), root = path.dirname(dir), file = path.join(dir, LEDGER_FILE);
  if (create) fs.mkdirSync(root, { recursive: true });
  let directory;
  try { directory = fs.lstatSync(dir); }
  catch (error) {
    if (!create || error?.code !== "ENOENT") throw error;
    fs.mkdirSync(dir);
    directory = fs.lstatSync(dir);
  }
  const realRoot = fs.realpathSync.native(root), realDir = fs.realpathSync.native(dir);
  if (!directory.isDirectory() || directory.isSymbolicLink() || !samePath(path.dirname(realDir), realRoot)) {
    throw new Error("untrusted ledger directory");
  }
  let target;
  try { target = fs.lstatSync(file); }
  catch (error) { if (error?.code !== "ENOENT") throw error; }
  if (target && (target.isSymbolicLink() || !target.isFile() || !samePath(fs.realpathSync.native(file), path.join(realDir, LEDGER_FILE)))) {
    throw new Error("untrusted ledger file");
  }
  return { dir, realDir, file };
}

function writeLedgerAtomic(cwd, next) {
  const location = ledgerWriteLocation(cwd, true);
  const temporary = path.join(location.dir, `.usage-ledger-${randomUUID()}.tmp`);
  let owned = false;
  try {
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2), { flag: "wx", mode: 0o600 });
    owned = true;
    const checked = ledgerWriteLocation(cwd);
    if (!samePath(checked.realDir, location.realDir)) throw new Error("ledger directory changed");
    fs.renameSync(temporary, location.file);
    owned = false;
  } finally {
    if (owned) {
      try {
        if (samePath(ledgerWriteLocation(cwd).realDir, location.realDir)) fs.unlinkSync(temporary);
      } catch { /* preserve uncertain paths; never follow a changed parent to clean up */ }
    }
  }
}

/**
 * v3.187.0 (cost-cap, round 2): the ledger file, read only where it is trusted. The state directory must really live in
 * its state root and the ledger really in it (real paths compared - a symlinked or junctioned ledger is not ours to
 * report), the file must be a regular file and bounded in size. `{ state: "missing" | "ok" | "corrupt" | "untrusted" |
 * "oversized" | "unreadable", parsed?, reason? }`. Never creates anything.
 */
function inspectLedgerFile(cwd) {
  let dir;
  let file;
  try {
    dir = resolveStateDir(cwd);
    file = path.join(dir, LEDGER_FILE);
  } catch {
    return { state: "missing" };
  }
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    return error?.code === "ENOENT" ? { state: "missing" } : { state: "unreadable" };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return { state: "untrusted", reason: "the ledger is not a regular file" };
  try {
    const realDir = fs.realpathSync.native(dir);
    const realRoot = fs.realpathSync.native(path.dirname(dir));
    if (!samePath(path.dirname(realDir), realRoot)) return { state: "untrusted", reason: "the state directory resolves outside its root" };
    if (!samePath(fs.realpathSync.native(file), path.join(realDir, LEDGER_FILE))) return { state: "untrusted", reason: "the ledger resolves outside the state directory" };
  } catch {
    return { state: "unreadable" };
  }
  if (stat.size > LEDGER_MAX_BYTES) return { state: "oversized" };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return { state: "corrupt" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { state: "corrupt" };
  return { state: "ok", parsed };
}

function legacyView(source) {
  if (!source) return null;
  const note = "totals recorded before per-day accounting; no dates or models are attributed to them";
  if (!isTokenCount(source.runs) || !isMoney(source.cost_usd) || !(source.unpriced_runs == null || isTokenCount(source.unpriced_runs))) {
    return { status: "unknown", runs: null, cost_usd: null, unpriced_runs: null, note: `${note}; the recorded totals are not valid numbers` };
  }
  return { runs: source.runs, cost_usd: source.cost_usd, unpriced_runs: source.unpriced_runs ?? 0, note };
}

/**
 * v3.187.0 (cost-cap, ENG-1 - for PET-4's budget guard): the read-only per-day view of this workspace's usage ledger.
 * Reads; never creates the state directory. A missing ledger is "unavailable", a corrupt one "unavailable" with
 * reason "corrupt" - never a healthy $0. Estimates, in USD, from the engine's own records; no balance is fetched.
 * v3.187.0 (cost-cap, round 2): bounded (size, number of days, models per day), real-path contained, every row validated
 * (a corrupt row reads `unknown`, never $0), only the retained 90 UTC days are shown, and a ledger whose history was
 * once unreadable says so (`integrity`).
 */
export function readCostLedgerView(cwd, { now = new Date() } = {}) {
  const base = { schema: VIEW_SCHEMA, currency: "USD", estimate: true };
  const unavailable = (reason) => ({ ...base, status: "unavailable", reason, days: [], today: null, legacy: null });
  const inspected = inspectLedgerFile(cwd);
  if (inspected.state !== "ok") return unavailable(inspected.state);
  const parsed = inspected.parsed;
  if (parsed.daily !== undefined && (!parsed.daily || typeof parsed.daily !== "object" || Array.isArray(parsed.daily))) return unavailable("corrupt");
  const daily = parsed.daily ?? {};
  const keys = Object.keys(daily);
  if (keys.length > LEDGER_MAX_DAYS) return unavailable("oversized");
  if (keys.some((k) => !/^\d{4}-\d{2}-\d{2}$/.test(k) || !Number.isFinite(Date.parse(`${k}T00:00:00Z`)))) return unavailable("corrupt");
  const todayKey = utcDate(now);
  const cutoff = Date.parse(`${todayKey}T00:00:00Z`) - (DAILY_RETENTION_DAYS - 1) * 86_400_000;
  const days = keys
    .filter((k) => Date.parse(`${k}T00:00:00Z`) >= cutoff)
    .sort()
    .reverse()
    .map((k) => dayView(k, daily[k]));
  const legacySource = parsed.legacy_baseline && typeof parsed.legacy_baseline === "object"
    ? parsed.legacy_baseline
    : parsed.daily === undefined && isTokenCount(parsed.runs) && parsed.runs > 0
      ? { runs: parsed.runs, cost_usd: parsed.cost_usd, unpriced_runs: parsed.unpriced_runs }
      : parsed.daily === undefined && parsed.runs !== undefined && !isTokenCount(parsed.runs)
        ? { runs: parsed.runs, cost_usd: parsed.cost_usd }
        : null;
  const legacy = legacyView(legacySource);
  return {
    ...base,
    status: "available",
    ...(parsed.integrity === "corrupt-history" ? { integrity: "corrupt-history" } : {}),
    days,
    today: days.find((d) => d.date === todayKey) ?? null,
    legacy
  };
}
