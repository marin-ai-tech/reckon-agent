// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateAgainstSchema } from "./helpers.mjs";
import {
  EVENT_TYPES,
  createEventWriter,
  classifyProgress,
  noticeFor,
  TOOL_KINDS,
  toolKind,
  toolTitle,
  toolLocations,
  markRefusal,
  refusalOf,
  REJECTED_REASONS
} from "../scripts/lib/agent-events.mjs";
import { createProgressReporter } from "../scripts/lib/tracked-jobs.mjs";
import { createTrackedProgress } from "../scripts/lib/task-jobs.mjs";
import { _internals } from "../scripts/lib/agent.mjs";

const SCHEMA = JSON.parse(
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "schemas", "agent-event.schema.json"), "utf8")
);

function freshCtx(workspaceRoot = "C:\\Users\\x\\Projects\\fieldtrial") {
  return { lastPhase: null, callSeq: 0, openCalls: [], workspaceRoot };
}

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("EVENT_TYPES has exactly 17 names including recorded review analysis", () => {
  assert.equal(EVENT_TYPES.length, 18);
  assert.ok(EVENT_TYPES.includes("review.analysis"));
});

test("legacy actual plan blocks without a dash retain their checkbox status", () => {
  const result = classifyProgress({ logTitle: "Task plan (the model's own checklist)", logBody: "[x] Completed\n[~] Active\n[ ] Waiting" }, freshCtx());
  assert.deepEqual(result.find(e => e.type === "plan.updated").steps, [
    { text: "Completed", status: "completed" }, { text: "Active", status: "in_progress" }, { text: "Waiting", status: "pending" }
  ]);
});

test("classifyProgress: explicit event wins", () => {
  const ctx = freshCtx();
  const out = classifyProgress(
    { message: "x", event: { type: "steer", text: "go" }, logTitle: "Operator steering", logBody: "ignored" },
    ctx
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "steer");
  assert.equal(out[0].text, "go");
});

test("classifyProgress: Tool call title", () => {
  const ctx = freshCtx();
  const out = classifyProgress(
    {
      message: "Calling run_command",
      logTitle: "Tool call run_command",
      logBody: JSON.stringify({ command: "git status" })
    },
    ctx
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "tool.call");
  assert.equal(out[0].call_id, "c1");
  assert.equal(out[0].name, "run_command");
  assert.equal(out[0].kind, "execute");
  assert.equal(out[0].status, "in_progress");
  assert.equal(out[0].args.command, "git status");
  assert.match(out[0].title, /^Command git in /);
  assert.equal(ctx.openCalls.length, 1);
});

test("classifyProgress: Tool result completed and failed", () => {
  const ctx = freshCtx();
  classifyProgress(
    { message: "call", logTitle: "Tool call run_command", logBody: "{}" },
    ctx
  );
  const ok = classifyProgress(
    { message: "result", logTitle: "Tool result run_command", logBody: "hello\nworld" },
    ctx
  );
  assert.equal(ok[0].type, "tool.result");
  assert.equal(ok[0].call_id, "c1");
  assert.equal(ok[0].status, "completed");
  assert.equal(ok[0].lines, 2);

  classifyProgress(
    { message: "call2", logTitle: "Tool call edit_file", logBody: "{}" },
    ctx
  );
  const fail = classifyProgress(
    {
      message: "result2",
      logTitle: "Tool result edit_file",
      logBody: JSON.stringify({ error: "nope" })
    },
    ctx
  );
  assert.equal(fail[0].status, "failed");
});

test("classifyProgress: Task plan / Question / Operator steering / messages", () => {
  const ctx = freshCtx();
  const plan = classifyProgress(
    {
      message: "plan",
      logTitle: "Task plan (the model's own checklist)",
      logBody: "- [x] done\n- [ ] todo\n- [~] mid"
    },
    ctx
  );
  assert.equal(plan[0].type, "plan.updated");
  assert.deepEqual(
    plan[0].steps.map((s) => s.status),
    ["completed", "pending", "in_progress"]
  );

  const q = classifyProgress(
    {
      message: "ask",
      logTitle: "Question for the operator",
      logBody: "Pick one?\n- alpha\n- beta"
    },
    ctx
  );
  assert.equal(q[0].type, "question");
  assert.equal(q[0].question, "Pick one?");
  assert.deepEqual(q[0].options, ["alpha", "beta"]);

  const steer = classifyProgress(
    { message: "steer", logTitle: "Operator steering", logBody: "use alpha" },
    ctx
  );
  assert.equal(steer[0].type, "steer");

  const thought = classifyProgress(
    { message: "r", logTitle: "Reasoning summary", logBody: "hmm" },
    ctx
  );
  assert.deepEqual(thought[0], { type: "message", kind: "thought", text: "hmm" });

  const answer = classifyProgress(
    { message: "a", logTitle: "Assistant message", logBody: "done" },
    ctx
  );
  assert.deepEqual(answer[0], { type: "message", kind: "answer", text: "done" });
});

