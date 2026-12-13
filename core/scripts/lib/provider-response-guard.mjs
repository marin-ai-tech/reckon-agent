// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.193.0 (ENG-10): attribution must follow the configured provider; a live repeating stream is not an idle timeout.

export function apiHttpError(url, status) {
  let authority = "configured endpoint";
  try { authority = new URL(url).host || authority; } catch { /* never echo an invalid, possibly secret URL */ }
  const causes = { 400: "bad request", 401: "unauthorized", 402: "insufficient balance", 403: "forbidden", 404: "not found", 429: "rate limit", 500: "server error", 502: "bad gateway", 503: "service unavailable", 504: "gateway timeout" };
  return `API error from ${authority}: HTTP ${status}${causes[status] ? ` (${causes[status]})` : ""}`;
}

// Preserve the useful HTTP400 parameter diagnosis without relaying an arbitrary body into logs/model context.
export function safeApiErrorDetail(body) {
  try {
    const error = JSON.parse(String(body)).error;
    const param = error?.param;
    // Classify a known compatibility failure; never copy provider-controlled text into the diagnostic.
    if (typeof error?.message === "string" && /\bthinking\b/i.test(error.message)
      && /\btool_choice\b/i.test(error.message) && /does not support|not supported|unsupported|incompatible/i.test(error.message)) {
      return "Thinking mode does not support this tool_choice";
    }
    return ["model", "messages", "thinking", "tool_choice", "tools", "temperature", "response_format", "max_tokens", "stream"].includes(param)
      ? `Rejected parameter: ${param}` : null;
  } catch { return null; }
}

export function explicitlyRequestedRepetition(text) {
  return /(?:\brepeat\b|(?<!\p{L})повтори(?:ть|те)?(?!\p{L})|(?<!\p{L})повторяй(?:те)?(?!\p{L}))[\s\S]{0,180}(?:\b(?:times|repetitions)\b|(?<!\p{L})раз(?:а|ов)?(?!\p{L}))/iu.test(String(text ?? ""));
}

/** Conservative prose-only suffix detector. Tool arguments and structured responses never enter this function. */
export function repeatedPassage(text) {
  const value = String(text ?? "");
  if (/^(?:```|[\[{<])/u.test(value.trimStart())) return null;
  if ((value.match(/(?:^|\n)[\t ]*```/g)?.length ?? 0) % 2 === 1) return null;
  const copies = 4, min = 80, max = Math.min(2048, Math.floor(value.length / copies));
  for (let period = min; period <= max; period += 1) {
    const sample = value.slice(-period);
    let matches = true;
    for (let i = 2; i <= copies; i += 1) {
      if (value.slice(-i * period, -(i - 1) * period) !== sample) { matches = false; break; }
    }
    if (!matches) continue;
    if ((sample.match(/\p{L}/gu)?.length ?? 0) < period * 0.35) continue;
    if ((sample.match(/[{};=<>]/g)?.length ?? 0) > period * 0.08) continue;
    if (new Set(sample.toLowerCase().match(/\p{L}{2,}/gu) ?? []).size < 10) continue;
    // A single provider chunk can contain more than four copies. Remove all consecutive duplicates, not just three.
    let actualCopies = copies;
    while (value.length >= (actualCopies + 1) * period && value.slice(-(actualCopies + 1) * period, -actualCopies * period) === sample) actualCopies++;
    return { detected: true, period, copies: actualCopies, content: value.slice(0, value.length - (actualCopies - 1) * period) };
  }
  return null;
}

// One recovery across the existing run scope, including gate/automatic child loops. A new explicit run gets a new scope.
const recoveryByBudget = new WeakMap();
export function repetitionRecoveryState(budget) {
  if (!budget || typeof budget !== "object") return { used: false };
  let state = recoveryByBudget.get(budget);
  if (!state) { state = { used: false }; recoveryByBudget.set(budget, state); }
  return state;
}
