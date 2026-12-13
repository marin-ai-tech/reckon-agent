# Workflow — fix a defect

The order matters. Reversing steps 1 and 2 is how a "fix" ships for a bug that was never reproduced.

1. **Reproduce it first, mechanically.** Write a scratch repro (`repro_issue.py`, `repro_*.js`) that calls the
   exact code path and asserts the exact expected output, then RUN it and watch it FAIL. If it passes before
   you have changed anything, you have not reproduced the bug — you have written a test for the current
   behaviour. Stop and re-read the report.
2. **Trace to the smallest cause.** Walk the failing repro back through the system. Stop at the smallest place
   that, changed, makes it pass. Resist fixing what you notice on the way.
3. **Apply the minimal fix.** No drive-by refactors in the same change; they hide which edit did the work.
4. **Watch the repro go green**, then run the module's real suite — not only your repro. A repro proves the
   symptom is gone; the suite proves you did not trade it for another.
5. **Promote the repro into a real test** in the project's own convention: the same directory, the same naming
   the sibling tests use, driven through the same entry point. A repro that stays a scratch file protects
   nobody after this run.
6. **Ask which layer should have caught this.** Unit, integration, type, lint, contract, property? Whatever the
   answer, change that layer so the next instance of this class is caught. "We could not have caught this" is
   almost always wrong, and accepting it is how the same bug returns.

## Refusing to guess

If the report is ambiguous about expected behaviour, say which readings are possible and which you took —
in the summary, explicitly. A fix built on the wrong reading of the requirement passes its own test and
fails the task.
