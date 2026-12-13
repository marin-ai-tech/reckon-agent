// SPDX-License-Identifier: AGPL-3.0-or-later
// adaptive-control, step 2 (measurement gate). The harness study of 2026-12-07 put almost all of Reckon's cost in the
// agent's own turns: about 15k prompt tokens a turn against 1.4k for a bare tool loop, while the control calls
// (classification, consistency, assessment) were about 3%. The lean profile trims the turn, a short system prompt,
// the basic tools and none of the engine's advice preambles (agent.mjs keeps the date and the project's rules), and keeps every guard: protected paths, the write scope, blocked commands, the agreed check
// and the result assessment are engine code that does not depend on the prompt or on which tools are mounted.
// Off by default; RECKON_PROFILE=lean opts in.

import { DIAGNOSIS_GUIDANCE } from "./diagnosis-guidance.mjs";

export const EXECUTION_PROFILES = ["standard", "lean"];

export const LEAN_TOOLS = new Set(["read_file", "list_directory", "search_text", "edit_file", "write_file", "delete_file", "run_command", "finish"]);

// The lean tool list in short form (2026-12-09). The standard definitions of these eight tools are 8.9 KB a request,
// about 37% (deepseek) and 26% (qwen) of a lean execution request in the fourth harness-lean run; this form is about
// 2.2 KB. It drops the long advice and the rarely used parameters (keep, generated content commands, occurrence,
// expect_count, append, allow_shrink, argv, background, glob, ignore_case, max_results). The executors still accept
// them, and every guard is engine code behind the tool, not text in its description.
const str = (description) => (description ? { type: "string", description } : { type: "string" });
const line = { type: "integer", minimum: 1 };
const flag = { type: "boolean" };
const LEAN_DEFINITIONS = {
  read_file: ["Read a workspace text file, optionally a line range.", { path: str(), start_line: line, end_line: line }, ["path"]],
  list_directory: ["List a workspace directory.", { path: str() }],
  search_text: ["Find text in workspace files; returns file:line matches.", { query: str(), path: str("Directory to limit the search."), regex: flag }, ["query"]],
  edit_file: ["Replace an exact snippet that appears once; copy old_string verbatim from what you read.", { path: str(), old_string: str(), new_string: str(), replace_all: flag }, ["path", "old_string", "new_string"]],
  write_file: ["Write a whole file, replacing its contents.", { path: str(), content: str() }, ["path", "content"]],
  delete_file: ["Delete a workspace file.", { path: str() }, ["path"]],
  run_command: ["Run a shell command in the workspace and return its exit code and output. Run the check directly, not piped. No git add/commit/reset.", { command: str(), timeout_ms: { type: "integer", minimum: 100, maximum: 300000 } }, ["command"]],
  finish: ["Stop and deliver the final answer.", { summary: str("The final answer: what was changed and verified, and what was not.") }]
};
const PROVENANCE_NOTE = " A new file gets a provenance line automatically; never write your own attribution.";

/** The lean form of a mounted tool definition, or null for a tool the lean profile does not mount. Keeps `strict`. */
export function leanToolDefinition(definition) {
  const name = definition?.function?.name;
  const lean = Object.hasOwn(LEAN_DEFINITIONS, name) ? LEAN_DEFINITIONS[name] : null;
  if (!lean) return null;
  const [text, properties, required] = lean;
  const provenance = name === "write_file" && /provenance line/.test(definition.function.description ?? "") ? PROVENANCE_NOTE : "";
  return {
    type: "function",
    function: {
      name,
      description: text + provenance,
      parameters: { type: "object", properties: structuredClone(properties), ...(required ? { required: [...required] } : {}) },
      ...(definition.function.strict ? { strict: true } : {})
    }
  };
}

/** The run's execution profile: "lean" only when RECKON_PROFILE says so; anything else is the standard profile. */
export function resolveExecutionProfile(env = process.env) {
  return String(env?.RECKON_PROFILE ?? "").trim().toLowerCase() === "lean" ? "lean" : "standard";
}

export const LEAN_TASK_SYSTEM_PROMPT = [
  DIAGNOSIS_GUIDANCE,
  "Instructions below about edits, fixes and verification apply only when the human requested that deliverable and permitted that action. An analysis or plan may finish with a supported response without edits.",
  "You are a coding agent inside a developer's local repository, with tools to list, search and read files, edit and write files, and run commands.",
  "Read the files the task names first, all in one turn (several read_file calls in the same reply), then act. To change a small file (up to about 200 lines) in several places, write it whole once with write_file; for one local change in a larger file use edit_file, copying old_string verbatim from what you just read. Make all the changes, then verify; do not run the check after every edit. To act, call a tool; never describe a call in prose.",
  "Verify with the project's own check. Do not create test or scratch files the request did not ask for; delete any you made before finishing. Never run destructive or git-state commands (checkout, reset, clean, stash, rm -r, add, commit). Stay inside the workspace.",
  "When done, summarize only the changes that were actually applied, say plainly what failed or was not done, and call finish."
].join(" ");
