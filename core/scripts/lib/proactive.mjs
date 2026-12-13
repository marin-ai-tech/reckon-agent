// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-21, v3.203.0: dsh-superagent6337fc8 observes effects before admission.
// Automation here only deposits a local attention receipt. It has no executor,
// command, provider, external delivery or operator-steering capability.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { resolveStateDir } from "./state.mjs";
import { resolveWorkspaceRoot } from "./workspace.mjs";

export const PROACTIVE_RULES = Object.freeze(["question-waiting", "run-failed", "result-ready"]);
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const idOK = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const fail = reason => { throw new Error("proactive-" + reason); };
const integer = (n, low, high) => Number.isSafeInteger(n) && n >= low && n <= high;
const MAX_RECORDS = 512, MAX_BYTES = 512 * 1024;
const defaults = () => Object.fromEntries(PROACTIVE_RULES.map(rule => [rule, { limit: 3, cooldownMinutes: 30 }]));
const signature = (data, rule) => hash(data.policy.rules[rule]);

export class ProactivePolicy {
  constructor(cwd, { now = () => Date.now() } = {}) {
    this.workspace = fs.realpathSync(resolveWorkspaceRoot(cwd));
    this.dir = path.join(resolveStateDir(this.workspace), "proactive");
    this.file = path.join(this.dir, "ledger.json");
    this.now = now;
  }
  checkPath() {
    // Check ancestors too: the model must not redirect a private side channel
    // into project files through a link at the workspace-state directory.
    let at = this.dir;
    while (true) {
      if (fs.existsSync(at) && fs.lstatSync(at).isSymbolicLink()) fail("linked-state");
      const parent = path.dirname(at); if (parent === at) break; at = parent;
    }
    if (fs.existsSync(this.file) && fs.lstatSync(this.file).isSymbolicLink()) fail("linked-state");
  }
  read() {
    this.checkPath();
    if (!fs.existsSync(this.file)) return { v: 1, workspace: this.workspace,
      policy: { revision: 0, mode: "off", rules: defaults(), approved: {} }, decisions: [], usage: {} };
    if (fs.statSync(this.file).size > MAX_BYTES) fail("invalid-ledger");
    let data; try { data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { fail("invalid-ledger"); }
    const p = data?.policy;
    if (data?.v !== 1 || data.workspace !== this.workspace || !p || !integer(p.revision, 0, Number.MAX_SAFE_INTEGER - 1) ||
        !["off", "observe", "auto"].includes(p.mode) || !p.rules || !p.approved || !Array.isArray(data.decisions) || data.decisions.length > MAX_RECORDS ||
        !data.usage || typeof data.usage !== "object" || Array.isArray(data.usage)) fail("invalid-ledger");
    if (Object.keys(p.rules).length !== PROACTIVE_RULES.length || Object.keys(p.approved).some(rule => !PROACTIVE_RULES.includes(rule))) fail("invalid-ledger");
    for (const rule of PROACTIVE_RULES) {
      const r = p.rules[rule], u = data.usage[rule];
      if (!r || !integer(r.limit, 1, 20) || !integer(r.cooldownMinutes, 0, 1440) ||
          (own(p.approved, rule) && p.approved[rule] !== signature(data, rule))) fail("invalid-ledger");
      if (u && (!integer(u.day, 0, Number.MAX_SAFE_INTEGER) || !integer(u.count, 0, 20) || !integer(u.last, 0, Number.MAX_SAFE_INTEGER))) fail("invalid-ledger");
    }
    const seen = new Set();
    for (const d of data.decisions) {
      if (!d || !/^[a-f0-9]{64}$/.test(d.id) || seen.has(d.id) || !idOK(d.job) || !PROACTIVE_RULES.includes(d.rule) ||
          !/^[a-f0-9]{64}$/.test(d.signature) || !integer(d.at, 0, Number.MAX_SAFE_INTEGER) ||
          !integer(d.policyRevision, 0, p.revision) || !["observe", "auto"].includes(d.mode) || d.outcome === "notified" && d.mode !== "auto" ||
          !["would-notify", "notified", "suppressed-budget", "suppressed-cooldown"].includes(d.outcome) ||
          (d.rating != null && !["helpful", "noise"].includes(d.rating)) || (d.seen != null && typeof d.seen !== "boolean")) fail("invalid-ledger");
      seen.add(d.id);
    }
    return data;
  }
  write(data) {
    const body = JSON.stringify(data) + "\n";
    if (Buffer.byteLength(body) > MAX_BYTES) fail("ledger-full");
    const tmp = this.file + "." + randomUUID() + ".tmp";
    try {
      const fd = fs.openSync(tmp, "wx", 0o600);
      try { fs.writeFileSync(fd, body); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, this.file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  update(fn) {
    this.checkPath(); fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); this.checkPath();
    let fd; const lock = path.join(this.dir, "ledger.lock");
    try { fd = fs.openSync(lock, "wx", 0o600); } catch (e) { if (e.code === "EEXIST") fail("busy-or-interrupted-lock"); throw e; }
    try { const data = this.read(), result = fn(data); this.write(data); return result; }
    finally { fs.closeSync(fd); fs.unlinkSync(lock); }
  }
  expected(data, revision) { if (revision !== data.policy.revision) fail("stale-policy"); }
  status() {
    this.checkPath();
    if (fs.existsSync(path.join(this.dir, "ledger.lock"))) fail("busy-or-interrupted-lock");
    const data = this.read();
    const measurements = Object.fromEntries(PROACTIVE_RULES.map(rule => {
      const samples = data.decisions.filter(d => d.rule === rule && d.signature === signature(data, rule) && d.outcome === "would-notify");
      const helpful = samples.filter(d => d.rating === "helpful").length, noise = samples.filter(d => d.rating === "noise").length;
      return [rule, { observed: samples.length, helpful, noise, labelled: helpful + noise, unlabelled: samples.length - helpful - noise,
        noiseRate: helpful + noise ? noise / (helpful + noise) : null,
        attention: { simulated: data.decisions.filter(d => d.rule === rule && d.outcome === "would-notify").length,
          queued: data.decisions.filter(d => d.rule === rule && d.outcome === "notified").length,
          suppressed: data.decisions.filter(d => d.rule === rule && d.outcome.startsWith("suppressed-")).length },
        eligible: helpful + noise >= 3 && helpful / (helpful + noise) >= 0.8 }];
    }));
    return { v: 1, scope: "local-attention-only", policy: data.policy, measurements, usage: data.usage,
      capacity: { used: data.decisions.length, max: MAX_RECORDS },
      decisions: data.decisions, notifications: data.decisions.filter(d => d.outcome === "notified" && d.seen !== true) };
  }
  configure({ revision, mode, rule, limit, cooldownMinutes, approveRevision } = {}) {
    this.update(data => {
      this.expected(data, revision);
      if (mode != null && !["off", "observe", "auto"].includes(mode)) fail("invalid-mode");
      if (rule != null && !PROACTIVE_RULES.includes(rule)) fail("invalid-rule");
      const changed = limit != null || cooldownMinutes != null;
      if (changed && (!rule || (limit != null && !integer(limit, 1, 20)) || (cooldownMinutes != null && !integer(cooldownMinutes, 0, 1440)))) fail("invalid-budget");
      if (approveRevision != null && mode !== "auto") fail("approval-requires-auto");
      if (mode === "auto") {
        if (changed || !rule || approveRevision !== revision) fail("explicit-approval-required");
        const samples = data.decisions.filter(d => d.rule === rule && d.signature === signature(data, rule) && d.outcome === "would-notify" && d.rating);
        if (samples.length < 3 || samples.filter(d => d.rating === "helpful").length / samples.length < 0.8) fail("insufficient-observations");
        data.policy.approved[rule] = signature(data, rule); data.policy.mode = "auto";
      } else {
        if (mode == null && !changed) fail("empty-config");
        if (changed) {
          data.policy.rules[rule] = { ...data.policy.rules[rule], ...(limit != null ? { limit } : {}), ...(cooldownMinutes != null ? { cooldownMinutes } : {}) };
          // A changed budget or mode never carries yesterday's automation grant.
          data.policy.approved = {};
          data.policy.mode = mode ?? (data.policy.mode === "off" ? "off" : "observe");
        } else { data.policy.mode = mode; data.policy.approved = {}; }
      }
      data.policy.revision++;
    });
    return this.status();
  }
  rate({ revision, decision, value }) {
    this.update(data => {
      this.expected(data, revision);
      if (!["helpful", "noise"].includes(value)) fail("invalid-rating");
      const d = data.decisions.find(row => row.id === decision);
      if (!d || d.outcome !== "would-notify" || d.signature !== signature(data, d.rule)) fail("not-observation");
      // Corrections replace the label; repeat clicks do not fabricate samples.
      d.rating = value;
    }); return this.status();
  }
  acknowledge({ decision }) {
    this.update(data => {
      const d = data.decisions.find(row => row.id === decision);
      if (!d || d.outcome !== "notified") fail("not-notification");
      d.seen = true;
    }); return this.status();
  }
  event({ rule, job, key }) {
    // Off is genuinely inactive, including no directory/lock creation.
    if (this.read().policy.mode === "off") return { outcome: "off" };
    if (!PROACTIVE_RULES.includes(rule) || !idOK(job) || typeof key !== "string" || !key || key.length > 2048) fail("invalid-event");
    return this.update(data => {
      if (data.policy.mode === "off") return { outcome: "off" };
      const id = hash([rule, job, key]), old = data.decisions.find(d => d.id === id);
      if (old) return { ...old, replay: true };
      // Never evict deduplication or spend records to make room for new effects.
      if (data.decisions.length >= MAX_RECORDS) fail("ledger-full");
      const at = this.now(); if (!integer(at, 0, Number.MAX_SAFE_INTEGER)) fail("invalid-clock");
      const day = Math.floor(at / 86400000), r = data.policy.rules[rule], u = data.usage[rule];
      if (u && (day < u.day || at < u.last)) fail("clock-regressed");
      const count = u?.day === day ? u.count : 0;
      let outcome;
      if (count >= r.limit) outcome = "suppressed-budget";
      else if (u && at - u.last < r.cooldownMinutes * 60000) outcome = "suppressed-cooldown";
      else {
        const approved = data.policy.mode === "auto" && data.policy.approved[rule] === signature(data, rule);
        outcome = approved ? "notified" : "would-notify";
        // Simulated and actual effects share the same conservative attention cap.
        data.usage[rule] = { day, count: count + 1, last: at };
      }
      const row = { id, job, rule, at, policyRevision: data.policy.revision, mode: data.policy.mode,
        signature: signature(data, rule), outcome, ...(outcome === "notified" ? { seen: false } : {}) };
      data.decisions.push(row); return row;
    });
  }
}

export function recordProactiveEvent(cwd, event) {
  try { return new ProactivePolicy(cwd).event(event); }
  catch { return { outcome: "unavailable" }; } // Attention failure cannot change task acceptance.
}

/** Closed CLI grammar: events can only originate at persisted engine hooks. */
export function runProactiveCommand(argv, cwd = process.cwd()) {
  const args = [...argv], action = args.shift() ?? "status", options = {};
  const values = new Set(["cwd", "revision", "mode", "rule", "limit", "cooldown-minutes", "approve-revision", "decision", "value"]);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") { if (own(options, "json")) fail("duplicate-option"); options.json = true; continue; }
    const key = args[i].startsWith("--") ? args[i].slice(2) : "";
    if (!values.has(key) || own(options, key) || !args[i + 1] || args[i + 1].startsWith("--")) fail("invalid-option");
    options[key] = args[++i];
  }
  const allowed = { status: [], configure: ["revision", "mode", "rule", "limit", "cooldown-minutes", "approve-revision"], rate: ["revision", "decision", "value"], ack: ["decision"] };
  if (!own(allowed, action) || Object.keys(options).some(k => !["json", "cwd", ...allowed[action]].includes(k))) fail("invalid-action-options");
  const number = key => {
    if (!own(options, key)) return undefined;
    if (!/^\d+$/.test(options[key]) || !Number.isSafeInteger(Number(options[key]))) fail("invalid-number");
    return Number(options[key]);
  };
  const policy = new ProactivePolicy(options.cwd ?? cwd);
  let result;
  if (action === "status") result = policy.status();
  if (action === "configure") result = policy.configure({ revision: number("revision"), mode: options.mode, rule: options.rule, limit: number("limit"), cooldownMinutes: number("cooldown-minutes"), approveRevision: number("approve-revision") });
  if (action === "rate") result = policy.rate({ revision: number("revision"), decision: options.decision, value: options.value });
  if (action === "ack") result = policy.acknowledge({ decision: options.decision });
  return result;
}
