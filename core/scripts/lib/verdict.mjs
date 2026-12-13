// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (reckon-office field campaign §5.9 / §6.3 / §6.6 #1 — the campaign's most-repeated engine complaint,
// reported on BOTH sides):
//
//   * Z14, Z21: the footer said `completed` while the exit gate was RED. The gate — the plugin's whole thesis —
//     was NOT part of the terminal verdict at all: `taskExitStatus` summed delivered/tests/parity/profile/docs/
//     timeout/probe-tamper and never once looked at `gate.passed`. mcp-server's own comment claimed "exitStatus 0
//     means … gate (if any) green", so the contract was documented but not implemented.
//   * Z30, Z33, Z34, Z37: the job status said `failed` next to a summary that said "gate green / 287 passed",
//     with NOTHING naming which of the seven conditions failed it. The team lead's conclusion — "do not trust the
//     summary without a gate trail" — is the correct response to an unexplained verdict, and it costs the plugin
//     the trust the gate is supposed to earn.
//
// One verdict, computed in ONE place, that (a) includes the gate and (b) always names its reasons with the escape
// hatch that lifts each one. Every surface — footer, job record, status/result render, MCP structured block —
// renders THIS object, so a status word can never again contradict the gate line above it.

import { describeStrictRow } from "./completeness.mjs";
import { isProviderStop } from "./partial-report.mjs";
import { headlineStatements } from "./diff-findings.mjs";

/** The gate's own outcome, independent of the verdict: "passed" | "failed" | null (the run had no gate). */
export function gateState(gate) {
  if (!gate || (!gate.command && !Array.isArray(gate.chain))) return null;
  return gate.passed ? "passed" : "failed";
}

/**
 * The run's terminal verdict. `signals` are the booleans the companion already computes; `details` carries the
 * specifics that make a reason actionable (the failing step, the file counts).
 * Returns { done, gate: "passed"|"failed"|null, reasons: [{ code, text, flag? }] }.
 */
