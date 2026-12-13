// SPDX-License-Identifier: AGPL-3.0-or-later
import { resolveBoolFlag } from "./env.mjs";
// FEATURE I (GitHub free-search — opencode's "LSP-as-CLI" post-edit diagnostics): after a run edits code, run
// the project's own compiler/linter SCOPED to the changed files and feed the GROUND-TRUTH errors back before
// the task is called done. A test gate only catches what a test exercises; a typecheck/lint catches the errors
// no test covers — an undefined name, a type mismatch, a syntax error in an un-run branch (the exact class the
// import-scanner approximates without an AST). Here we get the real thing from the toolchain the project already
// has: `node --check` (always available — it's the runtime), `tsc --noEmit`, `ruff`, or `pyflakes`.
//
// This module is the pure, deterministic core: resolve WHICH scoped checks to run for a changed set, PARSE each
// tool's output into structured diagnostics, and FILTER to the files the run actually touched (low false-positive
// — a pre-existing error elsewhere is not this run's regression). Opt-in (RECKON_DIAGNOSTICS) because it spawns
// extra tooling; the companion runs the plan defensively and surfaces the errors as a fix-it advisory.

import { spawnSync as spawnSyncImpl } from "node:child_process";
import { join as pathJoin } from "node:path";

const norm = (p) => String(p ?? "").replace(/\\/g, "/");
const quote = (p) => (/[\s'"]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p);

// ADOPTED FROM opencode (LSP diagnostics loop), in this engine's zero-daemon shape: opencode feeds LSP
// diagnostics back after edits; their own docs warn the servers "can get out of sync and slow down agent
// workflows" — so the adoption here is the GRANULARITY, not the runtime. After each landed edit, ONE cheap
// syntax-level check of THAT file (node --check for JS — Node is the runtime; a pure ast.parse for Python
// when python is on PATH), surfaced to the model at the next iteration boundary. Default ON because the
// cost is milliseconds and the alternative is the model discovering its own syntax error a gate-loop later;
// RECKON_LIVE_DIAGNOSTICS=0 opts out. TypeScript stays with the batch pass (tsc per edit is not cheap).
export function resolveLiveDiagnosticsEnabled(env = process.env) {
  return !/^(0|false|off)$/i.test(String(env?.RECKON_LIVE_DIAGNOSTICS ?? "").trim());
}

const LIVE_TIMEOUT_MS = 5000;

/** One just-edited file, one cheap check. Returns { tool, errors: [{ line?, message }] } | null (clean or N/A). */
export function liveSyntaxCheck(workspaceRoot, rel, { run = spawnSyncImpl, probeCache = new Map() } = {}) {
  const abs = pathJoin(workspaceRoot, rel);
  if (/\.[cm]?jsx?$/i.test(rel) && !/\.jsx$/i.test(rel)) {
    const res = run(process.execPath, ["--check", abs], { encoding: "utf8", timeout: LIVE_TIMEOUT_MS });
    if (res?.status === 0) return null;
    const first = String(res?.stderr ?? "").split("\n").find((l) => l.trim()) ?? "syntax check failed";
    const lm = first.match(/:(\d+)/);
    return { tool: "node --check", errors: [{ line: lm ? Number(lm[1]) : undefined, message: first.slice(0, 300) }] };
  }
  if (/\.py$/i.test(rel)) {
    if (!probeCache.has("python")) {
      const probe = run("python", ["--version"], { encoding: "utf8", timeout: LIVE_TIMEOUT_MS, shell: process.platform === "win32" });
      probeCache.set("python", probe?.status === 0);
    }
    if (!probeCache.get("python")) return null;
    const res = run(
      "python",
      ["-c", "import ast,sys; ast.parse(open(sys.argv[1],encoding='utf-8').read())", abs],
      { encoding: "utf8", timeout: LIVE_TIMEOUT_MS, shell: process.platform === "win32" }
    );
    if (res?.status === 0) return null;
    const first = String(res?.stderr ?? "").split("\n").filter((l) => l.trim()).pop() ?? "SyntaxError";
    const lm = String(res?.stderr ?? "").match(/line (\d+)/);
    return { tool: "python ast", errors: [{ line: lm ? Number(lm[1]) : undefined, message: first.slice(0, 300) }] };
  }
  return null;
}

// Opt-in gate. RECKON_DIAGNOSTICS=1/true/on turns the post-edit diagnostics pass on.
export function resolveDiagnosticsEnabled(env = process.env) {
  return resolveBoolFlag(env, "RECKON_DIAGNOSTICS");
}

const JS_RE = /\.[cm]?jsx?$/i; // .js .cjs .mjs .jsx
const TS_RE = /\.[cm]?tsx?$/i; // .ts .cts .mts .tsx
const PY_RE = /\.py$/i;

// Build the scoped diagnostics plan for a changed set. `hasFile(rel)` is injected (the caller wraps
// fs.existsSync against the workspace root) so this stays pure/testable. Returns an ordered list of
// { tool, command, files } — only checks whose toolchain is plausibly present are included:
//   • node --check   — per changed JS file; ALWAYS available (Node is the runtime). Pure syntax ground-truth.
//   • tsc --noEmit    — when tsconfig.json exists and TS files changed (project-wide; diagnostics filtered to changed).
//   • ruff check      — when a ruff config exists and Python changed; else
//   • pyflakes        — a best-effort Python check (parses nothing if the module is absent → no diagnostics).
// `binExists(name)` (optional, injected) can gate `npx`/`ruff` presence; when omitted those checks are still
// planned (the runner tolerates a missing binary — its output simply parses to zero diagnostics).
export function resolveDiagnosticsPlan(changedFiles, { hasFile = () => false } = {}) {
  const changed = [...new Set((changedFiles ?? []).filter(Boolean).map(norm))];
  const js = changed.filter((f) => JS_RE.test(f));
  const ts = changed.filter((f) => TS_RE.test(f));
  const py = changed.filter((f) => PY_RE.test(f));
  const plan = [];

  // JS: `node --check` is per-file (it validates one module at a time) and needs no project config.
  for (const f of js) {
    plan.push({ tool: "node-check", command: `node --check ${quote(f)}`, files: [f] });
  }

  // TS: a real type-check needs the project's tsconfig; run it project-wide and filter to changed files.
  if (ts.length > 0 && (hasFile("tsconfig.json") || hasFile("tsconfig.base.json"))) {
    plan.push({ tool: "tsc", command: "npx --no-install tsc --noEmit --pretty false", files: ts });
  }

  // Python: prefer ruff (fast, configured), else pyflakes; both scoped to the changed files.
  if (py.length > 0) {
    const hasRuff = hasFile("ruff.toml") || hasFile(".ruff.toml") || hasFile("pyproject.toml");
    const targets = py.map(quote).join(" ");
    if (hasRuff) {
      plan.push({ tool: "ruff", command: `ruff check ${targets}`, files: py });
    } else {
      plan.push({ tool: "pyflakes", command: `python -m pyflakes ${targets}`, files: py });
    }
  }
  return plan;
}

// ---- parsers: each tool's stdout/stderr -> [{ file, line, col, severity, message, tool }] ----------------

// tsc --noEmit --pretty false:  "src/foo.ts(12,5): error TS2322: Type 'x' is not assignable ..."
function parseTsc(text) {
  const out = [];
  const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+TS\d+:\s+(.+)$/gim;
  let m;
  while ((m = re.exec(text)) !== null) {
    out.push({ file: norm(m[1]), line: +m[2], col: +m[3], severity: m[4].toLowerCase(), message: m[5].trim(), tool: "tsc" });
  }
  return out;
}

// ruff check:  "src/foo.py:12:5: F821 Undefined name `x`"
function parseRuff(text) {
  const out = [];
  const re = /^(.+?):(\d+):(\d+):\s+([A-Z]+\d+)\s+(.+)$/gim;
  let m;
  while ((m = re.exec(text)) !== null) {
    out.push({ file: norm(m[1]), line: +m[2], col: +m[3], severity: "error", message: `${m[4]} ${m[5].trim()}`, tool: "ruff" });
  }
  return out;
}

// pyflakes:  "src/foo.py:12:5: undefined name 'x'"  or  "src/foo.py:3: 'os' imported but unused"
// (pyflakes reports both errors and unused-import warnings; we mark syntax/undefined as error, the rest warning.)
function parsePyflakes(text) {
  const out = [];
  const re = /^(.+?\.py):(\d+)(?::(\d+))?:\s+(.+)$/gim;
  let m;
  while ((m = re.exec(text)) !== null) {
    const message = m[4].trim();
    const severity = /undefined name|invalid syntax|syntax error|redefinition|used before/i.test(message) ? "error" : "warning";
    out.push({ file: norm(m[1]), line: +m[2], col: m[3] ? +m[3] : null, severity, message, tool: "pyflakes" });
  }
  return out;
}

// node --check emits, on stderr, the offending file:line then a blank line then `SyntaxError: ...`.
// `defaultFile` is the file the check ran on (node --check is per-file), used when the header path is absent.
function parseNodeCheck(text, defaultFile = null) {
  const s = String(text ?? "");
  const err = s.match(/^\s*((?:Syntax|Reference|Type)Error):\s*(.+)$/m);
  if (!err) return [];
  const header = s.match(/^(.*?):(\d+)\s*$/m); // "/abs/path/foo.mjs:3"
  const file = header ? norm(header[1]) : defaultFile ? norm(defaultFile) : "(unknown)";
  const line = header ? +header[2] : null;
  return [{ file, line, col: null, severity: "error", message: `${err[1]}: ${err[2].trim()}`, tool: "node-check" }];
}

// Dispatch to the right parser for a tool's combined output. `defaultFile` aids node-check's per-file run.
export function parseDiagnostics(output, { tool, defaultFile = null } = {}) {
  const text = String(output ?? "");
  switch (tool) {
    case "tsc":
      return parseTsc(text);
    case "ruff":
      return parseRuff(text);
    case "pyflakes":
      return parsePyflakes(text);
    case "node-check":
      return parseNodeCheck(text, defaultFile);
    default:
      return [];
  }
}

// Keep only diagnostics on files this run CHANGED — ground-truth about the edit, not the pre-existing codebase.
// Path comparison is by normalized basename-inclusive suffix so an absolute tsc/tsc path matches a repo-relative
// changed path (and vice-versa).
export function filterDiagnosticsToChanged(diags, changedFiles) {
  const changed = (changedFiles ?? []).filter(Boolean).map(norm);
  const matches = (diagFile) => {
    const d = norm(diagFile);
    return changed.some((c) => d === c || d.endsWith(`/${c}`) || c.endsWith(`/${d}`) || basenameEq(d, c));
  };
  return (diags ?? []).filter((x) => matches(x.file));
}
function basenameEq(a, b) {
  const ba = a.split("/").pop();
  const bb = b.split("/").pop();
  return ba && ba === bb;
}

// One-line footer summary of the error-severity diagnostics (warnings are noise for a "did the edit break it"
// check). Returns null when there are no errors, so the advisory stays quiet on a clean edit.
export function summarizeDiagnostics(diags) {
  const errors = (diags ?? []).filter((d) => d.severity === "error");
  if (errors.length === 0) return null;
  const shown = errors.slice(0, 8).map((d) => `${d.file}:${d.line ?? "?"} ${d.message}`);
  const more = errors.length - shown.length;
  return `${errors.length} diagnostic error(s) on changed files: ${shown.join("; ")}${more > 0 ? ` (+${more} more)` : ""}`;
}

// The fix-it feedback fed back to the agent (or shown as an advisory): the ground-truth errors the toolchain
// found in the edited files, which no test may cover. Returns null when clean.
export function buildDiagnosticsFeedback(diags) {
  const summary = summarizeDiagnostics(diags);
  if (!summary) return null;
  const errors = (diags ?? []).filter((d) => d.severity === "error");
  // v3.152.0 (harness): the summary line above states the total, and this list was capped at 20 without saying
  // so — a model shown twenty of thirty fixes twenty and finishes. The disclosure is the project's own
  // convention, applied here.
  const listed = errors.slice(0, 20);
  const hidden = errors.length - listed.length;
  return [
    "Post-edit diagnostics (the project's own compiler/linter, scoped to the files you changed) found errors that",
    "a test gate would MISS unless a test exercises that exact line. These are ground truth — fix them before finishing:",
    ...listed.map((d) => `  - ${d.file}:${d.line ?? "?"}${d.col ? `:${d.col}` : ""} [${d.tool}] ${d.message}`),
    ...(hidden > 0 ? [`  … and ${hidden} more error(s) not listed here — re-run the check after fixing these.`] : []),
    "Do not suppress the diagnostic (no blanket ignore / @ts-ignore / # noqa) — fix the underlying cause."
  ].join("\n");
}
