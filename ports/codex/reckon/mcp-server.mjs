#!/usr/bin/env node
// GENERATED from core/port-kit/mcp-server.mjs — do NOT edit here.
// Edit the canonical file, then run: node core/port-kit/sync.mjs
// SPDX-License-Identifier: AGPL-3.0-or-later
// CANONICAL Reckon MCP server shared by the MCP-host ports (Cline, Codex CLI, and any other MCP
// client). Ports ship byte-identical GENERATED copies next to their resolve-engine copy; regenerate
// with `node core/port-kit/sync.mjs` (drift fails `--check`, wired into the suite).
//
// A dependency-free stdio JSON-RPC 2.0 server that exposes the Reckon companion engine as MCP
// tools. The host launches it from its MCP config (Cline: ~/.cline/mcp.json; Codex CLI:
// `codex mcp add reckon -- node <path>` -> ~/.codex/config.toml) and its agent calls the tools.
//
// Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout (the MCP stdio transport). Progress the
// engine prints to STDERR never touches the protocol stream; each tool's result is the engine's STDOUT.
//
// Workspace: every tool accepts an optional `workspace` (absolute repo path). Resolution order:
//   tool arg `workspace` -> $RECKON_WORKSPACE -> process.cwd(). It is passed to the engine as --cwd,
// because an MCP server's own cwd is usually NOT the user's project.

import process from "node:process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createSession, inWorkspace, listenLoopback } from "./mcp-transport.mjs";
import { runChild } from "./mcp-child.mjs";

import { resolveEngineRoot, engineVersion, engineNotFoundMessage } from "./resolve-engine.mjs";

const PROTOCOL_VERSION = "2025-06-18";
const engineRoot = resolveEngineRoot(process.cwd());

function workspaceArgs(args) {
  const ws = (args && typeof args.workspace === "string" && args.workspace) || process.env.RECKON_WORKSPACE || process.cwd();
  return ["--cwd", ws];
}

// --- Tool catalog ---------------------------------------------------------------------------------
// Each tool maps MCP arguments to companion argv. `workspace` is added by the dispatcher.

const WORKSPACE_PROP = {
  workspace: { type: "string", description: "Absolute path to the target repo. Defaults to $RECKON_WORKSPACE or the server cwd; pass it explicitly to be safe." },
};

