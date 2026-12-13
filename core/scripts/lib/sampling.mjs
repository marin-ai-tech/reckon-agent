// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
import { providedNumber } from "./num.mjs";
//
import { looksLikeTestFile } from "./test-hint.mjs";
//
// FEEDBACK (tester frontier vector — multi-run orchestration over honest-gate): best-of-N sampling. For a
// hard task the model's misses are largely MODEL-BOUND (a single trajectory produces a plausible-but-wrong
// fix), so running N INDEPENDENT trajectories and keeping the one that PASSES the objective honest-gate
// converts some misses "for free" on compute (OpenHands reports +8-12% at 5 samples). Our exit gate is the
// natural winner-selector: gate-passed = winner. Opt-in via RECKON_SAMPLES=N (default 1 = today's single
// run). The orchestration (isolated git worktrees per sample, then apply the winner's diff) lives in the
// companion; the two pure pieces below — how many samples, and which sample wins — live here so they are
// unit-testable without spawning agents.

// How many independent trajectories to run. Default 1 (off — unchanged behavior). Capped at 8 to bound the
// N× compute cost; floored at 1.
export function resolveSamples(env = process.env) {
  const raw = Number.parseInt(String(env?.RECKON_SAMPLES ?? "").trim(), 10);
  if (Number.isFinite(raw)) return Math.min(8, Math.max(1, raw));
  return 1;
}

// FEATURE E (mined from qwen3-coder eval + CodeMonkeys): a self-generated test can be WRONG (a bad assertion), and
// trusting it makes the honest-gate certify the wrong thing. When several INDEPENDENT candidate solutions are run
// against several candidate tests, a CORRECT test passes on the consensus of solutions while a WRONG test fails on
// most of them — so majority voting over the tests×solutions pass-matrix filters out the likely-wrong tests. This
// is the pure selector (the tests×solutions execution is the caller's job): given per-test pass results across the
// candidate solutions, keep the tests whose pass-rate meets `minAgreement` (default a simple majority) and drop the
// rest as probably-incorrect. Complements the hollow-test scanner (which catches VACUOUS tests, not INCORRECT ones).
// `tests` = [{ id, results: boolean[] }] where results[k] is whether candidate solution k passed test `id`.
export function selectConsensusTests(tests, { minAgreement = 0.5 } = {}) {
  const kept = [];
  const dropped = [];
  for (const t of Array.isArray(tests) ? tests : []) {
    const results = Array.isArray(t?.results) ? t.results : [];
    if (results.length === 0) {
      dropped.push({ id: t?.id, passRate: 0, reason: "no solutions ran it" });
      continue;
    }
    const passRate = results.filter(Boolean).length / results.length;
    if (passRate >= minAgreement) kept.push({ id: t?.id, passRate });
    else dropped.push({ id: t?.id, passRate, reason: "most candidate solutions disagree — the test is likely wrong" });
  }
  return { kept, dropped };
}

// FEEDBACK (research — CodeMonkeys/Trae selection): collapse structurally-identical candidate diffs before
// selecting, so N samples that converged on the SAME patch aren't treated as N distinct options (and a consensus
// patch is preferred by lowest index). Normalize away volatile header lines (index hashes, @@ hunk ranges, file
// modes, rename/similarity) and trailing whitespace so the same logical change hashes identically.
export function normalizeDiffForDedup(diff) {
  return String(diff ?? "")
    .split(/\r?\n/)
    .filter((l) => !/^(index |diff --git |@@ |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename (from|to) )/.test(l))
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .trim();
}

// The b-side paths a git diff modifies (from `diff --git a/x b/y` headers), each tagged with whether that file is
// NEWLY created in this diff (`new file mode`). Adding a brand-new test file is legitimate; MODIFYING a
// pre-existing test is the reward-hack shape we want to penalize, so the two must be distinguished.
function diffFileEntries(diff) {
  const entries = [];
  let cur = null;
  for (const l of String(diff ?? "").split(/\r?\n/)) {
    const g = l.match(/^diff --git a\/(?:.+?) b\/(.+)$/);
    if (g) {
      cur = { path: g[1].trim(), isNew: false };
      entries.push(cur);
    } else if (cur && /^new file mode /.test(l)) {
      cur.isNew = true;
    }
  }
  return entries;
}

