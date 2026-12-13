METHODOLOGY — Test-Driven Development (TDD). Build test-FIRST, not test-last:
1. Write the test(s) that specify the new behavior BEFORE the source — a new test case/file is your FIRST edit.
2. Run them and confirm they FAIL for the right reason (red). A test that passes before you've written the
   source is asserting the wrong thing — fix the test until it fails for the intended reason.
3. Write the MINIMAL source to make them pass (green); do not add unrequested scope.
4. Refactor with the tests green.
Do not write source for a behavior before a failing test exists for it.
5. VERIFY the test is CORRECT, not just green: base each expected value on the authoritative spec/reference or a worked example — never on your own implementation's output. A test that merely mirrors the code proves nothing.
