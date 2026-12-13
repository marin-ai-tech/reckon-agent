// SPDX-License-Identifier: AGPL-3.0-or-later
// The Reckon dashboard (serve-dashboard-tray, serve-help-center). Plain ES module, no build step, no third-party code.
// Every piece of data reaches the page through textContent / attributes, never as HTML.

import { t, lang, setLang } from "./i18n.js";
import { helpFor, HELP_FOR_VIEW, searchTopics, readingOrder, LANGS } from "./help.js";
import { agentPrompt } from "./agent-prompt.js";
import { createPet } from "./pet.js";
import { telegramCard } from "./telegram.js";
import { renderMarkdown, plainLine } from "./markdown.js";

const view = document.getElementById("view");
const notice = document.getElementById("notice");
const helpPanel = document.getElementById("help-panel");
let csrf = "";
let csrfHeader = "x-reckon-csrf";
let current = null; // { abort: AbortController } of the view on screen
let panelOpen = false;
let helpTab = "topics";
let currentViewName = "overview";

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────────
function actionHint(id) {
  return helpFor(lang()).ACTIONS[id]?.hint;
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  const action = attrs["data-action"];
  if (action) {
    const hint = actionHint(action);
    if (hint) {
      if (attrs.title === undefined) attrs = { ...attrs, title: hint };
      if (attrs["aria-description"] === undefined) attrs = { ...attrs, "aria-description": hint };
    }
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}
const svg = (tag, attrs = {}) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};
const base = (p) => String(p ?? "").split(/[\\/]/).filter(Boolean).at(-1) ?? "";
const when = (iso) => (iso ? new Date(iso).toLocaleString() : "—");
const ms = (n) => (Number.isFinite(n) ? (n >= 60_000 ? t("time.min", { n: (n / 60_000).toFixed(1) }) : t("time.sec", { n: (n / 1000).toFixed(1) })) : "—");
const stateLabel = (word) => {
  const key = `state.${word}`;
  const s = t(key);
  return s === key ? String(word ?? "") : s;
};

function toast(text) {
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (notice.hidden = true), 4000);
}