export const TOOLS = [
  // v3.194.0 (ENG-12): the ports must expose the same non-executing refinement service as engine MCP.
  {
    name: "reckon_refine",
    description: "Refine a task into questions or a reviewed card, without executing it. Return answers from the human in a second call with the same task.",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        task: { type: "string", minLength: 1, maxLength: 100000 },
        model: { type: "string", maxLength: 200 },
        effort: { type:"string", enum:["none","minimal","low","medium","high","xhigh"] },
        answers: { type: "array", maxItems: 8, items: { type: "object", properties: { question: { type: "string" }, answer: { type: "string" } }, required: ["question", "answer"] } },
      },
      required: ["task"],
    },
    validate: (a) => {
      if (typeof a.task !== "string" || !a.task.trim() || a.task.length > 100000 ||
          (a.workspace != null && (typeof a.workspace !== "string" || !path.isAbsolute(a.workspace))) ||
          (a.model != null && (typeof a.model !== "string" || a.model.length > 200)) ||
          (a.answers != null && (!Array.isArray(a.answers) || a.answers.length > 8 || a.answers.some(v => !v || typeof v.question !== "string" || typeof v.answer !== "string") || JSON.stringify(a.answers).length > 32000))) {
        return "reckon_refine requires a bounded task, optional absolute workspace and question/answer array";
      }
      return null;
    },
    buildArgs: (a) => {
      const argv = ["refine", "--json"];
      if (a.model) argv.push("--model", a.model);
      if (a.effort) argv.push("--effort", a.effort);
      if (a.answers != null) argv.push("--answers", JSON.stringify(a.answers));
      argv.push("--", a.task);
      return argv;
    },
    structured: true,
  },
  {
    name: "reckon_review",
    description: "Read-only DeepSeek code review of the current git state (working tree by default, or a base branch). Returns the review verbatim. Never edits.",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        base: { type: "string", description: "Base ref for a branch review (e.g. main). Omit for a working-tree review." },
        scope: { type: "string", enum: ["auto", "working-tree", "branch"], description: "Review scope. Default auto." },
        model: { type: "string", description: "Model override, e.g. flash or pro. Default flash." },
        effort: { type:"string", enum:["none","minimal","low","medium","high","xhigh"] },
        verbose: { type: "boolean", description: "Include the chain-of-thought. Default false." },
        background: { type: "boolean", description: "Run detached and return a job id immediately. Default false." },
      },
    },
    buildArgs: (a) => {
      const argv = ["review"];
      if (a.base) argv.push("--base", String(a.base));
      if (a.scope) argv.push("--scope", String(a.scope));
      if (a.model) argv.push("--model", String(a.model));
      if (a.effort) argv.push("--effort", a.effort);
      if (a.verbose) argv.push("--verbose");
      if (a.background) argv.push("--background");
      return argv;
    },
  },
  {
    name: "reckon_adversarial_review",
    description: "DeepSeek challenge review that questions the chosen implementation, design choices, tradeoffs, and assumptions (defaults to v4-pro, max reasoning). Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        base: { type: "string", description: "Base ref for a branch review." },
        scope: { type: "string", enum: ["auto", "working-tree", "branch"] },
        model: { type: "string", description: "Model override (e.g. flash for a cheaper run)." },
        effort: { type:"string", enum:["none","minimal","low","medium","high","xhigh"] },
        focus: { type: "string", description: "Free-form focus text for the challenge review." },
        panel: { type: "string", enum: ["on", "2", "3", "4", "5"], description: "Critic panel: N parallel lens-scoped critics (correctness/security/regressions/tests/logic) merged with consensus notes. on=3. Findings' anchors are integrity-checked either way." },
        verbose: { type: "boolean" },
        background: { type: "boolean", description: "Run detached and return a job id immediately. Default false." },
      },
    },
    buildArgs: (a) => {
      const argv = ["adversarial-review"];
      if (a.base) argv.push("--base", String(a.base));
      if (a.scope) argv.push("--scope", String(a.scope));
      if (a.model) argv.push("--model", String(a.model));
      if (a.effort) argv.push("--effort", a.effort);
      if (a.verbose) argv.push("--verbose");
      if (a.background) argv.push("--background");
      if (a.focus) argv.push("--", String(a.focus));
      return argv;
    },
    // Panel rides the child env (the engine reads RECKON_REVIEW_PANEL) — per-call, no config edits.
    buildEnv: (a) => (a.panel != null ? { RECKON_REVIEW_PANEL: String(a.panel) } : null),
  },
  {
    name: "reckon_rescue",
    description:
      "Delegate a coding task to a DeepSeek tool-calling agent (reads/edits files, runs commands). Write mode by default. For long/open-ended tasks set background:true and then poll reckon_status / read reckon_result. Exit-gate loop: pass until or gate_preset to run until a command passes (requires write).",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        task: { type: "string", description: "What DeepSeek should do. Reference REAL file paths on disk — the engine sees the filesystem, not your editor context." },
        read_only: { type: "boolean", description: "Diagnose only, no edits/commands beyond read-only. Default false (write)." },
        background: { type: "boolean", description: "Run detached and return a job id immediately (use for long tasks; then poll reckon_status / reckon_result). Default false." },
        model: { type: "string", description: "Model override. Default pro for write work." },
        effort: { type: "string", enum: ["none", "minimal", "low", "medium", "high", "xhigh"], description: "Reasoning effort." },
        max_iterations: { type: "number", description: "Tool-use iteration budget." },
        method: { type: "string", enum: ["auto", "tdd", "ddd", "reproduce", "bugfix", "measure", "optimize"], description: "Development methodology. Default auto." },
        contract: { type: "string", description: "Path to an external spec/contract file the implementation must conform to." },
        auto: { type: "boolean", description: "Auto-configuration: the engine infers the best flags (method, gates, rigor) from the task text. Use for a fresh non-trivial write task when you can't interview the user." },
        config_answers: { type: "string", description: "JSON string of config-interview answers from reckon_advise, e.g. '{\"kind\":\"bugfix\",\"rigor\":\"max\"}'. Applied non-destructively; don't combine with auto." },
        until: { type: "string", description: "Exit-gate command: re-run until it exits 0 (requires write). E.g. 'npm test'." },
        gate_preset: { type: "string", enum: ["test", "tests", "lint", "build", "typecheck"], description: "Named exit-gate preset (requires write)." },
        until_all: { type: "array", items: { type: "string" }, description: "Ordered named gate chain, each 'name=command' (requires write)." },
        resume: { type: "boolean", description: "Continue the last Reckon thread in this repo instead of starting fresh." },
        tier: { type: "string", enum: ["quick", "deep", "campaign", "auto"], description: "One-word preset: quick=flash/thinking-off; deep=pro/max+plan&review panels; campaign=deep+best-of-3+judges; auto classifies the task text. Explicit model/effort win." },
        patch_only: { type: "boolean", description: "Patch-never-regenerate: existing files change only via surgical edits; write_file may only create NEW files. Recommended with resume:true. Requires write mode." },
        parity: { type: "boolean", description: "Cross-backend parity oracle: after the run, mirrored JS↔Python changed file pairs run in BOTH runtimes on one fuzz corpus; any divergence is a loud advisory even when the gate passed. Executes project code; needs python on PATH. Requires write mode." },
      },
      required: ["task"],
    },
    validate: (a) => {
      if (!a.resume && (!a.task || !String(a.task).trim())) return "Provide `task` (or set resume:true to continue the last thread).";
      return null;
    },
    buildArgs: (a) => {
      const argv = ["task"];
      if (a.read_only) argv.push("--read-only");
      else argv.push("--write");
      if (a.background) argv.push("--background");
      if (a.resume) argv.push("--resume-last");
      if (a.model) argv.push("--model", String(a.model));
      if (a.effort) argv.push("--effort", String(a.effort));
      if (a.max_iterations != null) argv.push("--max-iterations", String(a.max_iterations));
      if (a.method) argv.push("--method", String(a.method));
      if (a.contract) argv.push("--contract", String(a.contract));
      if (a.auto) argv.push("--auto");
      if (a.config_answers) argv.push("--config-answers", String(a.config_answers));
      if (a.until) argv.push("--until", String(a.until));
      if (a.gate_preset) argv.push("--gate-preset", String(a.gate_preset));
      if (Array.isArray(a.until_all)) for (const step of a.until_all) argv.push("--until-all", String(step));
      if (a.tier) argv.push("--tier", String(a.tier));
      if (a.patch_only && !a.read_only) argv.push("--patch-only");
      if (a.task && String(a.task).trim()) argv.push("--", String(a.task));
      return argv;
    },
    // Parity rides the child env (the engine reads RECKON_PARITY_CHECK) — per-call, no config edits.
    // Write-only like patch_only: the oracle runs off the run's changed files, which read-only lacks.
    buildEnv: (a) => (a.parity && !a.read_only ? { RECKON_PARITY_CHECK: "1" } : null),
  },
  {
    name: "reckon_status",
    description: "Show active and recent Reckon background jobs for this repository.",
    inputSchema: {
      type: "object",
      properties: { ...WORKSPACE_PROP, job_id: { type: "string" }, all: { type: "boolean" } },
    },
    buildArgs: (a) => {
      const argv = ["status"];
      if (a.all) argv.push("--all");
      if (a.job_id) argv.push(String(a.job_id));
      return argv;
    },
  },
  {
    name: "reckon_result",
    description: "Show the stored final output for a finished Reckon job.",
    inputSchema: { type: "object", properties: { ...WORKSPACE_PROP, job_id: { type: "string" } } },
    buildArgs: (a) => {
      const argv = ["result"];
      if (a.job_id) argv.push(String(a.job_id));
      return argv;
    },
  },
  {
    name: "reckon_cancel",
    description: "Cancel an active background Reckon job.",
    inputSchema: { type: "object", properties: { ...WORKSPACE_PROP, job_id: { type: "string" } } },
    buildArgs: (a) => {
      const argv = ["cancel"];
      if (a.job_id) argv.push(String(a.job_id));
      return argv;
    },
  },
  {
    name: "reckon_skills",
    description:
      "Manage Reckon's learned skills — gate-proven procedures the agent distilled from its own successful runs (opt-in RECKON_LEARN_SKILLS). list shows ● active / ○ candidate; only promoted skills are injected into future runs. prune runs use-driven decay (drops stale never-used candidates, demotes long-unused active skills — never deletes promoted ones). Never promote/demote/rm without the user naming or confirming the skill.",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        action: { type: "string", enum: ["list", "promote", "demote", "rm", "prune"], description: "What to do. Default list." },
        name: { type: "string", description: "Skill name — required for promote/demote/rm; not used by list/prune." },
      },
    },
    validate: (a) => {
      const action = a.action || "list";
      const needsName = action === "promote" || action === "demote" || action === "rm";
      if (needsName && (!a.name || !String(a.name).trim())) {
        return "Provide `name` for promote/demote/rm.";
      }
      return null;
    },
    buildArgs: (a) => {
      const action = a.action || "list";
      const argv = ["skills", action];
      if (a.name && (action === "promote" || action === "demote" || action === "rm")) argv.push(String(a.name));
      if (action === "list") argv.push("--json");
      return argv;
    },
  },
  {
    name: "reckon_advise",
    description:
      "Auto-config advisor. Without arguments returns the short config interview (questions + options as JSON) — ask the user those questions in chat, then pass the answers to reckon_rescue as config_answers. With `task` text returns the recommended flags for that task.",
    noCwd: true, // advise is a pure recommender; it takes no --cwd
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "Optional task text to get a flag recommendation for. Omit to fetch the interview questions." },
        answers: { type: "string", description: "Optional JSON string of interview answers to turn into a recommendation." },
      },
    },
    buildArgs: (a) => {
      const argv = ["advise", "--json"];
      if (a.answers) argv.push("--answers", String(a.answers));
      else if (!a.task) argv.push("--interview");
      if (a.task) argv.push("--", String(a.task));
      return argv;
    },
  },
  {
    name: "reckon_setup",
    description: "Verify RECKON_API_KEY is set and ping the DeepSeek API; reports readiness. Optionally toggle the stop-time review gate.",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        review_gate: { type: "string", enum: ["on", "off"], description: "Enable or disable the optional stop-time review gate." },
      },
    },
    buildArgs: (a) => {
      const argv = ["setup", "--json"];
      if (a.review_gate === "on") argv.push("--enable-review-gate");
      if (a.review_gate === "off") argv.push("--disable-review-gate");
      return argv;
    },
  },
  {
    name: "reckon_steer",
    description: "Send a mid-run correction to a Reckon job that is still running. Queued and claimed at the next iteration boundary.",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        message: { type: "string", description: "What the run should do differently." },
        job_id: { type: "string", description: "Job to steer. Omit when exactly one job is active." },
      },
      required: ["message"],
    },
    validate: (a) => (!a.message || !String(a.message).trim() ? "Provide `message` — what the run should do differently." : null),
    buildArgs: (a) => {
      const argv = ["steer"];
      if (a.job_id) argv.push(String(a.job_id));
      argv.push("--", String(a.message));
      return argv;
    },
  },
  {
    name: "reckon_memory",
    description: "Inspect, explain or correct Reckon's project memory for this repository.",
    inputSchema: {
      type: "object",
      properties: {
        ...WORKSPACE_PROP,
        action: { type: "string", enum: ["list", "search", "why", "forget", "prune"], description: "What to do. Default list." },
        query: { type: "string", description: "Search query, file path (why), or file-or-fragment (forget)." },
      },
    },
    validate: (a) => {
      const action = a.action || "list";
      const needsQuery = action === "search" || action === "why" || action === "forget";
      if (needsQuery && (!a.query || !String(a.query).trim())) {
        return `Provide \`query\` for ${action}.`;
      }
      return null;
    },
    buildArgs: (a) => {
      const action = a.action || "list";
      const argv = ["memory", action];
      if (a.query && action !== "list" && action !== "prune") argv.push(String(a.query));
      return argv;
    },
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function invalid(message) { const error = new Error(message); error.code = -32602; throw error; }
function validateArgs(tool, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) invalid("Invalid tool arguments");
  for (const [key, value] of Object.entries(args)) {
    const schema = tool.inputSchema.properties[key];
    if (!schema || (schema.type === "array" ? !Array.isArray(value) : typeof value !== schema.type) ||
        (typeof value === "string" && (value.length > 100000 || value.includes("\0"))) ||
        (typeof value === "number" && (!Number.isSafeInteger(value) || value < 1 || value > 10000)) ||
        (schema.enum && !schema.enum.includes(value))) invalid("Invalid tool arguments");
    if (["workspace", "base", "model", "scope", "effort", "method", "contract", "job_id", "action", "name", "tier"].includes(key) &&
        typeof value === "string" && value.startsWith("-")) invalid("Option-like argument refused");
    if (Array.isArray(value) && (value.length > 32 || schema.items?.type === "string" && value.some(v => typeof v !== "string" || v.length > 10000))) invalid("Invalid tool arguments");
  }
  if (args.workspace !== undefined && !path.isAbsolute(args.workspace)) invalid("Absolute workspace required");
  for (const key of tool.inputSchema.required ?? []) if (args[key] === undefined && !(key === "task" && args.resume === true)) invalid("Required argument missing");
  const problem = tool.validate?.(args);
  if (problem) invalid(problem);
}