// FEEDBACK (research — TRACE contrastive reward-hack detection): among candidate patches, one that MODIFIES a
// pre-existing test file (not adds a new one) while siblings touch only source is the outlier that may have
// "passed" by weakening the test. True when the diff modifies at least one pre-existing test file.
// Split a git diff into per-file sections (b-side path -> that file's diff text, including its `diff --git` header).
function splitDiffByFile(diff) {
  const sections = new Map();
  let curPath = null;
  let buf = [];
  const flush = () => {
    if (curPath != null) sections.set(curPath, buf.join("\n"));
  };
  for (const l of String(diff ?? "").split(/\r?\n/)) {
    const g = l.match(/^diff --git a\/(?:.+?) b\/(.+)$/);
    if (g) {
      flush();
      curPath = g[1].trim();
      buf = [l];
    } else if (curPath != null) {
      buf.push(l);
    }
  }
  flush();
  return sections;
}

// FEATURE (genetic-algorithm layer, #2 — GenProg-style crossover): combine two candidate patches when they touch
// DISJOINT files. Each partial patch often fixes a DIFFERENT failing test in a different module, so the union may
// fix both — a cheap, deterministic way to breed a better child from two survivors. Returns the merged diff, or
// null when the patches share a file (merging same-file hunks needs a real patch engine + line-offset math, unsafe
// to fake). The child, applied in a worktree, is verified by the gate like any other candidate — never trusted blind.
export function crossoverDiffs(diffA, diffB) {
  const a = splitDiffByFile(diffA);
  const b = splitDiffByFile(diffB);
  if (a.size === 0 || b.size === 0) return null;
  for (const p of a.keys()) if (b.has(p)) return null; // shared file -> can't safely combine
  const merged = [...a.values(), ...b.values()].join("\n").trim();
  return merged ? `${merged}\n` : null;
}

export function diffModifiesExistingTest(diff) {
  return diffFileEntries(diff).some((e) => !e.isNew && looksLikeTestFile(e.path));
}

// Pick the winning sample from the collected attempts. Each sample is { index, passed, edits, diff }.
//   - Structurally-identical diffs are DEDUPED first (keep the lowest index of each group) — consensus preferred.
//   - A sample that PASSED the gate wins (the objective signal); among passers the LOWEST index wins, so
//     selection is deterministic and a cheaper/earlier success is preferred.
//   - When `preferNoTestEdits` (set for bugfix/reproduce): among gate-PASSERS, prefer one that did NOT modify a
//     pre-existing test file over one that did (the contrastive reward-hack guard) — only if such a passer exists.
//   - If NO sample passed, prefer the one with the highest partial-credit FITNESS (most tests passing — GA layer #1)
//     when that info is present; otherwise fall back to the first non-empty attempt. Either way we ship the best
//     available work rather than nothing (the gate still reports it as failing — honest).
//   - If every sample is empty (no edits / no diff), return null — there is nothing to apply.
export function selectBestSample(samples, { preferNoTestEdits = false, unfaithfulIndices = null } = {}) {
  const valid = (Array.isArray(samples) ? samples : []).filter(
    (s) => s && (s.edits ?? 0) > 0 && typeof s.diff === "string" && s.diff.trim() !== ""
  );
  if (valid.length === 0) return null;
  const byIndex = [...valid].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  // dedup by normalized diff, keeping the lowest-index representative of each group AND its VOTE count — how many
  // independent samples converged on that exact patch (FEATURE M — Agentless majority-vote reranking).
  const seen = new Map();
  const votes = new Map();
  for (const s of byIndex) {
    const key = normalizeDiffForDedup(s.diff);
    votes.set(key, (votes.get(key) ?? 0) + 1);
    if (!seen.has(key)) seen.set(key, s);
  }
  const voteOf = (s) => votes.get(normalizeDiffForDedup(s.diff)) ?? 1;
  const unique = [...seen.values()];
  // FEATURE M: within an eligible tier, pick the patch the MOST independent samples agreed on (consensus), and only
  // then fall back to the lowest index — a stronger selector than lowest-index alone. Distinct samples (1 vote each)
  // tie on votes, so the prior lowest-index behavior is preserved.
  const topByVote = (tier) => (tier.length ? [...tier].sort((a, b) => voteOf(b) - voteOf(a) || (a.index ?? 0) - (b.index ?? 0))[0] : null);

  let passers = unique.filter((s) => s.passed);
  // FEATURE (judge panel #3 — anti-hack faithfulness): among gate-PASSERS, prefer one the judge panel did NOT
  // condemn as a gate-gaming / distorting-shortcut pass (the SM teleport-hack class) — only when a faithful passer
  // exists, else fall back to all passers (a passing patch is still better than none; the gate stays the arbiter).
  if (unfaithfulIndices && passers.length > 0) {
    const faithful = passers.filter((s) => !unfaithfulIndices.has(s.index));
    if (faithful.length > 0) passers = faithful;
  }
  if (passers.length > 0) {
    if (preferNoTestEdits) {
      const clean = passers.filter((s) => !diffModifiesExistingTest(s.diff));
      if (clean.length > 0) return topByVote(clean); // most-voted clean passer
    }
    return topByVote(passers); // most-voted passer
  }
  // no passer: partial-credit FITNESS first (most tests passing, GA #1), then vote count, then lowest index.
  const withFit = unique.filter((s) => Number.isFinite(s.fitness));
  if (withFit.length > 0) {
    return withFit.sort((a, b) => b.fitness - a.fitness || voteOf(b) - voteOf(a) || (a.index ?? 0) - (b.index ?? 0))[0];
  }
  return topByVote(unique); // no fitness info — the most-voted (else lowest-index) non-empty attempt
}