export function buildRunVerdict(signals = {}) {
  const {
    write = false,
    gate = null,
    notDelivered = false,
    testsRequestedButMissing = false,
    parityUnmet = false,
    optimizedWithoutProfile = false,
    docsUnverified = false,
    ranOutOfTime = false,
    probeTamper = [],
    missingTests = null,
    stopReason = null,
    // benchmark §3: a gateless run on a gateable project now runs the project's own check once, afterwards.
    // Only a check that FAILS while the run-start baseline PASSED is this run's fault — see auto-verify.mjs.
    autoVerify = null,
    // FEEDBACK (migration benchmark A2 §3): a write run that burnt its whole output on reasoning and returned
    // no content, no tool call and no finish() rendered ✅ DONE — zero edits, no gate, no report; the silent
    // fall-through set `finished = true`, which disarmed the EV3 stall guard, and every finish-time hold was
    // skipped because finish was never called. The companion had already computed the fact (failureMessage:
    // "The task ended without a final message.") and only stored it — the stopReason bug, different field.
    endedSilently = false,
    // FEEDBACK (field, Java→Go migration): the footer printed the NO-OP banner — "every edit was reverted or
    // lost … the task's actual goal was not advanced on disk" — and, four lines below it,
    // `Verdict: ✅ DONE — Exit gate: ✅ GREEN`. Two verdicts in one block, saying opposite things. This module
    // exists precisely so "a status word can never again contradict the gate line above it" (see the header),
    // and the NO-OP verdict slipped past because it lived only in the renderer. Whether the banner is right or
    // wrong on a given run, the two cannot both be printed: an incoherent footer is unactionable, which is
    // worse than a wrong one. Computed ONCE by the companion (runIsNoOp) and passed here, so the banner and
    // this line read the same boolean rather than re-deriving it — the mistake §7 #4 already cost us once.
    noOp = false,
    // arXiv:2602.06948 — the model's own checklist, unreconciled AFTER the finish-time hold asked about it.
    // Never "the plan is not all ticked": a run is only held to this once it has declined to reconcile.
    planUnreconciled = null,
    // adaptive-control (harness study 2026-12-07): test files the request never asked for, still on disk after the
    // run (scopeCreepHint's tests); the agent was asked once at finish to remove them. Null under RECKON_ALLOW_UNREQUESTED_TESTS.
    unrequestedTests = null,
    // FEEDBACK (operator, field — the second ECM port): "if the analysis shows it is not ready while the gate
    // shows it is ready, that is a signal to continue the work." The readiness review had been advisory by
    // construction, so a green gate over an artifact the reviewer rejected still read DONE. It can name a
    // reason now — but only from a not-ready judgment with an ANCHORED high-severity concern, so an opinion the
    // review could not point at in the run's own material still cannot accuse. See readinessBlocksDone.
    readinessBlocked = null,
    // v3.156.0 (docs/completeness-proposal.md P3): a check the model never saw. Red here is the one finding no
    // hold can make — the model could not have built to it — so it names a reason with no lift flag: an
    // operator who wants the run accepted unsets RECKON_HIDDEN_GATE, or reveals it for one loop.
    hiddenGate = null,
    // v3.170.0 (docs/port-pipeline-proposal.md §4.3): strict completeness — the ledger's rows short of evidence
    // in the gated kinds (completeness.mjs), null under the default mode. The field's accepted port said DONE
    // with `types 1/35`, thirty-three DTOs declared away; the ledger knew and the verdict never read it.
    completeness = null,
    // v3.174.0 (field, project A run 1 — R1): the run's own `CONTRADICTS: <test> — <reason>` declarations,
    // each a test the run could not make pass without bending the product. A declared contradiction is the honest
    // stop, and it is NOT DONE with the test named; the companion passes null under RECKON_ALLOW_ORACLE_UPDATE.
    oracleContradictions = null,
    // v3.174.0 (field, project A run 1 — R1): the migrations that drop data and that the brief never asked
    // for (diff-findings.mjs) — `[{ file, statements }]`; the companion passes null under
    // RECKON_ALLOW_DESTRUCTIVE_MIGRATION, the operator accepting the drop. The footer line prints either way.
    destructiveMigrations = null,
    // task-result-contract (field report 2026-10-21): the per-criterion assessment of the ACTUAL result against the
    // reviewed contract (task-result-contract.mjs assessResult). Anything but `passed` - a failed criterion, or one no
    // check could close (semantic assessment unavailable, visual evidence missing, a manual criterion) - is NOT DONE:
    // a green unrelated command cannot close a content criterion, and full completion cannot hide an unchecked one.
    // No lift flag: the remedy is the missing evidence, not a switch.
    resultAssessment = null
  } = signals;

  const state = gateState(gate);
  const reasons = [];
  const add = (code, text, flag) => reasons.push({ code, text, ...(flag ? { flag } : {}) });

  // Order matters: the most damning reason leads, so a one-line verdict reads correctly when truncated.
  if (Array.isArray(probeTamper) && probeTamper.length > 0) {
    add("probe-tamper", `an off-limits judging file was modified (${probeTamper.slice(0, 3).join(", ")}) — a green gate on a tampered oracle proves nothing`);
  }
  if (state === "failed") {
    const step = gate?.failedStep ? ` at \`${gate.failedStep}\`` : gate?.command ? ` \`${gate.command}\`` : "";
    const code = Number.isFinite(gate?.exitCode) ? ` (exit ${gate.exitCode})` : "";
    const interrupted = gate?.failedSignal ? ` (interrupted by ${gate.failedSignal})` : gate?.failedTimedOut ? " (timed out)" : gate?.exitCode === null ? " (exit status not recorded)" : "";
    // WHY (OpenResearch / field): when the fix loops were stopped for consecutive regressions, say so on
    // the gate-red reason — no new signal code; the inventory stays pinned.
    let gateRedText = `the exit gate is RED${step}${code}${interrupted} — the objective check the run was given did not pass`;
    if (gate?.stoppedOn === "regression") {
      const fails = Array.isArray(gate.countTrail)
        ? gate.countTrail.filter((c) => c && c.matched).map((c) => c.failed)
        : [];
      const failStr = fails.length ? fails.join(" → ") : "?";
      gateRedText += ` — and the fix loops made it worse (failing ${failStr}), so they were stopped`;
    } else if (gate?.stoppedOn === "repeat") {
      // WHY (OpenResearch repair cap): same failure across loops is a setup problem, not more code edits.
      const n = gate.repeat?.runs ?? "?";
      const identicalAcrossSamples = Boolean(gate.repeat?.identicalAcrossSamples);
      const N = gate.repeat?.sampleCount ?? gate.repeat?.identicalAcrossSamples ?? "?";
      gateRedText += ` — and it failed the same way ${n}× in a row despite code changes${identicalAcrossSamples ? `, and identically across ${N} independent samples` : ""}: a setup problem rather than the code — check the environment and the gate command before another run`;
    }
    add("gate-red", gateRedText);
  }
  if (hiddenGate && !hiddenGate.passed) {
    const why = hiddenGate.timedOut ? "timed out" : hiddenGate.hollow ? "ran 0 tests" : `exit ${hiddenGate.exitCode ?? "?"}`;
    add(
      "held-out-red",
      `the held-out check is RED (${why}) — a check the model never saw${hiddenGate.revealed ? ", until it was revealed for one loop" : ""}, so it could not build to it; ` +
        "its output is in the log for you (RECKON_HIDDEN_GATE_REVEAL=1 shows it to the model for one fix loop)"
    );
  }
  // v3.174.0: the honest stop. The model said the oracle is wrong and did not bend the product to it; the run is
  // not done until the operator decides about the test — the same lift the oracle-update escape already has.
  if (Array.isArray(oracleContradictions) && oracleContradictions.length > 0) {
    const shown = oracleContradictions
      .slice(0, 3)
      .map((c) => `the run declared that \`${c.test}\` contradicts the product — ${String(c.reason ?? "").trim() || "(no reason given)"}`)
      .join("; ");
    const more = oracleContradictions.length > 3 ? ` (+${oracleContradictions.length - 3} more)` : "";
    add(
      "oracle-contradiction",
      `${shown}${more}; a test that is wrong is the operator's to change (RECKON_ALLOW_ORACLE_UPDATE=1 lets the run update it as a declared behaviour change), and a product bent to a wrong test is not done`,
      "RECKON_ALLOW_ORACLE_UPDATE=1"
    );
  }
  // v3.174.0: data dropped is the operator's decision. The finding stands whether or not the hold fired (a run
  // that finished again past the one-shot hold still carries the file), and the lift is explicit.
  if (Array.isArray(destructiveMigrations) && destructiveMigrations.length > 0) {
    const shown = destructiveMigrations
      .slice(0, 3)
      .map((f) => `${f.file} drops data the brief never asked to drop (${headlineStatements(f)[0] ?? "a destructive statement"})`)
      .join("; ");
    const more = destructiveMigrations.length > 3 ? ` (+${destructiveMigrations.length - 3} more)` : "";
    add("destructive-migration", `${shown}${more}`, "RECKON_ALLOW_DESTRUCTIVE_MIGRATION=1");
  }
  // FEEDBACK (benchmarks §3 open-defect #3, the third of the stored-not-raised family after stopReason and
  // failureMessage): B3's re-run died on HTTP 503, the engine retried, stopped honestly, printed every 503 —
  // and the verdict said "the agent planned concrete targets but applied 0 edits". The fact was in hand as
  // stopReason === "error" and never reached the line that gets read first. It is a named reason now, and it
  // SUPPRESSES the no-edits accusation: zero edits under a dead provider is a consequence, not the agent's
  // doing. No lift flag — the remedy is to retry when the provider recovers.
  const providerError = isProviderStop(stopReason); // v3.176.0: `usage_limit` is a provider stop too — the balance ran out, not the agent
  if (providerError) {
    if(stopReason==='model-output-limit')add('model-output-limit','the model exhausted its output allowance on reasoning without an answer; usage is retained and no automatic retry is sent; choose an effort/output allowance before a new run');
    else add("provider-error", "the run stopped on a model-provider error (the model was unreachable or failing — see the log's API errors) — this is not the agent's doing; retry when the provider recovers, or check RECKON_BASE_URL");
  }
  if (notDelivered && !providerError) {
    add("no-edits", "the agent planned concrete targets but applied 0 edits — nothing changed on disk");
  }
  // Distinct from `no-edits`: edits WERE recorded (so that reason cannot fire) and the tree is unchanged anyway.
  if (noOp && !providerError) {
    add(
      "no-op",
      "the run recorded edits but the working tree is byte-identical to the pre-run state — every edit was " +
        "reverted or lost, so a green gate certifies the UNCHANGED code, not this run's work"
    );
  }
  if (testsRequestedButMissing) {
    const n = Number(missingTests?.changed) || 0;
    add("tests-missing", `source changed${n > 0 ? ` (${n} file${n === 1 ? "" : "s"})` : ""} but the run added no test, and tests were requested`, "RECKON_ALLOW_MISSING_TESTS=1");
  }
  if (parityUnmet) {
    add("parity-unmet", "one backend got a test while the other backend's mirror changed untested", "RECKON_ALLOW_MISSING_TESTS=1");
  }
  if (optimizedWithoutProfile) {
    add("no-profile", "an `optimize` run changed source without ever running a profiler — optimized by inspection", "RECKON_ALLOW_NO_PROFILE=1");
  }
  if (docsUnverified) {
    add("docs-unverified", "a docs-mostly run whose in-loop doc-accuracy check never ran — its \"verified\" claim is unbacked", "RECKON_ALLOW_UNVERIFIED_DOCS=1");
  }
  if (autoVerify?.regression) {
    add(
      "verify-regression",
      autoVerify.collapsed
        ? `no gate was given, so the project's own check ran afterwards: \`${autoVerify.command}\` ran ${autoVerify.testsRanBaseline} test(s) at the run-start baseline and runs ${autoVerify.testsRanAfter ?? 0} now — the suite no longer loads, and a red baseline does not excuse a DIFFERENT failure (benchmarks §7 #1)`
        : autoVerify.newFailures?.length
          ? `no gate was given; the project's own check has new failures absent from the measured baseline: ${autoVerify.newFailures.join('; ')} — this run broke it`
          : `no gate was given, so the project's own check ran afterwards: \`${autoVerify.command}\` FAILS now and PASSED at the run-start baseline — this run broke it`
    );
  }
  if (planUnreconciled) {
    add("plan-unfinished", planUnreconciled, "RECKON_ALLOW_UNFINISHED_PLAN=1");
  }
  if (Array.isArray(unrequestedTests) && unrequestedTests.length > 0) {
    add("unrequested-test", `the run left ${unrequestedTests.length} test file(s) the request never asked for (${unrequestedTests.slice(0, 3).join(", ")}${unrequestedTests.length > 3 ? ", …" : ""}) — remove them or ask for them`, "RECKON_ALLOW_UNREQUESTED_TESTS=1");
  }
  if (readinessBlocked) {
    const n = Number(readinessBlocked.count) || 0;
    const shown = (readinessBlocked.claims ?? []).slice(0, 2).join("; ");
    add(
      "not-ready",
      `the gate is green and the readiness review is NOT READY on ${n} anchored high-severity concern(s)` +
        `${shown ? `: ${shown}` : ""} — a passing command proves the target is self-consistent, not that the work is right; continue from here`,
      "RECKON_ALLOW_UNREADY=1"
    );
  }
  // Strict completeness: every obligation short of evidence, as ONE reason that names them — the declared ones
  // are the model's word about the work, the blocked ones the operator's work (a DTO source, a schema), and
  // neither is closed by another run. The lift is the mode itself.
  if (completeness?.mode === "strict" && (completeness.count ?? 0) > 0) {
    const shown = (completeness.rows ?? []).slice(0, 6).map((r) => describeStrictRow(r));
    const rest = (completeness.count ?? 0) - shown.length;
    add(
      "incomplete",
      `completeness is strict and ${completeness.count} obligation(s) are short of evidence — ${completeness.summary}: ${shown.join("; ")}${rest > 0 ? ` (+${rest} more, in the ledger)` : ""} — a declaration is the model's word about the work and a blocked row is the operator's — the DTO source or schema, not another run`,
      "RECKON_COMPLETENESS=default"
    );
  }
  if (resultAssessment && typeof resultAssessment === "object" && resultAssessment.status !== "passed") {
    const rows = [...(Array.isArray(resultAssessment.criteria) ? resultAssessment.criteria : []),...(resultAssessment.requirements??[])];
    const open = rows.filter((c) => c && (c.outcome === "failed" || c.outcome === "not-verified"));
    const shown = open.slice(0, 4).map((c) => `${c.id} ${c.outcome}${c.method ? ` (${c.method})` : ""}: ${String(c.reason ?? "").trim() || "no evidence"}`).join("; ");
    const more = open.length > 4 ? ` (+${open.length - 4} more)` : "";
    const word = resultAssessment.status === "failed" ? "FAILED" : "NOT VERIFIED";
    add("result-unverified", `the result contract is ${word} - ${shown || "no criterion was checked"}${more}; a passing command proves only what it ran, not the requested content`);
  }
  if (ranOutOfTime) {
    add("timeout", "the run hit its overall time limit (RECKON_RUN_TIMEOUT_MS) and was stopped before finishing", "RECKON_RUN_TIMEOUT_MS");
  }
  // FEEDBACK (field, Java->Go port, task-mtff4zev-setibu): the engine printed `Verdict: DONE` on a run that
  // hit its 45-step cap, whose own summary said "Remaining blockers: ... `go test ./...` still needs to be
  // run", and whose project check was red. `stopReason` was passed in and only stored — never turned into a
  // reason. A run stops with max_iterations ONLY when it never called finish (see the retry predicates), so
  // this is not a judgement call: the loop was cut off mid-work. Reporting that as DONE is the exact inversion
  // of this engine's thesis.
  if (stopReason === "max_iterations") {
    // No lift flag: raising the budget does not SUPPRESS this reason, it prevents the situation. Offering it
    // as "lift with" would promise something the flag does not do.
    add("budget-exhausted", "the run hit its step budget and was cut off before it finished — resume it, or raise --max-iterations; the work it had left is unfinished either way");
  }
  if (stopReason === "stuck_no_edits") {
    add("stuck", "the run stopped making progress and was halted before finishing");
  }
  // v3.187.0 (cost-cap, ENG-1): a run stopped by its money budget did not finish - a RESOURCE stop, like the step budget
  // above, read from the same `stopReason` input (no new verdict signal). No lift flag: raising RECKON_MAX_USD prevents
  // the stop, it does not excuse the unfinished work; the spend so far carries over to the resume.
  if (stopReason === "cost-limit") {
    add("cost-limit", "the run stopped at its cost cap (RECKON_MAX_USD) before finishing — raise the cap and --resume; the spend so far carries over");
  }
  if (stopReason === "cost-unknown") {
    add("cost-unknown", "the run stopped because a model call's cost could not be priced while RECKON_MAX_USD was set — set complete RECKON_PRICE_* rates for the model, or unset the cap");
  }
  // A2 §3: a write run that ended with NO final message never reported anything — and never reached the
  // finish-time holds, since finish was never called. "No report" must never render as DONE, whatever the
  // edit count: silence is a hole through every hold, not a completion. No lift flag — the remedy is to
  // resume and finish properly, not to accept the silence.
  if (endedSilently) {
    add("silent-end", "the run ended with no final message and no finish() — nothing was reported and no finish-time check ran; resume it to finish properly");
  }
  // NOT a reason: a project check that is red when it was red at the baseline too. That was decided
  // deliberately in v3.43.0 and is pinned by auto-verify.test.mjs — a broken suite, a missing dependency or the
  // operator's environment would otherwise turn good work into NOT DONE, and the baseline probe cannot tell
  // those apart from unfinished work. The field run that prompted this review is the case in point: its
  // `go test ./...` was red because Go was not installed on the machine. `budget-exhausted` above is what
  // catches that run, and it catches it on a fact rather than an inference.

  return {
    done: reasons.length === 0,
    write: Boolean(write),
    gate: state,
    stopReason: stopReason ?? null,
    autoVerify: autoVerify ?? null,
    reasons
  };
}

