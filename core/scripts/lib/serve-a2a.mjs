// SPDX-License-Identifier: AGPL-3.0-or-later
// serve-a2a (D2/D3/D6/D7): the A2A 1.0 surface of `reckon serve` — the Agent Card, the JSON-RPC methods and the SSE
// streams. Pinned to A2A 1.0 (ProtoJSON: camelCase fields, SCREAMING_SNAKE enum strings, a Part is exactly one of
// text | raw | url | data and carries no `kind`). Everything a method needs from Reckon goes through TaskStore.
import path from "node:path";

import { TASK_STATE, TaskError, isTerminal, newContextId } from "./serve-tasks.mjs";
import { matchWorkspace, SERVE_WORKSPACES_ENV } from "./serve-workspaces.mjs";
import { pendingSteering } from "./inbox.mjs";

export const A2A_VERSION = "1.0";

const ERROR_REASONS = {
  [-32001]: "TASK_NOT_FOUND",
  [-32002]: "TASK_NOT_CANCELABLE",
  [-32003]: "PUSH_NOTIFICATION_NOT_SUPPORTED",
  [-32004]: "UNSUPPORTED_OPERATION",
  [-32005]: "CONTENT_TYPE_NOT_SUPPORTED",
  [-32009]: "VERSION_NOT_SUPPORTED"
};

export function rpcError(id, code, message) {
  const reason = ERROR_REASONS[code];
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(reason ? { data: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "a2a-protocol.org" }] } : {}) }
  };
}

const fail = (code, message) => {
  throw new TaskError(code, message);
};

// ── the card ──────────────────────────────────────────────────────────────────────────────────────────────────────
const SKILLS = [
  {
    id: "rescue",
    name: "Rescue (implement or fix)",
    description: "Hand Reckon a coding task in an allowed workspace. With metadata.reckon.until it keeps working until that command passes, then reports DONE or NOT DONE with named reasons.",
    tags: ["coding", "fix", "implement", "verification"],
    examples: ["Fix the failing date parser test", "Add input validation to the signup form; until: npm test"]
  },
  {
    id: "review",
    name: "Review",
    description: "A read-only review of the working tree or of a branch against metadata.reckon.base; the message text is the focus.",
    tags: ["review", "read-only"],
    examples: ["Review my changes for correctness"]
  },
  {
    id: "adversarial-review",
    name: "Adversarial review",
    description: "A read-only review by independent critics looking for what breaks; the message text is the focus.",
    tags: ["review", "adversarial", "read-only"],
    examples: ["Try to break the new cache invalidation"]
  }
];

// serve-bind: `baseUrl` is the origin of the listener the card was fetched on, so a client on the bridge is told the
// bridge address and a local client the loopback one. `port` alone still means loopback.
export function buildAgentCard({ port, version, baseUrl = `http://127.0.0.1:${port}` }) {
  return {
    name: "Reckon",
    description: "A local coding agent that finishes when a check you name passes, and says DONE or NOT DONE with the reasons.",
    version: String(version),
    provider: { organization: "marin-ai technologies", url: "https://github.com/marin-ai-tech" },
    documentationUrl: "https://github.com/marin-ai-tech/reckon-agent",
    supportedInterfaces: [{ url: `${baseUrl}/a2a/v1`, protocolBinding: "JSONRPC", protocolVersion: A2A_VERSION }],
    capabilities: { streaming: true, pushNotifications: false, extendedAgentCard: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "Bearer" } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    skills: SKILLS
  };
}

// ── arguments (D3) ───────────────────────────────────────────────────────────────────────────────────────────────
const ENUMS = {
  skill: ["rescue", "review", "adversarial-review"],
  tier: ["quick", "deep", "campaign", "auto"],
  effort: ["none", "minimal", "low", "medium", "high", "xhigh"]
};
const RESCUE_ONLY = new Set(["until", "untilAll", "method", "tier", "readOnly"]);
const REVIEW_ONLY = new Set(["base", "focus"]);
const ARG_KEYS = new Set(["skill", "cwd", "until", "untilAll", "method", "tier", "model", "effort", "readOnly", "base", "focus"]);
const MAX_TEXT = 100_000;

function boundedString(name, value, max, re = null) {
  if (typeof value !== "string" || !value.trim() || value.length > max || (re && !re.test(value))) {
    fail(-32602, `metadata.reckon.${name} must be a non-empty string of at most ${max} characters${re ? " in the expected form" : ""}`);
  }
  return value;
}

