// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.187.0 (cost-cap, ENG-1 - mined from claudexor 3, docs/BACKLOG.md): the run's MONEY budget, the twin of the chain
// deadline (FEEDBACK SL, runOptions.runDeadline). The clock bounded time; nothing bounded spend, and a campaign-tier run
// with best-of-N candidates, judges, gate loops, auto-resumes and reviews could burn quietly - several of those calls
// (the judges, the selector panel, the debate turns) never reached the usage ledger at all.
//
// Why a scoped object and not a parameter: every model request leaves through llm.mjs (chatCompletion /
// streamChatCompletion), from ~30 call sites. Threading a budget through each one would fix the instances we found and
// leave the category open for the next call site. The budget rides on the async context of the run instead
// (AsyncLocalStorage, node:async_hooks - no dependency), so every request a run makes, however deep, is charged to it,
// and two jobs running at once in one process (the MCP server) never see each other's spend. There is deliberately no
// process-global budget.
//
// The contract printed to the operator is a hard boundary on NEW requests once recorded spend reaches the ceiling. A
// request already in flight is billed by the provider whatever we do; the response that crossed the cap completes,
// and the agent loop does not execute its tool calls.
import { AsyncLocalStorage } from "node:async_hooks";
import {resolveModelLanguage,humanLanguageIdentity} from "./model-language.mjs";

import { formatUsd, priceUsage, providerLabel, resolvePricing, resolveProviderBaseUrl, unpricedReason } from "./cost.mjs";

export const COST_LIMIT = "cost-limit";
export const COST_UNKNOWN = "cost-unknown";
export const COST_STOP_REASONS = new Set([COST_LIMIT, COST_UNKNOWN]);
export const MAX_USD_ENV = "RECKON_MAX_USD";

export function budgetStopText(stop,{env=process.env,language=null,changed=[]}={}) {
  const ru=(humanLanguageIdentity(language)??resolveModelLanguage(env).language.split('-')[0])==='ru';
  const reason=stop?.reason??COST_UNKNOWN;
  const message=ru?(reason===COST_UNKNOWN?
    'cost-unknown: точная стоимость запроса неизвестна. Новые обращения к модели остановлены. Неизвестный расход сохранён; проверьте usage и тарифы провайдера перед отдельно согласованным запуском.':
    'cost-limit: достигнут согласованный лимит расходов. Новые обращения к модели остановлены.'):
    stop?.message??`${reason}: further model requests are stopped.`;
  const summary=ru?`${message} Задача не завершена. `+(changed.length?`Изменены файлы: ${changed.join(', ')}.`:'Файлы не изменены.'):
    `The run stopped at its cost budget (${reason}) before finishing. `+(changed.length?`Files changed before the stop: ${changed.join(', ')}.`:'No files were changed.');
  return {message,summary,russian:ru};
}

const DECIMAL = /^\+?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/** A configured ceiling that cannot be read must never silently become "no ceiling". */
export class CostCapConfigError extends Error {
  constructor(raw) {
    super(
      `cost-cap-invalid: ${MAX_USD_ENV}="${raw}" is not a finite non-negative USD amount — nothing was sent to the model ` +
        "(set a number like 5 or 0.50, or 0 / unset for no ceiling)."
    );
    this.name = "CostCapConfigError";
    this.code = "cost-cap-invalid";
  }
}

/** Thrown by a refused dispatch. `code` is the stop reason; `stop` carries the numbers for the footer. */
export class BudgetStopError extends Error {
  constructor(stop) {
    super(stop?.message ?? "cost budget stop");
    this.name = "BudgetStopError";
    this.code = stop?.reason ?? COST_LIMIT;
    this.stop = stop ?? null;
  }
}

export function isBudgetStop(error) {
  return Boolean(error) && (error instanceof BudgetStopError || (error.name === "BudgetStopError" && COST_STOP_REASONS.has(error.code)));
}

/**
 * RECKON_MAX_USD: unset, blank or 0 disables the ceiling; a finite non-negative decimal is the cap in USD; anything else
 * throws CostCapConfigError BEFORE a request is made.
 */
