// SPDX-License-Identifier: AGPL-3.0-or-later
// ACCEPTANCE-CRITERION EVIDENCE (ADOPTED FROM humanlayer's `validate_plan`).
//
// Their command validates a plan PHASE BY PHASE against evidence — git artifacts, build output, test results,
// the actual modified files — rather than against the checkmarks the agent wrote itself. We had the front half
// of that and none of the back half:
//
//   * `update_plan` lets each step carry an `acceptance` criterion, and its tool schema tells the model
//     "this is the step's done-criterion, CHECKED AT THE END against the spec";
//   * the criterion was captured, rendered into the plan digest, and mentioned in the plan critique;
//   * and no finish-time hold, no verdict, nothing anywhere in the engine ever read it.
//
// So the engine was making a promise to the model about a check that did not exist — worse than the v3.45.0
// `confidence` case, where the unread field at least made no claims. A model told its criterion will be verified
// has one less reason to verify it itself.
//
// WHAT COUNTS AS EVIDENCE, and it is the same standard the exit gate uses: the criterion names something, and
// that something appeared in a command THAT PASSED. `pytest -k test_tray_title` exiting 0 is evidence that
// `test_tray_title` ran and passed — not proof the assertion inside it is meaningful (hollow-test detection is a
// separate scanner, deliberately). A failing command proves nothing about the names inside it.
//
// THREE OUTCOMES, and the third is why this is a check and not a directive:
//
//   evidenced   — a distinctive token from the criterion appeared in a passing command's line or output.
//   unevidenced — the criterion names checkable things, none of which was ever seen to pass. Actionable: this is
//                 the only outcome that holds finish.
//   prose       — "the tray icon shows the new title": nothing mechanically checkable in it. Reported as NOT
//                 VERIFIABLE HERE, never as a failure. Calling an unverifiable criterion "unmet" would be the
//                 same false confidence this module exists to remove.

import { providedNumberIs } from "./num.mjs";

const MAX_ENTRIES = 40; // the last N commands: a bound, not a policy
const MAX_OUTPUT_CHARS = 4000; // per entry; head AND tail are kept — see recordCommandEvidence

// Words that carry no identity: every criterion is full of them, and matching on one would call anything evidenced.
const STOPWORDS = new Set([
  "test", "tests", "testing", "pass", "passes", "passed", "passing", "fail", "fails", "failing", "check",
  "checks", "verify", "verifies", "verified", "should", "when", "then", "that", "this", "with", "without",
  "from", "into", "does", "doesn", "must", "will", "have", "has", "the", "and", "for", "not", "run", "runs",
  "running", "case", "cases", "behavior", "behaviour", "output", "input", "value", "values", "file", "files",
  "code", "line", "lines", "error", "errors", "exit", "true", "false", "null", "none", "still", "after",
  "before", "again", "same", "each", "every", "any", "all", "new", "old", "one", "two", "correct", "correctly",
  "properly", "expected", "actual", "result", "results", "returns", "return", "shows", "show", "displays",
  "display", "works", "work", "working", "user", "users", "data", "list", "item", "items", "name", "names"
]);

/**
 * The parts of a criterion that could identify something in a command or its output: identifiers, dotted names,
 * paths, `::` test ids. Length ≥ 4 and not a stopword — a 3-letter token matches too much to mean anything.
 */
export function acceptanceTokens(text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text ?? "").matchAll(/[A-Za-z_][A-Za-z0-9_.:/\\-]{3,}/g)) {
    const raw = m[0].replace(/[.:/\\-]+$/, "");
    if (raw.length < 4) continue;
    const lower = raw.toLowerCase();
    if (STOPWORDS.has(lower)) continue;
    // A bare English word with no identifier shape (no _ . : / - and no interior capital) is prose, not a name.
    if (!/[_.:/\\-]/.test(raw) && !/[a-z][A-Z]/.test(raw) && lower === raw) continue;
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(raw);
  }
  return out;
}

/** A fresh evidence store. Kept on ctx for the run; bounded so a long run cannot grow it without limit. */
export function createEvidenceStore(carried = []) {
  // v3.68.0: a continuation starts a fresh runAgent, so an un-seeded store meant the segment that calls finish()
  // had never "seen" the command that passed in segment 1. That is worse than the silence v3.64.0 fixed for the
  // file sets: an empty store makes `classifyAcceptance` report a criterion as never-passed and `auditNumbers`
  // report a real measurement as ungrounded — a FALSE ACCUSATION built out of a segment boundary.
  // v3.174.0: an entry says where it came from — `run` for a command the model ran, `gate` for a step of the exit
  // gate chain the companion carries in (see chainCarry). The audits read both alike; the record can tell them apart.
  const entries = (Array.isArray(carried) ? carried : [])
    .filter((e) => e && typeof e === "object" && typeof e.command === "string" && e.command.trim())
    .map((e) => ({ command: e.command, ok: e.ok === true, output: typeof e.output === "string" ? e.output : "", via: evidenceVia(e.via) }));
  return { entries: entries.slice(-MAX_ENTRIES) };
}

