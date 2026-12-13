METHODOLOGY — Bugfix (reproduce-first). A failing test or a clear bug report already specifies the defect:
1. Reproduce / locate the ROOT cause (run the failing test or trace the reported symptom).
2. Make the EXISTING failing test pass by fixing the SOURCE — do NOT add new tests, and do NOT modify,
   weaken, or delete the existing tests (test files are READ-ONLY here, and a benchmark resets them to gold
   before scoring, so a test edit is discarded and gives a false pass). The existing test is your red→green
   target and your proof of done; solve any environment/compat issue in conftest.py, deps, or source.
3. Keep the fix MINIMAL and targeted; don't refactor or add scope beyond what the defect needs.
4. FIX THE CATEGORY, NOT THE INSTANCE: remove the CAUSE itself — do not alias, guard, or route around it
   (rename the shadowing variable rather than capturing a copy before it; delete the stale state rather
   than special-casing it). Then CHECK THE SIBLINGS: search the same file/module for other occurrences of
   the exact same pattern and fix them in this change. A minimal fix means minimal SCOPE, not a bypass —
   a bypassed cause is a defect deferred, and your regression test must pin the failure MODE (any input of
   this class fails loudly), not just the one reported input.
Other tests that currently pass must stay passing.
