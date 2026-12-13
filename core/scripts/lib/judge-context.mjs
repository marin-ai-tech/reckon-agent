// SPDX-License-Identifier: AGPL-3.0-or-later
// REV-1: judge routing is per request. Naming another endpoint must not copy the executor's secret to it.
import { getApiKey, getBaseUrl, resolveModel, streamChatCompletion } from "./llm.mjs";
import { redactSecrets } from "./redact.mjs";

export class JudgeConfigError extends Error {
  constructor(detail) { super(`judge-config-invalid: ${detail}`); this.name = "JudgeConfigError"; }
}

const text = (value, max, label) => {
  if (value == null) return "";
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new JudgeConfigError(`${label} is not a bounded single-line value`);
  return value.trim();
};
const endpoint = value => {
  let url; try { url = new URL(value); } catch { throw new JudgeConfigError("the judge endpoint must be an absolute HTTP(S) URL"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new JudgeConfigError("the judge endpoint must be HTTP(S), without credentials, query or fragment");
  return url;
};

export function modelIdentity(model) {
  if (typeof model !== "string" || !model.trim()) return null;
  return String(resolveModel(model.trim())).toLowerCase();
}

function resolveEndpointRole(env, names, fallback = {}) {
  const model = text(env[names.model], 256, "judge model"), base = text(env[names.base], 2048, "judge endpoint"), key = text(env[names.key], 8192, "judge credential");
  const configured = Boolean(model || base || key);
  const mainBase = fallback.baseUrl ?? getBaseUrl(env), mainKey = fallback.apiKey ?? getApiKey(env), mainModel = fallback.model ?? "";
  if (!configured) {
    let provider = null; try { provider = endpoint(mainBase).origin; } catch { /* preserve the legacy transport's validation */ }
    return Object.freeze({ configured: false, model: mainModel, baseUrl: mainBase, apiKey: mainKey, provider, role: names.role });
  }
  const resolved = endpoint(base || mainBase), original = endpoint(mainBase);
  if (!key && resolved.origin !== original.origin) throw new JudgeConfigError(`${names.key} is required for a different provider origin; the executor key was not forwarded`);
  if (key && /\s/.test(key)) throw new JudgeConfigError("the judge credential cannot contain whitespace");
  const resolvedKey = key || mainKey;
  if (!resolvedKey) throw new JudgeConfigError(`${names.key} or a same-origin main credential is required`);
  const resolvedModel = model || mainModel;
  if (!resolvedModel) throw new JudgeConfigError(`${names.model} or a main model is required`);
  return Object.freeze({ configured: true, model: resolvedModel, baseUrl: resolved.href.replace(/\/$/, ""), apiKey: resolvedKey, provider: resolved.origin, sameProvider: resolved.origin === original.origin, role: names.role });
}

export function resolveJudgeContext({ env = process.env, ...fallback } = {}) {
  return resolveEndpointRole(env, { model: "RECKON_JUDGE_MODEL", base: "RECKON_JUDGE_BASE_URL", key: "RECKON_JUDGE_API_KEY", role: "judge" }, fallback);
}

export function resolveReviewEndpoint({ env = process.env, ...fallback } = {}) {
  return resolveEndpointRole(env, { model: "RECKON_REVIEW_MODEL", base: "RECKON_REVIEW_BASE_URL", key: "RECKON_REVIEW_API_KEY", role: "reviewer" }, fallback);
}

export function judgeAllowsLogprobs(context) {
  return !context?.configured || (context.sameProvider && /^deepseek-/i.test(modelIdentity(context.model)));
}

export function judgeCallOptions(context, options = {}) {
  if (!context?.configured) return { ...options };
  const result = { ...options, model: context.model, baseUrl: context.baseUrl, apiKey: context.apiKey };
  if (!judgeAllowsLogprobs(context)) {
    delete result.thinking; delete result.prefix; delete result.logprobs; delete result.responseFormat;
    // A tool-using judge carries prior assistant turns too; DeepSeek's passback/prefix fields are not portable.
    if (Array.isArray(result.messages)) result.messages = result.messages.map(message => {
      const { reasoning_content, prefix, ...plain } = message;
      return plain;
    });
  }
  return result;
}

export function publicJudgeContext(context) {
  return { role: context.role, model: context.model || null, resolvedModel: modelIdentity(context.model), provider: context.provider, configured: context.configured };
}

/** Preserve typed budget/transport errors while removing a per-request credential from provider echoes. */
export async function judgeChatCompletion(context, options, call = streamChatCompletion) {
  try { return await call(judgeCallOptions(context, options)); }
  catch (error) {
    const env = { RECKON_JUDGE_API_KEY: context?.apiKey };
    if (error && typeof error === "object") {
      const message = typeof error.message === "string" ? redactSecrets(error.message, env) : null;
      const stack = typeof error.stack === "string" ? redactSecrets(error.stack, env) : null;
      const body = typeof error.body === "string" ? redactSecrets(error.body, env) : null;
      try {
        // DOMException has a getter-only message. Safe typed deadline/budget errors need no mutation at all.
        if (message !== null && message !== error.message) Object.defineProperty(error, "message", { value: message, configurable: true, writable: true });
        if (stack !== null && stack !== error.stack) Object.defineProperty(error, "stack", { value: stack, configurable: true, writable: true });
        if (body !== null && body !== error.body) Object.defineProperty(error, "body", { value: body, configurable: true, writable: true });
      } catch { throw new Error(message || "judge request failed"); }
      throw error;
    }
    throw new Error(redactSecrets(String(error), env));
  }
}
