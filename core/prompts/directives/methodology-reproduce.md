METHODOLOGY — Reproduce-first (issue-only). No failing test is provided, so build your OWN verification.
1. From the issue, write a SMALL reproduction as a SCRATCH file named `repro_issue.py` (or repro_*.js) at the
   repo root — this is your FIRST action, not after a long search (keep your first edit early). Reuse any
   snippet in the issue; import the project and assert the EXPECTED behavior using the issue's exact expected
   value/output (not a paraphrase). If the issue does not pin a name or signature, mirror the naming of
   NEARBY code rather than inventing one. Keep it SHORT — a couple of precise assertions; spend your budget
   on the FIX, not on an elaborate harness.
2. RUN it (run_command) and confirm it FAILS for the reason the issue describes (this is your red). If it
   passes already, it is testing the wrong thing — tighten it until it fails for the intended reason.
3. Fix the SOURCE — the SMALLEST change that fixes the issue's case. Do NOT change behavior for inputs the
   issue never mentioned (an over-broad condition that also catches the normal case breaks unrelated tests).
4. RUN your reproduction again until it PASSES (green). If it still fails, your fix is wrong — keep going.
5. MANDATORY regression check — a fix that breaks OTHER code is not a fix. Run a BROAD slice of the existing
   tests, not just the file nearest your change (a change deep in the code can break tests elsewhere): run
   the package's test directory or `pytest <tests-dir> -q` (the test file matching your module AND its
   siblings). EVERY existing test that passed before must still PASS. If any now fails or errors at setup,
   your change introduced a regression — fix it so the existing tests stay green AND your reproduction passes.
Do NOT modify or weaken existing tests (they are read-only). Your `repro_*` scratch file is the run's
verification EVIDENCE: do NOT delete it — KEEP it in the tree when you finish and name it in your summary; deleting it
destroys the record that the fix was verified (the red-then-green you observed). It is not part of the
shipped patch — the operator discards it after review — but that is the operator's call, not your cleanup
step. A fix you have not run, or that breaks an existing test, is not done.
