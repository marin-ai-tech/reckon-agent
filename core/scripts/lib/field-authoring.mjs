// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { assessResult, normalizeContract, planContractCommands, validateContract } from "./task-result-contract.mjs";
import { runCommand } from "./process.mjs";

const BUILD = "reckon-build-check";
const buildTargets = new Map([["core", 175000], ["web", 295000], ["android", 175000]]);
const protectedInputs = ["assets/", "licenses/", "TASK.md"];
const engineConfigKeys = ["model", "thinking", "apiKey", "baseUrl", "maxIterations", "provenance", "resume", "onProgress", "signal"];
const criterionFields = new Set(["id", "expect", "method", "verification", "command", "artifact", "sections", "visual", "deliverable"]);

function canonicalPath(value, directory = false) {
  if (typeof value !== "string" || !value || /[\\:\x00-\x1f*?\[\]]/.test(value)) return null;
  const base = directory ? value.slice(0, -1) : value;
  const parts = base.split("/");
  if (parts.some(part => !part || [".", "..", ".git", ".reckon"].includes(part.toLowerCase()))) return null;
  return base;
}

function scopeFor(values) {
  return values.map(value => {
    const directory = typeof value === "string" && value.endsWith("/");
    const base = canonicalPath(value, directory);
    if (!base || value !== value.trim()) throw Error("Invalid literal authoring path");
    return { base, directory };
  });
}

function allowedPath(workspaceRoot, scope, value) {
  const rel = canonicalPath(value);
  if (!rel || !scope.some(({ base, directory }) => directory ? rel.startsWith(base + "/") : rel === base)) return false;
  // The card names actual files, not alternate routes to their bytes. An in-tree
  // symlink or hard link can target a different path even with a contained cwd.
  let current = workspaceRoot;
  for (const part of rel.split("/")) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) return false;
    } catch (error) {
      return error.code === "ENOENT";
    }
  }
  return true;
}

function isProtected(rel) {
  return protectedInputs.some(input => input.endsWith("/") ? rel.startsWith(input) : rel === input);
}

function agreedPlan(plan, workspaceRoot, buildsEnabled) {
  if (typeof plan?.request !== "string" || !plan.request.trim() ||
      typeof plan.authority?.write !== "boolean" || plan.authority.outbound !== false ||
      !Array.isArray(plan.authority.paths) || !Array.isArray(plan.acceptance) ||
      !Array.isArray(plan.decisions) || plan.decisions.some(item => typeof item !== "string")) {
    throw Error("Expected a frozen experiment plan with explicit authority and acceptance");
  }
  const write = plan.authority.write;
  const scope = scopeFor(plan.authority.paths);
  const allowFileWrite = file => write && allowedPath(workspaceRoot, scope, file);
  const criteria = plan.acceptance.map(row => {
    if (!row || typeof row !== "object" || typeof row.id !== "string" ||
        typeof row.method !== "string" || !row.method.trim() ||
        Object.keys(row).some(key => !criterionFields.has(key))) throw Error("Invalid agreed criterion");
    const { id, expect, method, verification = "manual", ...fields } = row;
    return { ...fields, id, text: expect, verification, origin: "human" };
  });
  const { contract, error } = normalizeContract({
    result_type: plan.result_type ?? (write ? "change" : "response"),
    output_language: plan.configuration?.language,
    ...(plan.allow_no_changes === undefined ? {} : { allow_no_changes: plan.allow_no_changes }),
    source: { task: plan.request, answers: plan.decisions.map(answer => ({ question: "", answer })) },
    criteria,
  });
  if (error) throw Error(error);
  const checks = planContractCommands(contract).map(step => {
    const target = step.command.slice(BUILD.length + 1);
    const timeout = buildTargets.get(target);
    if (!buildsEnabled || !timeout || step.command !== `${BUILD} ${target}`) {
      throw Error(`Unapproved acceptance command for ${step.criterionIds.join(", ")}`);
    }
    return { ...step, target, timeout };
  });
  const conflicts = validateContract(contract, { write, gateChain: checks });
  if (conflicts.length) throw Error(`Task contract conflict: ${conflicts.map(conflict => conflict.detail).join(", ")}`);
  return { contract, checks, write, allowFileWrite };
}