async function api(path, { method = "GET", body, signal } = {}) {
  const headers = {};
  if (method !== "GET") headers[csrfHeader] = csrf;
  if (body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin", signal });
  if (r.status === 401) {
    signedOut();
    throw new Error("signed out");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data;
}

/** Read an SSE endpoint with fetch (so the cookie is sent) and hand each data line to `onData`. */
async function stream(path, onData, signal) {
  const r = await fetch(path, { credentials: "same-origin", signal });
  if (!r.ok || !r.body) return;
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let i;
    while ((i = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      for (const line of block.split("\n")) if (line.startsWith("data: ")) onData(line.slice(6));
    }
  }
}

function signedOut() {
  view.replaceChildren(h("h1", {}, t("signedOut.title")), h("p", {}, t("signedOut.body"), h("code", {}, "reckon-companion serve open"), t("signedOut.or")));
}

const STATUS_CLASS = { queued: "queued", running: "running", completed: "completed", failed: "failed", cancelled: "cancelled" };
// serve-pet: the service's pet draws every small state picture; the job's state picks its mood.
const petUi = createPet({ api, h, t, toast });
const PET_MOOD = { idle: "idle", running: "working", queued: "thinking", waiting: "waiting", failed: "failed", completed: "done", cancelled: "cancelled" };
const pet = (kind, size = 20) => h("img", { class: "pet", src: petUi.icon(PET_MOOD[kind] ?? "idle", size * 2), alt: "", width: size, height: size });
const jobKind = (j) => (j.pendingQuestion ? "waiting" : j.status);
const stateCell = (j) => h("span", { class: `state ${j.pendingQuestion ? "waiting" : STATUS_CLASS[j.status] ?? ""}` }, j.pendingQuestion ? t("state.waitingForYou") : stateLabel(j.status));

function costText(cost) {
  if (!cost) return "—";
  if (cost.status === "known") return `$${cost.knownUsd.toFixed(4)}`;
  if (cost.status === "partial") return t("cost.partial", { known: cost.knownUsd.toFixed(4), n: cost.unpricedRuns ?? "?" });
  return t("cost.unknown");
}

function briefCard(b) {
  if (!b) return null;
  const checks = b.checks ?? [];
  return h("div", { class: "card wide", "aria-label": t("brief.task") },
    h("div", { class: "label" }, t("brief.task")),
    b.text ? h("p", { class: "brief" }, b.text) : h("p", { class: "muted" }, t("brief.empty")),
    b.truncated ? h("div", { class: "muted" }, t("brief.truncated")) : null,
    checks.length ? h("div", {}, h("div", { class: "label" }, checks.length === 1 ? t("brief.check") : t("brief.checks")), h("ul", { class: "checks" }, ...checks.map((c) => h("li", {}, c.name ? `${c.name}: ` : "", h("code", {}, c.command))))) : null,
    h("div", { class: "muted" }, [b.mode, b.skill, b.source === "a2a" ? t("brief.fromA2a") : null].filter(Boolean).join(" · ")));
}
function outcomeCard(o) {
  if (!o) return null;
  const facts = [
    o.gate ? `${o.gate.passed ? t("outcome.gateGreen") : t("outcome.gateRed")}${o.gate.command ? ` (${o.gate.command})` : ""}` : null,
    o.edits !== null && o.edits !== undefined ? (o.edits === 1 ? t("outcome.edits", { n: o.edits }) : t("outcome.editsMany", { n: o.edits })) : null,
    o.filesChanged === 1 ? t("outcome.filesChanged", { n: o.filesChanged }) : t("outcome.filesChangedMany", { n: o.filesChanged }),
    o.iterations ? t("outcome.iterations", { n: o.iterations }) : null,
    o.costUsdEst !== null && o.costUsdEst !== undefined ? `≈$${o.costUsdEst.toFixed(2)} est.` : t("cost.unpriced")
  ].filter(Boolean);
  const state = o.done === true ? "done" : o.done === false || o.status === "failed" ? "failed" : o.status;
  return h("div", { class: "card wide", "aria-label": t("outcome.result") },
    h("div", { class: "label" }, t("outcome.result")),
    h("div", { class: `headline state ${state}` }, o.headline),
    ...(o.reasons ?? []).map((r) => h("div", { class: "muted" }, r.code ? `${r.code}: ${r.text}` : r.text)),
    h("div", { class: "muted" }, facts.join(" · ")),
    o.changedFiles?.length ? h("details", {}, h("summary", {}, t("outcome.changedFiles", { n: o.filesChanged })), h("ul", { class: "files" }, ...o.changedFiles.map((f) => h("li", {}, h("code", {}, f))))) : null,
    o.report ? reportBlock(o) : null);
}

// v3.231.3: the report is Markdown; it is drawn formatted (never as HTML), with the text as written one click away.
function reportBlock(o) {
  const shown = h("div", { class: "md" }, ...renderMarkdown(h, o.report));
  const raw = h("pre", { class: "report", hidden: true }, o.report);
  const toggle = h("button", { type: "button", class: "link-button", "data-action": "outcome-report-raw", "aria-pressed": "false", onclick: () => {
    const toRaw = raw.hidden;
    raw.hidden = !toRaw;
    shown.hidden = toRaw;
    toggle.setAttribute("aria-pressed", String(toRaw));
    toggle.textContent = toRaw ? t("outcome.reportFormatted") : t("outcome.reportRaw");
  } }, t("outcome.reportRaw"));
  return h("details", { open: true }, h("summary", {}, t("outcome.report")), h("div", { class: "row md-tools" }, toggle), shown, raw, o.reportTruncated ? h("div", { class: "muted" }, t("outcome.reportRest")) : null);
}

function every(msInterval, fn, signal) {
  let timer = null;
  const tick = async () => {
    if (signal.aborted) return;
    try { await fn(); } catch (e) { if (!signal.aborted && e.message !== "signed out") toast(e.message); }
    if (!signal.aborted) timer = setTimeout(tick, msInterval);
  };
  signal.addEventListener("abort", () => clearTimeout(timer));
  tick();
}

function applyChrome() {
  document.documentElement.lang = lang();
  document.title = t("app.title");
  for (const a of document.querySelectorAll("nav a[data-i18n]")) a.textContent = t(a.getAttribute("data-i18n"));
  const en = document.getElementById("lang-en");
  const ru = document.getElementById("lang-ru");
  if (en) { en.setAttribute("aria-pressed", lang() === "en" ? "true" : "false"); en.setAttribute("aria-label", t("header.langEn")); }
  if (ru) { ru.setAttribute("aria-pressed", lang() === "ru" ? "true" : "false"); ru.setAttribute("aria-label", t("header.langRu")); }
  // The switch appears only when a second language has both its strings and its help topics.
  const langSwitch = document.querySelector(".lang-switch");
  if (langSwitch) langSwitch.style.display = LANGS.length > 1 ? "" : "none";
  const helpBtn = document.getElementById("header-help");
  if (helpBtn) helpBtn.setAttribute("aria-label", t("header.help"));
}

function switchLang(next) {
  setLang(next);
  applyChrome();
  if (panelOpen) renderPanel();
  route();
}

// ── header state ────────────────────────────────────────────────────────────────────────────────────────────────
async function refreshHeader() {
  const pill = document.getElementById("service-state");
  try {
    const [s, a] = await Promise.all([api("/api/status"), api("/api/attention")]);
    // The header's pet picture follows the floating pet (pet.js); the pill says the same in words.
    pill.textContent = s.paused ? t("state.paused") : a.questions.length ? t("header.nWaiting", { n: a.questions.length }) : s.queue.running ? t("header.nRunning", { n: s.queue.running }) : t("state.idle");
  } catch {
    pill.textContent = t("state.unreachable");
  }
}

function title(text, viewName, ...extra) {
  currentViewName = viewName || currentViewName;
  return h("h1", { class: "row" }, ...extra, text);
}

// ── views ───────────────────────────────────────────────────────────────────────────────────────────────────────
async function overview(signal) {
  currentViewName = "overview";
  const status = h("div", { class: "grid" });
  const attention = h("div");
  const nudge = h("div");
  view.replaceChildren(title(t("overview.title"), "overview"), nudge, status, h("h2", {}, t("overview.needsYou")), attention);
  api("/api/doctor?quick=1", { signal }).then((d) => {
    const fails = d.checks.filter((c) => c.status === "fail");
    if (!fails.length) return;
    const line = fails.length === 1 ? t("overview.toSetUpOne", { n: fails.length, list: fails.map((c) => c.title).join(", ") }) : t("overview.toSetUpMany", { n: fails.length, list: fails.map((c) => c.title).join(", ") });
    nudge.replaceChildren(h("div", { class: "card question" }, h("strong", {}, t("overview.getStarted")), h("p", {}, line), h("a", { href: "#/setup", "data-action": "overview-open-setup" }, t("overview.openSetup"))));
  }).catch(() => {});
  every(5000, async () => {
    const [s, a, m] = await Promise.all([api("/api/status", { signal }), api("/api/attention", { signal }), api("/api/metrics?days=1", { signal })]);
    const pause = h("button", { "data-action": "overview-pause", onclick: async () => { await api(s.paused ? "/api/resume" : "/api/pause", { method: "POST" }); toast(s.paused ? t("overview.resumed") : t("overview.pausedToast")); route(); } }, s.paused ? t("overview.resume") : t("overview.pause"));
    const tot = m.total;
    status.replaceChildren(
      h("div", { class: "card" }, h("div", { class: "label" }, t("overview.service")), h("div", { class: "value" }, s.paused ? t("state.Paused") : t("state.Running")), h("div", { class: "muted" }, t("overview.since", { version: s.version, port: s.port, when: when(s.startedAt) })), h("div", { class: "row" }, pause)),
      h("div", { class: "card" }, h("div", { class: "label" }, t("overview.queue")), h("div", { class: "value" }, t("overview.runningValue", { n: s.queue.running })), h("div", { class: "muted" }, t("overview.queueMeta", { n: s.queue.submitted, w: s.workspaces.length }))),
      h("div", { class: "card" }, h("div", { class: "label" }, t("overview.today")), h("div", { class: "value" }, t("overview.doneValue", { n: tot.verdicts.done })), h("div", { class: "muted" }, t("overview.todayMeta", { n: tot.verdicts.notDone, p: tot.verdicts.partial, c: tot.verdicts.cancelled }))),
      h("div", { class: "card" }, h("div", { class: "label" }, t("cost.today")),
        h("div", { class: "value" }, tot.runs === 0 ? "—" : tot.cost.status === "known" ? costText(tot.cost) : stateLabel(tot.cost.status)),
        h("div", { class: "muted" }, tot.runs === 0 ? t("cost.noRuns") : tot.cost.status === "known" ? t("cost.allPriced", { n: tot.runs }) : costText(tot.cost)))
    );
    const rows = [
      ...a.questions.map((q) => h("div", { class: "card question" }, h("div", { class: "row" }, pet("waiting"), h("a", { href: `#/jobs/${q.jobId}` }, q.title ?? q.jobId), h("span", { class: "muted" }, base(q.workspaceRoot))), q.brief ? h("div", { class: "muted" }, q.brief) : null, h("div", {}, q.question))),
      ...a.failures.map((f) => h("div", { class: "card" }, h("div", { class: "row" }, pet("failed"), h("a", { href: `#/jobs/${f.jobId}` }, f.title ?? f.jobId), h("span", { class: "muted" }, `${base(f.workspaceRoot)} · ${when(f.completedAt)}`)), f.brief ? h("div", { class: "muted" }, f.brief) : null, f.outcome ? h("div", {}, plainLine(f.outcome)) : f.notDone ? h("div", { class: "muted" }, f.notDone) : null))
    ];
    attention.replaceChildren(...(rows.length ? rows : [h("p", { class: "muted" }, t("overview.nothingWaiting"))]));
  }, signal);
}

async function jobs(signal) {
  currentViewName = "jobs";
  const filters = { workspace: "", status: "", origin: "" };
  const wsSelect = h("select", { "data-action": "jobs-filter-workspace", "aria-label": t("jobs.filterWorkspace"), onchange: (e) => { filters.workspace = e.target.value; render(); } }, h("option", { value: "" }, t("jobs.allWorkspaces")));
  const stSelect = h("select", { "data-action": "jobs-filter-status", "aria-label": t("jobs.filterState"), onchange: (e) => { filters.status = e.target.value; render(); } }, ...["", "running", "queued", "completed", "failed", "cancelled"].map((v) => h("option", { value: v }, v ? stateLabel(v) : t("jobs.anyState"))));
  const orSelect = h("select", { "data-action": "jobs-filter-origin", "aria-label": t("jobs.filterOrigin"), onchange: (e) => { filters.origin = e.target.value; render(); } }, ...["", "a2a", "local"].map((v) => h("option", { value: v }, v || t("jobs.anyOrigin"))));
  const body = h("tbody");
  let rows = [];
  view.replaceChildren(title(t("jobs.title"), "jobs"), h("div", { class: "row" }, wsSelect, stSelect, orSelect), h("p"), h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, ""), h("th", {}, t("jobs.colJob")), h("th", {}, t("jobs.colState")), h("th", { class: "hide-narrow" }, t("jobs.colOrigin")), h("th", { class: "hide-narrow" }, t("jobs.colWorkspace")), h("th", { class: "hide-narrow" }, t("jobs.colTime")))), body));
  const render = () => {
    const shown = rows.filter((j) => (!filters.workspace || j.workspaceRoot === filters.workspace) && (!filters.status || j.status === filters.status) && (!filters.origin || j.origin === filters.origin));
    body.replaceChildren(...shown.map((j) => h("tr", { class: "link", onclick: () => (location.hash = `#/jobs/${j.id}`) }, h("td", {}, pet(jobKind(j))), h("td", {}, h("div", {}, j.title ?? j.id), j.brief?.text ? h("div", { class: "brief-line" }, j.brief.text) : null, j.outcome ? h("div", { class: "muted" }, plainLine(j.outcome.headline)) : null, h("div", { class: "muted" }, j.id)), h("td", {}, stateCell(j), h("div", { class: "muted" }, j.phase ?? "")), h("td", { class: "hide-narrow" }, j.client ? `${j.origin} · ${j.client}` : j.origin), h("td", { class: "hide-narrow" }, base(j.workspaceRoot)), h("td", { class: "hide-narrow" }, j.duration ?? j.elapsed ?? ""))));
    if (!shown.length) body.replaceChildren(h("tr", {}, h("td", { colspan: 6, class: "muted" }, t("jobs.noMatch"))));
  };
  const load = async () => {
    rows = (await api("/api/jobs?limit=200", { signal })).jobs;
    const known = new Set([...wsSelect.options].map((o) => o.value));
    for (const root of new Set(rows.map((j) => j.workspaceRoot).filter(Boolean))) if (!known.has(root)) wsSelect.append(h("option", { value: root }, base(root)));
    render();
  };
  window.addEventListener("focus", load, { signal });
  every(5000, load, signal);
}

