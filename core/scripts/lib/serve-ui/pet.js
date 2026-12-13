// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet: the dashboard's pet. It floats in a corner of the page, summarises the whole service in its mood and
// thought bubble (pet-brain.js), shows how many results are not yet looked at, falls asleep when nothing happens and
// falls over when the service stops answering. A click opens Quick Chat: answer the question a run is waiting on, or
// steer a running job. A right click (or the menu key) opens its menu. Sounds are off by default; notifications are
// shown only when this page is hidden. The pet, its size and whether it is shown are the service's (GET/POST
// /api/pet, the tray uses the same pet); sounds, notifications, the sleep time, its place and what was seen are this
// browser's. Every piece of data reaches the page through textContent and attributes, never as HTML.

import { KINDS, SIZES, FRAMES, ANIMATED, compose, customOverlay, badge, blocks, bodyArea, breath, edge } from "./pet-art.js";
import { PetBrain, normalizeLocalSettings, normalizeLedger, unreadResults, markSeen, markAllSeen, serviceMood, synth, SLEEP_MINUTES, budgetDecision, parseThreshold } from "./pet-brain.js";
import { plainLine } from "./markdown.js";

const FRAME_MS = 125;
const POLL_MS = 5000;
const DOCTOR_MS = 60_000;
const MARGIN = 8;
const LOCAL_KEY = "reckon.pet.local";
const PLACE_KEY = "reckon.pet.place";

function readStore(key) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeStore(key, value) {
  try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* private window: the pet still works */ }
}

