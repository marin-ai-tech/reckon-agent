// SPDX-License-Identifier: AGPL-3.0-or-later
// MCP server — stdio JSON-RPC 2.0 server that exposes the existing task/review engines
// as MCP tools (reckon_task / reckon_review / read-only reckon_refine). Retains the stdio protocol contract.
// stdout = only JSON-RPC; ALL logging goes to stderr.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { resolveTier, resolveDefaultTier, chooseTierDetailed, applyTier } from "./tiers.mjs";
import { semanticClassifyEnabled, classifyTaskForTier } from "./semantic-classify.mjs";
import { streamChatCompletion } from "./llm.mjs";
import { isProgressToken, progressEmitter } from "./mcp-session.mjs";
import { redactSecrets } from "./redact.mjs";
import { preflightTaskRun, renderPreflight } from "./preflight.mjs";
import { createSession, inWorkspace, listenLoopback } from "./mcp-transport.mjs";
import { runMcpWorker } from "./mcp-worker-client.mjs";
// --- protocol constants -------------------------------------------------------
const PROTOCOL_VERSION = "2024-11-05";
const SERVER_NAME = "reckon";

// Resolve version from the project's package.json (brittle relative path from lib/).
let _version = "0.0.0";
try {
  const pkgPath = fileURLToPath(new URL("../../package.json", import.meta.url));
  _version = JSON.parse(readFileSync(pkgPath, "utf8")).version ?? _version;
} catch {
  // keep default
}
const SERVER_VERSION = _version;

// --- helpers ------------------------------------------------------------------

/** Send a JSON-RPC message to stdout (NO logging to stdout — stderr only). */
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** Create a JSON-RPC 2.0 error object. */
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Create a JSON-RPC 2.0 success result. */
function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

