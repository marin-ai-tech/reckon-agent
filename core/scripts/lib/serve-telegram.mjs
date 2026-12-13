// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-telegram: the service tells the operator through a Telegram bot when a run is received, done, failed or
// waiting for an answer, and once a day when today's recorded spend reaches the pet's budget threshold. Ported from the
// IntelliJ port's TelegramText / TelegramSender / TelegramNotifier rules: off by default and no network traffic until
// it is turned on; a message carries a safe title, a status and a short summary and nothing else (never code, file
// contents, reports, prompts, questions or credentials); one message at a time from a queue of at most 16, a 10-second
// deadline for the whole exchange, redirects never followed; the bot token lives in `<serve dir>/telegram.json`
// (mode 0600), is never returned by the API and never written to a log.
import fs from "node:fs";
import path from "node:path";

export const TELEGRAM_FILE = "telegram.json";
export const API_BASE_ENV = "RECKON_TELEGRAM_API_BASE";
export const PRODUCTION_ORIGIN = "https://api.telegram.org";
export const EVENTS = ["received", "done", "failed", "waiting", "budget"];
export const MAX_TITLE = 80;
export const MAX_SUMMARY = 300;
export const MAX_MESSAGE = 4096;
export const MAX_QUEUE = 16;
export const TIMEOUT_MS = 10_000;
export const NO_SUMMARY = "(no summary; see the dashboard)";
export const TEST_MESSAGE = "Reckon: test message. Telegram notifications from the service work.";
const TOKEN_FORM = /^\d{5,}:[A-Za-z0-9_-]{20,}$/;
const CHAT_FORM = /^(?:-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;

export class TelegramError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ── the only texts a message may carry (TelegramText) ───────────────────────────────────────────────────────────
const FENCE = /(```|~~~)[\s\S]*?(?:\1|$)/g;
const INLINE_CODE = /`[^`]*`?/g;
const URL_RE = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi;
const SK = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{4,}/g;
const BEARER = /\bBearer\s+\S+/gi;
const BOT_TOKEN = /\b\d{5,}:[A-Za-z0-9_-]{20,}/g;
const ASSIGNED_SECRET = /\b[\w.-]*(?:key|token|secret|passw(?:or)?d|pwd|credential)[\w.-]*\s*[:=]\s*\S+/gi;
const LONG_RUN = /\b(?=[A-Za-z0-9+/_=-]{32,})[A-Za-z0-9+/_=-]*[0-9+/_=-][A-Za-z0-9+/_=-]*\b/g;
const CODE_LIKE = /[{};=<>$\\|]|\b(?:import|function|class|def|return|const|let|var|public|private|static)\b/;
const CODE_FORM = new RegExp([
  "[\\[\\]]",
  "\\b[A-Za-z_][\\w]*\\(",
  "\\b[A-Za-z_]\\w*\\.[A-Za-z_]\\w*\\s*\\(",
  "\\b[a-z_]\\w*\\.[a-z_]\\w*\\.[a-z_]\\w*\\b",
  "\\b[a-z]+[A-Z][A-Za-z0-9]*\\b",
  "\\b[A-Za-z]+_[A-Za-z0-9_]+\\b",
  "=>|->|::|&&|\\+\\+|--[a-z]|//|/\\*|\\*/",
  "\\b(?:async|await|protected|extends|implements|throws|null|nil|lambda|elif|fn|func|impl|struct|println|printf|typeof|instanceof|boolean|bool|int|void|nullptr|NaN|undefined)\\b",
  "^\\s*(?:#|\\$ |> |@|from\\s+\\S+\\s+import\\b|if\\s*\\(|for\\s*\\(|while\\s*\\(|try\\s*:|else\\s*:)",
  "\\b(?:sudo|npm|npx|pnpm|yarn|pip3?|git|curl|wget|rm|mkdir|chmod|chown|cd|ls|cat|echo|node|python3?|java|javac|gradle|gradlew|mvn|docker|kubectl|powershell|bash|sh|cmd)\\s+-{1,2}[A-Za-z]",
  "\\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE)\\b[^\\n]*\\b(?:FROM|INTO|SET|TABLE|WHERE|VALUES|INDEX)\\b",
  "\"[^\"\\n]*\"\\s*:",
  "^\\s*at\\s+[\\w$.]+",
  "Traceback \\(most recent call last\\)|\\bFile \"[^\"]*\", line \\d+",
  "\\b\\w*(?:Error|Exception|Panic)\\s*:",
  "\\b[\\w-]+\\.(?:java|kt|kts|py|js|mjs|cjs|ts|tsx|jsx|go|rs|cs|cpp|cc|c|h|hpp|rb|php|swift|scala|sh|ps1|sql|json|xml|yaml|yml|toml|gradle):\\d+",
  "\\n[ \\t]{2,}\\S"
].join("|"), "m");

/** The raw text with registered secrets, code, URLs and credentials removed (lines kept). */
export function strip(raw, secrets = []) {
  let s = String(raw ?? "");
  for (const secret of secrets ?? []) if (typeof secret === "string" && secret.length >= 4) s = s.split(secret).join(" ");
  s = s.replace(FENCE, " ").replace(INLINE_CODE, " ").replace(URL_RE, " ").replace(BEARER, " ").replace(SK, " ").replace(BOT_TOKEN, " ").replace(ASSIGNED_SECRET, " ").replace(LONG_RUN, " ").replace(/`/g, " ");
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, " ");
}
export const looksLikeCode = (kept) => Boolean(kept && kept.trim()) && (CODE_LIKE.test(kept.replace(/\r\n?/g, "\n")) || CODE_FORM.test(kept.replace(/\r\n?/g, "\n")));
const fold = (s) => s.replace(/\s+/g, " ").trim();
export function cut(s, max) {
  if (s.length <= max) return s;
  let end = Math.max(0, max - 3);
  if (end > 0 && /[\uD800-\uDBFF]/.test(s[end - 1])) end -= 1;
  return `${s.slice(0, end).trimEnd()}...`;
}
export const genericTitle = (kind) => (kind === "review" ? "Reckon review" : kind === "adversarial-review" ? "Reckon adversarial review" : "Reckon task");

/** The task's title as it may be sent: cleaned and bounded, or the generic title when anything looks like code. */
export function safeTitle(raw, kind, secrets) {
  if (secrets === null) return genericTitle(kind);
  const kept = strip(raw, secrets);
  const clean = fold(kept);
  return !clean || looksLikeCode(kept) ? genericTitle(kind) : cut(clean, MAX_TITLE);
}
/** The result line as it may be sent, or NO_SUMMARY. */
export function safeSummary(raw, secrets) {
  if (secrets === null) return NO_SUMMARY;
  const kept = strip(raw, secrets);
  const clean = fold(kept);
  return !clean || looksLikeCode(kept) ? NO_SUMMARY : cut(clean, MAX_SUMMARY);
}

const HEADLINE = { received: "Reckon: task received", done: "Reckon: done", failed: "Reckon: failed", waiting: "Reckon: waiting for your answer", budget: "Reckon: daily budget reached" };
/** The message text of one notification. `title`, `status` and `summary` must already be safe. */
export function messageText({ kind, title, status, summary }) {
  const lines = [HEADLINE[kind]];
  if (kind === "budget") lines.push(summary);
  else {
    lines.push(`Task: ${title}`);
    if (kind === "done" || kind === "failed") lines.push(`Status: ${status}`, `Summary: ${summary}`);
    else if (kind === "waiting") lines.push("Open the dashboard to answer.");
  }
  return cut(lines.join("\n"), MAX_MESSAGE);
}

// ── the settings ────────────────────────────────────────────────────────────────────────────────────────────────
const DEFAULT = Object.freeze({ enabled: false, token: "", chatId: "", events: Object.freeze(Object.fromEntries(EVENTS.map((e) => [e, true]))) });

function normalize(raw) {
  const v = raw && typeof raw === "object" ? raw : {};
  const events = {};
  for (const e of EVENTS) events[e] = v.events?.[e] !== false;
  return {
    enabled: v.enabled === true,
    token: typeof v.token === "string" && TOKEN_FORM.test(v.token) ? v.token : "",
    chatId: typeof v.chatId === "string" && CHAT_FORM.test(v.chatId) ? v.chatId : "",
    events
  };
}

export function readTelegram(serveDir) {
  try {
    const file = path.join(serveDir, TELEGRAM_FILE);
    if (fs.statSync(file).size > 8192) return normalize(DEFAULT);
    return normalize(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return normalize(DEFAULT);
  }
}

/** What the API shows: never the token, only whether one is set. */
export const publicTelegram = (cfg, status = {}) => ({ enabled: cfg.enabled, chatId: cfg.chatId, tokenSet: Boolean(cfg.token), events: { ...cfg.events }, lastSentAt: status.lastSentAt ?? null, lastError: status.lastError ?? null, dropped: status.dropped ?? 0 });

function checkChange(change) {
  if (!change || typeof change !== "object" || Array.isArray(change)) throw new TelegramError(400, "The body must be a JSON object");
  const extra = Object.keys(change).filter((k) => !["enabled", "token", "chatId", "events"].includes(k));
  if (extra.length) throw new TelegramError(400, `Unknown field: ${extra[0]}`);
  if (change.enabled !== undefined && typeof change.enabled !== "boolean") throw new TelegramError(400, "enabled is true or false");
  if (change.token !== undefined && (typeof change.token !== "string" || (change.token !== "" && !TOKEN_FORM.test(change.token.trim())))) throw new TelegramError(400, "The bot token looks like 123456789:AA... (from @BotFather)");
  if (change.chatId !== undefined && (typeof change.chatId !== "string" || (change.chatId !== "" && !CHAT_FORM.test(change.chatId.trim())))) throw new TelegramError(400, "The chat ID is a number (for example 123456789 or -1001234567890) or @channelname");
  if (change.events !== undefined) {
    if (!change.events || typeof change.events !== "object" || Array.isArray(change.events)) throw new TelegramError(400, "events is an object of true / false");
    for (const [k, v] of Object.entries(change.events)) {
      if (!EVENTS.includes(k)) throw new TelegramError(400, `Unknown event: ${k}`);
      if (typeof v !== "boolean") throw new TelegramError(400, `events.${k} is true or false`);
    }
  }
}

/** The settings with `change` applied (not saved). An omitted token keeps the stored one; "" clears it. */
export function applyChange(current, change) {
  checkChange(change);
  const next = { ...current, events: { ...current.events } };
  if (change.enabled !== undefined) next.enabled = change.enabled;
  if (change.token !== undefined) next.token = change.token.trim();
  if (change.chatId !== undefined) next.chatId = change.chatId.trim();
  if (change.events) Object.assign(next.events, change.events);
  return next;
}

export function writeTelegram(serveDir, cfg) {
  const file = path.join(serveDir, TELEGRAM_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(cfg)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows: the profile folder's ACL */ }
}

/** The Bot API origin: production, or (tests only) a loopback http URL or another https URL from RECKON_TELEGRAM_API_BASE. */
export function apiOrigin(env = process.env) {
  const set = String(env?.[API_BASE_ENV] ?? "").trim();
  if (!set) return PRODUCTION_ORIGIN;
  let u;
  try { u = new URL(set); } catch { return PRODUCTION_ORIGIN; }
  if (u.username || u.password) return PRODUCTION_ORIGIN;
  const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname);
  if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) return `${u.protocol}//${u.host}`;
  return PRODUCTION_ORIGIN;
}

/** One sendMessage within the deadline; resolves { ok, error } and never throws or carries the token in the error. */
export async function sendMessage({ token, chatId, text, env = process.env, fetchImpl = globalThis.fetch }) {
  const scrub = (s) => String(s ?? "").split(token).join("<token>").slice(0, 200);
  try {
    const r = await fetchImpl(`${apiOrigin(env)}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const body = await r.text().catch(() => "");
    let reply = null;
    try { reply = JSON.parse(body.slice(0, 64 * 1024)); } catch { reply = null; }
    if (r.ok && reply?.ok === true) return { ok: true };
    return { ok: false, error: scrub(reply?.description ? `Telegram said: ${reply.description}` : `HTTP ${r.status}`) };
  } catch (error) {
    return { ok: false, error: scrub(error?.name === "TimeoutError" ? "no answer within 10 s" : `cannot reach Telegram (${error?.cause?.code ?? error?.name ?? "error"})`) };
  }
}

/**
 * The notifier: a bounded queue sent one at a time. `scan` is called with the service's view (jobs, questions,
 * today's budget decision); the first scan only primes, so nothing that was already there is announced.
 */
export function createTelegramNotifier({ serveDir, env = process.env, fetchImpl = globalThis.fetch, secrets = () => [], now = () => Date.now() } = {}) {
  let cfg = readTelegram(serveDir);
  const status = { lastSentAt: null, lastError: null, dropped: 0 };
  const queue = [];
  let sending = false;
  let primed = false;
  const jobs = new Map();
  const asked = new Set();
  let budgetDay = null;

  const pump = async () => {
    if (sending) return;
    sending = true;
    try {
      while (queue.length) {
        const text = queue.shift();
        if (!cfg.enabled || !cfg.token || !cfg.chatId) { queue.length = 0; break; }
        const r = await sendMessage({ token: cfg.token, chatId: cfg.chatId, text, env, fetchImpl });
        if (r.ok) { status.lastSentAt = new Date(now()).toISOString(); status.lastError = null; } else status.lastError = r.error;
      }
    } finally {
      sending = false;
    }
  };
  const enqueue = (kind, text) => {
    if (!cfg.enabled || !cfg.token || !cfg.chatId || !cfg.events[kind]) return;
    if (queue.length >= MAX_QUEUE) { status.dropped += 1; return; }
    queue.push(text);
    pump();
  };

  return {
    config: () => publicTelegram(cfg, status),
    token: () => cfg.token,
    update(change) {
      cfg = applyChange(cfg, change);
      writeTelegram(serveDir, cfg);
      return publicTelegram(cfg, status);
    },
    /** A test message with the form's values (an omitted token uses the stored one); nothing is saved. */
    async test(change = {}) {
      const form = applyChange(cfg, change);
      if (!form.enabled) return { ok: false, message: "Turn on Telegram notifications first." };
      if (!form.token || !form.chatId) return { ok: false, message: "Set the bot token and the chat ID first." };
      const r = await sendMessage({ token: form.token, chatId: form.chatId, text: TEST_MESSAGE, env, fetchImpl });
      return r.ok ? { ok: true, message: "Test message sent." } : { ok: false, message: `The test message was not sent: ${r.error}` };
    },
    /**
     * One look at the service. `jobs`: [{ id, status, title, kind, notDone, outcome }]; `questions`: [{ jobId, questionId,
     * at, title }]; `budget`: { worried, text, day } or null.
     */
    scan({ jobs: list = [], questions = [], budget = null }) {
      const sec = secrets();
      const ended = (s) => ["completed", "failed", "cancelled"].includes(s);
      for (const j of list) {
        if (!j || typeof j.id !== "string") continue;
        const before = jobs.get(j.id);
        jobs.set(j.id, j.status);
        if (!primed) continue;
        const title = safeTitle(j.title, j.kind, sec);
        if (before === undefined && !ended(j.status)) enqueue("received", messageText({ kind: "received", title }));
        if (ended(j.status) && (before === undefined || !ended(before))) {
          const kind = j.status === "completed" && !j.notDone ? "done" : "failed";
          if (before === undefined) enqueue("received", messageText({ kind: "received", title }));
          enqueue(kind, messageText({ kind, title, status: j.status === "completed" && j.notDone ? "not done" : j.status, summary: safeSummary(j.outcome || j.notDone || "", sec) }));
        }
      }
      if (jobs.size > 4000) for (const k of [...jobs.keys()].slice(0, jobs.size - 4000)) jobs.delete(k);
      for (const q of questions) {
        const key = `${q.jobId}|${q.questionId ?? ""}|${q.at ?? ""}`;
        if (asked.has(key)) continue;
        asked.add(key);
        if (primed) enqueue("waiting", messageText({ kind: "waiting", title: safeTitle(q.title, "task", sec) }));
      }
      if (asked.size > 4000) for (const k of [...asked].slice(0, asked.size - 4000)) asked.delete(k);
      if (budget?.worried && budget.day !== budgetDay) {
        // A restart on a day the threshold was already reached says nothing; the next day says it once.
        if (primed) enqueue("budget", messageText({ kind: "budget", summary: budget.text }));
        budgetDay = budget.day;
      }
      primed = true;
    },
    /** For tests: resolves when the queue is empty and nothing is being sent. */
    async idle() {
      while (sending || queue.length) await new Promise((r) => setTimeout(r, 10));
    }
  };
}
