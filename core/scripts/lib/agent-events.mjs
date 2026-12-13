// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.178.0 (agent-event-stream): typed NDJSON event contract — writer, classifier, tool-card
// helpers and the ACP mapping table. Pure module: no agent loop / companion edits here.
import fs from "node:fs";
import path from "node:path";

export const EVENT_TYPES = Object.freeze([
  "run.started",
  "phase",
  "plan.updated",
  "tool.call",
  "tool.update",
  "tool.result",
  "file.edit",
  "message",
  "gate.step",
  "question",
  "question.answered",
  "steer",
  "notice",
  "counters",
  "run.finished",
  "review.analysis",
  "run.boundary",
  "log"
]);

const EVENT_TYPE_SET = new Set(EVENT_TYPES);

export const REJECTED_REASONS = Object.freeze([
  "blocked-command",
  "protected-path",
  "contested-path",
  "engine-state",
  "protected-test",
  "patch-only",
  "outbound",
  "read-only"
]);

const refusalMap = new WeakMap();

export function markRefusal(result, code) {
  if (result && typeof result === "object") {
    refusalMap.set(result, code);
  }
  return result;
}

export function refusalOf(result) {
  if (!result || typeof result !== "object") {
    return null;
  }
  return refusalMap.has(result) ? refusalMap.get(result) : null;
}

// v3.178.0 (agent-event-stream, part C): `startSeq` continues the numbering of an existing file (cancel appends the
// closing run.finished after the run's own writer is gone), so seq stays 1..n without a gap or a repeat.
export function createEventWriter(file, jobId, { tee = null, now = () => new Date().toISOString(), startSeq = 0 } = {}) {
  let seq = Number.isInteger(startSeq) && startSeq > 0 ? startSeq : 0;
  let events = 0;
  let log_events = 0;

  function emit(typed) {
    if (!typed || typeof typed !== "object" || typeof typed.type !== "string") {
      throw new Error("createEventWriter.emit: typed event must be an object with a string type");
    }
    if (!EVENT_TYPE_SET.has(typed.type)) {
      throw new Error(`createEventWriter.emit: unknown event type "${typed.type}"`);
    }
    seq += 1;
    const record = {
      v: 1,
      seq,
      at: now(),
      job: String(jobId ?? ""),
      ...typed
    };
    // Ensure type from typed wins over any accidental overwrite order (spread above keeps typed.type).
    record.type = typed.type;
    const line = `${JSON.stringify(record)}\n`;
    fs.appendFileSync(file, line, "utf8");
    if (typeof tee === "function") {
      tee(line);
    }
    events += 1;
    if (typed.type === "log") {
      log_events += 1;
    }
    return record;
  }

  function counts() {
    return { events, log_events };
  }

  return { emit, counts };
}

// v3.178.0 (agent-event-stream, part C): the seq of the file's last line — 0 when the file is absent, empty or unreadable.
export function lastSeqOf(file) {
  try {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const seq = JSON.parse(lines[i]).seq;
        if (Number.isInteger(seq)) return seq;
      } catch {
        // a torn last line: look at the one before it
      }
    }
    return 0;
  } catch {
    return 0;
  }
}

// v3.178.0 (agent-event-stream, part C): the type of the file's last event, or null.
export function lastEventTypeOf(file) {
  try {
    const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => l.trim());
    const last = lines.at(-1);
    return last ? JSON.parse(last).type ?? null : null;
  } catch {
    return null;
  }
}

const NOTICE_LEVELS = Object.freeze({
  "path-conflict": "question",
  "shared-code-edit": "warn",
  "out-of-brief-edits": "warn",
  "destructive-migration": "warn",
  partial: "info",
  worktree: "info"
});

export function noticeFor(code, text) {
  const level = NOTICE_LEVELS[code];
  if (!level) {
    throw new Error(`noticeFor: unknown code "${code}"`);
  }
  return { type: "notice", level, code, text: String(text ?? "") };
}

