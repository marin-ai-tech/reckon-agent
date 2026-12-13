// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectSelfRecursion, detectAddedSelfRecursion } from "../scripts/lib/recursion-scan.mjs";

// FEEDBACK (Cursor-port operator): the agent shipped `def f(...): f(...)` — infinite recursion that crashes at runtime
// but passes node --check / a no-test run. This scanner catches an UNCONDITIONAL self-call (no base case before it).
test("detectSelfRecursion: flags an unconditional self-call (the reported bug); Python + JS; methods", () => {
  assert.deepEqual(
    detectSelfRecursion("def _register_work_hotkeys(cfg, state):\n    _register_work_hotkeys(cfg, state)\n"),
    [{ name: "_register_work_hotkeys", line: 2 }]
  );
  assert.deepEqual(detectSelfRecursion("function reg() {\n  reg();\n}\n"), [{ name: "reg", line: 2 }]);
  // a method calling self.<name>() unconditionally is infinite too
  assert.deepEqual(detectSelfRecursion("class A:\n    def m(self):\n        self.m()\n"), [{ name: "m", line: 3 }]);
  // a self-call after a plain (non-guard) statement is still unconditional → flagged
  assert.deepEqual(detectSelfRecursion("def f():\n    do_stuff()\n    f()\n"), [{ name: "f", line: 3 }]);
});

test("detectSelfRecursion: does NOT flag legitimate recursion (a base case before the self-call)", () => {
  assert.deepEqual(detectSelfRecursion("def fact(n):\n    if n <= 1:\n        return 1\n    return n * fact(n-1)\n"), []);
  assert.deepEqual(detectSelfRecursion("def f(x):\n    if x: return\n    f(x)\n"), [], "a base-level guard/return first → bail");
  assert.deepEqual(detectSelfRecursion("function walk(n){\n  if(!n) return;\n  walk(n.next);\n}\n"), []);
  // a self-call nested inside a conditional (not unconditional) is legitimate
  assert.deepEqual(detectSelfRecursion("def f(n):\n    if n > 0:\n        f(n - 1)\n"), []);
  // the function NAME appearing in a string/comment is not a call
  assert.deepEqual(detectSelfRecursion("def f():\n    log(\"call f() again\")\n    return 1\n"), []);
  assert.deepEqual(detectSelfRecursion(""), []);
});

test("detectAddedSelfRecursion: only NET-added recursion counts (new file = all added; pre-existing not re-flagged)", () => {
  const buggy = "def f():\n    f()\n";
  // pre-existing recursion (present in before) is not re-flagged
  assert.deepEqual(detectAddedSelfRecursion(buggy, buggy), []);
  // a function that gained a self-call this run → flagged
  assert.deepEqual(detectAddedSelfRecursion("def f():\n    return 1\n", buggy), [{ name: "f", line: 2 }]);
  // a brand-new file (before null/"") → all its recursions are added
  assert.deepEqual(detectAddedSelfRecursion(null, buggy), [{ name: "f", line: 2 }]);
  assert.deepEqual(detectAddedSelfRecursion("", buggy), [{ name: "f", line: 2 }]);
});
