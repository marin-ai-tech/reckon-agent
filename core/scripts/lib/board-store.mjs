// SPDX-License-Identifier: AGPL-3.0-or-later
// board-intake (ENG-21/22): the board's private state and its command. Each file has one writer: the command writes
// config.json, ratings.json and requests/; the service writes items/ and decisions.json. So neither needs a lock.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { resolveStateDir, resolveStateRoot } from "./state.mjs";
import { resolveWorkspaceRoot } from "./workspace.mjs";

const MAX_DECISIONS = 500;
export const RATING_FLOOR = Object.freeze({ rated: 3, good: 0.8 });
export const BLOCKED_LABEL = "reckon:blocked";
export const WORKING_LABEL = "reckon:working";
export const MODES = Object.freeze(["off", "observe", "auto"]);
const DEFAULTS = Object.freeze({
  remote: "origin", base: "main", label: "reckon:ready", approvers: [], checks: {}, setup: null, forbidden: [".github/"],
  maxUsd: 2, timeoutMinutes: 60, dailyTasks: 3, dailyUsd: 6, maxRevisions: 2
});
const fail = (code, detail = "") => { throw new Error(`board-${code}${detail ? `: ${detail}` : ""}`); };

/** What an approval is bound to: every setting, and neither the mode nor the revision number. */
export function configSignature(config) {
  const { v, revision, mode, approved, ...rest } = config;
  return createHash("sha256").update(JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)))).digest("hex");
}

const name = (v, re) => typeof v === "string" && v.length <= 200 && re.test(v);
const number = (v, low, high, whole) => Number.isFinite(v) && v >= low && v <= high && (!whole || Number.isInteger(v));
function checkConfig(c) {
  if (c?.v !== 1 || !Number.isSafeInteger(c.revision) || !MODES.includes(c.mode)) fail("invalid-config");
  if (!name(c.repo, /^[\w.-]+\/[\w.-]+$/)) fail("invalid-repo", "use owner/name");
  for (const key of ["remote", "base"]) if (!name(c[key], /^[A-Za-z0-9][\w./-]*$/) || c[key].includes("..")) fail(`invalid-${key}`);
  if (!name(c.label, /^[^,\r\n]{1,50}$/) || [BLOCKED_LABEL, WORKING_LABEL].includes(c.label.toLowerCase())) fail("invalid-label");
  if (!Array.isArray(c.approvers) || c.approvers.length > 20 || !c.approvers.every((a) => name(a, /^[A-Za-z0-9-]{1,39}$/))) fail("invalid-approver");
  const checks = Object.entries(c.checks ?? {});
  if (checks.length < 1 || checks.length > 8 || !checks.every(([k, v]) => /^[\w-]{1,40}$/.test(k) && typeof v === "string" && v.trim() && v.length <= 2000)) fail("invalid-check", "at least one --check name=command");
  if (c.setup !== null && (typeof c.setup !== "string" || !c.setup.trim() || c.setup.length > 2000)) fail("invalid-setup");
  if (!Array.isArray(c.forbidden) || c.forbidden.length > 32 || !c.forbidden.every((p) => name(p, /^[^*?[\]\r\n-][^*?[\]\r\n]*$/) && !path.isAbsolute(p))) fail("invalid-forbidden", "use relative files or folders, without wildcards");
  if (!number(c.maxUsd, 0.01, 100) || !number(c.dailyUsd, 0.01, 1000) || !number(c.timeoutMinutes, 1, 720, true) || !number(c.dailyTasks, 1, 50, true) || !number(c.maxRevisions, 0, 5, true)) fail("invalid-limit");
  if (c.maxUsd > c.dailyUsd) fail("invalid-limit", "one run's cap is above the daily limit");
  return c;
}