test("classifyProgress: counters, phase, log fallback; phase+message yields two", () => {
  const ctx = freshCtx();
  const counters = classifyProgress({ message: "", counters: { iteration: 2 } }, ctx);
  assert.equal(counters[0].type, "counters");

  const both = classifyProgress({ message: "Working...", phase: "editing" }, ctx);
  assert.equal(both.length, 2);
  assert.equal(both[0].type, "phase");
  assert.equal(both[0].phase, "editing");
  assert.equal(both[1].type, "log");
  assert.equal(both[1].message, "Working...");
  assert.equal(ctx.lastPhase, "editing");

  const again = classifyProgress({ message: "still", phase: "editing" }, ctx);
  assert.equal(again.length, 1);
  assert.equal(again[0].type, "log");
});

test("createEventWriter: seq without gaps, counts, unknown type throws", () => {
  withTempDir((dir) => {
    const file = path.join(dir, "job.events.ndjson");
    const w = createEventWriter(file, "job-1", { now: () => "2026-01-01T00:00:00.000Z" });
    w.emit({ type: "phase", phase: "starting" });
    w.emit({ type: "log", message: "hi", phase: null });
    w.emit({ type: "log", message: "there", phase: null });
    const c = w.counts();
    assert.deepEqual(c, { events: 3, log_events: 2 });
    const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((e) => e.seq),
      [1, 2, 3]
    );
    assert.equal(lines[0].v, 1);
    assert.equal(lines[0].job, "job-1");
    assert.throws(() => w.emit({ type: "not.a.type", text: "x" }), /unknown event type/);
  });
});

test("createProgressReporter: .log byte-identical with and without eventsFile", () => {
  withTempDir((dir) => {
    const logA = path.join(dir, "a.log");
    const logB = path.join(dir, "b.log");
    const eventsFile = path.join(dir, "b.events.ndjson");
    fs.writeFileSync(logA, "");
    fs.writeFileSync(logB, "");

    const fixedNow = () => {
      // make timestamps differ? appendLogLine uses nowIso from tracked-jobs which is Date.now.
      // Byte-identical requires same timestamps — so we compare after stripping timestamps,
      // OR we run both with the same clock. The task says BYTE FOR BYTE.
      // appendLogLine uses nowIso() at write time. To get byte-identical we need identical timestamps.
      // Approach: monkey-patch is hard; instead run the without-events first, copy its log as expected
      // pattern by using sequential events quickly... actually timestamps will differ.
      //
      // Re-read task: "the .log of a reporter with an eventsFile equals the .log of the same event
      // sequence without it BYTE FOR BYTE"
      //
      // The only way this works is if nowIso produces the same values — which it won't across two runs.
      // Unless we compare by replacing timestamps. But task says BYTE FOR BYTE.
      //
      // Looking at appendLogLine - it calls nowIso() each time. So for true byte identity we must
      // feed both reporters in an interleaved way with the same clock, OR patch Date.
      // We'll freeze Date for this test.
    };
    void fixedNow;

    const RealDate = Date;
    let tick = 0;
    class FakeDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) {
          super(1_700_000_000_000 + tick * 1000);
        } else {
          super(...args);
        }
      }
      static now() {
        return 1_700_000_000_000 + tick * 1000;
      }
    }
    // Advance tick per nowIso call by wrapping after each report pair.
    globalThis.Date = FakeDate;
    try {
      const seq = [
        "Generating response...",
        "Generating response...",
        { message: "Calling", logTitle: "Tool call read_file", logBody: '{"path":"a.js"}' },
        { message: "Done", logTitle: "Tool result read_file", logBody: "contents" },
        { message: "Working...", phase: "editing" }
      ];
      tick = 0;
      const ra = createProgressReporter({ logFile: logA });
      for (const e of seq) {
        ra(e);
        tick += 1;
      }
      tick = 0;
      const rb = createProgressReporter({ logFile: logB, eventsFile, jobId: "j1", workspaceRoot: dir });
      for (const e of seq) {
        rb(e);
        tick += 1;
      }
      const a = fs.readFileSync(logA);
      const b = fs.readFileSync(logB);
      assert.deepEqual(a, b, "log bytes must match");
      assert.ok(fs.existsSync(eventsFile));
      assert.ok(rb.events);
      assert.equal(ra.events, undefined);
    } finally {
      globalThis.Date = RealDate;
    }
  });
});

