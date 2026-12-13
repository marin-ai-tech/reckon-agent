// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.178.0 (agent-event-stream, part B): the tool card in the agent loop. Every case drives a REAL runAgent with a
// mocked model and collects the RAW progress objects: the typed events ride the lines the loop already logs, and
// neither the log text nor the model-visible tool messages change by one byte.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { resolveWorkspaceRoot } from "../scripts/lib/workspace.mjs";

import { runAgent } from "../scripts/lib/agent.mjs";
import { appendSteering } from "../scripts/lib/inbox.mjs";
import { resolveProtectedPatterns, resolveProtectedPatternsDetailed } from "../scripts/lib/protected-paths.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace, validateAgainstSchema } from "./helpers.mjs";

const SCHEMA = JSON.parse(
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "schemas", "agent-event.schema.json"), "utf8")
);

/** turns: array of turns, each an array of { name, args, id? }; after the last turn the model calls finish. */
async function drive(cwd, { brief = "Do the task.", turns, jobId = "esa-b", env = {}, onTurn = null, write = true, maxIterations = 12 }) {
  const bodies = [];
  const progress = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    const turn = turns[index] ?? [{ name: "finish", args: { summary: "Done." } }];
    if (onTurn) onTurn(index, turn);
    const tool_calls = turn.map((c, i) => ({
      index: i,
      ...(c.id === null ? {} : { id: c.id ?? `m${index}-${i}` }),
      type: "function",
      function: { name: c.name, arguments: typeof c.args === "string" ? c.args : JSON.stringify(c.args) }
    }));
    return buildSseResponse([{ choices: [{ delta: { tool_calls }, finish_reason: "tool_calls" }] }]);
  });
  try {
    const runEnv = { ...process.env, RECKON_PROTECT_PATHS: "", ...env };
    const detailed = resolveProtectedPatternsDetailed({ env: runEnv, taskText: brief });
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId,
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: brief }
      ],
      model: "deepseek-v4-pro",
      write,
      maxIterations,
      env: runEnv,
      protectedPaths: resolveProtectedPatterns({ env: runEnv, taskText: brief }),
      protectedSources: detailed.sources,
      onProgress: (p) => progress.push(p)
    });
    return { result, bodies, progress };
  } finally {
    mock.restore?.();
  }
}

const events = (progress) => progress.filter((p) => p && typeof p === "object" && p.event).map((p) => p.event);
const ofType = (progress, type) => events(progress).filter((e) => e.type === type);

test("plan status-only transitions reach the real loop's typed stream without repeating its text block", async () => {
  await withTempWorkspace(async cwd => {
    const { progress } = await drive(cwd, { write: false, turns: [
      [{ name: "update_plan", args: { steps: [{ description: "Inspect", status: "in_progress" }] } }],
      [{ name: "update_plan", args: { steps: [{ description: "Inspect", status: "completed" }] } }]
    ] });
    assert.deepEqual(ofType(progress, "plan.updated"), [
      { type: "plan.updated", steps: [{ text: "Inspect", status: "in_progress" }] },
      { type: "plan.updated", steps: [{ text: "Inspect", status: "completed" }] }
    ]);
    assert.equal(progress.filter(p => p?.logTitle === "Task plan (the model's own checklist)").length, 1);
    const completed = progress.find(p => p?.event?.type === "plan.updated" && p.event.steps[0].status === "completed");
    assert.equal(completed.message, ""); assert.equal(completed.logTitle, undefined);
    assertSchemaValid(progress);
  });
  await withTempWorkspace(async parent=>{
    const git=cwd=>{const r=spawnSync('git',['init','--initial-branch=main'],{cwd,encoding:'utf8',windowsHide:true});assert.equal(r.status,0,r.stderr);};
    git(parent);const nested=path.join(parent,'nested');fs.mkdirSync(nested);
    const roots=[];
    await drive(nested,{write:false,turns:[[{name:'update_plan',args:{steps:[{description:'Inspect',status:'in_progress'}]}}],[{name:'update_plan',args:{steps:[{description:'Inspect',status:'completed'}]}}]],onTurn:index=>{
      if(index===0)git(nested);
      roots.push(path.resolve(resolveWorkspaceRoot(nested)));
    }});
    assert.ok(roots.length>0,'the real loop reached the mocked provider');
    assert.ok(roots.every(root=>root===path.resolve(parent)),'actual agent state keeps its execution root');
    assert.equal(path.resolve(resolveWorkspaceRoot(nested)),path.resolve(nested),'the agent scope is released');
  });
});