// Filled from every tool buildToolDefinitions can mount (all option flags on), plus the
// three tools attached outside it (skill_read / web_search / paper_search). A missing
// defined tool fails the suite — see agent-events.test.mjs.
export const TOOL_KINDS = {
  read_file: "read",
  list_directory: "read",
  search_text: "search",
  edit_file: "edit",
  edit_range: "edit",
  write_file: "edit",
  apply_patch: "edit",
  delete_file: "edit",
  restore_file: "edit",
  run_command: "execute",
  background_wait: "other",
  background_output: "other",
  background_stop: "other",
  background_list: "other",
  update_plan: "other",
  finish: "other",
  code_search: "search",
  memory_search: "search",
  ask_user_question: "other",
  code_recall: "search",
  edit_in_symbol: "edit",
  skill_read: "skill",
  web_search: "search",
  paper_search: "search"
};

export function toolKind(name) {
  return TOOL_KINDS[name] ?? "other";
}

function shortWorkspaceLabel(workspaceRoot) {
  const root = String(workspaceRoot ?? "").replace(/[\\/]+$/, "");
  // Events can carry a Windows workspace even when read on a Linux host.
  const base = path.posix.basename(root.replaceAll("\\", "/")) || root || ".";
  return `\u2026\\${base}`;
}

function firstProgram(command) {
  let cmd = String(command ?? "").trim();
  // Strip leading `cd <dir> &&` / `cd <dir>;` chains (common shell wrappers).
  while (/^cd\s+/i.test(cmd)) {
    const stripped = cmd.replace(/^cd\s+(?:(?:"[^"]*"|'[^']*'|[^\s&;]+))\s*(?:&&|;)\s*/i, "");
    if (stripped === cmd) break;
    cmd = stripped.trim();
  }
  const token = cmd.split(/\s+/)[0] || "";
  // Drop a path prefix on the program (foo/bar/git -> git, C:\...\git.exe -> git.exe).
  const base = token.replace(/^.*[\\/]/, "");
  return base || token || "command";
}

export function toolTitle(name, args, workspaceRoot) {
  const kind = toolKind(name);
  const a = args && typeof args === "object" ? args : {};
  if (kind === "execute") {
    const program = firstProgram(a.command);
    return `Command ${program} in ${shortWorkspaceLabel(workspaceRoot)}`;
  }
  if (kind === "edit" || kind === "read") {
    let verb = "Read";
    if (name === "write_file") verb = "Create";
    else if (name === "delete_file") verb = "Delete";
    else if (kind === "edit") verb = "Edit";
    const p = a.path ?? a.file ?? a.file_path ?? "";
    return `${verb} ${String(p).replace(/\\/g, "/")}`;
  }
  if (kind === "search") {
    const q = String(a.query ?? "");
    const clipped = q.length > 60 ? q.slice(0, 60) : q;
    return `Search ${clipped}`;
  }
  return String(name);
}

function collectPathCandidates(args) {
  if (!args || typeof args !== "object") return [];
  const out = [];
  for (const key of ["path", "file", "file_path"]) {
    if (typeof args[key] === "string" && args[key].trim()) {
      out.push({ path: args[key], line: undefined });
    }
  }
  if (Array.isArray(args.paths)) {
    for (const p of args.paths) {
      if (typeof p === "string" && p.trim()) {
        out.push({ path: p, line: undefined });
      }
    }
  }
  if (typeof args.start_line === "number" && out.length === 1) {
    out[0].line = args.start_line;
  }
  return out;
}

// The containment rule is INJECTED: the tool loop passes the engine's own `withinWorkspace` (symlink-aware); the default is the
// lexical rule, so this module stays a leaf — agent.mjs imports it, never the reverse (an import cycle with a 9000-line module).
function lexicalWithin(root, rel) {
  const paths = eventPaths(root), candidate = String(rel ?? "");
  // A foreign absolute path must not become a relative POSIX filename in the UI.
  if (paths !== path.win32 && /^(?:[A-Za-z]:|\\\\)/.test(candidate)) return null;
  const base = paths.resolve(String(root ?? ""));
  const abs = paths.resolve(base, candidate), relative = paths.relative(base, abs);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + paths.sep) && !paths.isAbsolute(relative)) ? abs : null;
}

