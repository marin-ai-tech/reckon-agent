// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-onboarding (D1, ENG-42): one self-check for `serve doctor`, `GET /api/doctor` and the dashboard's Health view.
// Every check says pass / warn / fail / skipped, why, and one line to fix it. Nothing here reads the API key or the
// token into a detail; every string still goes through the redactor before it leaves.
import fs from "node:fs";
import path from "node:path";

import { getApiKey, formatBalance, API_KEY_ENV } from "./llm.mjs";
import { binaryAvailable } from "./process.mjs";
import { diskStatus, formatBytes } from "./disk-status.mjs";
import { isolationStatus } from "./isolation.mjs";
import { probeSetupApi, setupFailureGuidance } from "./setup-api.mjs";
import { redactSecrets } from "./redact.mjs";
import { isGitWorkTree } from "./serve-workspaces.mjs";
import { hostPort } from "./serve-bind.mjs";
import { autostartPlan, applyAutostart, trayScriptFor } from "./serve-autostart.mjs";

const NODE_MIN = [18, 18];

function keyCommand(platform) {
  if (platform === "win32") return "[Environment]::SetEnvironmentVariable(\"RECKON_API_KEY\", \"<your key>\", \"User\") in PowerShell, then restart the service";
  if (platform === "darwin") return "launchctl setenv RECKON_API_KEY <your key> (and export it in ~/.zshrc), then restart the service";
  return "put RECKON_API_KEY=<your key> in ~/.config/reckon/serve.env (mode 600) or export it, then restart the service";
}

/**
 * Run the checks. `port` and `bind` are the running service's (null when the CLI checks without a service: the card
 * checks are then skipped and say so). `probeApi: false` skips the network call to the provider.
 */