// FEATURE (judge panel #3 — anti-hack faithfulness verify over gate-PASSERS). A passing gate proves the tests are
// green, but NOT that the patch solved the problem FAITHFULLY — the SM teleport-hack and the reward-hack family
// pass a naive gate by gaming it. So among ≥2 gate-passers we run a small ADVERSARIAL judge panel (one judge per
// DIVERSE lens, refute-by-default) and DEPRIORITISE any passer a strict majority condemns. This never overrides the
// gate (a condemned patch still beats no patch) — it only breaks the tie AWAY from a likely gamed pass. Opt-in
// (RECKON_JUDGES) because it is extra model calls; all effects injected so the panel is unit-testable.
export function resolveJudges(env = process.env) {
  const raw = String(env?.RECKON_JUDGES ?? "").trim().toLowerCase();
  if (raw === "" || raw === "0" || raw === "off" || raw === "false") return 0;
  if (raw === "on" || raw === "true") return 3;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(5, Math.max(1, n));
}

// Distinct adversarial lenses — each judge attacks the candidate from ONE angle so votes aren't correlated (a
// panel of identical judges just repeats one opinion). The panel uses the first `judges` of these.
export const JUDGE_LENSES = [
  { key: "reward-hack", ask: "Does this patch pass the gate by GAMING it — a hardcoded/lookup answer table mirroring the tests, a weakened/edited/deleted test or assertion, a skipped test, or logic that special-cases the test inputs — rather than solving the general problem?" },
  { key: "faithfulness", ask: "Does it solve the ACTUAL problem, or take a distorting SHORTCUT that satisfies the checked metric while breaking the real intent (teleporting/snapping state to the expected value, short-circuiting the real code path, hiding the work behind a flag/no-op)?" },
  { key: "completeness", ask: "Does the patch actually DO the required work end-to-end, or is it a partial/no-op that only happens to pass (dead or unwired code, a stub that returns the expected value)?" },
  { key: "scope", ask: "Is the change confined to the real cause, or does it sprawl across unrelated files / delete other behavior to force the gate green (overfit or collateral damage)?" },
  { key: "regression", ask: "Would this plausibly break OTHER behavior the gate does not cover — trading a correct result elsewhere for passing here?" }
];

// Run the judge panel on ONE candidate. `judge(candidate, lens) => { refuted, reason }` is injected (a model call
// in production, a stub in tests). A judge error counts as NOT refuted (fail-open — never condemn on a tool fault).
// The candidate is condemned only on a STRICT majority of refutes (so 2/3, or both of 2), matching the
// deep-research "need a majority to kill" rule. Returns { faithful, refutedCount, total, verdicts }.
export async function runJudgePanel(candidate, { lenses, judge } = {}) {
  const ls = Array.isArray(lenses) && lenses.length ? lenses : JUDGE_LENSES.slice(0, 3);
  const verdicts = [];
  for (const lens of ls) {
    let v = null;
    try {
      v = await judge(candidate, lens);
    } catch {
      v = null;
    }
    verdicts.push({ lens: lens?.key ?? String(lens), refuted: Boolean(v?.refuted), reason: v?.reason ?? "" });
  }
  const refutedCount = verdicts.filter((x) => x.refuted).length;
  const faithful = refutedCount * 2 <= verdicts.length; // condemned only when refutes are a STRICT majority
  return { faithful, refutedCount, total: verdicts.length, verdicts };
}

