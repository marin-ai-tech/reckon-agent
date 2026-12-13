// SPDX-License-Identifier: AGPL-3.0-or-later
//
// FEEDBACK (tester frontier vector #2 — Boomerang / isolated-context subtask delegation, from Roo/Kilo). A
// heavy multi-module task degrades a SINGLE agent context (read_file pollution, thinking-latch drift). The
// Boomerang pattern decomposes the task into sub-tasks and runs each in its OWN fresh context — sequentially,
// in the SAME workspace (sub-tasks are cumulative, unlike best-of-N's independent worktrees) — where each
// sub-task returns only a SHORT summary that feeds the next, so the parent never accumulates the full detail.
// The plugin's v1.24 auto-decomposition slices the work but runs the slices in one context; this is the
// upgrade. The pure pieces (how many sub-tasks, parse the decomposition, build a slice's fresh-context prompt,
// run the sequence) live here so they are unit-testable; the companion wires the decomposition + per-slice run.

// Max sub-tasks to delegate. Default 0 = OFF (unchanged single-context behavior). Capped at 6 to bound cost.
export function resolveSubtasks(env = process.env) {
  const raw = Number.parseInt(String(env?.RECKON_SUBTASKS ?? "").trim(), 10);
  if (Number.isFinite(raw)) return Math.min(6, Math.max(0, raw));
  return 0;
}

// Parse a decomposition response (a numbered or bulleted list of sub-task goals) into a slice array. Tolerant
// of "1. " / "1) " / "- " / "* " prefixes; ignores blank and heading lines; caps at `max`.
export function parseSlices(text, max = 6) {
  const out = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:\d+[.)]|[-*])\s+(.*\S)/);
    if (m && m[1].trim()) out.push(m[1].trim());
    if (out.length >= max) break;
  }
  return out;
}

// The fresh-context user prompt for sub-task `index` (0-based) of `total`. The slice sees ONLY its own goal
// plus a terse summary of what earlier sub-tasks already changed (so its context isn't polluted by the full
// prior history), and is told its finish summary is the ONLY thing the next sub-task and the final report see.
export function buildSlicePrompt(goal, index, total, priorSummaries = [], parentTask = "") {
  const lines = [];
  if (parentTask.trim()) {
    lines.push(`Overall task (context): ${parentTask.trim()}`, "");
  }
  lines.push(`This is sub-task ${index + 1} of ${total}. Focus on ONLY this sub-task:`, goal.trim());
  if (priorSummaries.length) {
    lines.push("", "Earlier sub-tasks are already DONE (do NOT redo them) — build on top of:");
    priorSummaries.forEach((s, i) => lines.push(`  ${i + 1}. ${s}`));
  }
  lines.push(
    "",
    "Implement this sub-task fully and verify it. Your finish summary MUST be 1-2 sentences naming exactly what " +
      "you changed (files / symbols) — it is the ONLY thing the next sub-task and the final report will see."
  );
  return lines.join("\n");
}

// Run the slices SEQUENTIALLY in the same workspace, each in its OWN fresh context (the Boomerang pattern):
// the parent stays high-level; each slice returns only a short summary that feeds the next. `runSlice(goal,
// index, priorSummaries) => { summary }` is injected (the companion wires it to a fresh runAgent). A slice
// that throws is recorded as a failed summary so the sequence still completes. Returns the per-slice results.
export async function runBoomerang({ slices, runSlice, onProgress }) {
  const summaries = [];
  const results = [];
  for (let i = 0; i < slices.length; i += 1) {
    onProgress?.({ message: `Sub-task ${i + 1}/${slices.length} (isolated context): ${slices[i]}`, phase: "investigating" });
    let summary;
    try {
      const r = await runSlice(slices[i], i, [...summaries]);
      summary = String(r?.summary ?? "").trim() || `(sub-task ${i + 1} completed)`;
    } catch (err) {
      summary = `(sub-task ${i + 1} failed: ${err?.message ?? err})`;
      onProgress?.({ message: summary, phase: null });
    }
    summaries.push(summary);
    results.push({ goal: slices[i], summary });
  }
  return { results, summaries };
}
