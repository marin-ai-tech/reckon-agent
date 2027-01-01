// SPDX-License-Identifier: AGPL-3.0-or-later
import { traceModelCall, traceModelAttempt } from "./model-stage.mjs";
import process from "node:process";
import { engineNotice } from "./engine-progress.mjs";
import { withModelLanguage } from "./model-language.mjs";

import { BudgetStopError, currentRunBudget, isBudgetStop } from "./run-cost-budget.mjs";
import { assertRunDeadline, remainingRunTime } from "./run-deadline.mjs";
import { apiHttpError, safeApiErrorDetail, explicitlyRequestedRepetition, repeatedPassage } from "./provider-response-guard.mjs";
import { parseApiKeys, chatApiKeys, typedQuotaResponse } from "./provider-keys.mjs";

const DEFAULT_BASE_URL = "https://api.deepseek.com";
const BETA_BASE_URL = "https://api.deepseek.com/beta";
const DEFAULT_MODEL = "deepseek-v4-flash";
const PRO_MODEL = "deepseek-v4-pro";
const API_KEY_ENV = "RECKON_API_KEY";
const BASE_URL_ENV = "RECKON_BASE_URL";
const STRICT_TOOLS_ENV = "RECKON_STRICT_TOOLS";
const TIMEOUT_ENV = "RECKON_TIMEOUT_MS";
const STREAM_IDLE_ENV = "RECKON_STREAM_IDLE_MS";
const SESSION_ID_ENV = "RECKON_COMPANION_SESSION_ID";

// Total request budget. Thinking-mode turns on v4-pro can run for minutes; keep this generous.
const DEFAULT_TIMEOUT_MS = 20 * 60 * 1000;
// FEEDBACK (tester — API-hang without recovery): the total budget above is necessarily large, so a server-side
// STALL mid-stream (the connection stays open but no bytes arrive) would hang for up to 20 minutes before the
// total timeout fires. A reasoning model streams reasoning_content continuously, so a long COMPLETE silence is a
// hang, not normal thinking — abort it promptly with a diagnosable error. Tunable via RECKON_STREAM_IDLE_MS;
// 0 disables (floored at 10s so a tiny value can't kill a slow-but-live stream).
const DEFAULT_STREAM_IDLE_MS = 2 * 60 * 1000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const DEFAULT_MAX_RETRIES = 2;

// CLI-facing effort levels for slash-command flags.
const VALID_REASONING_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh"]);

/**
 * Model aliases. Since V4, "thinking" is a request parameter rather than a separate
 * model, so an alias can also carry a thinking hint (the legacy `deepseek-reasoner`
 * id literally meant "v4-flash with thinking enabled" per the deprecation notice).
 */
const MODEL_ALIASES = new Map([
  ["flash", { model: DEFAULT_MODEL }],
  ["v4-flash", { model: DEFAULT_MODEL }],
  ["v4", { model: DEFAULT_MODEL }],
  ["pro", { model: PRO_MODEL }],
  ["v4-pro", { model: PRO_MODEL }],
  ["deepseek", { model: DEFAULT_MODEL }],
  // Legacy ids are deprecated on 2026-07-24; map them onto their documented V4 equivalents.
  ["chat", { model: DEFAULT_MODEL, thinkingHint: "disabled" }],
  ["v3", { model: DEFAULT_MODEL, thinkingHint: "disabled" }],
  ["deepseek-chat", { model: DEFAULT_MODEL, thinkingHint: "disabled" }],
  ["spark", { model: DEFAULT_MODEL, thinkingHint: "disabled" }],
  ["reasoner", { model: DEFAULT_MODEL, thinkingHint: "enabled" }],
  ["r1", { model: DEFAULT_MODEL, thinkingHint: "enabled" }],
  ["deepseek-reasoner", { model: DEFAULT_MODEL, thinkingHint: "enabled" }]
]);

export function getApiKey(env = process.env) {
  const pool = parseApiKeys(env);
  if (pool.length) return pool[0];
  const value = env[API_KEY_ENV];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Text that cannot be a key, such as something else from the clipboard. The text itself is never repeated. */
export function apiKeyProblem(key) {
  return !key || /^[\x21-\x7e]+$/.test(key) ? null : `${API_KEY_ENV} does not hold an API key: it has spaces or letters that no key has. Copy the key again and set it. Nothing was sent to the model.`;
}

export function strictToolsEnabled(env = process.env) {
  const value = env[STRICT_TOOLS_ENV];
  return value === "1" || value === "true";
}

export function getBaseUrl(env = process.env) {
  const raw = env[BASE_URL_ENV];
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim().replace(/\/$/, "");
  }
  // Strict function calling is a beta feature served from the /beta base path.
  if (strictToolsEnabled(env)) {
    return BETA_BASE_URL;
  }
  return DEFAULT_BASE_URL;
}

function getRequestTimeoutMs(env = process.env) {
  const parsed = Number(env[TIMEOUT_ENV]);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return DEFAULT_TIMEOUT_MS;
}

