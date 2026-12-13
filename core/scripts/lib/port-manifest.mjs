// SPDX-License-Identifier: AGPL-3.0-or-later
// Stage 1 of the port pipeline (v3.169.0; docs/port-pipeline-proposal.md §4.1): the manifest is DERIVED, not
// written. The second field campaign spent five runs, four inventories, a merge script and ~$1.0 hand-building
// `migration-contract.json` — 99 operations with their wire shape — and the manifest came out with wrong verbs
// (`POST /files/{uuid}` recorded as PUT), which the port then followed. The engine's port mode derives, before
// the first model call, the surface, the signature types with their origins, the source tests with the
// operations they exercise, the contract literals, the dependency roots — and, since L7, the wire shape per
// operation. This module writes that derivation out as one operator-owned file, deterministic, no model, so a
// port run and an independent review have the same oracle and nobody types a verb by hand.
//
// The file is the operator's (`reckon-port-manifest.json` in the workspace root by default); `.reckon/` stays the
// engine's. A `sources` block is left for the operator: the OpenAPI / JSON schema, the DTO source or JAR, the
// sanitized fixtures — what no derivation can supply. Entries are sorted so two runs on one tree diff clean.
import fs from "node:fs";
import path from "node:path";

import {
  deriveSourceSurface, portSourceFiles, listLanguageFiles, listLanguageTestFiles, collectTestCases, mergeTypeShapes,
  buildTargetIndex, reconcileMigrationMap, fieldParity, testParity, signatureTypeRefs, referencedTypeParity, typeOrigins,
  ownPackageRoots, domainTypeUsage, sourceDependencies, goModulePath, dependencyParity, listFixtureFiles, fixtureParity,
  contractParity, readMigrationMap, recordedDeclarations, mergeDeclarations, parsePortDeclarations, portCoverageLine,
  PORT_LANGUAGES
} from "./migration-map.mjs";
import { treeWireSignatures, wireParity } from "./wire-parity.mjs";

export const MANIFEST_SCHEMA_VERSION = 1;
export const DEFAULT_MANIFEST_NAME = "reckon-port-manifest.json";

const sortBy = (key) => (a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? ""));
const setList = (s) => [...(s ?? [])].sort();

/** The language pair a previous port run recorded in `.reckon/migration-map.json` — or an earlier manifest's — or null. */
export function recordedPortPair(workspaceRoot, { manifestName = DEFAULT_MANIFEST_NAME } = {}) {
  const map = readMigrationMap(workspaceRoot);
  if (map?.source && map?.target) return { source: map.source, target: map.target };
  try {
    const m = JSON.parse(fs.readFileSync(path.join(workspaceRoot, manifestName), "utf8"));
    if (m?.source?.lang && m?.target?.lang) return { source: m.source.lang, target: m.target.lang };
  } catch {
    /* no manifest yet */
  }
  return null;
}

/**
 * v3.170.0 — what the operator supplied under the manifest's `sources`: `{ present, covered, named, missing }`.
 * `named` are the `schema` / `dtoSource` entries whose path IS in the workspace, `missing` the ones that are not
 * — a path that names nothing is no source. `covered` is what turns a domain type's `blocked` row back into an
 * ordinary obligation: the shape is available, so the model can port it and a declaration is a declaration.
 */
export function manifestSources(workspaceRoot, { manifestName = DEFAULT_MANIFEST_NAME } = {}) {
  let m = null;
  try {
    m = JSON.parse(fs.readFileSync(path.join(workspaceRoot, manifestName), "utf8"));
  } catch {
    return { present: false, covered: false, named: [], missing: [] };
  }
  const src = m && typeof m === "object" && m.sources && typeof m.sources === "object" ? m.sources : {};
  const named = [];
  const missing = [];
  for (const key of ["schema", "dtoSource"]) {
    const p = typeof src[key] === "string" ? src[key].trim() : "";
    if (!p) continue;
    (fs.existsSync(path.resolve(workspaceRoot, p)) ? named : missing).push({ key, path: p });
  }
  return { present: true, covered: named.length > 0, named, missing };
}

/** The languages with files in the tree, most files first — what `--source` / `--target` default from. */
export function languagesPresent(workspaceRoot) {
  const out = [];
  for (const lang of Object.keys(PORT_LANGUAGES)) {
    const n = listLanguageFiles(workspaceRoot, lang, { maxFiles: 300 }).length;
    if (n > 0) out.push({ lang, files: n });
  }
  return out.sort((a, b) => b.files - a.files);
}