async function jobDetail(id, signal) {
  currentViewName = "job";
  const head = h("div");
  const actions = h("div");
  const logPre = h("pre", { class: "log", "aria-label": t("job.logLabel") });
  const timeline = h("ol", { class: "timeline", "aria-label": t("job.eventsLabel") });
  view.replaceChildren(h("p", {}, h("a", { href: "#/jobs", "data-action": "job-back" }, t("job.back"))), head, actions, h("h2", {}, t("job.log")), logPre, h("h2", {}, t("job.events")), timeline);
  let lastStatus = null;
  const load = async () => {
    const j = await api(`/api/jobs/${encodeURIComponent(id)}`, { signal });
    const verdict = j.verdict;
    head.replaceChildren(
      title(j.title ?? j.id, "job", pet(jobKind(j), 32)),
      h("div", { class: "grid" },
        h("div", { class: "card" }, h("div", { class: "label" }, t("job.state")), h("div", { class: "value" }, stateCell(j)), h("div", { class: "muted" }, j.phase ?? "")),
        h("div", { class: "card" }, h("div", { class: "label" }, t("job.where")), h("div", {}, base(j.workspaceRoot)), h("div", { class: "muted" }, `${j.origin}${j.taskId ? ` · ${j.taskId}` : ""}`)),
        h("div", { class: "card" }, h("div", { class: "label" }, t("job.time")), h("div", {}, j.duration ?? j.elapsed ?? "—"), h("div", { class: "muted" }, t("job.started", { when: when(j.startedAt) }))),
        verdict ? h("div", { class: "card" }, h("div", { class: "label" }, t("job.verdict")), h("div", { class: `value state ${verdict.done ? "done" : "failed"}` }, verdict.done ? "DONE" : "NOT DONE"), ...(verdict.reasons ?? []).map((r) => h("div", { class: "muted" }, `${r.code}: ${r.text}`))) : null
      ),
      briefCard(j.brief),
      outcomeCard(j.outcome)
    );
    const running = j.status === "running" || j.status === "queued";
    if (j.status !== lastStatus || j.pendingQuestion) {
      lastStatus = j.status;
      const parts = [];
      if (running && j.allowed) {
        if (j.pendingQuestion) {
          const q = j.pendingQuestion;
          const answer = h("textarea", { "data-action": "job-answer-text", "aria-label": t("job.answerLabel"), placeholder: q.suggested ? t("job.suggested", { text: q.suggested }) : t("job.answerPlaceholder") });
          const send = async (text) => { if (!text.trim()) return; await api(`/api/jobs/${encodeURIComponent(id)}/steer`, { method: "POST", body: { text } }); toast(t("job.answerSent")); };
          parts.push(h("div", { class: "card question" }, h("div", { class: "label" }, t("job.theRunAsks")), h("p", {}, q.question), h("div", { class: "row" }, ...(q.options ?? []).map((o) => h("button", { "data-action": "job-answer-option", onclick: () => send(o) }, o))), answer, h("div", { class: "row" }, h("button", { class: "primary", "data-action": "job-answer-send", onclick: () => send(answer.value) }, t("job.answer")))));
        } else {
          const steer = h("textarea", { "data-action": "job-steer-text", "aria-label": t("job.steerLabel"), placeholder: t("job.steerPlaceholder") });
          parts.push(h("div", { class: "card" }, h("div", { class: "label" }, t("job.steer")), steer, h("div", { class: "row" }, h("button", { "data-action": "job-steer-send", onclick: async () => { if (!steer.value.trim()) return; await api(`/api/jobs/${encodeURIComponent(id)}/steer`, { method: "POST", body: { text: steer.value } }); steer.value = ""; toast(t("job.steerQueued")); } }, t("job.send")))));
        }
        parts.push(h("p", {}, h("button", { class: "danger", "data-action": "job-cancel", onclick: async () => { if (!confirm(t("job.cancelConfirm"))) return; await api(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }); toast(t("job.cancelled")); load(); } }, t("job.cancel"))));
      } else if (running) {
        parts.push(h("p", { class: "muted" }, t("job.notAllowed")));
      }
      if (!j.pendingQuestion || !actions.querySelector("textarea:focus")) actions.replaceChildren(...parts);
    }
    return running;
  };
  let from = 0;
  const followLog = async () => {
    for (;;) {
      const slice = await api(`/api/jobs/${encodeURIComponent(id)}/log?from=${from}`, { signal });
      if (slice.text) {
        const atEnd = logPre.scrollTop + logPre.clientHeight >= logPre.scrollHeight - 8;
        logPre.append(slice.text);
        if (atEnd) logPre.scrollTop = logPre.scrollHeight;
      }
      if (slice.next === from) break;
      from = slice.next;
    }
  };
  every(2000, async () => { const running = await load(); await followLog(); return running; }, signal);
  stream(`/api/jobs/${encodeURIComponent(id)}/events`, (line) => {
    let e;
    try { e = JSON.parse(line); } catch { return; }
    const text = e.type === "phase" ? e.phase : e.type === "tool.call" ? e.title ?? e.name : e.type === "gate.step" ? `${e.name ?? "gate"}: ${e.status ?? ""}` : e.type === "notice" ? e.text : e.type === "question" ? e.question : e.type === "run.finished" ? `${e.status}${e.verdict ? ` — ${e.verdict.done ? "DONE" : "NOT DONE"}` : ""}` : "";
    timeline.append(h("li", {}, h("span", { class: "t" }, e.at ? new Date(e.at).toLocaleTimeString() : ""), h("strong", {}, e.type), h("span", { class: "muted" }, String(text ?? "").slice(0, 200))));
  }, signal).catch(() => {});
}

