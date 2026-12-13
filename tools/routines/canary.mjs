// SPDX-License-Identifier: AGPL-3.0-or-later
// Background routine #1 (operator direction, 2026-09: "давай попробуем и будем расширять в случае успеха").
// The daily deterministic canary: run every objective check this repository already owns — the engine suite,
// the external QA harness, the version-metadata check, and the six distribution artifacts' existence — and
// write a report. REPORT-ONLY by design: routines here produce evidence, never commits; landing changes stays
// with an explicit session that carries the full release discipline (CHANGELOG voice, DOCS ×8, category
// closure). Zero model calls — a canary must be free, or it will be turned off.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { distExpectation, suiteVerdict } from "./parity-lib.mjs";
import { portPresent } from "../../core/scripts/build-ports.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT_DIR = path.join(ROOT, ".reckon", "routines");
const HARNESS_DIR = process.env.RECKON_TESTS_DIR || path.resolve(ROOT, "..", "reckon-agent-tests");
const today = new Date().toISOString().slice(0, 10);

const findings = [];
const lines = [`# Canary — ${today}`, ""];
const note = (s) => lines.push(s);
const bad = (s) => {
  findings.push(s);
  lines.push(`- ❌ ${s}`);
};

// v3.172.1 (routine catch, canary-2026-09-17): a run that hits its budget is reported as exactly that. spawnSync
// kills the child and sets `error.code === "ETIMEDOUT"`; the old shape dropped that fact and the suite step
// rendered it as `pass=NaN fail=NaN`.
function run(cmd, args, cwd, timeoutMs = 600000) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32", timeout: timeoutMs });
  return { out: `${r.stdout ?? ""}\n${r.stderr ?? ""}`, status: r.status, timedOut: r.error?.code === "ETIMEDOUT", timeoutMs };
}

// 1. Engine suite. The budget is its own setting: the suite passed 10 minutes with v3.172.0's end-to-end cases
// (a real companion process against a local model server, three gate runs each), and on this shared machine
// a full run takes 12–16 minutes. A canary that cannot finish the suite is a canary about the canary.
const SUITE_BUDGET_MS = Number(process.env.RECKON_CANARY_SUITE_MS) > 0 ? Number(process.env.RECKON_CANARY_SUITE_MS) : 1800000;
{
  const r = run("npm", ["test"], ROOT, SUITE_BUDGET_MS);
  const v = suiteVerdict(r.out, { status: r.status, timedOut: r.timedOut, timeoutMs: r.timeoutMs });
  if (v.ok) note(`- ✅ suite: ${v.line}`);
  else bad(`suite: ${v.line} — see full output in this report's tail`);
  if (!v.ok) lines.push("", "```", r.out.slice(-4000), "```");
}

// 2. External QA harness (skipped gracefully when the sibling checkout is absent).
// ROUTINE CATCH (canary-2026-09-02-bj2-false-red.md — the scheduled session's own first finding): this used
// to re-judge the harness by its `failed` count and went RED every day a PINNED residual stood, while the
// harness's own second line said "GREEN on regressions — N expected failure(s) remain". A second verdict on
// top of an instrument's own verdict is the exact defect this engine flags elsewhere. The harness's EXIT
// CODE is authoritative now: 0 = green (expected failures are theirs to book), non-zero = news.
if (fs.existsSync(path.join(HARNESS_DIR, "run-batteries.mjs"))) {
  const { out, status, timedOut, timeoutMs } = run("node", ["run-batteries.mjs"], HARNESS_DIR);
  const m = out.match(/(\d+) batteries · (\d+) assertions passed · (\d+) failed/);
  const expected = out.match(/GREEN on regressions — (\d+) expected failure\(s\)/);
  if (status === 0 && m) {
    note(`- ✅ harness (self-verdict, exit 0): ${m[1]} batteries · ${m[2]} assertions · ${m[3]} failed${expected ? ` — ${expected[1]} pinned residual(s), tracked by the harness itself` : ""}`);
  } else if (timedOut) {
    bad(`harness TIMED OUT after ${Math.round(timeoutMs / 1000)} s with no summary — the run was killed, not judged`);
  } else {
    bad(`harness exit ${status ?? "?"}: ${m ? `${m[3]} failed` : "summary line not found"} — the harness itself calls this news`);
  }
} else {
  note(`- ⚠️ harness: skipped (${HARNESS_DIR} not found)`);
}

// 3. Version metadata coherence.
{
  const { out, status } = run("npm", ["run", "check-version"], ROOT);
  if (status === 0) note("- ✅ check-version: all metadata matches");
  else bad(`check-version failed: ${out.trim().split("\n").slice(-2).join(" / ")}`);
}

// 4. The six distribution artifacts exist at the current version (the "не вижу обновления" class).
{
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  // Only the ports in this checkout: the trunk carries claude/codex/opencode, the rest live on port/<name> branches.
  const artifacts = [
    `ports/cursor/dist/reckon-cursor-v${version}.zip`,
    `ports/cline/dist/reckon-cline-v${version}.zip`,
    `ports/codex/dist/reckon-codex-v${version}.zip`,
    `ports/cli/dist/reckon-cli-v${version}.zip`,
    `ports/opencode/dist/reckon-opencode-v${version}.zip`,
    `ports/idea/build/distributions/Reckon-${version}.zip`,
    "ports/idea/src/main/resources/engine/engine.zip"
  ].filter((rel) => portPresent(ROOT, rel.split("/")[1]));
  // v3.153.1: a missing artifact was one finding whatever it meant, so the IntelliJ zip — which needs an SDK
  // this machine does not have — made the canary red EVERY day. A signal that is always red carries nothing
  // when something new breaks. "Cannot be built here" and "could be built and the build fell behind" are
  // different facts and are distinguishable: a distribution directory holding OTHER builds but not this
  // version is stale, and that is the regression this check exists for; a directory holding no build of that
  // artifact at all has simply never been built here.
  for (const rel of artifacts) {
    const state = distExpectation(ROOT, rel, version);
    if (state === "present") note(`- ✅ dist: ${rel}`);
    else if (state === "stale") bad(`dist missing at current version: ${rel} (the directory holds older builds — this one fell behind)`);
    else note(`- ⚠️ dist never built on this machine: ${rel} — known-absent, not a regression`);
  }
}

lines.push("", findings.length === 0 ? "**CANARY GREEN.**" : `**CANARY RED — ${findings.length} finding(s).**`);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, `canary-${today}.md`), lines.join("\n") + "\n", "utf8");

// STATUS.md: one compact block per routine, newest state only — the thing a session reads first.
const statusPath = path.join(OUT_DIR, "STATUS.md");
let status = "";
try {
  status = fs.readFileSync(statusPath, "utf8");
} catch {}
const block = `## canary\n${today}: ${findings.length === 0 ? "GREEN" : `RED — ${findings.join("; ")}`}\n`;
const replaced = status.includes("## canary") ? status.replace(/## canary\n[^\n]*\n/, block) : status + block;
fs.writeFileSync(statusPath, replaced, "utf8");

// Prune reports older than 14 days.
for (const f of fs.readdirSync(OUT_DIR)) {
  const m = /^(?:canary|doc-parity)-(\d{4}-\d{2}-\d{2})\.md$/.exec(f);
  if (m && Date.now() - Date.parse(m[1]) > 14 * 86400000) fs.unlinkSync(path.join(OUT_DIR, f));
}

console.log(findings.length === 0 ? "CANARY GREEN" : `CANARY RED — ${findings.length} finding(s); see ${path.join(OUT_DIR, `canary-${today}.md`)}`);
process.exit(findings.length === 0 ? 0 : 1);
