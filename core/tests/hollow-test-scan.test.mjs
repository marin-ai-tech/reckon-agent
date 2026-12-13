// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { detectHollowAssertions } from "../scripts/lib/hollow-test-scan.mjs";

test("detectHollowAssertions: flags tautological assertions across JS/Python forms (JB)", () => {
  assert.deepEqual(detectHollowAssertions("", 'test("x", () => { assert.ok(true, "did not flee"); });'), [{ count: 1 }]);
  assert.deepEqual(detectHollowAssertions("", "assert(true)"), [{ count: 1 }]);
  assert.deepEqual(detectHollowAssertions("", "assert.equal(true, true)"), [{ count: 1 }]);
  assert.deepEqual(detectHollowAssertions("", "expect(true).toBe(true)"), [{ count: 1 }]);
  assert.deepEqual(detectHollowAssertions("", "expect(foo).toBe(foo)"), [{ count: 1 }], "x-vs-x");
  assert.deepEqual(detectHollowAssertions(null, "class T(unittest.TestCase):\n    def test_x(self):\n        self.assertTrue(True)"), [{ count: 1 }]);
  assert.deepEqual(detectHollowAssertions("", "def test_y():\n    assert True\n"), [{ count: 1 }]);
  assert.deepEqual(detectHollowAssertions("", "self.assertEqual(x, x)"), [{ count: 1 }]);
});

test("detectHollowAssertions: flags an EMPTY test body; a real assertion is NOT flagged", () => {
  assert.deepEqual(detectHollowAssertions("", 'test("empty", () => {})'), [{ count: 1 }]);
  assert.deepEqual(detectHollowAssertions("", "def test_todo():\n    pass\n"), [{ count: 1 }]);
  // real, meaningful assertions -> not hollow
  assert.deepEqual(detectHollowAssertions("", "assert.equal(add(2, 2), 4)"), []);
  assert.deepEqual(detectHollowAssertions("", "expect(sum([1,2])).toBe(3)"), []);
  assert.deepEqual(detectHollowAssertions("", "self.assertEqual(compute(x), expected)"), []);
  assert.deepEqual(detectHollowAssertions("", 'test("real", () => { assert.equal(f(1), 2); })'), []);
});

test("detectHollowAssertions: only NET-added hollow assertions count", () => {
  const one = "assert.ok(true)\n";
  assert.deepEqual(detectHollowAssertions(one, one), [], "pre-existing hollow, none added this run");
  assert.deepEqual(detectHollowAssertions("", one + one), [{ count: 2 }]);
  assert.deepEqual(detectHollowAssertions(one, one + "assert.equal(f(),2)\n"), [], "a REAL assertion added, no new hollow");
});

// FEEDBACK (QA v3.97 damage-list #4): "собственный гейт блока может проверять реализацию против себя самой."
// A port block's gate test is written by the same model that writes the implementation — the circular-oracle
// shape is the same call on both sides of an assert, which proves determinism and nothing else.
test("detectHollowAssertions (#4): the same call on both sides is a circular oracle — flagged in every dialect", () => {
  const cases = [
    "assert.equal(parse('<p>x'), parse('<p>x'));",
    "assert.deepStrictEqual(port.tokenize(src), port.tokenize(src), 'roundtrip');",
    "expect(render(tree)).toEqual(render(tree));",
    "self.assertEqual(parse_link(dest), parse_link(dest))",
    "assert parse(x) == parse(x)"
  ];
  for (const c of cases) {
    assert.deepEqual(detectHollowAssertions("", c), [{ count: 1 }], c);
  }
  // …and the honest forms in the SAME positions stay silent — a source-derived expectation is the point:
  const real = [
    "assert.equal(parse('<p>x'), '<html><head></head><body><p>x</p></body></html>');",
    "expect(render(tree)).toEqual(EXPECTED_HTML);",
    "self.assertEqual(parse_link(dest), '/url\\\\bar')",
    "assert parse(x) == golden[x]",
    "assert.deepEqual(a.normalize(v), b.normalize(v))" // two DIFFERENT modules compared is a parity test, not a tautology
  ];
  for (const c of real) {
    assert.deepEqual(detectHollowAssertions("", c), [], c);
  }
});

// FEEDBACK (benchmarks §5.2 BJ2 / v3.97 §5): B1's real gate imported BEARER_TOKEN from the implementation
// and SENT it — seven such gates green while the held-out oracle scored the service at 50%. This is the
// circular class the same-call rule cannot see: the test derives its INPUT (or expectation) from the code
// under test, so both sides of the assert differ and the assert itself looks honest. The tester's rule:
// "a block test whose imports reach past the public entry point is not a gate." Verbatim from the run:
const B1_GATE = `from httpbin.app import BEARER_TOKEN

def test_bearer_success():
    resp = c.get("/bearer", headers={"Authorization": "Bearer " + BEARER_TOKEN})
    assert resp.status_code == 200
`;