async function sessions(signal) {
  currentViewName = "sessions";
  const s = await api("/api/sessions", { signal });
  const contexts = s.contexts.map((c) => h("div", { class: "card" }, h("div", { class: "row" }, h("strong", {}, c.contextId), h("span", { class: "muted" }, t("sessions.nTasks", { n: c.tasks.length, when: when(c.updatedAt) }))), h("ul", {}, ...c.tasks.map((task) => h("li", {}, task.jobId ? h("a", { href: `#/jobs/${task.jobId}` }, task.taskId) : task.taskId, ` · ${task.skill} · `, h("span", { class: "state" }, task.state.replace("TASK_STATE_", "").toLowerCase()), ` · ${base(task.workspaceRoot)}`)))));
  const threads = s.threads.map((th) => h("div", { class: "card" }, h("div", { class: "row" }, h("strong", {}, th.threadId), h("span", { class: "muted" }, t("sessions.nRuns", { ws: base(th.workspaceRoot), n: th.jobs.length }))), h("ul", {}, ...th.jobs.map((j) => h("li", {}, h("a", { href: `#/jobs/${j.id}` }, j.title ?? j.id), " · ", h("span", { class: `state ${STATUS_CLASS[j.status] ?? ""}` }, stateLabel(j.status)), ` · ${j.origin}`)))));
  view.replaceChildren(
    title(t("sessions.title"), "sessions"),
    h("h2", {}, t("sessions.a2aContexts")), ...(contexts.length ? contexts : [h("p", { class: "muted" }, t("sessions.noA2a"))]),
    h("h2", {}, t("sessions.threads")), ...(threads.length ? threads : [h("p", { class: "muted" }, t("sessions.noThreads"))])
  );
}

const VERDICT_KEYS = ["done", "notDone", "partial", "cancelled", "running"];
function verdictBar(verdicts) {
  const total = VERDICT_KEYS.reduce((n, k) => n + verdicts[k], 0);
  const chart = svg("svg", { class: "chart", viewBox: "0 0 300 18", role: "img", "aria-label": VERDICT_KEYS.map((k) => `${stateLabel(k)} ${verdicts[k]}`).join(", ") });
  chart.append(svg("rect", { class: "f-track", x: 0, y: 2, width: 300, height: 14, rx: 3 }));
  let x = 0;
  for (const k of VERDICT_KEYS) {
    if (!total || !verdicts[k]) continue;
    const w = (verdicts[k] / total) * 300;
    chart.append(svg("rect", { class: `f-${k}`, x, y: 2, width: w, height: 14 }));
    x += w;
  }
  return chart;
}

async function metrics(signal, days = 7) {
  currentViewName = "metrics";
  const m = await api(`/api/metrics?days=${days}`, { signal });
  const toggle = h("div", { class: "row" }, ...[7, 30].map((d) => h("button", { class: d === days ? "primary" : "", "data-action": "metrics-days", onclick: () => metrics(signal, d) }, t("metrics.days", { n: d }))));
  const legend = h("div", { class: "legend" }, ...VERDICT_KEYS.map((k) => h("span", { class: `k-${k}` }, stateLabel(k))));
  const cards = [{ workspaceRoot: t("metrics.allWorkspaces"), ...m.total, allowed: true, total: true }, ...m.workspaces].map((w) => h("div", { class: "card" },
    h("div", { class: "row" }, h("strong", {}, w.total ? w.workspaceRoot : base(w.workspaceRoot)), w.total || w.allowed ? null : h("span", { class: "muted" }, t("metrics.notAllowed"))),
    verdictBar(w.verdicts),
    h("div", { class: "muted" }, t("metrics.runsLine", { n: w.runs, detail: VERDICT_KEYS.map((k) => `${w.verdicts[k]} ${stateLabel(k)}`).join(" · ") })),
    w.total ? null : h("div", { class: "muted" }, t("metrics.tokensLine", { tokens: w.tokens ?? t("cost.unknown"), cache: w.cacheHitRatio === null ? t("cost.unknown") : `${Math.round(w.cacheHitRatio * 100)}%`, median: ms(w.medianRunMs) })),
    h("div", {}, t("cost.estimate", { value: costText(w.cost) }))
  ));
  view.replaceChildren(title(t("metrics.title", { n: days }), "metrics"), toggle, h("p"), legend, h("p"), h("div", { class: "grid" }, ...cards));
}