/** Send a notification (no `id` field, no response expected). */
function sendNotification(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

// --- tool input schemas (contract verbatim) -----------------------------------

const TASK_SCHEMA = {
  type: "object",
  properties: {
    prompt:        { type: "string", description: "What to investigate / implement / fix (required)." },
    cwd:           { type: "string", description: "Absolute path of the workspace to operate in (required)." },
    images:        { type: "array", items: { type: "string" }, description: "Optional image paths or http(s) URLs (screenshot, mock-up, photographed error). Transcribed by the vision model into the brief before the run starts. JPEG/PNG/GIF/WebP." },
    write:         { type: "boolean", description: "Allow edits; false = read-only investigation." },
    method:        { type: "string", enum: ["tdd","ddd","bugfix","reproduce","measure","optimize","auto"], description: "Optional methodology." },
    until:         { type: "string", description: "Exit-gate command (loop until it passes)." },
    until_all:     { type: "array", items: { type: "string" }, description: "Named gate chain ('name=cmd')." },
    gate_allow_fail: { type: "array", items: { type: "string" }, description: "Failing tests the operator allows through the gate: a case-insensitive substring or a * glob of the test's printed identity (file, name). A red step passes only when EVERY test it failed matches one; the allowance is printed on the chain trail and the verdict, never subtracted silently." },
    gate_baseline: { type: "boolean", description: "Run the gate chain once before the model's first turn, each step alone, to measure every step into the workspace's gate ledger (v3.175.0): the first log lines say what each step took and whether it was red before the run, and later runs give each step three times its last measured duration as its timeout (never under 120 s) instead of the flat default. A step red at the baseline is named in the footer." },
    max_iterations:{ type: "integer", description: "Edit budget." },
    model:         { type: "string", enum: ["deepseek-v4-pro","deepseek-v4-flash"], description: "Optional model." },
    effort:        { type: "string", enum: ["none","minimal","low","medium","high","xhigh"], description: "Reasoning effort." },
    samples:       { type: "integer", description: "Best-of-N (needs `until` + clean git)." },
    subtasks:      { type: "integer", description: "Boomerang subtask count." },
    tier:          { type: "string", enum: ["quick","deep","campaign","auto"], description: "One-word preset: quick=flash/thinking-off; deep=pro/max+panels; campaign=deep+best-of-3+judges; auto classifies the prompt. Explicit model/effort/env win." },
    patch_only:    { type: "boolean", description: "Patch-never-regenerate: existing files change only via surgical edits; write_file creates new files only. Recommended with resume. Needs write." },
    parity:        { type: "boolean", description: "Cross-backend parity oracle: after the run, mirrored JS↔Python changed pairs run in BOTH runtimes on one fuzz corpus; divergence is a loud advisory even when the gate passed. Executes project code; needs python. Needs write." },
    background:    { type: "boolean", description: "Return a job_id immediately instead of blocking (MVP: declared, not honored)." },
    resume:        { type: "boolean", description: "Continue the prior thread for this cwd." },
    dry_run:       { type: "boolean", description: "Resolve everything the run would — tier and structural floor, gate and whether its program resolves, method, the brief's requirements, rules, trust state of workspace declarations, endpoint and model list — and call no model, spend nothing, write nothing. Returns the report; errors in it mean the run would have failed." }
  },
  required: ["prompt", "cwd"]
};

const REVIEW_SCHEMA = {
  type: "object",
  properties: {
    cwd:           { type: "string", description: "Absolute path of the workspace (required)." },
    model:         { type: "string", description: "Model override for this review only." },
    effort:        { type: "string", enum: ["none","minimal","low","medium","high","xhigh"] },
    base:          { type: "string", description: "Base commit/branch for review." },
    scope:         { type: "string", enum: ["working-tree","branch"], description: "Review scope." },
    adversarial:   { type: "boolean", description: "Adversarial review mode." },
    focus:         { type: "string", description: "Focus text for the review." },
    panel:         { type: "string", enum: ["on","2","3","4","5"], description: "Critic panel for the adversarial review: N parallel lens-scoped critics (correctness/security/regressions/tests/logic), merged with consensus notes. on=3." },
    debate:        { type: "boolean", description: "Adversarial review only: stage a Critic / Defender / Judge debate over the most severe findings (needs RECKON_DEBATE_JUDGE_MODEL, a model other than the critic's and the defender's). The judge only adds lines — verdict, severities and the exit status are unchanged. Prints its call ceiling first." },
    verbose:       { type: "boolean", description: "Include the reviewer's chain-of-thought in the structured result. Off by default: it is several times the size of the review and the CLI hides it too unless --verbose." }
  },
  required: ["cwd"]
};

// v3.166.0 — EACH THING IN A TOOL RESULT IS SAID ONCE. The MVP shipped "text block + structured JSON block", and
// the JSON carried the summary again: measured on a realistic task result, 47 % of what the host's model read was
// the summary repeated; on a review, the text block was the FIRST LINE only, the review sat inside the JSON as an
// escaped string, and the reviewer's chain-of-thought — which the CLI hides unless --verbose — rode along in
// full: 73 % of the result. Every check looked at the SHAPE (the keys are there) and none at the COST (what the
// model reads). The MCP spec's 2025-06-18 revision has `structuredContent` for exactly this split: prose in
// `content`, data in `structuredContent`, neither repeating the other. A host that negotiated an older protocol
// still gets the JSON as a second text block — without the prose inside it.
const SUPPORTED_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18"];
const LATEST_PROTOCOL = "2025-06-18";
const STRUCTURED_CONTENT_SINCE = "2025-06-18";

/** The version to answer `initialize` with: the client's when we support it, else our latest (per the spec). */
export function negotiateProtocol(requested) {
  const v = String(requested ?? "").trim();
  return SUPPORTED_PROTOCOLS.includes(v) ? v : LATEST_PROTOCOL;
}

/** One tool result: the prose the model reads, the data the host can use — said once each. */
export function toolResult(session, { text, data }) {
  const prose = { type: "text", text: String(text ?? "") };
  if (session?.protocolVersion >= STRUCTURED_CONTENT_SINCE) {
    return { content: [prose], structuredContent: data };
  }
  return { content: [prose, { type: "text", text: JSON.stringify(data) }] };
}

/** The one line that makes the prose self-sufficient: the verdict, its reasons, the gate, the edits, the cost. */
export function taskStatusLine({ done, notDoneReasons = [], gate = null, edits = 0, changedFiles = [], iterations = null, costUsdEst = null }) {
  const bits = [done ? "DONE" : `NOT DONE${notDoneReasons.length ? ` (${notDoneReasons.join(", ")})` : ""}`];
  if (gate) bits.push(`gate ${gate.passed ? "passed" : "RED"}${gate.command ? `: ${gate.command}` : ""}${gate.loops ? ` (${gate.loops} loop${gate.loops === 1 ? "" : "s"})` : ""}`);
  bits.push(`${edits} edit${edits === 1 ? "" : "s"} in ${changedFiles.length} file${changedFiles.length === 1 ? "" : "s"}`);
  if (iterations) bits.push(`${iterations} iterations`);
  if (typeof costUsdEst === "number") bits.push(`≈$${costUsdEst.toFixed(2)} est.`);
  return bits.join(" · ");
}

const TOOLS = [
  {
    name: "reckon_refine",
    description: "Prepare a task card or answer its clarification questions. Read-only preparation: never starts the task.",
    inputSchema: { type: "object", properties: {
      task: { type: "string", description: "Original human request; preserve it between rounds." },
      cwd: { type: "string", description: "Absolute workspace path." },
      answers: { type: "array", items: { type: "object", properties: { question: { type: "string" }, answer: { type: "string" } }, required: ["question", "answer"] } },
      model: { type: "string" },
      effort: { type: "string", enum: ["none","minimal","low","medium","high","xhigh"] }
    }, required: ["task", "cwd"] }
  },
  {
    name: "reckon_task",
    description: "Delegate a coding task to DeepSeek — investigate, implement, or fix with honest-gate verification.",
    inputSchema: TASK_SCHEMA
  },
  {
    name: "reckon_review",
    description: "Request a code review from DeepSeek.",
    inputSchema: REVIEW_SCHEMA
  }
];

// --- request routing ----------------------------------------------------------

/**
 * Process a single parsed JSON-RPC request/notification object.
 * `engines` is { executeTaskRun, executeReviewRun } — the real engines injected so
 * tests can mock them.
 * `pendingProgress` is a Map<id, { progressToken, meta }> so we can route
 * progress notifications with the call's progress token.
 */
async function handleMessage(msg, engines, pendingProgress, sendOut, session = { protocolVersion: PROTOCOL_VERSION }) {
  // Notifications — no response
  if (msg.id == null && msg.method != null) {
    if (msg.method === "notifications/initialized") {
      // No response per spec
    }
    return;
  }

  // Requests that need a response
  const id = msg.id;

  switch (msg.method) {
    case "initialize": {
      // Accept initialize even if there's no id (some hosts send it as a notification).
      // v3.166.0: the version is NEGOTIATED — the client's when supported, else our latest — and remembered, so a
      // host that speaks 2025-06-18 gets `structuredContent` and an older one gets the JSON text block.
      session.protocolVersion = negotiateProtocol(msg.params?.protocolVersion);
      const result = {
        protocolVersion: session.protocolVersion,
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        capabilities: { tools: { listChanged: false } }
      };
      if (id != null) sendOut(rpcResult(id, result));
      return;
    }

    case "tools/list": {
      if (id == null) return;
      sendOut(rpcResult(id, { tools: TOOLS }));
      return;
    }

    case "tools/call": {
      if (id == null) return;
      const params = msg.params ?? {};
      const toolName = params.name;
      const args = params.arguments ?? {};

      // PORT-4: validate before dispatch; token0 and the empty string are valid opaque identifiers.
      const meta = params._meta;
      if (meta != null && (typeof meta !== "object" || Array.isArray(meta) ||
          Object.hasOwn(meta, "progressToken") && !isProgressToken(meta.progressToken))) {
        sendOut(rpcError(id, -32602, "Invalid progress metadata"));
        return;
      }
      pendingProgress.set(id, { progressToken: meta?.progressToken, meta });

      try {
        if (toolName === "reckon_refine") {
          if (typeof args.task!=="string"||!args.task.trim()||args.task.length>100000||typeof args.cwd!=="string"||!path.isAbsolute(args.cwd)||
              (args.model!=null&&(typeof args.model!=="string"||args.model.length>200))||
              (args.answers!=null&&(!Array.isArray(args.answers)||args.answers.length>8||args.answers.some(a=>!a||typeof a.question!=="string"||typeof a.answer!=="string")||JSON.stringify(args.answers).length>32000))) {
            const error=new Error("reckon_refine requires a bounded task, absolute cwd and optional question/answer array");error.code=-32602;throw error;
          }
          if(typeof engines.computeRefine!=="function")throw new Error("Refinement service unavailable");
          const data=await engines.computeRefine({cwd:args.cwd,model:args.model,effort:args.effort,...(args.answers?{answers:JSON.stringify(args.answers)}:{})},[args.task]);
          sendOut(rpcResult(id,toolResult(session,{text:`refine: ${data.status} (round ${data.round})`,data})));
        } else if (toolName === "reckon_task") {
          const result = await handleReckonTask(id, args, engines, pendingProgress, sendOut, session);
          sendOut(rpcResult(id, result));
        } else if (toolName === "reckon_review") {
          const result = await handleReckonReview(id, args, engines, pendingProgress, sendOut, session);
          sendOut(rpcResult(id, result));
        } else {
          sendOut(rpcError(id, -32601, `Unknown tool: ${toolName}`));
        }
      } catch (err) {
        // isError is used for real failures (bad args, engine error), not honest NOT-DONE.
        const message = err instanceof Error ? err.message : String(err);
        const code = err instanceof Error && err.code != null ? err.code : -32000;
        sendOut(rpcError(id, code, message));
      } finally {
        pendingProgress.delete(id);
      }
      return;
    }

    default: {
      if (id != null) sendOut(rpcError(id, -32601, `Method not found: ${msg.method}`));
    }
  }
}

// --- progress notifications ---------------------------------------------------

/**
 * Create an onProgress callback for a specific tool call. Emits
 * `notifications/progress` carrying the call's progressToken from _meta.
 */
const progressSenders = new WeakMap();
export function makeProgressSender(callId, pendingProgress, sendOut) {
  // v3.178.0 (agent-event-stream): typed-only empty-message events are for the events file, not an empty
  // progress sentence. The shared sender retains that rule and excludes model message bodies altogether.
  const owner = pendingProgress.get(callId);
  if (!owner || !isProgressToken(owner.progressToken)) return () => false;
  if (progressSenders.has(owner)) return progressSenders.get(owner);
  const sender = progressEmitter({ token: owner.progressToken,
    isActive: () => pendingProgress.get(callId) === owner,
    send: sendOut, sanitize: text => redactSecrets(text) });
  progressSenders.set(owner, sender);
  return sender;
}

// --- tool handlers ------------------------------------------------------------

async function handleReckonTask(callId, args, engines, pendingProgress, sendOut, session = { protocolVersion: PROTOCOL_VERSION }) {
  const { executeTaskRun, resolveGateChain } = engines;
  // resolveGateChain is optional — only needed when until/until_all are set
  const _resolveGateChain = typeof resolveGateChain === 'function' ? resolveGateChain : null;
  if (!args.prompt && !args.resume) {
    const err = new Error("prompt is required for reckon_task");
    err.code = -32602; // Invalid params
    throw err;
  }
  if (!args.cwd) {
    const err = new Error("cwd is required for reckon_task");
    err.code = -32602;
    throw err;
  }
  // FX#3: the engine runs git/gate commands relative to cwd. A relative cwd would resolve against the
  // SERVER's process.cwd() (the MCP host's launch dir), not the caller's intent — silently wrong directory.
  // Require an absolute path so the target workspace is unambiguous across hosts.
  if (!path.isAbsolute(args.cwd)) {
    const err = new Error(`cwd must be an absolute path for reckon_task (got: ${args.cwd})`);
    err.code = -32602;
    throw err;
  }

  const onProgress = makeProgressSender(callId, pendingProgress, sendOut);

  // Build per-call env overlay: map samples/subtasks/parity to RECKON_SAMPLES/RECKON_SUBTASKS/RECKON_PARITY_CHECK
  const envOverlay = { ...process.env };
  if (args.samples != null) {
    envOverlay.RECKON_SAMPLES = String(args.samples);
  }
  if (args.subtasks != null) {
    envOverlay.RECKON_SUBTASKS = String(args.subtasks);
  }
  // QA §M symmetry: gate on write like the port server does — the oracle runs off a write run's
  // changed files anyway (the companion write-gates it), so a read-only call gets no spurious env.
  if (args.parity && args.write) {
    envOverlay.RECKON_PARITY_CHECK = "1";
  }

  // Tier preset (one word instead of a flag combo) — same non-destructive semantics as the CLI's
  // --tier: explicit model/effort args and already-set env win; "auto" classifies the prompt text.
  let model = args.model ?? null;
  let effort = args.effort ?? null;
  let mcpEntrySemantics = null;
  // v3.160.0: a host that named no tier gets RECKON_TIER_DEFAULT's (unset = none, as always).
  const tierArg = args.tier ?? resolveDefaultTier(envOverlay);
  const tierFromDefault = !args.tier && tierArg != null;
  let tierDecision = null;
  let deferredResolution = null;
  if (tierArg) {
    let requested;
    try {
      requested = resolveTier(tierArg);
    } catch (e) {
      const err = new Error(e?.message ?? "Unknown tier.");
      err.code = -32602;
      throw err;
    }
    // v3.188.0 (continuity sweep): a resume's latest turn cannot choose its tier before the original ask,
    // saved human criteria and chain spend are restored. Reuse common preparation; no entry-time provider call.
    if (args.resume && requested === "auto" && !args.dry_run) {
      deferredResolution = { tier: true, fromDefault: tierFromDefault, meaning: semanticClassifyEnabled(envOverlay) };
    } else {
      // FEATURE (semantic classification, phase 2): tier `auto` consumes the LLM-judged meaning too —
      // classify once here (bounded 15s, fail-open to the regex router) and reuse the SAME profile
      // downstream via request.semantics so executeTaskRun makes no second call.
      // v3.144.0 (harness, items36): this is the one place the tier decision was never revisited — a declined
      // classification fell into the keyword router, which defaults to `deep`, and applyTier wrote model, effort
      // and budget on that basis with no line anywhere. The classification now gets a second call when the first
      // declines the tier, and the decision is logged with the router that made it.
      let tierDeclined = false;
      let tierCalls = 0;
      // v3.162.0: a dry run calls no model — the meaning classifier included.
      if (requested === "auto" && !args.dry_run && semanticClassifyEnabled(process.env)) {
        try {
          const attempt = await classifyTaskForTier({
            taskText: args.prompt,
            call: (messages) => streamChatCompletion({ messages, thinking: { type: "disabled" }, maxTokens: 300, timeoutMs: 15_000 })
          });
          mcpEntrySemantics = attempt.semantics;
          tierDeclined = attempt.declined;
          tierCalls = attempt.calls;
        } catch {
          mcpEntrySemantics = null;
        }
      }
      const chosen = requested === "auto" ? chooseTierDetailed(args.prompt, mcpEntrySemantics) : { tier: requested, source: "operator" };
      const tierKey = chosen.tier;
      const applied = applyTier(tierKey, { model, effort, env: envOverlay });
      model = applied.model;
      effort = applied.effort;
      tierDecision = { tier: tierKey, source: chosen.source, floor: chosen.floor ?? null, fromDefault: tierFromDefault, requestedAuto: requested === "auto" };
      if (requested === "auto" && !args.dry_run) {
        const floored = chosen.floor ? `, raised to ${chosen.floor.tier} by the structure: ${chosen.floor.why}` : "";
        const how =
          chosen.source === "meaning"
            ? `chosen by meaning${tierCalls > 1 ? ", on the second call" : ""}${floored}`
            : tierCalls === 0
              ? `chosen by KEYWORDS: the meaning classifier is off — RECKON_SEMANTIC_CLASSIFY=0${floored}`
              : `chosen by KEYWORDS: the meaning classifier declined the tier${tierDeclined && tierCalls > 1 ? " twice" : ""}${floored}`;
        process.stderr.write(`[reckon] tier ${tierKey} (auto — ${how})${tierFromDefault ? " [RECKON_TIER_DEFAULT]" : ""}${applied.envApplied.length ? ` | ${applied.envApplied.join(" ")}` : ""}\n`);
      }
    }
  }

  // Resolve gate chain from until/until_all using the injected resolver.
  let gateChain = null;
  if (_resolveGateChain && (args.until || (Array.isArray(args.until_all) && args.until_all.length > 0))) {
    gateChain = _resolveGateChain({ untilAll: args.until_all, until: args.until }, envOverlay);
  }

  const request = {
    cwd: args.cwd,
    prompt: args.prompt ?? "",
    images: Array.isArray(args.images) ? args.images : [],
    write: Boolean(args.write),
    patchOnly: Boolean(args.patch_only),
    method: args.method ?? null,
    effort,
    model,
    maxIterations: args.max_iterations ?? null,
    resumeLast: Boolean(args.resume),
    gateChain,
    gateAllowFail: Array.isArray(args.gate_allow_fail) ? args.gate_allow_fail.map((p) => String(p ?? "")) : [],
    gateBaseline: Boolean(args.gate_baseline), // v3.175.0 (R4); RECKON_GATE_BASELINE=1 in the env implies it too
    ...(deferredResolution ? { deferredResolution } : {}),
    semantics: mcpEntrySemantics, // phase 2: reuse the entry classification — no second call
    onProgress,
    env: envOverlay
  };

  // v3.162.0 (adopted from coddy-agent): `dry_run` resolves everything the run would and calls no model — the
  // text report plus the structured findings, `is_error` only when the host misused the call, never for a
  // finding (a finding is the answer the host asked for).
  if (args.dry_run) {
    const preflight = typeof engines.preflightTaskRun === "function" ? engines.preflightTaskRun : preflightTaskRun;
    const result = await preflight({ ...request, workspaceRoot: args.cwd, tier: tierDecision, autoApplied: [] }, { env: envOverlay });
    // The findings ARE the rendered text; the data carries the counts and the structured report, not the lines
    // again — and the brief's parts, prose-length strings the text already lists, travel as a count (the guard in
    // mcp-said-once.test.mjs caught them riding twice on the first draft).
    const report = result.report && typeof result.report === "object" ? { ...result.report } : {};
    if (report.brief && typeof report.brief === "object") report.brief = { ...report.brief, parts: Array.isArray(report.brief.parts) ? report.brief.parts.length : report.brief.parts };
    return toolResult(session, { text: renderPreflight(result), data: { dry_run: true, ok: result.ok, counts: result.counts, report } });
  }

  const result = await executeTaskRun(request);

  // FX review: executeTaskRun returns { exitStatus, payload:{…}, summary, iterations }. The cost/edit/gate
  // fields are NESTED in `.payload` (editsApplied / touchedFiles / gate / paging / costLine), NOT top-level;
  // only `summary` and `iterations` are top-level. Reading them at the top level returned empty values on a
  // real run, and `done` was derived from the gate alone.
  const p = result.payload ?? {};
  // FX#1: `done` is the engine's AUTHORITATIVE verdict — exitStatus 0 means delivered AND tests satisfied AND
  // gate (if any) green AND not out of time. Deriving it from gate-only reported FALSE-DONE on a no-gate run.
  // (reckon-office Z14/Z21: for two releases this sentence was true of the DOC and not of the code — the gate was
  // absent from the exit status, so a RED gate reported done. buildRunVerdict now makes the contract real.)
  const done = result.exitStatus === 0;
  const edits = p.editsApplied ?? p.survivingEdits ?? p.edits ?? 0;
  const changedFiles = [...new Set([...(p.touchedFiles ?? []), ...(p.diskChangedFiles ?? [])])];
  const gate = p.gate ?? null;
  const iterations = result.iterations ?? null;
  const costUsdEst = typeof p.costUsdEst === "number" ? p.costUsdEst : null;
  // FX#4: do NOT fabricate a default (the old default hard-coded focusChain:1) — report real counts or zeros.
  const reliability = p.reliability ?? { fuzzyEdits: 0, focusChainInjections: 0, distillations: 0, restoreFiles: 0 };
  const paging = p.paging ?? { reads: 0, counted: 0, searches: 0 };

  const summary = result.summary ?? p.rawOutput ?? "";

  // FEEDBACK (reckon-office §6.6 #1): `done: false` with nothing saying why is the same unreadable verdict the
  // field report kept hitting. The engine now computes ONE verdict (gate included) and names every reason — pass
  // both through, so an MCP client can render "not done BECAUSE …" instead of a bare boolean.
  const notDoneReasons = Array.isArray(p.verdict?.reasons) ? p.verdict.reasons.map((r) => r.code) : [];
  const gateData = gate ? { passed: gate.passed, command: gate.command ?? null, loops: gate.loops ?? 0 } : null;
  // v3.166.0: the prose is what a CLI user reads — the engine's RENDERED result: the model's whole final message,
  // the recorded changes, the verdict and its reasons, the footer, the next steps. Until now the MCP host got
  // `result.summary`, which is the final message's FIRST LINE (the engine keeps it for job titles), so the
  // report a task ends with never reached an MCP host at all — and that line was then repeated inside the JSON.
  // Without a rendered result (a bare engine that returns only a summary) the prose is a status line plus the
  // summary, self-sufficient on its own. The data carries the fields and never the prose.
  const summaryText = typeof summary === "string" ? summary : JSON.stringify(summary);
  const rendered = typeof result.rendered === "string" && result.rendered.trim() ? result.rendered.trimEnd() : null;
  const text = rendered ?? `${taskStatusLine({ done, notDoneReasons, gate: gateData, edits, changedFiles, iterations, costUsdEst })}\n\n${summaryText}`.trimEnd();
  return toolResult(session, {
    text,
    data: {
      done,
      not_done_reasons: notDoneReasons,
      changed_files: changedFiles,
      edits,
      gate: gateData,
      iterations,
      cost_usd_est: costUsdEst,
      reliability,
      paging
    }
  });
}

async function handleReckonReview(callId, args, engines, pendingProgress, sendOut, session = { protocolVersion: PROTOCOL_VERSION }) {
  const { executeReviewRun } = engines;
  if (!args.cwd) {
    const err = new Error("cwd is required for reckon_review");
    err.code = -32602;
    throw err;
  }
  if (!path.isAbsolute(args.cwd)) {
    const err = new Error(`cwd must be an absolute path for reckon_review (got: ${args.cwd})`);
    err.code = -32602;
    throw err;
  }

  const onProgress = makeProgressSender(callId, pendingProgress, sendOut);

  // Map focus → focusText. `panel` rides a per-call env overlay (the engine reads RECKON_REVIEW_PANEL
  // from request.env), so one host can run panel and single reviews side by side.
  const reviewEnv = args.panel != null ? { ...process.env, RECKON_REVIEW_PANEL: String(args.panel) } : undefined;
  const request = {
    cwd: args.cwd,
    base: args.base ?? null,
    scope: args.scope ?? null,
    focusText: args.focus ?? "",
    model: args.model ?? null,
    effort: args.effort ?? null,
    reviewName: args.adversarial ? "Adversarial Review" : "Review",
    debate: args.adversarial === true && args.debate === true, // v3.177.0 (review-debate): only the adversarial review has findings to contest
    onProgress,
    ...(reviewEnv ? { env: reviewEnv } : {})
  };

  const payload = await executeReviewRun(request);

  // executeReviewRun returns: { exitStatus, threadId, turnId, payload, rendered, summary, … }
  // Accept both wrapped { payload: {...} } and direct return of findings object.
  const reviewPayload = (payload && typeof payload.payload === 'object' && !Array.isArray(payload.payload))
    ? payload.payload
    : (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {});
  // v3.166.0: the prose is the WHOLE rendered review (it used to be its first line, with the review itself
  // inside the JSON as an escaped string); the data is the payload without the review text and without the
  // reviewer's chain-of-thought unless `verbose` asked for it — the CLI hides that too unless --verbose.
  const reviewText = payload.rendered ?? reviewPayload.reckon?.stdout ?? reviewPayload.summary ?? payload.summary ?? "";
  const text = typeof reviewText === "string" ? reviewText : JSON.stringify(reviewText);
  const data = { ...reviewPayload };
  if (data.reckon && typeof data.reckon === "object") {
    const { stdout: _stdout, reasoning, ...rest } = data.reckon;
    data.reckon = args.verbose ? { ...rest, reasoning } : rest;
  }
  if (typeof data.summary === "string" && text.includes(data.summary)) delete data.summary;
  return toolResult(session, { text, data });
}

// --- stdio loop ---------------------------------------------------------------

// PORT-4: keep the exact legacy argument/result adapter inside the owned worker. Protocol-only frames
// stay in the parent; preparation, classification, provider calls and commands all remain cancellable.
export async function dispatchMcpFrame(message, engines, session, notify = () => {}) {
  let response;
  await handleMessage(message, engines, new Map(), value => {
    if (value.id !== undefined) response = value;
    else notify(value);
  }, session);
  return response;
}

export function createEngineDispatch() {
  const session = { protocolVersion: PROTOCOL_VERSION };
  return async (message, context) => {
    if (message.method === "ping") return {};
    if (message.method !== "tools/call") {
      const response = await dispatchMcpFrame(message, {}, session);
      if (response?.error) { const error = new Error(response.error.message); error.code = response.error.code; throw error; }
      return response?.result;
    }
    const tool = TOOLS.find(tool => tool.name === message.params?.name);
    const args = message.params?.arguments ?? {};
    const invalid = () => { const error = new Error("Invalid tool arguments"); error.code = -32602; throw error; };
    if (!tool || !args || typeof args !== "object" || Array.isArray(args)) invalid();
    for (const [key, value] of Object.entries(args)) {
      const schema = tool.inputSchema.properties[key];
      if (!schema || (schema.type === "array" ? !Array.isArray(value) : schema.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== schema.type) ||
          schema.enum && !schema.enum.includes(value) || typeof value === "string" && (value.length > 100000 || value.includes("\0")) ||
          Array.isArray(value) && (value.length > 32 || schema.items?.type === "string" && value.some(v => typeof v !== "string" || v.length > 100000))) invalid();
    }
    const cwd = message.params?.arguments?.cwd;
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) {
      const error = new Error("Absolute cwd required"); error.code = -32602; throw error;
    }
    return inWorkspace(cwd, context.signal, () => runMcpWorker(message, session.protocolVersion, context));
  };
}