export async function runDoctor({ env = process.env, platform = process.platform, allow = [], missing = [], serveDir = null, port = null, bind = [], probeApi = true, fetchImpl = fetch, autostart = true, trayLastSeenAt } = {}) {
  const checks = [];
  const add = (id, title, status, detail, fix = null) => checks.push({ id, title, status, detail, fix });

  // Node and git
  const [major, minor] = process.versions.node.split(".").map((n) => Number.parseInt(n, 10));
  const nodeOk = major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1]);
  add("node", "Node.js", nodeOk ? "pass" : "fail", `Node ${process.version}`, nodeOk ? null : "install Node.js 18.18 or newer");
  const git = binaryAvailable("git", ["--version"]);
  add("git", "git", git.available ? "pass" : "fail", git.available ? git.detail : `git ${git.detail}`, git.available ? null : "install git and make sure it is on PATH");

  // The key and the provider
  const key = getApiKey(env);
  add("api-key", "API key", key ? "pass" : "fail", key ? `${API_KEY_ENV} is visible to the service` : `${API_KEY_ENV} is not set for the service`, key ? null : keyCommand(platform));
  if (!key) {
    add("api", "Provider API", "skipped", "no API key");
    add("balance", "Account balance", "skipped", "no API key");
  } else if (!probeApi) {
    add("api", "Provider API", "skipped", "not checked in the quick self-check", "run the full self-check to call the provider (free requests only)");
    add("balance", "Account balance", "skipped", "not checked in the quick self-check");
  } else {
    const probe = await probeSetupApi({ env });
    const api = probe.api;
    add("api", "Provider API", api.available ? "pass" : "fail", api.detail, api.available ? null : setupFailureGuidance(api, env));
    const b = probe.balance;
    if (!b) add("balance", "Account balance", "skipped", "the API did not answer");
    else if (b.available === false) add("balance", "Account balance", "fail", "the balance is exhausted; every call would be refused (HTTP 402)", "top up the account at the provider");
    else if (b.available === true) add("balance", "Account balance", "pass", formatBalance(b) ?? "available");
    else add("balance", "Account balance", "warn", `unknown (${b.detail ?? "the provider does not report it"})`);
  }

  // Workspaces
  add("workspaces", "Allowed workspaces", allow.length ? "pass" : "fail", allow.length ? `${allow.length} allowed` : "no workspace is allowed; every task is refused", allow.length ? null : "add a git repository on the dashboard's Setup page, or start the service with --workspace <dir>");
  for (const [i, w] of allow.entries()) {
    const exists = fs.existsSync(w.root);
    const repo = exists && isGitWorkTree(w.root);
    add(`workspace:${i + 1}`, `Workspace ${path.basename(w.root)}`, exists && repo ? "pass" : "fail", exists ? (repo ? w.root : `${w.root} is not a git work tree`) : `${w.root} no longer exists`, exists && repo ? null : "restore the folder, or remove it from the allowed workspaces");
  }
  for (const raw of missing) add(`workspace:missing:${raw}`, `Workspace ${path.basename(raw)}`, "fail", `${raw} (added on the dashboard) no longer exists`, "remove it on the Setup page, or restore the folder");
  for (const w of allow) {
    const disk = await diskStatus(w.root);
    if (disk.level === "fail") add(`disk:${w.root}`, `Disk for ${path.basename(w.root)}`, "fail", `${formatBytes(disk.freeBytes)} free`, "free space on that drive (runs die when it is full)");
    else if (disk.level === "warn") add(`disk:${w.root}`, `Disk for ${path.basename(w.root)}`, "warn", `${formatBytes(disk.freeBytes)} free`);
  }
  if (allow.length && !checks.some((c) => c.id.startsWith("disk:"))) add("disk", "Disk", "pass", "enough free space on every workspace drive");

  // Isolation
  const iso = isolationStatus(env);
  if (iso.mode === "off") add("isolation", "Process isolation", "pass", "off");
  else add("isolation", "Process isolation", iso.available ? "pass" : "fail", iso.available ? `${iso.mode} (${iso.backend ?? "backend"})` : `${iso.mode}: ${iso.reason}`, iso.available ? null : "fix the isolation backend or set RECKON_ISOLATION=off");

  // The token file
  if (serveDir) {
    const tokenFile = path.join(serveDir, "token");
    if (!fs.existsSync(tokenFile)) add("token", "Service token", "warn", "no token yet; the first start creates it");
    else if (platform !== "win32" && (fs.statSync(tokenFile).mode & 0o077) !== 0) add("token", "Service token", "warn", `the token file is readable by others (mode ${(fs.statSync(tokenFile).mode & 0o777).toString(8)})`, `chmod 600 ${tokenFile}`);
    else add("token", "Service token", "pass", "present, readable only by you");
  }

  // The service's own listeners
  const card = async (ip) => {
    const base = `http://${hostPort(ip, port)}`;
    try {
      const r = await fetchImpl(`${base}/.well-known/agent-card.json`, { signal: AbortSignal.timeout(5000) });
      const body = r.ok ? await r.json() : null;
      const url = body?.supportedInterfaces?.[0]?.url;
      return r.ok && url === `${base}/a2a/v1` ? { ok: true, detail: url } : { ok: false, detail: `HTTP ${r.status}${url ? `, card names ${url}` : ""}` };
    } catch (error) {
      return { ok: false, detail: String(error?.cause?.code ?? error?.message ?? error) };
    }
  };
  if (!port) {
    add("card", "Agent Card", "skipped", "the service is not running", "start it with `serve`");
  } else {
    const c = await card("127.0.0.1");
    add("card", "Agent Card (127.0.0.1)", c.ok ? "pass" : "fail", c.detail, c.ok ? null : "restart the service");
    for (const ip of bind) {
      const b = await card(ip);
      add(`bind:${ip}`, `Agent Card (${ip})`, b.ok ? "pass" : "fail", b.detail, b.ok ? null : "check that the address is still on this host and the firewall lets local clients in");
    }
  }

  // Autostart and the tray
  if (autostart) {
    try {
      const plan = autostartPlan({ workspaces: allow.map((w) => w.root), requireWorkspaces: false, stateRoot: serveDir ? path.dirname(serveDir) : undefined, platform, env });
      const st = applyAutostart(plan, "status", { keyVisible: Boolean(key) });
      add("autostart", "Start at logon", st.enabled ? "pass" : "warn", st.enabled ? "on" : "off", st.enabled ? null : "turn it on from the Setup page or with `serve autostart enable`");
    } catch (error) {
      add("autostart", "Start at logon", "skipped", String(error?.message ?? error).slice(0, 200));
    }
  }
  const tray = trayScriptFor(platform);
  if (platform === "darwin") add("tray", "Tray", "skipped", "no menu-bar item on macOS; use the dashboard");
  else if (!tray) add("tray", "Tray", "warn", "the tray script is not in this copy of Reckon");
  // A headless Linux (a server node, `--no-tray` by default since ENG-44) has no tray to miss.
  else if (platform === "linux" && !String(env.DISPLAY ?? "").trim() && !String(env.WAYLAND_DISPLAY ?? "").trim()) add("tray", "Tray", "skipped", "no graphical session here");
  else if (trayLastSeenAt !== undefined) {
    const seen = Number(trayLastSeenAt);
    const trayFresh = Number.isFinite(seen) && (Date.now() - seen) <= 30_000;
    if (trayFresh) add("tray", "Tray", "pass", "running");
    else add("tray", "Tray", "warn", "the tray is not running", platform === "win32" ? "schtasks /Run /TN \"Reckon\\Tray\" or sign out and in" : "start it from the menu or with `serve autostart enable`");
  } else add("tray", "Tray", "pass", "available");

  const clean = (v) => (typeof v === "string" ? redactSecrets(key ? v.split(key).join("***REDACTED***") : v, env) : v);
  const out = checks.map((c) => ({ id: c.id, title: c.title, status: c.status, detail: clean(c.detail), fix: clean(c.fix) }));
  const count = (s) => out.filter((c) => c.status === s).length;
  return { v: 1, ok: count("fail") === 0, at: new Date().toISOString(), counts: { pass: count("pass"), warn: count("warn"), fail: count("fail"), skipped: count("skipped") }, checks: out };
}

/** Plain text for the terminal. */
export function renderDoctor(report) {
  const mark = { pass: "ok  ", warn: "warn", fail: "FAIL", skipped: "skip" };
  const lines = [`Reckon serve self-check: ${report.ok ? "ready" : "needs attention"} (${report.counts.pass} ok, ${report.counts.warn} warn, ${report.counts.fail} fail, ${report.counts.skipped} skipped)`, ""];
  for (const c of report.checks) {
    lines.push(`[${mark[c.status]}] ${c.title}: ${c.detail}`);
    if (c.fix && c.status !== "pass") lines.push(`       fix: ${c.fix}`);
  }
  return `${lines.join("\n")}\n`;
}
