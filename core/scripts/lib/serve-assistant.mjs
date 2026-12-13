// SPDX-License-Identifier: AGPL-3.0-or-later
// Read-only help assistant for the dashboard: prompt, retrieval, daily limits and usage file.
// The model is sent no tools; the service never acts on an answer.
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_MODEL, getApiKey, getBaseUrl, streamChatCompletion } from "./llm.mjs";
import { priceUsage } from "./cost.mjs";
import { helpFor, retrieveTopics, topicText } from "./serve-ui/help.js";

const CONTEXT_LIMIT = 24_000;
const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 4000;

export function assistantEnabled(env = process.env) {
  const raw = String(env.RECKON_SERVE_ASSISTANT ?? "on").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(raw);
}

export function assistantDailyLimit(env = process.env) {
  const n = Number.parseInt(String(env.RECKON_SERVE_ASSISTANT_DAILY ?? "50"), 10);
  return Number.isFinite(n) && n >= 0 ? n : 50;
}

function localDay(now) {
  const d = now instanceof Date ? now : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function emptyUsage(day) {
  return { day, questions: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
}

export function createAssistantUsage(serveDir, { now } = {}) {
  const file = path.join(serveDir, "assistant-usage.json");
  const clock = () => (typeof now === "function" ? now() : now instanceof Date ? now : new Date());
  const readFresh = () => {
    const day = localDay(clock());
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && raw.day === day) {
        return {
          day,
          questions: Number(raw.questions) || 0,
          inputTokens: Number(raw.inputTokens) || 0,
          outputTokens: Number(raw.outputTokens) || 0,
          costUsd: Number(raw.costUsd) || 0
        };
      }
    } catch {
      /* missing or unreadable */
    }
    return emptyUsage(day);
  };
  const writeAtomic = (data) => {
    const text = `${JSON.stringify(data)}\n`;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    try {
      fs.renameSync(tmp, file);
    } catch {
      fs.copyFileSync(tmp, file);
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    }
    try { fs.chmodSync(file, 0o600); } catch { /* not every OS honours modes */ }
  };
  return {
    read: readFresh,
    canAsk(limit) {
      const cur = readFresh();
      return cur.questions < limit;
    },
    record({ inputTokens, outputTokens, costUsd }) {
      const cur = readFresh();
      cur.questions += 1;
      cur.inputTokens += Number(inputTokens) || 0;
      cur.outputTokens += Number(outputTokens) || 0;
      if (Number.isFinite(costUsd) && costUsd != null) cur.costUsd += costUsd;
      writeAtomic(cur);
      return cur;
    }
  };
}

export function validateAssistantRequest(body) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid-body" };
  }
  const mode = body.mode;
  if (mode !== "intro" && mode !== "ask") return { ok: false, error: "invalid-mode" };
  const lang = body.lang === "ru" ? "ru" : body.lang === "en" ? "en" : null;
  if (!lang) return { ok: false, error: "invalid-lang" };
  const view = typeof body.view === "string" ? body.view : "";
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    return { ok: false, error: "invalid-messages" };
  }
  const cleaned = [];
  for (const m of messages) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) return { ok: false, error: "invalid-messages" };
    if (typeof m.content !== "string") return { ok: false, error: "invalid-messages" };
    if (m.content.length > MAX_MESSAGE_CHARS) return { ok: false, error: "invalid-messages" };
    cleaned.push({ role: m.role, content: m.content });
  }
  if (cleaned[cleaned.length - 1].role !== "user") return { ok: false, error: "invalid-messages" };
  return { ok: true, error: null, value: { mode, lang, view, messages: cleaned } };
}

function clip(text, budget) {
  const s = String(text ?? "");
  if (s.length <= budget) return s;
  return s.slice(0, Math.max(0, budget - 1)) + "…";
}