async function runProductionMcp() {
  const sanitize = text => redactSecrets(text);
  if (process.env.RECKON_MCP_SOCKET_PORT !== undefined) {
    const raw = process.env.RECKON_MCP_SOCKET_PORT;
    const port = /^\d{1,5}$/.test(raw) ? Number(raw) : -1;
    const server = await listenLoopback({ port, secret: process.env.RECKON_MCP_SOCKET_TOKEN, createDispatch: createEngineDispatch, sanitize });
    process.stderr.write(JSON.stringify({ event: "mcp.socket", host: "127.0.0.1", port: server.port }) + "\n");
    const stop = () => server.close().catch(() => {});
    process.once("SIGTERM", stop); process.once("SIGINT", stop);
    return;
  }
  const session = createSession({ input: process.stdin, output: process.stdout, dispatch: createEngineDispatch(), sanitize });
  process.once("SIGTERM", session.close); process.once("SIGINT", session.close);
  return session.done;
}

/**
 * Run the MCP server stdio loop. Reads newline-delimited JSON-RPC from stdin,
 * writes responses/notifications to stdout. All logging goes to stderr.
 *
 * @param {object} engines - { executeTaskRun, executeReviewRun }
 */
/**
 * Run the MCP server stdio loop. For testability, accepts optional stdin/stdout
 * streams; defaults to process.stdin / process.stdout (with stderr-only logging).
 *
 * @param {object} engines - { executeTaskRun, executeReviewRun, resolveGateChain }
 * @param {object} [opts]
 * @param {NodeJS.ReadableStream} [opts.stdin] - override stdin (for testing)
 * @param {NodeJS.WritableStream} [opts.stdout] - override stdout (for testing)
 * @returns {Promise<object>} resolves with { remaining:String } buffer when server finishes
 */
