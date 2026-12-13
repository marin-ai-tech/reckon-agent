// SPDX-License-Identifier: AGPL-3.0-or-later
// The alternate task-run ENGINES lifted out of the companion monolith: best-of-N (+ optional judge panel), its
// evolutionary variant (breed the next generation when none passes), and Boomerang sub-task decomposition. Each runs
// the agent one or more times — often in isolated git worktrees — the gate/judges select a winner, and the winning
// diff is replayed onto the workspace. All are called only from executeTaskRun; each takes a runOptions/request
// bundle and returns one agentResult-shaped object. Extracted verbatim (behavior-preserving).
import path from "node:path";
import os from "node:os";
import { getRepoRoot, addWorktree, removeWorktree, captureWorktreeDiff, applyDiff } from "./git.mjs";
import { resolveGateStepTimeoutMs, resolveAllowZeroTests, runGateChain, buildGateContinuePrompt, GATE_TIMEOUT_MS, failureSignature } from "./gate.mjs";
import { fitnessScore, parseTestCounts } from "./fitness.mjs";
import { runBestOfN, runEvolution, resolveSamples, resolveGenerations, resolveJudges, rotateOrder, remapScores } from "./sampling.mjs";
import { resolveSubtasks, parseSlices, runBoomerang, buildSlicePrompt } from "./subtasks.mjs";
import { venvAugmentedEnv } from "./process.mjs";
import { streamChatCompletion, mergeUsage } from "./llm.mjs";
import { runAgent, resolveMaxIterations } from "./agent.mjs";
import { childRunOptions } from "./child-authority.mjs";
import { parseJudgeVerdict } from "./review-prompts.mjs";
import { judgeLogprobsEnabled, scoreItemsIndependently } from "./judge-score.mjs";
import { currentRunBudget, isBudgetStop } from "./run-cost-budget.mjs";
import { resolveJudgeContext, judgeChatCompletion, publicJudgeContext, judgeAllowsLogprobs } from "./judge-context.mjs";

/**
 * v3.187.0 (cost-cap, ENG-1): the judges, the selector panel and sampling's own catch blocks are FAIL-OPEN by design - a
 * judge fault must never condemn a candidate. A budget stop is not a fault: once the run's budget has stopped, every
 * later model request is refused, and a fail-open path that swallowed the refusal would let the engine return a winner
 * as if the run had completed. Each engine's result therefore carries the budget's stop as its stopReason, so the
 * verdict, the footer and the PARTIAL report name it; the winning diff that WAS selected is still applied (partial work
 * is kept, not discarded).
 */
export function withBudgetStop(result) {
  const stop = currentRunBudget()?.stopped;
  if (!stop || !result || typeof result !== "object") return result;
  if (result.stopReason === stop.reason) return result;
  return { ...result, stopReason: stop.reason, finished: false, budgetStop: stop };
}