export function buildAssistantPrompt({ mode, lang, view, messages, topics, viewTopic, doctor }) {
  const list = topics ?? [];
  const map = list.map((t) => `-${" "} ${t.id}: ${t.title}`).join("\n");
  const retrieved = retrieveTopics(list, messages?.[messages.length - 1]?.content ?? "", 4);
  const parts = [];
  parts.push("Topic map:");
  parts.push(map);
  if (viewTopic) {
    parts.push(`Current page topic (${viewTopic.id}):`);
    parts.push(topicText(viewTopic));
  } else if (view) {
    parts.push(`Current view: ${view}`);
  }
  if (retrieved.length) {
    parts.push("Closest topics:");
    for (const t of retrieved) {
      parts.push(`[[${t.id}]] ${t.title}\n${topicText(t)}`);
    }
  }
  if (mode === "intro" && doctor?.checks) {
    parts.push("Quick self-check (title and status only):");
    parts.push(doctor.checks.map((c) => `${c.title}: ${c.status}`).join("\n"));
  }
  const context = clip(parts.join("\n\n"), CONTEXT_LIMIT);
  const language = lang === "ru" ? "Russian" : "English";
  const system = [
    "You are the help assistant of the Reckon dashboard.",
    "You are read-only: you can only explain, never act. For an action, name the page and the button; do not claim you performed it.",
    `Answer in ${language}. Ask one clarifying question when the request is ambiguous.`,
    "Cite topics as [[topic-id]] using only ids from the topic map. Never invent commands or settings that are not in the help.",
    "Never ask for, repeat or guess an API key, a token or a filesystem path outside an allowed workspace name already in the help.",
    "",
    context
  ].join("\n");
  return [{ role: "system", content: system }, ...(messages ?? [])];
}

function filterCitations(answer, topics) {
  const ids = new Set((topics ?? []).map((t) => t.id));
  const cited = [];
  const out = String(answer ?? "").replace(/\[\[([^\]]+)\]\]/g, (all, id) => {
    if (!ids.has(id)) return "";
    if (!cited.includes(id)) cited.push(id);
    return all;
  });
  return { answer: out, topics: cited };
}

export async function askAssistant({ body, env = process.env, serveDir, doctor, chat = streamChatCompletion }) {
  if (!assistantEnabled(env)) return { status: 404, json: { error: "assistant-off" } };
  const key = getApiKey(env);
  if (!key) return { status: 503, json: { error: "no-api-key" } };
  const parsed = validateAssistantRequest(body);
  if (!parsed.ok) return { status: 400, json: { error: parsed.error } };
  const limit = assistantDailyLimit(env);
  const usageStore = createAssistantUsage(serveDir);
  if (!usageStore.canAsk(limit)) return { status: 429, json: { error: "daily-limit", limit } };
  const { mode, lang, view, messages } = parsed.value;
  const pack = helpFor(lang);
  const viewTopic = pack.TOPICS.find((t) => t.id === view) ?? null;
  const prompt = buildAssistantPrompt({ mode, lang, view, messages, topics: pack.TOPICS, viewTopic, doctor });
  const model = DEFAULT_MODEL;
  const baseUrl = getBaseUrl(env);
  const apiKey = key;
  const chatOpts = { model, messages: prompt, thinking: { type: "disabled" }, maxTokens: 1500, apiKey, baseUrl };
  const result = await chat(chatOpts);
  const raw = result?.message?.content ?? "";
  const filtered = filterCitations(raw, pack.TOPICS);
  const rawUsage = result?.usage ?? {};
  const inputTokens = Number(rawUsage.prompt_tokens) || 0;
  const outputTokens = Number(rawUsage.completion_tokens) || 0;
  const priced = priceUsage(rawUsage, { model, env, baseUrl });
  const costUsd = priced.costUsd;
  const recorded = usageStore.record({ inputTokens, outputTokens, costUsd });
  return {
    status: 200,
    json: {
      answer: filtered.answer,
      topics: filtered.topics,
      usage: { inputTokens, outputTokens, costUsd: costUsd == null ? null : costUsd },
      remaining: Math.max(0, limit - recorded.questions)
    }
  };
}