const STATUS_WORD = { pass: "ok", warn: "warn", fail: "fail", skipped: "skipped" };
function checkRow(c) {
  return h("li", { class: `check ${c.status}` },
    h("span", { class: `badge ${c.status}` }, t(`state.${STATUS_WORD[c.status] ?? c.status}`)),
    h("div", {}, h("strong", {}, c.title), h("div", { class: "muted" }, c.detail ?? ""), c.fix && c.status !== "pass" ? h("div", { class: "fix" }, t("health.fix", { text: String(c.fix).split(String.fromCharCode(96)).join("") })) : null));
}

async function health(signal) {
  currentViewName = "health";
  const summary = h("p", { class: "muted" }, t("health.checking"));
  const list = h("ul", { class: "checks-list" });
  const run = async (full) => {
    summary.textContent = full ? t("health.checkingFull") : t("health.checking");
    const r = await api(`/api/doctor${full ? "" : "?quick=1"}`, { signal });
    summary.textContent = t("health.summary", { status: r.ok ? t("health.ready") : t("health.needsAttention"), pass: r.counts.pass, warn: r.counts.warn, fail: r.counts.fail, skipped: r.counts.skipped, when: when(r.at) });
    summary.className = r.ok ? "state done" : "state failed";
    list.replaceChildren(...r.checks.map(checkRow));
  };
  view.replaceChildren(
    title(t("health.title"), "health"),
    h("p", { class: "muted" }, t("health.blurb")),
    h("div", { class: "row" }, h("button", { "data-action": "health-quick", onclick: () => run(false).catch((e) => toast(e.message)) }, t("health.quick")), h("button", { class: "primary", "data-action": "health-full", onclick: () => run(true).catch((e) => toast(e.message)) }, t("health.full"))),
    summary, list);
  await run(false);
}

async function setup(signal) {
  currentViewName = "setup";
  const steps = h("div");
  view.replaceChildren(title(t("setup.title"), "setup"), h("p", { class: "muted" }, t("setup.blurb")), steps);
  const render = async () => {
    const [doctor, ws] = await Promise.all([api("/api/doctor?quick=1", { signal }), api("/api/workspaces", { signal })]);
    const failing = doctor.checks.filter((c) => c.status === "fail");
    const key = doctor.checks.find((c) => c.id === "api-key");
    const autostart = doctor.checks.find((c) => c.id === "autostart");
    const step = (n, name, done, ...body) => h("section", { class: "card step" }, h("div", { class: "row" }, h("span", { class: `badge ${done ? "pass" : "todo"}` }, done ? t("setup.done") : t("setup.todo")), h("strong", {}, `${n}. ${name}`)), ...body);

    const one = step(1, t("setup.step.selfcheck"), failing.length === 0,
      failing.length ? h("ul", { class: "checks-list" }, ...failing.map(checkRow)) : h("p", { class: "muted" }, t("setup.nothingFails")),
      key && key.status !== "pass" ? h("p", {}, t("setup.apiKey"), h("code", {}, key.fix ?? "")) : null,
      h("div", { class: "row" }, h("a", { href: "#/health", "data-action": "setup-open-health" }, t("setup.openHealth")), h("button", { "data-action": "setup-check-again", onclick: () => render().catch((e) => toast(e.message)) }, t("setup.checkAgain"))));

    const input = h("input", { type: "text", "data-action": "setup-workspace-path", placeholder: t("setup.wsPlaceholder"), "aria-label": t("setup.wsPath"), size: 48 });
    const add = async () => {
      if (!input.value.trim()) return;
      const r = await api("/api/workspaces", { method: "POST", body: { path: input.value.trim() } });
      toast(r.added ? t("setup.added", { name: base(r.root) }) : `${base(r.root)}: ${r.reason}`);
      render();
    };
    const two = step(2, t("setup.step.workspaces"), ws.workspaces.length > 0,
      h("p", { class: "muted" }, t("setup.wsBlurb")),
      ws.workspaces.length ? h("ul", { class: "ws" }, ...ws.workspaces.map((w) => h("li", {}, h("code", {}, w.root), " ",
        w.source === "added"
          ? h("button", { "data-action": "setup-workspace-remove", onclick: async () => { await api("/api/workspaces/remove", { method: "POST", body: { path: w.root } }); toast(t("setup.removed", { name: base(w.root) })); render(); } }, t("setup.remove"))
          : h("span", { class: "muted" }, t("setup.wsFromFixed"))))) : h("p", {}, t("setup.wsNone")),
      ...ws.missing.map((m) => h("p", { class: "state failed" }, t("setup.wsMissing", { path: m }))),
      h("div", { class: "row" }, input, h("button", { class: "primary", "data-action": "setup-workspace-add", onclick: () => add().catch((e) => toast(e.message)) }, t("setup.add"))));

    const on = autostart?.status === "pass";
    const toggle = async (action) => {
      const r = await api("/api/autostart", { method: "POST", body: { action } });
      toast(r.ok ? (action === "enable" ? t("setup.autostartToastOn") : t("setup.autostartToastOff")) : t("setup.autostartFail", { action }));
      render();
    };
    const three = step(3, t("setup.step.autostart"), on,
      h("p", { class: "muted" }, on ? t("setup.autostartOn") : t("setup.autostartOff")),
      h("div", { class: "row" }, on ? h("button", { "data-action": "setup-autostart-off", onclick: () => toggle("disable").catch((e) => toast(e.message)) }, t("setup.turnOff")) : h("button", { class: "primary", "data-action": "setup-autostart-on", disabled: ws.workspaces.length === 0, onclick: () => toggle("enable").catch((e) => toast(e.message)) }, t("setup.turnOn"))));

    const pick = h("select", { "data-action": "setup-trial-workspace", "aria-label": t("setup.trialPick") }, ...ws.workspaces.map((w) => h("option", { value: w.root }, base(w.root))));
    const four = step(4, t("setup.step.trial"), false,
      h("p", { class: "muted" }, t("setup.trialBlurb")),
      ws.workspaces.length && key?.status === "pass"
        ? h("div", { class: "row" }, pick, h("button", { "data-action": "setup-trial-start", onclick: async () => { const r = await api("/api/trial", { method: "POST", body: { workspace: pick.value } }); toast(t("setup.trialStarted", { state: r.state.replace("TASK_STATE_", "").toLowerCase() })); location.hash = "#/jobs"; } }, t("setup.trialStart")))
        : h("p", {}, t("setup.trialNeed")));
    steps.replaceChildren(one, two, three, four, telegramCard({ api, h, t, toast }), h("p", { class: "muted" }, t("setup.petLead"), h("a", { href: "#/pet", "data-action": "setup-open-pet" }, t("setup.petLink"))));
  };
  await render();
}