export async function runMcpServer(engines, opts = {}) {
  if (!opts.stdin) return runProductionMcp();
  const stdin = opts.stdin ?? process.stdin;
  const stdout = opts.stdout ?? process.stdout;
  const isTest = !!opts.stdin; // when injected, don't process.exit

  const pendingProgress = new Map();

  const log = (...args) => process.stderr.write(args.join(" ") + "\n");

  log(`[reckon-mcp-server] starting (v${SERVER_VERSION})`);

  /** Overridden send that writes to the chosen stdout. */
  const sendOut = (message) => {
    stdout.write(`${JSON.stringify(message)}\n`);
  };

  let buffer = "";

  stdin.setEncoding("utf8");

  // Track in-flight work so tests can await completion before reading stdout
  const inFlight = new Set();
  // v3.166.0: what this client negotiated at `initialize` — decides the result shape (structuredContent or not).
  const session = { protocolVersion: PROTOCOL_VERSION };
  // FX#2: process messages STRICTLY SERIALLY (design §2). The engines mutate the working tree (git, gate
  // commands, edits) under a single cwd; two concurrent tools/call runs would race on git state and produce
  // a corrupt patch. Chaining each message onto a tail promise guarantees one runs to completion before the
  // next starts, while preserving arrival order. (initialize/tools/list complete instantly, so the serial
  // queue costs nothing for the lightweight frames a host sends at startup.)
  let queueTail = Promise.resolve();

  const processLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      log(`[reckon-mcp-server] ignoring non-JSON input: ${trimmed.slice(0, 200)}`);
      return;
    }
    queueTail = queueTail.then(() =>
      handleMessage(msg, engines, pendingProgress, sendOut, session).catch((err) => {
        log(`[reckon-mcp-server] unhandled error: ${err?.message ?? err}`);
      })
    );
    const promise = queueTail;
    inFlight.add(promise);
    promise.finally(() => inFlight.delete(promise));
  };

  stdin.on("data", (chunk) => {
    buffer += chunk.toString();
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      processLine(line);
    }
  });

  if (!isTest) {
    // Keep the event loop alive with a no-op interval
    const keepAlive = setInterval(() => {}, 60_000);

    const shutdown = () => {
      log("[reckon-mcp-server] shutting down");
      clearInterval(keepAlive);
      // Flush any remaining buffer content
      if (buffer.trim()) {
        processLine(buffer);
        buffer = "";
      }
      stdin.destroy();
      setTimeout(() => process.exit(0), 500);
    };

    stdin.on("end", shutdown);
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);

    // Return a promise that never resolves (server runs until shutdown)
    return new Promise(() => {});
  }

  // Test path: return a promise that resolves when stdin ends AND all in-flight work completes
  return new Promise((resolve) => {
    stdin.on("end", async () => {
      log("[reckon-mcp-server] stdin ended (test mode)");
      // Flush any remaining buffer content
      if (buffer.trim()) {
        processLine(buffer);
        buffer = "";
      }
      // Wait for all in-flight handleMessage promises to settle
      while (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
      resolve({ remaining: buffer });
    });
  });
}