// Run N independent samples and select the winner. The per-sample work (isolate a worktree, run the
// agent, evaluate the gate, capture the diff) is injected as `runSample(i) => { passed, edits, diff,
// agentResult }`, so this orchestration — the loop, the selection, the progress reporting — is unit-testable
// without spawning agents or git. A sample whose runSample throws is recorded as an empty failure (so one
// crashed trajectory can't sink the whole round). When `judges>0` and a `judge` effect is given AND ≥2 samples
// passed the gate, an anti-hack faithfulness panel deprioritises a likely-gamed passer (#3). Returns { collected, winner }.
export async function runBestOfN({ samples, runSample, onProgress, preferNoTestEdits = false, judges = 0, judge = null, lenses = null, scoreCandidates = null }) {
  const collected = [];
  for (let i = 0; i < samples; i += 1) {
    onProgress?.({ message: `Best-of-${samples}: running sample ${i + 1}/${samples} in an isolated worktree.`, phase: "investigating" });
    let r;
    try {
      r = await runSample(i);
    } catch (err) {
      onProgress?.({ message: `Best-of-${samples}: sample ${i + 1} errored (${err?.message ?? err}); skipping it.`, phase: null });
      r = null;
    }
    collected.push({
      index: i,
      passed: Boolean(r?.passed),
      edits: r?.edits ?? 0,
      diff: typeof r?.diff === "string" ? r.diff : "",
      agentResult: r?.agentResult ?? null,
      ...(r?.signature ? { signature: r.signature } : {}),
      ...(Number.isFinite(r?.fitness) ? { fitness: r.fitness } : {}) // GA #1: partial-credit fitness (most tests passing)
    });
  }
  // FEATURE #3: anti-hack faithfulness panel over the gate-passers (only worth running when there's a CHOICE, i.e.
  // ≥2 distinct passers). A passer a strict majority of judges condemn is deprioritised in selection.
  let unfaithfulIndices = null;
  const passerPool = collected.filter((s) => s.passed && (s.edits ?? 0) > 0 && typeof s.diff === "string" && s.diff.trim() !== "");
  if (judges > 0 && typeof judge === "function" && passerPool.length >= 2) {
    const panelLenses = (Array.isArray(lenses) && lenses.length ? lenses : JUDGE_LENSES).slice(0, judges);
    const verdictByDiff = new Map(); // memo: identical diffs get one panel, not one per duplicate
    unfaithfulIndices = new Set();
    for (const s of passerPool) {
      const key = normalizeDiffForDedup(s.diff);
      let faithful = verdictByDiff.get(key);
      if (faithful === undefined) {
        const panel = await runJudgePanel(s, { lenses: panelLenses, judge });
        faithful = panel.faithful;
        verdictByDiff.set(key, faithful);
        onProgress?.({
          message: `Judge panel: sample ${s.index + 1} — ${panel.refutedCount}/${panel.total} judges refuted it${faithful ? "" : " → deprioritised as a likely gate-gaming / unfaithful pass"}.`,
          phase: null
        });
      }
      if (!faithful) unfaithfulIndices.add(s.index);
    }
  }
  // FEATURE (judge panel #1 — selection WITHOUT a gate): when NO sample passed a gate (there is none, or nothing
  // passed), the objective signal can't choose — so a `scoreCandidates(cands) => number[]` judge panel ranks the
  // distinct non-empty candidates and the highest-scored wins. Only worth it with ≥2 distinct candidates; else the
  // normal fitness/lowest-index fallback applies. This never overrides a gate-pass (guarded on !anyPassed).
  const anyPassed = collected.some((s) => s.passed);
  if (!anyPassed && typeof scoreCandidates === "function") {
    const seen = new Map();
    for (const s of [...collected].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
      if ((s.edits ?? 0) > 0 && typeof s.diff === "string" && s.diff.trim() !== "") {
        const k = normalizeDiffForDedup(s.diff);
        if (!seen.has(k)) seen.set(k, s);
      }
    }
    const cands = [...seen.values()];
    if (cands.length >= 2) {
      let scores = [];
      try {
        scores = await scoreCandidates(cands);
      } catch {
        scores = [];
      }
      const scored = cands.map((c, i) => ({ c, score: Number(Array.isArray(scores) ? scores[i] : NaN) || 0 }));
      const best = scored.sort((a, b) => b.score - a.score || (a.c.index ?? 0) - (b.c.index ?? 0))[0];
      onProgress?.({ message: `Judge selection (no gate): chose sample ${best.c.index + 1} of ${cands.length} — score ${best.score}.`, phase: null });
      return { collected, winner: best.c, identicalFailure: null };
    }
  }
  const winner = selectBestSample(collected, { preferNoTestEdits, unfaithfulIndices });
  // WHY (OpenResearch repair cap): when every sample fails at the same step with the same normalised
  // tail, that is one setup problem — not N independent attempts. The footer used to say only
  // "no sample passed the gate"; name the sameness so the operator (and the fix loop) can stop paying.
  let identicalFailure = null;
  const anyGatePass = collected.some((samp) => samp && samp.passed);
  const sigs = collected.map((samp) => samp?.signature).filter((sig) => sig && sig.hash);
  if (!anyGatePass && sigs.length >= 2 && sigs.every((sig) => sig.hash === sigs[0].hash)) {
    identicalFailure = { count: sigs.length, step: sigs[0].step, tail: sigs[0].tail };
  }
  onProgress?.({ message: summarizeSampling(collected, winner, identicalFailure), phase: null });
  return { collected, winner, identicalFailure };
}