const snippet = (label, text) => h("div", { class: "snippet" }, h("div", { class: "row" }, h("strong", {}, label), h("button", { "data-action": "agents-copy", onclick: () => navigator.clipboard?.writeText(text).then(() => toast(t("agents.copied")), () => toast(t("agents.copyFailed"))) }, t("agents.copy"))), h("pre", { class: "report" }, text));

async function agents(signal, anchor = null) {
  currentViewName = "agents";
  const status = await api("/api/status", { signal });
  const addrs = [`127.0.0.1:${status.port}`, ...(status.bind ?? []).map((ip) => (ip.includes(":") ? `[${ip}]:${status.port}` : `${ip}:${status.port}`))];
  const list = h("tbody");
  const fresh = h("div");
  const name = h("input", { type: "text", "data-action": "agents-client-name", placeholder: t("agents.clientPlaceholder"), "aria-label": t("agents.clientName"), size: 28 });
  const load = async () => {
    const { clients } = await api("/api/clients", { signal });
    list.replaceChildren(...(clients.length ? clients.map((c) => h("tr", {},
      h("td", {}, c.name, h("div", { class: "muted" }, c.id)),
      h("td", {}, h("span", { class: `state ${c.active ? "done" : "cancelled"}` }, c.active ? t("state.active") : t("state.revoked"))),
      h("td", { class: "hide-narrow" }, when(c.createdAt)),
      h("td", { class: "hide-narrow" }, c.lastUsedAt ? when(c.lastUsedAt) : t("agents.never")),
      h("td", {}, c.active ? h("button", { class: "danger", "data-action": "agents-revoke", onclick: async () => { if (!confirm(t("agents.revokeConfirm", { name: c.name }))) return; await api(`/api/clients/${encodeURIComponent(c.id)}/revoke`, { method: "POST" }); toast(t("agents.revoked", { name: c.name })); load(); } }, t("agents.revoke")) : ""))) : [h("tr", {}, h("td", { colspan: 5, class: "muted" }, t("agents.noClients")))]));
  };
  const card = `${location.protocol}//${addrs[0]}/.well-known/agent-card.json`;
  const a2a = `${location.protocol}//${addrs[0]}/a2a/v1`;
  // The prompt that connects another agent: with <token> until a token is created here, then with that token.
  const promptBox = h("div");
  const paintPrompt = (token) => promptBox.replaceChildren(
    h("p", { class: "muted" }, token ? t("agents.promptFilled") : t("agents.promptBlurb")),
    snippet(t("agents.promptLabel"), agentPrompt(lang(), { card, a2a, token, workspaces: status.workspaces ?? [] })));
  paintPrompt(null);
  const create = async () => {
    const r = await api("/api/clients", { method: "POST", body: { name: name.value.trim() } });
    name.value = "";
    fresh.replaceChildren(h("div", { class: "card question" },
      h("strong", {}, t("agents.tokenFor", { name: r.client.name })),
      h("p", {}, t("agents.tokenOnce")),
      snippet(t("agents.token"), r.token)));
    paintPrompt(r.token);
    load();
  };
  const body = '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{"messageId":"m1","role":"ROLE_USER","parts":[{"text":"Fix the failing test"}],"metadata":{"reckon":{"until":"npm test"}}}}}';
  view.replaceChildren(
    title(t("agents.title"), "agents"),
    h("p", { class: "muted" }, t("agents.blurb")),
    h("section", { class: "card" }, h("strong", {}, t("agents.card")), h("ul", {}, ...addrs.map((a) => h("li", {}, h("code", {}, `${location.protocol}//${a}/.well-known/agent-card.json`), a.startsWith("127.0.0.1") ? h("span", { class: "muted" }, t("agents.thisComputer")) : h("span", { class: "muted" }, t("agents.bindOnly")))))),
    h("section", { class: "card" }, h("strong", {}, t("agents.newClient")), h("div", { class: "row" }, name, h("button", { class: "primary", "data-action": "agents-create-token", onclick: () => create().catch((e) => toast(e.message)) }, t("agents.createToken")))),
    fresh,
    h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, t("agents.colClient")), h("th", {}, t("agents.colState")), h("th", { class: "hide-narrow" }, t("agents.colCreated")), h("th", { class: "hide-narrow" }, t("agents.colLastUsed")), h("th", {}, ""))), list),
    h("h2", { id: "agents-prompt" }, t("agents.promptTitle")),
    promptBox,
    h("p", {}, t("agents.standardLead"), h("a", { href: "#/help/agent-standard", "data-action": "agents-standard-help" }, t("agents.standardLink"))),
    h("h2", {}, t("agents.calling")),
    snippet("curl", `curl -s ${card}\ncurl -s ${a2a} -H "Authorization: Bearer <token>" -H "A2A-Version: 1.0" -H "Content-Type: application/json" -d '${body}'`),
    snippet("PowerShell", `$H = @{ Authorization = "Bearer <token>"; "A2A-Version" = "1.0" }\nInvoke-RestMethod "${a2a}" -Method Post -Headers $H -ContentType "application/json" -Body '${body}'`),
    snippet("Python", `import json, urllib.request\nreq = urllib.request.Request("${a2a}", data=json.dumps(${body}).encode(), headers={"Authorization": "Bearer <token>", "A2A-Version": "1.0", "Content-Type": "application/json"})\nprint(json.load(urllib.request.urlopen(req))["result"]["task"]["status"])`)
  );
  await load();
  // The tray's "Connect an agent" opens #/agents/connect: put the token form and the prompt in view.
  if (anchor === "connect") {
    name.scrollIntoView({ block: "center" });
    name.focus();
  }
}

function renderBlock(block) {
  const [kind, value] = block;
  if (kind === "p") return h("p", {}, value);
  if (kind === "note") return h("p", { class: "muted" }, value);
  if (kind === "ul") return h("ul", {}, ...value.map((v) => h("li", {}, v)));
  if (kind === "steps") return h("ol", {}, ...value.map((v) => h("li", {}, v)));
  if (kind === "code") return h("pre", { class: "report" }, value);
  if (kind === "table") return h("table", {}, h("thead", {}, h("tr", {}, ...value[0].map((c) => h("th", {}, c)))), h("tbody", {}, ...value.slice(1).map((row) => h("tr", {}, ...row.map((c) => h("td", {}, c))))));
  return null;
}