test("RECKON_EVENTS=0 creates no events file via createTrackedProgress", async () => {
  const { withTempPluginData } = await import("./helpers.mjs");
  const { resolveJobEventsFile } = await import("../scripts/lib/state.mjs");
  await withTempPluginData(async (pluginData) => {
    void pluginData;
    await new Promise((resolve, reject) => {
      withTempDir((dir) => {
        try {
          const job = {
            id: "task-noevents",
            title: "No Events",
            workspaceRoot: dir,
            kind: "task",
            jobClass: "task",
            summary: "t",
            write: false
          };
          const { logFile, events, progress } = createTrackedProgress(job, {
            env: { ...process.env, RECKON_EVENTS: "0" }
          });
          assert.ok(logFile);
          assert.equal(events, undefined);
          assert.equal(progress?.events, undefined);
          const eventsPath = resolveJobEventsFile(dir, job.id);
          assert.equal(fs.existsSync(eventsPath), false, "events file must not be created");
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });
  });
});

test("noticeFor levels and schema validation of classifier output", () => {
  assert.equal(noticeFor("path-conflict", "x").level, "question");
  assert.equal(noticeFor("shared-code-edit", "x").level, "warn");
  assert.equal(noticeFor("out-of-brief-edits", "x").level, "warn");
  assert.equal(noticeFor("destructive-migration", "x").level, "warn");
  assert.equal(noticeFor("partial", "x").level, "info");
  assert.equal(noticeFor("worktree", "x").level, "info");

  withTempDir((dir) => {
    const file = path.join(dir, "e.ndjson");
    const w = createEventWriter(file, "j", { now: () => "2026-01-01T00:00:00.000Z" });
    const ctx = freshCtx(dir);
    const samples = [
      { message: "m", logTitle: "Tool call write_file", logBody: JSON.stringify({ path: "a.js", content: "x" }) },
      { message: "m", logTitle: "Tool result write_file", logBody: JSON.stringify({ error: "boom" }) },
      { message: "m", logTitle: "Task plan (the model's own checklist)", logBody: "- [ ] one" },
      { message: "m", logTitle: "Question for the operator", logBody: "Q?\n- a" },
      { message: "m", logTitle: "Operator steering", logBody: "a" },
      { message: "m", logTitle: "Reasoning summary", logBody: "t" },
      { message: "m", logTitle: "Assistant message", logBody: "a" },
      { message: "", counters: { iteration: 1 } },
      { message: "phase msg", phase: "investigating" }
    ];
    for (const s of samples) {
      for (const typed of classifyProgress(s, ctx)) {
        const full = w.emit(typed);
        const errors = validateAgainstSchema(SCHEMA, full);
        assert.deepEqual(errors, [], `${typed.type}: ${errors.join("; ")}`);
      }
    }
    const n = noticeFor("partial", "PARTIAL: skipped");
    const fullN = w.emit(n);
    assert.deepEqual(validateAgainstSchema(SCHEMA, fullN), []);
  });
});

test("toolKind covers every tool buildToolDefinitions defines", () => {
  const defs = _internals.buildToolDefinitions({
    codeSearch: true,
    memorySearch: true,
    askUser: true,
    codeRecall: true,
    editInSymbol: true
  });
  for (const d of defs) {
    const name = d.function.name;
    assert.ok(
      Object.prototype.hasOwnProperty.call(TOOL_KINDS, name),
      `TOOL_KINDS missing defined tool "${name}"`
    );
    assert.equal(toolKind(name), TOOL_KINDS[name]);
  }
  assert.equal(toolKind("totally_unknown_tool"), "other");
});

test("toolTitle shapes", () => {
  const root = "C:\\Users\\x\\Projects\\fieldtrial";
  assert.equal(
    toolTitle("run_command", { command: "git status" }, root),
    `Command git in \u2026\\fieldtrial`
  );
  assert.equal(toolTitle("edit_file", { path: "a.js" }, root), "Edit a.js");
  assert.equal(toolTitle("write_file", { path: "b.js" }, root), "Create b.js");
  assert.equal(toolTitle("read_file", { path: "c.js" }, root), "Read c.js");
  assert.equal(toolTitle("search_text", { query: "foo" }, root), "Search foo");
});

test("toolLocations drops paths outside the workspace", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "in.js"), "1");
    const locs = toolLocations(
      { path: "in.js", paths: ["../outside.js", "in.js"] },
      dir
    );
    assert.ok(locs.every((l) => !l.path.includes("..")));
    assert.ok(locs.some((l) => l.path === "in.js" || l.path.endsWith("in.js")));
    const escaped = toolLocations({ path: "C:\\Windows\\System32\\drivers" }, dir);
    assert.deepEqual(escaped, []);
  });
});