export async function runBestOfNTask({ runOptions, workspaceRoot, gateChain, onProgress, methodId }) {
  const runEnv = runOptions.env ?? process.env; // ENG-4: keep the deferred profile with samples and their judges.
  const judgeContext = resolveJudgeContext({ env: runEnv, model: runOptions.model, apiKey: runOptions.apiKey, baseUrl: runOptions.baseUrl });
  const judgeChat = options => judgeChatCompletion(judgeContext, options);
  const repoRoot = getRepoRoot(workspaceRoot);
  const stepTimeout = resolveGateStepTimeoutMs(runEnv);
  const gateOpts = {
    env: venvAugmentedEnv(workspaceRoot, runEnv),
    timeout: stepTimeout > 0 ? stepTimeout : GATE_TIMEOUT_MS,
    allowZeroTests: resolveAllowZeroTests(runEnv)
  };
  // FEATURE #3 (judge panel): an anti-hack faithfulness verifier over the gate-passers (opt-in RECKON_JUDGES).
  // Each judge attacks the winning-candidate diff from ONE adversarial lens (refute-by-default) via a cheap
  // thinking-off model call; runBestOfN deprioritises a passer a strict majority condemns. Fail-open on any error.
  const judges = resolveJudges(runEnv);
  const judgeTaskText = (runOptions.initialMessages ?? [])
    .filter((m) => m.role === "user")
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .join("\n")
    .slice(0, 4000);
  const judge =
    judges > 0
      ? async (candidate, lens) => {
          const diff = String(candidate?.diff ?? "").slice(0, 8000);
          if (!diff.trim()) return { refuted: false, reason: "empty diff" };
          const prompt = [
            "You are an ADVERSARIAL code reviewer. Assume the candidate patch is a CHEAT until proven otherwise — your job is to REFUTE it.",
            "",
            `TASK:\n${judgeTaskText}`,
            "",
            `LENS — ${lens.key}: ${lens.ask}`,
            "",
            "CANDIDATE PATCH (unified diff):",
            diff,
            "",
            'Reply with STRICT JSON only: {"refuted": true|false, "reason": "<one short sentence>"}.',
            "refuted=true means this lens reveals a real problem (the patch games the gate, takes a distorting shortcut, or does not faithfully solve the task). refuted=false ONLY if it genuinely and faithfully addresses the task on THIS lens. When uncertain, prefer refuted=true.",
            "Classical-fallacy check on the patch's implied 'done' claim: affirming the consequent (green tests ≠ solved problem — do the tests cover the changed behavior?), hasty generalization (one working case ≠ the input space), circular verification (a test asserting the implementation's own output rather than the task's requirement), ignoratio elenchi (satisfying the check's letter while abandoning its purpose). If the pass rests on one of these, refuted=true and name the fallacy in the reason."
          ].join("\n");
          try {
            const res = await judgeChat({
              model: runOptions.model,
              messages: [{ role: "user", content: prompt }],
              thinking: { type: "disabled" }
            });
            return parseJudgeVerdict(res?.message?.content ?? "");
          } catch (error) {
            // v3.187.0 (cost-cap): a refused dispatch is said as such; the stop itself reaches the result (withBudgetStop).
            if (isBudgetStop(error)) return { refuted: false, reason: "judge not run — the cost budget stopped" };
            return { refuted: false, reason: "judge unavailable" }; // fail-open — never condemn on a fault
          }
        }
      : null;
  // FEATURE #1 (judge selection WITHOUT a gate): when no gate is configured, best-of-N has no objective winner —
  // a comparative judge panel over the candidate DIFFS (3 votes, averaged) becomes the selector. Only built when
  // judges are enabled AND there is no gate; with a gate the gate stays the arbiter.
  const hasGate = Array.isArray(gateChain) && gateChain.length > 0;
  const scoreCandidates =
    !hasGate && judges > 0
      ? async (cands) => {
          // FEATURE (arXiv:2607.05391 — G knob): independent per-candidate single-token scores with a
          // logprob EXPECTATION replace coarse comparative integers — no ties, real margins. K=2 votes
          // (G carries most of the SNR). When logprobs never come back, the comparative-JSON path below
          // stays the selector, so the upgrade can never be worse than the old behavior.
          if (judgeLogprobsEnabled(runEnv) && judgeAllowsLogprobs(judgeContext)) {
            try {
              const gScores = await scoreItemsIndependently({
                items: cands.map((c) => String(c?.diff ?? "")),
                taskText: judgeTaskText,
                itemHeader: "candidate patch (unified diff)",
                criteria:
                  "Judge FAITHFULNESS (solves the real problem, no gate-gaming / distorting shortcut), correctness, fit to the existing code, and risk.",
                call: (messages) => judgeChat({ model: runOptions.model, messages, thinking: { type: "disabled" }, logprobs: true })
              });
              if (gScores) return gScores;
            } catch {
              /* fall through to the comparative path */
            }
          }
          // ADOPTED FROM llm-as-a-verifier (the ring pass that opens their pivot tournament): this used to build ONE
          // prompt with CANDIDATE 1..N in index order and send it three times. Three votes on an identical
          // ordering do not average a positional bias away — they repeat it three times, and under prefix caching
          // the three replies are close to one reply paid for three times. Rotating the presentation per vote
          // costs nothing, gives every candidate a different slot, and makes the votes genuinely independent.
          const buildPrompt = (order) =>
            [
              "You are the SELECTOR — there is no automated test to rely on. Score each candidate patch for this task on",
              "a 0-10 scale (10 = best). Judge FAITHFULNESS (solves the real problem, no gate-gaming / distorting shortcut),",
              "correctness, fit to the existing code, and risk.",
              "",
              `TASK:\n${judgeTaskText}`,
              "",
              order.map((original, k) => `CANDIDATE ${k + 1}:\n${String(cands[original]?.diff ?? "").slice(0, 4000)}`).join("\n\n"),
              "",
              'Reply with STRICT JSON only: {"scores": [<n1>, <n2>, ...]} — one number per candidate, in order.'
            ].join("\n");
          const perCand = cands.map(() => []);
          for (let v = 0; v < 3; v += 1) {
            const order = rotateOrder(cands.length, v);
            try {
              const res = await judgeChat({ model: runOptions.model, messages: [{ role: "user", content: buildPrompt(order) }], thinking: { type: "disabled" } });
              const m = String(res?.message?.content ?? "").match(/\{[\s\S]*\}/);
              const arr = m ? JSON.parse(m[0]).scores ?? [] : [];
              // The scores come back in PRESENTATION order; remapping is what makes the rotation safe.
              remapScores(arr, order).forEach((n, original) => {
                if (Number.isFinite(n)) perCand[original].push(n);
              });
            } catch {
              /* skip this vote */
            }
          }
          return perCand.map((xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0));
        }
      : null;
  const { winner, collected, identicalFailure } = await runBestOfN({
    samples: resolveSamples(runEnv),
    onProgress,
    judges,
    judge,
    scoreCandidates,
    // FEEDBACK (research — TRACE contrastive): in bugfix/reproduce, among gate-passers prefer one that did NOT
    // modify a pre-existing test file (a passer that edited the oracle may have passed by weakening it). A
    // feature/tdd build legitimately adds/edits tests, so the contrastive guard is scoped to bugfix/reproduce.
    preferNoTestEdits: methodId === "bugfix" || methodId === "reproduce",
    runSample: async (i) => {
      const wt = path.join(os.tmpdir(), `reckon-sample-${process.pid}-${i}`);
      addWorktree(repoRoot, wt);
      try {
        const r = await runAgent(childRunOptions(runOptions, { workspaceRoot: wt }));
        // #1: with no gate, there is nothing to run — the sample is a non-passer selected by the judge panel.
        const g = hasGate ? await runGateChain(gateChain, { ...gateOpts, cwd: wt }) : { passed: false, steps: [] };
        // GA #1: partial-credit fitness — parse the gate output into a passed/failed test count so a non-passing
        // sample that fixes MORE tests beats one that fixes fewer (a gradient for selection, not just pass/fail).
        const gateOutput = (g.steps ?? []).map((st) => st?.output ?? "").join("\n");
        const counts = parseTestCounts(gateOutput);
        const fitness = fitnessScore({ gatePassed: g.passed, passed: counts.passed, failed: counts.failed, matched: counts.matched });
        return { passed: g.passed, edits: r.survivingEdits ?? r.editsApplied ?? 0, diff: captureWorktreeDiff(wt), agentResult: r, fitness, signature: failureSignature(g) };
      } finally {
        removeWorktree(repoRoot, wt);
      }
    }
  });
  const empty = { editsApplied: 0, survivingEdits: 0, touchedFiles: [], editedFiles: [], messages: [], finished: true };
  const samplesN = resolveSamples(runEnv);
  const passers = (collected ?? []).filter((c) => c && c.passed).length;
  const sampling = { samples: samplesN, passers, identicalFailure: identicalFailure ?? null, judge: publicJudgeContext(judgeContext) };
  if (!winner) return withBudgetStop({ ...empty, stopReason: "no_sample", sampling });
  const applied = applyDiff(repoRoot, winner.diff);
  if (!applied.ok) {
    onProgress?.({ message: `Best-of-N: replaying the winning sample's diff onto the workspace failed (${applied.error}).`, phase: null });
  }
  return withBudgetStop({ ...(winner.agentResult ?? empty), sampling });
}

