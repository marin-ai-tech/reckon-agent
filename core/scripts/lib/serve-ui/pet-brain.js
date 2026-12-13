// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-pet: what the dashboard's pet shows and does, as pure functions (no DOM), ported from the IntelliJ port's
// PetBrain and adapted to the service. The IDE watched one chat; the service runs many tasks for many agents, so the
// mood summarises the whole service (a question first, then work, then results not yet looked at), "the engine
// stopped" becomes "the service is unreachable", and a result counts as seen when its job page is opened.

import { plainLine } from "./markdown.js";

export const RESULT_LIMIT = 256;
export const SLEEP_MINUTES = { min: 1, max: 120, default: 10 };
const MINUTE_MS = 60_000;

/** The pet's settings that live in this browser; anything malformed reads back as the default. */
export function normalizeLocalSettings(raw) {
  const v = raw && typeof raw === "object" ? raw : {};
  const minutes = Number.parseInt(v.sleepMinutes, 10);
  return {
    sounds: v.sounds === true,
    notify: v.notify !== false,
    sleepMinutes: Number.isFinite(minutes) ? Math.min(SLEEP_MINUTES.max, Math.max(SLEEP_MINUTES.min, minutes)) : SLEEP_MINUTES.default,
    reducedMotion: v.reducedMotion === true
  };
}

// ── results not yet looked at ───────────────────────────────────────────────────────────────────────────────────
// The ledger is { primedAt, seen: { jobId: completedAt } }. A run that ended before the pet first looked never counts
// (history does not create unread results); one that ended later is unread until its job page is opened.

export function normalizeLedger(raw, now = Date.now()) {
  const v = raw && typeof raw === "object" ? raw : {};
  const primedAt = typeof v.primedAt === "string" && Number.isFinite(Date.parse(v.primedAt)) ? v.primedAt : new Date(now).toISOString();
  const seen = {};
  if (v.seen && typeof v.seen === "object") {
    for (const [id, at] of Object.entries(v.seen).slice(-RESULT_LIMIT)) if (typeof at === "string") seen[id] = at;
  }
  return { primedAt, seen };
}

const endedAt = (r) => Date.parse(r?.completedAt ?? "");

/** The runs in `recent` (the attention list's, newest first) that ended after priming and were not looked at. */
export function unreadResults(recent, ledger) {
  const primed = Date.parse(ledger.primedAt);
  return (recent ?? []).filter((r) => r && typeof r.jobId === "string" && Number.isFinite(endedAt(r)) && endedAt(r) > primed && ledger.seen[r.jobId] !== r.completedAt);
}

/** The ledger with `jobId`'s result (ended at `completedAt`) marked seen; at most RESULT_LIMIT entries are kept. */
export function markSeen(ledger, jobId, completedAt) {
  if (typeof jobId !== "string" || typeof completedAt !== "string" || ledger.seen[jobId] === completedAt) return ledger;
  const seen = { ...ledger.seen };
  delete seen[jobId];
  seen[jobId] = completedAt;
  const keys = Object.keys(seen);
  for (const k of keys.slice(0, Math.max(0, keys.length - RESULT_LIMIT))) delete seen[k];
  return { primedAt: ledger.primedAt, seen };
}

/** Every result in `recent` marked seen. */
export function markAllSeen(ledger, recent) {
  let out = ledger;
  for (const r of recent ?? []) if (r && typeof r.completedAt === "string") out = markSeen(out, r.jobId, r.completedAt);
  return out;
}

/** The mood a finished run leaves: done only when it completed and nothing said NOT DONE. */
export function outcomeMood(row) {
  if (!row) return "idle";
  if (row.status === "cancelled") return "cancelled";
  if (row.status === "completed" && !row.notDone) return "done";
  return "failed";
}

/**
 * The service as one mood and a label (an i18n key with its values): a question waiting for the operator first, then
 * running work, then work about to start, then the newest result not yet looked at, then a setup problem, else idle.
 */