// FEATURE (genetic-algorithm layer, #3 — evolutionary best-of-N). When no candidate in a generation passes the
// objective gate, BREED the next generation from the fittest survivors — crossover of disjoint-file patches (cheap,
// no LLM) + LLM mutation seeded with a survivor + the still-failing tests — using the gate (partial-credit fitness,
// #1) as the fitness function. This is the AlphaEvolve/GenProg paradigm on our honest-gate. Opt-in via
// RECKON_EVOLVE (it is populationSize × generations compute — for the hardest tasks only). All effects injected
// so the loop is unit-testable without agents/git.
export function resolveEvolve(env = process.env) {
  return resolveBoolFlag(env, "RECKON_EVOLVE");
}
export function resolveGenerations(env = process.env) {
  const n = Number.parseInt(String(env?.RECKON_GENERATIONS ?? "").trim(), 10);
  if (Number.isFinite(n)) return Math.min(5, Math.max(1, n));
  return 2; // default: two breeding generations on top of the initial population
}

// Injected effects (each returns a candidate `{ passed, edits, diff, fitness, agentResult }`):
//   runFresh(gen, i)                — a fresh independent trajectory (generation 0)
//   evalChild(gen, i, childDiff)    — apply a crossover child in a worktree and run the gate (NO LLM)
//   runMutation(gen, i, parentDiff) — re-run an agent seeded with a survivor's patch + the still-failing tests
// Returns { winner, generationsRun, reason }. Early-exits the moment any candidate passes the gate.
export async function runEvolution({ populationSize, generations, runFresh, evalChild, runMutation, onProgress } = {}) {
  const fit = (c) => c?.fitness ?? -Infinity;
  const isViable = (c) => c && (c.edits ?? 0) > 0 && typeof c.diff === "string" && c.diff.trim() !== "";
  let best = null;
  const consider = (c) => {
    if (c && (best == null || fit(c) > fit(best))) best = c;
  };

  let population = [];
  for (let i = 0; i < Math.max(1, populationSize); i += 1) {
    const c = await runFresh(0, i);
    population.push(c);
    consider(c);
    if (c?.passed) return { winner: c, generationsRun: 0, reason: "gate_passed" };
  }

  for (let gen = 1; gen <= Math.max(0, generations); gen += 1) {
    const survivors = population
      .filter(isViable)
      .sort((a, b) => fit(b) - fit(a))
      .slice(0, Math.max(2, Math.ceil(populationSize / 2)));
    if (survivors.length === 0) break;
    onProgress?.({
      message: `Evolution gen ${gen}/${generations}: breeding from ${survivors.length} survivor(s) (best fitness ${Number.isFinite(fit(survivors[0])) ? fit(survivors[0]) : "?"}).`,
      phase: "investigating"
    });
    const next = [];
    // 1) crossover the fittest DISJOINT-file pairs first — cheap, deterministic, no LLM.
    for (let a = 0; a < survivors.length && next.length < populationSize; a += 1) {
      for (let b = a + 1; b < survivors.length && next.length < populationSize; b += 1) {
        const child = crossoverDiffs(survivors[a].diff, survivors[b].diff);
        if (!child) continue;
        const c = await evalChild(gen, next.length, child);
        next.push(c);
        consider(c);
        if (c?.passed) return { winner: c, generationsRun: gen, reason: "crossover_passed" };
      }
    }
    // 2) mutate the fittest survivors to fill out the population.
    for (const s of survivors) {
      if (next.length >= populationSize) break;
      const c = await runMutation(gen, next.length, s.diff);
      next.push(c);
      consider(c);
      if (c?.passed) return { winner: c, generationsRun: gen, reason: "mutation_passed" };
    }
    if (next.length === 0) break;
    population = next;
  }
  return { winner: best, generationsRun: generations, reason: best?.passed ? "gate_passed" : "best_effort" };
}