export function createPet({ api, h, t, toast }) {
  let prefs = { kind: "cat", size: 72, shown: true };
  let custom = [];
  let petsRoot = "";
  let local = normalizeLocalSettings(readStore(LOCAL_KEY));
  // The results looked at are the service's (GET/POST /api/pet/seen), shared with every browser and the desktop pet.
  let ledger = normalizeLedger(null);
  const seenAll = () => api("/api/pet/seen", { method: "POST", body: { all: true } }).then((l) => { ledger = normalizeLedger(l); think(); }).catch((e) => toast(e.message));
  let brain = new PetBrain(local);
  let last = { status: null, attention: { questions: [], recent: [] }, jobs: [], setupFails: 0 };
  let frame = 0;
  let images = { id: null, moods: {} };
  let menu = null;
  let chat = null;
  let audio = null;
  let started = false;
  const reduceMotion = () => local.reducedMotion || Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

  // ── the floating pet ─────────────────────────────────────────────────────────────────────────────────────────
  const canvas = h("canvas", { class: "pet-canvas", "aria-hidden": "true" });
  const root = h("div", { class: "pet-float", role: "button", tabindex: "0", "data-action": "pet-open", hidden: true }, canvas);
  const live = h("span", { class: "sr-only", "aria-live": "polite" });
  document.body.append(root, live);

  const labelText = (label) => (label?.key ? t(label.key, label.values) : "");
  const size = () => (SIZES.includes(prefs.size) ? prefs.size : 72);

  function place() {
    const s = size();
    const saved = readStore(PLACE_KEY);
    const maxX = Math.max(MARGIN, window.innerWidth - s - MARGIN);
    const maxY = Math.max(MARGIN, window.innerHeight - s - MARGIN);
    const x = Number.isFinite(saved?.right) ? Math.min(maxX, Math.max(MARGIN, window.innerWidth - s - saved.right)) : maxX;
    const y = Number.isFinite(saved?.bottom) ? Math.min(maxY, Math.max(MARGIN, window.innerHeight - s - saved.bottom)) : maxY;
    root.style.left = `${x}px`;
    root.style.top = `${y}px`;
    root.style.width = `${s}px`;
    root.style.height = `${s}px`;
  }

  function customPet() {
    return prefs.kind.startsWith("custom:") ? custom.find((p) => p.id === prefs.kind && !p.error) ?? null : null;
  }

  function loadImages(pet) {
    if (images.id === pet.id) return;
    images = { id: pet.id, moods: {}, failed: false };
    for (const mood of Object.keys(pet.moods)) {
      const img = new Image();
      img.onerror = () => { images.failed = true; };
      img.src = `/api/pets/${encodeURIComponent(pet.folder)}/${mood}.png`;
      images.moods[mood] = img;
    }
  }

  /** Draws one frame into `target` (a canvas of `px` x `px` device pixels). */
  function paint(target, px, kind, mood, pose, f, unread, worried = false) {
    target.width = px;
    target.height = px;
    const ctx = target.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, px, px);
    const pet = kind.startsWith("custom:") ? customPet() : null;
    if (pet) loadImages(pet);
    const img = pet && !images.failed ? images.moods[pose === "mood" ? mood : "idle"] ?? images.moods.idle : null;
    if (img && img.complete && img.naturalWidth > 0) {
      // A custom frame is square: scaled nearest-neighbour into the built-in body's box, standing on its bottom edge.
      const fs = pet.frameSize || img.naturalHeight;
      const n = Math.max(1, Math.floor(img.naturalWidth / fs));
      const i = pose === "mood" ? ((f % n) + n) % n : 0;
      const area = bodyArea(px);
      const w = Math.max(1, Math.min(area.width, area.height));
      const hh = w;
      const x = area.x + Math.floor((area.width - w) / 2);
      const y = area.y + area.height - hh + (pose === "sleeping" && breath(f) ? -edge(1, px) : 0);
      ctx.save();
      if (pose === "crashed") {
        ctx.translate(x + w / 2, y + hh / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(img, i * fs, 0, fs, fs, -w / 2, -hh / 2, w, hh);
      } else {
        ctx.drawImage(img, i * fs, 0, fs, fs, x, y, w, hh);
      }
      ctx.restore();
      const over = document.createElement("canvas");
      over.width = px;
      over.height = px;
      over.getContext("2d").putImageData(new ImageData(blocks([customOverlay(mood, f, pose), badge(unread)], px), px, px), 0, 0);
      ctx.drawImage(over, 0, 0);
      return;
    }
    const builtIn = KINDS.includes(kind) ? kind : "cat";
    ctx.putImageData(new ImageData(blocks([compose(builtIn, mood, f, pose, worried), badge(unread)], px), px, px), 0, 0);
  }

  /** A small still picture of the service's pet in `mood`, as a data URL (the header and the job list use it). */
  const icons = new Map();
  function icon(mood, px = 32) {
    const pet = customPet();
    const ready = !pet || (images.id === pet.id && Object.values(images.moods).every((i) => i.complete));
    const key = `${prefs.kind}|${mood}|${px}`;
    if (ready && icons.has(key)) return icons.get(key);
    const c = document.createElement("canvas");
    paint(c, px, prefs.kind, mood, "mood", 0, 0);
    let url = "";
    try { url = c.toDataURL("image/png"); } catch { /* a canvas that cannot be read */ }
    if (ready && url) icons.set(key, url);
    return url;
  }

  function render() {
    const v = brain.view();
    const s = size();
    const dpr = Math.max(1, Math.round(globalThis.devicePixelRatio || 1));
    paint(canvas, s * dpr, prefs.kind, v.mood, v.pose, frame, v.unread, v.worried);
    canvas.style.width = `${s}px`;
    canvas.style.height = `${s}px`;
    const hopPx = Math.round((6 * s) / 72);
    const dy = v.hop && !reduceMotion() ? Math.round(Math.abs(Math.sin((frame * Math.PI) / 4)) * hopPx) : 0;
    canvas.style.transform = dy ? `translateY(${-dy}px)` : "";
    const text = labelText(v.label);
    const parts = [text];
    if (v.unread) parts.push(t("pet.unread", { n: v.unread }));
    if (v.budget) parts.push(t(v.worried ? "pet.budget.worried" : "pet.budget.line", { text: v.budget.text }));
    const tip = parts.join(" · ");
    root.title = tip;
    root.setAttribute("aria-label", `${t("pet.name")}: ${tip}`);
    updateBrand();
  }

  /** The header's small pet follows the service's pet and mood, shown or tucked away. */
  function updateBrand() {
    const brand = document.getElementById("brand-pet");
    if (!brand) return;
    const v = brain.view();
    const mood = v.pose === "crashed" ? "failed" : v.mood;
    const pet = customPet();
    const ready = !pet || (images.id === pet.id && Object.values(images.moods).every((i) => i.complete));
    const key = `${prefs.kind}|${mood}|${ready}`;
    if (brand.dataset.mood === key) return;
    const src = icon(mood, 64);
    if (src) { brand.src = src; brand.dataset.mood = key; }
  }

  function moving() {
    const v = brain.view();
    return !reduceMotion() && (v.pose !== "mood" || ANIMATED.has(v.mood) || v.hop);
  }

  function animate() {
    if (!root.hidden && moving()) frame = (frame + 1) % FRAMES;
    else if (reduceMotion()) frame = 0;
    if (!root.hidden) render();
  }

  // ── what the pet does once ───────────────────────────────────────────────────────────────────────────────────
  function play(name) {
    try {
      audio ??= new (globalThis.AudioContext || globalThis.webkitAudioContext)();
      const samples = synth(name, audio.sampleRate, 0.5);
      if (!samples.length) return;
      const buffer = audio.createBuffer(1, samples.length, audio.sampleRate);
      buffer.copyToChannel(samples, 0);
      const src = audio.createBufferSource();
      src.buffer = buffer;
      src.connect(audio.destination);
      src.start();
    } catch { /* no audio here: silence */ }
  }

  function notifyNow(name) {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const q = last.attention.questions[0];
    const body = name === "waiting" ? (q?.question ?? "") : labelText(brain.view().label);
    try {
      const n = new Notification(t(name === "waiting" ? "pet.notify.waiting" : "pet.notify.failed"), { body: String(body).slice(0, 200), tag: `reckon-pet-${name}` });
      n.onclick = () => { window.focus(); if (name === "waiting" && q) location.hash = `#/jobs/${q.jobId}`; n.close(); };
    } catch { /* notifications refused */ }
  }

  function runEffects() {
    for (const e of brain.drainEffects()) {
      if (e.type === "sound") play(e.name);
      else if (e.type === "notify") notifyNow(e.name);
    }
  }

  // ── the service ──────────────────────────────────────────────────────────────────────────────────────────────
  async function loadPrefs() {
    const r = await api("/api/pet");
    prefs = r.prefs;
    custom = r.custom ?? [];
    petsRoot = r.petsRoot ?? "";
    root.hidden = !prefs.shown || prefs.desktop;
    if (prefs.kind.startsWith("custom:") && !customPet()) prefs = { ...prefs, kind: "cat" };
    place();
    return r;
  }

  async function savePrefs(change) {
    const r = await api("/api/pet", { method: "POST", body: change });
    prefs = r.prefs;
    root.hidden = !prefs.shown || prefs.desktop;
    const brand = document.getElementById("brand-pet");
    if (brand) brand.dataset.mood = "";
    place();
    render();
    return prefs;
  }

  function currentJobId() {
    const m = /^#\/jobs\/([^/]+)/.exec(location.hash || "");
    return m ? decodeURIComponent(m[1]) : null;
  }

  function acknowledge() {
    // A result counts as seen when its job page is open in a visible page.
    const id = currentJobId();
    if (!id || document.hidden) return;
    const row = (last.attention.recent ?? []).find((r) => r.jobId === id);
    if (row) {
      const next = markSeen(ledger, row.jobId, row.completedAt);
      if (next !== ledger) {
        ledger = next;
        api("/api/pet/seen", { method: "POST", body: { jobId: row.jobId, completedAt: row.completedAt } }).then((l) => { ledger = normalizeLedger(l); }).catch(() => {});
      }
    }
  }

  function think(now = Date.now()) {
    acknowledge();
    const unread = unreadResults(last.attention.recent, ledger);
    brain.onUnread(unread.length);
    if (last.status) {
      const m = serviceMood({ status: last.status, attention: last.attention, jobs: last.jobs, unread, setupFails: last.setupFails });
      brain.onMood(m.mood, m.label, now);
    }
    runEffects();
    const said = labelText(brain.view().label);
    if (live.textContent !== said) live.textContent = said;
    if (root.hidden) updateBrand();
    else render();
    if (chat) refreshChat();
  }

  // Field report 3.231.1: a poll redrew the open chat and put the focus into it, so typing lost the caret (and a field
  // elsewhere on the page lost the focus). A background refresh redraws only the first view, only when what it lists
  // changed, never while the operator is typing in the panel, and never moves the focus.
  function activitySig() {
    const q = (last.attention.questions ?? []).filter((x) => x.allowed !== false).map((x) => `${x.jobId}:${x.questionId ?? x.at ?? ""}`);
    const r = last.jobs.filter((j) => (j.status === "running" || j.status === "queued") && j.allowed).map((j) => j.id);
    const u = unreadResults(last.attention.recent, ledger).map((x) => x.jobId);
    return JSON.stringify([q, r, u, last.status?.workspaces ?? []]);
  }
  function refreshChat() {
    if (!chat || chatState.step !== "write") return;
    const sig = activitySig();
    if (chat.dataset.sig === sig) return;
    const active = document.activeElement;
    if (active && chat.contains(active) && (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || active instanceof HTMLSelectElement)) return;
    drawChat({ quiet: true });
  }

  /** The daily budget guard: today's (UTC) recorded spend against the service's threshold, at most once a minute. */
  function checkBudget(now = Date.now()) {
    const threshold = prefs.budgetUsd ?? null;
    if (threshold === null) { brain.onBudget(null); return; }
    const day = new Date(now).toISOString().slice(0, 10);
    api("/api/metrics?days=1").then((m) => { brain.onBudget(budgetDecision(m.total?.cost, threshold, day)); render(); }).catch(() => brain.onBudget(budgetDecision(null, threshold, day)));
  }

  let lastDoctor = 0;
  async function poll() {
    const now = Date.now();
    try {
      const [status, attention, jobs, seen] = await Promise.all([api("/api/status"), api("/api/attention"), api("/api/jobs?limit=30"), api("/api/pet/seen")]);
      last = { ...last, status, attention, jobs: jobs.jobs ?? [] };
      ledger = normalizeLedger(seen);
      brain.onReachable(true, now);
      if (now - lastDoctor >= DOCTOR_MS) {
        lastDoctor = now;
        api("/api/doctor?quick=1").then((d) => { last.setupFails = (d.checks ?? []).filter((c) => c.status === "fail").length; think(); }).catch(() => {});
        checkBudget(now);
      }
    } catch (e) {
      if (e.message === "signed out") return;
      last = { ...last, status: null };
      brain.onReachable(false, now);
    }
    think(now);
  }

  // ── interaction ──────────────────────────────────────────────────────────────────────────────────────────────
  const touch = () => { brain.onUserInteraction(Date.now()); render(); };

  let drag = null;
  root.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, left: root.offsetLeft, top: root.offsetTop, moved: false };
    root.setPointerCapture?.(e.pointerId);
  });
  root.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    const s = size();
    const x = Math.min(window.innerWidth - s - MARGIN, Math.max(MARGIN, drag.left + dx));
    const y = Math.min(window.innerHeight - s - MARGIN, Math.max(MARGIN, drag.top + dy));
    root.style.left = `${x}px`;
    root.style.top = `${y}px`;
    if (chat) placeChat();
  });
  root.addEventListener("pointerup", () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    touch();
    if (moved) {
      const s = size();
      writeStore(PLACE_KEY, { right: window.innerWidth - s - root.offsetLeft, bottom: window.innerHeight - s - root.offsetTop });
      return;
    }
    toggleChat();
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); touch(); toggleChat(); }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); openMenu(); }
  });
  root.addEventListener("contextmenu", (e) => { e.preventDefault(); touch(); openMenu(); });
  window.addEventListener("keydown", (e) => {
    if (e.altKey && e.shiftKey && (e.code === "Space" || e.key === " ")) { e.preventDefault(); if (!root.hidden) { touch(); openChat(); } }
    if (e.key === "Escape") { closeMenu(); if (chat && !chat.contains(e.target)) closeChat(); }
  });
  window.addEventListener("resize", () => place());
  const focusChanged = () => { brain.onFocus(!document.hidden && document.hasFocus()); render(); };
  document.addEventListener("visibilitychange", () => { focusChanged(); if (!document.hidden) think(); });
  window.addEventListener("focus", focusChanged);
  window.addEventListener("blur", focusChanged);

  function popupAt(el) {
    document.body.append(el);
    const r = root.getBoundingClientRect();
    const w = el.offsetWidth;
    const hh = el.offsetHeight;
    const left = Math.min(window.innerWidth - w - MARGIN, Math.max(MARGIN, r.right - w));
    const top = r.top - hh - MARGIN >= MARGIN ? r.top - hh - MARGIN : Math.min(window.innerHeight - hh - MARGIN, r.bottom + MARGIN);
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(MARGIN, top)}px`;
  }

  // ── the menu ─────────────────────────────────────────────────────────────────────────────────────────────────
  function closeMenu() {
    menu?.remove();
    menu = null;
  }
  function openMenu() {
    closeMenu();
    closeChat();
    const running = last.jobs.filter((j) => (j.status === "running" || j.status === "queued") && j.allowed);
    menu = h("div", { class: "pet-menu", role: "menu", "aria-label": t("pet.menu") },
      ...[
        { "data-action": "pet-menu-chat", text: t("pet.menu.chat"), fn: () => openChat() },
        { "data-action": "pet-menu-open-job", text: t("pet.menu.openJob"), fn: () => { const id = focusJob(); if (id) location.hash = `#/jobs/${id}`; }, disabled: !focusJob() },
        { "data-action": "pet-menu-cancel", text: t("pet.menu.cancel"), fn: () => cancelRun(running[0]), disabled: !running.length },
        { "data-action": "pet-menu-seen", text: t("pet.menu.seen"), fn: () => seenAll(), disabled: !brain.view().unread },
        { "data-action": "pet-menu-sounds", text: local.sounds ? t("pet.menu.mute") : t("pet.menu.unmute"), fn: () => setLocal({ sounds: !local.sounds }) },
        { "data-action": "pet-menu-settings", text: t("pet.menu.settings"), fn: () => { location.hash = "#/pet"; } },
        { "data-action": "pet-menu-desktop", text: t("pet.menu.toDesktop"), fn: () => savePrefs({ desktop: true }).then(() => toast(t("pet.settings.desktopOn"))).catch((e) => toast(e.message)) },
        { "data-action": "pet-menu-tuck", text: t("pet.menu.tuck"), fn: () => savePrefs({ shown: false }).then(() => toast(t("pet.tucked"))).catch((e) => toast(e.message)) }
      ].map(({ "data-action": action, text, fn, disabled = false }) => h("button", { type: "button", role: "menuitem", "data-action": action, disabled, onclick: () => { closeMenu(); touch(); fn(); } }, text)));
    popupAt(menu);
    menu.querySelector("button:not([disabled])")?.focus();
  }

  /** The job the pet is about: the question's, else the newest unread result's, else the newest running one. */
  function focusJob() {
    const q = last.attention.questions[0];
    if (q) return q.jobId;
    const u = unreadResults(last.attention.recent, ledger)[0];
    if (u) return u.jobId;
    return last.jobs.find((j) => j.status === "running" || j.status === "queued")?.id ?? null;
  }

  async function cancelRun(job) {
    if (!job) return;
    if (!window.confirm(t("pet.cancelConfirm", { title: job.title ?? job.id }))) return;
    try {
      await api(`/api/jobs/${encodeURIComponent(job.id)}/cancel`, { method: "POST" });
      toast(t("pet.cancelled"));
    } catch (e) {
      toast(e.message);
    }
    poll();
  }

  // ── Quick Chat (serve-pet-chat-v2) ───────────────────────────────────────────────────────────────────────────
  // Three ways to write to the pet: answer the question a run waits on, steer a running job, or give a new task.
  // A new task goes through the engine's `refine`: what to do (the operator's text or a picked action) -> the
  // clarifying questions ONE AT A TIME -> a card in plain words (what may change, what is left alone, the check) ->
  // Start task. Every call shows its steps and can be cancelled; nothing starts without a card the operator has read.
  // `step` is "write", "busy", "asking", "card", "own" or "error".
  let chatState = { question: 0, job: null, draft: "", mode: null, workspace: null, drop: null, localSkipped: [], step: "write", refine: null, answers: {}, qi: 0, other: false, busy: null, pick: "", own: { text: "", write: true, until: "" } };
  let chatCall = null;
  function closeChat() {
    if (!chat) return;
    const box = chat.querySelector("textarea[data-action='pet-chat-text']");
    if (box) chatState.draft = box.value;
    chat.remove();
    chat = null;
    root.focus?.();
  }
  function toggleChat() {
    if (chat) closeChat();
    else openChat();
  }
  function openChat() {
    closeMenu();
    if (chat) return;
    if (!chatState.drop && chatState.step !== "busy") chatState.mode = null;
    chat = h("section", { class: "pet-chat", role: "dialog", "aria-label": t("pet.chat.title") });
    chat.addEventListener("keydown", chatKeys);
    chat.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) { e.preventDefault(); chat.classList.add("pet-drop-target"); } });
    chat.addEventListener("dragleave", () => chat?.classList.remove("pet-drop-target"));
    chat.addEventListener("drop", (e) => { onDrop(e).catch((err) => toast(err.message)); });
    drawChat({ take: true });
  }
  function placeChat() {
    if (!chat) return;
    if (!chat.isConnected) document.body.append(chat);
    const r = root.getBoundingClientRect();
    const w = chat.offsetWidth;
    const hh = chat.offsetHeight;
    const left = r.left + r.width / 2 < window.innerWidth / 2 ? r.left : r.right - w;
    const top = r.top - hh - MARGIN >= MARGIN ? r.top - hh - MARGIN : Math.min(window.innerHeight - hh - MARGIN, r.bottom + MARGIN);
    chat.style.left = `${Math.min(window.innerWidth - w - MARGIN, Math.max(MARGIN, left))}px`;
    chat.style.top = `${Math.max(MARGIN, top)}px`;
  }

  // The handle moves the pet and the panel together (arrow keys too); the pet's place is remembered as before.
  let chatDrag = null;
  function grip() {
    const g = h("span", { class: "pet-grip", role: "button", tabindex: "0", "data-action": "pet-chat-move", "aria-label": t("pet.chat.move"), title: t("pet.chat.move") }, "⋮⋮");
    g.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; chatDrag = { x: e.clientX, y: e.clientY, left: root.offsetLeft, top: root.offsetTop }; g.setPointerCapture?.(e.pointerId); });
    g.addEventListener("pointermove", (e) => { if (chatDrag) movePet(chatDrag.left + e.clientX - chatDrag.x, chatDrag.top + e.clientY - chatDrag.y); });
    g.addEventListener("pointerup", () => { if (chatDrag) { chatDrag = null; savePlace(); } });
    g.addEventListener("keydown", (e) => {
      const step = e.shiftKey ? 40 : 10;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d) return;
      e.preventDefault();
      movePet(root.offsetLeft + d[0], root.offsetTop + d[1]);
      savePlace();
    });
    return g;
  }
  function movePet(x, y) {
    const s = size();
    root.style.left = `${Math.min(window.innerWidth - s - MARGIN, Math.max(MARGIN, x))}px`;
    root.style.top = `${Math.min(window.innerHeight - s - MARGIN, Math.max(MARGIN, y))}px`;
    placeChat();
  }
  function savePlace() {
    const s = size();
    writeStore(PLACE_KEY, { right: window.innerWidth - s - root.offsetLeft, bottom: window.innerHeight - s - root.offsetTop });
  }

  function chatHeader(title, sub, withBack) {
    return h("header", { class: "pet-chat-head" }, grip(),
      withBack ? h("button", { type: "button", class: "pet-icon", "data-action": "pet-chat-back", "aria-label": t("pet.chat.back"), title: t("pet.chat.back"), onclick: () => chatBack() }, "‹") : null,
      h("h2", { class: "pet-chat-title", tabindex: "-1" }, title),
      sub ? h("span", { class: "muted pet-chat-sub" }, sub) : null,
      h("button", { type: "button", class: "pet-icon pet-close", "data-action": "pet-chat-close", "aria-label": t("pet.chat.close"), title: t("pet.chat.close"), onclick: () => closeChat() }, "×"));
  }

  async function send(kind, target, text, card) {
    const body = String(text ?? "").trim();
    if (!body) return;
    try {
      if (kind === "task") {
        const r = await api("/api/tasks", { method: "POST", body: { text: body, workspace: target, dropId: chatState.drop?.dropId, card } });
        const title = chatState.refine?.summary?.title || body.split("\n")[0].slice(0, 60);
        chatState = { ...chatState, drop: null, localSkipped: [], step: "write", refine: null, answers: {}, qi: 0, draft: "", own: { text: "", write: true, until: "" } };
        toast(t("pet.chat.startedTitle", { title, state: String(r.state ?? "").replace("TASK_STATE_", "").toLowerCase() }));
      } else {
        await api(`/api/jobs/${encodeURIComponent(target)}/steer`, { method: "POST", body: { text: body } });
        chatState.draft = "";
        toast(kind === "answer" ? t("pet.chat.answered") : t("pet.chat.steered"));
      }
      chatState.pick = "";
      closeChat();
      touch();
      poll();
    } catch (e) {
      toast(e.message);
    }
  }

  /** A service call the panel waits on, with its steps and Cancel; `done` gets the answer, a failure becomes the error step. */
  async function call(path, body, busy, done) {
    chatCall?.abort();
    const ctl = new AbortController();
    chatCall = ctl;
    chatState.busy = { ...busy, started: Date.now() };
    chatState.step = "busy";
    drawChat();
    try {
      const r = await api(path, { method: "POST", body, signal: ctl.signal });
      if (chatCall !== ctl) return;
      done(r);
    } catch (e) {
      if (chatCall !== ctl || e.name === "AbortError") return;
      chatState.refine = { status: "error", reason: e.message };
      chatState.step = "error";
    } finally {
      if (chatCall === ctl) {
        chatCall = null;
        if (chat) drawChat();
        else toast(t("pet.chat.readyToSee"));
      }
    }
  }
  function cancelCall() {
    chatCall?.abort();
    chatCall = null;
    const back = chatState.busy?.back ?? "write";
    chatState.step = back === "asking" && !chatState.refine?.questions?.length ? "write" : back;
    drawChat();
  }

  /** Round 1: the operator's text (or a picked action) in, questions or the card out. */
  function refineRound(text) {
    const body = String(text ?? "").trim();
    if (!body) return;
    chatState.draft = body;
    chatState.refine = null;
    chatState.qlist = [];
    chatState.folds = {};
    const n = chatState.drop?.files?.length ?? 0;
    const steps = [[n ? t("pet.busy.readTaskFiles", { n }) : t("pet.busy.readTask"), "done"], [t("pet.busy.looking"), "now"], [t("pet.busy.questionsOrCard"), "todo"]];
    call("/api/refine", { text: body, workspace: chatState.workspace, dropId: chatState.drop?.dropId }, { title: t("pet.busy.preparing"), steps, back: "write" }, (r) => {
      chatState.refine = r;
      if (r.status === "questions" && r.questions?.length) {
        chatState.step = "asking";
        chatState.qi = 0;
        chatState.other = false;
        chatState.qlist = r.questions;
        chatState.answers = Object.fromEntries(r.questions.map((q) => [q.id, q.suggested ?? ""]));
      } else if (r.status === "ready") {
        chatState.step = "card";
      } else {
        chatState.step = "error";
      }
    });
  }

  /** Round 2: the answers in, the card out. An unanswered question takes the suggestion, or Reckon decides. */
  function submitAnswers() {
    const qs = chatState.refine?.questions ?? [];
    const answers = qs.map((q) => ({ id: q.id, question: q.question, answer: String(chatState.answers[q.id] || q.suggested || "").trim() || t("pet.ask.noPreference") }));
    const keep = chatState.refine;
    call("/api/refine", { text: chatState.draft, workspace: chatState.workspace, dropId: chatState.drop?.dropId, answers },
      { title: t("pet.busy.writingCard"), steps: [[t("pet.busy.gotAnswers", { n: answers.length }), "done"], [t("pet.busy.writing"), "now"], [t("pet.busy.cardToRead"), "todo"]], back: "asking" },
      (r) => {
        if (r.status === "ready") { chatState.refine = r; chatState.step = "card"; }
        else if (r.status === "questions" && r.questions?.length) { chatState.refine = r; chatState.step = "asking"; chatState.qi = 0; chatState.answers = Object.fromEntries(r.questions.map((q) => [q.id, q.suggested ?? ""])); }
        else { chatState.refine = { ...r, questions: keep?.questions ?? [] }; chatState.step = "error"; }
      });
  }

  function chatBack() {
    const s = chatState.step;
    if (s === "busy") { cancelCall(); return; }
    if (s === "asking" && chatState.qi > 0) { chatState.qi -= 1; chatState.other = false; }
    else if (s === "own") chatState.step = chatState.refine?.status === "ready" ? "card" : "write";
    else if (s === "card" && chatState.qlist?.length) { chatState.refine = { status: "questions", questions: chatState.qlist }; chatState.qi = chatState.qlist.length - 1; chatState.step = "asking"; }
    else if (s === "write" || !s) { if (chatState.drop) { chatState.drop = null; } else { closeChat(); return; } }
    else chatState.step = "write";
    drawChat();
  }

  function nextQuestion() {
    const qs = chatState.refine?.questions ?? [];
    if (chatState.qi < qs.length - 1) { chatState.qi += 1; chatState.other = false; drawChat(); }
    else submitAnswers();
  }

  function openOwn(text) {
    const rf = chatState.refine;
    chatState.own = { text: String(text || chatState.draft || ""), write: rf?.write ?? true, until: rf?.until ?? "" };
    chatState.step = "own";
    drawChat();
  }

  function chatKeys(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); chatBack(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      if (chatState.step === "card") { e.preventDefault(); startFromCard(); return; }
      if (chatState.step === "own") { e.preventDefault(); startOwn(); return; }
      if (chatState.step === "write" && e.target?.getAttribute?.("data-action") === "pet-chat-text") { e.preventDefault(); openOwn(e.target.value); return; }
    }
    const typing = e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLInputElement && e.target.type === "text");
    if (typing || e.ctrlKey || e.altKey || e.metaKey) return;
    if (/^[1-9]$/.test(e.key)) {
      const b = [...chat.querySelectorAll("[data-option]")][Number(e.key) - 1];
      if (b) { e.preventDefault(); b.click(); }
    }
  }

  function startFromCard() {
    const c = chatState.refine;
    if (!c || c.status !== "ready") return;
    send("task", chatState.workspace, c.text, { text: c.text, write: c.write, until: c.until, method: c.method, forbidden: c.forbidden, contract: c.contract });
  }
  function startOwn() {
    const o = chatState.own;
    const text = String(o.text ?? "").trim();
    if (!text) return;
    send("task", chatState.workspace, text, { text, write: Boolean(o.write), until: String(o.until ?? "").trim() || undefined });
  }

  /** Choices that only select (a question before the card, or one a run asks); the number keys pick them too. */
  function optionList(values, current, suggested, onPick, action) {
    return h("div", { class: "pet-option-list", role: "radiogroup" }, ...values.map((o, i) => h("button", {
      type: "button", class: "pet-option", role: "radio", "aria-checked": o === current ? "true" : "false", "data-option": "", "data-action": action,
      onclick: () => onPick(o)
    }, h("span", { class: "pet-key", "aria-hidden": "true" }, String(i + 1)), h("span", { class: "pet-option-text" }, o), o === suggested ? h("span", { class: "pet-badge" }, t("pet.ask.suggested")) : null)));
  }

  function busyBlock() {
    const b = chatState.busy ?? { title: "", steps: [], started: Date.now() };
    const secs = () => t("pet.busy.elapsed", { s: Math.round((Date.now() - b.started) / 1000) });
    const elapsed = h("span", {}, secs());
    const tick = setInterval(() => { if (!elapsed.isConnected) clearInterval(tick); else elapsed.textContent = secs(); }, 1000);
    const icon = (state) => h("span", { class: "pet-step-icon", "aria-hidden": "true" }, state === "done" ? "✓" : state === "now" ? "" : "○");
    const word = { done: t("pet.busy.state.done"), now: t("pet.busy.state.now"), todo: t("pet.busy.state.todo") };
    return [chatHeader(b.title, "", true),
      b.files?.length ? h("p", { class: "pet-mono" }, b.files.slice(0, 6).join(", ")) : null,
      h("div", { class: "pet-surface" },
        h("ol", { class: "pet-steps" }, ...b.steps.map(([text, state]) => h("li", { class: `pet-step ${state}` }, icon(state), h("span", { class: "sr-only" }, `${word[state]}: `), text))),
        h("p", { class: "muted" }, elapsed, " · ", t("pet.busy.note"))),
      h("p", { class: "sr-only", role: "status" }, b.steps.find(([, s]) => s === "now")?.[0] ?? ""),
      h("div", { class: "pet-actions" }, h("button", { type: "button", "data-action": "pet-ask-cancel", onclick: () => cancelCall() }, t("pet.busy.cancel")))];
  }

  function askBlock() {
    const qs = chatState.refine.questions;
    const q = qs[Math.min(chatState.qi, qs.length - 1)];
    const n = qs.length;
    const listed = [...(q.suggested ? [q.suggested] : []), ...(q.options ?? []).filter((o) => o && o !== q.suggested)];
    const current = chatState.answers[q.id] ?? "";
    const own = chatState.other || (current !== "" && !listed.includes(current));
    const pick = (o) => { chatState.answers[q.id] = o; chatState.other = false; drawChat(); };
    const other = h("button", { type: "button", class: "pet-option", role: "radio", "aria-checked": own ? "true" : "false", "data-option": "", "data-action": "pet-ask-other", onclick: () => { chatState.other = true; if (listed.includes(chatState.answers[q.id])) chatState.answers[q.id] = ""; drawChat(); } },
      h("span", { class: "pet-key", "aria-hidden": "true" }, String(listed.length + 1)), h("span", { class: "pet-option-text" }, t("pet.ask.other")));
    const input = own ? h("input", { type: "text", class: "pet-field", "data-action": "pet-ask-answer", "aria-label": t("pet.ask.otherLabel"), placeholder: t("pet.ask.otherLabel"), value: listed.includes(current) ? "" : current, oninput: (e) => { chatState.answers[q.id] = e.target.value; }, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); nextQuestion(); } } }) : null;
    const last = chatState.qi >= n - 1;
    return [chatHeader(chatState.draft.split("\n")[0].slice(0, 40), t("pet.ask.progress", { i: chatState.qi + 1, n }), true),
      h("div", { class: "pet-progress", "aria-hidden": "true" }, ...qs.map((_, k) => h("span", { class: k <= chatState.qi ? "on" : "" }))),
      h("fieldset", { class: "pet-fieldset" }, h("legend", { class: "pet-question" }, q.question), q.why ? h("p", { class: "muted" }, q.why) : null,
        optionList(listed, own ? null : current, q.suggested, pick, "pet-ask-option"), other, input),
      h("div", { class: "pet-actions" },
        h("button", { type: "button", class: "tertiary", "data-action": "pet-ask-use", disabled: !q.suggested, onclick: () => { chatState.answers[q.id] = q.suggested; nextQuestion(); } }, t("pet.ask.use")),
        last ? null : h("button", { type: "button", class: "tertiary", "data-action": "pet-ask-skip", title: t("pet.ask.skipHint"), onclick: () => submitAnswers() }, t("pet.ask.skip")),
        h("button", { type: "button", class: "primary push", "data-action": "pet-ask-continue", onclick: () => nextQuestion() }, last ? t("pet.ask.writeCard") : t("pet.ask.next"))),
      h("p", { class: "muted" }, t("pet.ask.keys", { n: listed.length + 1 }))];
  }

  function cardBlock() {
    const c = chatState.refine;
    const s = c.summary ?? {};
    const name = (chatState.workspace ?? "").split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    const rows = [];
    const row = (verb, cls, path) => rows.push(h("li", {}, h("span", { class: `pet-verb ${cls}` }, verb), h("code", {}, path)));
    if (!c.write) row(t("pet.card.nothing"), "adds", t("pet.card.readOnlyLine"));
    else {
      for (const ch of (s.changes ?? []).slice(0, 8)) row(ch.create ? t("pet.card.adds") : t("pet.card.mayChange"), ch.create ? "adds" : "changes", ch.path);
      if (!(s.changes ?? []).length) row(t("pet.card.mayChange"), "changes", t("pet.card.noPaths"));
      for (const k of [...new Set([...(c.forbidden ?? []), ...(s.keeps ?? [])])].slice(0, 6)) row(t("pet.card.leaves"), "keeps", k);
    }
    const check = c.until || s.checks?.[0] || "";
    const assume = (c.assumptions ?? []).filter(Boolean);
    const folds = (chatState.folds ??= {});
    const section = (id, label, open, body) => {
      const d = h("details", { class: "pet-fold", open: (folds[id] ?? open) ? true : null }, h("summary", { "data-action": "pet-card-fold" }, label), body);
      d.addEventListener("toggle", () => { folds[id] = d.open; });
      return d;
    };
    return [chatHeader(t("pet.card.ready"), "", true),
      // A long card scrolls inside its own frame (the buttons below stay in view) and its parts fold; the folds are kept.
      h("article", { class: "pet-surface pet-cardview", tabindex: "0", "aria-label": t("pet.card.ready") },
        h("h3", {}, s.title || String(c.text ?? "").split("\n")[0]),
        h("p", { class: "pet-safety" }, (c.write ? t("pet.card.where", { name }) : t("pet.card.whereRead")) + (check ? ` ${t("pet.card.checks", { cmd: check })}` : "")),
        section("changes", `${t("pet.card.whatChanges")} (${rows.length})`, true, h("ul", { class: "pet-paths" }, ...rows)),
        s.steps?.length ? section("steps", `${t("pet.card.steps")} (${s.steps.length})`, s.steps.length <= 3, h("ul", { class: "pet-bullets" }, ...s.steps.map((x) => h("li", {}, x)))) : null,
        assume.length ? section("assumes", `${t("pet.card.assumes")} (${assume.length})`, false, h("ul", { class: "pet-bullets" }, ...assume.map((a) => h("li", {}, a)))) : null,
        section("full", t("pet.card.full"), false, h("pre", { class: "report pet-card" }, c.text ?? ""))),
      h("p", { class: "pet-note" }, t("pet.card.nothingRuns")),
      h("div", { class: "pet-actions" }, h("button", { type: "button", "data-action": "pet-card-change", onclick: () => openOwn(c.text) }, t("pet.card.edit")),
        h("button", { type: "button", class: "primary push", "data-action": "pet-card-start", onclick: () => startFromCard() }, t("pet.card.start"), " ", h("kbd", {}, "Ctrl+Enter")))];
  }

  function ownBlock() {
    const o = chatState.own;
    const name = (chatState.workspace ?? "").split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    const text = h("textarea", { class: "pet-field", rows: 8, "data-action": "pet-own-text", "aria-label": t("pet.own.label"), placeholder: t("pet.own.placeholder"), oninput: (e) => { o.text = e.target.value; } });
    text.value = o.text;
    const until = h("input", { type: "text", class: "pet-field pet-mono", "data-action": "pet-own-until", "aria-label": t("pet.chat.until"), placeholder: t("pet.chat.untilPlaceholder"), oninput: (e) => { o.until = e.target.value; } });
    until.value = o.until ?? "";
    const write = h("input", { type: "checkbox", "data-action": "pet-own-write", onchange: (e) => { o.write = e.target.checked; } });
    write.checked = o.write !== false;
    return [chatHeader(t("pet.own.title"), "", true),
      h("p", { class: "muted" }, t("pet.own.help")), text,
      h("label", { class: "pet-check" }, write, " ", t("pet.own.write", { name })),
      until,
      h("p", { class: "pet-note" }, t("pet.card.nothingRuns")),
      h("div", { class: "pet-actions" }, h("button", { type: "button", "data-action": "pet-ask-back", onclick: () => chatBack() }, t("pet.ask.back")),
        h("button", { type: "button", class: "primary push", "data-action": "pet-own-start", onclick: () => startOwn() }, t("pet.card.start"), " ", h("kbd", {}, "Ctrl+Enter")))];
  }

  function errorBlock() {
    const reason = String(chatState.refine?.reason ?? "");
    const noKey = /api[ _-]?key|no-api-key|unauthori[sz]ed|\b401\b/i.test(reason);
    return [chatHeader(chatState.draft ? chatState.draft.split("\n")[0].slice(0, 40) : t("pet.chat.title"), "", true),
      h("div", { class: "pet-alert", role: "alert" }, h("strong", {}, noKey ? t("pet.err.noKeyTitle") : t("pet.err.title")), h("p", {}, noKey ? t("pet.err.noKey") : reason)),
      h("div", { class: "pet-actions" },
        noKey ? h("a", { class: "button primary", href: "#/setup", "data-action": "pet-chat-setup", onclick: () => closeChat() }, t("pet.err.setKey")) : null,
        chatState.draft ? h("button", { type: "button", class: noKey ? "" : "primary", "data-action": "pet-ask-retry", onclick: () => refineRound(chatState.draft) }, t("pet.err.retry")) : null,
        chatState.draft ? h("button", { type: "button", class: "tertiary", "data-action": "pet-card-own", onclick: () => openOwn(chatState.draft) }, t("pet.err.own")) : null),
      h("p", { class: "muted" }, t("pet.err.never"))];
  }

  /** What a drop brought, by role; what was left out and why; the suggested actions (keys 1-5) or the operator's words. */
  function dropBlock(d) {
    const role = (p) => (/\.(png|jpe?g|gif|webp|bmp)$/i.test(p) ? "picture" : /\.(md|txt|rst|adoc|docx?|pdf)$/i.test(p) ? "text" : "code");
    const roleName = { picture: t("pet.drop.role.picture"), text: t("pet.drop.role.text"), code: t("pet.drop.role.code") };
    const groups = {};
    for (const f of d.files ?? []) (groups[role(f.path)] ??= []).push(f.path);
    const left = [...(chatState.localSkipped ?? []), ...(d.skipped ?? [])];
    return [h("div", { class: "pet-surface" },
      ...Object.entries(groups).map(([r, list]) => h("p", {}, h("span", { class: "muted" }, `${roleName[r]}: `), h("span", { class: "pet-mono" }, list.slice(0, 4).join(", ") + (list.length > 4 ? ` +${list.length - 4}` : "")))),
      left.length ? h("details", {}, h("summary", { class: "muted" }, t("pet.drop.skipped", { n: left.length })), h("ul", { class: "pet-results" }, ...left.map((s) => h("li", { class: "muted" }, `${s.path}: ${s.reason}`)))) : null),
      d.suggestions?.length ? h("div", { class: "pet-option-list" }, ...d.suggestions.slice(0, 5).map((s, i) => h("button", { type: "button", class: "pet-option", "data-option": "", "data-action": "pet-drop-suggestion", title: s.prompt, onclick: () => refineRound(s.prompt) },
        h("span", { class: "pet-key", "aria-hidden": "true" }, String(i + 1)), h("span", { class: "pet-option-text" }, s.title, s.paths?.length ? h("span", { class: "muted pet-sub" }, s.paths.slice(0, 3).join(", ")) : null)))) : null,
      d.fallback && d.reason ? h("p", { class: "muted" }, t("pet.drop.noSuggestions", { reason: d.reason })) : null,
      h("div", { class: "pet-actions" }, h("button", { type: "button", class: "tertiary", "data-action": "pet-drop-forget", onclick: () => { chatState.drop = null; chatState.localSkipped = []; drawChat(); } }, t("pet.drop.forget")))];
  }

  // ── a drop on the pet (or the open panel): files and folders two levels deep are read here and uploaded ──────
  const DROP_SKIP = new Set([".git", ".hg", ".svn", "node_modules", ".reckon", "vendor", "dist", "build", "out", "target", ".venv", "venv", "__pycache__", ".next", ".cache", "coverage", ".idea", ".vscode", ".gradle"]);
  const MAX_DROP_FILES = 40;
  const MAX_DROP_FILE_BYTES = 8 * 1024 * 1024;
  const readEntries = (dirEntry) => new Promise((resolve) => {
    const reader = dirEntry.createReader();
    const all = [];
    const next = () => reader.readEntries((batch) => { if (!batch.length) resolve(all); else { all.push(...batch); next(); } }, () => resolve(all));
    next();
  });
  const fileOf = (entry) => new Promise((resolve) => entry.file(resolve, () => resolve(null)));
  async function collect(entry, prefix, depth, out, skipped) {
    if (out.length >= MAX_DROP_FILES) return;
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      if (DROP_SKIP.has(entry.name)) { skipped.push({ path: name, reason: t("pet.drop.skipFolder") }); return; }
      if (depth >= 2) { skipped.push({ path: name, reason: t("pet.drop.tooDeep") }); return; }
      for (const child of await readEntries(entry)) await collect(child, name, depth + 1, out, skipped);
      return;
    }
    const file = await fileOf(entry);
    if (!file) return;
    if (file.size > MAX_DROP_FILE_BYTES) { skipped.push({ path: name, reason: t("pet.drop.tooBig") }); return; }
    out.push({ name, file });
  }
  const base64Of = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  async function onDrop(e) {
    e.preventDefault();
    root.classList.remove("pet-drop-target");
    chat?.classList.remove("pet-drop-target");
    const items = [...(e.dataTransfer?.items ?? [])].filter((i) => i.kind === "file");
    const picked = [];
    const skipped = [];
    for (const item of items) {
      const entry = item.webkitGetAsEntry?.();
      if (entry) await collect(entry, "", 0, picked, skipped);
      else { const f = item.getAsFile(); if (f) picked.push({ name: f.name, file: f }); }
    }
    if (!picked.length) { toast(t("pet.drop.nothing")); return; }
    touch();
    chatState = { ...chatState, mode: "task", drop: null, localSkipped: skipped, step: "write", refine: null, answers: {}, draft: "" };
    if (!chat) openChat();
    const files = [];
    for (const p of picked) files.push({ path: p.name, data: await base64Of(p.file) });
    const images = files.filter((f) => /\.(png|jpe?g|gif|webp|bmp)$/i.test(f.path)).length;
    const steps = [[t("pet.busy.sent", { n: files.length, left: skipped.length }), "done"], [images ? t("pet.busy.readImages", { n: files.length - images, m: images }) : t("pet.busy.readFiles", { n: files.length }), "now"], [t("pet.busy.suggesting"), "todo"]];
    await call("/api/drop", { files }, { title: t("pet.busy.readingDrop"), steps, back: "write", files: files.map((f) => f.path) }, (r) => { chatState.drop = r; chatState.step = "write"; chatState.mode = "task"; });
  }
  root.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) { e.preventDefault(); root.classList.add("pet-drop-target"); } });
  root.addEventListener("dragleave", () => root.classList.remove("pet-drop-target"));
  root.addEventListener("drop", (e) => { onDrop(e).catch((err) => toast(err.message)); });

  function drawChat({ quiet = false, take = false } = {}) {
    if (!chat) return;
    const keep = chat.querySelector("textarea[data-action='pet-chat-text']")?.value;
    if (keep !== undefined) chatState.draft = keep;
    const active = document.activeElement;
    const inside = Boolean(active && chat.contains(active));
    const range = inside && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
    let parts;
    if (chatState.step === "busy") parts = busyBlock();
    else if (chatState.step === "asking" && chatState.refine?.questions?.length) parts = askBlock();
    else if (chatState.step === "card" && chatState.refine?.status === "ready") parts = cardBlock();
    else if (chatState.step === "own") parts = ownBlock();
    else if (chatState.step === "error") parts = errorBlock();
    else parts = homeBlock();
    const view = chatState.step + (chatState.step === "asking" ? chatState.qi : "");
    const changedView = chat.dataset.view !== view;
    const focused = !changedView && inside ? active.getAttribute("data-action") : null;
    chat.dataset.view = view;
    chat.dataset.sig = activitySig();
    chat.replaceChildren(...parts.filter(Boolean));
    placeChat();
    // The focus moves only when the view changed or it was already in the panel; a quiet refresh never takes it.
    if (quiet && !inside) return;
    if (!changedView && !inside) return;
    // A result that arrives while the operator works elsewhere on the page does not pull the focus away from there.
    if (!take && !inside && active && active !== document.body && active !== root) return;
    const target = (focused ? chat.querySelector(`[data-action="${focused}"]`) : null)
      ?? chat.querySelector("[data-action='pet-ask-answer']") ?? chat.querySelector("[role='radio'][aria-checked='true']")
      ?? chat.querySelector("[data-action='pet-chat-text'], [data-action='pet-own-text'], [data-action='pet-card-start'], [data-action='pet-ask-cancel'], [data-action='pet-ask-retry'], [data-action='pet-chat-setup']")
      ?? chat.querySelector("h2");
    target?.focus();
    if (range && target && typeof target.setSelectionRange === "function") try { target.setSelectionRange(range[0], range[1]); } catch { /* not a text field */ }
  }

  function homeBlock() {
    const questions = (last.attention.questions ?? []).filter((q) => q.allowed !== false);
    const running = last.jobs.filter((j) => (j.status === "running" || j.status === "queued") && j.allowed);
    const workspaces = last.status?.workspaces ?? [];
    const ws = workspaces.includes(chatState.workspace) ? chatState.workspace : workspaces[0];
    chatState.workspace = ws;
    const modes = [questions.length ? "answer" : null, running.length ? "steer" : null, "task"].filter(Boolean);
    const mode = chatState.drop ? "task" : modes.includes(chatState.mode) ? chatState.mode : modes[0];
    chatState.mode = mode;
    const name = (ws ?? "").split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    const parts = [chatHeader(chatState.drop ? t("pet.drop.what") : t("pet.chat.title"), mode === "task" && ws ? t("pet.chat.project", { name }) : "", Boolean(chatState.drop))];
    if (modes.length > 1 && !chatState.drop) {
      parts.push(h("div", { class: "pet-tabs", role: "group" }, ...modes.map((m) => h("button", { type: "button", class: m === mode ? "on" : "", "aria-pressed": m === mode ? "true" : "false", "data-action": "pet-chat-mode", onclick: () => { chatState.mode = m; drawChat(); } }, t(`pet.chat.mode.${m}`), m === "answer" ? h("span", { class: "pet-count" }, String(questions.length)) : null))));
    }
    const box = h("textarea", { class: "pet-field", "data-action": "pet-chat-text", rows: 3, "aria-label": t("pet.chat.textLabel") });
    box.value = chatState.draft;
    let submit;
    if (mode === "answer") {
      const i = Math.min(chatState.question, questions.length - 1);
      const q = questions[i];
      if (questions.length > 1) {
        parts.push(h("select", { "data-action": "pet-chat-pick-question", "aria-label": t("pet.chat.pickQuestion"), onchange: (e) => { chatState.question = Number(e.target.value); chatState.pick = ""; drawChat(); } },
          ...questions.map((x, n) => h("option", { value: n, selected: n === i }, x.brief || x.title || x.jobId))));
      }
      parts.push(h("p", { class: "muted" }, t("pet.chat.waits"), " ", h("a", { href: `#/jobs/${q.jobId}`, "data-action": "pet-chat-open-job" }, t("pet.chat.openRun"))));
      parts.push(h("p", { class: "pet-question" }, q.question));
      const options = [...(q.suggested ? [q.suggested] : []), ...(q.options ?? []).filter((o) => o && o !== q.suggested)];
      if (options.length) parts.push(optionList(options, chatState.pick, q.suggested, (o) => { chatState.pick = o; chatState.draft = ""; box.value = ""; drawChat(); }, "pet-chat-option"));
      box.placeholder = t("pet.chat.answerPlaceholder");
      submit = () => send("answer", q.jobId, box.value.trim() || chatState.pick);
      parts.push(box, h("div", { class: "pet-actions" }, h("span", { class: "muted" }, t("pet.chat.pickNote")), h("button", { type: "button", class: "primary push", "data-action": "pet-chat-send", onclick: () => submit() }, t("pet.chat.answer"))));
    } else if (mode === "steer") {
      const id = running.some((j) => j.id === chatState.job) ? chatState.job : running[0].id;
      chatState.job = id;
      parts.push(h("label", { class: "muted" }, t("pet.chat.steerWhich")),
        h("select", { "data-action": "pet-chat-pick-job", "aria-label": t("pet.chat.steerWhich"), onchange: (e) => { chatState.job = e.target.value; } },
          ...running.map((j) => h("option", { value: j.id, selected: j.id === id }, j.brief?.text || j.title || j.id))));
      box.placeholder = t("pet.chat.steerPlaceholder");
      submit = () => send("steer", chatState.job, box.value);
      parts.push(box, h("div", { class: "pet-actions" }, h("a", { href: `#/jobs/${id}`, "data-action": "pet-chat-open-job" }, t("pet.chat.openRun")), h("button", { type: "button", class: "primary push", "data-action": "pet-chat-send", onclick: () => submit() }, t("pet.chat.steer"))));
    } else if (!workspaces.length) {
      parts.push(h("p", { class: "muted" }, t("pet.chat.noWorkspace")), h("div", { class: "pet-actions" }, h("a", { href: "#/setup", "data-action": "pet-chat-setup" }, t("pet.chat.openSetup")), h("a", { href: "#/agents", "data-action": "pet-chat-agents" }, t("pet.chat.connect"))));
    } else {
      if (chatState.drop) parts.push(...dropBlock(chatState.drop));
      if (workspaces.length > 1) {
        parts.push(h("select", { "data-action": "pet-chat-workspace", "aria-label": t("pet.chat.workspace"), onchange: (e) => { chatState.workspace = e.target.value; drawChat(); } },
          ...workspaces.map((w) => h("option", { value: w, selected: w === ws }, w))));
      }
      box.placeholder = chatState.drop ? t("pet.drop.ask") : t("pet.chat.taskPlaceholder");
      submit = () => refineRound(box.value);
      parts.push(h("div", { class: "pet-composer" }, box, h("button", { type: "button", class: "primary pet-send", "data-action": "pet-chat-send", "aria-label": t("pet.chat.next"), title: t("pet.chat.next"), onclick: () => submit() }, "↑")),
        h("p", { class: "muted pet-hint" }, chatState.drop ? t("pet.drop.keys", { n: Math.min(5, chatState.drop.suggestions?.length ?? 0) }) : t("pet.chat.keys")),
        h("div", { class: "pet-actions" }, h("a", { href: "#/jobs", "data-action": "pet-chat-jobs" }, t("pet.chat.jobs"))));
    }
    if (submit) box.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); submit(); } });
    const unread = unreadResults(last.attention.recent, ledger);
    if (unread.length && !chatState.drop) {
      parts.push(h("div", { class: "label" }, t("pet.chat.results")),
        h("ul", { class: "pet-results" }, ...unread.slice(0, 5).map((r) => h("li", {}, h("a", { href: `#/jobs/${r.jobId}`, "data-action": "pet-chat-result" }, r.brief || r.title || r.jobId), r.outcome ? h("span", { class: "muted" }, ` · ${plainLine(r.outcome)}`) : null))));
    }
    return parts;
  }

  // ── settings ─────────────────────────────────────────────────────────────────────────────────────────────────
  function setLocal(change) {
    local = normalizeLocalSettings({ ...local, ...change });
    writeStore(LOCAL_KEY, local);
    const view = brain.view();
    const next = new PetBrain(local);
    next.onFocus(brain.pageActive);
    next.onMood(view.mood, view.label, Date.now());
    next.drainEffects();
    next.onUnread(view.unread);
    next.onBudget(view.budget);
    if (view.pose === "crashed") { next.onReachable(false, Date.now()); next.drainEffects(); }
    brain = next;
    render();
  }

  /** The #/pet page: which pet, its size, shown or tucked away, sounds, notifications, sleep, motion. */
  async function settingsView(view, title, signal) {
    let r;
    try { r = await loadPrefs(); } catch (e) { toast(e.message); return; }
    if (signal.aborted) return;
    const preview = (kind, mood = "idle") => {
      const c = h("canvas", { class: "pet-preview", "aria-hidden": "true" });
      const saved = prefs.kind;
      prefs = { ...prefs, kind };
      paint(c, 96, kind, mood, "mood", 0, 0);
      prefs = { ...prefs, kind: saved };
      c.style.width = "48px";
      c.style.height = "48px";
      return c;
    };
    const choose = (kind) => savePrefs({ kind }).then(() => settingsView(view, title, signal)).catch((e) => toast(e.message));
    const kindRow = (kind, name, error) => h("label", { class: `pet-choice${prefs.kind === kind ? " chosen" : ""}${error ? " broken" : ""}` },
      h("input", { type: "radio", name: "pet-kind", value: kind, checked: prefs.kind === kind, disabled: Boolean(error), "data-action": "pet-settings-kind", onchange: () => choose(kind) }),
      error || kind.startsWith("custom:") ? null : preview(kind),
      h("span", {}, name),
      error ? h("span", { class: "muted" }, t("pet.settings.skipped", { reason: error })) : null);
    const check = ({ "data-action": action, text, value, fn }) => h("label", { class: "row" }, h("input", { type: "checkbox", checked: value, "data-action": action, onchange: (e) => fn(e.target.checked) }), text);
    const sleep = h("input", { type: "number", min: SLEEP_MINUTES.min, max: SLEEP_MINUTES.max, value: local.sleepMinutes, "data-action": "pet-settings-sleep", "aria-label": t("pet.settings.sleep"), onchange: (e) => { setLocal({ sleepMinutes: e.target.value }); e.target.value = local.sleepMinutes; } });
    const sizeSel = h("select", { "data-action": "pet-settings-size", "aria-label": t("pet.settings.size"), onchange: (e) => savePrefs({ size: Number(e.target.value) }).catch((x) => toast(x.message)) },
      ...SIZES.map((s) => h("option", { value: s, selected: prefs.size === s }, s === 72 ? t("pet.settings.size72") : t("pet.settings.size96"))));
    const notifyBox = check({ "data-action": "pet-settings-notify", text: t("pet.settings.notify"), value: local.notify, fn: async (on) => {
      if (on && typeof Notification !== "undefined" && Notification.permission === "default") {
        try { await Notification.requestPermission(); } catch { /* refused */ }
      }
      setLocal({ notify: on });
      if (on && typeof Notification !== "undefined" && Notification.permission === "denied") toast(t("pet.settings.notifyBlocked"));
    } });
    const budgetBox = h("input", { type: "text", inputmode: "decimal", size: 10, value: prefs.budgetUsd ?? "", placeholder: t("pet.settings.budgetNone"), "data-action": "pet-settings-budget", "aria-label": t("pet.settings.budget"),
      onchange: (e) => {
        const raw = e.target.value.trim();
        const value = raw === "" ? null : parseThreshold(raw);
        if (raw !== "" && value === null) { toast(t("pet.settings.budgetBad")); e.target.value = prefs.budgetUsd ?? ""; return; }
        savePrefs({ budgetUsd: value }).then(() => { lastDoctor = 0; checkBudget(); }).catch((x) => toast(x.message));
      } });
    view.replaceChildren(
      title(t("pet.settings.title"), "pet"),
      h("p", { class: "muted" }, t("pet.settings.blurb")),
      h("section", { class: "card" },
        h("div", { class: "label" }, t("pet.settings.which")),
        h("div", { class: "pet-choices" }, ...KINDS.map((k) => kindRow(k, t(`pet.kind.${k}`), null)), ...(r.custom ?? []).map((p) => kindRow(p.id, p.name, p.error))),
        h("p", { class: "muted" }, t("pet.settings.customHint"), h("code", {}, petsRoot || "~/.reckon/pets"))),
      h("section", { class: "card" },
        check({ "data-action": "pet-settings-shown", text: t("pet.settings.shown"), value: prefs.shown, fn: (on) => savePrefs({ shown: on }).catch((e) => toast(e.message)) }),
        h("label", { class: "row" }, t("pet.settings.size"), sizeSel),
        check({ "data-action": "pet-settings-sounds", text: t("pet.settings.sounds"), value: local.sounds, fn: (on) => { setLocal({ sounds: on }); if (on) play("waiting"); } }),
        notifyBox,
        h("label", { class: "row" }, t("pet.settings.sleep"), sleep),
        check({ "data-action": "pet-settings-motion", text: t("pet.settings.motion"), value: local.reducedMotion, fn: (on) => setLocal({ reducedMotion: on }) }),
        check({ "data-action": "pet-settings-desktop", text: t("pet.settings.desktop"), value: Boolean(prefs.desktop), fn: (on) => savePrefs({ desktop: on }).then(() => toast(t(on ? "pet.settings.desktopOn" : "pet.settings.desktopOff"))).catch((e) => toast(e.message)) }),
        h("label", { class: "row" }, t("pet.settings.budget"), budgetBox, h("span", { class: "muted" }, t("pet.settings.budgetHint"))),
        h("div", { class: "row" },
          h("button", { type: "button", "data-action": "pet-settings-seen", onclick: () => seenAll().then(() => toast(t("pet.settings.seenDone"))) }, t("pet.menu.seen")),
          h("button", { type: "button", "data-action": "pet-settings-place", onclick: () => { writeStore(PLACE_KEY, null); place(); } }, t("pet.settings.resetPlace")))),
      h("section", { class: "card" },
        h("div", { class: "label" }, t("pet.settings.moods")),
        h("div", { class: "pet-choices" }, ...["idle", "thinking", "working", "waiting", "done", "failed", "cancelled", "needs-setup"].map((m) => h("div", { class: "pet-choice" }, preview(prefs.kind, m), h("span", {}, t(`pet.mood.${m}`)))))));
  }

  return {
    /** Starts polling and animating once the page is signed in. */
    start() {
      if (started) return;
      started = true;
      loadPrefs().catch(() => {}).finally(() => { poll(); setInterval(poll, POLL_MS); setInterval(animate, FRAME_MS); setInterval(() => { brain.onTick(Date.now()); }, 15_000); });
    },
    /** The route changed: a job page that shows a finished result marks it seen. */
    route() {
      closeMenu();
      think();
    },
    settingsView,
    icon,
    reload: () => loadPrefs().then(() => render())
  };
}
