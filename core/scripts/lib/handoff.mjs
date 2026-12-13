// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
// FEATURE O (GitHub free-search — cline "deep planning" / plan-file handoff): when a run ends INCOMPLETE (budget
// exhausted, gate still red, work not delivered), the honest continuation is not to lossily COMPACT a long, error-
// laden history and resume on top of it — the model then drags forward its own dead ends and half-truths. cline's
// deep-planning instead distills the state into a clean plan.md and RE-SEEDS a fresh loop from that plan: full
// intent, none of the polluted context. This module is the pure, deterministic core — build a structured handoff
// plan from the run's end state, parse it back, and render the seed message that starts the clean continuation.
// Opt-in (RECKON_PLAN_HANDOFF): the companion writes `.reckon/plan.md` on an incomplete run and points the
// operator at `--resume`, which can seed from the plan instead of the compacted transcript.

const clean = (s) => String(s ?? "").replace(/\r/g, "").trim();
const bullets = (arr) => (arr ?? []).filter(Boolean).map((x) => `- ${clean(x)}`);

// Opt-in gate.
export function resolvePlanHandoff(env = process.env) {
  return resolveBoolFlag(env, "RECKON_PLAN_HANDOFF");
}

// Derive the concrete "what's left" list from the run's failing signals — a real remaining-work list, not a guess.
// Each source contributes one precise line: a red gate step, undelivered edits, missing requested tests, and the
// ground-truth diagnostics (FEATURE I). Deduplicated, order-stable.
export function deriveRemaining({ stopReason, gate, notDelivered, missingTests, diagnosticsErrors } = {}) {
  const out = [];
  if (gate && gate.passed === false) {
    const step = gate.failedStep || gate.command || "the exit gate";
    out.push(`Make the exit gate pass — currently FAILING at: ${step}. Fix the underlying cause (do not weaken the gate).`);
  }
  if (notDelivered) out.push("Apply the code changes — the previous run planned targets but 0 edits were delivered.");
  if (missingTests) out.push("Add the tests the task asked for — source changed but no test file was added.");
  const errs = (diagnosticsErrors ?? []).filter((d) => d?.severity === "error");
  if (errs.length > 0) {
    const shown = errs.slice(0, 5).map((d) => `${d.file}:${d.line ?? "?"} ${d.message}`);
    out.push(`Fix the ${errs.length} compiler/linter error(s) on changed files: ${shown.join("; ")}${errs.length > 5 ? " (…)" : ""}.`);
  }
  if (stopReason === "timeout") out.push("The previous run hit the wall-clock ceiling before finishing — resume and complete the remaining steps.");
  // v3.176.0 (project A phase 3 §4.4): the other two limit stops say what ran out, so the record names what to wait for.
  if (stopReason === "usage_limit") out.push("The previous run stopped on the provider's usage limit or an exhausted account balance — resume once it is restored and complete the remaining steps.");
  if (stopReason === "max_iterations") out.push("The previous run used its whole iteration budget before finishing — resume and complete the remaining steps.");
  if (out.length === 0) out.push("Review the task against the changes and finish any remaining steps.");
  return [...new Set(out)];
}

