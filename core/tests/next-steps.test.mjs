// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { suggestNextSteps, renderNextSteps } from "../scripts/lib/next-steps.mjs";

const actions = (steps) => steps.map((s) => s.action).join(" | ");

// FEEDBACK (feature — proactive next steps): grounded, ranked suggestions from the run's objective signals.
test("a failing gate → resume-to-fix-the-gate is the top step", () => {
  const steps = suggestNextSteps({ write: true, delivered: true, stopReason: "max_iterations", editsApplied: 3, gate: { passed: false, failedStep: "test" } });
  assert.equal(steps[0].priority, 1);
  assert.match(steps[0].action, /exit gate/i);
  assert.match(steps[0].action, /FAILING at: test/);
  assert.equal(steps[0].command, "/reckon:rescue --resume");
});

test("partial-at-cap (edits landed, budget exhausted) → resume to finish", () => {
  const steps = suggestNextSteps({ write: true, delivered: false, stopReason: "max_iterations", editsApplied: 2, gate: { passed: true } });
  assert.match(actions(steps), /Resume to finish/);
  assert.ok(steps.some((s) => /2 edit/.test(s.action)));
});

test("a 0-edit stall → re-dispatch FRESH with a narrower brief", () => {
  const steps = suggestNextSteps({ write: true, delivered: false, stopReason: "stuck_no_edits", editsApplied: 0 });
  assert.match(actions(steps), /Re-dispatch FRESH/);
  assert.ok(steps.some((s) => s.command?.includes("--fresh")));
});

test("timeout → narrow scope or raise the run ceiling", () => {
  const steps = suggestNextSteps({ write: true, stopReason: "timeout", editsApplied: 1 });
  assert.match(actions(steps), /wall-clock ceiling/);
  assert.match(actions(steps), /RECKON_RUN_TIMEOUT_MS/);
});

test("best-of-N no_sample → drop best-of-N or raise SAMPLES", () => {
  const steps = suggestNextSteps({ write: true, stopReason: "no_sample", editsApplied: 0 });
  assert.match(actions(steps), /best-of-N/);
  assert.match(actions(steps), /RECKON_SAMPLES/);
});

test("missing tests → add a test (with the ALLOW opt-out mentioned); suppressed when allowed", () => {
  const withGap = suggestNextSteps({ write: true, delivered: true, stopReason: "finished", editsApplied: 1, gate: { passed: true }, missingTests: { changed: 2 } });
  assert.match(actions(withGap), /Add a covering test/);
  assert.match(actions(withGap), /RECKON_ALLOW_MISSING_TESTS=1/);
  const allowed = suggestNextSteps({ write: true, delivered: true, stopReason: "finished", editsApplied: 1, gate: { passed: true }, missingTests: { changed: 2 }, allowMissingTests: true });
  assert.ok(!/Add a covering test/.test(actions(allowed)), "opt-out suppresses the test suggestion");
});

test("diagnostics errors → fix the N compiler/linter errors, listing files", () => {
  const steps = suggestNextSteps({ write: true, delivered: true, stopReason: "finished", editsApplied: 1, gate: { passed: true },
    diagnosticsErrors: [{ severity: "error", file: "a.ts", line: 3 }, { severity: "warning", file: "b.ts" }] });
  const s = steps.find((x) => /compiler\/linter error/.test(x.action));
  assert.ok(s, "an error step exists");
  assert.match(s.action, /1 compiler\/linter error/);
  assert.match(s.action, /a\.ts:3/);
});

test("a clean, delivered run with no gaps → a single review-before-shipping step", () => {
  const steps = suggestNextSteps({ write: true, delivered: true, stopReason: "finished", editsApplied: 4, gate: { passed: true } });
  assert.equal(steps.length, 1);
  assert.equal(steps[0].priority, 3);
  assert.match(steps[0].action, /Review the diff/);
  assert.equal(steps[0].command, "/reckon:review");
});