// v3.187.0 (chat-polish, IDE-4): `question` and `question.answered` gained an additive opaque `question_id` (and
// `question.answered` the canonical `answer`). The pre-v3.187.0 shape assertions below still compare EVERY legacy
// field exactly - on the event with only the new fields split off - and the new fields are asserted explicitly.
const QUESTION_ID = /^q-[0-9a-f]{12}$/;
function splitQuestion(ev) {
  assert.ok(ev && typeof ev === "object", "a question event");
  const { question_id, answer, ...legacy } = ev;
  assert.match(String(question_id), QUESTION_ID, `${ev.type} carries an opaque question_id`);
  return { questionId: question_id, answer, hasAnswer: Object.hasOwn(ev, "answer"), legacy };
}
function legacyQuestion(ev) {
  const s = splitQuestion(ev);
  assert.equal(s.hasAnswer, false, "a question event carries no answer");
  return s.legacy;
}
const resultFor = (progress, name) => ofType(progress, "tool.result").filter((e) => e.name === name);

/** The tool message the model received for call id `id` (read from the request bodies). */
function toolMessage(bodies, id) {
  for (const b of bodies) {
    let parsed;
    try { parsed = JSON.parse(b); } catch { continue; }
    for (const m of parsed.messages ?? []) {
      if (m.role === "tool" && m.tool_call_id === id) return m.content;
    }
  }
  return null;
}

function assertSchemaValid(progress) {
  let seq = 0;
  for (const ev of events(progress)) {
    seq += 1;
    const errors = validateAgainstSchema(SCHEMA, { v: 1, seq, at: new Date().toISOString(), job: "esa-b", ...ev });
    assert.deepEqual(errors, [], `${ev.type}: ${JSON.stringify(ev)}`);
  }
}

const OK_CMD = `node -e "process.stdout.write('a\\nb\\nc')"`;

test("(1) one run_command exiting 0: tool.call in_progress (execute, title with U+2026, no locations), then tool.result completed", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress, bodies } = await drive(cwd, { turns: [[{ name: "run_command", args: { command: OK_CMD }, id: "k1" }]] });
    const evs = events(progress).filter((e) => e.call_id === "k1");
    assert.equal(evs.length, 2);
    const [call, res] = evs;
    assert.equal(call.type, "tool.call");
    assert.equal(call.kind, "execute");
    assert.equal(call.title, `Command node in \u2026\\${path.basename(cwd)}`);
    assert.equal(call.status, "in_progress");
    assert.deepEqual(call.locations, []);
    assert.deepEqual(call.args, { command: OK_CMD });
    assert.equal(res.type, "tool.result");
    assert.equal(res.status, "completed");
    assert.equal(res.exit_code, 0);
    assert.equal(res.rejected_reason, undefined);
    const full = JSON.stringify(JSON.parse(toolMessage(bodies, "k1")), null, 2);
    assert.equal(res.lines, full.split(/\r?\n/).length);
    assert.equal(typeof res.tail, "string");
    assert.ok(Number.isInteger(res.duration_ms) && res.duration_ms >= 0);
    // the call line comes before the result line in the raw stream
    const iCall = progress.findIndex((p) => p?.event === call);
    const iRes = progress.findIndex((p) => p?.event === res);
    assert.ok(iCall >= 0 && iCall < iRes);
    assertSchemaValid(progress);
  });
});

test("(2) two calls in one turn: the second is announced pending (typed-only) before the first call's log line; its own line carries tool.update", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "a.txt"), "alpha\n");
    const { progress } = await drive(cwd, {
      turns: [[
        { name: "read_file", args: { path: "a.txt" }, id: "p1" },
        { name: "run_command", args: { command: OK_CMD }, id: "p2" }
      ]]
    });
    const iPending = progress.findIndex((p) => p?.event?.type === "tool.call" && p.event.call_id === "p2");
    const iFirstLine = progress.findIndex((p) => p?.message === "Tool call: read_file");
    assert.ok(iPending >= 0 && iPending < iFirstLine, "pending announced before the first call's log line");
    const pending = progress[iPending];
    assert.equal(pending.message, "");
    assert.equal(pending.logTitle, undefined);
    assert.equal(pending.event.status, "pending");
    assert.equal(progress[iFirstLine].event.type, "tool.call");
    assert.equal(progress[iFirstLine].event.call_id, "p1");
    assert.equal(progress[iFirstLine].event.status, "in_progress");
    const second = progress.find((p) => p?.message === "Tool call: run_command");
    assert.deepEqual(second.event, { type: "tool.update", call_id: "p2", status: "in_progress" });
    assert.deepEqual(ofType(progress, "tool.result").map((e) => e.call_id), ["p1", "p2"]);
    // exactly one tool.call per card
    assert.equal(ofType(progress, "tool.call").filter((e) => e.call_id === "p2").length, 1);
    assertSchemaValid(progress);
  });
});