const evidenceVia = (via) => (via === "gate" ? "gate" : "run");

/**
 * Record one command. Only a command that PASSED becomes evidence — a name inside a failing run proves nothing.
 * A failed command is still recorded (with `ok: false`) so the audit can say "it ran, and it did not pass".
 */
export function recordCommandEvidence(store, { command, exitCode, stdout, stderr, via } = {}) {
  if (!store || !Array.isArray(store.entries)) return false;
  const line = String(command ?? "").trim();
  if (!line) return false;
  // A command KILLED by a signal or by our own timeout has `status: null`, and `Number(null) === 0` recorded
  // it as PASSING — so a suite that never finished stood as evidence that a criterion was met. An exit code that
  // was never reported is not a zero.
  const ok = providedNumberIs(exitCode, 0);
  // v3.59.0: a FAILING command's output is retained too. Acceptance still ignores it — `classifyAcceptance`
  // skips every `!ok` entry, because a criterion asserts success and only a passing command can evidence that.
  // Number provenance asks a different question: where did this figure come from. "12 tests still fail" is an
  // honest number out of a red run, and demanding it come from a green one would punish the honest report.
  // FEEDBACK (benchmarks §7 #3 — E3: "600 passed appears in no command this run ran", about a run that DID
  // run it): a head-only slice loses exactly the line the audits need — a test runner prints its summary at
  // the END of a long output, so every sizeable suite run stored 4 000 chars of progress dots and dropped
  // `1 failed, 600 passed`. The agent then read its own truthful summary flagged as unverifiable and was
  // confused at iteration 28. Head AND tail are kept now — the same distillation lesson the run output
  // already learned ("keep the failure summary, not a blind head-slice"), applied to the evidence store.
  const rawOut = `${String(stdout ?? "")}\n${String(stderr ?? "")}`;
  const output =
    rawOut.length <= MAX_OUTPUT_CHARS
      ? rawOut
      : `${rawOut.slice(0, Math.floor(MAX_OUTPUT_CHARS * 0.55))}\n…[middle truncated]…\n${rawOut.slice(-Math.floor(MAX_OUTPUT_CHARS * 0.4))}`;
  store.entries.push({ command: line, ok, output, via: evidenceVia(via) });
  if (store.entries.length > MAX_ENTRIES) store.entries.splice(0, store.entries.length - MAX_ENTRIES);
  return true;
}

/**
 * Classify one criterion against the store.
 * Returns { state, token, where } — `token` and `where` name the evidence when there is any, so the report can
 * show WHAT was matched rather than asserting a verdict the reader has to trust.
 */
export function classifyAcceptance(criterion, store) {
  const tokens = acceptanceTokens(criterion);
  if (tokens.length === 0) return { state: "prose", token: null, where: null };
  const entries = Array.isArray(store?.entries) ? store.entries : [];
  for (const entry of entries) {
    if (!entry.ok) continue;
    for (const token of tokens) {
      const needle = token.toLowerCase();
      if (entry.command.toLowerCase().includes(needle)) return { state: "evidenced", token, where: entry.command };
      if (entry.output.toLowerCase().includes(needle)) {
        return { state: "evidenced", token, where: `output of \`${entry.command}\`` };
      }
    }
  }
  return { state: "unevidenced", token: tokens[0], where: null };
}

/**
 * Audit every COMPLETED step that carries an acceptance criterion. A pending step is not a claim, so it is not
 * audited: the criterion is only a promise once the model says the step is done.
 */
export function auditAcceptance(plan, store) {
  const steps = Array.isArray(plan) ? plan : [];
  const evidenced = [];
  const unevidenced = [];
  const prose = [];
  for (const step of steps) {
    if (step?.status !== "completed") continue;
    const criterion = typeof step.acceptance === "string" ? step.acceptance.trim() : "";
    if (!criterion) continue;
    const row = { description: String(step.description ?? "").trim(), acceptance: criterion };
    const verdict = classifyAcceptance(criterion, store);
    if (verdict.state === "evidenced") evidenced.push({ ...row, token: verdict.token, where: verdict.where });
    else if (verdict.state === "prose") prose.push(row);
    else unevidenced.push({ ...row, token: verdict.token });
  }
  return { evidenced, unevidenced, prose, audited: evidenced.length + unevidenced.length + prose.length };
}

/**
 * The one-shot finish hold, or null. Fires ONLY on `unevidenced` — a criterion that names something checkable
 * which was never seen to pass. A `prose` criterion is reported, never held on: holding a run because a
 * criterion cannot be machine-checked would punish the model for the engine's limit.
 */