export function validateArgs(raw) {
  if (raw == null) return { skill: "rescue" };
  if (typeof raw !== "object" || Array.isArray(raw)) fail(-32602, "metadata.reckon must be an object");
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!ARG_KEYS.has(key)) fail(-32602, `metadata.reckon.${key} is not a known argument`);
    if (value === undefined || value === null) continue;
    switch (key) {
      case "skill":
      case "tier":
      case "effort":
        if (!ENUMS[key].includes(value)) fail(-32602, `metadata.reckon.${key} must be one of ${ENUMS[key].join(", ")}`);
        out[key] = value;
        break;
      case "cwd":
        boundedString(key, value, 4096);
        if (!path.isAbsolute(value)) fail(-32602, "metadata.reckon.cwd must be an absolute path");
        out.cwd = value;
        break;
      case "until":
        out.until = boundedString(key, value, 4000);
        break;
      case "untilAll": {
        if (typeof value !== "object" || Array.isArray(value)) fail(-32602, "metadata.reckon.untilAll must be an object of {name: command}");
        const entries = Object.entries(value);
        if (entries.length === 0 || entries.length > 8) fail(-32602, "metadata.reckon.untilAll takes 1 to 8 named commands");
        out.untilAll = {};
        for (const [name, command] of entries) {
          if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) fail(-32602, `metadata.reckon.untilAll name "${name.slice(0, 80)}" must be letters, digits, '_', '.' or '-'`);
          out.untilAll[name] = boundedString(`untilAll.${name}`, command, 4000);
        }
        break;
      }
      case "method":
        out.method = boundedString(key, value, 64, /^[a-z][a-z0-9-]*$/);
        break;
      case "model":
        out.model = boundedString(key, value, 200, /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/);
        break;
      case "readOnly":
        if (typeof value !== "boolean") fail(-32602, "metadata.reckon.readOnly must be a boolean");
        out.readOnly = value;
        break;
      case "base":
        out.base = boundedString(key, value, 200, /^[A-Za-z0-9_./@^~{}][^\s]*$/);
        break;
      case "focus":
        out.focus = boundedString(key, value, 32_000);
        break;
      default:
        break;
    }
  }
  out.skill = out.skill ?? "rescue";
  const misplaced = Object.keys(out).filter((k) => (out.skill === "rescue" ? REVIEW_ONLY : RESCUE_ONLY).has(k));
  if (misplaced.length) fail(-32602, `metadata.reckon.${misplaced[0]} does not apply to the ${out.skill} skill`);
  if (out.readOnly && (out.until || out.untilAll)) fail(-32602, "metadata.reckon.until / untilAll run the agent until a command passes, which needs writes; drop readOnly");
  if (out.until && out.untilAll) fail(-32602, "give either metadata.reckon.until or metadata.reckon.untilAll");
  return out;
}

const PART_KEYS = new Set(["text", "raw", "url", "data", "metadata", "filename", "mediaType"]);
const MESSAGE_KEYS = new Set(["messageId", "role", "parts", "contextId", "taskId", "metadata", "extensions", "referenceTaskIds"]);