function git(workspaceRoot, args) {
  const env = { PATH: process.env.PATH, LANG: "C.UTF-8", GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0" };
  const result = runCommand("git", ["-c", "core.fsmonitor=false", ...args], {
    cwd: workspaceRoot, env, timeout: 30000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error(`Cannot inspect the candidate (${args[0]})`);
  return result.stdout;
}

function changedPaths(workspaceRoot) {
  const records = git(workspaceRoot, ["status", "--porcelain=v1", "-z", "--untracked-files=all",
    "--no-renames", "--ignore-submodules=none", "--", ".", ":(exclude,top).reckon"]);
  return [...new Set(records.split("\0").filter(Boolean).map(row => row.slice(3)))].sort();
}

function candidateIdentity(workspaceRoot, head, changed) {
  const hash = createHash("sha256").update(head);
  hash.update(git(workspaceRoot, ["diff", "--binary", "--no-ext-diff", "--no-textconv", "HEAD"]));
  for (const file of changed) {
    const absolute = path.join(workspaceRoot, file);
    const stat = fs.lstatSync(absolute, { throwIfNoEntry: false });
    hash.update(JSON.stringify([file, stat?.mode ?? null]));
    if (stat?.isFile()) {
      const descriptor = fs.openSync(absolute, "r");
      try {
        const buffer = Buffer.alloc(64 * 1024);
        for (let count; (count = fs.readSync(descriptor, buffer)) > 0;) hash.update(buffer.subarray(0, count));
      } finally {
        fs.closeSync(descriptor);
      }
    }
  }
  return hash.digest("hex");
}

export async function runFieldAuthoring({ workspaceRoot, plan, brief, engineOptions, buildsEnabled = false,
  runAgent, runBuild = (target, timeout) => runCommand(BUILD, [target], { cwd: workspaceRoot, timeout }) }) {
  const agreed = agreedPlan(plan, workspaceRoot, buildsEnabled);
  const head = git(workspaceRoot, ["rev-parse", "HEAD"]).trim();
  if (fs.realpathSync(git(workspaceRoot, ["rev-parse", "--show-toplevel"]).trim()) !== fs.realpathSync(workspaceRoot) ||
      changedPaths(workspaceRoot).length) throw Error("Field authoring requires a clean candidate Git root");
  const checks = agreed.checks.map(step => step.command).join(", ");
  const task = [plan.request, ...plan.decisions,
    `Writable paths: ${agreed.write ? plan.authority.paths.join(", ") || "(none)" : "(none)"}`,
    ...plan.acceptance.map(row => `${row.id} — ${row.expect} (${row.method})`),
    checks ? `Final checks run independently after authoring: ${checks}.` : "The plan has no final build commands.",
    buildsEnabled ? "For build feedback use run_command with command reckon-build-check and one argv target core, web or android. Use timeout_ms 295000 for web and 175000 otherwise." : "",
    "The following product brief is background. The frozen plan controls this stage.", brief,
  ].join("\n\n");
  // The frozen plan is the only source of authority here, so engineOptions contributes configuration only: an
  // explicit list of keys, never a spread that could carry write, protection lifts or other authority past the plan.
  const env = { ...(engineOptions?.env ?? process.env), RECKON_ALLOW_OUTBOUND: "0" };
  const runOptions = {
    workspaceRoot, write: agreed.write, env,
    allowFileWrite: agreed.allowFileWrite, protectedPaths: protectedInputs,
    learningAllowedCommands: buildsEnabled ? [BUILD] : [],
    resultContract: agreed.contract,
    initialMessages: [{ role: "user", content: task }],
  };
  for (const key of engineConfigKeys) if (engineOptions?.[key] !== undefined) runOptions[key] = engineOptions[key];
  const result = await runAgent(runOptions);
  const changes = changedPaths(workspaceRoot);
  if (git(workspaceRoot, ["rev-parse", "HEAD"]).trim() !== head ||
      changes.some(file => !agreed.allowFileWrite(file) || isProtected(file))) {
    return { engineStatus: "failed", stopReason: result.stopReason, scopeViolation: true, changedFiles: changes };
  }
  const candidate = candidateIdentity(workspaceRoot, head, changes);
  const stillCurrent = () => candidateIdentity(workspaceRoot,
    git(workspaceRoot, ["rev-parse", "HEAD"]).trim(), changedPaths(workspaceRoot)) === candidate;
  const invalidated = { engineStatus: "failed", stopReason: result.stopReason, candidateChanged: true, changedFiles: changes };
  const chain = [];
  if (result.stopReason === "finished") {
    for (const step of agreed.checks) {
      const measured = await runBuild(step.target, step.timeout);
      // A later check can restore old bytes. Observe changes before running it.
      if (!stillCurrent()) return invalidated;
      chain.push({ command: step.command, criterionIds: step.criterionIds, exitCode: measured.status,
        executed: !measured.error, passed: !measured.error && measured.status === 0 });
    }
  }
  const assessment = assessResult({ contract: agreed.contract, response: result.finalMessage,
    workspaceRoot, changedFiles: changes, gate: { chain } });
  if (!stillCurrent()) return invalidated;
  if (["change", "mixed"].includes(agreed.contract.result_type) && !changes.length && !agreed.contract.allow_no_changes) {
    assessment.status = "failed";
    assessment.counts.failed++;
    assessment.criteria.push({ id: "result_type", outcome: "failed", method: "diff", reason: "The agreed change has no final file changes" });
  }
  const engineStatus = assessment.status === "failed" ? "failed" :
    assessment.status === "passed" && result.stopReason === "finished" ? "done" : "stopped";
  return { engineStatus, stopReason: result.stopReason, candidate, changedFiles: changes, checks: chain, assessment,
    text: result.finalMessage };
}
