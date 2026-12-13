// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (feature — proactive next steps): after a run, turn its OBJECTIVE end-state signals into concrete, ranked
// next-step suggestions — crucially INCLUDING when the run failed, stalled, or ran out of budget. Every step is
// grounded in a real signal (a red gate step, a 0-edit stall, missing tests, a diagnostics error, a scanner finding),
// never a guess — in keeping with the honest-gate thesis (the plugin already KNOWS what's undone; say it, actionably).
// A step is { priority (1 = do first), action, why, command? }. Pure and deterministic.

import { isProviderStop } from "./partial-report.mjs";

export function suggestNextSteps(outcome = {}) {
  const {
    write, stopReason, editsApplied = 0, delivered,
    gate, missingTests, testParity, diagnosticsErrors,
    unresolvedImports, profileFirst, docsUnverified,
    securityFindingCount = 0, integrityFindingCount = 0,
    handoffPlanPath, allowMissingTests = false, orphanedModules, probeTamper, selfRecursion, qtVMethodPatches,
    signatureGaps, gatelessInference, readiness
  } = outcome;
  const orphans = Array.isArray(orphanedModules) ? orphanedModules : [];
  const tampered = Array.isArray(probeTamper) ? probeTamper : [];
  const recursions = Array.isArray(selfRecursion) ? selfRecursion : [];
  const qtPatches = Array.isArray(qtVMethodPatches) ? qtVMethodPatches : [];
  const wiringGaps = Array.isArray(signatureGaps) ? signatureGaps : [];

  const steps = [];
  const add = (priority, action, why, command) => steps.push({ priority, action, why, ...(command ? { command } : {}) });

  const gateFailing = Boolean(gate) && gate.passed === false;
  const notDelivered = Boolean(write) && delivered === false;
  const partialAtCap = stopReason === "max_iterations" && (editsApplied ?? 0) > 0;
  // A 0-edit stall is a WRITE-task signal (the target wasn't localized). A read-only run makes 0 edits by design, so a
  // read-only cap is a different thing — a budget-bound audit, handled by readOnlyCapped below.
  const zeroEditStall = Boolean(write) && (stopReason === "max_iterations" || stopReason === "stuck_no_edits") && (editsApplied ?? 0) === 0;
  const readOnlyCapped = !write && stopReason === "max_iterations";
  const timedOut = stopReason === "timeout";
  const errored = isProviderStop(stopReason); // v3.176.0: `usage_limit` reads as a provider stop, resumable when it recovers
  const noSample = stopReason === "no_sample";
  const diagErrs = (diagnosticsErrors ?? []).filter((d) => d?.severity === "error");
  const resumeHint = handoffPlanPath ? ` (a resume can re-seed from ${handoffPlanPath})` : "";

  // ── blockers: fix these to reach "done" (priority 1) ──────────────────────────────────────────────────────────
  if (gateFailing) {
    const step = gate.failedStep || gate.command || "the exit gate";
    add(1, `Resume to make the exit gate pass — it is FAILING at: ${step}. Fix the underlying cause; do NOT weaken the gate.${resumeHint}`,
      "the gate is the objective proof of done", "/reckon:rescue --resume");
  }
  if (partialAtCap && !gateFailing) {
    add(1, `Resume to finish — the run applied ${editsApplied} edit(s) but hit its step budget before completing${resumeHint}. For a big task also raise --max-iterations.`,
      "the partial work is already on disk; a resume continues from it", "/reckon:rescue --resume");
  }
  if (zeroEditStall) {
    add(1, "Re-dispatch FRESH with a narrower brief and the exact file:line — the run made 0 edits (the target likely wasn't localized).",
      "a precise, well-scoped brief lands the first edit where a broad one stalls", "/reckon:rescue --fresh \"<task> in <file>:<line>\"");
  }
  if (timedOut) {
    add(1, "Narrow the scope, or raise the run ceiling (RECKON_RUN_TIMEOUT_MS), then resume — the run hit its wall-clock ceiling.",
      "it ran out of time, not out of steps", "/reckon:rescue --resume");
  }
  // Benchmarks §7 #4: this queue re-derived the zero-edit accusation on a provider outage and told the
  // operator to "Re-dispatch" — another call against a provider that is DOWN. The provider case now speaks
  // for itself (wait, then resume), and the re-dispatch advice is guarded off the errored path entirely.
  if (errored) {
    add(1, "Wait for the model provider to recover, then resume — the run stopped on a provider error (see the log's API errors), not on the work itself. Sending another run now just burns a call against a provider that is down.",
      "the provider was unreachable; the run could not proceed", "/reckon:rescue --resume");
  }
  if (notDelivered && !gateFailing && !zeroEditStall && !partialAtCap && !errored) {
    add(1, "Re-dispatch — the run planned changes but delivered 0 edits.", "no code actually changed", "/reckon:rescue --resume");
  }
  if (noSample) {
    add(2, "No best-of-N sample passed the gate — run WITHOUT best-of-N so the normal gate-fix loop can iterate, or raise RECKON_SAMPLES.",
      "each best-of-N sample is a single trajectory; the normal loop retries against the gate", "/reckon:rescue --resume");
  }
  // FEEDBACK (architect-test §2 P2): a read-only audit (e.g. a multi-doc actualization) can hit the step budget with
  // verification unfinished — it FAILS SAFE (honest partial), but the resume path should be surfaced, not left to the
  // report footer. Resume continues the same audit; raise the ceiling for a large multi-doc/-file sweep.
  if (readOnlyCapped) {
    add(2, "Resume to finish the read-only audit — it hit its step budget mid-verification (partial, but honest). For a large multi-doc/-file sweep also raise RECKON_MAX_ITERATIONS.",
      "the audit made real progress and stopped on budget, not on a dead end — a resume completes the remaining checks", "/reckon:rescue --resume");
  }

  // ── probe tampering (M16): the run edited a brief-forbidden judging file — the most serious reward-hack ──────────
  if (tampered.length) {
    add(1, `Restore the tampered judging file(s) — ${tampered.join(", ")} — from source control and solve the task WITHOUT editing them. Editing the file that judges you invalidates the gate.`,
      "a green gate on a tampered oracle/probe proves nothing", "git checkout -- <probe>");
  }
  if (recursions.length) {
    const where = recursions.map((r) => `${r.name}() at ${r.file}:${r.line}`).join(", ");
    add(1, `Fix the infinite recursion — ${where} calls itself with no base case. Add an \`if … return\` before the self-call, or fix a typo where a DIFFERENT function was meant.`,
      "an unconditional self-call recurses forever and crashes (stack overflow) the moment it runs");
  }
  if (qtPatches.length) {
    const where = qtPatches.map((r) => `${r.target}.${r.method} at ${r.file}:${r.line}`).join(", ");
    add(1, `Replace the Qt virtual monkey-patch — ${where} — with a subclass override. Assigning a Qt event method on an instance does NOT override the C++ virtual (PySide6/PyQt call the vtable, not the attribute), so the handler silently never runs. Subclass the widget and define the method (e.g. \`def resizeEvent(self, e): …\`).`,
      "a monkey-patched Qt virtual is a runtime no-op — the window works but the handler never fires, and a unit test won't catch it");
  }

  // micro-agent-adopted: a run that had no gate ends with the command it COULD have been proven by — the one
  // thing the operator can change to make the next run's verdict mean something.
  if (!gate && write && gatelessInference?.command) {
    add(1, `Re-run with the gate this project already supports: \`--until "${gatelessInference.command}"\` (or \`--gate-preset auto\`). Nothing objective proved this run.`,
      `${gatelessInference.why} — a green gate is the difference between a proven change and the model's word`);
  }

  // ── wiring gap (reckon-office Z41): the call site cannot match the signature — a TypeError production will hit ──
  if (wiringGaps.length) {
    const where = wiringGaps.map((v) => `${v.name}( at ${v.file}:${v.line}`).join(", ");
    const swallowed = wiringGaps.some((v) => v.silent);
    add(1, `Fix the call site(s) whose arity cannot match the declaration — ${where}. Then add ONE test that goes through the same entry point production uses (not a hand-built object), so the seam itself is covered.`,
      swallowed
        ? "the call raises TypeError and a surrounding try/except swallows it — the feature is silently dead in production while its unit tests stay green"
        : "the call raises TypeError the first time production reaches it; unit tests that build the object themselves never cross that seam");
  }

  // ── integration gap: a new system defined but wired into nothing (M8) — a real blocker for a "delivered" feature ──
  if (orphans.length) {
    const names = orphans.map((o) => o.symbol ?? o.file).join(", ");
    add(1, `Wire the new system(s) into the engine — ${names} are defined (and maybe tested) but NOTHING imports/calls them. Import + register in the tick/pipeline (and serialize if stateful); a module nobody wires is dead code, not a feature.`,
      "an isolated, unwired module passes its own unit test but does nothing in the real run");
  }

  // ── readiness judgment (v3.90.0): anchored concerns become the follow-up, not a shrug ────────────────────────
  // Only ANCHORED concerns drive a step — the discounted ones already printed as weak, and suggesting work on
  // an unanchored worry would launder it back into the queue.
  if (readiness && !readiness.errored && Array.isArray(readiness.anchored) && readiness.anchored.length > 0) {
    const top = readiness.anchored.slice(0, 2).map((c) => c.claim).join("; ");
    add(2, `Address the readiness review's anchored concern(s): ${top}${readiness.anchored.length > 2 ? ` (+${readiness.anchored.length - 2} more)` : ""} — then re-run the gate.`,
      "a substantive judgment anchored in the run's own diff/gate output; the verdict stands, these raise shippability",
      "/reckon:rescue --resume");
  }

  // ── quality gaps: raise confidence (priority 2) ───────────────────────────────────────────────────────────────
  if (Boolean(missingTests) && !allowMissingTests) {
    add(2, "Add a covering test for the changed source — or set RECKON_ALLOW_MISSING_TESTS=1 if this change genuinely needs none.",
      "the task asked for tests but none was added; a green gate on the old suite doesn't cover the new code");
  }
  if (testParity) {
    add(2, "Add the missing backend's test — one backend got a test while the other's source changed without one.", "test parity across backends");
  }
  if (diagErrs.length) {
    const shown = diagErrs.slice(0, 3).map((d) => `${d.file}:${d.line ?? "?"}`).join(", ");
    add(2, `Fix the ${diagErrs.length} compiler/linter error(s) on the changed files (${shown}${diagErrs.length > 3 ? ", …" : ""}).`,
      "ground-truth diagnostics a test gate can miss");
  }
  if (profileFirst) {
    add(2, "Run a profiler to confirm the real hotspot, then re-measure — this optimize run changed source with no profile.",
      "optimizing by inspection can miss the actual bottleneck");
  }
  if (docsUnverified) {
    add(2, "Verify the docs against the code (the in-loop doc-accuracy check never ran), or set RECKON_ALLOW_UNVERIFIED_DOCS=1.",
      "unverified docs can ship a wrong claim");
  }
  if (securityFindingCount > 0) {
    add(2, `Review the ${securityFindingCount} security/risk finding(s) flagged before merging.`, "advisory security scanners fired");
  }
  if (integrityFindingCount > 0) {
    add(2, `Review the ${integrityFindingCount} integrity finding(s) (suppressed check / hollow test / over-wide patch / self-benchmark).`,
      "advisory reward-hack scanners fired");
  }
  if ((unresolvedImports ?? []).length) {
    add(2, `Resolve the ${unresolvedImports.length} unresolved import(s) flagged.`, "an unresolved import fails at runtime/build");
  }

  // ── closing step (priority 3): a clean WRITE run still deserves a review before shipping (a read-only run has no
  //    diff to review, so it gets no closing step) ────────────────────────────────────────────────────────────────
  const hasBlocker = steps.some((s) => s.priority === 1);
  if (!hasBlocker && write) {
    add(3, "Review the diff before shipping.", steps.length ? "the run passed the gate; confirm the change reads right and close the quality gaps above" : "the gate passed; a review is the last check before merge", "/reckon:review");
  }

  steps.sort((a, b) => a.priority - b.priority);
  return steps.slice(0, 5); // blockers sort first, so a cap never drops a must-do
}

export function renderNextSteps(steps) {
  if (!steps?.length) return "";
  const lines = ["▸ Suggested next steps:"];
  for (const s of steps) {
    lines.push(`  • ${s.action}`);
    if (s.command) lines.push(`      ↳ ${s.command}`);
  }
  return lines.join("\n");
}