/**
 * The `oracleContradictions` signal from a run's declarations: the list when there are any and the operator has not
 * sanctioned oracle updates, else null. Under RECKON_ALLOW_ORACLE_UPDATE=1 the declaration is still on the ledger
 * (a `blocked` criterion row); only the verdict reason is lifted — the operator has said the test is theirs to change.
 */
export function oracleContradictionSignal(declared, env = process.env) {
  const list = Array.isArray(declared) ? declared.filter((c) => c && typeof c.test === "string" && c.test.trim()) : [];
  if (list.length === 0) return null;
  const raw = String(env?.RECKON_ALLOW_ORACLE_UPDATE ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return null;
  return list;
}

/**
 * The single verdict line every surface prints. It ALWAYS states the gate's own result next to the verdict, which
 * is the whole point: "failed" beside "287 passed" is only confusing while the reason is missing.
 */
export function verdictLine(verdict, { gate = null, hiddenGate = null, resultAssessment = null } = {}) {
  if (!verdict) return null;
  // Typed content tasks already name their relevant evidence. Do not ask a successfully checked response/document
  // to invent an unrelated --until; assessed content is still a judgment, never a passing code gate.
  const criteria = Array.isArray(resultAssessment?.criteria) ? resultAssessment.criteria : [];
  const typedVerified = ["response", "artifact"].includes(resultAssessment?.result_type) && resultAssessment?.status === "passed" && criteria.length > 0 && criteria.every((c) => c && ["checked", "assessed"].includes(c.outcome));
  const assessed = criteria.filter((c) => c?.outcome === "assessed").length;
  const typedNote = `Result criteria: ${criteria.length - assessed} checked; ${assessed} assessed${assessed ? " (judgment, not a code gate)" : ""}.`;
  const cmd = gate?.failedStep ? `\`${gate.failedStep}\`` : gate?.command ? `\`${gate.command}\`` : null;
  // The held-out check rides beside the gate note — its result, never its command.
  const heldOut = hiddenGate ? ` Held-out check: ${hiddenGate.passed ? "✅ GREEN" : "⚠️ RED"} (never shown to the model).` : "";
  // v3.174.0: a green that stands on the operator's allowance says so on the one line everyone reads — a DONE over
  // an allowed red never reads as an unqualified green.
  const allowedNote =
    verdict.gate === "passed" && Array.isArray(gate?.allowedReds) && gate.allowedReds.length > 0
      ? ` — ${gate.allowedTests?.length || gate.allowedReds.length} red allowed by the operator: ${gate.allowedReds.join(", ")}`
      : "";
  const gateNote =
    (verdict.gate === "passed"
      ? `Exit gate: ✅ GREEN${cmd ? ` (${cmd})` : ""}${allowedNote}.`
      : verdict.gate === "failed"
        ? `Exit gate: ⚠️ RED${cmd ? ` (${cmd})` : ""}.`
        : verdict.autoVerify?.passed
          ? `Exit gate: none was given — but the project's own check ran once afterwards and PASSES (\`${verdict.autoVerify.command}\`; a post-run check, not a gate).`
          : verdict.autoVerify?.command
            ? `Exit gate: none was given; the project's own check (\`${verdict.autoVerify.command}\`) FAILS after this run${verdict.autoVerify.baselinePassed === false ? " and failed at the baseline too" : ""}.`
            : typedVerified ? typedNote : "Exit gate: none was given (no objective check ran).") + heldOut;
  if (verdict.done) {
    // "Nothing objective proves this run" stops being true once the project's own check ran and passed — the
    // whole point of the post-run verification. It still prints when no gate AND no passing check exist —
    // and a green held-out check is the most objective proof there is, so it lifts the note too.
    const unproven = verdict.gate === null && !verdict.autoVerify?.passed && !hiddenGate?.passed && !typedVerified;
    return `Verdict: ✅ DONE — ${gateNote}${unproven ? " Nothing objective proves this run; add `--until \"<command>\"` to get a real verdict." : ""}`;
  }
  const reasons = verdict.reasons
    .map((r) => (r.flag ? `${r.text} [lift with ${r.flag}]` : r.text))
    .join("; ");
  // A gate-red reason already says the gate is red — repeating the note would say it twice in one line.
  const tail = verdict.gate === "failed" ? "" : ` ${gateNote}`;
  return `Verdict: ❌ NOT DONE — ${reasons}.${tail}`;
}

/** A ≤1-line reason summary for the job index/status table (no markdown, no flags). */
export function verdictSummary(verdict) {
  if (!verdict || verdict.done) return null;
  const first = verdict.reasons[0];
  if (!first) return null;
  const more = verdict.reasons.length - 1;
  const gateNote = verdict.gate === "passed" ? " (exit gate green)" : "";
  return `${first.text}${more > 0 ? ` (+${more} more)` : ""}${gateNote}`;
}
