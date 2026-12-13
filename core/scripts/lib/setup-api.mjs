// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0 (PORT-3/IDE-5): a successful HTTP status alone accepted malformed /models replies.
// Setup uses bounded GET evidence, never a completion, with one deadline for headers AND body.
import { getApiKey, getBaseUrl } from "./llm.mjs";
import { redactSecrets } from "./redact.mjs";
import { setTimeout as pause } from "node:timers/promises";
import { resolveModelLanguage } from "./model-language.mjs";

// Field: Setup needed3–4 manual Re-checks. Retry free GETs only, never authentication/content/TLS failures.
const TRANSIENT = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "EPIPE",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const SAFE_CODES = new Set([...TRANSIENT, "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID", "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", "AbortError", "TimeoutError"]);
const field = (value, name) => { try { return value?.[name]; } catch { return undefined; } };
function transportInfo(error) {
  const queue = [{ error, depth: 0 }], seen = new Set(), codes = new Set(); let hasCode = false, terminalCode = false;
  for (let i = 0; queue.length && i < 24; i++) {
    const { error: value, depth } = queue.shift();
    if (!value || typeof value !== "object" || seen.has(value) || depth > 5) continue;
    seen.add(value);
    const code = field(value, "code"), name = field(value, "name");
    if (typeof code === "string" && code) { hasCode = true; if (!TRANSIENT.has(code)) terminalCode = true; }
    for (const candidate of [code, name]) if (SAFE_CODES.has(candidate) && codes.size < 5) codes.add(candidate);
    queue.push({ error: field(value, "cause"), depth: depth + 1 });
    const errors = field(value, "errors");
    if (Array.isArray(errors)) for (const child of errors.slice(0, 8)) queue.push({ error: child, depth: depth + 1 });
  }
  return { codes: [...codes], hasCode, terminalCode };
}
function retryable(error) {
  if (field(error, "setupTerminal")) return false;
  const info = transportInfo(error);
  return !info.terminalCode && info.codes.some(code => TRANSIENT.has(code));
}
const terminal = (message, httpStatus = null) => Object.assign(new Error(message), { setupTerminal: true, httpStatus });
class SetupFailure extends Error {
  constructor(error, attempts) { super(field(error, "message") || "API request failed", { cause: error }); this.attempts = attempts; this.httpStatus = field(error, "httpStatus") ?? null; }
}

const TLS_CODES = new Set([...SAFE_CODES].filter(code => /CERT|SIGNATURE|ISSUER|^ERR_(?:TLS|SSL)_/.test(code)));
function failureType(error) {
  const { codes } = transportInfo(error), status = field(error, "httpStatus");
  const kind = codes.some(code => TLS_CODES.has(code)) ? "tls" : [401,403].includes(status) ? "auth"
    : status === 429 ? "rate-limit" : status >= 500 ? "provider" : codes.some(code => TRANSIENT.has(code)) ? "network" : "unknown";
  return { kind, codes, httpStatus: Number.isInteger(status) ? status : null };
}

/** v3.200.0, operator TLS screenshot: trust errors must never suggest changing a valid API key. */
export function setupFailureGuidance(api, env = process.env) {
  const ru = resolveModelLanguage(env).language.startsWith("ru"), kind = api?.failure?.kind;
  const codes = api?.failure?.codes ?? [];
  if (kind === "tls" && codes.some(code => ["CERT_HAS_EXPIRED","CERT_NOT_YET_VALID"].includes(code))) return ru
    ? "Сертификат API ещё не действует или истёк. Проверьте системное время и срок сертификата; исправить сертификат должен владелец сервиса. Проверка ключа не завершена."
    : "The API certificate is expired or not yet valid. Check the system clock and certificate validity; the service owner must correct the certificate. The key check is incomplete.";
  if (kind === "tls" && codes.includes("ERR_TLS_CERT_ALTNAME_INVALID")) return ru
    ? "Имя в сертификате не совпадает с API URL. Проверьте адрес и сертификат сервера, сохраняя проверку TLS."
    : "The certificate hostname does not match the API URL. Check the endpoint and server certificate while keeping TLS verification enabled.";
  if (kind === "tls" && codes.some(code => code.startsWith("ERR_SSL_"))) return ru
    ? "Не удалось согласовать TLS с API. Проверьте HTTPS URL и поддерживаемую сервером версию TLS."
    : "The API TLS negotiation failed. Check the HTTPS endpoint and the server's supported TLS version.";
  if (kind === "tls") return ru
    ? "Node не доверяет TLS-сертификату API. Проверьте сертификат и доверенный CA. Если CA уже доверенный в Windows, настройте NODE_USE_SYSTEM_CA=1; иначе используйте доверенный PEM через NODE_EXTRA_CA_CERTS. Перезапустите IDE. Не отключайте проверку TLS; API-ключ ещё не проверен."
    : "Node does not trust the API TLS certificate. Check the certificate and trusted CA. If the CA is already trusted by Windows, configure NODE_USE_SYSTEM_CA=1; otherwise use a trusted PEM through NODE_EXTRA_CA_CERTS. Restart the IDE. Keep TLS verification enabled; the API key has not been checked.";
  if (kind === "auth") return ru ? "API отклонил авторизацию. Проверьте ключ и права для выбранного API URL." : "The API rejected authentication. Check the key and permissions for the selected API URL.";
  if (kind === "rate-limit") return ru ? "API ограничил частоту запросов. Подождите и повторите проверку." : "The API rate-limited requests. Wait before checking again.";
  if (kind === "provider") return ru ? "Ошибка сервера API. Повторите проверку после восстановления сервиса." : "The API server failed. Check again when the service recovers.";
  return ru ? "Проверьте API URL, сеть и журнал диагностики. Ответ авторизации не получен или не подтверждён." : "Check the API URL, network and diagnostic log. Authentication has not been confirmed.";
}