// Per-stream idle timeout (ms): abort if no bytes arrive for this long. 0 (or explicit 0 via env) disables it;
// any positive value is floored at 10s so it can't kill a slow-but-live stream.
export function getStreamIdleMs(env = process.env) {
  const raw = env[STREAM_IDLE_ENV];
  if (raw === undefined || raw === "") return DEFAULT_STREAM_IDLE_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0; // disabled
  return Math.max(10_000, parsed);
}

function getSessionUserId(env = process.env) {
  const raw = env[SESSION_ID_ENV];
  if (typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  const sanitized = raw.trim().replace(/[^a-zA-Z0-9\-_]/g, "-").slice(0, 512);
  return sanitized || null;
}

function lookupAlias(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    return null;
  }
  return MODEL_ALIASES.get(normalized.toLowerCase()) ?? null;
}

export function resolveModel(requested) {
  const alias = lookupAlias(requested);
  if (alias) {
    return alias.model;
  }
  const normalized = typeof requested === "string" ? requested.trim() : "";
  return normalized || DEFAULT_MODEL;
}

export function normalizeReasoningEffort(effort) {
  if (effort == null) {
    return null;
  }
  const normalized = String(effort).trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (!VALID_REASONING_EFFORTS.has(normalized)) {
    throw new Error(
      `Unsupported reasoning effort "${effort}". Use one of: none, minimal, low, medium, high, xhigh.`
    );
  }
  return normalized;
}

// FEEDBACK DC4: a read-only task with no explicit --effort falls through to the engine default (thinking
// "high"), so even a trivial "read X, answer a fact" costs ~1-2 min and a few tenths of a cent. Default
// read-only runs (no --effort given) to a cheaper effort instead. Returns the effort to use, or null to
// keep the existing behavior. Override the cheap default with --effort or RECKON_RO_EFFORT (e.g. "high"
// to restore the old behavior, or "off" to disable this entirely).
export function readOnlyEffortDefault({ write, explicitEffort } = {}, env = process.env) {
  if (write) return null; // write tasks are unaffected
  if (explicitEffort != null && String(explicitEffort).trim() !== "") return null; // explicit --effort wins
  const override = String(env?.RECKON_RO_EFFORT ?? "").trim().toLowerCase();
  if (override === "off" || override === "0" || override === "false") return null; // opt out -> engine default
  return override || "low"; // cheap default: "low" disables thinking
}

/**
 * Maps a CLI effort level onto the V4 `thinking` request parameter:
 *   none | minimal | low -> thinking disabled
 *   medium | high       -> thinking enabled, reasoning_effort "high"
 *   xhigh               -> thinking enabled, reasoning_effort "max"
 */
export function thinkingFromEffort(effort) {
  if (effort == null) {
    return null;
  }
  if (effort === "none" || effort === "minimal" || effort === "low") {
    return { type: "disabled" };
  }
  if (effort === "xhigh") {
    return { type: "enabled", reasoning_effort: "max" };
  }
  return { type: "enabled", reasoning_effort: "high" };
}

/**
 * Resolves the requested model/effort pair into the final { model, thinking } shape.
 * Precedence for thinking: explicit effort > alias hint (e.g. "reasoner") > defaults.
 */
export function resolveRuntime(requestedModel, effort = null, defaults = {}) {
  const alias = lookupAlias(requestedModel);
  const normalized = typeof requestedModel === "string" ? requestedModel.trim() : "";
  const model = alias?.model ?? (normalized || defaults.model || DEFAULT_MODEL);

  const fromEffort = thinkingFromEffort(normalizeReasoningEffort(effort));
  if (fromEffort) {
    return { model, thinking: fromEffort };
  }

  if (alias?.thinkingHint === "disabled") {
    return { model, thinking: { type: "disabled" } };
  }
  if (alias?.thinkingHint === "enabled") {
    return { model, thinking: { type: "enabled", reasoning_effort: defaults.reasoningEffort ?? "high" } };
  }

  if (defaults.thinking) {
    return { model, thinking: defaults.thinking };
  }

  // V4 default is thinking enabled / effort high; send it explicitly for determinism.
  return { model, thinking: { type: "enabled", reasoning_effort: defaults.reasoningEffort ?? "high" } };
}

export function describeRuntime(runtime) {
  if (!runtime?.thinking || runtime.thinking.type === "disabled") {
    return `${runtime.model} (thinking off)`;
  }
  return `${runtime.model} (thinking ${runtime.thinking.reasoning_effort ?? "high"})`;
}

export class ReckonError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "ReckonError";
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.body = options.body ?? null;
    this.stalled = options.stalled ?? false; // FEEDBACK (API-hang): stream idle-timeout abort
  }
}

