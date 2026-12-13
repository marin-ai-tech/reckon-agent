// SPDX-License-Identifier: AGPL-3.0-or-later
// FEATURE (genetic-algorithm layer, #1 — partial-credit fitness): our honest-gate is BINARY (pass/fail), which is
// a poor fitness for any evolutionary/selection process — a patch that fixes 3 of 5 failing tests looks identical to
// one that fixes 0. Parse the test-runner output into a passed/failed COUNT so selection (and, later, an
// evolutionary best-of-N) has a GRADIENT to climb. Deterministic, dependency-free: recognises the common runner
// summary formats (pytest, jest/vitest, mocha, node:test, unittest, go test). `matched:false` when no format is
// recognised, so callers can fall back to the binary signal. This is the AlphaEvolve/GenProg idea — the objective
// test result is the fitness function — applied to our existing gate output.

// Extract { passed, failed, total, matched } from a test command's captured stdout/stderr.
export function parseTestCounts(output) {
  const s = String(output ?? "");
  let passed = null;
  let failed = null;

  // pytest / jest / vitest: "3 failed, 12 passed" / "Tests: 3 failed, 12 passed, 15 total"
  const mp = s.match(/(\d+)\s+passed\b/i);
  if (mp) passed = Number(mp[1]);
  const mf = s.match(/(\d+)\s+failed\b/i);
  if (mf) failed = Number(mf[1]);

  // mocha: "12 passing" / "3 failing"
  if (passed == null) {
    const m = s.match(/(\d+)\s+passing\b/i);
    if (m) passed = Number(m[1]);
  }
  if (failed == null) {
    const m = s.match(/(\d+)\s+failing\b/i);
    if (m) failed = Number(m[1]);
  }

  // node:test TAP/spec summary: "# pass 12" / "ℹ pass 12" and "# fail 3" / "ℹ fail 3"
  if (passed == null) {
    const m = s.match(/^[#ℹ]\s*pass\s+(\d+)\b/im);
    if (m) passed = Number(m[1]);
  }
  if (failed == null) {
    const m = s.match(/^[#ℹ]\s*fail\s+(\d+)\b/im);
    if (m) failed = Number(m[1]);
  }

  // Python unittest: "Ran 15 tests" + "OK" (all passed) or "FAILED (failures=3, errors=1)"
  if (passed == null && failed == null) {
    const ran = s.match(/\bRan\s+(\d+)\s+tests?\b/i);
    if (ran) {
      const total = Number(ran[1]);
      const fe = s.match(/\bFAILED\s*\((?:[^)]*?)(?:failures|errors)\s*=\s*(\d+)/i);
      if (/\bOK\b/.test(s) && !fe) {
        passed = total;
        failed = 0;
      } else if (fe) {
        // sum failures + errors if both present
        const nums = [...s.matchAll(/(?:failures|errors)\s*=\s*(\d+)/gi)].map((m) => Number(m[1]));
        failed = nums.reduce((a, b) => a + b, 0);
        passed = Math.max(0, total - failed);
      }
    }
  }

  if (passed == null && failed == null) return { matched: false, passed: 0, failed: 0, total: 0 };
  passed = passed ?? 0;
  failed = failed ?? 0;
  return { matched: true, passed, failed, total: passed + failed };
}

// A comparable fitness for a candidate. A gate-PASSER is always best (Infinity). Otherwise the number of passing
// tests is the score, with a small penalty per failing test so "5 pass / 0 fail" beats "5 pass / 3 fail". Returns
// -1 for an empty/unparseable candidate so it sorts below any real result.
export function fitnessScore({ gatePassed = false, passed, failed, matched = true } = {}) {
  if (gatePassed) return Infinity;
  if (!matched) return -1;
  const p = Number(passed) || 0;
  const f = Number(failed) || 0;
  if (p === 0 && f === 0) return -1;
  return p - f * 0.001; // passing-test count dominates; failing count only breaks ties
}
