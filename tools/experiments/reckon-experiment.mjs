// SPDX-License-Identifier: AGPL-3.0-or-later
// Operator-owned evidence for field replays. A source rollback must not roll back spend or erase attempts.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { redactSecrets } from "../../core/scripts/lib/redact.mjs";

const MiB = 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const positiveName = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
const within = (root, target) => {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
};

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function name(value) {
  requireValue(positiveName(value), "Invalid record name");
  return value;
}

function amount(value) {
  requireValue(Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000,
    "Expected an amount in whole millionths of USD");
  return value;
}

function fileBytes(file, limit = 2 * MiB) {
  const stat = fs.lstatSync(file);
  requireValue(stat.isFile() && stat.size <= limit, "Expected a bounded regular file");
  const bytes = fs.readFileSync(file);
  requireValue(bytes.length <= limit, "File exceeded its byte limit");
  return bytes;
}

function fileHash(file, limit = 512 * MiB) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    requireValue(fs.lstatSync(file).isFile() && stat.isFile() && stat.size <= limit, "Expected a bounded regular artifact");
    const hash = createHash("sha256");
    const chunk = Buffer.alloc(64 * 1024);
    let size = 0;
    for (let read; (read = fs.readSync(fd, chunk)) > 0;) {
      size += read;
      requireValue(size <= limit, "Artifact exceeded its byte limit");
      hash.update(chunk.subarray(0, read));
    }
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

function json(bytes) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

function safeText(value) {
  const text = JSON.stringify(value);
  requireValue(redactSecrets(text) === text
    && !/"(?:[a-z0-9_]+_)?(?:api_?key|token|secret|password|credentials?|authorization)"\s*:/i.test(text),
    "Evidence contains credential data");
}

function checkPlan(plan) {
  const text = value => typeof value === "string" && value.trim().length > 0;
  requireValue(text(plan?.request) && Array.isArray(plan.decisions) && plan.decisions.every(text)
    && typeof plan.authority?.write === "boolean" && typeof plan.authority?.outbound === "boolean"
    && Array.isArray(plan.authority.paths) && plan.authority.paths.every(text)
    && Array.isArray(plan.acceptance) && plan.acceptance.length > 0 && plan.acceptance.every(item =>
      positiveName(item?.id) && text(item.expect) && text(item.method))
    && new Set(plan.acceptance.map(item => item.id)).size === plan.acceptance.length
    && text(plan.configuration?.model) && text(plan.configuration?.effort) && text(plan.configuration?.language)
    && text(plan.configuration?.environment)
    && Array.isArray(plan.context) && plan.context.every(source =>
      text(source?.source) && ["verbatim", "summarized", "omitted"].includes(source.delivery)
      && /^[a-f0-9]{64}$/.test(source.sha256) && text(source.note)),
  "Invalid experiment plan");
  safeText(plan);
}

function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
  env.GIT_TERMINAL_PROMPT = "0";
  const result = spawnSync("git", ["-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", ...args],
    { cwd, env, encoding: "utf8", timeout: 120_000, windowsHide: true });
  requireValue(!result.error && result.status === 0, `Git operation failed (${args[0]})`);
  return result.stdout.trim();
}

function cleanCommit(workspace) {
  requireValue(fs.realpathSync(git(workspace, ["rev-parse", "--show-toplevel"])) === workspace,
    "Expected the candidate Git root");
  requireValue(!git(workspace, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]),
    "Checkpoint requires a clean candidate");
  requireValue(!git(workspace, ["ls-files", "--stage"]).split("\n").some(line => line.startsWith("160000 ")),
    "Checkpoint does not include Git submodules");
  return git(workspace, ["rev-parse", "--verify", "HEAD"]);
}

function writeState(root, state) {
  const file = path.join(root, "campaign.json");
  const temp = path.join(root, randomUUID() + ".tmp");
  const bytes = Buffer.from(JSON.stringify(state, null, 2) + "\n");
  requireValue(bytes.length <= 2 * MiB, "Campaign record capacity reached");
  fs.writeFileSync(temp, bytes, { flag: "wx", mode: 0o600, flush: true });
  try { fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, { force: true }); }
}

function budget(state) {
  let spent = 0;
  let unknown = false;
  let pending = false;
  let allowanceExceeded = false;
  for (const attempt of Object.values(state.attempts)) {
    pending ||= !attempt.result;
    if (!attempt.result) continue;
    unknown ||= attempt.result.costMicros === null;
    allowanceExceeded ||= attempt.result.allowanceExceeded;
    spent += attempt.result.costMicros ?? 0;
  }
  return { capMicros: state.capMicros, spentMicros: spent, unknown, pending, allowanceExceeded };
}

