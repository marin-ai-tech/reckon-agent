// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK ET: a NEW class of signal — architectural QUALITY, not just correctness/honesty. The gate keeps
// BEHAVIOR but never judges architecture, so the agent grows monolithic god-files append-only every feature
// (the campaign's `ecs.test.mjs` reached 5655 lines, `systems.mjs` ~3100). Once a file is huge, editing it
// starts corrupting UNRELATED regions — collateral duplicate/misplaced tests the per-scope scanners can't
// attribute. This advisory flags when a run GREW an already-(or newly-)large file, so the agent/operator is
// nudged to split a new concern into its own cohesive module/test file instead of feeding the monolith. It is
// advisory only (FP-biased, never a failure) and applies to ANY code file, not just tests — the operator's
// caveat (only when the task doesn't dictate one file; reduce locally and safely) lives in the prompt.

// Returns a row { lines, added } when `after` is at/over the threshold AND the run grew it (after > before).
// A run that SHRINKS a big file (an actual split) is never flagged. `threshold` is the line-count ceiling.
// FEEDBACK D4 (tester — god-file warning is "arch-blind"): an ALREADY-large file that is the architectural HOME
// of a class (e.g. ECS `systems.mjs`, where every system lives by convention) grows a little every feature by
// design — flagging that on every run is noise. So only flag when the file CROSSED the threshold THIS run (it
// just became "large"), or the run added a SUBSTANTIAL chunk (`minGrowth`) — a real monolith dump, not the
// expected incremental append to an established home. `minGrowth=0` restores the flag-any-growth behavior.
export function detectGodFileGrowth(before, after, threshold = 1500, minGrowth = 200) {
  if (before == null) return []; // new/untracked file — nothing was grown
  const beforeLines = String(before).split(/\r?\n/).length;
  const afterLines = String(after ?? "").split(/\r?\n/).length;
  if (afterLines < threshold || afterLines <= beforeLines) return [];
  const added = afterLines - beforeLines;
  const crossedThreshold = beforeLines < threshold; // it became "large" this run — always worth flagging once
  if (!crossedThreshold && minGrowth > 0 && added < minGrowth) return []; // small append to an established home
  return [{ lines: afterLines, added }];
}

// FEEDBACK ET2: the god-file line-count ceiling is tunable; ET suggested ~1500–2000. Default 1500;
// RECKON_GODFILE_LINES overrides (clamped to a sane floor); 0 disables the advisory.
export function resolveGodFileThreshold(env = process.env) {
  const raw = String(env?.RECKON_GODFILE_LINES ?? "").trim();
  if (raw === "") return 1500;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 1500;
  if (n <= 0) return 0; // disabled
  return Math.max(400, n);
}

// FEEDBACK D4: the per-run growth (lines added) below which an ALREADY-large file is NOT flagged — suppresses the
// "established home grows a bit each feature" noise. RECKON_GODFILE_MIN_GROWTH overrides; 0 flags any growth.
export function resolveGodFileMinGrowth(env = process.env) {
  const raw = String(env?.RECKON_GODFILE_MIN_GROWTH ?? "").trim();
  if (raw === "") return 200;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 0) return 200;
  return n; // 0 = flag any growth (legacy)
}