/** Validate a client Message; returns its text and the reckon arguments it carries (metadata or a data part). */
export function readMessage(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) fail(-32602, "params.message is required");
  for (const key of Object.keys(message)) if (!MESSAGE_KEYS.has(key)) fail(-32602, `message.${key} is not an A2A 1.0 Message field`);
  if (typeof message.messageId !== "string" || !message.messageId || message.messageId.length > 200) fail(-32602, "message.messageId is required");
  if (message.role !== "ROLE_USER") fail(-32602, "message.role must be ROLE_USER");
  for (const key of ["taskId", "contextId"]) {
    if (message[key] !== undefined && (typeof message[key] !== "string" || !message[key] || message[key].length > 200)) fail(-32602, `message.${key} must be a non-empty string`);
  }
  if (!Array.isArray(message.parts) || message.parts.length === 0 || message.parts.length > 32) fail(-32602, "message.parts must hold 1 to 32 parts");
  if (message.metadata !== undefined && (typeof message.metadata !== "object" || message.metadata === null || Array.isArray(message.metadata))) fail(-32602, "message.metadata must be an object");
  const texts = [];
  let dataArgs;
  for (const part of message.parts) {
    if (!part || typeof part !== "object" || Array.isArray(part)) fail(-32602, "every part must be an object");
    for (const key of Object.keys(part)) if (!PART_KEYS.has(key)) fail(-32602, `part.${key} is not an A2A 1.0 Part field`);
    const contents = ["text", "raw", "url", "data"].filter((k) => part[k] !== undefined);
    if (contents.length !== 1) fail(-32602, "a part holds exactly one of text, raw, url or data");
    const kind = contents[0];
    if (kind === "raw" || kind === "url") fail(-32005, `${kind} parts are not supported; send text (and arguments as a data part or metadata.reckon)`);
    if (kind === "text") {
      if (typeof part.text !== "string") fail(-32602, "part.text must be a string");
      texts.push(part.text);
    } else {
      const data = part.data;
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some((k) => k !== "reckon")) {
        fail(-32005, "a data part is accepted only as {reckon: {...arguments}}");
      }
      if (dataArgs !== undefined) fail(-32602, "send the arguments once");
      dataArgs = data.reckon;
    }
  }
  const text = texts.join("\n\n");
  if (text.length > MAX_TEXT) fail(-32602, `the message text is longer than ${MAX_TEXT} characters`);
  const metaArgs = message.metadata?.reckon;
  if (metaArgs !== undefined && dataArgs !== undefined) fail(-32602, "send the arguments in metadata.reckon or in a data part, not both");
  const rawArgs = metaArgs ?? dataArgs;
  return { text, rawArgs, hasArgs: rawArgs !== undefined };
}

