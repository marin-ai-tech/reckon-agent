// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { looksLikeDocFile, docsMostlyChanged } from "../scripts/lib/doc-hint.mjs";
import { looksLikeTestFile } from "../scripts/lib/test-hint.mjs";

// FEEDBACK (tester GB): a docs-mostly run that ends by budget-exhaust bypasses the in-loop accuracy hold; the
// companion footer fires structurally instead. These pin the shared "docs-mostly" predicate.

test("looksLikeDocFile: prose extensions are docs; source/test are not", () => {
  for (const p of ["README.md", "docs/guide.mdx", "CHANGELOG.markdown", "api.rst", "notes.txt", "guide.adoc", "x.asciidoc"]) {
    assert.equal(looksLikeDocFile(p), true, `${p} is a doc`);
  }
  for (const p of ["src/app.js", "lib/util.py", "config.json", "index.mjs", "a.test.js", "style.css"]) {
    assert.equal(looksLikeDocFile(p), false, `${p} is not a doc`);
  }
});

test("docsMostlyChanged: fires when at least half the non-test changes are docs", () => {
  // all docs
  assert.deepEqual(docsMostlyChanged(["README.md", "docs/a.md"]), { docs: 2, changed: 2 });
  // exactly half (1 of 2) -> ceil(2/2)=1, docs>=1 -> fires
  assert.deepEqual(docsMostlyChanged(["README.md", "src/a.js"]), { docs: 1, changed: 2 });
  // minority docs (1 of 3) -> ceil(3/2)=2, 1<2 -> null
  assert.equal(docsMostlyChanged(["README.md", "src/a.js", "src/b.js"]), null);
  // no docs -> null
  assert.equal(docsMostlyChanged(["src/a.js", "src/b.js"]), null);
  // empty / nullish -> null
  assert.equal(docsMostlyChanged([]), null);
  assert.equal(docsMostlyChanged(null), null);
});

test("docsMostlyChanged: test files are excluded from the denominator (a docs+own-test run still counts)", () => {
  // 1 doc + 1 source + 1 test: with the test excluded -> 1 doc of 2 -> fires
  assert.deepEqual(
    docsMostlyChanged(["README.md", "src/a.js", "tests/a.test.js"], looksLikeTestFile),
    { docs: 1, changed: 2 }
  );
  // a doc + ONLY a test (no source): test excluded -> 1 doc of 1 -> fires
  assert.deepEqual(
    docsMostlyChanged(["guide.md", "tests/x.test.mjs"], looksLikeTestFile),
    { docs: 1, changed: 1 }
  );
  // only tests, no docs -> null (nothing left after excluding tests)
  assert.equal(docsMostlyChanged(["tests/x.test.mjs"], looksLikeTestFile), null);
});
