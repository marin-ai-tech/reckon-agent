// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";

import { resolveStateDir } from "./state.mjs";
import {isEngineMemoryMessage,normalizeMemoryHistory} from './project-memory-store.mjs';

// The model base can be condensed and the engine can insert a prefix. Its
// length is therefore not the boundary of newly produced journal messages.
export function appendAgentHistory(fullHistory,userMessage,modelInput,agentMessages) {
  const at=agentMessages.indexOf(userMessage);
  if(at<0)return [...fullHistory,userMessage,...agentMessages.slice(modelInput.length)];
  const context=m=>m?.role==='system'||isEngineMemoryMessage(m);
  const key=m=>JSON.stringify([m.role,m.content]);
  const existing=new Set(normalizeMemoryHistory(modelInput).filter(context).map(key));
  const added=agentMessages.slice(0,at).filter(m=>{
    if(!context(m)||existing.has(key(m)))return false;
    existing.add(key(m));return true;
  });
  let systemEnd=0;while(fullHistory[systemEnd]?.role==='system')systemEnd++;
  return [...fullHistory.slice(0,systemEnd),...added,...fullHistory.slice(systemEnd),userMessage,...agentMessages.slice(at+1)];
}

const THREADS_DIR_NAME = "threads";
const THREAD_FILE_EXT = ".json";

function nowIso() {
  return new Date().toISOString();
}

export function resolveThreadsDir(cwd) {
  return path.join(resolveStateDir(cwd), THREADS_DIR_NAME);
}

function ensureThreadsDir(cwd) {
  const dir = resolveThreadsDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveThreadFile(cwd, threadId) {
  return path.join(resolveThreadsDir(cwd), `${threadId}${THREAD_FILE_EXT}`);
}

function generateThreadId() {
  const random = Math.random().toString(36).slice(2, 10);
  return `thr-${Date.now().toString(36)}-${random}`;
}

export function createThread(cwd, options = {}) {
  ensureThreadsDir(cwd);
  const id = options.id ?? generateThreadId();
  const timestamp = nowIso();
  const thread = {
    id,
    name: options.name ?? null,
    model: options.model ?? null,
    createdAt: timestamp,
    updatedAt: timestamp,
    messages: []
  };
  writeThread(cwd, thread);
  return thread;
}

export function writeThread(cwd, thread) {
  ensureThreadsDir(cwd);
  const file = resolveThreadFile(cwd, thread.id);
  const payload = { ...thread, updatedAt: nowIso() };
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

export function readThread(cwd, threadId) {
  const file = resolveThreadFile(cwd, threadId);
  if (!fs.existsSync(file)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function appendMessages(cwd, threadId, messages) {
  const thread = readThread(cwd, threadId);
  if (!thread) {
    throw new Error(`Thread ${threadId} not found.`);
  }
  thread.messages = [...(thread.messages ?? []), ...messages];
  return writeThread(cwd, thread);
}

export function setThreadName(cwd, threadId, name) {
  const thread = readThread(cwd, threadId);
  if (!thread) {
    throw new Error(`Thread ${threadId} not found.`);
  }
  thread.name = name;
  return writeThread(cwd, thread);
}

export function listThreads(cwd) {
  const dir = resolveThreadsDir(cwd);
  if (!fs.existsSync(dir)) {
    return [];
  }
  const entries = fs.readdirSync(dir);
  const threads = [];
  for (const entry of entries) {
    if (!entry.endsWith(THREAD_FILE_EXT)) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, entry), "utf8"));
      threads.push(parsed);
    } catch {
      // skip malformed
    }
  }
  return threads.sort((left, right) =>
    String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? ""))
  );
}

export function findLatestThread(cwd, filter = () => true) {
  const threads = listThreads(cwd);
  return threads.find(filter) ?? null;
}

export function deleteThread(cwd, threadId) {
  const file = resolveThreadFile(cwd, threadId);
  if (fs.existsSync(file)) {
    fs.unlinkSync(file);
    return true;
  }
  return false;
}
