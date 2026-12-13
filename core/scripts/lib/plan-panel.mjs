// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (judge panel #2 — approach selection BEFORE implementing). For a complex task the solution space is wide
// and the objective gate can't distinguish APPROACHES (several may pass the tests yet differ in faithfulness /
// maintainability / risk). So — opt-in (RECKON_PLAN_PANEL) — draft N candidate approaches from DIVERSE angles,
// score them with a small judge panel (voting), pick the winner, and hand THAT approach to the implementation run.
// This is the Workflow "judge panel" pattern (generate N attempts from different angles → score with judges →
// build from the winner) applied to the PLAN, before any code. Pure core: all model work is injected, so the
// orchestration (generate → score → select) is unit-testable without real calls.

// Off by default. RECKON_PLAN_PANEL = N candidate approaches (>=2 to have a choice); "on"/"true" -> 3; clamp 2..5.
export function resolvePlanPanel(env = process.env) {
  const raw = String(env?.RECKON_PLAN_PANEL ?? "").trim().toLowerCase();
  if (raw === "" || raw === "0" || raw === "off" || raw === "false") return 0;
  if (raw === "on" || raw === "true") return 3;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(5, Math.max(2, n));
}

// Distinct framings so the N candidate approaches aren't near-duplicates (a panel over near-identical plans is
// pointless). The panel uses the first `count` angles.
export const PLAN_ANGLES = [
  { key: "faithful", ask: "the most FAITHFUL approach — solve the real problem at its root; NO shortcut/hack that merely satisfies a check (no teleport/snap/special-casing the test inputs)." },
  { key: "simple", ask: "the SIMPLEST approach that fully meets the brief — least code, least risk, easiest to verify." },
  { key: "architecture-fit", ask: "the approach that best FITS the existing architecture and conventions — reuse the established patterns/modules/vocabulary rather than inventing a parallel one." },
  { key: "robust", ask: "the most ROBUST approach — handle the real edge cases and failure modes, not just the happy path." },
  { key: "incremental", ask: "a low-risk INCREMENTAL approach — the smallest safe steps, each independently verifiable." }
];

// Draft N approaches, score them, pick the winner. `generatePlan(i, angle) => {text}|string` and
// `scorePlans(plans) => number[]` (a score per plan; a comparative judge panel in production) are injected.
// A generator that throws/returns empty is skipped; if <2 usable plans survive, there is no panel decision to make
// (the sole plan, or null, is returned). Returns { winner, scored:[{index,angle,text,score}] }.
export async function runPlanPanel({ count, generatePlan, scorePlans, onProgress } = {}) {
  const n = Math.max(0, Number(count) || 0);
  const plans = [];
  for (let i = 0; i < n; i += 1) {
    const angle = PLAN_ANGLES[i % PLAN_ANGLES.length];
    let p = null;
    try {
      p = await generatePlan(i, angle);
    } catch {
      p = null;
    }
    const text = typeof p === "string" ? p : p?.text;
    if (typeof text === "string" && text.trim()) {
      plans.push({ index: i, angle: p?.angle ?? angle.key, text: text.trim() });
    }
    onProgress?.({ message: `Plan panel: drafted approach ${i + 1}/${n} (${angle.key})${text && String(text).trim() ? "" : " — empty, skipped"}.`, phase: "investigating" });
  }
  if (plans.length === 0) return { winner: null, scored: [] };
  if (plans.length === 1) return { winner: plans[0], scored: [{ ...plans[0], score: null }] };

  let scores = [];
  try {
    scores = await scorePlans(plans);
  } catch {
    scores = [];
  }
  const scored = plans.map((p, i) => ({ ...p, score: Number(Array.isArray(scores) ? scores[i] : NaN) || 0 }));
  const winner = [...scored].sort((a, b) => b.score - a.score || a.index - b.index)[0];
  onProgress?.({ message: `Plan panel: chose approach ${winner.index + 1} (${winner.angle}) — score ${winner.score}.`, phase: "investigating" });
  return { winner, scored };
}

// The directive injected into the implementation run once an approach is chosen. It is guidance, not a cage — the
// implementer must switch (loudly) if it turns out wrong, never silently drift.
export function renderChosenApproach(plan) {
  if (!plan?.text) return "";
  return [
    "CHOSEN APPROACH — selected by a judge panel over several candidate approaches. Implement THIS one:",
    plan.text,
    "",
    "Follow this approach. If while implementing you find it is infeasible or wrong, STOP and say so explicitly, then switch — do not silently drift to a different plan."
  ].join("\n");
}