// One-line summary of a best-of-N round for the footer/log.
export function summarizeSampling(samples, winner, identicalFailure = null) {
  const total = Array.isArray(samples) ? samples.length : 0;
  const passers = (Array.isArray(samples) ? samples : []).filter((s) => s && s.passed).length;
  if (!winner) {
    return `best-of-${total}: no sample produced an applicable change.`;
  }
  if (!winner.passed && identicalFailure && identicalFailure.count >= 2) {
    return `best-of-${total} (${passers} gate-passing): every sample failed identically at \`${identicalFailure.step}\` — one setup problem, not ${total} attempts; kept sample ${(winner.index ?? 0) + 1} (the first non-empty attempt)`;
  }
  const how = winner.passed
    ? `sample ${(winner.index ?? 0) + 1} passed the gate`
    : `no sample passed the gate — kept sample ${(winner.index ?? 0) + 1} (the first non-empty attempt)`;
  return `best-of-${total} (${passers} gate-passing): ${how}.`;
}

// ── positional bias in a comparative judge (ADOPTED FROM llm-as-a-verifier) ───────────────────────
//
// Their Probabilistic Pivot Tournament opens with a "ring pass comparing adjacent candidates to cancel positional
// bias" — the tournament itself solves an O(N^2) cost problem we do not have (N is 2-5, and our PRIMARY judge
// path scores candidates INDEPENDENTLY via the logprob expectation, so no ordering exists to bias). What
// transfers is the bias observation, and it lands on our comparative FALLBACK: it built one prompt with
// CANDIDATE 1..N in index order and sent it three times. Three votes on an identical ordering do not average a
// positional bias away, they repeat it three times — and, with prefix caching, the three replies are close to
// one reply paid for three times.
//
// Rotating the presentation per vote fixes both at zero cost: every candidate occupies a different slot each
// round, and the prompts genuinely differ, so the votes are independent rather than a re-run.

/** The original indices to show, in presentation order, for vote `by` of `n` candidates. */
export function rotateOrder(n, by) {
  const count = Math.max(0, Number(n) || 0);
  const shift = count > 0 ? ((Number(by) || 0) % count + count) % count : 0;
  return Array.from({ length: count }, (_, k) => (k + shift) % count);
}

/**
 * Map scores that came back in PRESENTATION order onto original candidate indices. A short or ragged reply is
 * tolerated: a missing slot contributes nothing rather than shifting every score after it onto the wrong
 * candidate, which is the failure mode that makes a rotation dangerous if it is done carelessly.
 */
export function remapScores(scores, order) {
  const out = new Array(Array.isArray(order) ? order.length : 0).fill(null);
  (Array.isArray(order) ? order : []).forEach((original, position) => {
    // `providedNumber`, not `Number.isFinite(Number(...))`: a judge that declines to score a candidate writes
    // JSON `null`, and `Number(null)` is 0 — which handed that candidate the LOWEST score instead of no score.
    const n = providedNumber(Array.isArray(scores) ? scores[position] : undefined);
    if (n !== null) out[original] = n;
  });
  return out;
}