test("(3) a command that exits non-zero is failed with exit_code, never rejected", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress } = await drive(cwd, { turns: [[{ name: "run_command", args: { command: `node -e "process.exit(3)"` }, id: "f1" }]] });
    const [res] = resultFor(progress, "run_command");
    assert.equal(res.status, "failed");
    assert.equal(res.exit_code, 3);
    assert.equal("rejected_reason" in res, false);
    assertSchemaValid(progress);
  });
});

test("(4) a write to a protected path is rejected protected-path, emits no file.edit, and the model sees only { error }", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress, bodies } = await drive(cwd, {
      brief: "Do not edit paths.ts.",
      turns: [[{ name: "write_file", args: { path: "paths.ts", content: "x\n" }, id: "w1" }]]
    });
    const [res] = resultFor(progress, "write_file");
    assert.equal(res.status, "rejected");
    assert.equal(res.rejected_reason, "protected-path");
    assert.equal(ofType(progress, "file.edit").length, 0);
    assert.equal(fs.existsSync(path.join(cwd, "paths.ts")), false);
    const content = toolMessage(bodies, "w1");
    const parsed = JSON.parse(content);
    assert.deepEqual(Object.keys(parsed), ["error"]);
    // v3.177.0 text, byte for byte (markRefusal keeps the code in a WeakMap: no key reaches the model)
    assert.equal(
      content,
      JSON.stringify({
        error:
          'Refusing to edit "paths.ts": the brief: \u00abDo not edit paths.ts.\u00bb marks it OFF-LIMITS (a judging probe / oracle / gate file). ' +
          "Editing the file that judges your work is not allowed \u2014 solve the task WITHOUT touching it. If you believe it genuinely must change, " +
          "explain that in your finish summary instead of editing it."
      })
    );
    assertSchemaValid(progress);
  });
});

test("(5) a path the brief forbids AND targets is rejected contested-path", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress, bodies } = await drive(cwd, {
      brief: "Update publish.ts to add a digest check. Do not edit publish.ts.",
      turns: [[{ name: "write_file", args: { path: "publish.ts", content: "x\n" }, id: "c1" }]]
    });
    const [res] = resultFor(progress, "write_file");
    assert.equal(res.status, "rejected");
    assert.equal(res.rejected_reason, "contested-path");
    assert.equal(ofType(progress, "file.edit").length, 0);
    assert.deepEqual(Object.keys(JSON.parse(toolMessage(bodies, "c1"))), ["error"]);
    assertSchemaValid(progress);
  });
});

test("(6) a blocked command is rejected blocked-command with no exit_code", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress, bodies } = await drive(cwd, { turns: [[{ name: "run_command", args: { command: "rm -rf build" }, id: "b1" }]] });
    const [res] = resultFor(progress, "run_command");
    assert.equal(res.status, "rejected");
    assert.equal(res.rejected_reason, "blocked-command");
    assert.equal("exit_code" in res, false);
    assert.deepEqual(Object.keys(JSON.parse(toolMessage(bodies, "b1"))), ["error"]);
    assertSchemaValid(progress);
  });
});