export class BoardStore {
  constructor(cwd) {
    this.workspace = fs.realpathSync(resolveWorkspaceRoot(cwd));
    this.dir = path.join(resolveStateDir(this.workspace), "board");
  }
  file(...parts) { return path.join(this.dir, ...parts); }
  readJson(file, fallback) {
    // The state folder is outside the project, so a link here is not ours.
    for (const at of [this.dir, path.dirname(file), file]) if (fs.existsSync(at) && fs.lstatSync(at).isSymbolicLink()) fail("linked-state");
    if (!fs.existsSync(file)) return fallback;
    try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fail("unreadable-state", path.basename(file)); }
  }
  writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      const fd = fs.openSync(tmp, "wx", 0o600);
      try { fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  list(folder) { return fs.existsSync(this.file(folder)) ? fs.readdirSync(this.file(folder)).filter((f) => f.endsWith(".json")).sort() : []; }

  config() {
    const c = this.readJson(this.file("config.json"), null);
    return c ? checkConfig(c) : null;
  }
  item(n) { return this.readJson(this.file("items", `${n}.json`), null); }
  items() { return this.list("items").map((f) => this.readJson(this.file("items", f), null)).filter(Boolean).sort((a, b) => a.issue - b.issue); }
  saveItem(item) { item.updatedAt = new Date().toISOString(); this.writeJson(this.file("items", `${item.issue}.json`), item); }
  decisions() { return this.readJson(this.file("decisions.json"), []); }
  /** Record a decision once per id. The oldest ones leave at the bound; the items themselves are never pruned. */
  decide(row) {
    const rows = this.decisions();
    if (rows.some((r) => r.id === row.id)) return false;
    this.writeJson(this.file("decisions.json"), [...rows, { ...row, at: new Date().toISOString() }].slice(-MAX_DECISIONS));
    return true;
  }
  ratings() { return this.readJson(this.file("ratings.json"), {}); }
  requests() { return this.list("requests").map((f) => ({ file: this.file("requests", f), ...this.readJson(this.file("requests", f), {}) })); }
  request(kind, issue) { this.writeJson(this.file("requests", `${Date.now()}-${randomUUID().slice(0, 8)}.json`), { v: 1, kind, issue }); }

  measurement(config = this.config()) {
    const ratings = this.ratings();
    const seen = this.decisions().filter((d) => d.outcome === "would-take" && d.signature === configSignature(config));
    const good = seen.filter((d) => ratings[d.id] === "good").length;
    const bad = seen.filter((d) => ratings[d.id] === "bad").length;
    const rated = good + bad;
    return { observed: seen.length, good, bad, unrated: seen.length - rated, eligible: rated >= RATING_FLOOR.rated && good / rated >= RATING_FLOOR.good };
  }

  /** Runs and money of one UTC day. A run with no recorded cost counts with its whole cap. */
  usage(now = new Date()) {
    const day = now.toISOString().slice(0, 10);
    const runs = this.items().flatMap((i) => i.runs ?? []).filter((r) => String(r.at).startsWith(day));
    return { day, tasks: runs.filter((r) => r.kind === "task").length, usd: runs.reduce((sum, r) => sum + (Number.isFinite(r.costUsd) ? r.costUsd : r.reservedUsd), 0) };
  }

  status() {
    const config = this.config();
    if (!config) return { v: 1, configured: false, workspace: this.workspace };
    const ratings = this.ratings();
    return {
      v: 1, configured: true, workspace: this.workspace, config, measurement: this.measurement(config), usage: this.usage(),
      serviceRunning: serviceRunning(),
      waiting: this.requests().map(({ kind, issue }) => ({ kind, issue })),
      items: this.items().map(({ issue, title, state, reason, attempt, revisions, prUrl, taskId, lastError, updatedAt, epic, noteIds }) => ({ issue, title, state, reason: reason ?? null, attempt, revisions, prUrl: prUrl ?? null, taskId: taskId ?? null, epic: epic ?? null, findings: noteIds?.length ?? 0, lastError: lastError ?? null, updatedAt })),
      decisions: this.decisions().slice(-50).map((d) => ({ ...d, rating: ratings[d.id] ?? null }))
    };
  }

  expect(config, revision) {
    if (!config) fail("not-configured");
    if (revision !== config.revision) fail("stale-revision", `the current revision is ${config.revision}`);
  }
  configure(changes, revision) {
    const old = this.config();
    if (old) this.expect(old, revision);
    const next = checkConfig({ v: 1, ...DEFAULTS, mode: "off", ...old, ...changes, revision: (old?.revision ?? 0) + 1, approved: null });
    // A changed setting never carries the approval of the old ones.
    if (next.mode === "auto") next.mode = "observe";
    this.writeJson(this.file("config.json"), next);
    return this.status();
  }
  mode(mode, revision, approveRevision) {
    const config = this.config();
    this.expect(config, revision);
    if (!MODES.includes(mode)) fail("invalid-mode");
    if (mode !== "off" && !config.approvers.length) fail("no-approver", "a rule needs at least one --approver");
    if (mode === "auto") {
      if (approveRevision !== revision) fail("explicit-approval-required", "--approve-revision must name the current revision");
      if (!this.measurement(config).eligible) fail("insufficient-observations", `rate at least ${RATING_FLOOR.rated} observed issues, ${RATING_FLOOR.good * 100}% of them good`);
    }
    this.writeJson(this.file("config.json"), { ...config, mode, revision: config.revision + 1, approved: mode === "auto" ? configSignature(config) : null });
    return this.status();
  }
  rate(id, value) {
    if (!["good", "bad"].includes(value)) fail("invalid-rating", "use good or bad");
    if (!this.decisions().some((d) => d.id === id && d.outcome === "would-take")) fail("not-an-observation");
    this.writeJson(this.file("ratings.json"), { ...this.ratings(), [id]: value });
    return this.status();
  }
}

