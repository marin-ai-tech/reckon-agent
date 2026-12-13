// SPDX-License-Identifier: AGPL-3.0-or-later
// Background routine #2: documentation parity. Every release here updates CHANGELOG + README + eight port
// DOCS (4 ports × EN/RU); the recurring miss class is one surface drifting behind ("не вижу обновления для
// idea"). These checks are the mechanical form of that discipline. REPORT-ONLY, zero model calls.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT_DIR = path.join(ROOT, ".reckon", "routines");
const today = new Date().toISOString().slice(0, 10);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

import { suiteCountFrom, changelogEntry } from "./parity-lib.mjs";

const findings = [];
const lines = [`# Doc parity — ${today}`, ""];
const ok = (s) => lines.push(`- ✅ ${s}`);
const bad = (s) => {
  findings.push(s);
  lines.push(`- ❌ ${s}`);
};

const version = JSON.parse(read("package.json")).version;
lines.push(`Current version: **${version}**`, "");

// 1. CHANGELOG's newest entry is the current version.
const changelog = read("CHANGELOG.md");
const head = (changelog.match(/^## (\d+\.\d+\.\d+) —/m) ?? [])[1];
if (head === version) ok(`CHANGELOG head entry is ${head}`);
else bad(`CHANGELOG head entry is ${head ?? "not found"}, package version is ${version}`);

// 2. README is verified at the current version, and its suite count matches the CHANGELOG head entry's.
const readme = read("README.md");
if (readme.includes(`Verified at v${version}`)) ok(`README says "Verified at v${version}"`);
else bad(`README's "Verified at" line is not v${version}`);
{
  const rm = readme.match(/\*\*Test suite:\*\* (\d+) pass/);
  const readmeCount = rm ? Number(rm[1]) : null;
  const headCount = suiteCountFrom(changelogEntry(changelog, head));
  if (readmeCount !== null && headCount !== null && readmeCount !== headCount) {
    bad(`README suite count ${readmeCount} != CHANGELOG head entry's ${headCount}`);
  } else if (readmeCount !== null && headCount !== null) {
    ok(`suite count agrees across README and CHANGELOG head (${readmeCount})`);
  } else if (readmeCount === null) {
    bad("README no longer states a suite count — restore it or update this check");
  } else {
    // Not a pass and not a finding: a docs-only release states no count, and there is nothing to compare.
    lines.push(`- ⚠️ suite-count cross-check did not run: the ${head} entry states no count`);
  }
}

// 2b. README's stated finish-hold count matches the engine source. v3.107.0 raised the count 19→20 in the
// CHANGELOG (the telemetry pin demands it there) and the README sentence kept saying 19 for a release — a
// counted engine fact quoted in prose is exactly the drift class this routine exists for. Count the same way
// the hold-telemetry pin does: unique heldFinish("<id>") ids at agent.mjs call sites.
{
  const agentSrc = read("core/scripts/lib/agent.mjs");
  const holdIds = new Set([...agentSrc.matchAll(/heldFinish\("([a-z0-9-]+)"/g)].map((m) => m[1]));
  const rm = readme.match(/All (\d+) are exercised/);
  if (!rm) bad("README no longer states the hold count (\"All N are exercised\") — restore it or update this check");
  else if (Number(rm[1]) !== holdIds.size) bad(`README says "All ${rm[1]}" finish holds; the engine has ${holdIds.size}`);
  else ok(`README hold count matches the engine (${holdIds.size})`);
}

// 3. Every port DOCS (EN, and RU where the checkout carries it) documents the current version, and the version-stamp
// SETS agree everywhere. The trunk carries the claude/codex/opencode ports in English; other ports live on port/<name>
// branches and the Russian guides on lang/ru, so a guide is checked where it exists - an English one must.
const stampSets = new Map();
for (const port of ["cursor", "cline", "codex", "idea", "opencode"]) {
  if (!fs.existsSync(path.join(ROOT, "ports", port, "DOCS.md"))) continue;
  for (const file of [`ports/${port}/DOCS.md`, `ports/${port}/DOCS.ru.md`]) {
    if (file.endsWith(".ru.md") && !fs.existsSync(path.join(ROOT, file))) continue;
    const text = read(file);
    const stamps = [...new Set([...text.matchAll(/\(v(\d+\.\d+\.\d+)\)/g)].map((m) => m[1]))].sort();
    stampSets.set(file, stamps);
    if (stamps.includes(version)) ok(`${file} documents v${version}`);
    else bad(`${file} has NO v${version} bullet — the release story did not reach it`);
  }
}
{
  // A port added later starts its guide at its first release: it is compared with the reference from that release on.
  const all = [...stampSets.entries()];
  const refKey = all[0][0];
  const older = (a, b) => a.split(".").map(Number).reduce((d, n, i) => d || n - b.split(".").map(Number)[i], 0) < 0;
  for (const [file, stamps] of all.slice(1)) {
    const first = stamps.reduce((m, v) => (older(v, m) ? v : m), stamps[0] ?? "0.0.0");
    const ref = JSON.stringify(all[0][1].filter((v) => !older(v, first)));
    if (JSON.stringify(stamps) !== ref) bad(`${file} version-stamp set differs from ${refKey} — a bullet exists on one surface and not the other`);
  }
  if (!findings.some((f) => f.includes("version-stamp set"))) ok(`version-stamp sets identical across all ${all.length} DOCS (${all[0][1].length} stamped releases)`);
}

lines.push("", findings.length === 0 ? "**DOC PARITY GREEN.**" : `**DOC PARITY RED — ${findings.length} finding(s).**`);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, `doc-parity-${today}.md`), lines.join("\n") + "\n", "utf8");
const statusPath = path.join(OUT_DIR, "STATUS.md");
let status = "";
try {
  status = fs.readFileSync(statusPath, "utf8");
} catch {}
const block = `## doc-parity\n${today}: ${findings.length === 0 ? "GREEN" : `RED — ${findings.join("; ")}`}\n`;
fs.writeFileSync(statusPath, status.includes("## doc-parity") ? status.replace(/## doc-parity\n[^\n]*\n/, block) : status + block, "utf8");

console.log(findings.length === 0 ? "DOC PARITY GREEN" : `DOC PARITY RED — ${findings.length} finding(s); see ${path.join(OUT_DIR, `doc-parity-${today}.md`)}`);
process.exit(findings.length === 0 ? 0 : 1);