export function acceptanceHoldMessage(audit) {
  const missing = audit?.unevidenced ?? [];
  if (missing.length === 0) return null;
  const lines = missing
    .slice(0, 5)
    .map((r) => `- step "${r.description}" — acceptance: ${r.acceptance}${r.token ? ` (nothing matching \`${r.token}\` was seen to pass)` : ""}`);
  return (
    "finish refused (one-time check): you marked these step(s) COMPLETE and gave each an acceptance criterion — " +
    "the thing that proves it works — but no command that PASSED this run mentions what they name:\n" +
    `${lines.join("\n")}\n` +
    (missing.length > 5 ? `(+${missing.length - 5} more)\n` : "") +
    "Run the check each criterion names (the test, the command, the script) and let it pass, so the claim rests " +
    "on something other than the checkmark you wrote yourself. If a criterion CANNOT be checked by running " +
    "anything — it is a visual or manual behaviour — say so explicitly in your finish summary and state what you " +
    "did observe. Do not re-word the criterion to make it look checked."
  );
}

/** One line for the report/verdict, or null when no completed step carried a criterion. */
export function acceptanceSummary(audit) {
  if (!audit || audit.audited === 0) return null;
  const parts = [`${audit.evidenced.length}/${audit.audited} acceptance criteria backed by a passing command`];
  if (audit.unevidenced.length > 0) parts.push(`${audit.unevidenced.length} named a check that was never seen to pass`);
  if (audit.prose.length > 0) parts.push(`${audit.prose.length} not mechanically verifiable (stated as behaviour, not a command)`);
  return `Plan acceptance: ${parts.join("; ")}.`;
}

// ── the opt-out this audit shipped with (v3.67.0) ─────────────────────────────────────────────────
//
// PROMPTED BY the ARC-AGI-3 skill report, whose mechanism is neither a prompt nor a skill: the tool call is
// REJECTED unless the model filled in its reasoning and its prediction of the next step. The field is not
// optional, so there is no way to answer without doing the thinking. That is the part worth having.
//
// Held up against this file, it names a hole. `auditAcceptance` opens with `if (!criterion) continue;` — a step
// with no acceptance criterion is skipped in silence — and `update_plan`'s schema calls the field "Optional but
// recommended". So the whole v3.51.0 mechanism is opt-out, at the model's discretion, for free: state a
// criterion and it may be held against you, state none and nothing is checked at all. The plan-critique prompt
// asks for one, which makes it a directive with no check behind it.
//
// The answer is NOT to make the schema field hard-required: `update_plan` is cheap bookkeeping called many times
// a run, and rejecting it over a trivial step ("read the file") would spend turns on noise. The consequential
// moment is `finish()`, so that is where the omission is made visible — once, and only in the configuration
// where it actually costs something.

/** How much of the plan's completed work said what would prove it. */
export function acceptanceCoverage(plan) {
  const steps = Array.isArray(plan) ? plan.filter((s) => s && typeof s === "object") : [];
  const completed = steps.filter((s) => s.status === "completed");
  const withCriterion = completed.filter((s) => typeof s.acceptance === "string" && s.acceptance.trim());
  return {
    steps: steps.length,
    completed: completed.length,
    withCriterion: withCriterion.length,
    // TOTAL opt-out only. Partial coverage means the audit is live and already doing its work, and a one-step
    // plan is a formality — holding on either would trade precision for reach, which is the wrong trade for a
    // check whose whole value is that it is never a false accusation.
    absent: steps.length > 1 && completed.length > 0 && withCriterion.length === 0
  };
}

/** Did any command actually PASS this run? A run with real passing evidence is not resting on its checkmarks. */
export function hasPassingEvidence(store) {
  return Array.isArray(store?.entries) && store.entries.some((e) => e?.ok === true);
}

/**
 * The one-shot hold. Fires only when the run marked planned work complete, gave NO criterion for any of it, and
 * ran NOTHING that passed — so every claim of completion rests on a checkmark the model wrote itself. Both
 * honest exits end the run: name what would prove it and run that, or say plainly that nothing here is runnable.
 */
export function acceptanceMissingHoldMessage(coverage, store) {
  if (!coverage?.absent || hasPassingEvidence(store)) return null;
  return (
    `finish refused (one-time check): you marked ${coverage.completed} of ${coverage.steps} planned step(s) ` +
    "COMPLETE, gave an acceptance criterion for none of them, and no command PASSED this run. Every claim that " +
    "this work is done currently rests on a checkmark you wrote yourself.\n\n" +
    "`update_plan` takes an `acceptance` per step — the specific test name or observable behaviour that proves " +
    "the step WORKS, not 'edit applied'. Do ONE of these now:\n" +
    "  1. Add the acceptance criteria (update_plan), RUN what they name, and finish once something passes.\n" +
    "  2. If nothing here can be checked by running anything — it is visual or manual — say so explicitly in " +
    "your finish summary and state what you actually observed.\n" +
    "Then call finish; it will be accepted either way. Do not invent a criterion you have not run."
  );
}