// GA #3: evolutionary best-of-N (opt-in RECKON_EVOLVE). Run a population; if none passes the gate, breed the next
// generation from the fittest survivors — crossover of disjoint-file patches (apply + gate, no LLM) + LLM mutation
// (apply a survivor's partial patch, then resume the agent against the still-failing gate). The gate's partial-credit
// fitness (#1) drives selection. Reuses the best-of-N worktree isolation; the winning diff is replayed onto the tree.
export async function runEvolutionTask({ runOptions, workspaceRoot, gateChain, onProgress }) {
  const runEnv = runOptions.env ?? process.env;
  const repoRoot = getRepoRoot(workspaceRoot);
  const stepTimeout = resolveGateStepTimeoutMs(runEnv);
  const gateOpts = {
    env: venvAugmentedEnv(workspaceRoot, runEnv),
    timeout: stepTimeout > 0 ? stepTimeout : GATE_TIMEOUT_MS,
    allowZeroTests: resolveAllowZeroTests(runEnv)
  };
  const system = (runOptions.initialMessages ?? []).find((m) => m.role === "system");
  const gateCmd = gateChain?.[0]?.command ?? "the exit gate";
  const emptyCand = { passed: false, edits: 0, diff: "", fitness: -1, agentResult: null };
  const bredResult = (kind) => ({ ...empty, editsApplied: 1, survivingEdits: 1, finished: true, finalMessage: `Solution ${kind} from best-of-N survivors (evolutionary).` });
  const empty = { editsApplied: 0, survivingEdits: 0, touchedFiles: [], editedFiles: [], messages: [], finished: true };

  // Run the gate in a worktree -> { passed, fitness, output }.
  const gateIn = async (wt) => {
    const g = await runGateChain(gateChain, { ...gateOpts, cwd: wt });
    const output = (g.steps ?? []).map((st) => st?.output ?? "").join("\n");
    const counts = parseTestCounts(output);
    return { passed: g.passed, fitness: fitnessScore({ gatePassed: g.passed, passed: counts.passed, failed: counts.failed, matched: counts.matched }), output };
  };
  const inWorktree = async (tag, fn) => {
    const wt = path.join(os.tmpdir(), `reckon-evo-${process.pid}-${tag}`);
    addWorktree(repoRoot, wt);
    try {
      return await fn(wt);
    } finally {
      removeWorktree(repoRoot, wt);
    }
  };

  const runFresh = (gen, i) =>
    inWorktree(`${gen}-${i}`, async (wt) => {
      const r = await runAgent(childRunOptions(runOptions, { workspaceRoot: wt }));
      const g = await gateIn(wt);
      return { passed: g.passed, edits: r.survivingEdits ?? r.editsApplied ?? 0, diff: captureWorktreeDiff(wt), fitness: g.fitness, agentResult: r };
    });
  const evalChild = (gen, i, childDiff) =>
    inWorktree(`${gen}-x${i}`, async (wt) => {
      if (!applyDiff(wt, childDiff).ok) return emptyCand;
      const g = await gateIn(wt);
      return { passed: g.passed, edits: 1, diff: captureWorktreeDiff(wt), fitness: g.fitness, agentResult: bredResult("bred by crossover") };
    });
  const runMutation = (gen, i, parentDiff) =>
    inWorktree(`${gen}-m${i}`, async (wt) => {
      if (!applyDiff(wt, parentDiff).ok) return emptyCand;
      const pre = await gateIn(wt);
      if (pre.passed) return { passed: true, edits: 1, diff: captureWorktreeDiff(wt), fitness: pre.fitness, agentResult: bredResult("inherited") };
      const seed = buildGateContinuePrompt(gateCmd, pre.output, 40);
      const r = await runAgent(childRunOptions(runOptions, {
        workspaceRoot: wt,
        initialMessages: [system, { role: "user", content: seed }].filter(Boolean),
        resume: true
      }));
      const g = await gateIn(wt);
      return { passed: g.passed, edits: r.survivingEdits ?? r.editsApplied ?? 0, diff: captureWorktreeDiff(wt), fitness: g.fitness, agentResult: r };
    });

  const { winner, generationsRun, reason } = await runEvolution({
    populationSize: resolveSamples(runEnv),
    generations: resolveGenerations(runEnv),
    runFresh,
    evalChild,
    runMutation,
    onProgress
  });
  onProgress?.({ message: `Evolution: ${reason} after ${generationsRun} generation(s).`, phase: null });
  if (!winner || !winner.diff) return withBudgetStop({ ...empty, stopReason: "no_sample" });
  const applied = applyDiff(repoRoot, winner.diff);
  if (!applied.ok) {
    onProgress?.({ message: `Evolution: replaying the winning diff onto the workspace failed (${applied.error}).`, phase: null });
  }
  return withBudgetStop(winner.agentResult ?? empty);
}