test("(7) write_file new -> file.edit create; over an existing file -> edit; delete_file -> delete (each after a completed result)", async () => {
  await withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "old.txt"), "old\n");
    fs.writeFileSync(path.join(cwd, "gone.txt"), "bye\n");
    const { progress } = await drive(cwd, {
      turns: [
        [{ name: "write_file", args: { path: "src/new.txt", content: "new\n" }, id: "e1" }],
        [{ name: "write_file", args: { path: "src/old.txt", content: "newer\n" }, id: "e2" }],
        [{ name: "delete_file", args: { path: "gone.txt" }, id: "e3" }]
      ]
    });
    assert.deepEqual(ofType(progress, "file.edit"), [
      { type: "file.edit", path: "src/new.txt", op: "create", call_id: "e1", old_text: null, new_text: "new\n" },
      { type: "file.edit", path: "src/old.txt", op: "edit", call_id: "e2", old_text: "old\n", new_text: "newer\n" },
      { type: "file.edit", path: "gone.txt", op: "delete", call_id: "e3", old_text: "bye\n", new_text: null }
    ]);
    const edits=ofType(progress,"file.edit").map((value,index)=>({v:1,seq:index+1,job:"recorded",at:"2026-10-23T00:00:00Z",...value}));
    for (const id of ["e1", "e2", "e3"]) {
      const iRes = progress.findIndex((p) => p?.event?.type === "tool.result" && p.event.call_id === id);
      assert.equal(progress[iRes].event.status, "completed");
      const next = progress[iRes + 1];
      assert.equal(next.message, "");
      assert.equal(next.event.type, "file.edit");
    }
    const create = ofType(progress, "tool.call").find((e) => e.call_id === "e1");
    assert.deepEqual(create.locations, [{ path: "src/new.txt" }]);
    assert.equal(create.title, "Create src/new.txt");
    assertSchemaValid(progress);
  });
});

test("edit evidence follows actual edit, range, symbol and multi-file patch tools with their originating IDs", async () => {
  await withTempWorkspace(async cwd => {
    const before = "function value() {\n  return 1;\n}\n";
    fs.writeFileSync(path.join(cwd, "a.js"), before);
    fs.writeFileSync(path.join(cwd, "gone.txt"), "bye\n");
    const patch = "diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+created\ndiff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n";
    const { progress } = await drive(cwd, { env: { HOME: cwd, USERPROFILE: cwd, RECKON_CODEGRAPH_MCP: "" }, turns: [
      [{ name: "edit_file", id: "edit", args: { path: "a.js", old_string: "return 1", new_string: "return 2" } }],
      [{ name: "edit_range", id: "range", args: { path: "a.js", start_line: 2, end_line: 2, expect_first_line: "return 2", new_string: "  return 3;" } }],
      [{ name: "edit_in_symbol", id: "symbol", args: { file: "a.js", symbol: "value", old_string: "return 3", new_string: "return 4" } }],
      [{ name: "apply_patch", id: "patch", args: { patch } }]
    ] });
    const edits = ofType(progress, "file.edit");
    assert.equal(resultFor(progress, "edit_in_symbol")[0]?.status, "completed", resultFor(progress, "edit_in_symbol")[0]?.summary);
    assert.deepEqual(edits, [
      { type: "file.edit", path: "a.js", op: "edit", call_id: "edit", old_text: before, new_text: before.replace("return 1", "return 2") },
      { type: "file.edit", path: "a.js", op: "edit", call_id: "range", old_text: before.replace("return 1", "return 2"), new_text: before.replace("return 1", "return 3") },
      { type: "file.edit", path: "a.js", op: "edit", call_id: "symbol", old_text: before.replace("return 1", "return 3"), new_text: before.replace("return 1", "return 4") },
      { type: "file.edit", path: "new.txt", op: "create", call_id: "patch", old_text: null, new_text: fs.readFileSync(path.join(cwd, "new.txt"), "utf8") },
      { type: "file.edit", path: "gone.txt", op: "delete", call_id: "patch", old_text: "bye\n", new_text: null }
    ]);
    assert.equal(fs.readFileSync(path.join(cwd, "a.js"), "utf8"), before.replace("return 1", "return 4"));
    assert.equal(fs.readFileSync(path.join(cwd, "new.txt"), "utf8").replaceAll("\r\n", "\n"), "created\n");
    assert.equal(fs.existsSync(path.join(cwd, "gone.txt")), false);
    assertSchemaValid(progress);
  });
});