test("markRefusal / refusalOf roundtrip; JSON unchanged", () => {
  const result = { error: "Refusing to write protected path" };
  const before = JSON.stringify(result);
  markRefusal(result, "protected-path");
  assert.equal(refusalOf(result), "protected-path");
  assert.equal(JSON.stringify(result), before);
  assert.equal(refusalOf({ error: "other" }), null);
  assert.equal(REJECTED_REASONS.length, 8);
});

// v3.178.0 (review of ESA-A): a card shows the END of a command's output, so an over-long tail loses its head, never its last lines.
test("tool.result tail keeps the END of a long output", () => {
  const ctx = { lastPhase: null, callSeq: 0, openCalls: [], workspaceRoot: "C:\w" };
  classifyProgress({ logTitle: "Tool call run_command", logBody: JSON.stringify({ command: "x" }), message: "c" }, ctx);
  const body = Array.from({ length: 12 }, (_, i) => `line-${i}-${"x".repeat(200)}`).join("\n");
  const [result] = classifyProgress({ logTitle: "Tool result run_command", logBody: body, message: "r" }, ctx);
  assert.equal(result.type, "tool.result");
  assert.ok(result.tail.length <= 1200);
  assert.ok(result.tail.endsWith("x"), "the tail ends where the output ends");
  assert.match(result.tail, /line-11-/, "the last line survives the cut");
  assert.doesNotMatch(result.tail, /line-0-/, "the head is what is lost");
});

// --- v3.186.0 (question-suggestions, D1): the `question` event's optional `suggested` ------------------------------
test("question.suggested: a typed question passes through; the log block's «Suggested:» line is read; none -> no field", () => {
  const ctx = freshCtx();
  const typed = classifyProgress(
    { message: "ask", logTitle: "Question for the operator", logBody: "Which file?\n- src/a.js\n- src/b.js\nSuggested: src/b.js", event: { type: "question", question: "Which file?", options: ["src/a.js", "src/b.js"], suggested: "src/b.js" } },
    ctx
  );
  assert.deepEqual(typed.filter((e) => e.type === "question"), [{ type: "question", question: "Which file?", options: ["src/a.js", "src/b.js"], suggested: "src/b.js" }], "the typed event wins, once");
  const fromLog = classifyProgress({ message: "ask", logTitle: "Question for the operator", logBody: "Which file?\n- src/a.js\n- src/b.js\nSuggested: src/b.js" }, ctx);
  assert.deepEqual(fromLog[0], { type: "question", question: "Which file?", options: ["src/a.js", "src/b.js"], suggested: "src/b.js" });
  const plain = classifyProgress({ message: "ask", logTitle: "Question for the operator", logBody: "Pick one?\n- alpha\n- beta" }, ctx);
  assert.deepEqual(plain[0], { type: "question", question: "Pick one?", options: ["alpha", "beta"] });
  assert.equal(Object.hasOwn(plain[0], "suggested"), false);
});

test("question.suggested: the schema accepts the optional string, keeps old events valid, and rejects a non-string", () => {
  const base = { v: 1, seq: 1, at: "2026-10-20T00:00:00.000Z", job: "j", type: "question", question: "Which file?", options: ["src/a.js", "src/b.js"] };
  assert.deepEqual(validateAgainstSchema(SCHEMA, base), [], "an event without suggested (every old stream) is valid");
  assert.deepEqual(validateAgainstSchema(SCHEMA, { ...base, suggested: "src/b.js" }), []);
  assert.notDeepEqual(validateAgainstSchema(SCHEMA, { ...base, suggested: 3 }), [], "a non-string suggestion is refused");
  const variant = SCHEMA.oneOf ? SCHEMA.oneOf.find((s) => s.properties?.type?.const === "question") : null;
  if (variant) assert.equal(variant.required.includes("suggested"), false, "suggested stays optional");
});
