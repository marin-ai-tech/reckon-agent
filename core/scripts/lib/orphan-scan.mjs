// SPDX-License-Identifier: AGPL-3.0-or-later

// FEEDBACK (tester M8 — 3rd consecutive integration-gap axis, M7/M9/M8): the agent reliably lands an ISOLATED new
// module + unit tests, but under-does the INTEGRATION — M8's concrete shape was a new `station_records_system` module
// that was never WIRED into the tick pipeline (`grep RecordsSystem in sim.py/systems.py` = empty), so it's dead code:
// defined and unit-tested, but nothing in the engine ever calls it. That is structurally detectable — a NEW source
// module that defines a system/class but is referenced NOWHERE except itself (and its own test) is orphaned. This is
// the honest-gate catch for a confabulated "I integrated the system" when it was only DEFINED. Pure core; the repo
// reference lookup (git grep) is done by the companion and injected.

// Extract the primary "wireable" symbol a new module defines (a *System/*Manager/… class, else the first top-level
// class, else a named System-ish export). Returns the symbol name or null (a file that defines none is not a system
// module to wire — a helper, a data table, a script).
export function extractPrimaryExport(content) {
  const text = String(content ?? "");
  const sysClass = text.match(/(?:^|\n)[\t ]*(?:export\s+)?(?:default\s+)?class\s+([A-Z]\w*(?:System|Manager|Registry|Service|Engine|Controller|Handler|Subsystem))\b/);
  if (sysClass) return sysClass[1];
  const namedExport = text.match(/(?:export\s+(?:const|function|class)|module\.exports\s*=\s*(?:class\s+)?)\s*([A-Z]\w*(?:System|Manager|Registry|Service|Engine|Controller|Handler|Subsystem))\b/);
  if (namedExport) return namedExport[1];
  const anyClass = text.match(/(?:^|\n)[\t ]*(?:export\s+)?(?:default\s+)?class\s+([A-Z]\w*)\b/);
  return anyClass ? anyClass[1] : null;
}

export function isWireableModule(content) {
  return extractPrimaryExport(content) != null;
}

// Given the set of files that REFERENCE `symbol` across the repo, is the new module orphaned? Orphaned = referenced
// only by itself (and its own test) — i.e. nothing in the engine/pipeline wires it in. Path comparison is
// separator-insensitive. `isTestFile` (injected) excludes the module's own test from "wired".
function norm(p) {
  return String(p ?? "").replace(/\\/g, "/");
}
// FEEDBACK (reckon-office — four false positives in one project): a null lookup means the repo could NOT be
// searched (no git repo / untracked tree / unreadable root). That is UNDECIDABLE, not "nobody references it" —
// return false so the caller stays silent instead of calling a wired module dead.
export function isOrphaned(referencingFiles, moduleFile, { isTestFile } = {}) {
  if (!Array.isArray(referencingFiles)) return false;
  const self = norm(moduleFile);
  const others = (referencingFiles ?? []).map(norm).filter((f) => {
    if (f === self) return false;
    if (typeof isTestFile === "function" && isTestFile(f)) return false;
    return true;
  });
  return others.length === 0;
}

// Pure combiner: over the NEW source modules of a run (each { file, content, referencingFiles }), return the orphans
// — the ones that define a system/class but are referenced nowhere but themselves/their test. `isTestFile` injected.
export function detectOrphanedModules(newModules, { isTestFile } = {}) {
  const out = [];
  for (const m of newModules ?? []) {
    const symbol = extractPrimaryExport(m?.content);
    if (!symbol) continue; // not a wireable system module — skip (a helper/table/script)
    if (isOrphaned(m.referencingFiles, m.file, { isTestFile })) {
      out.push({ file: m.file, symbol });
    }
  }
  return out;
}