/**
 * Build the manifest for `workspaceRoot`, source → target. `declarations` are the recorded ones from the
 * migration map plus `summaryText` (PORT-MAP / PORT-SKIP lines an operator wants read); `referencedFiles`
 * scopes the surface the way a brief's paths do.
 */
export function buildPortManifest(workspaceRoot, { source, target, summaryText = "", referencedFiles = [], version = null, now = new Date() } = {}) {
  if (!source || !target) throw new Error("port-manifest needs a source and a target language");
  const surface = deriveSourceSurface(workspaceRoot, source, { referencedFiles });
  const workFiles = portSourceFiles(workspaceRoot, source, referencedFiles);
  const sourceFiles = workFiles.length > 0 ? workFiles : [...new Set(surface.entries.map((e) => e.file))];
  const sourceTexts = [];
  for (const rel of sourceFiles.slice(0, 120)) {
    try {
      sourceTexts.push({ file: rel, text: fs.readFileSync(path.join(workspaceRoot, rel), "utf8") });
    } catch {
      /* unreadable — the surface row still holds */
    }
  }
  const sourceShapes = mergeTypeShapes(sourceTexts.map((t) => t.text), source);
  let sourceTests = [];
  try {
    sourceTests = collectTestCases(workspaceRoot, source, listLanguageTestFiles(workspaceRoot, source));
  } catch {
    sourceTests = [];
  }
  const targetFiles = [];
  for (const rel of listLanguageFiles(workspaceRoot, target, { maxFiles: 300 })) {
    try {
      const abs = path.join(workspaceRoot, rel);
      if (fs.statSync(abs).size > 512 * 1024) continue;
      targetFiles.push({ file: rel, text: fs.readFileSync(abs, "utf8") });
    } catch {
      /* unreadable target file */
    }
  }
  const targetTexts = targetFiles.map((t) => t.text);
  const targetIndex = buildTargetIndex(targetTexts, target);
  const declarations = mergeDeclarations(recordedDeclarations(readMigrationMap(workspaceRoot), { source, target }), parsePortDeclarations(summaryText));
  const reconciled = reconcileMigrationMap(surface.entries, targetIndex, declarations, { sourceShapes });
  const parity = fieldParity(reconciled, sourceShapes, targetIndex.shapes, declarations);
  let targetTests = [];
  try {
    targetTests = collectTestCases(workspaceRoot, target, listLanguageTestFiles(workspaceRoot, target));
  } catch {
    targetTests = [];
  }
  const tests = sourceTests.length > 0 ? testParity(sourceTests, targetTests, declarations, { reconciled }) : null;
  const contract = contractParity(sourceTexts, targetTexts, declarations, { lang: source });
  const referenced = [...new Set(sourceTexts.flatMap((t) => signatureTypeRefs(t.text, source)))];
  const declaredTypes = new Set(reconciled.entries.filter((e) => e.kind === "type").map((e) => e.name));
  const usage = domainTypeUsage(sourceTexts, source, referenced.filter((n) => !declaredTypes.has(n)));
  const referencedTypes = referencedTypeParity(referenced, reconciled, {
    targetIndex, declarations, origins: typeOrigins(sourceTexts, source), ownRoots: ownPackageRoots(sourceTexts, source), usage
  });
  const deps = dependencyParity(sourceDependencies(sourceTexts, source, { goModule: source === "go" ? goModulePath(workspaceRoot) : null }), declarations);
  let fixtures = null;
  try {
    const fixtureFiles = listFixtureFiles(workspaceRoot);
    if (fixtureFiles.length > 0) {
      const targetTestTexts = [];
      for (const rel of listLanguageTestFiles(workspaceRoot, target, { maxFiles: 300 })) {
        try { targetTestTexts.push(fs.readFileSync(path.join(workspaceRoot, rel), "utf8")); } catch { /* unreadable */ }
      }
      fixtures = fixtureParity(fixtureFiles, { targetTestTexts, targetFiles: targetFiles.map((t) => t.file) }, declarations);
    }
  } catch {
    fixtures = null;
  }
  const sourceSigs = treeWireSignatures(sourceTexts, source);
  const targetSigs = treeWireSignatures(targetFiles, target);
  const wire = wireParity(reconciled, sourceSigs, targetSigs, declarations);
  const wireByOp = new Map();
  for (const w of wire.entries) {
    const l = wireByOp.get(w.op) ?? [];
    l.push(w);
    wireByOp.set(w.op, l);
  }
  const opStatus = (e) => (e.status === "ported" ? (e.via === "PORT-MAP" ? "declared" : "ported") : e.status === "skipped" ? "declared" : e.status === "not-gated" ? "informational" : "open");
  const operations = reconciled.entries
    .filter((e) => e.kind !== "type")
    .map((e) => {
      const s = sourceSigs.get(e.name);
      const rows = wireByOp.get(e.name) ?? [];
      return {
        id: e.name,
        kind: e.kind,
        file: e.file ?? null,
        status: opStatus(e),
        target: e.target ?? null,
        via: e.via ?? null,
        reason: e.reason ?? null,
        ...(e.delegatesTo ? { delegatesTo: e.delegatesTo } : {}),
        wire: s ? { verbs: setList(s.verbs), paths: setList(s.paths), headers: setList(s.headers), keys: setList(s.keys) } : null,
        wireParity: rows.length
          ? { met: rows.filter((r) => r.status === "met").length, declared: rows.filter((r) => r.status === "declared").length, open: rows.filter((r) => r.status === "open").map((r) => ({ kind: r.kind, literal: r.literal, note: r.note ?? null })) }
          : null
      };
    })
    .sort(sortBy("id"));
  const types = [
    ...reconciled.entries.filter((e) => e.kind === "type").map((e) => ({
      name: e.name, origin: "source", from: null, file: e.file ?? null, status: e.status === "ported" ? (e.hollow ? "open" : e.thin ? "open" : e.via === "PORT-MAP" ? "declared" : "met") : e.status === "skipped" ? "declared" : referencedTypes.entries.find((r) => r.name === e.name)?.status ?? "informational",
      target: e.target ?? null, note: e.hollow ? "hollow" : e.thin ? "thin" : null
    })),
    ...referencedTypes.entries.filter((r) => r.origin !== "source").map((r) => ({
      name: r.name, origin: r.origin, from: r.from ?? null, file: null, status: r.status, target: r.target ?? null,
      usedFields: setList(usage.get(r.name)), note: r.note ?? null
    }))
  ].sort(sortBy("name"));
  const fields = parity.pairs.flatMap((p) => p.fields.map((f) => ({ type: p.name, field: f.name, status: f.status, target: f.target ? `${p.target}.${f.target}` : null }))).sort((a, b) => `${a.type}.${a.field}`.localeCompare(`${b.type}.${b.field}`));
  const testRows = (tests?.entries ?? []).map((t) => ({ name: t.name, file: t.file, calls: setList(sourceTests.find((s) => s.name === t.name)?.calls), status: t.status, target: t.target ?? null, note: t.note ?? null })).sort(sortBy("name"));
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generatedBy: `reckon-agent${version ? ` ${version}` : ""}`,
    generatedAt: now.toISOString(),
    source: { lang: source, files: sourceFiles.length, lines: sourceTexts.reduce((n, t) => n + t.text.split("\n").length, 0) },
    target: { lang: target, files: targetFiles.length },
    summary: {
      ops: { total: reconciled.ported + reconciled.skipped + reconciled.missing.length, ported: reconciled.ported, declared: reconciled.skipped, open: reconciled.missing.length },
      types: { total: referencedTypes.total, met: referencedTypes.met, declared: referencedTypes.declared, open: referencedTypes.open, framework: referencedTypes.framework, unknown: referencedTypes.unknown },
      fields: { total: fields.length, closed: fields.filter((f) => f.status !== "open").length },
      tests: tests ? { total: tests.total, met: tests.met, declared: tests.declared, open: tests.open, targetTotal: tests.targetTotal } : null,
      contract: { total: contract.total, met: contract.met, declared: contract.declared, open: contract.open },
      wire: { total: wire.total, met: wire.met, declared: wire.declared, open: wire.open, judgedOps: wire.judgedOps, abstainedOps: wire.abstainedOps },
      deps: { total: deps.total, declared: deps.declared, open: deps.open },
      fixtures: fixtures ? { total: fixtures.total, met: fixtures.met, declared: fixtures.declared, open: fixtures.open } : null
    },
    operations,
    types,
    fields,
    tests: testRows,
    contract: contract.entries.map((c) => ({ literal: c.literal, file: c.file, status: c.status, target: c.target ?? null })).sort(sortBy("literal")),
    dependencies: deps.entries.map((d) => ({ root: d.root, file: d.file, status: d.status, target: d.target ?? null })).sort(sortBy("root")),
    fixtures: (fixtures?.entries ?? []).map((f) => ({ fixture: f.fixture, file: f.file, status: f.status })).sort(sortBy("fixture")),
    declarations: {
      skips: [...declarations.skips].map(([name, reason]) => ({ name, reason })).sort(sortBy("name")),
      maps: [...declarations.maps].map(([name, target]) => ({ name, target })).sort(sortBy("name"))
    },
    sources: {
      schema: null,
      dtoSource: null,
      fixtures: [],
      note: "operator-owned: the OpenAPI / JSON schema, the DTO source or JAR, sanitized wire fixtures — what no derivation from the tree can supply. Absent, a domain type's shape is known only as far as the source uses it."
    }
  };
  manifest.coverageLine = portCoverageLine({
    source, target, ported: reconciled.ported, skipped: reconciled.skipped, missingCount: reconciled.missing.length,
    contract: manifest.summary.contract, types: reconciled.types,
    referencedTypes: { ...manifest.summary.types, missing: referencedTypes.entries.filter((e) => e.status === "open").map((e) => e.name) },
    wire: { ...manifest.summary.wire, offOps: wire.ops.filter((o) => o.open > 0).map((o) => o.op) }
  });
  return manifest;
}

