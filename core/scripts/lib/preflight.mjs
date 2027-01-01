// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM coddy-agent 1.1 (MIT) — `--dry-run`: "probe the world the config describes" before anything
// starts. Theirs checks paths, lists each provider's models and flags a configured model the list omits, resolves
// MCP executables in PATH as spawn would, binds listen addresses once and releases them; secrets masked; one
// closing line `dry run: N errors, N warnings, N ok`; exit 1 on an error.
//
// Ours resolves everything `task` resolves before the first model call, and spends nothing: the tier and the
// structural floor with its reason (v3.160.0 — the decision the field tests want to see without paying for a
// run), the flags auto-configuration filled, the gate chain and whether each step's program resolves on PATH,
// the method, the brief's requirements as the completeness hold will count them, the rules files found and the
// ones screened out, every workspace declaration and its trust state (v3.161.0), the held-out gate's PRESENCE
// only, the endpoint and its model list. No model is called: the meaning classifier is not consulted, and the
// report says which decisions a real run would revisit by meaning.
//
// Two things a dry run must not do: write (the rules starter is created on a real write run, not here) and
// spend (a 1-token probe of the model would be "almost nothing", and "nothing" is the contract).
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { validateConfig } from "./config-schema.mjs";
import { apiKeyProblem, getApiKey, getBaseUrl, listModels, getBalance, formatBalance, resolveRuntime, describeRuntime, normalizeReasoningEffort, readOnlyEffortDefault, ENGINE_MODELS, PRO_MODEL } from "./llm.mjs";
import { briefParts, taskIsOpenEnded, resolveMethodology, resolveAutoMethodology } from "./methodology.mjs";
import { detectPortIntent } from "./migration-map.mjs";
import { taskMentionsTests, resolveAllowMissingTests } from "./test-hint.mjs";
import { missingNamedTestPaths } from "./gate.mjs";
import { inferGateCommand } from "./gate-infer.mjs";
import { resolveHiddenGate, resolveHiddenGateReveal } from "./hidden-gate.mjs";
import { resolveProtectedPatterns } from "./protected-paths.mjs";
import { loadProjectRules as loadReckonRules } from "./rules.mjs";
import { loadProjectRules as loadRepoRules, loadRuleDirectories } from "./project-rules.mjs";
import { discoverMcpServersDetailed, discoverCodegraphMcp, resolveMcpForwardList, workspaceMcpDeclarations } from "./mcp.mjs";
import { resolveHooksDir, workspaceHookDeclarations } from "./hooks.mjs";
import { resolveLearnSkills, listSkills, receiptedSkills, selectRelevantSkills, workspaceSkillDeclarations } from "./skills-learn.mjs";
import { discoverStandardSkills } from "./skills-std.mjs";
import { TRUST_ENV, KIND_LABEL, resolveProjectTrust, canonicalWorkspace, mainWorktreeRoot, loadTrustStore, trustDecision } from "./trust.mjs";
import { getWorkingTreeState, getCurrentBranch } from "./git.mjs";
import { runCommand } from "./process.mjs";

const SHELL_BUILTINS = new Set(["cd", "echo", "set", "export", "source", ".", "true", "false", "exit", "pushd", "popd", "call"]);

