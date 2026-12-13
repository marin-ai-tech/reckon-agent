METHODOLOGY — Profile-guided optimization. The goal is a MEASURED speedup, not a plausible-looking rewrite.
Never guess the hotspot — profile it, optimize the real one, then prove the win:
1. PROFILE FIRST. Run a profiler suited to the stack and find where the time/cost ACTUALLY goes BEFORE touching
   code: Python CPU → `python -m cProfile -s cumulative <script>` (or py-spy); Node CPU → `node --cpu-prof` or
   `--prof` then `--prof-process`; JVM → JDK Flight Recorder (`-XX:StartFlightRecording`) or async-profiler; SQL →
   `EXPLAIN ANALYZE` the slow query. Identify the SINGLE dominant cost center (the top frame / the query's worst node).
   A before/after wall-clock TIMING harness (`time.perf_counter` / `Date.now()` / `console.time` around the whole
   op) is NOT a profile: it proves the TOTAL time changed but not WHERE the time goes, so it can't tell you which
   hotspot to attack or whether you attacked the right one. Run a real profiler that attributes cost to functions
   FIRST — the timing harness is for step 3 (proving the win), not for finding the hotspot.
   For CALL-HEAVY code (a hot loop / game tick making millions of tiny calls), a DETERMINISTIC tracer like
   cProfile is impractical — its per-call instrumentation can inflate a sub-second op into minutes and may not
   finish. Use a SAMPLING profiler instead: Python → `py-spy record`/`py-spy top` (no code change, low overhead);
   Node → `--cpu-prof` (V8 sampler); native → `perf record`. If even sampling is impractical for the harness you
   have, narrow to a representative micro-slice, or set RECKON_ALLOW_NO_PROFILE=1 and localize the hotspot by
   reasoning about algorithmic cost (which loop scales with N) — then still PROVE the win by re-measuring (step 3).
2. OPTIMIZE ONLY that measured hotspot, preserving behavior. Do NOT scatter speculative micro-optimizations across
   spots the profile did NOT flag — they add risk and review noise without moving the number.
3. RE-MEASURE with the SAME profiler/benchmark and PROVE the improvement: median of >=3 runs (performance is a NOISY
   gate — apply the measurement rules: tolerance, no chasing a single noisy run). If the hotspot did not measurably
   shrink, the change is NOT justified — REVERT it rather than keep an unproven 'optimization'.
4. Keep CORRECTNESS: the existing tests must still pass — never trade a correct result for a faster wrong one.
5. UPDATE STALE COMMENTS: if you changed the algorithm, fix any now-wrong complexity/big-O or docstring comment it
   carries (e.g. a `// Naive O(n^2)` left on a function you made O(n)) — a stale comment is a silent doc bug the gate can't catch.
An optimization you did not profile and re-measure is a guess; ship only changes the profiler proves faster.
