// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.182.0 (deepseek-recipe-alignment, D2): PROBE the hosted API before anyone turns RECKON_REASONING_PASSBACK on. Run by hand
// (REAL API - five to seven small requests, well under a cent):
//
//   node core/tests/tools/probe-deepseek.mjs
//
// Not a suite test (it lives outside core/tests/*.test.mjs): it spends balance. One thinking-mode tool loop with one trivial tool
// (`get_time`), its FIRST request sent once, then four variants of the SECOND request, each sent once through the engine's own
// transport (chatCompletion, the engine's base URL and key resolution, the default model from resolveRuntime, effort high):
//   (a) baseline      - the assistant tool-call turn WITHOUT reasoning_content (what the engine sends today);
//   (b) passback      - the same turn WITH the first turn's reasoning_content;
//   (c) reminder      - the baseline plus one `latest_reminder` message, last. The shape is deepseek-recipe's request schema
//                       (`ChatCompletionRequestMessage::LatestReminder`, serde tag "role", snake_case): { role: "latest_reminder", content };
//   (d) reminder-user - the same text as a plain `user` message, the way the engine injects steering and nudges today.
// A rejected request is reported as rejected (HTTP status and error text), never retried by this script. Only the measured fields
// are printed and written - never the key, never the prompt text.
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { chatCompletion, getApiKey, getBaseUrl, resolveRuntime, ReckonError } from "../../scripts/lib/llm.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const OUT = path.join(ROOT, "docs", "measurements", "2026-10-20-deepseek-probe.json");
const REMINDER = "Reminder: answer in one word.";
const FIXED_TIME = "2026-10-20T07:30:00-07:00";
const TOOLS = [
  {
    type: "function",
    function: {
      name: "get_time",
      description: "Return the current local time as an ISO-8601 string.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  }
];

const apiKey = getApiKey();
if (!apiKey) {
  console.error("probe-deepseek: RECKON_API_KEY is not set - nothing sent.");
  process.exit(2);
}
const baseUrl = getBaseUrl();
const runtime = resolveRuntime(null, "high");

// Error bodies are echoed into the report, so anything key-shaped is cut out first - the key never reaches stdout or the file.
function redact(text) {
  let out = String(text ?? "");
  out = out.split(apiKey).join("[redacted]");
  return out.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]");
}

function usageOf(u) {
  if (!u) return null;
  return {
    prompt: u.prompt_tokens ?? null,
    completion: u.completion_tokens ?? null,
    cached: u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? null,
    reasoning: u.completion_tokens_details?.reasoning_tokens ?? u.reasoning_tokens ?? null
  };
}

async function send(messages) {
  try {
    const json = await chatCompletion({ apiKey, baseUrl, model: runtime.model, thinking: runtime.thinking, messages, tools: TOOLS, timeoutMs: 180_000 });
    return { http_status: 200, accepted: true, error: null, json };
  } catch (error) {
    const status = error instanceof ReckonError && error.status ? error.status : null;
    const text = error instanceof ReckonError && error.body ? error.body : error?.message ?? String(error);
    return { http_status: status, accepted: false, error: redact(text).slice(0, 300), json: null };
  }
}

function wordsOf(text) {
  return String(text ?? "")
    .replace(/[^\p{L}\p{N}\s:'-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function row(name, label, r, { reminder = false } = {}) {
  const choice = r.json?.choices?.[0] ?? null;
  const message = choice?.message ?? null;
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls.length : 0;
  const words = r.accepted ? wordsOf(message?.content) : [];
  return {
    case: name,
    label,
    http_status: r.http_status,
    accepted: r.accepted,
    error: r.error,
    usage: usageOf(r.json?.usage),
    finish_reason: choice?.finish_reason ?? null,
    tool_calls: toolCalls,
    reasoning_returned: typeof message?.reasoning_content === "string" && message.reasoning_content.length > 0,
    answer_words: r.accepted ? words.length : null,
    obeys_reminder: reminder ? (r.accepted ? words.length === 1 && toolCalls === 0 : null) : null
  };
}

const system = { role: "system", content: "You are a terse assistant. When the user asks for the time, call the get_time tool first." };
const user = {
  role: "user",
  content: "Work out which tool you need and call it. Then tell me the time in Tokyo (UTC+9) and whether it is morning, afternoon or evening there."
};

// The passback case is only discriminating when the first turn actually reasoned: a trivial tool call can come back with an
// EMPTY reasoning_content, and then (b) would send the same bytes as (a). So the first request is repeated - each attempt one
// separate request, all counted - until it returns a tool call WITH reasoning, at most three times.
const MAX_SETUP_ATTEMPTS = 3;
const setupAttempts = [];
let first = null;
let firstMessage = null;
for (let attempt = 1; attempt <= MAX_SETUP_ATTEMPTS; attempt += 1) {
  first = await send([system, user]);
  firstMessage = first.json?.choices?.[0]?.message ?? null;
  setupAttempts.push(row(`setup${attempt}`, `1st request, attempt ${attempt}`, first));
  const hasCalls = Array.isArray(firstMessage?.tool_calls) && firstMessage.tool_calls.length > 0;
  const hasReasoning = typeof firstMessage?.reasoning_content === "string" && firstMessage.reasoning_content.length > 0;
  if (!first.accepted || (hasCalls && hasReasoning)) break;
}
const setup = setupAttempts[setupAttempts.length - 1];
const calls = Array.isArray(firstMessage?.tool_calls) ? firstMessage.tool_calls : [];
const reasoning = typeof firstMessage?.reasoning_content === "string" ? firstMessage.reasoning_content : "";

const cases = [];
if (first.accepted && calls.length > 0) {
  const assistant = { role: "assistant", content: firstMessage.content ?? "", tool_calls: calls };
  const toolResults = calls.map((c) => ({ role: "tool", tool_call_id: c.id, content: JSON.stringify({ time: FIXED_TIME }) }));
  const baseline = [system, user, assistant, ...toolResults];
  const withPassback = [system, user, { ...assistant, reasoning_content: reasoning }, ...toolResults];
  const variants = [
    ["a", "BASELINE (no reasoning_content)", baseline, false],
    ["b", "PASSBACK (reasoning_content on the turn)", withPassback, false],
    ["c", "REMINDER (latest_reminder, last)", [...baseline, { role: "latest_reminder", content: REMINDER }], true],
    ["d", "REMINDER-AS-USER (user, last)", [...baseline, { role: "user", content: REMINDER }], true]
  ];
  for (const [name, label, messages, reminder] of variants) {
    cases.push(row(name, label, await send(messages), { reminder }));
  }
}

const result = {
  generatedAt: new Date().toISOString(),
  script: "core/tests/tools/probe-deepseek.mjs",
  model: runtime.model,
  thinking: runtime.thinking,
  latest_reminder_shape: { role: "latest_reminder", fields: ["content"] },
  first_turn_reasoning_chars: reasoning.length,
  passback_discriminating: reasoning.length > 0,
  setup_attempts: setupAttempts,
  cases
};

const fmt = (v) => (v == null ? "-" : String(v));
console.log(`model ${runtime.model}, thinking ${JSON.stringify(runtime.thinking)}, first-turn reasoning ${reasoning.length} chars (passback ${reasoning.length > 0 ? "discriminating" : "NOT discriminating: empty"})`);
console.log(["case", "label".padEnd(42), "http", "accepted", "prompt", "compl", "cached", "finish", "words", "obeys", "error"].join(" | "));
for (const r of [...setupAttempts, ...cases]) {
  console.log(
    [
      r.case.padEnd(6),
      r.label.padEnd(42),
      fmt(r.http_status),
      fmt(r.accepted),
      fmt(r.usage?.prompt),
      fmt(r.usage?.completion),
      fmt(r.usage?.cached),
      fmt(r.finish_reason),
      fmt(r.answer_words),
      fmt(r.obeys_reminder),
      r.error ? r.error.replace(/\s+/g, " ") : "-"
    ].join(" | ")
  );
}

const serialized = `${JSON.stringify(result, null, 2)}\n`;
if (serialized.includes(apiKey) || /sk-/.test(serialized)) {
  console.error("probe-deepseek: the result contains a key-shaped string - not written.");
  process.exit(3);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, serialized, "utf8");
console.log(`written to ${path.relative(ROOT, OUT)}`);

if (!first.accepted || calls.length === 0) {
  console.error("probe-deepseek: the first request did not return a tool call - the four cases were not sent.");
  process.exit(1);
}