export function serviceMood({ status, attention, jobs = [], unread = [], setupFails = 0 }) {
  const questions = attention?.questions ?? [];
  if (questions.length) return { mood: "waiting", label: { key: "pet.say.waiting", values: { n: questions.length, title: questions[0].brief || questions[0].title || questions[0].jobId } } };
  const running = Math.max(Number(status?.queue?.running) || 0, jobs.filter((j) => j.status === "running").length);
  if (running) return { mood: "working", label: { key: "pet.say.working", values: { n: running } } };
  const queued = Math.max(Number(status?.queue?.submitted) || 0, jobs.filter((j) => j.status === "queued").length);
  if (queued) return { mood: "thinking", label: { key: "pet.say.queued", values: { n: queued } } };
  if (unread.length) {
    const mood = outcomeMood(unread[0]);
    const title = unread[0].brief || unread[0].title || unread[0].jobId;
    // v3.231.3 (field: "the pet does not say the short result"): the result's headline, as one plain line.
    const result = plainLine(unread[0].outcome ?? "");
    if (result) return { mood, label: { key: `pet.say.${mood}Result`, values: { title, result } } };
    return { mood, label: { key: `pet.say.${mood}`, values: { title } } };
  }
  if (setupFails > 0) return { mood: "needs-setup", label: { key: "pet.say.setup", values: { n: setupFails } } };
  if (status?.paused) return { mood: "idle", label: { key: "pet.say.paused", values: {} } };
  return { mood: "idle", label: { key: "pet.say.idle", values: {} } };
}

// ── the daily budget guard (PetBudget) ──────────────────────────────────────────────────────────────────────────
/** A typed threshold: a plain non-negative decimal up to 1 000 000 USD; null for anything else. */
export function parseThreshold(text) {
  const s = String(text ?? "").trim();
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(s)) return null;
  const v = Number(s);
  return v <= 1_000_000 ? v : null;
}

export const usd = (v) => (v !== 0 && Math.abs(v) < 0.01 ? `$${Number(v.toFixed(6))}` : `$${v.toFixed(2)}`);

/**
 * Today's spend (the service's metrics for one UTC day: `{ status: known|partial|unknown, knownUsd }`) against the
 * threshold. Worried only on sufficient KNOWN spend: a known day at or over the threshold, or a partial day whose priced
 * part alone reaches it. Anything else is below or unknown, never a healthy $0. These are run estimates, not a bill.
 */
export function budgetDecision(cost, threshold, day) {
  if (threshold === null || threshold === undefined) return { level: "off", worried: false, text: "", day };
  const limit = `threshold ${usd(threshold)}`;
  const note = "an estimate from the run records, not a provider bill";
  if (cost?.status === "known" && Number.isFinite(cost.knownUsd)) {
    const worried = cost.knownUsd >= threshold;
    return { level: worried ? "worried" : "below", worried, text: `${usd(cost.knownUsd)} recorded today (UTC ${day}), ${limit}; ${note}`, day };
  }
  if (cost?.status === "partial" && Number.isFinite(cost.knownUsd) && cost.knownUsd >= threshold) {
    return { level: "worried", worried: true, text: `at least ${usd(cost.knownUsd)} recorded today (UTC ${day}), ${limit}; ${note}`, day };
  }
  return { level: "unknown", worried: false, text: `today's spend is not known (UTC ${day}), ${limit}`, day };
}

// ── the brain ───────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Transitions INTO done, waiting or failed raise a sound (when sounds are on); into waiting or failed while the page is
 * hidden also a notification (when notifications are on), and waiting hops until the page is seen again. The same
 * mood again is no transition. An unreachable service makes the pet fall over (one failure sound per fall); it gets
 * up when the service answers again or the operator touches it. With no change for `sleepMinutes` in idle, done or
 * cancelled the pet falls asleep; any input but a tick wakes it.
 */
export class PetBrain {
  constructor(settings = {}) {
    this.settings = normalizeLocalSettings(settings);
    this.effects = [];
    this.mood = "idle";
    this.label = { key: "pet.say.idle", values: {} };
    this.unread = 0;
    this.hop = false;
    this.pageActive = true;
    this.crashed = false;
    this.sleeping = false;
    this.idleSince = null;
    this.budget = null;
  }

  /** Today's budget decision (budgetDecision); worried only changes the drawing and the label, never the mood. */
  onBudget(decision) {
    this.budget = decision && decision.level !== "off" ? decision : null;
  }