export function parseMaxUsd(env = process.env) {
  const raw = env?.[MAX_USD_ENV];
  if (raw === undefined || raw === null) return { enabled: false, capUsd: null };
  const text = String(raw).trim();
  if (text === "") return { enabled: false, capUsd: null };
  if (!DECIMAL.test(text)) throw new CostCapConfigError(text);
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) throw new CostCapConfigError(text);
  if (value === 0) return { enabled: false, capUsd: null };
  return { enabled: true, capUsd: value };
}

const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

/**
 * v3.187.0 (cost-cap, round 2 - the lead's counterexample #4): a persisted chain record is read only when it IS one.
 * Round 1 read `Number(persisted.chainSpentUsd)` - `Number(null)` is 0 and a negative was clamped - and a thread with no
 * record at all became a fresh $0 allowance under the cap. Returns null for a valid record, else the problem.
 */
export function persistedBudgetProblem(p) {
  if (p === undefined || p === null) return "no spend recorded";
  if (typeof p !== "object" || Array.isArray(p)) return "the record is not an object";
  if (p.version !== 1) return "unknown record version";
  if (p.currency !== undefined && p.currency !== "USD") return "the record is not in USD";
  if (typeof p.chainSpentUsd !== "number" || !Number.isFinite(p.chainSpentUsd) || p.chainSpentUsd < 0) return "chainSpentUsd is not a finite non-negative amount";
  if (!isCount(p.chainUnknownCalls)) return "chainUnknownCalls is not a count";
  if (!isCount(p.chainCalls)) return "chainCalls is not a count";
  if (p.chainUnknownCalls > p.chainCalls) return "more unknown calls than calls";
  if (p.historyUnknown !== undefined && typeof p.historyUnknown !== "boolean") return "historyUnknown is not a boolean";
  return null;
}

class RunBudget {
  constructor({ capUsd = null, env = process.env, scope = "task" } = {}) {
    this.capUsd = Number.isFinite(capUsd) && capUsd > 0 ? capUsd : null;
    this.enabled = this.capUsd != null;
    this.env = env;
    this.scope = scope;
    // v3.187.0 (cost-cap, round 2): a budget that is never seeded is a FRESH chain - it starts at $0, measured.
    this.prior = { spentUsd: 0, unknownCalls: 0, calls: 0, historyUnknown: false, provenance: null };
    this.spentUsd = 0;
    this.calls = 0;
    this.pricedCalls = 0;
    this.unknownCalls = 0;
    this.unknownReasons = new Set();
    this.models = new Map();
    this.stopped = null;
    this.queue = Promise.resolve();
  }

  get chainSpentUsd() {
    return this.prior.spentUsd + this.spentUsd;
  }

  get chainUnknownCalls() {
    return this.prior.unknownCalls + this.unknownCalls;
  }

  /**
   * A resume continues the CHAIN's allowance, never a fresh one: the spend persisted on the thread (or the job) is
   * carried in. A thread written before this change has no record; that is said, not read as a measured $0.
   */
  seed(persisted) {
    // v3.187.0 (cost-cap, round 2): seed() is called only for a RESUMED chain, so "nothing recorded" is not $0 - it is an
    // unknown history (a thread from before this change, a record lost or corrupted). Under a cap that is a
    // `cost-unknown` stop before classification, planning or any dispatch; with the cap off the run continues and the
    // unknown history is kept in the status and in what is persisted (`historyUnknown`), never laundered into a total.
    const problem = persistedBudgetProblem(persisted);
    if (problem) {
      this.prior = {
        spentUsd: 0,
        unknownCalls: 0,
        calls: 0,
        historyUnknown: true,
        provenance:
          persisted === undefined || persisted === null
            ? "pre-cost-cap thread (no spend recorded)"
            : `unreadable spend record (${problem})`
      };
    } else {
      this.prior = {
        spentUsd: persisted.chainSpentUsd,
        unknownCalls: persisted.chainUnknownCalls,
        calls: persisted.chainCalls,
        historyUnknown: persisted.historyUnknown === true,
        provenance: "recorded on the resumed thread"
      };
    }
    if (this.enabled && !this.stopped) {
      if (this.prior.historyUnknown) {
        this.stop(COST_UNKNOWN, `this chain's earlier spend is unknown - ${this.prior.provenance}`);
      } else if (this.prior.unknownCalls > 0) {
        this.stop(COST_UNKNOWN, `this chain already holds ${this.prior.unknownCalls} model call(s) whose cost is unknown`);
      } else if (this.chainSpentUsd >= this.capUsd) {
        this.stopped = {
          reason: COST_LIMIT,
          message:
            `cost-limit: this chain has already recorded ≈${formatUsd(this.chainSpentUsd)} of the ${formatUsd(this.capUsd)} cap ` +
            `(${MAX_USD_ENV}) — no model request is sent; raise ${MAX_USD_ENV} to continue.`,
          spentUsd: this.chainSpentUsd,
          capUsd: this.capUsd,
          at: new Date().toISOString()
        };
      }
    }
    if(this.stopped)this.stopped.message=budgetStopText(this.stopped,{env:this.env}).message;
    return this.prior.provenance;
  }