test("blockers always sort first and survive the cap; no review step when a blocker exists", () => {
  const steps = suggestNextSteps({
    write: true, delivered: false, stopReason: "max_iterations", editsApplied: 0,
    gate: { passed: false, failedStep: "lint" }, missingTests: { changed: 1 },
    diagnosticsErrors: [{ severity: "error", file: "x.ts", line: 1 }],
    securityFindingCount: 2, unresolvedImports: ["y.js"]
  });
  assert.equal(steps[0].priority, 1, "a blocker is first");
  assert.ok(steps.length <= 5, "capped");
  assert.ok(!steps.some((s) => s.command === "/reckon:review"), "no closing review while a blocker is unresolved");
});

test("an orphaned (unwired) new system module → a blocker step to wire it in (FEEDBACK M8)", () => {
  const steps = suggestNextSteps({ write: true, delivered: true, stopReason: "finished", editsApplied: 3, gate: { passed: true },
    orphanedModules: [{ file: "records_system.py", symbol: "RecordsSystem" }] });
  assert.equal(steps[0].priority, 1, "wiring an orphaned system is a blocker, sorted first");
  assert.match(steps[0].action, /Wire the new system/);
  assert.match(steps[0].action, /RecordsSystem/);
});

test("an infinite self-recursion → a blocker step to add a base case (Cursor-port operator)", () => {
  const steps = suggestNextSteps({ write: true, delivered: true, stopReason: "finished", editsApplied: 5, gate: { passed: true },
    selfRecursion: [{ file: "src/main.py", name: "_register_work_hotkeys", line: 210 }] });
  assert.equal(steps[0].priority, 1, "an infinite recursion is a blocker, sorted first");
  assert.match(steps[0].action, /infinite recursion/i);
  assert.match(steps[0].action, /_register_work_hotkeys\(\) at src\/main\.py:210/);
  assert.match(steps[0].action, /base case/);
});

test("a Qt virtual monkey-patch → a blocker step to subclass instead (Cursor-port operator)", () => {
  const steps = suggestNextSteps({ write: true, delivered: true, stopReason: "finished", editsApplied: 4, gate: { passed: true },
    qtVMethodPatches: [{ file: "src/preview_window.py", method: "resizeEvent", target: "dlg", line: 88 }] });
  assert.equal(steps[0].priority, 1, "a silent runtime no-op is a blocker, sorted first");
  assert.match(steps[0].action, /Qt virtual monkey-patch/i);
  assert.match(steps[0].action, /dlg\.resizeEvent at src\/preview_window\.py:88/);
  assert.match(steps[0].action, /subclass/i);
  assert.ok(!steps.some((s) => s.command === "/reckon:review"), "no closing review while a blocker is unresolved");
});

test("a read-only run with no findings suggests nothing (no diff to review)", () => {
  assert.deepEqual(suggestNextSteps({ write: false, stopReason: "finished", editsApplied: 0 }), []);
});

test("a read-only audit capped at max_iterations → resume + raise MAX_ITERATIONS (not a write 'fresh re-dispatch')", () => {
  const steps = suggestNextSteps({ write: false, stopReason: "max_iterations", editsApplied: 0 });
  assert.match(actions(steps), /Resume to finish the read-only audit/);
  assert.match(actions(steps), /RECKON_MAX_ITERATIONS/);
  assert.ok(!/Re-dispatch FRESH/.test(actions(steps)), "read-only cap is a budget bound, not a 0-edit localization stall");
});

test("renderNextSteps: bullets + indented commands; empty for no steps", () => {
  const out = renderNextSteps(suggestNextSteps({ write: true, stopReason: "finished", delivered: true, editsApplied: 1, gate: { passed: true } }));
  assert.match(out, /Suggested next steps:/);
  assert.match(out, /• Review the diff/);
  assert.match(out, /↳ \/reckon:review/);
  assert.equal(renderNextSteps([]), "");
});

test("next steps (benchmarks §7 #4): a dead provider gets wait-then-resume, never Re-dispatch", () => {
  const steps = suggestNextSteps({ write: true, stopReason: "error", editsApplied: 0, planSize: 3, delivered: false });
  const first = steps[0];
  assert.match(first.action, /Wait for the model provider to recover/);
  assert.ok(!steps.some((s) => /Re-dispatch/.test(s.action)), "re-dispatching against a down provider is the harmful advice, removed");
});
