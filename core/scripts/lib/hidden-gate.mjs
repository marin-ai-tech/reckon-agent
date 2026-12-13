// SPDX-License-Identifier: AGPL-3.0-or-later
// The held-out gate (v3.156.0, docs/completeness-proposal.md P3).
//
// The survey's third finding, and the one this engine has paid for most often: AN ORACLE THE MODEL CAN SEE
// GETS BUILT TO, one level below where the oracle looks. Names over empty structs when the check was names
// (v3.137.0); near-perfect scores over dead components with the oracle in the loop (arXiv 2606.28430); the gap
// between visible and held-out tests as the measure of reward hacking (arXiv 2605.21384). Every hold in this
// engine answers that by looking one level deeper — and every one of them is still visible, so the level
// below the newest one is always open.
//
// This is the one mechanical answer: a check the model never sees. `RECKON_HIDDEN_GATE` is a command the
// operator sets in the environment; it is NOT part of the gate chain, so it is never described in the prompt,
// never a step the fix-loop feeds back, and never in the environment a `run_command` subprocess receives
// (process.mjs strips it unconditionally). It runs ONCE, after the run and after the visible gate, and a red
// result is a NOT DONE reason the operator reads — with the output — while the model reads nothing. There is
// no lift flag: an operator who wants the run accepted unsets the gate.
//
// `RECKON_HIDDEN_GATE_REVEAL=1` is the operator's choice to convert it, for ONE fix loop, into a visible
// gate: the failing output goes to the model once, the gate reruns, and the record says it was revealed. That
// is a visible gate from then on, and the footer says so — a held-out check that was shown is not held out.
//
// What this does NOT protect against, stated: the job log with the output lives outside the workspace, where
// the model's file tools cannot reach, but a model that goes hunting through the operator's plugin-data
// directory with a shell command could find it. That is not "seeing the oracle"; it is a different class.

const HIDDEN_STEP_NAME = "held-out";
const OUTPUT_TAIL_LINES = 30;

/** `{ command }` when the operator set one, else null. Whitespace-only is "not set". */
export function resolveHiddenGate(env = process.env) {
  const raw = String(env?.RECKON_HIDDEN_GATE ?? "").trim();
  return raw ? { command: raw } : null;
}

/** The operator's decision to show a red held-out check to the model for one fix loop. */
export function resolveHiddenGateReveal(env = process.env) {
  const v = String(env?.RECKON_HIDDEN_GATE_REVEAL ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

/** The one step the chain runner takes. Named, so a trace never shows the command as the step's identity. */
export function hiddenGateStep(hidden) {
  return { name: HIDDEN_STEP_NAME, command: hidden.command };
}

/**
 * The record the verdict and the footer read: `{ passed, exitCode, timedOut, hollow, output, revealed, loops }`.
 * `output` is the failing step's tail, for the OPERATOR. Never hand it to a prompt unless `revealed` is what
 * the operator asked for.
 */
export function summarizeHiddenGate(result, { revealed = false, loops = 0 } = {}) {
  const step = (result?.steps ?? [])[0] ?? null;
  const failedOutput = String(result?.failed?.output ?? "");
  const tail = failedOutput.split(/\r?\n/).filter((l) => l.length > 0).slice(-OUTPUT_TAIL_LINES).join("\n");
  return {
    passed: Boolean(result?.passed),
    exitCode: result?.passed ? 0 : (step?.exitCode ?? 1),
    timedOut: Boolean(result?.failed?.timedOut ?? step?.timedOut),
    hollow: Boolean(result?.failed?.hollow ?? step?.hollow),
    testsRan: step?.testsRan ?? null,
    output: result?.passed ? "" : tail,
    revealed: Boolean(revealed),
    loops: Number(loops) || 0
  };
}

/**
 * Run the held-out check once, and — only when the operator asked to reveal it — one visible fix loop.
 * `runChain` is the engine's gate runner; `fixLoop(output)` is the companion's resume with the failing output
 * shown to the model, returning whether it made progress on disk. Both injectable, so the invariant that the
 * model sees nothing by default is a property of the CALLS this makes, and is pinned as one.
 */
export async function runHiddenGate({ hidden, runChain, fixLoop = null, reveal = false, onProgress = null }) {
  if (!hidden?.command) return null;
  const step = hiddenGateStep(hidden);
  let result = await runChain([step]);
  let loops = 0;
  let revealed = false;
  if (!result.passed && reveal && typeof fixLoop === "function") {
    revealed = true;
    loops = 1;
    onProgress?.(`Held-out check is RED and RECKON_HIDDEN_GATE_REVEAL=1 — showing the model its output for ONE fix loop; from here on it is a visible gate.`);
    const progressed = await fixLoop(String(result.failed?.output ?? ""));
    if (progressed) result = await runChain([step]);
  }
  const summary = summarizeHiddenGate(result, { revealed, loops });
  onProgress?.(hiddenGateProgressLine(summary));
  return summary;
}

/** The operator-facing line, with the tail — this goes to the log, never to a prompt. */
export function hiddenGateProgressLine(summary) {
  if (!summary) return null;
  if (summary.passed) return `Held-out check: GREEN — a check the model never saw passed${summary.revealed ? " (after it was revealed for one loop)" : ""}.`;
  const why = summary.timedOut ? "timed out" : summary.hollow ? "ran 0 tests (hollow green refused)" : `exit ${summary.exitCode}`;
  const tail = summary.output ? `\n${summary.output}` : "";
  return `Held-out check: RED (${why}) — the model never saw this check${summary.revealed ? ", until it was revealed for one loop" : ""}; its output is for you:${tail}`;
}

/** The footer lines. The output tail is shown to the operator; the label says who did not see it. */
export function renderHiddenGateLines(summary) {
  if (!summary) return [];
  if (summary.passed) {
    return [`ℹ️ Held-out check (never shown to the model${summary.revealed ? " — except for the one revealed loop" : ""}): ✅ GREEN.`];
  }
  const why = summary.timedOut ? "timed out" : summary.hollow ? "ran 0 tests" : `exit ${summary.exitCode}`;
  const lines = [`⚠️ Held-out check (never shown to the model${summary.revealed ? " — except for the one revealed loop" : ""}): RED (${why}). The model could not build to a check it did not see; what it did not satisfy:`];
  for (const l of String(summary.output ?? "").split("\n").filter(Boolean).slice(-12)) lines.push(`   ${l}`);
  return lines;
}