test("edit snapshots include the actual formatter result rather than the proposed content", async () => {
  await withTempWorkspace(async cwd => {
    const bin = path.join(cwd, "node_modules", ".bin"); fs.mkdirSync(bin, { recursive: true });
    const formatter = path.join(cwd, "formatter.cjs");
    fs.writeFileSync(formatter, "const fs=require('fs');fs.writeFileSync(process.argv[2], 'formatted\\n');\n");
    const executable = path.join(bin, process.platform === "win32" ? "prettier.cmd" : "prettier");
    fs.writeFileSync(executable, process.platform === "win32" ? `@echo off\r\n"${process.execPath}" "${formatter}" %2\r\n` : `#!/bin/sh\n"${process.execPath}" "${formatter}" "$2"\n`, { mode: 0o755 });
    const { progress } = await drive(cwd, { env: { RECKON_FORMAT: "1" }, turns: [[{ name: "write_file", id: "format", args: { path: "a.js", content: "unformatted\n" } }]] });
    assert.deepEqual(ofType(progress, "file.edit"), [{ type: "file.edit", path: "a.js", op: "create", call_id: "format", old_text: null, new_text: "formatted\n" }]);
    assert.equal(fs.readFileSync(path.join(cwd, "a.js"), "utf8"), "formatted\n");
  });
});

test("rename-only patches retain both actual sides and cannot bypass a protected path", async () => {
  const patch = "diff --git a/from.txt b/to.txt\nsimilarity index 100%\nrename from from.txt\nrename to to.txt\n";
  for (const protectedPath of ["from.txt", "to.txt", ""]) await withTempWorkspace(async cwd => {
    fs.writeFileSync(path.join(cwd, "from.txt"), "original\n");
    const { progress } = await drive(cwd, { env: { RECKON_PROTECT_PATHS: protectedPath }, turns: [[{ name: "apply_patch", id: "rename", args: { patch } }]] });
    const result = resultFor(progress, "apply_patch")[0];
    if (protectedPath) {
      assert.equal(result.status, "rejected", result.summary);
      assert.equal(result.rejected_reason, "protected-path");
      assert.deepEqual(ofType(progress, "file.edit"), []);
      assert.equal(fs.readFileSync(path.join(cwd, "from.txt"), "utf8"), "original\n");
      assert.equal(fs.existsSync(path.join(cwd, "to.txt")), false);
    } else {
      assert.equal(result.status, "completed", result.summary);
      assert.deepEqual(ofType(progress, "file.edit"), [
        { type: "file.edit", path: "from.txt", op: "delete", call_id: "rename", old_text: "original\n", new_text: null },
        { type: "file.edit", path: "to.txt", op: "create", call_id: "rename", old_text: null, new_text: fs.readFileSync(path.join(cwd, "to.txt"), "utf8") }
      ]);
      assert.equal(fs.existsSync(path.join(cwd, "from.txt")), false);
      assert.equal(fs.readFileSync(path.join(cwd, "to.txt"), "utf8").replaceAll("\r\n", "\n"), "original\n");
    }
  });
});

test("a tool dispatched by the final verification pass retains its own edit evidence and namespaced call ID", async () => {
  await withTempWorkspace(async cwd => {
    const { progress } = await drive(cwd, { maxIterations: 1, turns: [
      [{ name: "write_file", id: "same", args: { path: "a.txt", content: "first\n" } }],
      [{ name: "write_file", id: "same", args: { path: "a.txt", content: "final\n" } }]
    ] });
    assert.deepEqual(ofType(progress, "file.edit"), [
      { type: "file.edit", path: "a.txt", op: "create", call_id: "same", old_text: null, new_text: "first\n" },
      { type: "file.edit", path: "a.txt", op: "edit", call_id: "verify:same", old_text: "first\n", new_text: "final\n" }
    ]);
    const result = ofType(progress, "tool.result").find(e => e.call_id === "verify:same");
    assert.equal(result?.status, "completed");
    assert.equal(fs.readFileSync(path.join(cwd, "a.txt"), "utf8"), "final\n");
    assertSchemaValid(progress);
  });
});

test("(8) a path outside the workspace never appears in locations", async () => {
  await withTempWorkspace(async (cwd) => {
    const outside = path.resolve(cwd, "..", "outside-secret.txt");
    const { progress } = await drive(cwd, {
      turns: [[
        { name: "read_file", args: { path: "../outside-secret.txt" }, id: "o1" },
        { name: "read_file", args: { path: outside }, id: "o2" }
      ]]
    });
    const calls = ofType(progress, "tool.call");
    assert.equal(calls.length, 2);
    for (const c of calls) assert.deepEqual(c.locations, []);
    assertSchemaValid(progress);
  });
});