async function readResponseBody(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

function buildHeaders(apiKey, extra = {}) {
  // Refused here, a wrong key is never counted as a request whose cost is unknown.
  const problem = apiKeyProblem(apiKey);
  if (problem) throw new ReckonError(problem, { code: "api-key-invalid" });
  return {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "Authorization": `Bearer ${apiKey}`,
    ...extra
  };
}

function buildAbortSignal(userSignal, timeoutMs) {
  assertRunDeadline();
  const timeoutSignal = AbortSignal.timeout(Math.min(timeoutMs, remainingRunTime()));
  if (!userSignal) {
    return timeoutSignal;
  }
  return AbortSignal.any([userSignal, timeoutSignal]);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(attempt, response = null) {
  const retryAfter = Number(response?.headers?.get?.("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 30_000);
  }
  return 1000 * 2 ** (attempt - 1);
}

// v3.187.0 (cost-cap, round 2 - the lead's counterexample #5): a fetch that throws is not proof that nothing was sent. A
// connection that drops after the request body was accepted may be BILLED, and round 1 retried it silently: the retry's
// usage then made a capped budget look known. Only these errors say the request never left (no route, no name, refused
// before the connection was open); every other thrown fetch is a POTENTIALLY BILLED dispatch whose usage was lost.
const UNDISPATCHED_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

function definitelyUndispatched(error) {
  const code = error?.cause?.code ?? error?.code ?? null;
  return typeof code === "string" && UNDISPATCHED_CODES.has(code);
}

/**
 * fetch with bounded retries on transient failures (429 / 5xx / network errors).
 * Retries happen before the body is consumed, so this is safe for streaming too.
 * v3.187.0 (cost-cap, round 2): `onLostAttempt(error, { cancelled })` is told about every attempt that may have been
 * billed without a response (it may throw - a capped budget stops there, so no retry is sent); `callerSignal` tells a
 * cancellation (the caller's own signal) from a per-request timeout. A response with an HTTP error status is a definite
 * refusal and is retried exactly as before; with no hook (the cap off, no budget) the transport behaves as it always did.
 */
async function fetchWithRetry(url, init, options = {}) {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  let attempt = 0;
  let keyIndex = 0;

  for (;;) {
    assertRunDeadline(); // ENG-4: includes retries, judges and final summaries on the same whole-run clock.
    // v3.187.0 (cost-cap): a transport retry is a NEW dispatch - the run's budget is asked again before each attempt,
    // so a cap reached while this request waited (a parallel call recorded meanwhile) refuses the retry too.
    options.beforeAttempt?.();
    let response;
    try {
      const keys = options.apiKeys ?? [];
      response = await traceModelAttempt(() => fetch(url, keys.length ? { ...init, headers: { ...init.headers, Authorization: `Bearer ${keys[keyIndex]}` } } : init));
    } catch (error) {
      // A trusted local budget refusal either precedes dispatch or already owns
      // its accounting. It must not become a lost request or trigger a retry.
      if(error instanceof BudgetStopError)throw error;
      if (error?.name === "AbortError" || error?.name === "TimeoutError") {
        const cancelled = Boolean(options.callerSignal?.aborted);
        try {
          options.onLostAttempt?.(error, { cancelled });
        } catch (stop) {
          if (!cancelled) throw stop;
        }
        throw error;
      }
      if (!definitelyUndispatched(error)) options.onLostAttempt?.(error, { cancelled: false });
      if (attempt >= maxRetries) {
        throw error;
      }
      attempt += 1;
      await sleep(retryDelayMs(attempt));
      continue;
    }

    const rotate = attempt < maxRetries && keyIndex + 1 < (options.apiKeys?.length ?? 0) && await typedQuotaResponse(response);
    if ((rotate || RETRYABLE_STATUS.has(response.status)) && attempt < maxRetries) {
      if (rotate) keyIndex += 1;
      attempt += 1;
      await response.body?.cancel?.().catch(() => {});
      await sleep(retryDelayMs(attempt, response));
      continue;
    }

    return response;
  }
}

// v3.187.0 (pet-drop-suggestions, correction round 2): a PER-CALL retry budget for chatCompletion and
// streamChatCompletion. `maxRetries` (a non-negative integer) replaces DEFAULT_MAX_RETRIES for that one call - 0 means
// exactly one HTTP request, even on 429 / 5xx / a network error; anything else (absent, negative, fractional, not a
// number) keeps the default, so every existing caller retries exactly as before. Used by `suggest`, whose contract is
// ONE actual provider request per invocation.
export function perCallMaxRetries(value) {
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * v3.232.0 (provider-adapters): which wire dialect an endpoint speaks. DeepSeek is the engine's own; Alibaba Cloud
 * Model Studio (DashScope, the Qwen models) is OpenAI-compatible but turns reasoning on with `enable_thinking`, not
 * DeepSeek's `thinking` object, and refuses a forced tool while it thinks. Anything else gets the body unchanged.
 */
export function providerDialect(baseUrl) {
  let host = "";
  try {
    host = new URL(String(baseUrl ?? "")).hostname.toLowerCase();
  } catch {
    return "openai";
  }
  if (host === "api.deepseek.com") return "deepseek";
  if (host === "dashscope.aliyuncs.com" || host === "dashscope-intl.aliyuncs.com" || host === "dashscope-us.aliyuncs.com" || /(^|\.)maas\.aliyuncs\.com$/.test(host)) return "dashscope";
  return "openai";
}

/**
 * v3.232.0 (field, the first Qwen comparison): the model of a call that names none - the engine's helper calls
 * (classification, the task-contract consistency check, the result assessment). They took `deepseek-v4-flash`
 * whatever the endpoint, so on Model Studio every one of them got 404 "Model not exist" and a write run was refused
 * as unconfirmed. `RECKON_AUX_MODEL` names the helper model; without it DeepSeek and any other endpoint keep the
 * engine's flash model as before, and DashScope, which serves no DeepSeek model, is refused with a clear reason.
 */
export function defaultModelFor(baseUrl, env = process.env) {
  const aux = typeof env.RECKON_AUX_MODEL === "string" ? env.RECKON_AUX_MODEL.trim() : "";
  if (aux) return resolveModel(aux);
  if (providerDialect(baseUrl) === "dashscope") {
    throw new ReckonError("RECKON_AUX_MODEL is not set: the engine's helper calls (classification, the consistency check, the result assessment) need a model this provider serves - set RECKON_AUX_MODEL, e.g. qwen3.8-flash.");
  }
  return DEFAULT_MODEL;
}

/**
 * The request body in the endpoint's dialect. For DashScope: the reasoning switch becomes the boolean
 * `enable_thinking` (Qwen3.8-Flash and Qwen4-Max think by default, so "off" is sent explicitly too); DeepSeek's
 * `thinking` object, the per-user id and a prefix-completion flag are not sent; a forced or required tool choice is
 * dropped while thinking (Model Studio supports neither in thinking mode), leaving the model's own choice.
 */
export function adaptRequestBody(body, baseUrl) {
  if (providerDialect(baseUrl) !== "dashscope") return body;
  const out = { ...body };
  const thinking = out.thinking;
  delete out.thinking;
  delete out.user_id;
  if (thinking && typeof thinking === "object") out.enable_thinking = thinking.type === "enabled";
  if (out.enable_thinking && out.tool_choice != null && out.tool_choice !== "auto" && out.tool_choice !== "none") delete out.tool_choice;
  if (Array.isArray(out.messages)) {
    out.messages = out.messages.map((m) => {
      if (!m || typeof m !== "object" || !("prefix" in m)) return m;
      const { prefix, ...rest } = m;
      return prefix ? { ...rest, partial: true } : rest;
    });
  }
  return out;
}

function buildRequestBody(options) {
  // FEEDBACK §5.5: Chat Prefix Completion (beta) — force the reply to BEGIN with `prefix` by
  // appending an assistant message flagged `prefix: true`; the model continues from it. Used to
  // pin a JSON `{` start for structured output. Requires the /beta endpoint.
  const messages =
    typeof options.prefix === "string" && options.prefix.length > 0
      ? [...withModelLanguage(options.messages), { role: "assistant", content: options.prefix, prefix: true }]
      : withModelLanguage(options.messages);
  const body = {
    model: options.model ?? DEFAULT_MODEL,
    messages,
    stream: Boolean(options.stream)
  };
  if (options.thinking != null) {
    body.thinking = options.thinking;
  }
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools;
    if (options.toolChoice != null) {
      body.tool_choice = options.toolChoice;
    }
  }
  if (options.temperature != null) {
    body.temperature = options.temperature;
  }
  if (options.maxTokens != null) {
    body.max_tokens = options.maxTokens;
  }
  if (options.responseFormat != null) {
    body.response_format = options.responseFormat;
  }
  // FEATURE (LLM-as-a-Verifier, arXiv:2607.05391 — the G knob): request the scoring-token logit
  // distribution so a judge score can be a probability-weighted EXPECTATION, not a coarse integer.
  if (options.logprobs) {
    body.logprobs = true;
    body.top_logprobs = Math.min(20, Math.max(1, Number(options.topLogprobs) || 20));
  }
  if (options.stream) {
    body.stream_options = { include_usage: true };
  }
  const userId = options.userId ?? getSessionUserId();
  if (userId) {
    body.user_id = userId;
  }
  return body;
}

export async function pingApi({ apiKey, baseUrl, signal } = {}) {
  const key = apiKey ?? getApiKey();
  if (!key) {
    return { available: false, detail: `${API_KEY_ENV} is not set` };
  }
  const url = `${baseUrl ?? getBaseUrl()}/models`;
  try {
    const response = await fetchWithRetry(url, {
      method: "GET",
      headers: buildHeaders(key),
      signal: buildAbortSignal(signal, 30_000)
    });
    if (response.ok) {
      return { available: true, detail: "DeepSeek API reachable" };
    }
    const body = await readResponseBody(response);
    return {
      available: false,
      detail: apiHttpError(url, response.status)
    };
  } catch (error) {
    return { available: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * v3.162.0 (`task --dry-run`): the endpoint's own model list — one free GET, no tokens. Returns
 * { models: [ids], detail } or { models: null, detail } when the list could not be read. `ENGINE_MODELS` names
 * the ids this engine's aliases resolve to, so a caller can tell "unlisted" from "this endpoint lists differently":
 * measured on the official endpoint, `/models` says `deepseek-flash` while `deepseek-v4-flash` is what every
 * run sends and what the endpoint accepts — a list is what the server advertises, not all it serves.
 */
export const ENGINE_MODELS = [DEFAULT_MODEL, PRO_MODEL];

export async function listModels({ apiKey, baseUrl, signal } = {}) {
  const key = apiKey ?? getApiKey();
  if (!key) return { models: null, detail: `${API_KEY_ENV} is not set` };
  const url = `${baseUrl ?? getBaseUrl()}/models`;
  try {
    const response = await fetchWithRetry(url, { method: "GET", headers: buildHeaders(key), signal: buildAbortSignal(signal, 30_000) });
    if (!response.ok) {
      const body = await readResponseBody(response);
      return { models: null, detail: apiHttpError(url, response.status) };
    }
    const parsed = await response.json();
    const models = (Array.isArray(parsed?.data) ? parsed.data : []).map((m) => m?.id).filter((id) => typeof id === "string");
    return { models, detail: `${models.length} model(s) listed` };
  } catch (error) {
    return { models: null, detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * v3.164.0 (adopted from coddy-agent's usage panel): the account balance, one free GET. DeepSeek's
 * `GET /user/balance` answers `{ is_available, balance_infos: [{ currency, total_balance, granted_balance,
 * topped_up_balance }] }`. Returns { available: boolean|null, balances: [{ currency, total, granted, toppedUp }]
 * | null, detail }; a provider that does not offer the route (404) is `balances: null` with the status in
 * `detail` — a fact, not a failure. Never the key, never thrown.
 */
export async function getBalance({ apiKey, baseUrl, signal } = {}) {
  const key = apiKey ?? getApiKey();
  if (!key) return { available: null, balances: null, detail: `${API_KEY_ENV} is not set` };
  const url = `${baseUrl ?? getBaseUrl()}/user/balance`;
  try {
    const response = await fetchWithRetry(url, { method: "GET", headers: buildHeaders(key), signal: buildAbortSignal(signal, 30_000) });
    if (!response.ok) {
      const body = await readResponseBody(response);
      return { available: null, balances: null, detail: apiHttpError(url, response.status) };
    }
    const parsed = await response.json();
    const balances = (Array.isArray(parsed?.balance_infos) ? parsed.balance_infos : []).map((b) => ({
      currency: String(b?.currency ?? "").toUpperCase() || "?",
      total: Number(b?.total_balance),
      granted: Number(b?.granted_balance),
      toppedUp: Number(b?.topped_up_balance)
    }));
    return { available: typeof parsed?.is_available === "boolean" ? parsed.is_available : null, balances, detail: `${balances.length} balance(s)` };
  } catch (error) {
    return { available: null, balances: null, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** One line for a human: `12.40 USD (topped up 12.40, granted 0.00)`; several currencies join with ` · `. */
export function formatBalance(balance) {
  if (!balance?.balances?.length) return null;
  const money = (n) => (Number.isFinite(n) ? n.toFixed(2) : "?");
  return balance.balances
    .map((b) => `${money(b.total)} ${b.currency}${Number.isFinite(b.granted) && b.granted > 0 ? ` (topped up ${money(b.toppedUp)}, granted ${money(b.granted)})` : ""}`)
    .join(" · ");
}

// v3.187.0 (cost-cap, round 2): the transport hooks of one budgeted request. A dispatch that may have been billed but
// yielded no trustworthy usage - a dropped connection, a malformed successful reply, a broken stream - is charged to the
// budget as an UNKNOWN-cost call; under a cap that is a `cost-unknown` stop, propagated as BudgetStopError so no retry,
// fallback or optional critic request follows. A cancellation by the caller (the run watchdog, the operator) keeps its
// own error and precedence: the call is still recorded as unknown, but it does not become the run's stop reason.
function describeLost(error) {
  return String(error?.message ?? error ?? "error").slice(0, 160);
}

function budgetTransport(budget, { model, baseUrl, signal }) {
  if (!budget) return {};
  return {
    beforeAttempt: () => budget.assertOpen(),
    callerSignal: signal ?? null,
    onLostAttempt: (error, { cancelled = false } = {}) => {
      budget.record({ model, baseUrl, failed: true, stop: !cancelled, reason: `a ${model} request was dispatched but its response was lost (${describeLost(error)})` });
      if (!cancelled && budget.enabled && budget.stopped) {
        const stop = new BudgetStopError(budget.stopped);
        stop.cause = error;
        throw stop;
      }
    }
  };
}

function chargeBrokenResponse(budget, { model, baseUrl, signal }, error) {
  const cancelled = Boolean(signal?.aborted);
  budget.record({ model, baseUrl, failed: true, stop: !cancelled, reason: `the ${model} response broke before trustworthy usage arrived (${describeLost(error)})` });
  if (!cancelled && budget.enabled && budget.stopped) {
    const stop = new BudgetStopError(budget.stopped);
    stop.cause = error;
    return stop;
  }
  return error;
}

export async function chatCompletion(options = {}) {
  return traceModelCall(() => chatCompletionObserved(options));
}

async function chatCompletionObserved(options) {
  const apiKey = options.apiKey ?? getApiKey();
  if (!apiKey) {
    throw new ReckonError(`${API_KEY_ENV} is not set. Run /reckon:setup for guidance.`);
  }

  const baseUrl = options.baseUrl ?? getBaseUrl();
  const url = `${baseUrl}/chat/completions`;
  const body = adaptRequestBody(buildRequestBody({ ...options, model: options.model || defaultModelFor(baseUrl), stream: false }), baseUrl);

  // v3.187.0 (cost-cap, ENG-1): every request is charged to the run's budget (run-cost-budget.mjs), whichever call site
  // made it - asked before the dispatch, charged after the response.
  const budget = currentRunBudget();
  const release = budget ? await budget.acquire({ model: body.model, baseUrl }) : null;
  let started = false;
  try {
    const response = await fetchWithRetry(
      url,
      {
        method: "POST",
        headers: buildHeaders(apiKey),
        body: JSON.stringify(body),
        signal: buildAbortSignal(options.signal, options.timeoutMs ?? getRequestTimeoutMs())
      },
      { ...budgetTransport(budget, { model: body.model, baseUrl, signal: options.signal }), apiKeys: chatApiKeys(options, getBaseUrl()), maxRetries: perCallMaxRetries(options.maxRetries) }
    );

    if (!response.ok) {
      const bodyText = await readResponseBody(response);
      // v3.193.0: both transports attribute the actual authority and retain only a safe parameter diagnosis.
      throw new ReckonError(apiHttpError(url, response.status), {
        status: response.status,
        body: safeApiErrorDetail(bodyText)
      });
    }

    started = true;
    const parsed = await response.json();
    if (budget) {
      const stop = budget.record({ model: body.model, baseUrl, usage: parsed?.usage ?? null });
      if (stop && parsed && typeof parsed === "object") parsed.budgetStop = stop;
    }
    return parsed;
  } catch (error) {
    if (budget && started && !isBudgetStop(error)) throw chargeBrokenResponse(budget, { model: body.model, baseUrl, signal: options.signal }, error);
    throw error;
  } finally {
    release?.();
  }
}

// The error thrown when the abort signal fires mid-stream: prefer the signal's own reason (the run
// watchdog aborts with a descriptive Error) so the caller can classify it; else a generic ReckonError.
function streamAbortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  return new ReckonError("DeepSeek stream aborted", { stalled: false });
}

// FEEDBACK SB (V18 — PE-class hang RECURRENCE): the per-read idle timer only catches a FULLY SILENT stream. A
// slow-but-live stream — reasoning tokens trickling in under the idle window for hours (thinking-latch
// degradation) — never trips it, so the whole-run wall-clock watchdog is the only backstop. That watchdog
// aborts the fetch's signal, but this reader previously observed the abort ONLY through fetch→body propagation,
// which is unreliable across runtimes — so a stuck/slow read could outlive the ceiling (the V11/V18 hang). Now
// each read ALSO races the abort signal directly, so the run watchdog (and the request-timeout) reliably
// interrupt the stream regardless of body-propagation. `signal` is the same combined signal handed to fetch.
async function* iterateSseLines(response, idleMs = getStreamIdleMs(), signal = null) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let streamComplete = false;
  try {
    while (true) {
      // FEEDBACK (API-hang): race each read against an idle timeout so a stalled stream aborts promptly with a
      // diagnosable error instead of hanging until the (large) total request budget. The timer resets every read.
      // FEEDBACK SB: also race the abort signal so a slow-but-live stream is interrupted at the run/request ceiling.
      let value;
      let done;
      if (signal?.aborted) {
        cancelReaderNonBlocking(reader); // FEEDBACK (hang P1): never AWAIT cancel — a dead socket's cancel can hang
        throw streamAbortError(signal);
      }
      const racers = [reader.read()];
      let idleTimer = null;
      let onAbort = null;
      if (idleMs > 0) {
        racers.push(new Promise((_, reject) => {
          idleTimer = setTimeout(() => reject(new ReckonError(
            `DeepSeek stream stalled: no data received for ${Math.round(idleMs / 1000)}s`,
            { stalled: true }
          )), idleMs);
        }));
      }
      if (signal) {
        racers.push(new Promise((_, reject) => {
          onAbort = () => reject(streamAbortError(signal));
          signal.addEventListener("abort", onAbort, { once: true });
        }));
      }
      try {
        ({ value, done } = racers.length > 1 ? await Promise.race(racers) : await racers[0]);
      } catch (err) {
        cancelReaderNonBlocking(reader); // FEEDBACK (hang P1): fire-and-forget — awaiting cancel on a frozen socket
        throw err;                       // hangs forever, swallowing the very idle/watchdog abort that got us here.
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
        if (onAbort) signal.removeEventListener("abort", onAbort);
      }
      if (done) {
        streamComplete = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);
        if (line) {
          yield line;
        }
      }
    }
    const tail = buffer.trim();
    if (tail) {
      yield tail;
    }
  } finally {
    // v3.193.0: a repetition cut closes the iterator early; releasing its lock alone leaves the provider streaming.
    if (!streamComplete) cancelReaderNonBlocking(reader);
    try {
      reader.releaseLock?.();
    } catch {
      /* a reader with an in-flight (abandoned) read can throw on release — never let cleanup mask the real error */
    }
  }
}

// FEEDBACK (hang P1 — reproduced 2/2 long runs): when a model stream freezes mid-body (the socket stays open but no
// bytes arrive), the per-read idle timer and the run watchdog DO fire and reject the read race — but the cleanup then
// `await reader.cancel()`, and cancel on a dead socket can itself hang forever, swallowing the abort so the run never
// ends and no footer is written. Cancelling WITHOUT awaiting lets the stalled/abort error propagate immediately; the
// dangling cancel settles (or leaks harmlessly) in the background.
function cancelReaderNonBlocking(reader) {
  try {
    const p = reader?.cancel?.();
    if (p && typeof p.then === "function") p.then(undefined, () => {});
  } catch {
    /* best-effort */
  }
}

function emptyStreamAccumulator() {
  return {
    content: "",
    reasoningContent: "",
    role: "assistant",
    toolCalls: new Map(),
    finishReason: null,
    usage: null,
    logprobs: [] // per-token entries ({ token, logprob, top_logprobs }) when the request asked for them
  };
}

function applyDeltaToAccumulator(acc, delta) {
  if (!delta) {
    return;
  }
  if (typeof delta.role === "string" && delta.role) {
    acc.role = delta.role;
  }
  if (typeof delta.content === "string") {
    acc.content += delta.content;
  }
  if (typeof delta.reasoning_content === "string") {
    acc.reasoningContent += delta.reasoning_content;
  }
  if (Array.isArray(delta.tool_calls)) {
    for (const partial of delta.tool_calls) {
      const index = typeof partial.index === "number" ? partial.index : acc.toolCalls.size;
      let entry = acc.toolCalls.get(index);
      if (!entry) {
        entry = { index, id: null, type: "function", function: { name: "", arguments: "" } };
        acc.toolCalls.set(index, entry);
      }
      if (typeof partial.id === "string" && partial.id) {
        entry.id = partial.id;
      }
      if (typeof partial.type === "string" && partial.type) {
        entry.type = partial.type;
      }
      if (partial.function) {
        if (typeof partial.function.name === "string" && partial.function.name) {
          entry.function.name += partial.function.name;
        }
        if (typeof partial.function.arguments === "string") {
          entry.function.arguments += partial.function.arguments;
        }
      }
    }
  }
}

function finalizeAccumulator(acc) {
  const message = {
    role: acc.role,
    content: acc.content
  };
  if (acc.reasoningContent) {
    message.reasoning_content = acc.reasoningContent;
  }
  const toolCalls = [...acc.toolCalls.values()]
    .sort((a, b) => a.index - b.index)
    .map(({ index: _index, ...rest }) => rest);
  if (toolCalls.length > 0) {
    message.tool_calls = toolCalls;
  }
  if (Array.isArray(acc.logprobs) && acc.logprobs.length > 0) {
    message.logprobs = acc.logprobs;
  }
  return {
    message,
    finishReason: acc.finishReason,
    usage: acc.usage
  };
}

export async function streamChatCompletion(options = {}) {
  return traceModelCall(() => streamChatCompletionObserved(options));
}

async function streamChatCompletionObserved(options) {
  const apiKey = options.apiKey ?? getApiKey();
  if (!apiKey) {
    throw new ReckonError(`${API_KEY_ENV} is not set. Run /reckon:setup for guidance.`);
  }

  const baseUrl = options.baseUrl ?? getBaseUrl();
  const url = `${baseUrl}/chat/completions`;
  const body = adaptRequestBody(buildRequestBody({ ...options, model: options.model || defaultModelFor(baseUrl), stream: true }), baseUrl);

  // v3.187.0 (cost-cap, ENG-1): the run's budget is asked before the dispatch (refused once the cap is reached, or for a
  // model it cannot price while the cap is set; serialised while the cap is set) and charged after the stream ends. A
  // stream that broke after the response started is charged as an UNKNOWN cost - the provider may have billed it.
  const budget = currentRunBudget();
  const release = budget ? await budget.acquire({ model: body.model, baseUrl }) : null;
  let started = false;
  try {
    const thinkingLabel =
      body.thinking?.type === "enabled"
        ? `, thinking ${body.thinking.reasoning_effort ?? "high"}`
        : body.thinking?.type === "disabled" || body.enable_thinking === false
          ? ", thinking off"
          : body.enable_thinking === true
            ? ", thinking on"
            : "";
    engineNotice(options.onProgress, "provider-request", `Calling ${body.model}${thinkingLabel}.`, "thinking");

    // FEEDBACK SB: keep the SAME combined signal (caller/run-watchdog OR the per-request timeout) that bounds the
    // fetch, and hand it to the stream reader too, so a hang while consuming the body is interrupted at the ceiling
    // — not just a hang while awaiting headers.
    const requestSignal = buildAbortSignal(options.signal, options.timeoutMs ?? getRequestTimeoutMs());
    const response = await fetchWithRetry(url, {
      method: "POST",
      headers: buildHeaders(apiKey, { Accept: "text/event-stream" }),
      body: JSON.stringify(body),
      signal: requestSignal
    }, { ...budgetTransport(budget, { model: body.model, baseUrl, signal: options.signal }), apiKeys: chatApiKeys(options, getBaseUrl()), maxRetries: perCallMaxRetries(options.maxRetries) });

    if (!response.ok) {
      const bodyText = await readResponseBody(response);
      throw new ReckonError(apiHttpError(url, response.status), {
        status: response.status,
        body: safeApiErrorDetail(bodyText)
      });
    }

    started = true;
    const acc = emptyStreamAccumulator();
    // FEEDBACK (Arcade field): 3,569 identical public markers for one in-flight
    // turn obscured useful events. Stream consumption still supplies liveness;
    // publish phase transitions, never one UI event per token poll.
    let lastStreamPhase = null;
    let repetition = null;
    const guardRepetition = !options.allowRepetition && !explicitlyRequestedRepetition(
      options.humanTask ?? [...(options.messages ?? [])].reverse().find(m => m.role === "user")?.content
    ) && !options.responseFormat;

    for await (const line of iterateSseLines(response, getStreamIdleMs(), requestSignal)) {
      if (!line.startsWith("data:")) {
        continue;
      }
      const payload = line.slice(5).trim();
      // Stop at the protocol terminator; an open HTTP socket is not more output.
      if (payload === "[DONE]") break;
      if (!payload) {
        continue;
      }
      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }

      if (event.usage) {
        acc.usage = event.usage;
      }

      const choice = event.choices?.[0];
      if (!choice) {
        if (acc.finishReason && event.usage) break;
        continue;
      }
      const previousContentLength = acc.content.length;
      const previousReasoningLength = acc.reasoningContent.length;

      applyDeltaToAccumulator(acc, choice.delta);
      // v3.193.0: interrupt prose/reasoning before pending calls can be acted on. Billing stays with this request.
      if (guardRepetition) {
        const contentRepeat = repeatedPassage(acc.content);
        const reasoningRepeat = repeatedPassage(acc.reasoningContent);
        if (contentRepeat || reasoningRepeat) {
          if (contentRepeat) acc.content = contentRepeat.content;
          if (reasoningRepeat) acc.reasoningContent = reasoningRepeat.content;
          repetition = { detected: true, channel: contentRepeat ? "content" : "reasoning", copies: (contentRepeat ?? reasoningRepeat).copies };
          acc.toolCalls.clear();
          acc.finishReason = "repeated-output";
          break;
        }
      }
      if (Array.isArray(choice.logprobs?.content)) {
        acc.logprobs.push(...choice.logprobs.content);
      }

      if (choice.finish_reason) {
        acc.finishReason = choice.finish_reason;
      }
      if (acc.finishReason && event.usage) break;

      const phase = acc.content.length > previousContentLength ? "writing" :
        acc.reasoningContent.length > previousReasoningLength ? "thinking" : null;
      if (phase && phase !== lastStreamPhase) {
        lastStreamPhase = phase;
        engineNotice(options.onProgress,"provider-stream",phase==="thinking"?"Reasoning...":"Generating response...",phase);
      }
    }

    const out = finalizeAccumulator(acc);
    if (repetition) out.repetition = repetition;
    if (budget) {
      const stop = budget.record({ model: body.model, baseUrl, usage: out.usage });
      if (stop) out.budgetStop = stop; // the crossing response completes; the caller must not act on its tool calls
    }
    return out;
  } catch (error) {
    if (budget && started && !isBudgetStop(error)) throw chargeBrokenResponse(budget, { model: body.model, baseUrl, signal: options.signal }, error);
    throw error;
  } finally {
    release?.();
  }
}

export function extractReasoningSections(message) {
  if (!message) {
    return [];
  }
  const raw = typeof message.reasoning_content === "string" ? message.reasoning_content : "";
  if (!raw.trim()) {
    return [];
  }
  return raw
    .split(/\n{2,}/)
    .map((section) => section.trim())
    .filter(Boolean);
}

export function mergeUsage(total, next) {
  if (!next) {
    return total;
  }
  const base = total ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const merged = {
    prompt_tokens: (base.prompt_tokens ?? 0) + (next.prompt_tokens ?? 0),
    completion_tokens: (base.completion_tokens ?? 0) + (next.completion_tokens ?? 0),
    total_tokens: (base.total_tokens ?? 0) + (next.total_tokens ?? 0)
  };
  // FEEDBACK Y1: DeepSeek auto-caches the matching message prefix and bills cache hits much
  // cheaper. Carry the cache hit/miss token counts through so the saving is measurable.
  if (base.prompt_cache_hit_tokens != null || next.prompt_cache_hit_tokens != null) {
    merged.prompt_cache_hit_tokens = (base.prompt_cache_hit_tokens ?? 0) + (next.prompt_cache_hit_tokens ?? 0);
  }
  if (base.prompt_cache_miss_tokens != null || next.prompt_cache_miss_tokens != null) {
    merged.prompt_cache_miss_tokens = (base.prompt_cache_miss_tokens ?? 0) + (next.prompt_cache_miss_tokens ?? 0);
  }
  // Carry reasoning ("thinking") tokens through so the thinking cost is measurable. DeepSeek reports
  // them either flat (`reasoning_tokens`) or nested (`completion_tokens_details.reasoning_tokens`).
  const reasoningOf = (u) => Number(u?.reasoning_tokens ?? u?.completion_tokens_details?.reasoning_tokens ?? 0) || 0;
  const reasoning = reasoningOf(base) + reasoningOf(next);
  if (reasoning > 0) {
    merged.reasoning_tokens = reasoning;
  }
  return merged;
}

export {
  DEFAULT_BASE_URL,
  BETA_BASE_URL,
  DEFAULT_MODEL,
  PRO_MODEL,
  API_KEY_ENV,
  BASE_URL_ENV,
  STRICT_TOOLS_ENV,
  VALID_REASONING_EFFORTS,
  iterateSseLines // exported for the stream-idle-timeout test
};