/** The first program of each `&&` / `||` / `;` segment of a shell line, after leading VAR=value assignments. */
export function programsOf(commandLine) {
  const out = [];
  for (const segment of String(commandLine ?? "").split(/\s*(?:&&|\|\||;)\s*/)) {
    const tokens = segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    let i = 0;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
    const first = tokens[i];
    if (!first) continue;
    out.push(first.replace(/^["']|["']$/g, ""));
  }
  return out;
}

/** Does `program` resolve the way `spawn` with a shell would — a path that exists, or a name on PATH (PATHEXT on Windows)? */
export function programOnPath(program, { cwd = process.cwd(), env = process.env } = {}) {
  const name = String(program ?? "").trim();
  if (!name) return { found: false, where: null };
  if (SHELL_BUILTINS.has(name.toLowerCase())) return { found: true, where: "shell builtin" };
  const isWin = process.platform === "win32";
  const exts = isWin ? String(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  const candidates = (base) => (isWin && !/\.[A-Za-z0-9]{1,4}$/.test(base) ? exts.map((e) => base + e) : [base, ...(isWin ? exts.map((e) => base + e) : [])]);
  const isFile = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (/[\\/]/.test(name)) {
    for (const c of candidates(path.resolve(cwd, name))) if (isFile(c)) return { found: true, where: c };
    return { found: false, where: null };
  }
  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
    for (const c of candidates(path.join(dir, name))) if (isFile(c)) return { found: true, where: c };
  }
  return { found: false, where: null };
}

function envFlag(env, name) {
  const v = String(env?.[name] ?? "").trim();
  return v === "" ? null : v;
}

/**
 * Resolve everything a run would, spend nothing. `request` is the shape `executeTaskRun` takes plus what the
 * CLI prelude decided: `tier` ({ tier, source, floor, fromDefault } | null), `autoApplied` ([...] | null).
 * Returns { ok, counts: { errors, warnings, ok }, findings: [{ level, area, text }], report: {…} }.
 */
export async function preflightTaskRun(request, { env = process.env, probeApi = true } = {}) {
  const findings = [];
  const note = (level, area, text) => findings.push({ level, area, text });
  const report = {};
  const workspaceRoot = request.workspaceRoot ?? request.cwd ?? process.cwd();
  const prompt = String(request.prompt ?? "");

  // ── configuration ──────────────────────────────────────────────────────────────────────────────────────────
  const cfg = validateConfig(env);
  report.config = cfg;
  if (cfg.length === 0) note("ok", "config", "every set RECKON_* variable is catalogued, typed and in range");
  for (const p of cfg) note(p.level === "error" ? "error" : "warn", "config", `${p.name}: ${p.msg}`);

  // ── the endpoint and the model — resolved the way executeTaskRun resolves them, so the two cannot disagree ──
  let effort = normalizeReasoningEffort(request.effort);
  const roEffort = readOnlyEffortDefault({ write: Boolean(request.write), explicitEffort: request.effort }, env);
  if (roEffort != null) effort = normalizeReasoningEffort(roEffort);
  const runtime = resolveRuntime(request.model, effort, { model: PRO_MODEL });
  report.runtime = { model: runtime.model, described: describeRuntime(runtime), baseUrl: getBaseUrl(env), models: null };
  if (!getApiKey(env)) {
    note("error", "api", "RECKON_API_KEY is not set — the first model call would fail");
  } else if (apiKeyProblem(getApiKey(env))) {
    note("error", "api", apiKeyProblem(getApiKey(env)));
  } else if (probeApi) {
    const listed = await listModels({ apiKey: getApiKey(env), baseUrl: getBaseUrl(env) });
    report.runtime.models = listed.models;
    if (!listed.models) {
      note("error", "api", `${getBaseUrl(env)} did not answer /models: ${listed.detail}`);
    } else {
      note("ok", "api", `${getBaseUrl(env)} lists ${listed.models.length} model(s): ${listed.models.join(", ")}`);
      if (!listed.models.includes(runtime.model) && !ENGINE_MODELS.includes(runtime.model)) {
        note("warn", "api", `model "${runtime.model}" is not in the endpoint's list — a typo fails at the first call; an endpoint can also serve more than it lists`);
      }
    }
    // v3.164.0: the money on the account — the dry run is where one looks before spending. A provider without
    // the route says so; an exhausted balance is an error, because the first call would be refused.
    const balance = await getBalance({ apiKey: getApiKey(env), baseUrl: getBaseUrl(env) });
    report.runtime.balance = balance.balances ? { available: balance.available, balances: balance.balances } : null;
    const money = formatBalance(balance);
    if (balance.available === false) note("error", "api", `balance ${money ?? "0"} — EXHAUSTED: every model call would be refused (HTTP 402)`);
    else if (money) note("ok", "api", `balance ${money}`);
    else note("ok", "api", `balance: not offered by this endpoint (${balance.detail})`);
  } else {
    note("ok", "api", "endpoint not probed (probeApi=false)");
  }
  note("ok", "model", `${report.runtime.described}${request.model ? "" : " (default — --model flash trades edit reliability for speed)"}`);

  // ── the tier and auto-configuration, as the prelude decided them ────────────────────────────────────────────
  report.tier = request.tier ?? null;
  if (request.tier?.tier) {
    const floor = request.tier.floor ? `, raised to ${request.tier.floor.tier} by the structure: ${request.tier.floor.why}` : "";
    const from = request.tier.fromDefault ? " [RECKON_TIER_DEFAULT]" : "";
    const meaning = request.tier.source === "keywords" && request.tier.requestedAuto ? " — by keywords; a real run consults the meaning classifier first, and the floor still applies" : "";
    note("ok", "tier", `${request.tier.tier} (${request.tier.source}${floor})${from}${meaning}`);
  } else {
    note("ok", "tier", "none — no --tier, RECKON_TIER_DEFAULT unset: no preset, no panels, no judgment beyond the holds");
  }
  report.autoApplied = request.autoApplied ?? [];
  if (report.autoApplied.length) note("ok", "auto-config", report.autoApplied.join(" "));

  // ── the brief, as the holds will read it ───────────────────────────────────────────────────────────────────
  const parts = briefParts(prompt);
  const port = detectPortIntent(prompt);
  const open = taskIsOpenEnded(prompt);
  const wantsTests = !resolveAllowMissingTests(env) && taskMentionsTests(prompt);
  report.brief = { parts, port, openEnded: open, wantsTests, images: (request.images ?? []).length, resumeLast: Boolean(request.resumeLast) };
  if (request.resumeLast) note("ok", "brief", "--resume-last: the canonical brief of the resumed thread governs the holds, not this text");
  if (parts.length >= 2) {
    note("ok", "brief", `${parts.length} requirements — the completeness hold arms (each part self-audited, addressable parts checked against the diff):`);
    const shown = parts.slice(0, 8);
    for (const p of shown) note("ok", "brief", `  • ${p.length > 110 ? `${p.slice(0, 107)}…` : p}`);
    if (parts.length > shown.length) note("ok", "brief", `  … and ${parts.length - shown.length} more (all of them are counted)`);
  } else {
    note("ok", "brief", "one demand — the completeness hold stays down");
  }
  if (port) note("ok", "brief", `a port ${port.source} → ${port.target}: the source tree becomes the oracle (coverage-held finish)`);
  if (open) note("ok", "brief", "open-ended — acceptance criteria will be asked for up front");
  if (wantsTests) note("ok", "brief", "asks for tests — a source change with no test is held at finish (RECKON_ALLOW_MISSING_TESTS lifts)");

  // ── the method ─────────────────────────────────────────────────────────────────────────────────────────────
  const method = resolveMethodology(request.method, env, prompt);
  const resolvedMethod = method === "auto" ? resolveAutoMethodology(prompt) : method;
  report.method = { requested: request.method ?? envFlag(env, "RECKON_METHOD") ?? null, resolved: resolvedMethod };
  note("ok", "method", resolvedMethod ? `${resolvedMethod}${method === "auto" ? " (auto, by keywords; a real run may revise by meaning)" : ""}` : "none");

  // ── the gate ───────────────────────────────────────────────────────────────────────────────────────────────
  const chain = Array.isArray(request.gateChain) ? request.gateChain : null;
  report.gate = { chain, inferred: null };
  if (chain?.length) {
    for (const step of chain) {
      const programs = programsOf(step.command);
      const missing = programs.filter((p) => !programOnPath(p, { cwd: workspaceRoot, env }).found);
      if (missing.length) note("error", "gate", `step ${step.name}: \`${step.command}\` — ${missing.map((m) => `"${m}"`).join(", ")} not on PATH and not a file here; every loop would go red`);
      else note("ok", "gate", `step ${step.name}: \`${step.command}\` (${programs.map((p) => p).join(", ")} resolve)`);
      const absent = missingNamedTestPaths(step.command, workspaceRoot);
      if (absent.length) note("error", "gate", `step ${step.name} names a test file that is not on disk: ${absent.join(", ")}`);
    }
    if (!request.write) note("error", "gate", "a gate needs --write — the run cannot fix code it may not change");
  } else {
    const inferred = request.write ? inferGateCommand(workspaceRoot) : null;
    report.gate.inferred = inferred;
    if (!request.write) note("ok", "gate", "none (read-only run)");
    else if (!inferred) note("warn", "gate", "none, and nothing on disk to infer one from — DONE will rest on the model's own checks and the scanners; pass --until");
    else if (!inferred.command) note("warn", "gate", `none; ${inferred.why} — ${inferred.undecidable}`);
    else note("ok", "gate", `none passed; the post-run auto-verify would run \`${inferred.command}\` (${inferred.why}) — pass --until to make it the gate`);
  }
  const hidden = resolveHiddenGate(env);
  report.hiddenGate = { configured: Boolean(hidden), reveal: hidden ? resolveHiddenGateReveal(env) : false };
  if (hidden) note("ok", "held-out gate", `configured${report.hiddenGate.reveal ? ", revealed to the model for one fix loop" : " (never shown to the model — not here either)"}`);
  const protect = resolveProtectedPatterns({ env, taskText: prompt });
  report.protect = protect;
  if (protect.length) note("ok", "protect", `off-limits to the model: ${protect.join(", ")}`);

  // ── rules and instructions ─────────────────────────────────────────────────────────────────────────────────
  const reckonRules = loadReckonRules(workspaceRoot);
  const repoRules = loadRepoRules(workspaceRoot, env);
  report.rules = { reckon: reckonRules, repo: repoRules };
  if (!reckonRules) note("ok", "rules", `.reckon/rules/: none${request.write ? " — a write run creates the default anti-pattern starter" : " (the default anti-pattern rules are injected in memory)"}`);
  else {
    if (reckonRules.files.length) note("ok", "rules", `.reckon/rules/: ${reckonRules.files.join(", ")}`);
    for (const f of reckonRules.skipped) note("warn", "rules", `.reckon/rules/${f} carries prompt-injection markers — will NOT be injected`);
  }
  for (const s of repoRules?.skipped ?? []) note("warn", "rules", `${s} carries prompt-injection markers — will NOT be injected`);
  if (repoRules?.text) note("ok", "rules", `${repoRules.source}: ${repoRules.text.length} chars${repoRules.truncated ? " (truncated)" : ""} injected as project rules`);
  else if (!repoRules) note("ok", "rules", "no AGENTS.md / CLAUDE.md / GEMINI.md / copilot-instructions at the root, no always-on host-format rules");
  // v3.163.0: the host formats' path-scoped rules — delivered when a touched file matches, so they are listed here by pattern.
  const scoped = loadRuleDirectories(workspaceRoot, env).filter((r) => r.kind === "scoped" && !r.skippedInjection);
  report.rules.scoped = scoped.map((r) => ({ source: r.source, patterns: r.patterns }));
  for (const r of scoped) note("ok", "rules", `${r.source}: delivered when a touched file matches ${r.patterns.join(", ")}`);

  // ── trust: every declaration the workspace carries ─────────────────────────────────────────────────────────
  const policy = resolveProjectTrust(env);
  const workspace = canonicalWorkspace(workspaceRoot);
  const aliases = [mainWorktreeRoot(workspaceRoot)].filter(Boolean);
  const store = loadTrustStore(env);
  const declarations = [
    ...workspaceMcpDeclarations(workspaceRoot).map((d) => ({ kind: "mcp", ...d })),
    ...workspaceHookDeclarations(workspaceRoot).map((d) => ({ kind: "hook", ...d })),
    ...workspaceSkillDeclarations(workspaceRoot).map((d) => ({ kind: "skill", ...d }))
  ].map((d) => ({ ...d, state: trustDecision({ policy, store, workspace, aliases, kind: d.kind, name: d.name, digest: d.digest }).state }));
  report.trust = { policy, declarations: declarations.map(({ kind, name, state, digest, subject }) => ({ kind, name, state, digest, subject })) };
  if (declarations.length === 0) note("ok", "trust", `${TRUST_ENV}=${policy}; the workspace declares nothing that can run code`);
  for (const d of declarations) {
    const level = d.state === "held" || d.state === "changed" ? "warn" : "ok";
    const verb = d.state === "held" ? "held — not loaded" : d.state === "changed" ? "changed since approval — not loaded" : d.state;
    note(level, "trust", `${KIND_LABEL[d.kind]} "${d.name}" [${verb}] — ${d.subject}${level === "warn" ? ` — \`reckon-companion trust add ${d.kind} ${d.name}\`` : ""}`);
  }
  const forward = resolveMcpForwardList(env);
  const { servers } = discoverMcpServersDetailed(workspaceRoot, env, { emit: null, store });
  const forwarded = forward.includes("*") ? Object.keys(servers) : forward.filter((n) => servers[n]);
  const unknown = forward.includes("*") ? [] : forward.filter((n) => !servers[n]);
  report.mcp = { forwarded, unknown, codegraph: null };
  if (forward.length) {
    if (forwarded.length) note("ok", "mcp", `would forward: ${forwarded.map((n) => `${n} (${servers[n].scope})`).join(", ")}`);
    for (const n of unknown) note("warn", "mcp", `RECKON_MCP_SERVERS names "${n}" and no loadable definition exists (held, or not declared)`);
  }
  const codegraph = discoverCodegraphMcp(workspaceRoot, env, { emit: null, store });
  report.mcp.codegraph = codegraph ? { source: codegraph.source, scope: codegraph.scope ?? null, command: codegraph.command } : null;
  const hasIndex = fs.existsSync(path.join(workspaceRoot, ".codegraph"));
  if (codegraph) note("ok", "mcp", `codegraph MCP: ${codegraph.command} (${codegraph.scope ?? codegraph.source}) — code_search / edit_in_symbol offered`);
  else if (hasIndex) note("ok", "mcp", "codegraph: .codegraph/ index present (CLI) — code_search offered");
  else note("ok", "mcp", "codegraph: none — the model reads files directly");
  const hooksDir = resolveHooksDir(workspaceRoot, env);
  report.hooks = hooksDir;
  if (hooksDir) note("ok", "hooks", `RECKON_HOOKS → ${hooksDir}`);

  // ── skills ─────────────────────────────────────────────────────────────────────────────────────────────────
  const std = discoverStandardSkills([path.join(workspaceRoot, ".reckon", "skills")]);
  report.skills = { standardInWorkspace: std.skills.map((s) => s.name), invalid: std.invalid.map((s) => s.name), learned: null };
  for (const bad of std.invalid) note("warn", "skills", `standard skill "${bad.name}" is invalid and will be ignored: ${bad.problems.join("; ")}`);
  if (resolveLearnSkills(env)) {
    const library = listSkills(workspaceRoot);
    const receipted = receiptedSkills(library, { workspaceRoot, env, emit: null });
    const relevant = selectRelevantSkills(receipted.skills, prompt);
    report.skills.learned = { total: library.length, injectable: receipted.skills.filter((s) => s.status === "active").length, held: receipted.held.map((h) => h.name), relevant: relevant.map((s) => s.name) };
    note("ok", "skills", `learned: ${library.length} in the library, ${report.skills.learned.injectable} promoted and approved here${relevant.length ? `; matching this brief: ${relevant.map((s) => s.name).join(", ")}` : "; none match this brief"}`);
  }

  // ── budget and judgment, as the env now stands ─────────────────────────────────────────────────────────────
  const on = (name) => /^(1|true|on|yes)$/i.test(String(env?.[name] ?? "").trim()) || (/^\d+$/.test(String(env?.[name] ?? "").trim()) && Number(env[name]) > 0);
  report.budget = {
    maxIterations: request.maxIterations ?? envFlag(env, "RECKON_MAX_ITERATIONS") ?? null,
    samples: envFlag(env, "RECKON_SAMPLES"),
    judges: envFlag(env, "RECKON_JUDGES"),
    readiness: on("RECKON_READINESS"),
    briefJudge: on("RECKON_BRIEF_JUDGE"),
    planPanel: envFlag(env, "RECKON_PLAN_PANEL"),
    reviewPanel: envFlag(env, "RECKON_REVIEW_PANEL")
  };
  const b = report.budget;
  note("ok", "budget", `iterations ${b.maxIterations ?? "default"}${b.samples ? `, best-of-${b.samples}` : ""}${b.judges ? `, judges ${b.judges}` : ""}${b.planPanel ? `, plan panel ${b.planPanel}` : ""}${b.reviewPanel ? `, review panel ${b.reviewPanel}` : ""}`);
  note("ok", "judgment", `readiness review ${b.readiness ? "on" : "off"}, brief judge ${b.briefJudge ? "on" : "off"}`);

  // ── the workspace ──────────────────────────────────────────────────────────────────────────────────────────
  let git = null;
  try {
    const top = runCommand("git", ["rev-parse", "--show-toplevel"], { cwd: workspaceRoot });
    if (top.status === 0) {
      const state = getWorkingTreeState(workspaceRoot);
      git = { root: String(top.stdout ?? "").trim(), branch: getCurrentBranch(workspaceRoot), dirty: Boolean(state?.isDirty) };
    }
  } catch {
    git = null;
  }
  report.workspace = { root: workspaceRoot, git, write: Boolean(request.write) };
  if (git) note("ok", "workspace", `${git.root} on ${git.branch ?? "?"}${git.dirty ? " — working tree has changes (the diff will include them unless you commit first)" : ""}`);
  else note("warn", "workspace", `${workspaceRoot} is not a git repository — no diff, no revert, the change record rests on file snapshots`);
  if (!request.write) note("ok", "workspace", "read-only: no edits, only read-only commands");

  const counts = { errors: findings.filter((f) => f.level === "error").length, warnings: findings.filter((f) => f.level === "warn").length, ok: findings.filter((f) => f.level === "ok").length };
  return { ok: counts.errors === 0, counts, findings, report };
}

const MARK = { ok: "ok     ", warn: "warning", error: "error  " };

/** The report as text: every line, then the closing count — the shape their `--dry-run` prints. */
export function renderPreflight(result) {
  const lines = ["dry run — nothing spent, nothing written, no model called", ""];
  let area = null;
  for (const f of result.findings) {
    if (f.area !== area) {
      area = f.area;
      lines.push(`[${area}]`);
    }
    lines.push(`  ${MARK[f.level] ?? f.level}  ${f.text}`);
  }
  lines.push("", `dry run: ${result.counts.errors} error(s), ${result.counts.warnings} warning(s), ${result.counts.ok} ok${result.ok ? "" : " — fix the errors before a real run"}`);
  return lines.join("\n");
}
