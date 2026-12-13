// SPDX-License-Identifier: AGPL-3.0-or-later
import process from "node:process";

// FEEDBACK (audit P2 — secret in command output): a command the agent runs can PRINT a secret the env sanitizer can't
// reach — `cat .env`, `cat ~/.aws/credentials`, a build tool echoing a loaded token. That stdout/stderr is fed back
// into the model context (and logs). Redact high-precision secret shapes before returning it. Precision over recall:
// only redact things that are almost certainly credentials, so ordinary output stays readable.

const REDACTED = "***REDACTED***";

// High-signal secret token shapes (provider-specific + common formats).
const SECRET_PATTERNS = [
  /\bsk-(?:or-|proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,        // OpenAI / DeepSeek / OpenRouter / Anthropic-style keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,                       // GitHub tokens (ghp_/gho_/ghu_/ghs_/ghr_)
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,                     // GitHub fine-grained PAT
  /\bAKIA[0-9A-Z]{16}\b/g,                                 // AWS access key id
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,                     // Slack tokens
  /\bAIza[0-9A-Za-z_-]{35}\b/g,                            // Google API key
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}\b/g, // JWT (header.payload.signature)
];

// Assignment forms: KEEP the name (so the model still sees WHAT leaked) but redact the VALUE.
// FEEDBACK (QA v3.97 §2 — the report's own headline retraction): this rule fired on IDENTIFIERS, not on
// secrets. `[A-Za-z0-9_]*TOKEN` case-insensitively matches `token`, `currentToken`, `startTagToken` — the
// central noun of every parser, lexer, auth library and OAuth client — the separator matched a TypeScript
// type-annotation colon, and the "value" matched the type name plus the following comma. Measured: 193
// corruptions across 6 files of parse5 (`_err(token: ***REDACTED*** code: ERR`), and 65 across the engine's
// own tree reading itself. It cost the benchmark a wrong headline (A3's 58.8% was corrupted source, not a
// size cliff) and cost a live run 100+ iterations of re-reading. The value must now LOOK like a secret —
// ≥16 chars, at least one letter AND one digit, no code punctuation — so `Token,` / `false;` /
// `getNextToken()` never match while an `sk-live-a1b2c3…` style key still does. Bias, stated: a short or
// all-letter password in an assignment now passes unredacted; the env-value pass above still catches THIS
// process's real secrets by exact value, and the shape patterns below catch provider keys anywhere.
// The separator stays on ONE line (`[\t ]`, not `\s`): the old `\s*` crossed newlines, so `…TOKEN)` at the
// end of one source line plus `= value` at the start of the next fused into a phantom assignment.
// v3.195.0 (full-run tripwire): digits in randomBytes(16) are outside the preceding source expression's value.
// Lookaheads must stop at the SAME delimiters as the consumed value, rather than borrowing its mixed alphabet.
const ASSIGN_RE = /\b([A-Za-z0-9_]*(?:API_?KEY|APIKEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?))\b([\t ]*[:=][\t ]*)(['"]?)((?=[^\s'",;(){}<>`]{0,64}\d)(?=[^\s'",;(){}<>`]{0,64}[A-Za-z])[^\s'",;(){}<>`]{16,})\3/gi;

// Authorization: Bearer <token>
// QA v3.100 §2 (the residual after the assignment fix): `Bearer authentication` lost its second word — any
// English word of 12+ letters after "bearer" read as a token, and B1's one documented sentence about the
// `/bearer` endpoint reached the model damaged. Same shape-check as the assignment rule: a bearer token
// carries a mixed alphabet (letter AND digit); an English word does not. The tester's 10/10 table pinned.
const BEARER_RE = /\b(Bearer\s+)((?=[A-Za-z0-9._-]{0,64}\d)(?=[A-Za-z0-9._-]{0,64}[A-Za-z])[A-Za-z0-9._-]{12,})/gi;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Actual secret VALUES from the current env (secret-named vars, long enough to be a real credential), longest first so
// a full value is redacted before any substring. High precision: only strings that ARE a real secret from THIS env.
export function collectEnvSecretValues(env = process.env) {
  const nameRe = /(?:^|_)(?:API_?KEY|APIKEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?)$/i;
  const vals = [];
  for (const [k, v] of Object.entries(env)) {
    // v3.194.0: redact EACH pool member, including short credentials, rather than only the JSON container.
    if (k.toUpperCase() === "RECKON_API_KEYS" && typeof v === "string") {
      if (v) vals.push(v);
      try { const keys = JSON.parse(v); if (Array.isArray(keys)) for (const key of keys) {
        if (typeof key === "string" && key.trim()) { vals.push(key.trim()); vals.push(JSON.stringify(key.trim()).slice(1,-1)); }
      } } catch { if (v) vals.push(v); }
    }
    if (typeof v !== "string" || v.length < 12) continue; // too short to be a meaningful secret / avoid false hits
    if (nameRe.test(k)) vals.push(v);
  }
  return vals.sort((a, b) => b.length - a.length);
}

export function redactSecrets(text, env = process.env) {
  return redactSecretsCounted(text, env).text;
}

// QA v3.97 §2: "say when it fires" — a silent redaction is indistinguishable from the author's own text, so
// the model either ports the corruption or burns budget re-reading. Callers that return file/command content
// to the model use the counted form and append a one-line notice when count > 0.
export function redactSecretsCounted(text, env = process.env) {
  if (!text || typeof text !== "string") return { text, count: 0 };
  let out = text;
  let count = 0;
  const counting = (replacer) => (...m) => {
    count += 1;
    return replacer(...m);
  };
  // 1) literal env secret values (the crown jewel: the plugin's own RECKON_API_KEY, and any other secret-named var)
  for (const val of collectEnvSecretValues(env)) {
    out = out.replace(new RegExp(escapeRegExp(val), "g"), counting(() => REDACTED));
  }
  // 2) assignment forms — keep the name, redact the value (only when the value LOOKS like a secret; see above)
  out = out.replace(ASSIGN_RE, counting((_m, name, sep) => `${name}${sep}${REDACTED}`));
  // 3) bearer tokens
  out = out.replace(BEARER_RE, counting((_m, prefix) => `${prefix}${REDACTED}`));
  // 4) known standalone token shapes
  for (const re of SECRET_PATTERNS) out = out.replace(re, counting(() => REDACTED));
  return { text: out, count };
}
