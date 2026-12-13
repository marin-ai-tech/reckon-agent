# Workflow — add behaviour that needs tests

1. **Find the seam before writing anything.** Read the sibling tests in the directory you will add to. They
   tell you three things you must not invent: the naming convention the runner collects, the entry point the
   project drives its systems through, and the fixture shape.
2. **Write the test first, and make it fail for the right reason.** Not "it errors because the function does
   not exist" — that passes the moment you write a stub. Assert the OUTPUT the requirement names.
3. **Drive the real entry point.** Constructing the new class directly and calling its method leaves a test
   that stays green when the class is never registered in the pipeline. If sibling tests call `tick`,
   `tickStation`, `run`, `handle` — call that. If the project genuinely has no such entry point, say so.
4. **Implement the smallest thing that turns it green.**
5. **Register it.** A feature that works in isolation and is never wired in is the most common silent failure
   here. Import it, add it to the pipeline/registry/route table, and make sure your test would fail if you
   removed that line.
6. **Mirror across backends.** If this project keeps two implementations in step, change both and test both.
   One backend tested and its mirror untested is a hold, and it is a hold because the untested mirror was
   repeatedly the one that was wrong.
7. **Run the broad suite**, not only your new test.

## The check before you finish

Delete your new code mentally: would your test go red? If not, the test asserts something other than the
behaviour you added — usually its own setup.
