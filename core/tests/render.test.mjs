// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  renderCancelReport,
  renderJobStatusReport,
  renderPlainReviewResult,
  renderReviewResult,
  renderSetupReport,
  renderStatusReport,
  renderStoredJobResult,
  renderTaskResult
} from "../scripts/lib/render.mjs";

test("renderSetupReport: ready state", () => {
  const text = renderSetupReport({
    ready: true,
    node: { detail: "v22.22.3" },
    auth: { detail: "set" },
    api: { detail: "DeepSeek API reachable" },
    sessionRuntime: { label: "direct API" },
    reviewGateEnabled: false,
    actionsTaken: [],
    nextSteps: []
  });
  assert.match(text, /Status: ready/);
  assert.match(text, /RECKON_API_KEY: set/);
  assert.match(text, /direct API/);
});

test("renderSetupReport: needs attention with next steps", () => {
  const text = renderSetupReport({
    ready: false,
    node: { detail: "v22.22.3" },
    auth: { detail: "RECKON_API_KEY is not set" },
    api: { detail: "skipped (no API key)" },
    sessionRuntime: { label: "unconfigured" },
    reviewGateEnabled: false,
    actionsTaken: ["Disabled the stop-time review gate"],
    nextSteps: ["Set RECKON_API_KEY: ..."]
  });
  assert.match(text, /Status: needs attention/);
  assert.match(text, /Actions taken:/);
  assert.match(text, /Disabled the stop-time review gate/);
  assert.match(text, /Next steps:/);
});

