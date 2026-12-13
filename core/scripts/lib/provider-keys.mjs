// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0 (PORT-6): opt-in credentials stay inside the transport. A rotation spends an existing retry,
// never creates one; explicit judge/reviewer credentials must not borrow the main provider's pool.
export function parseApiKeys(env = process.env) {
  const raw = env?.RECKON_API_KEYS;
  if (raw == null || raw === "") return [];
  let keys;
  try { keys = JSON.parse(raw); } catch { throw new Error("RECKON_API_KEYS must be a JSON array of nonempty strings"); }
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 16 ||
      keys.some(k => typeof k !== "string" || !k.trim() || k.length > 4096 || /[\r\n]/.test(k))) {
    throw new Error("RECKON_API_KEYS must contain 1–16 nonempty single-line credentials");
  }
  return [...new Set(keys.map(k => k.trim()))];
}

export function chatApiKeys(options, defaultBaseUrl, env = process.env) {
  if (options.apiKey != null) return [];
  if (options.baseUrl != null && options.baseUrl !== defaultBaseUrl) {
    if (parseApiKeys(env).length) throw new Error("An explicit API key is required for a different provider endpoint with RECKON_API_KEYS");
    return [];
  }
  return parseApiKeys(env);
}

export async function typedQuotaResponse(response) {
  if (response.status === 429) return true;
  if (response.status !== 402) return false;
  // A bounded structured code is evidence; prose mentioning quota is not. Cancel the clone reader on overflow.
  const clone = response.clone();
  const reader = clone.body?.getReader();
  if (!reader) return false;
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) { void reader.cancel().catch(() => {}); return false; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const c of chunks) { bytes.set(c, offset); offset += c.byteLength; }
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return ["insufficient_quota", "quota_exceeded", "insufficient_balance", "rate_limit_exceeded"].includes(parsed?.error?.code);
  } catch { return false; }
  finally { reader.releaseLock(); }
}
