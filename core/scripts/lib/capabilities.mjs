// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.188.0 (PORT-3/IDE-5): one discovery report; setup keeps its legacy fields for existing hosts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getApiKey, formatBalance, API_KEY_ENV, ENGINE_MODELS } from "./llm.mjs";
import { binaryAvailable } from "./process.mjs";
import { getConfig } from "./state.mjs";
import { resolveWorkspaceRoot } from "./workspace.mjs";
import { getRuntimeStatus } from "./job-control.mjs";
import { diskStatus, formatBytes, readyWithDisk } from "./disk-status.mjs";
import { redactSecrets } from "./redact.mjs";
import { GATE_PRESETS } from "./gate.mjs";
import { METHODS } from "./methodology.mjs";
import { probeSetupApi, setupFailureGuidance } from "./setup-api.mjs";
import { isolationStatus } from "./isolation.mjs";

export async function buildCapabilities(cwd, { actionsTaken = [], skipApiCheck = false, env = process.env } = {}) {
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  const nodeStatus = { available: true, detail: process.version, executable: process.execPath };
  const apiKey = getApiKey(env);
  const auth = apiKey
    ? { detail: "set", set: true }
    : { detail: `${API_KEY_ENV} is not set`, set: false };
  const probe = skipApiCheck
    ? { api: { checked: false, available: null, detail: "skipped (offline discovery)" }, balance: null }
    : await probeSetupApi({ env });
  const api = probe.api;
  // v3.164.0 (adopted from coddy-agent's usage panel): the money on the account, beside the reachability line —
  // one free GET, only when the endpoint answered. A provider without the route says so and is not a failure.
  // v3.198.0: transient GET recovery shares Setup's original deadline; unsupported balance remains unknown.
  const balance = probe.balance;
  const config = getConfig(workspaceRoot);
  // v3.187.0 (chat-polish, IDE-6): free space on the workspace drive (statfs of the workspace root, not of
  // process.cwd()). It can only take `ready` away (below 200 MiB), never give it.
  const disk = await diskStatus(workspaceRoot);

  const nextSteps = [];
  if (!apiKey) {
    if (process.platform === "win32") {
      nextSteps.push("Set RECKON_API_KEY: `setx RECKON_API_KEY <your-key>` and reopen the shell.");
    } else {
      nextSteps.push("Set RECKON_API_KEY: `export RECKON_API_KEY=<your-key>` (add it to your shell profile to persist).");
    }
    nextSteps.push("Get a key from https://platform.deepseek.com/api_keys");
  } else if (api.checked && !api.available) {
    nextSteps.push(`API check failed: ${api.detail}. ${setupFailureGuidance(api, env)}`);
  } else if (balance?.available === false) {
    nextSteps.push("The account balance is exhausted — every model call would be refused (HTTP 402). Top up at https://platform.deepseek.com");
  }
  if (disk.level === "fail") {
    nextSteps.push(`The workspace drive has ${formatBytes(disk.freeBytes)} free - free space before running (runs die with ENOSPC).`);
  }
  if (!config.stopReviewGate) {
    nextSteps.push("Optional: run `/reckon:setup --enable-review-gate` to require a fresh review before stop.");
  }

  // ENG-36: with isolation on and no usable backend every project command is refused, so setup is not ready.
  const isolation = isolationStatus(env);
  const isolationBlocks = isolation.mode !== "off" && !isolation.available;
  if (isolationBlocks) nextSteps.push(`Isolation (${isolation.mode}) cannot start commands: ${isolation.reason}.`);

  const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const version = JSON.parse(fs.readFileSync(path.join(engineRoot, "package.json"), "utf8")).version;
  const report = {
    schemaVersion: 1,
    engine: { version, root: engineRoot },
    workspace: workspaceRoot,
    git: binaryAvailable("git", ["--version"], { cwd }),
    codegraph: { indexed: fs.existsSync(path.join(workspaceRoot, ".codegraph")) },
    supported: { models: [...ENGINE_MODELS], methods: [...METHODS], gatePresets: Object.keys(GATE_PRESETS) },
    ports: ["cli", "acp", "idea", "cursor", "cline", "codex", "opencode"].map(name => ({ name, available: fs.existsSync(path.join(engineRoot, "..", "ports", name)) })),
    helpConfig: { argv: ["help-config", "--all"] },
    ready: readyWithDisk(nodeStatus.available && auth.set && api.checked && api.available && balance?.available !== false && !isolationBlocks, disk),
    node: nodeStatus,
    auth,
    api,
    balance: balance
      ? { available: balance.available, detail: formatBalance(balance) ?? `unavailable (${balance.detail})`, balances: balance.balances }
      : null,
    disk,
    isolation,
    sessionRuntime: getRuntimeStatus(env),
    reviewGateEnabled: Boolean(config.stopReviewGate),
    actionsTaken,
    nextSteps
  };
  // v3.188.0: sanitize values before any port/log can render an echoed provider credential, even short keys.
  const clean = value => {
    if (typeof value === "string") return redactSecrets(apiKey ? value.split(apiKey).join("***REDACTED***") : value, env);
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,clean(v)]));
    return value;
  };
  return clean(report);
}