function readHistoryLength(value) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 0) fail(-32602, "historyLength must be a non-negative integer");
  return value;
}

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener?.("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  });

/** Wait until the task is terminal or asks a question other than the one this call just answered. */
async function settle(store, rec, { skipQuestionId = null, signal, pollMs = 400 } = {}) {
  for (;;) {
    store.refresh(rec);
    if (isTerminal(rec.state)) return;
    if (rec.state === TASK_STATE.INPUT_REQUIRED && rec.questionId !== skipQuestionId) return;
    if (signal?.aborted) return;
    await sleep(pollMs, signal);
  }
}

function statusUpdate(rec, status) {
  return { statusUpdate: { taskId: rec.taskId, contextId: rec.contextId, status } };
}

/** The stream of one task (D7): the task first, then status and artifact updates; closes at terminal or INPUT_REQUIRED. */
export async function* streamTask(store, rec, { signal, skipQuestionId = null, pollMs = 300, viewOptions = {} } = {}) {
  store.refresh(rec);
  yield { task: store.view(rec, viewOptions) };
  let lastState = rec.state;
  let lastText = rec.statusText;
  let lastEmit = Date.now();
  let sawWorking = rec.state === TASK_STATE.WORKING;
  if (isTerminal(rec.state)) return;
  if (rec.state === TASK_STATE.INPUT_REQUIRED && rec.questionId !== skipQuestionId) return;
  while (!signal?.aborted) {
    await sleep(pollMs, signal);
    if (signal?.aborted) return;
    store.refresh(rec);
    const view = store.view(rec, { historyLength: 0 });
    if (rec.state !== lastState || (rec.state === TASK_STATE.INPUT_REQUIRED && rec.questionId !== skipQuestionId)) {
      if (isTerminal(rec.state)) {
        // A run that went from queued to finished between two polls did work; say when it started.
        if (!sawWorking && rec.startedAt && rec.state !== TASK_STATE.CANCELED) {
          yield statusUpdate(rec, { state: TASK_STATE.WORKING, message: { messageId: `${rec.taskId}-started`, role: "ROLE_AGENT", taskId: rec.taskId, contextId: rec.contextId, parts: [{ text: "Working", mediaType: "text/plain" }] }, timestamp: rec.startedAt });
        }
        for (const artifact of rec.artifacts ?? []) {
          yield { artifactUpdate: { taskId: rec.taskId, contextId: rec.contextId, artifact, append: false, lastChunk: true } };
        }
        yield statusUpdate(rec, view.status);
        return;
      }
      yield statusUpdate(rec, view.status);
      lastEmit = Date.now();
      lastState = rec.state;
      lastText = rec.statusText;
      if (rec.state === TASK_STATE.WORKING) sawWorking = true;
      if (rec.state === TASK_STATE.INPUT_REQUIRED) return;
      continue;
    }
    // Progress inside WORKING: one status update per second at most (the job's phase and its latest log line).
    if (rec.state === TASK_STATE.WORKING && rec.statusText !== lastText && Date.now() - lastEmit >= 1000) {
      yield statusUpdate(rec, view.status);
      lastEmit = Date.now();
      lastText = rec.statusText;
    }
  }
}

const PUSH_METHODS = new Set(["CreateTaskPushNotificationConfig", "GetTaskPushNotificationConfig", "ListTaskPushNotificationConfigs", "DeleteTaskPushNotificationConfig"]);
const TASK_STATES = new Set(Object.values(TASK_STATE).concat(["TASK_STATE_REJECTED", "TASK_STATE_AUTH_REQUIRED"]));

function findTask(store, id) {
  if (typeof id !== "string" || !id) fail(-32602, "params.id is required");
  const rec = store.get(id);
  if (!rec) fail(-32001, `Task ${id.slice(0, 80)} not found`);
  return rec;
}

/** Create or continue a task from a SendMessage / SendStreamingMessage call. Returns { rec, skipQuestionId }. */
function acceptMessage(ctx, params) {
  if (!params || typeof params !== "object" || Array.isArray(params)) fail(-32602, "params must be an object");
  const { store, allow } = ctx;
  const message = params.message;
  const { text, rawArgs, hasArgs } = readMessage(message);
  if (message.taskId) {
    const rec = store.get(message.taskId);
    if (!rec) fail(-32001, `Task ${message.taskId.slice(0, 80)} not found; a new task is started without a taskId`);
    if (message.contextId && message.contextId !== rec.contextId) fail(-32602, "message.contextId does not match the task's contextId");
    if (hasArgs) fail(-32602, "metadata.reckon is fixed when the task starts; a follow-up carries text only");
    store.refresh(rec);
    const skipQuestionId = rec.state === TASK_STATE.INPUT_REQUIRED ? rec.questionId : null;
    store.followUp(rec, message, text);
    return { rec, skipQuestionId };
  }
  const args = validateArgs(rawArgs);
  let workspace;
  if (args.cwd) {
    workspace = matchWorkspace(allow, args.cwd);
    if (!workspace) fail(-32602, `${args.cwd} is not an allowed workspace; start the service with --workspace or ${SERVE_WORKSPACES_ENV}`);
  } else if (allow.length === 1) {
    workspace = allow[0];
  } else {
    fail(-32602, allow.length === 0
      ? `no workspace is allowed; start the service with --workspace or ${SERVE_WORKSPACES_ENV}`
      : "metadata.reckon.cwd is required when more than one workspace is allowed");
  }
  if (args.skill === "rescue" && !text.trim()) fail(-32602, "a rescue needs the task as message text");
  const { cwd: _cwd, ...stored } = args;
  const rec = store.create({ workspaceRoot: workspace.root, skill: args.skill, args: stored, text, message, contextId: message.contextId ?? newContextId(), client: ctx.client ?? null });
  store.pump();
  return { rec, skipQuestionId: null };
}

function readConfiguration(params) {
  const c = params?.configuration;
  if (c === undefined || c === null) return { returnImmediately: false, historyLength: undefined };
  if (typeof c !== "object" || Array.isArray(c)) fail(-32602, "params.configuration must be an object");
  if (c.returnImmediately !== undefined && typeof c.returnImmediately !== "boolean") fail(-32602, "configuration.returnImmediately must be a boolean");
  return { returnImmediately: c.returnImmediately === true, historyLength: readHistoryLength(c.historyLength) };
}

/**
 * Dispatch one JSON-RPC request. Resolves to { response } for unary methods or { stream } (an async iterable of
 * StreamResponse objects) for the streaming ones. Never throws: every failure becomes a JSON-RPC error.
 */
export async function handleA2aRequest(msg, ctx) {
  const id = msg?.id ?? null;
  try {
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return { response: rpcError(null, -32600, "Invalid request") };
    }
    if (ctx.version !== A2A_VERSION) {
      return { response: rpcError(id, -32009, `A2A version ${ctx.version ? JSON.stringify(ctx.version.slice(0, 20)) : "(empty, i.e. 0.3)"} is not supported; this agent serves ${A2A_VERSION}`) };
    }
    const params = msg.params ?? {};
    const { store } = ctx;
    switch (msg.method) {
      case "SendMessage": {
        const config = readConfiguration(params);
        const { rec, skipQuestionId } = acceptMessage(ctx, params);
        // A paused service answers at once: the task waits as submitted until the operator resumes.
        if (!config.returnImmediately && !store.paused) await settle(store, rec, { skipQuestionId, signal: ctx.signal });
        return { response: { jsonrpc: "2.0", id, result: { task: store.view(rec, { historyLength: config.historyLength }) } } };
      }
      case "SendStreamingMessage": {
        const config = readConfiguration(params);
        const { rec, skipQuestionId } = acceptMessage(ctx, params);
        return { stream: streamTask(store, rec, { signal: ctx.signal, skipQuestionId, viewOptions: { historyLength: config.historyLength } }) };
      }
      case "GetTask": {
        const rec = findTask(store, params.id);
        store.refresh(rec);
        return { response: { jsonrpc: "2.0", id, result: store.view(rec, { historyLength: readHistoryLength(params.historyLength) }) } };
      }
      case "ListTasks":
        return { response: { jsonrpc: "2.0", id, result: listTasks(store, params) } };
      case "CancelTask": {
        const rec = findTask(store, params.id);
        await store.cancel(rec);
        return { response: { jsonrpc: "2.0", id, result: store.view(rec) } };
      }
      case "SubscribeToTask": {
        const rec = findTask(store, params.id);
        store.refresh(rec);
        if (isTerminal(rec.state)) fail(-32004, `Task ${rec.taskId} is ${rec.state}; there is nothing left to stream`);
        // An answer already queued but not yet claimed: do not close on the question it answers.
        const answered = rec.state === TASK_STATE.INPUT_REQUIRED && rec.jobId && pendingSteering(rec.workspaceRoot, rec.jobId) > 0;
        return { stream: streamTask(store, rec, { signal: ctx.signal, skipQuestionId: answered ? rec.questionId : null }) };
      }
      case "GetExtendedAgentCard":
        fail(-32004, "This agent has no extended card");
        break;
      default:
        if (PUSH_METHODS.has(msg.method)) fail(-32003, "Push notifications are not supported; use SendStreamingMessage or SubscribeToTask");
        return { response: rpcError(id, -32601, `Method not found: ${msg.method.slice(0, 80)}`) };
    }
  } catch (error) {
    if (error instanceof TaskError) return { response: rpcError(id, error.code, error.message) };
    return { response: rpcError(id, -32603, `Internal error: ${error?.message ?? error}`) };
  }
  return { response: rpcError(id, -32603, "Internal error") };
}