// Render the structured handoff plan (markdown). Deterministic — no timestamps unless one is passed in (Date is
// unavailable in some sandboxes and would break round-trip determinism).
// ADOPTED FROM humanlayer's `create_handoff` (its "Learnings" section — patterns and bug root causes carried
// across a session boundary), grounded the way this module grounds everything else. Their Learnings are model
// prose; ours are the run's own failure ledger (v3.50.0): the distinct approaches that were TRIED and did not
// work. The handoff exists to re-seed a clean loop "without dragging dead ends forward" — but dropping the
// evidence of which paths ARE dead ends means the fresh run has to pay for them again. Dead ends are worth
// carrying; the transcript that produced them is not.
export function buildHandoffPlan({ task, method, stopReason, gate, changedFiles, remaining, decisions, failures, timestamp } = {}) {
  const dead = (Array.isArray(failures) ? failures : [])
    .filter((f) => f && f.shape)
    .slice(0, 6)
    .map((f) => `${f.tool ?? "tool"}${Number(f.count) > 1 ? ` ×${f.count}` : ""} — ${clean(f.shape)}`);
  const gateStatus =
    gate == null ? "none" : gate.passed ? "PASSING" : `FAILING (step: ${gate.failedStep || gate.command || "?"})`;
  const done = bullets(changedFiles);
  const rem = bullets(remaining && remaining.length ? remaining : deriveRemaining({ stopReason, gate }));
  const dec = bullets(decisions);
  return [
    "# Task Handoff Plan",
    timestamp ? `<!-- ${clean(timestamp)} -->` : null,
    "",
    "## Task",
    clean(task) || "(task text unavailable)",
    "",
    "## Status",
    `- method: ${clean(method) || "auto"}`,
    `- stopReason: ${clean(stopReason) || "unknown"}`,
    `- gate: ${gateStatus}`,
    "",
    "## Done (files changed this run)",
    ...(done.length ? done : ["- (no file changes survived)"]),
    "",
    "## Remaining",
    ...(rem.length ? rem : ["- (none recorded)"]),
    "",
    "## Decisions & constraints",
    ...(dec.length ? dec : ["- (none recorded)"]),
    ...(dead.length
      ? ["", "## Already tried and failed (do not repeat unchanged)", ...bullets(dead)]
      : []),
    ""
  ]
    .filter((l) => l !== null)
    .join("\n");
}

// Parse a handoff plan back into structured state (the inverse of buildHandoffPlan for the sections that carry
// re-seed signal). Tolerant of extra prose; a missing section yields an empty value.
export function parseHandoffPlan(text) {
  const s = clean(text);
  const section = (name) => {
    // No `m` flag: `$` must mean end-of-STRING (with `m` it matches every line-end and truncates the section
    // to its first line). Anchor the header on a leading newline / start-of-string instead of `^`.
    const re = new RegExp(`(?:^|\\n)##\\s+${name.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|$)`);
    const m = s.match(re);
    return m ? m[1].trim() : "";
  };
  const list = (body) =>
    body
      .split(/\n/)
      .map((l) => l.replace(/^\s*-\s+/, "").trim())
      .filter((l) => l && !/^\((?:none|no )/i.test(l));
  const status = section("Status");
  const gateLine = status.match(/gate:\s*(.+)/i);
  return {
    task: section("Task").replace(/^\(task text unavailable\)$/, "").trim(),
    changedFiles: list(section("Done")),
    remaining: list(section("Remaining")),
    decisions: list(section("Decisions & constraints") || section("Decisions")),
    failures: list(section("Already tried and failed")),
    stopReason: (status.match(/stopReason:\s*(\S+)/i) || [])[1] || null,
    gate: gateLine ? gateLine[1].trim() : null
  };
}

// Render the seed message for a CLEAN continuation loop — the plan re-stated as forward instructions, without the
// prior transcript. This is what makes the handoff "deep planning" rather than compaction: the new loop starts
// from intent + a concrete remaining list, not from a truncated history of dead ends.
export function renderHandoffSeed(plan) {
  const p = plan && typeof plan === "object" ? plan : parseHandoffPlan(String(plan ?? ""));
  const lines = [
    "You are RESUMING a task a previous run left INCOMPLETE. Continue from this plan — do not restart from scratch,",
    "and do not re-derive what is already done.",
    "",
    `TASK: ${clean(p.task) || "(see repository state)"}`,
  ];
  if (p.changedFiles?.length) {
    lines.push("", "Already changed (verify, don't redo):", ...bullets(p.changedFiles));
  }
  lines.push("", "Still to do:", ...bullets(p.remaining?.length ? p.remaining : ["Finish the remaining steps and pass the exit gate."]));
  if (p.decisions?.length) {
    lines.push("", "Honor these decisions/constraints:", ...bullets(p.decisions));
  }
  if (p.failures?.length) {
    lines.push(
      "",
      "The previous run already tried these and they FAILED — do not repeat one unchanged (change the approach, or",
      "say why it cannot be done):",
      ...bullets(p.failures)
    );
  }
  lines.push("", "Verify against the exit gate before calling finish.");
  return lines.join("\n");
}
