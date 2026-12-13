// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  appendMessages,
  createThread,
  deleteThread,
  findLatestThread,
  listThreads,
  readThread,
  resolveThreadsDir,
  setThreadName,
  writeThread,
  appendAgentHistory
} from "../scripts/lib/threads.mjs";
import {memoryDataMessage,isEngineMemoryMessage} from '../scripts/lib/project-memory-store.mjs';
import { withTempPluginData, withTempWorkspace } from "./helpers.mjs";

test("createThread + readThread roundtrip", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const thread = createThread(cwd, { name: "Demo", model: "deepseek-chat" });
      assert.match(thread.id, /^thr-/);
      assert.equal(thread.name, "Demo");
      assert.equal(thread.model, "deepseek-chat");
      assert.deepEqual(thread.messages, []);

      const loaded = readThread(cwd, thread.id);
      assert.equal(loaded.id, thread.id);
      assert.equal(loaded.name, "Demo");

      const dir = resolveThreadsDir(cwd);
      assert.ok(fs.existsSync(dir));
      const oldUser={role:'user',content:'same real request'},user={role:'user',content:'same real request'};
      const call=id=>({role:'assistant',tool_calls:[{id,function:{name:'read_file',arguments:'{}'}}]});
      const oldResult={role:'tool',tool_call_id:'old',content:'FULL ORIGINAL OUTPUT '.repeat(5000)};
      const full=[{role:'system',content:'system'},oldUser,call('old'),oldResult,{role:'assistant',content:'old answer'}];
      const reminder={role:'system',content:'ephemeral canonical reminder'};
      const input=[full[0],{role:'user',content:'condensed history'},reminder,user];
      const memory=memoryDataMessage('snapshot for continuation'),guidance={role:'system',content:'new engine guidance'};
      const produced=[call('new'),{role:'tool',tool_call_id:'new',content:'NEW ORIGINAL OUTPUT'},{role:'assistant',content:'new answer'}];
      const agent=[full[0],guidance,memory,input[1],reminder,user,...produced];
      const next=appendAgentHistory(full,user,input,agent);
      assert.equal(next.filter(m=>m.tool_call_id==='old').length,1,'condensed model bases and inserted prefixes never duplicate old tool results');
      assert.equal(next.find(m=>m.tool_call_id==='old').content,oldResult.content,'complete old output survives model-view condensation');
      assert.equal(next.filter(m=>m.role==='user'&&m.content==='same real request').length,2,'separate equal human requests remain separate');
      assert.deepEqual(next.slice(-produced.length),produced,'only actual new actions follow the current human message');
      assert.ok(!next.includes(reminder),'caller-owned ephemeral reminders are not added to the journal');
      writeThread(cwd,{...thread,messages:next});
      assert.equal(isEngineMemoryMessage(readThread(cwd,thread.id).messages.find(m=>m._contextMemory)),true,'memory provenance survives JSON persistence');
    });
  });
});

test("readThread: missing thread returns null", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      assert.equal(readThread(cwd, "thr-nope"), null);
    });
  });
});

test("appendMessages persists incremental turns", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const thread = createThread(cwd, { name: "Resume target" });
      appendMessages(cwd, thread.id, [
        { role: "system", content: "sys" },
        { role: "user", content: "u1" }
      ]);
      appendMessages(cwd, thread.id, [{ role: "assistant", content: "a1" }]);

      const updated = readThread(cwd, thread.id);
      assert.equal(updated.messages.length, 3);
      assert.equal(updated.messages[0].role, "system");
      assert.equal(updated.messages[2].content, "a1");
    });
  });
});

test("appendMessages: throws on unknown thread", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      assert.throws(() => appendMessages(cwd, "thr-missing", [{ role: "user", content: "x" }]), /not found/);
    });
  });
});

test("setThreadName: renames thread", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const thread = createThread(cwd, { name: "Old" });
      setThreadName(cwd, thread.id, "New");
      assert.equal(readThread(cwd, thread.id).name, "New");
    });
  });
});

test("listThreads: returns newest first", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const a = createThread(cwd, { name: "First" });
      // Force ordering by directly touching updatedAt.
      const aPath = `${resolveThreadsDir(cwd)}/${a.id}.json`;
      const aParsed = JSON.parse(fs.readFileSync(aPath, "utf8"));
      aParsed.updatedAt = "2020-01-01T00:00:00.000Z";
      fs.writeFileSync(aPath, JSON.stringify(aParsed, null, 2));

      const b = createThread(cwd, { name: "Second" });
      const list = listThreads(cwd);
      assert.equal(list[0].id, b.id, "newest first");
      assert.equal(list[1].id, a.id);
    });
  });
});

test("findLatestThread: filter by name prefix", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      createThread(cwd, { name: "Side: foo" });
      const task = createThread(cwd, { name: "Reckon Task: investigate" });
      const found = findLatestThread(cwd, (thread) => thread.name?.startsWith("Reckon Task"));
      assert.equal(found.id, task.id);
    });
  });
});

test("deleteThread: removes file", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const thread = createThread(cwd, { name: "Doomed" });
      assert.equal(deleteThread(cwd, thread.id), true);
      assert.equal(readThread(cwd, thread.id), null);
      assert.equal(deleteThread(cwd, thread.id), false);
    });
  });
});

test("writeThread: round-trip preserves payload", async () => {
  await withTempPluginData(async () => {
    await withTempWorkspace((cwd) => {
      const thread = createThread(cwd, { name: "Round" });
      thread.messages = [{ role: "user", content: "hi" }];
      const saved = writeThread(cwd, thread);
      assert.equal(saved.messages.length, 1);
      assert.equal(readThread(cwd, thread.id).messages[0].content, "hi");
    });
  });
});