test("renderReviewResult: well-formed JSON with findings", () => {
  const text = renderReviewResult(
    {
      parsed: {
        verdict: "needs-attention",
        summary: "Two real issues.",
        findings: [
          {
            severity: "high",
            title: "Null deref",
            body: "x can be undefined.",
            file: "src/a.js",
            line_start: 12,
            line_end: 12,
            recommendation: "guard with ??"
          },
          {
            severity: "low",
            title: "Naming",
            body: "Consider renaming.",
            file: "src/b.js",
            line_start: 1
          }
        ],
        next_steps: ["Add a test."]
      },
      parseError: null,
      rawOutput: "{...}"
    },
    { reviewLabel: "Review", targetLabel: "working tree diff" }
  );
  assert.match(text, /# Reckon Review/);
  assert.match(text, /Verdict: needs-attention/);
  assert.match(text, /\[high\] Null deref \(src\/a\.js:12\)/);
  assert.match(text, /\[low\] Naming \(src\/b\.js:1\)/);
  assert.match(text, /Next steps:/);
  assert.match(text, /Add a test\./);
});

test("renderReviewResult: parse error path", () => {
  const text = renderReviewResult(
    {
      parsed: null,
      parseError: "Unexpected token",
      rawOutput: "not json"
    },
    { reviewLabel: "Review", targetLabel: "X" }
  );
  assert.match(text, /did not return valid structured JSON/);
  assert.match(text, /Parse error: Unexpected token/);
  assert.match(text, /Raw final message/);
});

test("renderReviewResult: invalid shape surfaces validation error", () => {
  const text = renderReviewResult(
    {
      parsed: { summary: "no verdict" },
      parseError: null,
      rawOutput: "{}"
    },
    { reviewLabel: "Review", targetLabel: "X" }
  );
  assert.match(text, /unexpected review shape/);
  assert.match(text, /Validation error: Missing string `verdict`/);
});

test("renderPlainReviewResult: stdout passes through", () => {
  const text = renderPlainReviewResult(
    { status: 0, stdout: "Looks fine." },
    { reviewLabel: "Review", targetLabel: "diff" }
  );
  assert.match(text, /# Reckon Review/);
  assert.match(text, /Target: diff/);
  assert.match(text, /Looks fine\./);
});

// FEEDBACK (field): a review printed no price. The renderer takes the cost line the same way the task
// footer does, and omits the section entirely when there is nothing to state (no invented zero).
test("review renderers carry the run's cost line when there is one", () => {
  const costLine = "cost: ≈$0.01 this run · ≈$0.05 across 4 runs (est.)";
  const plain = renderPlainReviewResult({ status: 0, stdout: "Looks fine." }, { reviewLabel: "Review", targetLabel: "diff", costLine });
  assert.match(plain, /cost: ≈\$0\.01 this run/, "the plain review states what it cost");
  assert.doesNotMatch(
    renderPlainReviewResult({ status: 0, stdout: "x" }, { reviewLabel: "Review", targetLabel: "diff" }),
    /cost:/,
    "and says nothing when there is no usage to price"
  );
});

test("renderTaskResult: prefers rawOutput; falls back to failure", () => {
  assert.match(renderTaskResult({ rawOutput: "OK." }, {}), /^OK\.\n/);
  assert.match(renderTaskResult({ rawOutput: "", failureMessage: "boom" }, {}), /^boom\n/);
  assert.match(renderTaskResult({}, {}), /did not return a final message/);
});

test("renderStatusReport: empty state", () => {
  const text = renderStatusReport({
    sessionRuntime: { label: "direct API" },
    config: { stopReviewGate: false },
    running: [],
    latestFinished: null,
    recent: [],
    needsReview: false
  });
  assert.match(text, /# Reckon Status/);
  assert.match(text, /No jobs recorded yet/);
});

test("renderStatusReport: running + recent jobs render with actions", () => {
  const text = renderStatusReport({
    sessionRuntime: { label: "direct API" },
    config: { stopReviewGate: true },
    running: [
      {
        id: "task-1",
        status: "running",
        kindLabel: "rescue",
        title: "Reckon Task",
        summary: "investigate failure",
        phase: "thinking",
        elapsed: "12s",
        threadId: "thr-9"
      }
    ],
    latestFinished: {
      id: "task-0",
      status: "completed",
      kindLabel: "rescue",
      title: "Prior",
      summary: "done",
      duration: "5s",
      threadId: "thr-8",
      jobClass: "task",
      write: true
    },
    recent: [],
    needsReview: true
  });
  assert.match(text, /Active jobs:/);
  assert.match(text, /\| task-1 \| rescue \| running \|/);
  assert.match(text, /\/reckon:cancel task-1/);
  assert.match(text, /Latest finished:/);
  assert.match(text, /stop-time review gate is enabled/);
  // Operator-UX reformat: the header facts are bullets (adjacent plain lines would collapse into
  // one paragraph under markdown), and a running job's headline carries its status icon.
  assert.match(text, /- \*\*Session runtime:\*\* direct API/);
  assert.match(text, /`task-1` — 🔄 \*\*running\*\* · rescue/);
});

test("renderJobStatusReport: includes hints", () => {
  const text = renderJobStatusReport({
    id: "task-9",
    status: "completed",
    kindLabel: "rescue",
    title: "Reckon Task",
    summary: "ok",
    phase: "done",
    duration: "10s",
    threadId: "thr-x",
    jobClass: "task",
    write: true,
    logFile: "/tmp/log.txt"
  });
  assert.match(text, /# Reckon Job Status/);
  assert.match(text, /`task-9` — ✅ \*\*completed\*\* · rescue · Reckon Task/);
  assert.match(text, /- \*\*Resume:\*\* `\/reckon:rescue --resume`/);
  assert.match(text, /- \*\*Result:\*\* `\/reckon:result task-9`/);
  assert.match(text, /- \*\*Review changes:\*\* `\/reckon:review --wait`/);
  assert.match(text, /- \*\*Log:\*\* `\/tmp\/log\.txt`/);
});

test("renderJobStatusReport: MARKDOWN-PROOF — every field is a list item, never a bare continuation line", () => {
  // The operator's field case: id | status | kind | summary… Phase… Elapsed… Log… Progress… all ran
  // together into one paragraph, because markdown collapses single newlines inside a paragraph and
  // the old shape indented fields as plain continuation lines. Pin the CLASS: every non-empty line
  // of the report is a heading or a list item, so no host can weld two fields together.
  const text = renderJobStatusReport({
    id: "task-msdg4qmb-3i1qzo",
    status: "running",
    kindLabel: "rescue",
    title: "Reckon Task",
    summary: "Z7 — Context filter in KB search UI (Reckon-Office product feature). Customer goal: next feat…",
    phase: "thinking",
    elapsed: "10m 19s",
    threadId: "thr-msdg4ynh-lwtpmyi2",
    logFile: "C:\\Users\\artem\\AppData\\Local\\Temp\\reckon-companion\\jobs\\task-msdg4qmb-3i1qzo.log",
    progressPreview: [
      "Iteration 31/36. Calling deepseek-v4-pro, thinking high. Reasoning…",
      "Existing-equivalent check: none found."
    ]
  });
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    assert.match(line, /^(?:#|\s*- )/, `field line must be a heading or list item, got: "${line}"`);
  }
  // The Windows log path survives inside a code span (backslashes intact, copyable).
  assert.match(text, /- \*\*Log:\*\* `C:\\Users\\artem[^`]+\.log`/);
  // Progress lines are nested list items under the Progress field.
  assert.match(text, /- \*\*Progress:\*\*\n    - Iteration 31\/36/);
  // v3.175.0 (R5, a deliberate change of this pin): the `Cancel:` field is gone from the text status — a naive
  // watcher read it as an instruction; the id is on the headline and the command is in the README.
  assert.doesNotMatch(text, /reckon:cancel/);
});

// v3.175.0 (field, project A — R5/R9): the text status names the methodology beside the phase and carries
// no cancel line.
test("renderJobStatusReport: names the methodology and has no cancel line (v3.175.0)", () => {
  const text = renderJobStatusReport({
    id: "task-1",
    status: "running",
    kindLabel: "rescue",
    title: "Reckon Task",
    phase: "thinking",
    method: "auto→tdd",
    elapsed: "10s"
  });
  assert.match(text, /^  - \*\*Methodology:\*\* auto→tdd$/m);
  assert.doesNotMatch(text, /Cancel:|reckon:cancel/);
  const none = renderJobStatusReport({ id: "task-2", status: "running", kindLabel: "rescue", title: "T", phase: "thinking" });
  assert.doesNotMatch(none, /Methodology/, "a record without a method prints no field");
});

test("renderStoredJobResult: appends thread/resume hint when available", () => {
  const out = renderStoredJobResult(
    { id: "task-1", status: "completed", title: "Task" },
    {
      threadId: "thr-1",
      result: { rawOutput: "All done." }
    }
  );
  assert.match(out, /All done\./);
  // Markdown-proof shape (operator UX reformat): bullets with code spans, never bare adjacent lines.
  assert.match(out, /- \*\*Thread:\*\* `thr-1`/);
  assert.match(out, /- \*\*Resume:\*\* `\/reckon:rescue --resume`/);
});

test("renderStoredJobResult: falls back to stored renderable", () => {
  const out = renderStoredJobResult(
    { id: "task-1", status: "completed", title: "Task" },
    { rendered: "stored rendered output\n" }
  );
  assert.match(out, /stored rendered output/);
});

test("renderCancelReport: lists job metadata", () => {
  const text = renderCancelReport({
    id: "task-3",
    title: "Reckon Task",
    summary: "experimental fix"
  });
  assert.match(text, /Cancelled task-3/);
  assert.match(text, /- Title: Reckon Task/);
  assert.match(text, /\/reckon:status/);
});