function listTasks(store, params) {
  if (typeof params !== "object" || Array.isArray(params)) fail(-32602, "params must be an object");
  const pageSize = params.pageSize ?? 50;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fail(-32602, "pageSize must be an integer from 1 to 100");
  if (params.status !== undefined && !TASK_STATES.has(params.status)) fail(-32602, "status must be a TaskState value");
  if (params.contextId !== undefined && typeof params.contextId !== "string") fail(-32602, "contextId must be a string");
  let after = null;
  if (params.statusTimestampAfter !== undefined) {
    after = Date.parse(params.statusTimestampAfter);
    if (typeof params.statusTimestampAfter !== "string" || !Number.isFinite(after)) fail(-32602, "statusTimestampAfter must be an ISO 8601 timestamp");
  }
  if (params.includeArtifacts !== undefined && typeof params.includeArtifacts !== "boolean") fail(-32602, "includeArtifacts must be a boolean");
  const historyLength = readHistoryLength(params.historyLength);
  let offset = 0;
  if (params.pageToken !== undefined && params.pageToken !== "") {
    try {
      const decoded = JSON.parse(Buffer.from(String(params.pageToken), "base64url").toString("utf8"));
      offset = decoded?.o;
    } catch {
      offset = -1;
    }
    if (!Number.isInteger(offset) || offset < 0) fail(-32602, "pageToken is not one this agent issued");
  }
  for (const rec of store.all()) store.refresh(rec);
  const matching = store
    .all()
    .filter((rec) => (params.contextId === undefined || rec.contextId === params.contextId) && (params.status === undefined || rec.state === params.status) && (after === null || Date.parse(rec.statusAt) > after))
    .sort((a, b) => String(b.statusAt).localeCompare(String(a.statusAt)) || b.taskId.localeCompare(a.taskId));
  const page = matching.slice(offset, offset + pageSize);
  const next = offset + page.length < matching.length ? Buffer.from(JSON.stringify({ o: offset + page.length }), "utf8").toString("base64url") : "";
  return {
    tasks: page.map((rec) => store.view(rec, { historyLength, includeArtifacts: params.includeArtifacts === true })),
    nextPageToken: next,
    pageSize,
    totalSize: matching.length
  };
}