  onMood(mood, label, now) {
    if (!mood) return;
    this.wake(now);
    this.label = label ?? { key: "", values: {} };
    if (mood === this.mood) return;
    this.mood = mood;
    this.hop = false;
    if (mood === "done") this.sound("done");
    else if (mood === "waiting") {
      this.sound("waiting");
      if (!this.pageActive) { this.hop = true; this.notify("waiting"); }
    } else if (mood === "failed") {
      this.sound("failed");
      if (!this.pageActive) this.notify("failed");
    }
  }

  onUnread(count) {
    this.unread = Math.max(0, Math.min(99, Math.floor(Number(count) || 0)));
  }

  /** The service answered (true) or did not (false). */
  onReachable(reachable, now) {
    if (reachable) {
      if (this.crashed) { this.crashed = false; this.wake(now); }
      return;
    }
    this.wake(now);
    if (!this.crashed) { this.crashed = true; this.sound("failed"); }
  }

  /** The page became visible and focused (true) or not; seeing it again stops the attention hop. */
  onFocus(active) {
    this.pageActive = Boolean(active);
    if (this.pageActive) this.hop = false;
  }

  /** The clock: starts the idle timer if needed and puts the pet to sleep when it has run out. Never wakes it. */
  onTick(now) {
    if (this.idleSince === null) { this.idleSince = now; return; }
    if (this.sleeping || this.crashed || !["idle", "done", "cancelled"].includes(this.mood)) return;
    if (now - this.idleSince >= this.settings.sleepMinutes * MINUTE_MS) this.sleeping = true;
  }

  /** A click, a menu choice, a drag: wakes the pet. It stays down while the service is still unreachable. */
  onUserInteraction(now) {
    this.wake(now);
  }

  view() {
    return { mood: this.mood, pose: this.crashed ? "crashed" : this.sleeping ? "sleeping" : "mood", label: this.crashed ? { key: "pet.say.down", values: {} } : this.label, unread: this.unread, hop: this.hop, worried: Boolean(this.budget?.worried) && !this.crashed, budget: this.budget };
  }

  /** The effects raised since the last call, in order; then the list is empty. */
  drainEffects() {
    const out = this.effects;
    this.effects = [];
    return out;
  }

  wake(now) {
    this.sleeping = false;
    this.idleSince = Number.isFinite(now) ? now : null;
  }

  sound(name) {
    if (this.settings.sounds) this.effects.push({ type: "sound", name });
  }

  notify(name) {
    if (this.settings.notify) this.effects.push({ type: "notify", name });
  }
}

// ── sounds ──────────────────────────────────────────────────────────────────────────────────────────────────────
// The IDE's three synthesised sounds (PetSounds), as notes the page plays through Web Audio: a two-note rising chime
// for done, one soft ping for waiting, a low falling thud for a failure. No audio files.
export const SOUNDS = {
  done: [{ hz: 880, seconds: 0.12, tau: 0.035, peak: 0.7 }, { hz: 1320, seconds: 0.12, tau: 0.045, peak: 0.7 }],
  waiting: [{ hz: 1046, seconds: 0.15, tau: 0.05, peak: 0.45 }],
  failed: [{ hz: 110, seconds: 0.22, tau: 0.08, peak: 0.9, thud: true }]
};

/** The sound's samples in -1..1 at `rate` Hz, scaled by `volume` (0..1): quick attack, exponential decay, short release. */
export function synth(name, rate = 22050, volume = 0.5) {
  const notes = SOUNDS[name];
  if (!notes) return new Float32Array(0);
  const v = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
  const parts = notes.map(({ hz, seconds, tau, peak, thud }) => {
    const n = Math.round(seconds * rate);
    const release = Math.round(0.008 * rate);
    const out = new Float32Array(n);
    let phase = 0;
    for (let i = 0; i < n; i += 1) {
      const t = i / rate;
      const f = thud ? hz * (0.5 + 0.5 * Math.exp(-t / 0.04)) : hz;
      phase += (2 * Math.PI * f) / rate;
      let env = t < 0.005 ? t / 0.005 : Math.exp(-(t - 0.005) / tau);
      if (i >= n - release) env *= (n - 1 - i) / release;
      out[i] = Math.max(-v, Math.min(v, peak * env * ((Math.sin(phase) + 0.25 * Math.sin(2 * phase)) / 1.25) * v));
    }
    return out;
  });
  const all = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}