export async function probeSetupApi({ env = process.env, timeoutMs = 15_000, signal } = {}) {
  const key = getApiKey(env);
  const clean = value => {
    let text = String(value);
    if (key) text = text.split(key).join("***REDACTED***");
    return redactSecrets(text, env).slice(0, 500);
  };
  const failureDetail = error => {
    const message = clean(field(error, "message") || "API request failed").replace(/\b(?:https?|socks5h?):\/\/[^\s<>"']+/giu, "[endpoint]").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 300);
    const { codes } = transportInfo(error);
    return `${message}${codes.length ? ` (${codes.join(", ")})` : ""}${error.attempts > 1 ? ` [${error.attempts} attempts]` : ""}`.slice(0, 500);
  };
  if (!key) return { api: { checked: false, available: false, detail: "skipped (no API key)" }, balance: null };
  const base = getBaseUrl(env), duration = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(15_000, timeoutMs) : 15_000;
  const controller = new AbortController();
  const started = Date.now(), timer = setTimeout(() => controller.abort(new DOMException("Setup API check timed out", "TimeoutError")), duration);
  const cancel = () => controller.abort(new DOMException("Setup API check cancelled", "AbortError"));
  if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  async function get(route) {
    for (let attempt = 1; attempt <= 4; attempt++) {
      if (controller.signal.aborted) throw new SetupFailure(controller.signal.reason, attempt - 1);
      const local = new AbortController(), relay = () => local.abort(controller.signal.reason);
      controller.signal.addEventListener("abort", relay, { once: true });
      let attemptTimedOut = false;
      const attemptTimer = setTimeout(() => { attemptTimedOut = true; local.abort(new DOMException("API request timed out", "TimeoutError")); }, Math.min(5000, Math.max(1, duration - (Date.now() - started))));
      let failed, terminalStatus = null;
      try {
        const response = await fetch(`${base}/${route}`, {
          method: "GET", headers: { Authorization: `Bearer ${key}` }, signal: local.signal, redirect: "error"
        });
        if (!response.ok) terminalStatus = response.status;
        const chunks = []; let bytes = 0;
        for await (const chunk of response.body ?? []) {
          bytes += chunk.length;
          if (bytes > 64 * 1024) { local.abort(); throw terminal("API response exceeds 64 KiB"); }
          chunks.push(chunk);
        }
        const text = Buffer.concat(chunks).toString("utf8");
        if (!response.ok) throw terminal(`HTTP ${response.status}: ${clean(text)}`, response.status);
        let body; try { body = JSON.parse(text); } catch { throw terminal("Malformed API JSON response"); }
        return { body, attempts: attempt };
      } catch (error) { failed = terminalStatus !== null && !field(error, "setupTerminal") ? terminal(`HTTP ${terminalStatus}: ${failureDetail(error)}`, terminalStatus) : error; }
      finally { clearTimeout(attemptTimer); controller.signal.removeEventListener("abort", relay); }
      if (controller.signal.aborted) throw new SetupFailure(controller.signal.reason, attempt);
      if (attempt === 4 || field(failed, "setupTerminal") || !(attemptTimedOut || retryable(failed))) throw new SetupFailure(failed, attempt);
      try { await pause(100 * 2 ** (attempt - 1), undefined, { signal: controller.signal }); }
      catch { throw new SetupFailure(controller.signal.reason, attempt); }
    }
  }
  try {
    const { body: models, attempts } = await get("models");
    if (!models || !Array.isArray(models.data) || !models.data.every(m => m && typeof m.id === "string")) {
      throw new SetupFailure(terminal("Malformed API models response (expected data array)"), attempts);
    }
    const api = { checked: true, available: true, attempts, detail: `DeepSeek API reachable${attempts > 1 ? `; recovered after ${attempts} attempts` : ""}` };
    // v3.164.0 compatibility: unsupported balance is unknown, not a failure of a usable model endpoint.
    let balance;
    try {
      const { body } = await get("user/balance");
      balance = { available: typeof body?.is_available === "boolean" ? body.is_available : null,
        balances: Array.isArray(body?.balance_infos) ? body.balance_infos.map(b => ({
          currency: clean(String(b?.currency ?? "")).toUpperCase() || "?", total: Number(b?.total_balance), granted: Number(b?.granted_balance), toppedUp: Number(b?.topped_up_balance)
        })) : [], detail: "balance endpoint" };
    } catch (error) { balance = { available: null, balances: null, detail: failureDetail(error) }; }
    return { api, balance };
  } catch (error) {
    return { api: { checked: true, available: false, attempts: error.attempts ?? 0, detail: failureDetail(error), failure: failureType(error) }, balance: null };
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}