test("(9) the text log is unchanged: the message list is the v3.177.0 one, typed-only objects carry no text and no log block", async () => {
  await withTempWorkspace(async (cwd) => {
    const args = { path: "note.txt", content: "hello\n" };
    const { progress, bodies } = await drive(cwd, { turns: [[{ name: "write_file", args, id: "t1" }]] });
    const texts = progress.map((p) => (typeof p === "string" ? p : p?.message ?? ""));
    const toolLines = texts.filter((m) => /^Tool (call|result): /.test(m));
    assert.deepEqual(toolLines, ["Tool call: write_file", "Tool result: write_file"]);
    assert.ok(texts.includes("finish() called."));
    for (const p of progress) {
      if (p && typeof p === "object" && p.message === "") {
        assert.ok(p.event, "an empty message is a typed-only event");
        assert.equal(p.logTitle, undefined);
        assert.equal(p.logBody, undefined);
        assert.equal(p.phase, undefined);
      }
    }
    // the logged blocks hold exactly what v3.177.0 logged
    const call = progress.find((p) => p?.message === "Tool call: write_file");
    assert.equal(call.phase, "investigating");
    assert.equal(call.logTitle, "Tool call write_file");
    assert.equal(call.logBody, JSON.stringify(args));
    const res = progress.find((p) => p?.message === "Tool result: write_file");
    assert.equal(res.phase, null);
    assert.equal(res.logTitle, "Tool result write_file");
    const modelSaw = JSON.parse(toolMessage(bodies, "t1"));
    assert.equal(res.logBody, JSON.stringify(modelSaw, null, 2).slice(0, 2000));
    assert.equal(res.event.summary, res.logBody);
  });
});

test("(9b) negative: finish() and report_existing_check produce no tool events and are never announced pending", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress } = await drive(cwd, {
      turns: [[
        { name: "read_file", args: { path: "missing.txt" }, id: "r1" },
        { name: "report_existing_check", args: { verdict: "none" }, id: "r2" },
        { name: "finish", args: { summary: "Done." }, id: "r3" }
      ]]
    });
    const ids = events(progress).filter((e) => e.call_id).map((e) => e.call_id);
    assert.ok(ids.includes("r1"));
    assert.equal(ids.includes("r2"), false);
    assert.equal(ids.includes("r3"), false);
    assert.equal(ofType(progress, "tool.call").length, 1);
    assert.equal(ofType(progress, "tool.update").length, 0);
  });
});

test("(9c) call.id missing in the mock: a stable call-<iteration>-<index> id ties the call to its result", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress } = await drive(cwd, { turns: [[{ name: "list_directory", args: { path: "." }, id: null }]] });
    const [call] = ofType(progress, "tool.call");
    const [res] = ofType(progress, "tool.result");
    assert.match(call.call_id, /^call-\d+-0$/);
    assert.equal(res.call_id, call.call_id);
    assertSchemaValid(progress);
  });
});

test("(10) ask_user_question answered by a steer emits question.answered", async () => {
  await withTempWorkspace(async (cwd) => {
    const jobId = "esa-b-ask";
    const { progress } = await drive(cwd, {
      jobId,
      turns: [[{ name: "ask_user_question", args: { question: "Which port?" }, id: "q1" }]],
      onTurn: (index) => {
        if (index === 0) setTimeout(() => appendSteering(cwd, jobId, "Use 8080."), 300);
      }
    });
    const answered = ofType(progress, "question.answered");
    assert.equal(answered.length, 1, "exactly one question.answered");
    const asked = ofType(progress, "question");
    assert.equal(asked.length, 1, "exactly one question");
    const askedQ = splitQuestion(asked[0]);
    const a = splitQuestion(answered[0]);
    assert.deepEqual([a.legacy], [{ type: "question.answered", question: "Which port?" }]);
    assert.equal(a.questionId, askedQ.questionId, "the answer correlates to its question by the opaque id");
    assert.equal(a.answer, "Use 8080.", "the canonical answer the operator steered");
    assert.equal(askedQ.hasAnswer, false);
    const iAnswered = progress.findIndex((p) => p?.event?.type === "question.answered");
    const iResult = progress.findIndex((p) => p?.event?.type === "tool.result" && p.event.call_id === "q1");
    assert.ok(iAnswered >= 0 && iAnswered < iResult);
    assert.equal(progress[iResult].event.status, "completed");
    assertSchemaValid(progress);
  });
});