  stop(reason, why = "") {
    if (this.stopped) return this.stopped;
    const message =
      reason === COST_LIMIT
        ? `cost-limit: recorded spend ≈${formatUsd(this.chainSpentUsd)} reached the ${formatUsd(this.capUsd)} cap (${MAX_USD_ENV}) — ` +
          "no further model requests; the response that crossed it was kept and its tool calls were not run."
        : `cost-unknown: ${why} and ${MAX_USD_ENV} is set — the spend cannot be budgeted, so no further model requests are sent ` +
          '(verify provider usage and complete pricing before a separately authorized run; unknown spend remains recorded).';
    this.stopped = { reason, message:budgetStopText({reason,message},{env:this.env}).message, spentUsd: this.chainSpentUsd, capUsd: this.capUsd, at: new Date().toISOString() };
    return this.stopped;
  }

  assertOpen() {
    if (this.stopped) throw new BudgetStopError(this.stopped);
  }

  /**
   * Called before every dispatch. Refuses when the budget is stopped; with the cap on, refuses a model it cannot price
   * and SERIALISES requests (resolves with a release function) so parallel calls cannot all pass a reached ceiling.
   */
  async acquire({ model = "", baseUrl = "" } = {}) {
    this.assertOpen();
    if (!this.enabled) return () => {};
    // v3.187.0 (cost-cap, round 2): the preflight prices the model AT ITS PROVIDER - the same binding record() uses.
    if (!resolvePricing(model, this.env, { baseUrl })) {
      this.stop(COST_UNKNOWN, unpricedReason(model || "model", this.env, baseUrl));
      this.assertOpen();
    }
    let release;
    const turn = new Promise((resolve) => {
      release = resolve;
    });
    const previous = this.queue;
    this.queue = previous.then(() => turn);
    await previous;
    try {
      this.assertOpen();
    } catch (error) {
      release();
      throw error;
    }
    let released = false;
    return () => {
      if (!released) {
        released = true;
        release();
      }
    };
  }

  /**
   * Charge one finished (or broken) request. Returns the stop this request caused, else null.
   * v3.187.0 (cost-cap, round 2): `failed` is a request that may have been billed but yielded no trustworthy usage (a
   * lost connection, a malformed reply, a broken stream) - an unknown-cost call, with `reason`. `stop: false` records it
   * without stopping, for a call the operator cancelled (cancellation keeps its precedence over the budget's reason).
   */
  record({ model = "", baseUrl = "", usage = null, failed = false, reason = null, stop = true } = {}) {
    const wasStopped = Boolean(this.stopped);
    this.calls += 1;
    let priced = failed
      ? { costUsd: null, reason: reason ?? `the ${model || "model"} stream broke before its usage arrived`, provenance: null }
      : priceUsage(usage, { model, env: this.env, baseUrl });
    if (priced.costUsd != null && !(Number.isFinite(this.spentUsd + priced.costUsd) && Number.isFinite(this.chainSpentUsd + priced.costUsd))) {
      priced = { costUsd: null, reason: `the ${model || "model"} call's cost does not add up to a finite amount`, provenance: priced.provenance };
    }
    const provider = providerLabel(resolveProviderBaseUrl(baseUrl, this.env));
    const key = `${provider}|${model}`;
    const entry = this.models.get(key) ?? { model, provider, provenance: priced.provenance ?? null, calls: 0, unpriced_calls: 0, cost_usd: 0 };
    entry.calls += 1;
    if (priced.provenance) entry.provenance = priced.provenance;
    if (priced.costUsd == null) {
      entry.unpriced_calls += 1;
      this.unknownCalls += 1;
      if (priced.reason) this.unknownReasons.add(priced.reason);
      if (this.enabled && stop) this.stop(COST_UNKNOWN, priced.reason ?? "a model call's cost is unknown");
    } else {
      entry.cost_usd += priced.costUsd;
      this.pricedCalls += 1;
      this.spentUsd += priced.costUsd;
      if (this.enabled && this.chainSpentUsd >= this.capUsd) this.stop(COST_LIMIT);
    }
    this.models.set(key, entry);
    return !wasStopped && this.stopped ? this.stopped : null;
  }