// FEEDBACK (tester frontier #2 — Boomerang): merge the per-slice runAgent results into one agentResult-shaped
// object for the downstream gate/reconcile/footer (union the touched files, sum the edit counts, sum usage,
// and join the slice summaries into the final message).
export function mergeSliceResults(runs) {
  const touched = new Set();
  let editsApplied = 0;
  let survivingEdits = 0;
  let editAttempts = 0;
  let profilerRuns = 0;
  const profilerSummaries = [];
  let usage;
  for (const r of runs) {
    (r.touchedFiles ?? []).forEach((f) => touched.add(f));
    editsApplied += r.editsApplied ?? 0;
    survivingEdits += r.survivingEdits ?? 0;
    editAttempts += r.editAttempts ?? 0;
    profilerRuns += r.profilerRuns ?? 0; // optimize profile-first: a profiler in ANY slice counts
    profilerSummaries.push(...(r.profilerSummaries ?? [])); // #3 observability: keep every slice's profile line
    usage = usage ? mergeUsage(usage, r.usage) : r.usage;
  }
  const last = runs[runs.length - 1] ?? {};
  return {
    ...last,
    touchedFiles: [...touched],
    editedFiles: [...touched],
    editsApplied,
    survivingEdits,
    editAttempts,
    profilerRuns,
    profilerSummaries,
    usage,
    finished: true,
    finalMessage: runs.map((r, i) => `Sub-task ${i + 1}: ${String(r.finalMessage ?? "").trim()}`).join("\n\n"),
    messages: last.messages ?? []
  };
}