/** Write the manifest as pretty JSON; returns the absolute path. */
export function writePortManifest(workspaceRoot, manifest, { out = DEFAULT_MANIFEST_NAME } = {}) {
  const abs = path.isAbsolute(out) ? out : path.join(workspaceRoot, out);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return abs;
}

/** The operator's summary — what the run would hold on, in the order the holds fire. */
export function renderPortManifest(manifest, { cap = 12 } = {}) {
  const s = manifest.summary;
  const lines = [
    `Port manifest — ${manifest.source.lang} → ${manifest.target.lang} · ${manifest.source.files} source file(s), ${manifest.source.lines} lines · ${manifest.target.files} target file(s)`,
    `  ${manifest.coverageLine}`,
    `  operations ${s.ops.ported + s.ops.declared}/${s.ops.total}${s.ops.declared ? ` (${s.ops.declared} declared)` : ""}${s.ops.open ? ` · ${s.ops.open} open` : ""}`,
    `  signature types ${s.types.met + s.types.declared}/${s.types.total}${s.types.framework ? ` (${s.types.framework} framework, not judged)` : ""}${s.types.open ? ` · ${s.types.open} open` : ""}`,
    `  wire ${s.wire.met + s.wire.declared}/${s.wire.total} over ${s.wire.judgedOps} op(s)${s.wire.abstainedOps ? ` (${s.wire.abstainedOps} not judged)` : ""}${s.wire.open ? ` · ${s.wire.open} open` : ""}`,
    s.tests ? `  tests ${s.tests.met + s.tests.declared}/${s.tests.total}${s.tests.open ? ` · ${s.tests.open} open` : ""}` : "  tests: none in the source",
    `  contract ${s.contract.met + s.contract.declared}/${s.contract.total}${s.contract.open ? ` · ${s.contract.open} open` : ""} · deps ${s.deps.declared}/${s.deps.total}`
  ];
  const openOps = manifest.operations.filter((o) => o.status === "open").map((o) => o.id);
  if (openOps.length) lines.push(`  open operations: ${openOps.slice(0, cap).join(", ")}${openOps.length > cap ? ` (+${openOps.length - cap} more)` : ""}`);
  const offWire = manifest.operations.filter((o) => o.wireParity?.open?.length);
  for (const o of offWire.slice(0, cap)) {
    lines.push(`  wire ${o.id} -> ${o.target}: ${o.wireParity.open.map((w) => (w.kind === "verb" ? `verb ${w.literal}` : `${w.kind} "${w.literal}"`) + (w.note ? ` (${w.note})` : "")).join("; ")}`);
  }
  if (offWire.length > cap) lines.push(`  … and ${offWire.length - cap} more operation(s) off the source's wire, in the manifest`);
  const openTypes = manifest.types.filter((t) => t.status === "open").map((t) => `${t.name}${t.origin === "domain" ? ` (from ${t.from})` : ""}`);
  if (openTypes.length) lines.push(`  open types: ${openTypes.slice(0, cap).join(", ")}${openTypes.length > cap ? ` (+${openTypes.length - cap} more)` : ""}`);
  const openTests = manifest.tests.filter((t) => t.status === "open").map((t) => t.name);
  if (openTests.length) lines.push(`  open tests: ${openTests.slice(0, cap).join(", ")}${openTests.length > cap ? ` (+${openTests.length - cap} more)` : ""}`);
  lines.push("  sources: none declared — add the schema / DTO source / fixtures under `sources` in the manifest.");
  return lines.join("\n");
}