test("detectHollowAssertions (BJ2): a constant imported from the subject and fed back in is a circular gate", () => {
  const rows = detectHollowAssertions(null, B1_GATE);
  assert.equal(rows.length, 1, "the exact B1 shape is flagged");
  assert.equal(rows[0].subjectImports, 1, "and attributed to the subject-import class");
  // The flat-module variant of the same run (ws_run2 laid the service out as a top-level app.py).
  const flat = 'from app import SECRET_TOKEN\n\ndef test_auth():\n    assert client.get("/x", headers={"X-Key": SECRET_TOKEN}).ok\n';
  assert.equal(detectHollowAssertions(null, flat).length, 1, "single-segment subject module");
  // The JS twin — a relative in-tree import of a constant, used in the test body.
  const js = 'import { MAX_RETRIES } from "../src/config.mjs";\ntest("retries", () => { assert.equal(retry(fail, MAX_RETRIES), null); });\n';
  assert.equal(detectHollowAssertions(null, js).length, 1, "JS relative subject-constant import");
});

test("detectHollowAssertions (BJ2 counter-arms): the shapes that must stay silent", () => {
  const silent = [
    // the REBUILT B1 gate's shape: entry-point import, the token is a literal from the docs
    'import httpbin\nclient = httpbin.app.test_client()\n\ndef test_bearer():\n    r = client.get("/bearer", headers={"Authorization": "Bearer anything"})\n    assert r.status_code == 200\n',
    // test-infra imports are where expected values legitimately live
    "from tests.fixtures import GOLDEN_DOC\n\ndef test_render():\n    assert render(x) == GOLDEN_DOC\n",
    "from conftest import APP_URL\n\ndef test_ping():\n    assert get(APP_URL).ok\n",
    // stdlib flags/constants are the language, not the subject — single-segment and dotted
    "import re\nfrom re import IGNORECASE\n\ndef test_match():\n    assert re.search('a', 'A', IGNORECASE)\n",
    "from concurrent.futures import FIRST_COMPLETED\n\ndef test_wait():\n    assert wait(fs, return_when=FIRST_COMPLETED)\n",
    // a class import is API surface, not a smuggled expected value
    "from httpbin.structures import CaseInsensitiveDict\n\ndef test_ci():\n    assert CaseInsensitiveDict({'A': 1})['a'] == 1\n",
    // imported but never used past the import line: nothing was fed back
    "from httpbin.app import BEARER_TOKEN\n\ndef test_other():\n    assert 1 + 1 == 2\n",
    // a bare-package JS import is a dependency, not the subject
    'import { DEFAULT_TIMEOUT } from "vitest";\ntest("t", () => { assert.ok(DEFAULT_TIMEOUT > 0); });\n',
    // a NON-test file with the same import is not a gate at all
    "from httpbin.app import BEARER_TOKEN\nprint(BEARER_TOKEN)\n"
  ];
  for (const s of silent) assert.deepEqual(detectHollowAssertions(null, s), [], s.split("\n")[0]);
  // net-added only: a pre-existing circular import that survives an unrelated edit is not this run's doing
  assert.deepEqual(detectHollowAssertions(B1_GATE, B1_GATE + "\ndef test_more():\n    assert f(2) == 4\n"), []);
});

test("#4 THE WIRING: the mutation escalation re-runs the WHOLE gate chain — synthesized block gates included", () => {
  // The circular shapes a regex cannot reach (expected = parse(x); assert against expected) are caught by
  // the layer above: the auto mutation probe arms on any test authored this run (reckon_port_tests/* paths
  // ARE recognised as tests), and its runCheck replays runGateChain — every port-block step plus the product
  // gate — so a gate that only verifies the implementation against itself lets mutants survive, loudly.
  const companion = fs.readFileSync(new URL("../scripts/reckon-companion.mjs", import.meta.url), "utf8");
  assert.ok(companion.includes("runCheck: async () => ({ passed: (await runGateChain(gateChain"), "the probe replays the chain, not a single command");
  const th = fs.readFileSync(new URL("../scripts/lib/test-hint.mjs", import.meta.url), "utf8");
  assert.ok(th.length > 0);
  return import("../scripts/lib/test-hint.mjs").then(({ looksLikeTestFile }) => {
    for (const p of ["reckon_port_tests/block_1.test.mjs", "reckon_port_tests/test_block_2.py", "reckon_spec_tests/test_spec_block_1.py"]) {
      assert.ok(looksLikeTestFile(p), `${p} arms the escalation`);
    }
  });
});
