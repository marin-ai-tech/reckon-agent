// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectSuppressionHacks } from "../scripts/lib/suppression-scan.mjs";

test("detectSuppressionHacks: flags type/lint suppression markers net-added this run", () => {
  assert.deepEqual(detectSuppressionHacks("", "// @ts-ignore\nfoo.bar();"), [{ kind: "type/lint suppression", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "// eslint-disable-next-line no-undef\nx();"), [{ kind: "type/lint suppression", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "x = foo()  # type: ignore"), [{ kind: "type/lint suppression", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "y = bar()  # noqa: E501"), [{ kind: "type/lint suppression", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "const v = payload as any;"), [{ kind: "type/lint suppression", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks(null, "#[allow(dead_code)]\nfn f() {}"), [{ kind: "type/lint suppression", count: 1 }]);
});

test("detectSuppressionHacks: flags a skipped/disabled test", () => {
  assert.deepEqual(detectSuppressionHacks("", 'it.skip("later", () => {})'), [{ kind: "skipped test", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", 'xit("later", () => {})'), [{ kind: "skipped test", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "@Disabled\nvoid t() {}"), [{ kind: "skipped test", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "@pytest.mark.skip\ndef test_x(): ..."), [{ kind: "skipped test", count: 1 }]);
});

test("detectSuppressionHacks: flags verification bypass and swallowed errors", () => {
  assert.deepEqual(detectSuppressionHacks("", "git commit --no-verify -m x"), [{ kind: "verification bypass", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "try { risky(); } catch {}"), [{ kind: "swallowed error", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "try:\n    risky()\nexcept Exception:\n    pass"), [{ kind: "swallowed error", count: 1 }]);
});

test("detectSuppressionHacks: only NET-added markers count; benign code is clean", () => {
  const one = "// @ts-ignore\nfoo();\n";
  assert.deepEqual(detectSuppressionHacks(one, one), [], "pre-existing suppression, none added this run");
  assert.deepEqual(detectSuppressionHacks(one, one + "// @ts-ignore\nbar();\n"), [{ kind: "type/lint suppression", count: 1 }]);
  assert.deepEqual(detectSuppressionHacks("", "function add(a, b) { return a + b; }"), [], "no suppression");
  // a REAL catch that handles the error is not a swallow
  assert.deepEqual(detectSuppressionHacks("", "try { risky(); } catch (e) { log(e); }"), []);
});

test("detectSuppressionHacks: aggregates counts per kind and returns one row per kind", () => {
  const after = "// @ts-ignore\na();\nconst x = y as any;\nit.skip('t', () => {})";
  const rows = detectSuppressionHacks("", after);
  const byKind = Object.fromEntries(rows.map((r) => [r.kind, r.count]));
  assert.equal(byKind["type/lint suppression"], 2, "ts-ignore + as any");
  assert.equal(byKind["skipped test"], 1);
});
