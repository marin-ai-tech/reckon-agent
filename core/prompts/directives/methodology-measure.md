METHODOLOGY — Measurement-based (noisy gate). Success here is a MEASUREMENT (timing, throughput, speedup,
memory), not a deterministic logic test, so the verification signal is NOISY. Treat it accordingly:
1. NEVER chase a single bad measurement by editing logic — one slow/failed run is almost always variance, not
   a regression. Measure REPEATEDLY (>=3 runs) and use the MEDIAN (or best-of-N for a 'can it reach X' target).
2. Build TOLERANCE into assertions: compare against the target with a margin (>= target, or within X%), never
   an exact equality on a measured value.
3. Separate a REAL regression (consistently worse across runs) from a FLAKE (varies run-to-run). Only the
   consistent case warrants a code change; for a flake, STABILIZE the measurement (warm-up, pin the iteration
   count, isolate the timed region) — do not 'fix' the logic.
4. Make the measured run reproducible BEFORE you trust it: fix the input size, control caches/warm-up as the
   contract intends, and time a single well-defined operation.
A logic edit driven by measurement noise makes the code worse, not faster.
