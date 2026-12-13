// SPDX-License-Identifier: AGPL-3.0-or-later
// SHA-256 manifest for a Reckon serve package: write, hash and verify every file.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MANIFEST_NAME = "manifest.json";

function posixRel(from, file) {
  return path.relative(from, file).split(path.sep).join("/");
}

function walkFiles(dir, rel = "", out = []) {
  const entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    const full = path.join(dir, rel, entry.name);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walkFiles(dir, child, out);
    else if (stat.isFile()) out.push(child);
  }
  return out;
}

function hashFile(file) {
  const buf = fs.readFileSync(file);
  return { sha256: createHash("sha256").update(buf).digest("hex"), size: buf.length };
}

/** Every regular file under `dir`, as posix relative paths, with SHA-256 and size, sorted by path. */
export function hashTree(dir) {
  const files = walkFiles(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files.map((rel) => {
    const { sha256, size } = hashFile(path.join(dir, rel.split("/").join(path.sep)));
    return { path: rel, sha256, size };
  });
}

function filesWithoutManifest(files) {
  return files.filter((f) => f.path !== MANIFEST_NAME);
}

/** Write `manifest.json` into `dir`. `meta` supplies reckonVersion, nodeVersion and target. */
export function writeManifest(dir, meta = {}) {
  const files = filesWithoutManifest(hashTree(dir));
  const manifest = {
    v: 1,
    reckonVersion: meta.reckonVersion ?? meta.version ?? "",
    nodeVersion: meta.nodeVersion ?? "",
    target: meta.target ?? "",
    files
  };
  fs.writeFileSync(path.join(dir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

function readManifest(dir) {
  const file = path.join(dir, MANIFEST_NAME);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Compare the tree to `manifest.json` (the manifest file itself is excluded).
 * @returns {{ ok: boolean, problems: { path: string, reason: "missing"|"changed"|"extra" }[] }}
 */
export function verifyManifest(dir) {
  const manifest = readManifest(dir);
  const problems = [];
  if (!manifest || !Array.isArray(manifest.files)) {
    problems.push({ path: MANIFEST_NAME, reason: "missing" });
    return { ok: false, problems };
  }
  const actual = new Map(filesWithoutManifest(hashTree(dir)).map((f) => [f.path, f]));
  const expected = new Map();
  for (const entry of manifest.files) {
    if (!entry || entry.path === MANIFEST_NAME) continue;
    expected.set(entry.path, entry);
  }
  for (const [p, exp] of expected) {
    const got = actual.get(p);
    if (!got) problems.push({ path: p, reason: "missing" });
    else if (got.sha256 !== exp.sha256 || (exp.size !== undefined && got.size !== exp.size)) problems.push({ path: p, reason: "changed" });
  }
  for (const p of actual.keys()) {
    if (!expected.has(p)) problems.push({ path: p, reason: "extra" });
  }
  problems.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { ok: problems.length === 0, problems };
}
