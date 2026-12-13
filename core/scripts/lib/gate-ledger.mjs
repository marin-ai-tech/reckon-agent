// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.175.0 (field, project A — R4, the 2026-09-23 field feedback): RECKON_GATE_STEP_TIMEOUT_MS
// defaulted to 120 s while the field's build / npm test / e2e took 10–15 minutes, so every step of the chain timed
// out before it could say anything and the fix loop chased a timeout as if it were a red test. Raising the default
// to 15 minutes would let a runaway test hang a chain for 15 minutes per step (the EE2.1 case); a measured number
// is the only one that fits both. This ledger records what each gate step took and whether it passed, per
// workspace, beside the usage ledger; with the env unset a step gets three times its last recorded duration, never
// less than the 120-second floor. `--gate-baseline` (or `--gate-preset auto`) runs the chain once before the model's
// first turn to fill it; every gate run after that keeps it current.
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "./state.mjs";
import { resolveGateStepTimeoutMs } from "./gate.mjs";
import { resolveBoolFlag } from "./env.mjs";

/** Whether to run the baseline: the flag, RECKON_GATE_BASELINE=1, or a gate the engine worked out (`--gate-preset auto`). */
export function resolveGateBaseline({ flag = false, preset = null, env = process.env } = {}) {
  return Boolean(flag) || resolveBoolFlag(env, "RECKON_GATE_BASELINE") || String(preset ?? "").trim().toLowerCase() === "auto";
}

export const GATE_LEDGER_FILE = "gate-ledger.json";
export const GATE_STEP_TIMEOUT_FLOOR_MS = 120_000;
export const GATE_STEP_TIMEOUT_FACTOR = 3;

function ledgerPath(cwd) {
  return path.join(resolveStateDir(cwd), GATE_LEDGER_FILE);
}

/** The workspace's gate ledger: `{ steps: { [command]: { lastMs, lastPassed, lastGreenMs, samples, updatedAt } } }`. */
export function readGateLedger(cwd) {
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath(cwd), "utf8"));
    return { steps: parsed && typeof parsed.steps === "object" && parsed.steps ? parsed.steps : {} };
  } catch {
    return { steps: {} };
  }
}

/**
 * Record what each step took and whether it passed (`[{ command, durationMs, passed }]`), keyed by the command's
 * text; returns the ledger as it now stands. Best-effort like the usage ledger: an I/O error loses the sample, never
 * the run.
 */
export function recordGateSteps(cwd, steps) {
  const ledger = readGateLedger(cwd);
  const now = new Date().toISOString();
  for (const s of Array.isArray(steps) ? steps : []) {
    const command = String(s?.command ?? "").trim();
    const ms = Number(s?.durationMs);
    if (!command || !Number.isFinite(ms) || ms < 0) continue;
    const prev = ledger.steps[command] ?? {};
    const passed = Boolean(s?.passed);
    ledger.steps[command] = {
      lastMs: Math.round(ms),
      lastPassed: passed,
      lastGreenMs: passed ? Math.round(ms) : (Number.isFinite(Number(prev.lastGreenMs)) ? prev.lastGreenMs : null),
      samples: (Number(prev.samples) || 0) + 1,
      updatedAt: now
    };
  }
  try {
    const file = ledgerPath(cwd);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  } catch {
    // best effort — a lost sample costs one run's timeout, never the run
  }
  return ledger;
}

/**
 * The wall-clock limit for one gate step: an explicit RECKON_GATE_STEP_TIMEOUT_MS is the limit for every step, as
 * it always was (0 = disabled); unset, three times the step's last recorded duration, never under the floor; a
 * step the ledger does not know gets the floor.
 */
export function stepTimeoutFor(command, ledger, env = process.env) {
  const raw = String(env?.RECKON_GATE_STEP_TIMEOUT_MS ?? "").trim();
  if (raw !== "") return resolveGateStepTimeoutMs(env);
  const last = Number(ledger?.steps?.[String(command ?? "").trim()]?.lastMs);
  if (!Number.isFinite(last) || last <= 0) return GATE_STEP_TIMEOUT_FLOOR_MS;
  return Math.max(GATE_STEP_TIMEOUT_FLOOR_MS, Math.ceil(last * GATE_STEP_TIMEOUT_FACTOR));
}

/** True when the step's limit came from the ledger — the env unset and the measured triple above the floor. */
export function stepTimeoutFromLedger(command, ledger, env = process.env) {
  if (String(env?.RECKON_GATE_STEP_TIMEOUT_MS ?? "").trim() !== "") return false;
  const last = Number(ledger?.steps?.[String(command ?? "").trim()]?.lastMs);
  return Number.isFinite(last) && last > 0 && Math.ceil(last * GATE_STEP_TIMEOUT_FACTOR) > GATE_STEP_TIMEOUT_FLOOR_MS;
}