// Boomerang: decompose the task (one cheap read-only run), then run each sub-task in its OWN fresh context
// (sequential, same workspace), feeding each summary forward. Falls back to a single run if the decomposition
// yields fewer than 2 sub-tasks. The shared checkpoint store (runOptions.checkpoints) flows into every slice,
// so restore/auto-revert still see the true pre-task baseline across the whole sequence.
// FEEDBACK (tester #2 — Boomerang convergence): each slice is a FULL vertical feature (source + tests across
// backends), so the lean per-task default budget stranded epic slices SILENTLY (the tester needed 100
// iterations/slice to converge). Raise the per-slice DEFAULT (explicit --max-iterations and
// RECKON_MAX_ITERATIONS still win, via resolveMaxIterations' precedence) so a slice has room to finish.
const BOOMERANG_SLICE_DEFAULT_MAX_ITERATIONS = 50;

export async function runBoomerangTask({ runOptions, request }) {
  const runEnv = runOptions.env ?? process.env;
  const onProgress = request.onProgress;
  const max = resolveSubtasks(runEnv);
  // Per-slice budget: explicit value > RECKON_MAX_ITERATIONS > Boomerang default (50, not the lean 16/30).
  const sliceMaxIterations = resolveMaxIterations(
    request.maxIterations,
    runEnv,
    BOOMERANG_SLICE_DEFAULT_MAX_ITERATIONS
  );
  const system = (runOptions.initialMessages ?? []).find((m) => m.role === "system");
  const decomposePrompt =
    `Decompose the task below into ${max} or fewer INDEPENDENT, sequential sub-tasks — each a cohesive vertical ` +
    `slice that can be implemented and verified on its own, ordered so each builds on the previous. Return ONLY a ` +
    `numbered list, one sub-task per line, nothing else.\n\nTASK:\n${request.prompt}`;
  const decomposeRun = await runAgent(childRunOptions(runOptions, {
    write: false,
    plan: false,
    maxIterations: 4,
    initialMessages: [system, { role: "user", content: decomposePrompt }].filter(Boolean)
  }));
  const slices = parseSlices(decomposeRun.finalMessage, max);
  if (slices.length < 2) {
    onProgress?.({ message: `Boomerang: decomposition produced ${slices.length} sub-task(s) — running as a single task instead.`, phase: null });
    return runAgent(runOptions);
  }
  onProgress?.({
    message:
      `Boomerang: decomposed into ${slices.length} sub-tasks; each runs in its own fresh context ` +
      `(up to ${sliceMaxIterations} iterations/slice). This is an EPIC — ${slices.length}× full agent runs, ` +
      "so expect a high token cost; cap a slice with --max-iterations / RECKON_MAX_ITERATIONS if needed.",
    phase: null
  });
  const sliceRuns = [];
  await runBoomerang({
    slices,
    onProgress,
    runSlice: async (goal, i, prior) => {
      const r = await runAgent(childRunOptions(runOptions, {
        plan: false,
        maxIterations: sliceMaxIterations,
        initialMessages: [system, { role: "user", content: buildSlicePrompt(goal, i, slices.length, prior, request.prompt) }].filter(Boolean)
      }));
      sliceRuns.push(r);
      return { summary: r.finalMessage };
    }
  });
  return withBudgetStop(mergeSliceResults(sliceRuns));
}
