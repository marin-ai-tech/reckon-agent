// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE B (mined from qwen-code memory/secret-scanner.ts): a run can accidentally hardcode a real credential into
// a source file — or persist one into warm-start memory — leaking it. This is a high-confidence, gitleaks-style
// prefix scanner: only credential shapes with a DISTINCTIVE, low-false-positive prefix (a provider token format, a
// PEM private-key header) are matched, so ordinary code/config is never flagged. Advisory when a secret is
// net-added to a changed file (surfaced in the footer); used to REDACT secrets before they enter warm-start memory.
import { countByKind as countRuleMatches, withGlobalFlag } from "./regex-count.mjs";

// Each rule: a distinctive credential shape. Kept high-precision (prefix + a plausible body length) so a random
// `sk-...` in prose or a short placeholder does not trip. `g` so all occurrences are counted.
const SECRET_RULES = [
  { kind: "AWS access key id", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "AWS secret access key", re: /\baws_secret_access_key\s*[:=]\s*['"]?[A-Za-z0-9/+]{40}\b/gi },
  { kind: "Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{24,}/g },
  { kind: "OpenAI API key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { kind: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { kind: "GitLab PAT", re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { kind: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "Stripe secret key", re: /\bsk_live_[A-Za-z0-9]{24,}/g },
  { kind: "Twilio API key", re: /\bSK[0-9a-fA-F]{32}\b/g },
  { kind: "SendGrid API key", re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}/g },
  { kind: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/g }
];

// Count secret occurrences per KIND in a blob of text.
const countByKind = (text) => countRuleMatches(text, SECRET_RULES);

// Returns [{ kind, count }] for every secret KIND present in `text` (>= threshold occurrences), else [].
export function detectSecrets(text, threshold = 1) {
  const rows = [];
  for (const [kind, n] of countByKind(text)) if (n >= Math.max(1, threshold)) rows.push({ kind, count: n });
  return rows;
}

// Returns [{ kind, count }] for secret KINDs NET-ADDED to a file this run (a pre-existing secret is not re-flagged;
// `before == null` — a new file — counts all its secrets).
export function detectAddedSecrets(before, after) {
  const beforeC = before == null ? new Map() : countByKind(before);
  const afterC = countByKind(after);
  const rows = [];
  for (const [kind, aN] of afterC) {
    const added = aN - (beforeC.get(kind) ?? 0);
    if (added >= 1) rows.push({ kind, count: added });
  }
  return rows;
}

// True if the text contains any recognised secret — used to keep credentials OUT of warm-start memory.
export function containsSecret(text) {
  return detectSecrets(text).length > 0;
}

// FEEDBACK (Cursor-port operator v2.57 P2): a real API key read from a config file was quoted verbatim in the run's
// report. Replace every recognised credential with a redaction placeholder — the SAME high-precision rules as
// detectSecrets, so ordinary code/config is never touched. Applied where file content enters the model context
// (read_file) and to the returned/stored final message, so a real secret can't be seen, quoted, or persisted.
export function maskSecrets(text) {
  return maskSecretsCounted(text).text;
}

/**
 * Masking, plus HOW MANY values it replaced.
 *
 * FEEDBACK (field, Cline install): a repo-wide review saw `api_key = ***REDACTED***…` in the operator's
 * source and ranked it among real defects as a possible CRITICAL syntax error — "either a display artifact
 * or genuinely corrupted strings, needs checking". The env-secret layer already announces itself when it
 * fires (QA v3.97 §2); this SHAPE layer — the one that catches somebody else's hardcoded `sk-…`, i.e. every
 * case where the value is NOT in our environment — masked silently. Silently damaged source is
 * indistinguishable from the author's text, so the model spends a finding on the damage instead of
 * reporting the credential that is actually sitting there.
 */
export function maskSecretsCounted(text) {
  let s = String(text ?? "");
  if (!s) return { text: s, count: 0 };
  let count = 0;
  for (const { kind, re } of SECRET_RULES) {
    s = s.replace(withGlobalFlag(re), () => {
      count += 1;
      return `[REDACTED ${kind}]`;
    });
  }
  return { text: s, count };
}