function checkpoint(root, state, id) {
  id = name(id);
  const entry = Object.hasOwn(state.checkpoints, id) && state.checkpoints[id];
  requireValue(entry, "Checkpoint not found");
  const dir = path.join(root, id);
  const bundle = path.join(dir, "source.bundle");
  const planBytes = fileBytes(path.join(dir, "plan.json"));
  requireValue(fileHash(bundle) === entry.bundleSha256 && sha(planBytes) === entry.planSha256,
    "Checkpoint material changed");
  return { entry, bundle, plan: json(planBytes) };
}

function capture(root, state, [id, cwd, planFile, engineFile]) {
  id = name(id);
  requireValue(!Object.hasOwn(state.checkpoints, id), "Checkpoint already exists");
  requireValue(!budget(state).pending, "An attempt still needs settlement");
  const workspace = fs.realpathSync(cwd);
  requireValue(!within(workspace, root) && !within(root, workspace), "Evidence and candidate must be separate");
  const commit = cleanCommit(workspace);
  const engineSha256 = fileHash(engineFile);
  const planBytes = fileBytes(planFile);
  checkPlan(json(planBytes));
  const staging = fs.mkdtempSync(path.join(root, ".checkpoint-"));
  try {
    const bundle = path.join(staging, "source.bundle");
    git(workspace, ["bundle", "create", bundle, "HEAD"]);
    requireValue(git(workspace, ["bundle", "list-heads", bundle, "HEAD"]) === `${commit} HEAD`
      && cleanCommit(workspace) === commit, "Candidate changed during capture");
    fs.writeFileSync(path.join(staging, "plan.json"), planBytes, { mode: 0o600 });
    const entry = { id, commit, workspace, engineSha256, planSha256: sha(planBytes), bundleSha256: fileHash(bundle) };
    fs.renameSync(staging, path.join(root, id));
    state.checkpoints[id] = entry;
    return entry;
  } finally {
    // Only the staging folder created by this invocation can be removed.
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function restore(root, state, [id, destination, engineFile]) {
  const { entry, bundle, plan } = checkpoint(root, state, id);
  const target = path.resolve(destination);
  const parent = fs.realpathSync(path.dirname(target));
  const physicalTarget = path.join(parent, path.basename(target));
  requireValue(!within(root, physicalTarget) && !within(entry.workspace, physicalTarget),
    "Restore requires a new directory outside evidence and original source");
  const chosenEngineSha256 = fileHash(engineFile);
  fs.mkdirSync(target); // exclusive, existing folders remain untouched
  git(target, ["init", "--template="]);
  git(target, ["fetch", "--no-tags", "--", bundle, "HEAD"]);
  requireValue(git(target, ["rev-parse", "FETCH_HEAD"]) === entry.commit, "Restored commit does not match");
  git(target, ["checkout", "--detach", entry.commit]);
  requireValue(cleanCommit(fs.realpathSync(target)) === entry.commit, "Restored worktree is not clean");
  return { ...entry, chosenEngineSha256, destination: target, plan, budget: budget(state) };
}

function reserve(root, state, [id, checkpointId, phase, engineFile, max, notesFile]) {
  id = name(id);
  requireValue(!Object.hasOwn(state.attempts, id), "Attempt already exists");
  const allowance = amount(Number(max));
  const accounting = budget(state);
  requireValue(!accounting.pending, "An attempt still needs settlement");
  requireValue(!allowance || !accounting.unknown, "Campaign cost is unknown");
  requireValue(!allowance || !accounting.allowanceExceeded, "An attempt exceeded its allowance");
  requireValue(!allowance || allowance <= state.capMicros - accounting.spentMicros, "Campaign spend cap exceeded");
  const { entry } = checkpoint(root, state, checkpointId);
  const engineSha256 = fileHash(engineFile);
  const notes = json(fileBytes(notesFile));
  requireValue(Array.isArray(notes?.hints) && notes.hints.every(hint => typeof hint === "string" && hint.trim()),
    "Expected an explicit hint log");
  safeText(notes);
  const sameEngine = engineSha256 === entry.engineSha256;
  requireValue((phase === "autonomous" && sameEngine && notes.hints.length === 0)
    || (phase === "assisted" && sameEngine && notes.hints.length > 0)
    || (phase === "corrected" && !sameEngine && typeof notes.correction === "string" && notes.correction.trim()),
  "Attempt phase does not match engine and assistance");
  const attempt = { id, checkpointId, planSha256: entry.planSha256, engineSha256, phase,
    allowanceMicros: allowance, at: new Date().toISOString(), notes, result: null, assessments: [] };
  state.attempts[id] = attempt;
  return attempt;
}

function attemptOf(state, id) {
  const attempt = positiveName(id) && Object.hasOwn(state.attempts, id) && state.attempts[id];
  requireValue(attempt, "Attempt not found");
  return attempt;
}

function settle(state, [id, reportFile]) {
  const attempt = attemptOf(state, id);
  requireValue(!attempt.result, "Attempt already settled");
  const report = json(fileBytes(reportFile));
  requireValue(["done", "failed", "stopped", "interrupted", "not-run"].includes(report?.engineStatus),
    "Expected an observed engine status");
  safeText(report);
  const costMicros = report.costMicros == null ? null : amount(report.costMicros);
  const result = { ...report, costMicros, allowanceExceeded: costMicros !== null && costMicros > attempt.allowanceMicros,
    settledAt: new Date().toISOString() };
  attempt.result = result;
  return { result, budget: budget(state) };
}

function assessment(root, state, [id, criterion, resultFile, evidenceFile, outcome, methodFile]) {
  const attempt = attemptOf(state, id);
  const { plan } = checkpoint(root, state, attempt.checkpointId);
  requireValue(plan.acceptance.some(row => row.id === criterion), "Criterion not in frozen plan");
  const resultSha256 = fileHash(resultFile);
  const methodSha256 = fileHash(methodFile, 2 * MiB);
  const current = attempt.assessments.find(row => row.criterion === criterion
    && row.resultSha256 === resultSha256 && row.methodSha256 === methodSha256);
  if (evidenceFile === undefined) {
    if (!current) return { status: "not-verified" };
    try {
      if (fileHash(path.join(root, "proof-" + current.proofId), 2 * MiB) === current.evidenceSha256) return current;
    } catch { /* Lost or unreadable evidence cannot attest an outcome. */ }
    return { status: "not-verified", reason: "Retained proof is unavailable or changed" };
  }
  requireValue(attempt.result, "Settle the execution outcome first");
  requireValue(!current, "Assessment already recorded for these inputs");
  requireValue(["passed", "failed", "not-verified"].includes(outcome), "Invalid operator assessment");
  const proof = fileBytes(evidenceFile);
  const evidenceSha256 = sha(proof);
  const record = { criterion, resultSha256, methodSha256, evidenceSha256, status: outcome,
    planSha256: attempt.planSha256, engineSha256: attempt.engineSha256, at: new Date().toISOString() };
  const proofId = randomUUID();
  fs.writeFileSync(path.join(root, "proof-" + proofId), proof, { flag: "wx", mode: 0o600, flush: true });
  record.proofId = proofId;
  attempt.assessments.push(record);
  return record;
}

const usage = `reckon-experiment <action> <evidence-dir> ...
  init <cap-micros> | status
  capture <checkpoint> <candidate-git-root> <plan.json> <engine-artifact>
  restore <checkpoint> <new-directory> <engine-artifact>
  reserve <attempt> <checkpoint> <autonomous|assisted|corrected> <engine-artifact> <allowance-micros> <notes.json>
  settle <attempt> <result.json>
  assess <attempt> <criterion> <result-artifact> <method-file> <proof-file> <passed|failed|not-verified>
  lookup <attempt> <criterion> <result-artifact> <method-file>`;

function main([action, directory, ...args]) {
  const lengths = { init: 1, status: 0, capture: 4, restore: 3, reserve: 6, settle: 2, assess: 6, lookup: 4 };
  if (!action || action === "--help") return usage;
  requireValue(directory && Object.hasOwn(lengths, action) && args.length === lengths[action], usage);
  if (action === "init") {
    const capMicros = amount(Number(args[0]));
    fs.mkdirSync(directory, { mode: 0o700 });
    const state = { version: 1, capMicros, checkpoints: {}, attempts: {} };
    writeState(directory, state);
    return { budget: budget(state) };
  }
  const root = fs.realpathSync(directory);
  const lock = path.join(root, ".lock");
  const mutate = ["capture", "reserve", "settle", "assess"].includes(action);
  if (mutate) fs.mkdirSync(lock, { mode: 0o700 });
  try {
    const state = json(fileBytes(path.join(root, "campaign.json")));
    requireValue(state.version === 1, "Unsupported experiment state");
    let result;
    switch (action) {
      case "status": return { ...state, budget: budget(state), mutationLocked: fs.existsSync(lock) };
      case "capture": result = capture(root, state, args); break;
      case "restore": return restore(root, state, args);
      case "reserve": result = reserve(root, state, args); break;
      case "settle": result = settle(state, args); break;
      case "assess": result = assessment(root, state, [args[0], args[1], args[2], args[4], args[5], args[3]]); break;
      case "lookup": return assessment(root, state, [args[0], args[1], args[2], undefined, undefined, args[3]]);
    }
    writeState(root, state);
    return result;
  } finally {
    if (mutate) fs.rmdirSync(lock);
  }
}

try {
  const result = main(process.argv.slice(2));
  process.stdout.write((typeof result === "string" ? result : JSON.stringify(result, null, 2)) + "\n");
} catch (error) {
  process.stderr.write(redactSecrets(error.message) + "\n");
  process.exitCode = 1;
}