export const mayRunByRule = (config) => config.mode === "auto" && config.approved === configSignature(config);

const LISTS = new Set(["approver", "check", "forbidden"]);
const OPTIONS = {
  status: [],
  configure: ["revision", "repo", "remote", "base", "label", "approver", "check", "setup", "forbidden", "max-usd", "timeout-minutes", "daily-tasks", "daily-usd", "max-revisions"],
  mode: ["revision", "approve-revision"], take: [], drop: [], rate: []
};
const POSITIONALS = { status: 0, configure: 0, mode: 1, take: 1, drop: 1, rate: 2 };

/** A closed grammar: an unknown or repeated option is refused, never ignored. */
export function runBoardCommand(argv, cwd = process.cwd()) {
  const [action = "status", ...rest] = argv[0]?.startsWith("--") ? ["status", ...argv] : argv;
  if (!Object.hasOwn(OPTIONS, action)) fail("unknown-action", action);
  const options = {}, words = [];
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === "--json") continue;
    if (!rest[i].startsWith("--")) { words.push(rest[i]); continue; }
    const key = rest[i].slice(2), value = rest[i + 1];
    if (!["cwd", ...OPTIONS[action]].includes(key) || value === undefined) fail("invalid-option", rest[i]);
    if (LISTS.has(key)) (options[key] ??= []).push(value);
    else if (Object.hasOwn(options, key)) fail("repeated-option", rest[i]);
    else options[key] = value;
    i += 1;
  }
  if (words.length !== POSITIONALS[action]) fail("invalid-arguments");
  const num = (key) => {
    if (options[key] === undefined) return undefined;
    const n = Number(options[key]);
    return options[key].trim() && Number.isFinite(n) ? n : fail("invalid-number", key);
  };
  const store = new BoardStore(options.cwd ?? cwd);
  if (action === "status") return store.status();
  if (action === "mode") return store.mode(words[0], num("revision"), num("approve-revision"));
  if (action === "rate") return store.rate(words[0], words[1]);
  if (action === "take" || action === "drop") {
    const issue = Number(words[0].replace(/^#/, ""));
    if (!Number.isSafeInteger(issue) || issue < 1) fail("invalid-issue");
    if (!store.config()) fail("not-configured");
    store.request(action, issue);
    return store.status();
  }
  const changes = {
    repo: options.repo, remote: options.remote, base: options.base, label: options.label, approvers: options.approver, forbidden: options.forbidden,
    setup: options.setup === "" ? null : options.setup,
    checks: options.check && Object.fromEntries(options.check.map((c) => (c.includes("=") ? [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)] : fail("invalid-check", c)))),
    maxUsd: num("max-usd"), timeoutMinutes: num("timeout-minutes"), dailyTasks: num("daily-tasks"), dailyUsd: num("daily-usd"), maxRevisions: num("max-revisions")
  };
  const given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
  if (!Object.keys(given).length) fail("empty-config");
  return store.configure(given, num("revision"));
}

function serviceRunning() {
  try {
    process.kill(JSON.parse(fs.readFileSync(path.join(resolveStateRoot(), "serve", "serve.json"), "utf8")).pid, 0);
    return true;
  } catch (error) { return error.code === "EPERM"; }
}

export function renderBoard(s) {
  if (!s.configured) return "No board is configured for this workspace. Start with `board configure --repo owner/name --check tests=\"npm test\"`.";
  const c = s.config, m = s.measurement;
  return [
    `Board ${c.repo} (${c.base}): mode ${c.mode}, revision ${c.revision}`,
    `Label ${c.label}; approvers: ${c.approvers.join(", ") || "none"}; checks: ${Object.keys(c.checks).join(", ")}`,
    `Today: ${s.usage.tasks} of ${c.dailyTasks} tasks, $${s.usage.usd.toFixed(2)} of $${c.dailyUsd} (at most $${c.maxUsd} a run)`,
    `Observed: ${m.observed}; good ${m.good}, bad ${m.bad}, not rated ${m.unrated}${m.eligible ? "; auto may be approved" : ""}`,
    ...s.waiting.map((w) => `Waiting for the service${s.serviceRunning ? "" : " (it is not running; start it with `serve`)"}: ${w.kind} #${w.issue}`),
    ...s.items.map((i) => `#${i.issue}${i.epic ? ` (epic #${i.epic})` : ""} ${i.state}${i.reason ? ` (${i.reason})` : ""}: ${i.title}${i.prUrl ? ` ${i.prUrl}` : ""}${i.lastError ? `\n    last error: ${i.lastError}` : ""}`),
    ...s.decisions.filter((d) => d.outcome !== "taken").slice(-10).map((d) => `${d.id} #${d.issue} ${d.outcome}${d.rating ? ` [${d.rating}]` : ""}: ${d.title}`)
  ].join("\n");
}