  /** known | partial | unknown for THIS process's calls; "none" when no request was made. */
  get status() {
    if (this.calls === 0) return "none";
    if (this.unknownCalls === 0) return "known";
    return this.pricedCalls > 0 ? "partial" : "unknown";
  }

  capLine() {
    if (!this.enabled) return null;
    return `Cost cap: ${formatUsd(this.capUsd)} (${MAX_USD_ENV}) — ${formatUsd(this.chainSpentUsd)} already recorded on this chain.`;
  }

  /**
   * v3.187.0 (cost-cap, round 2): the CHAIN's status - this process's calls plus what was carried in. An unknown history
   * or an earlier unknown call keeps the chain from reading as known, even when every call of this process was priced.
   */
  get chainStatus() {
    const historyUnknown = this.prior.historyUnknown || this.prior.unknownCalls > 0;
    if (this.calls === 0 && !historyUnknown) return this.prior.calls > 0 ? "known" : "none";
    if (!historyUnknown && this.unknownCalls === 0) return "known";
    const anyPriced = this.pricedCalls > 0 || this.prior.spentUsd > 0;
    return anyPriced ? "partial" : "unknown";
  }

  snapshot() {
    return {
      scope: this.scope,
      currency: "USD",
      capUsd: this.capUsd,
      status: this.status,
      runSpentUsd: this.spentUsd,
      chainSpentUsd: this.chainSpentUsd,
      priorSpentUsd: this.prior.spentUsd,
      priorProvenance: this.prior.provenance,
      historyUnknown: this.prior.historyUnknown,
      chainStatus: this.chainStatus,
      calls: this.calls,
      pricedCalls: this.pricedCalls,
      unknownCalls: this.unknownCalls,
      chainUnknownCalls: this.chainUnknownCalls,
      unknownReasons: [...this.unknownReasons],
      models: [...this.models.values()].map((m) => ({ ...m })),
      stopped: this.stopped ? { ...this.stopped } : null
    };
  }

  // v3.187.0 (cost-cap, lead entry probe): classification happens before a background worker exists. Its measured
  // calls belong to THIS logical run, not a new prior run and not a free allowance. Carry both ledgers across JSON;
  // reject corrupt transfer state before any dispatch instead of coercing missing amounts to zero.
  transfer() {
    return { version: 1, snapshot: this.snapshot(), persisted: this.persisted() };
  }