const eventPaths = root => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(String(root ?? "")) ? path.win32 : path;

export function toolLocations(args, workspaceRoot, within = lexicalWithin) {
  const root = workspaceRoot || "";
  const results = [];
  for (const cand of collectPathCandidates(args)) {
    const abs = within(root, cand.path);
    if (!abs) continue; // escapes workspace — drop, never report
    const paths = eventPaths(root);
    const rel = paths.relative(root, abs).split(paths.sep).join("/");
    const loc = { path: rel };
    if (typeof cand.line === "number") loc.line = cand.line;
    results.push(loc);
  }
  return results;
}
function parseMaybeJson(text) {
  if (text == null) return null;
  const s = String(text).trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function tailOf(text, maxLines = 12, maxChars = 1200) {
  const raw = String(text ?? "");
  const lines = raw.split(/\r?\n/);
  const sliced = lines.slice(-maxLines).join("\n");
  // The END of the output is what a card shows (the last lines are the result), so an over-long tail loses its HEAD.
  return sliced.length > maxChars ? sliced.slice(-maxChars) : sliced;
}

function lineCount(text) {
  const raw = String(text ?? "");
  if (!raw) return 0;
  return raw.split(/\r?\n/).length;
}

function parsePlanSteps(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  const steps = [];
  for (const line of lines) {
    const m = line.match(/^\s*(?:-\s*)?\[([ xX~])\]\s*(.*)$/);
    if (!m) continue;
    const mark = m[1];
    let status = "pending";
    if (mark === "x" || mark === "X") status = "completed";
    else if (mark === "~") status = "in_progress";
    steps.push({ text: m[2], status });
  }
  if (steps.length === 0) {
    const text = String(body ?? "").trim() || "(empty plan)";
    return [{ text, status: "pending" }];
  }
  return steps;
}

function parseQuestion(body) {
  const lines = String(body ?? "").split(/\r?\n/);
  const nonEmpty = lines.filter((l) => l.length > 0);
  const question = (nonEmpty[0] ?? "").trim();
  const options = [];
  let suggested = "";
  for (const line of lines) {
    const m = line.match(/^\s*-\s+(.*)$/);
    if (m) options.push(m[1]);
    // v3.186.0 (question-suggestions): the readable «Suggested: …» line of the block (a log-only producer's fallback;
    // the engine itself emits the question typed).
    const s = line.match(/^Suggested:\s*(.*)$/);
    if (s && s[1].trim()) suggested = s[1].trim();
  }
  return suggested ? { question, options, suggested } : { question, options };
}

function matchToolTitle(logTitle, prefix) {
  if (typeof logTitle !== "string") return null;
  if (!logTitle.startsWith(prefix)) return null;
  const name = logTitle.slice(prefix.length).trim();
  return name || null;
}

/**
 * Classify a normalized progress event into zero or more typed payloads (no v/seq/at/job).
 * `ctx` is mutable: { lastPhase, callSeq, openCalls, workspaceRoot, within? } (`within` = the containment rule for locations).
 */
export function classifyProgress(normalized, ctx) {
  const out = [];
  const n = normalized || {};
  if (!ctx || typeof ctx !== "object") {
    throw new Error("classifyProgress: ctx is required");
  }
  if (ctx.callSeq == null) ctx.callSeq = 0;
  if (!Array.isArray(ctx.openCalls)) ctx.openCalls = [];

  let matchedTitled = false;

  // (a) explicit event wins
  if (n.event && typeof n.event === "object" && typeof n.event.type === "string") {
    out.push({ ...n.event });
    matchedTitled = true;
  } else if (n.logTitle) {
    // (b) exact block titles
    const toolCallName = matchToolTitle(n.logTitle, "Tool call ");
    const toolResultName = matchToolTitle(n.logTitle, "Tool result ");
    if (toolCallName) {
      matchedTitled = true;
      ctx.callSeq += 1;
      const call_id = `c${ctx.callSeq}`;
      const parsed = parseMaybeJson(n.logBody);
      const args = parsed !== null ? parsed : (n.logBody == null ? "" : String(n.logBody));
      const argsObj = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      const kind = toolKind(toolCallName);
      const title = toolTitle(toolCallName, argsObj, ctx.workspaceRoot);
      const locations = toolLocations(argsObj, ctx.workspaceRoot, ctx.within);
      ctx.openCalls.push({ call_id, name: toolCallName });
      out.push({
        type: "tool.call",
        call_id,
        name: toolCallName,
        kind,
        title,
        args,
        locations,
        status: "in_progress"
      });
    } else if (toolResultName) {
      matchedTitled = true;
      const idx = ctx.openCalls.findIndex((c) => c.name === toolResultName);
      let call_id;
      if (idx >= 0) {
        call_id = ctx.openCalls[idx].call_id;
        ctx.openCalls.splice(idx, 1);
      } else {
        ctx.callSeq += 1;
        call_id = `c${ctx.callSeq}`;
      }
      const parsed = parseMaybeJson(n.logBody);
      const failed = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.prototype.hasOwnProperty.call(parsed, "error");
      const summary = n.logBody == null ? "" : String(n.logBody);
      out.push({
        type: "tool.result",
        call_id,
        name: toolResultName,
        status: failed ? "failed" : "completed",
        summary,
        tail: tailOf(summary),
        lines: lineCount(summary)
      });
    } else if (n.logTitle === "Task plan (the model's own checklist)") {
      matchedTitled = true;
      out.push({ type: "plan.updated", steps: parsePlanSteps(n.logBody) });
    } else if (n.logTitle === "Question for the operator") {
      matchedTitled = true;
      const q = parseQuestion(n.logBody);
      out.push({ type: "question", question: q.question, options: q.options, ...(q.suggested ? { suggested: q.suggested } : {}) });
    } else if (n.logTitle === "Operator steering") {
      matchedTitled = true;
      out.push({ type: "steer", text: n.logBody == null ? "" : String(n.logBody) });
    } else if (n.logTitle === "Reasoning summary") {
      matchedTitled = true;
      out.push({ type: "message", kind: "thought", text: n.logBody == null ? "" : String(n.logBody) });
    } else if (n.logTitle === "Assistant message") {
      matchedTitled = true;
      out.push({ type: "message", kind: "answer", text: n.logBody == null ? "" : String(n.logBody) });
    }
  }

  // (c) counters
  if (!matchedTitled && n.counters && typeof n.counters === "object") {
    out.push({ type: "counters", counters: n.counters });
  }

  // (d) phase change
  if (n.phase && n.phase !== ctx.lastPhase) {
    out.push({ type: "phase", phase: n.phase });
    ctx.lastPhase = n.phase;
  }

  // Always also a log event when message is non-empty and nothing above matched it as a titled block
  if (n.message && String(n.message).trim() && !matchedTitled) {
    out.push({
      type: "log",
      message: String(n.message),
      phase: n.phase ?? null
    });
  }

  return out;
}

// Published Agent Client Protocol identifiers (checked 2026-10-20 against agentclientprotocol.com).
export const ACP_VOCAB = Object.freeze({
  updates: Object.freeze([
    "agent_message_chunk",
    "agent_thought_chunk",
    "user_message_chunk",
    "tool_call",
    "tool_call_update",
    "plan",
    "usage_update",
    "notice",
    "session/request_permission",
    "elicitation/create"
  ]),
  statuses: Object.freeze(["pending", "in_progress", "completed", "failed"]),
  kinds: Object.freeze([
    "read",
    "edit",
    "delete",
    "move",
    "search",
    "execute",
    "think",
    "fetch",
    "switch_mode",
    "other"
  ]),
  planFields: Object.freeze(["content", "priority", "status"]),
  planPriorities: Object.freeze(["high", "medium", "low"]),
  planStatuses: Object.freeze(["pending", "in_progress", "completed"]),
  permissionOptionKinds: Object.freeze([
    "allow_once",
    "allow_always",
    "reject_once",
    "reject_always"
  ]),
  stopReasons: Object.freeze([
    "end_turn",
    "max_tokens",
    "max_turn_requests",
    "refusal",
    "cancelled"
  ])
});

// One entry per EVENT_TYPES name — design.md D7 (dated 2026-10-20).
export const ACP_MAPPING = Object.freeze({
  "review.analysis": { class: "none", acp: [], note: "bounded review accounting and debate; no standard ACP update" },
  "run.boundary": { class:"none", acp:[], note:"engine-owned optional conversation fork receipt; no standard ACP update" },
  message: {
    class: "exact",
    acp: ["agent_message_chunk", "agent_thought_chunk"],
    note: "answer -> agent_message_chunk; thought -> agent_thought_chunk; one whole block = one chunk"
  },
  steer: {
    class: "exact",
    acp: ["user_message_chunk"],
    note: "the operator's text, echoed"
  },
  "tool.call": {
    class: "lossy",
    acp: ["tool_call"],
    note: "skill -> other; relative locations made absolute by the port; rejected has no ACP status"
  },
  "tool.update": {
    class: "exact",
    acp: ["tool_call_update"],
    note: "status only"
  },
  "tool.result": {
    class: "lossy",
    acp: ["tool_call_update"],
    note: "rejected -> failed with the reason in the content; tail -> text content; exit_code -> rawOutput"
  },
  "plan.updated": {
    class: "lossy",
    acp: ["plan"],
    note: "priority fixed at medium; statuses pending/in_progress/completed"
  },
  counters: {
    class: "lossy",
    acp: ["usage_update"],
    note: "usage_update only with known context used/size; cumulative counters alone use text, never an invented size or zero cost"
  },
  notice: {
    class: "lossy",
    acp: ["notice"],
    note: "footer findings; notice only with the client's advertised session.notices capability, otherwise text"
  },
  question: {
    class: "lossy",
    acp: ["elicitation/create"],
    note: "ordinary question -> advertised form elicitation with validated answer, otherwise readable steer instructions; never authorization; no suggested default"
  },
  "run.finished": {
    class: "lossy",
    acp: ["end_turn", "max_turn_requests", "cancelled"],
    note: "stop_reason mapping via mapStopReason; timeout/usage_limit/error/stuck_no_edits -> none"
  },
  "run.started": { class: "none", acp: [], note: "no ACP form" },
  phase: { class: "none", acp: [], note: "no ACP form" },
  "gate.step": { class: "none", acp: [], note: "no ACP form" },
  "file.edit": { class: "lossy", acp: ["tool_call_update"], note: "complete contained old/new text -> diff content on the originating tool; truncated, binary or omitted snapshots -> explanatory text" },
  "question.answered": { class: "none", acp: [], note: "no ACP form" },
  log: { class: "none", acp: [], note: "no ACP form" }
});

export function mapStatus(status) {
  if (status === "rejected") return "failed";
  return status;
}

export function mapKind(kind) {
  if (kind === "skill") return "other";
  return kind;
}

export function mapStopReason(stop) {
  if (stop === "finished") return "end_turn";
  if (stop === "max_iterations") return "max_turn_requests";
  if (stop === "cancelled") return "cancelled";
  return null;
}
