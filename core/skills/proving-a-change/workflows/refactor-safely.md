# Workflow — refactor without changing behaviour

A refactor has a stronger obligation than a feature: it must prove that **nothing** changed, which no new test
can show on its own.

1. **Get a green baseline and record it.** Run the suite before touching anything and note the exact pass
   count. Without the before, "it passes" is not a comparison.
2. **Do not write new tests first.** The existing tests are the specification you are preserving. If coverage
   is too thin to protect the change, add the missing tests as a SEPARATE step, watch them pass against the
   OLD code, and only then refactor. Tests written after the change pin the new behaviour, including any bug
   you just introduced.
3. **Move in steps that each keep the suite green.** A large refactor that is green only at the end cannot
   tell you which step broke what.
4. **Change structure or behaviour — never both in one change.** If you find a real bug while refactoring, note
   it and fix it separately, or the diff can no longer be reviewed as either.
5. **Compare the counts.** Same number of tests passing, and no test quietly skipped or renamed out of
   collection. A refactor that reduces the collected test count has changed behaviour, whatever the suite says.
6. **State it plainly in the summary:** what moved, what the before and after counts were, and that no
   behaviour was intended to change.

## The trap

"The tests still pass" is weak evidence for a refactor if the tests were weak. If the code you moved had no
coverage, say so rather than reporting a green suite as proof.
