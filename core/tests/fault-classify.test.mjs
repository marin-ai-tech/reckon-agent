// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { classifyGateFailure } from "../scripts/lib/fault-classify.mjs";

test("classifyGateFailure: no edits -> agent/no_change", () => {
  const r = classifyGateFailure("1 failed", { editsApplied: 0 });
  assert.equal(r.author, "agent");
  assert.equal(r.type, "no_change");
  assert.match(r.hint, /ZERO edits/);
});

test("classifyGateFailure: tooling/env signatures -> environment", () => {
  assert.equal(classifyGateFailure("bash: pytest: command not found", { editsApplied: 2 }).type, "tooling");
  assert.equal(classifyGateFailure("ModuleNotFoundError: No module named 'pytest'", { editsApplied: 2 }).author, "environment");
  assert.equal(classifyGateFailure("Error: connection refused ECONNREFUSED 127.0.0.1:5432", { editsApplied: 1 }).type, "tooling");
});

test("classifyGateFailure: broken code -> agent/broken_code (checked before logic)", () => {
  assert.equal(classifyGateFailure("  File \"x.py\", line 3\n    def f(\n         ^\nSyntaxError: invalid syntax", { editsApplied: 1 }).type, "broken_code");
  assert.equal(classifyGateFailure("NameError: name 'helper' is not defined", { editsApplied: 1 }).type, "broken_code");
  assert.equal(classifyGateFailure("ImportError: cannot import name 'foo' from 'bar'", { editsApplied: 1 }).type, "broken_code");
});

test("classifyGateFailure: assertion failure -> agent/wrong_logic", () => {
  const r = classifyGateFailure("AssertionError: expected 5 but got 4", { editsApplied: 3 });
  assert.equal(r.author, "agent");
  assert.equal(r.type, "wrong_logic");
  assert.match(r.hint, /assertion FAILED/);
});

test("classifyGateFailure: unrecognised output -> unknown/other, no hint", () => {
  const r = classifyGateFailure("some opaque failure", { editsApplied: 2 });
  assert.equal(r.type, "other");
  assert.equal(r.hint, null);
});
