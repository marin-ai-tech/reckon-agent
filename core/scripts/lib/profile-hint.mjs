// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
// FEEDBACK (tester T6 series — `--method optimize` not enforced): the OPTIMIZE_DIRECTIVE tells the agent to
// PROFILE FIRST (find the real hotspot before touching code), but a directive alone suffers context pollution —
// the tester observed the agent "optimize by inspection" with no profiler in the log. The same lesson as the TDD
// structural gate (a directive can't verify; the verifiable lever is the OUTCOME): so we enforce the FACT that a
// profiler actually ran this session. If an `optimize` run changed source but no profiler command was executed,
// that's an un-profiled optimization (likely the wrong hotspot, speculative micro-edits) — report it, like the
// missing-tests gap.
import { looksLikeTestFile } from "./test-hint.mjs";

// Profiler-tool signatures across the stacks the OPTIMIZE_DIRECTIVE names (Python / Node / JVM / Go / native /
// SQL). Conservative and anchored on the TOOL invocation so a stray path or flag doesn't trip it: `cProfile` is
// matched case-sensitively (distinctive), `-m cProfile|profile` covers the module form, `--prof` matches node's
// V8 profiler but NOT `--profile` (a `\b` after `prof` fails inside `profile`), and bare `EXPLAIN` is ignored —
// only `EXPLAIN ANALYZE` (which actually executes + measures) counts.
const PROFILER_PATTERNS = [
  /\bcProfile\b/,                                  // python cProfile (case-sensitive)
  /-m\s+c?profile\b/i,                             // python -m cProfile / -m profile
  /\bpy-?spy\b/i,                                  // py-spy record/top/dump
  /\b(?:scalene|yappi|pyinstrument|kernprof|memray)\b/i,
  /\bline_profiler\b/i,
  /--cpu-prof\b/i,                                 // node V8 CPU profile
  /--prof(?:-process)?\b/i,                        // node --prof / --prof-process (NOT --profile)
  /\bclinic\b/i,                                   // clinic.js flame/doctor
  /StartFlightRecording/i,                         // JVM JFR
  /-XX:\+FlightRecorder\b/i,
  /\b(?:async-profiler|asprof)\b/i,
  /\bpprof\b/i,                                    // Go / gperftools
  /-(?:cpu|mem|block|mutex)profile\b/i,            // go test -cpuprofile / -memprofile / …
  /\bperf\s+(?:record|stat|report)\b/i,            // linux perf
  /valgrind\s+--tool=(?:callgrind|cachegrind)\b/i,
  /\b(?:callgrind_annotate|gprof)\b/i,
  /\bEXPLAIN\s+(?:\(\s*)?ANALYZE\b/i               // SQL EXPLAIN ANALYZE
];

// Does a run_command invocation look like it ran a profiler? Used by the agent loop to count profiler runs.
export function looksLikeProfilerCommand(command) {
  const text = String(command ?? "");
  return PROFILER_PATTERNS.some((re) => re.test(text));
}

// Returns { changed } when an `optimize` run changed source but ran NO profiler (the un-profiled-optimization
// gap), else null. Only fires for the `optimize` methodology (an explicit opt-in to profile-first discipline);
// requires a SOURCE change (a docs/test-only or no-op run is not an "optimization by inspection"). `changed`
// is the count of changed files. Mirrors missingTestsHint's shape.
export function profileFirstHint(method, changedFiles, profilerRuns) {
  if (method !== "optimize") return null;
  const files = (changedFiles ?? []).filter(Boolean);
  const sourceChanged = files.some((f) => !looksLikeTestFile(f));
  if (!sourceChanged) return null;
  if ((profilerRuns ?? 0) > 0) return null; // a profiler ran -> the hotspot was measured, gap satisfied
  return { changed: files.length };
}

// FEEDBACK (tester #3 — observability gap, D5 family): profile-first enforcement was UNDEMONSTRABLE because a
// profiler run left no visible trace (no log line, no artifact). Extract a one-line "top hotspot" from a
// profiler's output so the run can emit `profiled: <top>` — making the measure step observable. Best-effort:
// recognises the cProfile / pstats table (the dominant case the directive recommends), returns null for formats
// we don't parse (the caller still logs that a profiler ran, just without the hotspot detail).
export function summarizeProfileOutput(output) {
  const text = String(output ?? "");
  const lines = text.split(/\r?\n/);
  // cProfile / pstats: a header row "ncalls  tottime  percall  cumtime  percall filename:lineno(function)"
  // followed by data rows; sorted by cumulative, the FIRST data row is the top hotspot. Grab its trailing
  // `filename:lineno(function)` column.
  const headerIdx = lines.findIndex((l) => /\bncalls\b/.test(l) && /\bcumtime\b/.test(l) && /filename:lineno/.test(l));
  if (headerIdx >= 0) {
    for (let i = headerIdx + 1; i < lines.length; i += 1) {
      const row = lines[i].trim();
      if (!row) continue;
      // a data row starts with ncalls (e.g. "1" or "12/3") and ends with the location+function
      const m = row.match(/^\d[\d/]*\s+[\d.]+.*?\s(\S+:\d+\([^)]*\)|\{[^}]*\})\s*$/);
      if (m) return `cumulative top=${m[1]}`;
      // stop scanning once we leave the contiguous data block
      if (!/^\d/.test(row)) break;
    }
  }
  return null;
}

// Operator opt-out for the rare optimize task whose hotspot is already known (no profiler needed):
// RECKON_ALLOW_NO_PROFILE=1. Mirrors resolveAllowMissingTests (EM1).
export function resolveAllowNoProfile(env = process.env) {
  return resolveBoolFlag(env, "RECKON_ALLOW_NO_PROFILE");
}