function topicArticle(topic, pack) {
  if (!topic) return h("p", { class: "muted" }, t("help.chooseTopic"));
  const order = readingOrder(pack.TOPICS);
  const idx = order.findIndex((x) => x.id === topic.id);
  const prev = idx > 0 ? order[idx - 1] : null;
  const next = idx >= 0 && idx < order.length - 1 ? order[idx + 1] : null;
  const related = (topic.related ?? []).map((id) => pack.TOPICS.find((x) => x.id === id)).filter(Boolean);
  return h("article", { class: "card help help-topic" },
    h("h2", {}, topic.title),
    topic.summary ? h("p", { class: "summary" }, topic.summary) : null,
    ...topic.blocks.map(renderBlock),
    related.length ? h("div", { class: "help-related" }, h("div", { class: "label" }, t("help.related")), h("ul", {}, ...related.map((r) => h("li", {}, h("a", { href: `#/help/${r.id}`, "data-action": "help-related" }, r.title))))) : null,
    h("div", { class: "help-nav row" },
      prev ? h("button", { "data-action": "help-prev", onclick: () => { location.hash = `#/help/${prev.id}`; } }, t("help.previous")) : null,
      next ? h("button", { "data-action": "help-next", onclick: () => { location.hash = `#/help/${next.id}`; } }, t("help.next")) : null)
  );
}

function formatInline(text, parent) {
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\])/g;
  let last = 0;
  let m;
  const src = String(text ?? "");
  while ((m = re.exec(src))) {
    if (m.index > last) parent.append(document.createTextNode(src.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith("**")) parent.append(h("strong", {}, tok.slice(2, -2)));
    else if (tok.startsWith("`")) parent.append(h("code", {}, tok.slice(1, -1)));
    else {
      const id = tok.slice(2, -2);
      parent.append(h("a", { href: `#/help/${id}` }, id));
    }
    last = m.index + tok.length;
  }
  if (last < src.length) parent.append(document.createTextNode(src.slice(last)));
}

function formatAnswer(text) {
  const root = h("div", { class: "help-md" });
  const paras = String(text ?? "").split(/\n{2,}/);
  for (const para of paras) {
    const lines = para.split("\n");
    if (lines.length && lines.every((ln) => ln.startsWith("- "))) {
      const ul = h("ul", {});
      for (const ln of lines) {
        const li = h("li", {});
        formatInline(ln.slice(2), li);
        ul.append(li);
      }
      root.append(ul);
    } else {
      const p = h("p", {});
      formatInline(lines.join("\n"), p);
      root.append(p);
    }
  }
  return root;
}

const ASSIST_STORE = "reckon.assistant";
function readAssistState() {
  try {
    const raw = sessionStorage.getItem(ASSIST_STORE);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v && (v.mode === "intro" || v.mode === "ask") && Array.isArray(v.messages)) return v;
  } catch { /* ignore */ }
  return null;
}
function writeAssistState(state) {
  try { sessionStorage.setItem(ASSIST_STORE, JSON.stringify(state)); } catch { /* ignore */ }
}
function clearAssistState() {
  try { sessionStorage.removeItem(ASSIST_STORE); } catch { /* ignore */ }
}

function assistantErrorMessage(err, status, json) {
  if (status === 404 || err === "assistant-off") return t("help.assistantOff");
  if (status === 503 || err === "no-api-key") return t("help.noKey");
  if (status === 429 || err === "daily-limit") return t("help.dailyLimit");
  return t("help.askError", { error: err || status || "error" });
}

