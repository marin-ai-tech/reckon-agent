// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (operator): "periodically drop statistics into the log — tokens, money spent, progress on the task,
// a time estimate." A long run is otherwise silent about its own cost until the footer, by which point the
// decision the numbers inform — keep going, steer, cancel — has already been made for you.
//
// Everything here is ordered by how well it is KNOWN, because that ordering is the whole difficulty:
//
//   * step N/M, edits recorded, tokens, dollars, elapsed — measured facts;
//   * the remaining-time figure — this run's own measured pace projected over the REMAINING budget, framed
//     "at the full budget" for the same reason the cost note is: a budget is a cap, and most runs finish well
//     inside it. Calling it an ETA would promise a forecast the arithmetic cannot make;
//   * the plan fraction — the MODEL's own checklist, labelled as such every time it prints. It is the one
//     number here the engine did not measure, and this product exists because a model's account of its own
//     progress is not evidence. It rides along because it is useful, never as "progress: 38%".
//
// Edits are "recorded" rather than "applied": the registry count is what the agent believes it did, and the
// disk reconciliation that can contradict it does not happen until the run ends.
import { estimateCostUsd, formatUsd } from "./cost.mjs";
import { resolveEveryInterval } from "./env.mjs";

const DEFAULT_EVERY = 10;

/** How often the heartbeat prints, in iterations. 0 (or off/false/no) disables it. */
export function resolveProgressEvery(env = process.env) {
  return resolveEveryInterval(env, "RECKON_PROGRESS_EVERY", DEFAULT_EVERY);
}

export function shouldEmitProgress(iteration, every) {
  return every > 0 && iteration > 0 && iteration % every === 0;
}

export function formatTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0";
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${Math.round(v / 1000)}k`;
  return String(Math.round(v));
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/**
 * The heartbeat line, or null when there is nothing worth saying. Pure: every input is passed in, so the
 * wording can be tested without running an agent.
 */
export function buildProgressLine({
  iteration = 0,
  limit = 0,
  usage = null,
  editsApplied = 0,
  touchedFiles = [],
  plan = null,
  elapsedMs = 0,
  env = process.env,
  costUsd = undefined
} = {}) {
  if (!(iteration > 0)) return null;
  const parts = [`step ${iteration}${limit > 0 ? `/${limit}` : ""}`];

  const files = Array.isArray(touchedFiles) ? touchedFiles.length : 0;
  const edits = Number(editsApplied) || 0;
  parts.push(
    edits > 0
      ? `${edits} edit${edits === 1 ? "" : "s"} recorded${files > 0 ? ` in ${files} file${files === 1 ? "" : "s"}` : ""}`
      : "no edits yet"
  );

  const totalTokens = Number(usage?.total_tokens) || 0;
  if (totalTokens > 0) parts.push(`${formatTokens(totalTokens)} tokens`);
  // v3.187.0 (cost-cap): a caller holding the run budget passes its recorded spend (`costUsd`, null when a call is
  // unpriced) - the heartbeat then says "cost unknown" instead of re-pricing every model's tokens at one table.
  if (costUsd === null) {
    if (totalTokens > 0) parts.push("cost unknown");
  } else {
    const cost = formatUsd(costUsd !== undefined ? costUsd : estimateCostUsd(usage, env));
    if (cost) parts.push(`≈${cost}`);
  }

  if (elapsedMs > 0) {
    // The pace is only worth projecting once there is more than one step behind it.
    const remaining = limit > iteration ? limit - iteration : 0;
    const projection =
      iteration >= 2 && remaining > 0
        ? `, ≈${formatDuration((elapsedMs / iteration) * remaining)} more at the full budget`
        : "";
    parts.push(`${formatDuration(elapsedMs)} elapsed${projection}`);
  }

  // Last, and always labelled: this is the model's account of itself, not a measurement.
  const steps = Array.isArray(plan) ? plan : [];
  if (steps.length > 0) {
    const done = steps.filter((s) => s?.status === "completed").length;
    parts.push(`plan ${done}/${steps.length} by the model's own checklist`);
  }

  return parts.join(" · ");
}
