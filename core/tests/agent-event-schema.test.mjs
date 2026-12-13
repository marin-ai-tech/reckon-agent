// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateAgainstSchema } from "./helpers.mjs";

const SCHEMA_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "schemas", "agent-event.schema.json");
const schema = JSON.parse(fs.readFileSync(SCHEMA_PATH, "utf8"));

const COMMON = { v: 1, seq: 1, at: "2026-10-19T00:00:00.000Z", job: "job-test" };

const VALID_BY_TYPE = {
  "run.started": {
    ...COMMON,
    type: "run.started",
    title: "Reckon Task",
    kind: "task",
    write: true,
    model: "test-model",
    effort: "high",
    method: "default",
    gate: ["unit"],
    budget: { max_iterations: 10 }
  },
  phase: { ...COMMON, type: "phase", phase: "editing", label: "Editing" },
  "plan.updated": {
    ...COMMON,
    type: "plan.updated",
    steps: [
      { text: "read", status: "completed" },
      { text: "edit", status: "in_progress" },
      { text: "test", status: "pending" }
    ]
  },
  "tool.call": {
    ...COMMON,
    type: "tool.call",
    call_id: "c1",
    name: "run_command",
    kind: "execute",
    title: "Command git in \u2026\\fieldtrial",
    args: { command: "git status" },
    locations: [],
    status: "in_progress"
  },
  "tool.update": { ...COMMON, type: "tool.update", call_id: "c1", status: "in_progress" },
  "tool.result": {
    ...COMMON,
    type: "tool.result",
    call_id: "c1",
    name: "run_command",
    status: "completed",
    summary: "ok",
    tail: "ok",
    lines: 1,
    exit_code: 0,
    duration_ms: 12
  },
  "file.edit": { ...COMMON, type: "file.edit", path: "a.js", op: "create" },
  message: { ...COMMON, type: "message", kind: "thought", text: "thinking" },
  "gate.step": { ...COMMON, type: "gate.step", step: "unit", status: "passed", loop: 0, duration_ms: 100 },
  question: { ...COMMON, type: "question", question: "Which?", options: ["a", "b"] },
  "question.answered": { ...COMMON, type: "question.answered", question: "Which?" },
  steer: { ...COMMON, type: "steer", text: "do the a option" },
  notice: {
    ...COMMON,
    type: "notice",
    level: "question",
    code: "path-conflict",
    text: "? contested path"
  },
  counters: { ...COMMON, type: "counters", counters: { iteration: 1, edits: 0 } },
  "run.finished": {
    ...COMMON,
    type: "run.finished",
    status: "completed",
    exit_status: 0,
    stop_reason: "finished",
    verdict: { done: true, reasons: [] },
    summary: "done",
    coverage: { events: 10, log_events: 2 },
    report: "Report text"
  },
  log: { ...COMMON, type: "log", message: "hello", phase: "editing" }
};

test("schema: one valid event of every type passes", () => {
  const types = Object.keys(VALID_BY_TYPE);
  assert.equal(types.length, 16);
  for (const type of types) {
    const errors = validateAgainstSchema(schema, VALID_BY_TYPE[type]);
    assert.deepEqual(errors, [], `${type} should be valid: ${errors.join("; ")}`);
  }
});

test("schema: missing required field is rejected", () => {
  const bad = { ...VALID_BY_TYPE.message };
  delete bad.text;
  const errors = validateAgainstSchema(schema, bad);
  assert.ok(errors.length > 0, "expected errors for missing text");
});

test("schema: extra field is rejected", () => {
  const bad = { ...VALID_BY_TYPE.phase, extra: true };
  const errors = validateAgainstSchema(schema, bad);
  assert.ok(errors.length > 0, "expected errors for additional property");
});

test("schema: wrong type is rejected", () => {
  const bad = { ...VALID_BY_TYPE["tool.result"], lines: "many" };
  const errors = validateAgainstSchema(schema, bad);
  assert.ok(errors.length > 0, "expected errors for wrong type");
  const malformedTerminal = { ...VALID_BY_TYPE["run.finished"], terminal: { v: 1, cause: "completed", done: "yes", exitCode: 0, helpTopic: "troubleshooting", truncated: false } };
  assert.ok(validateAgainstSchema(schema, malformedTerminal).length > 0, "a malformed typed terminal receipt is rejected");
});

test("schema: bad enum value is rejected", () => {
  const bad = { ...VALID_BY_TYPE.message, kind: "delta" };
  const errors = validateAgainstSchema(schema, bad);
  assert.ok(errors.length > 0, "expected errors for bad enum");
});