test("(11) a read-only run refuses a write as read-only; every collected event validates against the schema", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress, bodies } = await drive(cwd, {
      write: false,
      turns: [[{ name: "write_file", args: { path: "x.txt", content: "x" }, id: "ro1" }]]
    });
    const [res] = resultFor(progress, "write_file");
    assert.equal(res.status, "rejected");
    assert.equal(res.rejected_reason, "read-only");
    assert.deepEqual(JSON.parse(toolMessage(bodies, "ro1")), { error: "Workspace is read-only. Pass --write to enable writes." });
    assertSchemaValid(progress);
  });
});

// v3.178.0 follow-up (idea-event-ui): the engine emitted NO `message` event at all — the classifier knew «Reasoning summary» and
// «Assistant message» block titles that nothing printed. A view needs the thought, the narrative and the closing answer.
async function driveWithContent(cwd, { turns }) {
  const progress = [];
  const mock = installFetchMock((url, init, index) => {
    const turn = turns[index] ?? { calls: [{ name: "finish", args: { summary: "Done." } }] };
    const delta = {
      ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
      ...(turn.content ? { content: turn.content } : {}),
      tool_calls: turn.calls.map((c, i) => ({ index: i, id: `m${index}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }))
    };
    return buildSseResponse([{ choices: [{ delta, finish_reason: "tool_calls" }] }]);
  });
  try {
    await runAgent({
      workspaceRoot: cwd,
      jobId: "msg-events",
      initialMessages: [{ role: "system", content: "s" }, { role: "user", content: "Do the task." }],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 8,
      env: { ...process.env, RECKON_PROTECT_PATHS: "", RECKON_LOG_REASONING: "full" },
      onProgress: (p) => progress.push(p)
    });
  } finally {
    mock.restore?.();
  }
  return progress;
}

test("message events: a thought, the turn's narrative and the finish summary are typed, in order, and validate", async () => {
  await withTempWorkspace(async (cwd) => {
    const progress = await driveWithContent(cwd, {
      turns: [
        { reasoning: "I should read the readme first.", content: "Reading the readme.", calls: [{ name: "read_file", args: { path: "README.md" } }] },
        { calls: [{ name: "finish", args: { summary: "All done: nothing to change." } }] }
      ]
    });
    const msgs = events(progress).filter((e) => e.type === "message");
    assert.deepEqual(msgs.map((m) => m.kind), ["thought", "answer", "answer"], JSON.stringify(msgs));
    assert.match(msgs[0].text, /read the readme first/);
    assert.equal(msgs[1].text, "Reading the readme.");
    assert.equal(msgs[2].text, "All done: nothing to change.");
    msgs.forEach((m, i) => assert.deepEqual(validateAgainstSchema(SCHEMA, { v: 1, seq: i + 1, at: "2026-10-19T00:00:00Z", job: "j", ...m }), []));
    // typed-only: nothing of these reaches the text log as a separate line
    assert.equal(progress.filter((p) => p?.event?.type === "message" && String(p.message ?? "") !== "" && p.event.kind === "answer").length, 0);
  });
});

test("message events: a secret in the model's text is redacted before it becomes an event", async () => {
  await withTempWorkspace(async (cwd) => {
    const prev = process.env.RECKON_API_KEY;
    process.env.RECKON_API_KEY = "sk-test-secret-value-123456";
    try {
      const progress = await driveWithContent(cwd, { turns: [{ content: "The key is sk-test-secret-value-123456 ok", calls: [{ name: "finish", args: { summary: "key sk-test-secret-value-123456" } }] }] });
      const text = events(progress).filter((e) => e.type === "message").map((e) => e.text).join("\n");
      assert.doesNotMatch(text, /sk-test-secret-value-123456/);
    } finally {
      if (prev === undefined) delete process.env.RECKON_API_KEY;
      else process.env.RECKON_API_KEY = prev;
    }
  });
});

test("message events: an empty narrative emits nothing", async () => {
  await withTempWorkspace(async (cwd) => {
    const progress = await driveWithContent(cwd, { turns: [{ calls: [{ name: "finish", args: { summary: "Done." } }] }] });
    assert.deepEqual(events(progress).filter((e) => e.type === "message").map((e) => e.text), ["Done."]);
  });
});

// --- v3.186.0 (question-suggestions, D1): ask_user_question's suggested_answer reaches the typed `question` event -----
const ASK_NOW = { RECKON_ASK_TIMEOUT_MS: "0" }; // no answer is awaited: the question is emitted, then the ask times out at once
const askBlock = (progress) => progress.find((p) => p && typeof p === "object" && p.logTitle === "Question for the operator");

test("(12) ask_user_question with suggested_answer: the question event carries suggested and validates", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress } = await drive(cwd, {
      jobId: "esa-b-sugg",
      env: ASK_NOW,
      turns: [[{ name: "ask_user_question", args: { question: "Which file?", options: ["src/a.js", "src/b.js"], suggested_answer: " src/b.js " }, id: "s1" }]]
    });
    const qs = ofType(progress, "question");
    assert.deepEqual(qs.map(legacyQuestion), [{ type: "question", question: "Which file?", options: ["src/a.js", "src/b.js"], suggested: "src/b.js" }]);
    const block = askBlock(progress);
    assert.ok(block, "the readable log block is still written");
    assert.equal(block.logBody, "Which file?\n- src/a.js\n- src/b.js\nSuggested: src/b.js");
    assertSchemaValid(progress);

    const ref = "refs/heads/codex/field-stage-3-mechanics";
    const question = `Перед запуском согласованной проверки нужен commit/push исходников в origin HEAD:${ref}. Публикуете вы — подтвердите, что сделали push и каким SHA зафиксирован HEAD ветки.`;
    const skip = "Пропустить push, запустить проверку без него";
    const handoff = await drive(cwd, {
      brief: `Перед проверкой требуется commit/push исходников в origin HEAD:${ref}.`,
      jobId: "esa-b-publication-sha",
      env: ASK_NOW,
      turns: [[{ name: "ask_user_question", args: { question, options: ["Готово, укажу SHA", skip], suggested_answer: skip } }]]
    });
    assert.deepEqual(ofType(handoff.progress, "question").map(legacyQuestion),
      [{ type: "question", question, options: [] }], "the required publication handoff asks for the actual SHA as free text");
    assert.equal(askBlock(handoff.progress).logBody, question);
    assertSchemaValid(handoff.progress);

    const other = await drive(cwd, {
      brief: `Перед проверкой требуется commit/push исходников в origin HEAD:${ref}.`,
      jobId: "esa-b-other-ref",
      env: ASK_NOW,
      turns: [[{ name: "ask_user_question", args: { question: `Проверить SHA ветки ${ref}-preview?`, options: ["Да", "Нет"] } }]]
    });
    assert.deepEqual(ofType(other.progress, "question")[0].options, ["Да", "Нет"], "a shared ref prefix does not make a different branch the agreed handoff");
  });
});

test("(12) negative: with options and a suggestion that is none of them, the event has no suggested", async () => {
  await withTempWorkspace(async (cwd) => {
    const { progress } = await drive(cwd, {
      jobId: "esa-b-sugg-bad",
      env: ASK_NOW,
      turns: [[{ name: "ask_user_question", args: { question: "Which file?", options: ["src/a.js", "src/b.js"], suggested_answer: "src/c.js" }, id: "s2" }]]
    });
    const qs = ofType(progress, "question");
    assert.equal(qs.length, 1);
    const [q] = qs;
    assert.deepEqual(legacyQuestion(q), { type: "question", question: "Which file?", options: ["src/a.js", "src/b.js"] });
    assert.equal(askBlock(progress).logBody, "Which file?\n- src/a.js\n- src/b.js", "the log block is exactly the pre-v3.186.0 one");
    assertSchemaValid(progress);
  });
});

test("(12) without suggested_answer: no field; a free-text suggestion is cut at 200", async () => {
  await withTempWorkspace(async (cwd) => {
    const none = await drive(cwd, { jobId: "esa-b-sugg-none", env: ASK_NOW, turns: [[{ name: "ask_user_question", args: { question: "Which port?" }, id: "s3" }]] });
    const noneQs = ofType(none.progress, "question");
    assert.equal(noneQs.length, 1);
    const [q] = noneQs;
    assert.deepEqual(legacyQuestion(q), { type: "question", question: "Which port?", options: [] });
    assert.equal(Object.hasOwn(q, "suggested"), false);
    assertSchemaValid(none.progress);
    const long = await drive(cwd, { jobId: "esa-b-sugg-long", env: ASK_NOW, turns: [[{ name: "ask_user_question", args: { question: "Why?", suggested_answer: "y".repeat(300) }, id: "s4" }]] });
    const [ql] = ofType(long.progress, "question");
    assert.equal(ql.suggested.length, 200);
    assert.notEqual(splitQuestion(ql).questionId, q.question_id, "two questions never share an id");
    assertSchemaValid(long.progress);
  });
});