function renderAssistant(host, signal) {
  const saved = readAssistState() ?? { mode: "intro", messages: [], usage: null, remaining: null, limit: null };
  let state = { ...saved, messages: [...(saved.messages ?? [])] };
  let busy = false;
  const thread = h("div", { class: "help-thread" });
  const box = h("textarea", { "data-action": "help-ask-text", "aria-label": t("help.askLabel"), placeholder: t("help.askPlaceholder") });
  const meta = h("p", { class: "muted help-meta" });
  const paint = () => {
    thread.replaceChildren(...state.messages.map((m) => h("div", { class: `help-msg ${m.role}` }, m.role === "assistant" ? formatAnswer(m.content) : m.content)));
    if (state.limit != null && state.remaining != null) {
      const asked = state.limit - state.remaining;
      const cost = state.usage?.costUsd != null ? `$${Number(state.usage.costUsd).toFixed(4)}` : "—";
      meta.textContent = t("help.todayLine", { n: asked, limit: state.limit, cost });
    } else meta.textContent = "";
  };
  const persist = () => writeAssistState({ mode: state.mode, messages: state.messages, usage: state.usage, remaining: state.remaining, limit: state.limit });
  const ask = async (text) => {
    const content = String(text ?? "").trim();
    if (!content || busy || signal.aborted) return;
    busy = true;
    state.messages.push({ role: "user", content });
    persist();
    paint();
    box.value = "";
    try {
      const hash = location.hash || "#/";
      const parts = hash.split("/");
      const viewName = (parts[1] === "help" ? (currentViewName || "help") : (parts[1] || "overview")) || "overview";
      const viewTopic = HELP_FOR_VIEW[currentViewName] ?? HELP_FOR_VIEW[viewName] ?? "page-help";
      const r = await fetch("/api/assistant", {
        method: "POST",
        credentials: "same-origin",
        signal,
        headers: { "content-type": "application/json", [csrfHeader]: csrf },
        body: JSON.stringify({ mode: state.mode, lang: lang() === "ru" ? "ru" : "en", view: viewTopic, messages: state.messages })
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) {
        state.messages.push({ role: "assistant", content: assistantErrorMessage(json.error, r.status, json) });
      } else {
        state.messages.push({ role: "assistant", content: json.answer ?? "" });
        state.usage = json.usage ?? state.usage;
        if (json.remaining != null) {
          if (state.limit == null) state.limit = json.remaining + 1;
          state.remaining = json.remaining;
        }
      }
      persist();
      paint();
    } catch (e) {
      if (!signal.aborted && e.message !== "signed out") toast(e.message);
    } finally {
      busy = false;
    }
  };
  const setMode = (mode) => {
    state.mode = mode;
    persist();
    drawShell();
    if (mode === "intro" && state.messages.length === 0) ask(t("help.introPrompt"));
  };
  const drawShell = () => {
    host.replaceChildren(
      h("div", { class: "row" },
        h("button", { class: state.mode === "intro" ? "primary" : "", "data-action": "help-mode-intro", onclick: () => setMode("intro") }, t("help.modeIntro")),
        h("button", { class: state.mode === "ask" ? "primary" : "", "data-action": "help-mode-ask", onclick: () => setMode("ask") }, t("help.modeAsk")),
        h("button", { "data-action": "help-new-conversation", onclick: () => { clearAssistState(); state = { mode: state.mode, messages: [], usage: state.usage, remaining: state.remaining, limit: state.limit }; persist(); paint(); if (state.mode === "intro") ask(t("help.introPrompt")); } }, t("help.newConversation"))
      ),
      thread,
      box,
      h("div", { class: "row" }, h("button", { class: "primary", "data-action": "help-ask-send", onclick: () => ask(box.value) }, t("help.ask"))),
      meta
    );
    paint();
  };
  drawShell();
  if (state.mode === "intro" && state.messages.length === 0) ask(t("help.introPrompt"));
}

function help(signal, topicId) {
  currentViewName = "help";
  const pack = helpFor(lang());
  const tabs = h("div", { class: "help-tabs row" },
    h("button", { class: helpTab === "topics" ? "primary" : "", "data-action": "help-tab-topics", onclick: () => { helpTab = "topics"; help(signal, topicId); } }, t("help.topics")),
    h("button", { class: helpTab === "assistant" ? "primary" : "", "data-action": "help-tab-assistant", onclick: () => { helpTab = "assistant"; help(signal, topicId); } }, t("help.assistant"))
  );
  if (helpTab === "assistant") {
    const pane = h("div", { class: "card help" });
    view.replaceChildren(title(t("help.title"), "help"), tabs, pane);
    renderAssistant(pane, signal);
    return;
  }
  const query = { value: "" };
  const results = h("div");
  const main = h("div", { class: "help-main" });
  const search = h("input", { type: "text", "data-action": "help-search", "aria-label": t("help.searchLabel"), placeholder: t("help.search"), oninput: (e) => { query.value = e.target.value; show(); } });
  const nav = h("nav", { class: "toc", "aria-label": t("help.topics") });
  const show = () => {
    const q = query.value.trim();
    const listed = q ? searchTopics(pack.TOPICS, q) : readingOrder(pack.TOPICS);
    const current = (topicId && pack.TOPICS.find((x) => x.id === topicId)) || (q ? listed[0] : (pack.TOPICS.find((x) => x.id === topicId) ?? listed[0]));
    const bySec = new Map();
    for (const sec of pack.SECTIONS) bySec.set(sec.id, []);
    for (const top of (q ? listed : pack.TOPICS)) {
      if (!bySec.has(top.section)) bySec.set(top.section, []);
      bySec.get(top.section).push(top);
    }
    const parts = [];
    for (const sec of pack.SECTIONS) {
      const items = bySec.get(sec.id) ?? [];
      if (!items.length) continue;
      parts.push(h("div", { class: "sec-title" }, sec.title));
      for (const top of items) parts.push(h("a", { href: `#/help/${top.id}`, "aria-current": current && current.id === top.id ? "page" : null }, top.title));
    }
    nav.replaceChildren(...parts);
    if (q && !listed.length) main.replaceChildren(h("p", { class: "muted" }, t("help.noResults")));
    else main.replaceChildren(topicArticle(current, pack));
  };
  view.replaceChildren(
    title(t("help.title"), "help"),
    tabs,
    h("div", { class: "help-centre" }, h("div", { class: "help-side" }, search, nav), main)
  );
  show();
}

function closePanel() {
  panelOpen = false;
  if (helpPanel) { helpPanel.hidden = true; helpPanel.replaceChildren(); }
}

function renderPanel() {
  if (!helpPanel || !panelOpen) return;
  const pack = helpFor(lang());
  const id = HELP_FOR_VIEW[currentViewName] ?? "page-overview";
  const topic = pack.TOPICS.find((x) => x.id === id);
  helpPanel.hidden = false;
  helpPanel.replaceChildren(
    h("div", { class: "row" }, h("strong", {}, topic?.title ?? t("help.title")), h("button", { "data-action": "help-open-in-help", onclick: () => { closePanel(); location.hash = `#/help/${id}`; } }, t("help.openInHelp"))),
    topic ? h("div", {}, topic.summary ? h("p", { class: "summary" }, topic.summary) : null, ...(topic.blocks ?? []).map(renderBlock)) : h("p", {}, t("help.chooseTopic"))
  );
}

function togglePanel() {
  panelOpen = !panelOpen;
  if (!panelOpen) closePanel();
  else renderPanel();
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = String(el.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  return Boolean(el.isContentEditable);
}

function route() {
  current?.abort();
  const controller = new AbortController();
  current = controller;
  const hash = location.hash || "#/";
  const [, section, id] = hash.split("/");
  const name = section || "overview";
  if (name !== "help") helpTab = "topics";
  currentViewName = name === "jobs" && id ? "job" : name;
  for (const a of document.querySelectorAll("nav a")) a.toggleAttribute("aria-current", a.dataset.route === (name === "jobs" && id ? "jobs" : name));
  for (const a of document.querySelectorAll("nav a")) if (a.hasAttribute("aria-current")) a.setAttribute("aria-current", "page");
  const run = name === "jobs" && id ? jobDetail(decodeURIComponent(id), controller.signal)
    : name === "help" ? help(controller.signal, id ? decodeURIComponent(id) : null)
    : name === "agents" ? agents(controller.signal, id ? decodeURIComponent(id) : null)
    : name === "pet" ? petUi.settingsView(view, title, controller.signal)
    : { jobs, sessions, metrics, health, setup }[name]?.(controller.signal) ?? overview(controller.signal);
  Promise.resolve(run).catch((e) => { if (!controller.signal.aborted && e.message !== "signed out") toast(e.message); });
  if (panelOpen) renderPanel();
  petUi.route();
}

async function start() {
  applyChrome();
  document.getElementById("lang-en")?.addEventListener("click", () => switchLang("en"));
  document.getElementById("lang-ru")?.addEventListener("click", () => switchLang("ru"));
  document.getElementById("header-help")?.addEventListener("click", () => togglePanel());
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { if (panelOpen) { e.preventDefault(); closePanel(); } return; }
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target)) { e.preventDefault(); togglePanel(); }
  });
  try {
    const who = await api("/api/whoami");
    csrf = who.csrf ?? "";
    csrfHeader = who.csrfHeader ?? csrfHeader;
  } catch {
    return;
  }
  window.addEventListener("hashchange", route);
  petUi.start();
  route();
  refreshHeader();
  setInterval(refreshHeader, 5000);
}
start();