export function createPortDispatch({ root = engineRoot, env = process.env, sanitize = text => text } = {}) {
  let protocol = PROTOCOL_VERSION;
  return async ({ method, params }, { signal, progress }) => {
    if (method === "initialize") {
      protocol = ["2024-11-05", "2025-03-26", "2025-06-18"].includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSION;
      return { protocolVersion: protocol, capabilities: { tools: {} }, serverInfo: { name: "reckon", version: root ? engineVersion(root) : "0.0.0" } };
    }
    if (method === "ping") return {};
    if (method === "tools/list") return { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
    if (method !== "tools/call") { const error = new Error("Method not found"); error.code = -32601; throw error; }
    if (!root) return { content: [{ type: "text", text: engineNotFoundMessage() }], isError: true };
    const tool = TOOL_BY_NAME.get(params?.name);
    if (!tool) invalid("Unknown tool");
    const args = params.arguments ?? {};
    try { validateArgs(tool, args); }
    catch (error) { return { content: [{ type: "text", text: sanitize(error.message) }], isError: true }; }
    const subArgv = tool.buildArgs(args), cwd = workspaceArgs(args)[1];
    if (!tool.noCwd) subArgv.splice(1, 0, "--cwd", cwd);
    const events = !args.background && ["reckon_review", "reckon_adversarial_review", "reckon_rescue"].includes(tool.name);
    if (events) subArgv.splice(1, 0, "--events");
    const run = () => runChild(root, subArgv, { env: { ...env, ...tool.buildEnv?.(args) }, signal, progress, events });
    // Job controls remain usable while a foreground task holds its workspace lock.
    const control = ["reckon_status", "reckon_result", "reckon_cancel", "reckon_steer"].includes(tool.name);
    const { code, out, err } = tool.noCwd || control ? await run() : await inWorkspace(cwd, signal, run);
    const text = sanitize(out.trim() || err.trim() || "(no output)");
    let data;
    if (tool.structured && code === 0) {
      try {
        data = JSON.parse(out);
        const clean = value => typeof value === "string" ? sanitize(value) : Array.isArray(value) ? value.map(clean) :
          value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, v]) => [sanitize(key), clean(v)])) : value;
        data = clean(data);
      } catch { throw new Error("Invalid refinement response"); }
    }
    return { content: [{ type: "text", text: code === 0 ? text : `DeepSeek exited ${code}.\n${text}` }],
      ...(data && protocol >= "2025-06-18" ? { structuredContent: data } : {}), isError: code !== 0 };
  };
}

export async function runMcpPort() {
  const redact = engineRoot ? (await import(pathToFileURL(path.join(engineRoot, "scripts/lib/redact.mjs")))).redactSecrets : text => text;
  const sanitize = text => redact(text, process.env);
  const createDispatch = () => createPortDispatch({ sanitize });
  if (process.env.RECKON_MCP_SOCKET_PORT !== undefined) {
    const raw = process.env.RECKON_MCP_SOCKET_PORT;
    const port = /^\d{1,5}$/.test(raw) ? Number(raw) : -1;
    const server = await listenLoopback({ port, secret: process.env.RECKON_MCP_SOCKET_TOKEN, createDispatch, sanitize });
    process.stderr.write(JSON.stringify({ event: "mcp.socket", host: "127.0.0.1", port: server.port }) + "\n");
    const stop = () => server.close().catch(() => {});
    process.once("SIGTERM", stop); process.once("SIGINT", stop);
  } else {
    const session = createSession({ input: process.stdin, output: process.stdout, dispatch: createDispatch(), sanitize });
    process.once("SIGTERM", session.close); process.once("SIGINT", session.close);
    await session.done;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMcpPort().catch(() => { process.stderr.write("MCP server failed\n"); process.exitCode = 1; });
}
