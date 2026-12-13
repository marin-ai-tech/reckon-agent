// SPDX-License-Identifier: AGPL-3.0-or-later
// Reusable scripting helpers for COMPANION-ORCHESTRATION integration tests (audit #4). The agent loop runs
// in-process (executeTaskRun -> runAgent), so a scripted fetch mock drives a whole multi-turn agent run
// deterministically — no live API, no subprocess. Each helper builds one DeepSeek streaming response.
import { buildSseResponse } from "./helpers.mjs";

// A finishing turn: the model emits content and stops (no tool call) — runAgent treats this as "done".
export function stopResponse(content = "done") {
  return buildSseResponse([{ choices: [{ delta: { content }, finish_reason: "stop" }] }]);
}

// A tool-call turn: the model asks to run one tool. runAgent executes it and loops.
export function toolResponse(name, args, id = "t") {
  return buildSseResponse([{
    choices: [{
      delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] },
      finish_reason: "tool_calls"
    }]
  }]);
}

export function readResponse(pathRel, extra = {}) {
  return toolResponse("read_file", { path: pathRel, ...extra });
}

export function editResponse(pathRel, oldStr, newStr) {
  return toolResponse("edit_file", { path: pathRel, old_string: oldStr, new_string: newStr });
}

// Only the real model request carries `tools`; runAgent's thinking-off probes do not. This lets a mock reply to
// the actual tool-calling turns while giving a harmless stop to any auxiliary probe.
export function isToolRequest(init) {
  try {
    return Boolean(JSON.parse(init.body).tools);
  } catch {
    return false;
  }
}