  restoreEntry(transfer) {
    const invalid = () => { throw new Error("cost-accounting-invalid: background entry accounting is unreadable; no model request was sent"); };
    const money = n => typeof n === "number" && Number.isFinite(n) && n >= 0;
    const text = (s, nullable = false) => (nullable && s === null) || (typeof s === "string" && s.length <= 8000);
    const s = transfer?.snapshot, p = transfer?.persisted;
    if (this.calls || this.prior.calls || this.chainSpentUsd || this.prior.historyUnknown || this.stopped) invalid();
    if (transfer?.version !== 1 || persistedBudgetProblem(p) || !s || s.currency !== "USD" || s.capUsd !== this.capUsd) invalid();
    if (!money(s.runSpentUsd) || !money(s.priorSpentUsd) || s.chainSpentUsd !== p.chainSpentUsd ||
        s.priorSpentUsd + s.runSpentUsd !== p.chainSpentUsd || s.historyUnknown !== p.historyUnknown) invalid();
    if (![s.calls, s.pricedCalls, s.unknownCalls, s.chainUnknownCalls].every(isCount) ||
        s.pricedCalls + s.unknownCalls !== s.calls || s.chainUnknownCalls !== p.chainUnknownCalls ||
        p.chainCalls < s.calls || p.chainUnknownCalls < s.unknownCalls ||
        p.chainUnknownCalls - s.unknownCalls > p.chainCalls - s.calls) invalid();
    const status = s.calls === 0 ? "none" : s.unknownCalls === 0 ? "known" : s.pricedCalls > 0 ? "partial" : "unknown";
    if (s.status !== status || !text(s.priorProvenance, true) || !Array.isArray(s.models) || s.models.length > 256 ||
        !Array.isArray(s.unknownReasons) || s.unknownReasons.length > 256 || !s.unknownReasons.every(r => text(r))) invalid();
    let calls = 0, unknown = 0, dollars = 0;
    const models = new Map();
    for (const m of s.models) {
      if (!m || !text(m.model) || !text(m.provider) || !text(m.provenance, true) || !isCount(m.calls) ||
          !isCount(m.unpriced_calls) || m.unpriced_calls > m.calls || !money(m.cost_usd)) invalid();
      const key = `${m.provider}|${m.model}`;
      if (models.has(key)) invalid();
      models.set(key, { ...m }); calls += m.calls; unknown += m.unpriced_calls; dollars += m.cost_usd;
    }
    if (calls !== s.calls || unknown !== s.unknownCalls || !money(dollars) ||
        Math.abs(dollars - s.runSpentUsd) > Number.EPSILON * 4 * Math.max(1, s.calls) * Math.max(Number.MIN_VALUE, dollars, s.runSpentUsd)) invalid();
    if (s.stopped && (!COST_STOP_REASONS.has(s.stopped.reason) || !text(s.stopped.message) ||
        !text(s.stopped.at) || !Number.isFinite(Date.parse(s.stopped.at)) || !this.enabled ||
        (s.stopped.reason === COST_LIMIT && p.chainSpentUsd < this.capUsd))) invalid();
    this.prior = { spentUsd: s.priorSpentUsd, calls: p.chainCalls - s.calls,
      unknownCalls: p.chainUnknownCalls - s.unknownCalls, historyUnknown: s.historyUnknown, provenance: s.priorProvenance };
    this.spentUsd = s.runSpentUsd; this.calls = s.calls; this.pricedCalls = s.pricedCalls; this.unknownCalls = s.unknownCalls;
    this.models = models; this.unknownReasons = new Set(s.unknownReasons);
    if (s.stopped) this.stopped = { reason: s.stopped.reason, message: s.stopped.message, at: s.stopped.at,
      spentUsd: this.chainSpentUsd, capUsd: this.capUsd };
    if (this.enabled && !this.stopped) {
      if (this.prior.historyUnknown || this.chainUnknownCalls > 0) this.stop(COST_UNKNOWN, "the transferred entry account contains unknown spend");
      else if (this.chainSpentUsd >= this.capUsd) this.stop(COST_LIMIT);
    }
    return this;
  }

  /** What survives the process: stored on the thread and on the job result. */
  persisted() {
    return {
      version: 1,
      currency: "USD",
      capUsd: this.capUsd,
      chainSpentUsd: this.chainSpentUsd,
      chainUnknownCalls: this.chainUnknownCalls,
      chainCalls: this.prior.calls + this.calls,
      historyUnknown: this.prior.historyUnknown,
      stopped: this.stopped?.reason ?? null,
      updatedAt: new Date().toISOString()
    };
  }
}

export function createRunBudget(options = {}) {
  return new RunBudget(options);
}

/** A budget from the environment's RECKON_MAX_USD (throws CostCapConfigError on a malformed value). */
export function budgetFromEnv(env = process.env, options = {}) {
  const { capUsd } = parseMaxUsd(env);
  return new RunBudget({ ...options, capUsd, env });
}

const storage = new AsyncLocalStorage();

export function runWithBudget(budget, fn) {
  return storage.run(budget, fn);
}

export function currentRunBudget() {
  return storage.getStore() ?? null;
}
