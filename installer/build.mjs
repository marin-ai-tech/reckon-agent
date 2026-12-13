// SPDX-License-Identifier: AGPL-3.0-or-later
// Build per-system Reckon serve packages with a bundled, receipt-checked Node.js runtime.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";

import { zipDirectory } from "../core/port-kit/zip.mjs";
import { writeManifest } from "./lib/manifest.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(here, "..");
const DEFAULT_RUNTIMES_DIR = "/node-runtimes";
const ENGINE_GLOBS = ["core/scripts", "core/prompts", "core/schemas", "core/skills", "core/package.json"];
const EXEC_MODE = 0o755;

export const RELEASE_TARGETS = ["windows-x64", "macos-arm64", "macos-x64"];
export const TEST_TARGET = "linux-x64";

function sha256File(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function pinnedNodeVersion(repoRoot) {
  const file = path.join(repoRoot, "installer", "node-version.json");
  const raw = readJson(file);
  const version = String(raw?.version ?? "").trim();
  if (!version) throw new Error(`installer/node-version.json has no version`);
  return version;
}

function packageVersion(repoRoot, override) {
  if (override) return String(override);
  return String(readJson(path.join(repoRoot, "package.json")).version);
}

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(src, dest, mode) {
  mkdirp(path.dirname(dest));
  fs.copyFileSync(src, dest);
  if (mode !== undefined) fs.chmodSync(dest, mode);
}

// A .cmd file runs under cmd.exe, which wants CRLF; git may hand it over with LF on the build host.
function copyCmd(src, dest) {
  mkdirp(path.dirname(dest));
  fs.writeFileSync(dest, fs.readFileSync(src, "utf8").split(String.fromCharCode(13)).join("").split(String.fromCharCode(10)).join(String.fromCharCode(13, 10)));
}

function listGitFiles(repoRoot, specs) {
  const result = spawnSync("git", ["ls-files", "-z", "--", ...specs], { cwd: repoRoot, encoding: "buffer" });
  if (result.status !== 0) {
    const err = (result.stderr ?? result.stdout ?? "").toString("utf8").trim();
    throw new Error(`git ls-files failed (${result.status}): ${err}`);
  }
  const raw = result.stdout ?? Buffer.alloc(0);
  return raw.toString("utf8").split("\0").map((s) => s.trim()).filter(Boolean);
}

/** Every archive in `runtimesDir` must match `node-receipt.json`. Throws before any package is built. */
export function verifyNodeRuntimes(runtimesDir, nodeVersion) {
  const receiptPath = path.join(runtimesDir, "node-receipt.json");
  if (!fs.existsSync(receiptPath)) throw new Error(`missing runtime receipt: ${receiptPath}`);
  let receipt;
  try {
    receipt = readJson(receiptPath);
  } catch (error) {
    throw new Error(`unreadable runtime receipt: ${error.message}`);
  }
  if (String(receipt.version ?? "") !== String(nodeVersion)) {
    throw new Error(`runtime receipt version ${JSON.stringify(receipt.version)} does not match pinned Node ${nodeVersion}`);
  }
  if (!Array.isArray(receipt.files)) throw new Error("runtime receipt has no files list");
  const listed = new Map();
  for (const entry of receipt.files) {
    if (!entry?.name || !entry?.sha256) throw new Error("runtime receipt entry is missing name or sha256");
    listed.set(entry.name, String(entry.sha256).toLowerCase());
  }
  for (const [name, expected] of listed) {
    const file = path.join(runtimesDir, name);
    if (!fs.existsSync(file)) throw new Error(`missing runtime archive: ${name}`);
    const got = sha256File(file).toLowerCase();
    if (got !== expected) throw new Error(`runtime hash mismatch: ${name}`);
  }
  for (const name of fs.readdirSync(runtimesDir)) {
    const full = path.join(runtimesDir, name);
    if (!fs.statSync(full).isFile()) continue;
    if (name === "node-receipt.json") continue;
    if (!listed.has(name)) throw new Error(`runtime archive not in the receipt: ${name}`);
  }
}

function findEocd(tail, fileSize) {
  const tailStart = fileSize - tail.length;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== 0x06054b50) continue;
    const commentLen = tail.readUInt16LE(i + 20);
    if (tailStart + i + 22 + commentLen === fileSize) {
      return {
        entries: tail.readUInt16LE(i + 10),
        cdSize: tail.readUInt32LE(i + 12),
        cdOffset: tail.readUInt32LE(i + 16)
      };
    }
  }
  throw new Error("zip: end of central directory not found");
}

function readExact(fd, offset, length) {
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, offset);
  if (n !== length) throw new Error("zip: short read");
  return buf;
}

/** Read selected members from a zip using the central directory and inflateRawSync. No unzip binary. */
export function extractZipMembers(zipPath, destDir, members) {
  const want = new Map(members.map((m) => [m.member.split("\\").join("/"), m.dest]));
  const fd = fs.openSync(zipPath, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const tailSize = Math.min(size, 22 + 65535);
    const tail = readExact(fd, size - tailSize, tailSize);
    const eocd = findEocd(tail, size);
    const cd = readExact(fd, eocd.cdOffset, eocd.cdSize);
    let found = 0;
    let offset = 0;
    while (offset + 46 <= cd.length) {
      if (cd.readUInt32LE(offset) !== 0x02014b50) throw new Error("zip: bad central-directory signature");
      const method = cd.readUInt16LE(offset + 10);
      const compSize = cd.readUInt32LE(offset + 20);
      const uncompSize = cd.readUInt32LE(offset + 24);
      const nameLen = cd.readUInt16LE(offset + 28);
      const extraLen = cd.readUInt16LE(offset + 30);
      const commentLen = cd.readUInt16LE(offset + 32);
      const localOffset = cd.readUInt32LE(offset + 42);
      const name = cd.slice(offset + 46, offset + 46 + nameLen).toString("utf8").split("\\").join("/");
      offset += 46 + nameLen + extraLen + commentLen;
      const dest = want.get(name);
      if (!dest) continue;
      const local = readExact(fd, localOffset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50) throw new Error(`zip: bad local header for ${name}`);
      const localNameLen = local.readUInt16LE(26);
      const localExtraLen = local.readUInt16LE(28);
      const dataOffset = localOffset + 30 + localNameLen + localExtraLen;
      const compressed = readExact(fd, dataOffset, compSize);
      let raw;
      if (method === 0) raw = compressed;
      else if (method === 8) raw = inflateRawSync(compressed);
      else throw new Error(`zip: unsupported method ${method} for ${name}`);
      if (uncompSize && raw.length !== uncompSize) throw new Error(`zip: size mismatch for ${name}`);
      mkdirp(path.dirname(dest));
      fs.writeFileSync(dest, raw);
      found += 1;
    }
    const missing = [...want.keys()].filter((name) => !fs.existsSync(want.get(name)));
    if (missing.length) throw new Error(`zip: missing members in ${path.basename(zipPath)}: ${missing.join(", ")}`);
    return found;
  } finally {
    fs.closeSync(fd);
  }
}

function extractTarMembers(archive, destDir, members) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-tar-"));
  try {
    for (const { member, dest, mode } of members) {
      const result = spawnSync("tar", ["-xzf", archive, "-C", tmp, member], { encoding: "utf8" });
      if (result.status !== 0) {
        throw new Error(`tar -xzf failed for ${member} (${result.status}): ${(result.stderr || result.stdout || "").trim()}`);
      }
      const src = path.join(tmp, ...member.split("/"));
      if (!fs.existsSync(src)) throw new Error(`tar member not extracted: ${member}`);
      copyFile(src, dest, mode);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function targetSpec(target, nodeVersion) {
  if (target === "windows-x64") {
    const prefix = `node-v${nodeVersion}-win-x64`;
    return {
      target,
      kind: "zip",
      archive: `${prefix}.zip`,
      nodeRel: "node/node.exe",
      wrapper: "cmd",
      readme: "README-windows.txt",
      includeTray: true,
      members: [
        { member: `${prefix}/node.exe`, destRel: "node/node.exe" },
        { member: `${prefix}/LICENSE`, destRel: "node/LICENSE" }
      ]
    };
  }
  if (target === "macos-arm64" || target === "macos-x64") {
    const arch = target === "macos-arm64" ? "arm64" : "x64";
    const prefix = `node-v${nodeVersion}-darwin-${arch}`;
    return {
      target,
      kind: "tar",
      archive: `${prefix}.tar.gz`,
      nodeRel: "node/bin/node",
      wrapper: "command",
      readme: "README-macos.txt",
      includeTray: false,
      members: [
        { member: `${prefix}/bin/node`, destRel: "node/bin/node", mode: EXEC_MODE },
        { member: `${prefix}/LICENSE`, destRel: "node/LICENSE" }
      ]
    };
  }
  if (target === TEST_TARGET) {
    return {
      target,
      kind: "execPath",
      archive: null,
      nodeRel: "node/bin/node",
      wrapper: "command",
      readme: "README-macos.txt",
      includeTray: false,
      members: []
    };
  }
  throw new Error(`unknown package target: ${target}`);
}

function copyEngine(repoRoot, programDir, { includeTray }) {
  const specs = includeTray ? [...ENGINE_GLOBS, "tray/windows"] : ENGINE_GLOBS;
  const files = listGitFiles(repoRoot, specs);
  if (!files.some((f) => f === "core/package.json" || f === "core/package.json".replace(/\\/g, "/"))) {
    // git ls-files with a file spec returns the file when tracked; fall back to a direct copy.
    const pkg = path.join(repoRoot, "core", "package.json");
    if (fs.existsSync(pkg)) copyFile(pkg, path.join(programDir, "core", "package.json"));
  }
  for (const rel of files) {
    const posix = rel.split(path.sep).join("/");
    if (!includeTray && posix.startsWith("tray/")) continue;
    const src = path.join(repoRoot, ...posix.split("/"));
    if (!fs.existsSync(src)) continue;
    copyFile(src, path.join(programDir, ...posix.split("/")));
  }
}

function copyInstaller(repoRoot, programDir, wrapper) {
  const srcDir = path.join(repoRoot, "installer");
  const destDir = path.join(programDir, "installer");
  copyFile(path.join(srcDir, "install.mjs"), path.join(destDir, "install.mjs"));
  copyFile(path.join(srcDir, "uninstall.mjs"), path.join(destDir, "uninstall.mjs"));
  const libDir = path.join(srcDir, "lib");
  for (const name of fs.readdirSync(libDir).sort()) {
    const src = path.join(libDir, name);
    if (!fs.statSync(src).isFile()) continue;
    copyFile(src, path.join(destDir, "lib", name));
  }
  if (wrapper === "cmd") {
    copyCmd(path.join(srcDir, "Uninstall.cmd"), path.join(destDir, "Uninstall.cmd"));
  } else {
    copyFile(path.join(srcDir, "Uninstall.command"), path.join(destDir, "Uninstall.command"));
    fs.chmodSync(path.join(destDir, "Uninstall.command"), EXEC_MODE);
  }
}

/**
 * Build the unpacked `Reckon/` tree for one target into `destDir`.
 * The `linux-x64` target is for tests only: it copies `process.execPath` as `node/bin/node`.
 */
export async function buildPackageTree({ repoRoot, destDir, version, target, runtimesDir, nodeVersion, nodeBinary } = {}) {
  if (!repoRoot || !destDir || !version || !target) throw new Error("buildPackageTree requires repoRoot, destDir, version and target");
  const nodeVer = nodeVersion || pinnedNodeVersion(repoRoot);
  const spec = targetSpec(target, nodeVer);
  mkdirp(destDir);

  if (spec.kind === "zip" || spec.kind === "tar") {
    if (!runtimesDir) throw new Error("runtimesDir is required for release targets");
    const archive = path.join(runtimesDir, spec.archive);
    const members = spec.members.map((m) => ({ ...m, dest: path.join(destDir, ...m.destRel.split("/")) }));
    if (spec.kind === "zip") extractZipMembers(archive, destDir, members);
    else extractTarMembers(archive, destDir, members);
  } else {
    const src = nodeBinary || process.execPath;
    copyFile(src, path.join(destDir, "node", "bin", "node"), EXEC_MODE);
  }

  const license = path.join(repoRoot, "LICENSE");
  const notice = path.join(repoRoot, "NOTICE.md");
  if (!fs.existsSync(license) || !fs.existsSync(notice)) throw new Error("LICENSE and NOTICE.md are required at the repository root");
  copyFile(license, path.join(destDir, "LICENSE"));
  copyFile(notice, path.join(destDir, "NOTICE.md"));

  copyFile(path.join(repoRoot, "installer", spec.readme), path.join(destDir, "README.txt"));
  if (spec.wrapper === "cmd") {
    copyCmd(path.join(repoRoot, "installer", "Install.cmd"), path.join(destDir, "Install.cmd"));
  } else {
    copyFile(path.join(repoRoot, "installer", "Install.command"), path.join(destDir, "Install.command"));
    fs.chmodSync(path.join(destDir, "Install.command"), EXEC_MODE);
  }

  const programDir = path.join(destDir, "program");
  copyEngine(repoRoot, programDir, { includeTray: spec.includeTray });
  copyInstaller(repoRoot, programDir, spec.wrapper);

  const nodeBin = path.join(destDir, ...spec.nodeRel.split("/"));
  if (spec.nodeRel.endsWith("/node") && fs.existsSync(nodeBin)) {
    try { fs.chmodSync(nodeBin, EXEC_MODE); } catch { /* windows cannot honour the mode */ }
  }

  writeManifest(destDir, { reckonVersion: version, nodeVersion: nodeVer, target });
  return { destDir, target, version, nodeVersion: nodeVer, nodeRel: spec.nodeRel };
}

/**
 * Build the three release zips. Returns `[{ target, file, bytes, sha256 }]`.
 * Throws if a runtime archive is missing or does not match the receipt.
 */
export async function buildPackages({ repoRoot, runtimesDir, outDir, version } = {}) {
  const root = repoRoot || DEFAULT_REPO_ROOT;
  const runtimes = runtimesDir || DEFAULT_RUNTIMES_DIR;
  const out = outDir;
  if (!out) throw new Error("buildPackages requires outDir");
  const ver = packageVersion(root, version);
  const nodeVer = pinnedNodeVersion(root);
  verifyNodeRuntimes(runtimes, nodeVer);
  mkdirp(out);
  const results = [];
  for (const target of RELEASE_TARGETS) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-pkg-"));
    const destDir = path.join(tmp, "Reckon");
    try {
      mkdirp(destDir);
      await buildPackageTree({ repoRoot: root, destDir, version: ver, target, runtimesDir: runtimes, nodeVersion: nodeVer });
      const file = path.join(out, `reckon-serve-${ver}-${target}.zip`);
      zipDirectory(destDir, file, { entryRoot: "Reckon" });
      const st = fs.statSync(file);
      results.push({ target, file, bytes: st.size, sha256: sha256File(file) });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return results;
}

async function main(argv) {
  const outDir = argv[0];
  if (!outDir) {
    process.stderr.write("usage: node installer/build.mjs <outDir>\n");
    process.exitCode = 1;
    return;
  }
  const results = await buildPackages({
    repoRoot: DEFAULT_REPO_ROOT,
    runtimesDir: process.env.RECKON_NODE_RUNTIMES || DEFAULT_RUNTIMES_DIR,
    outDir: path.resolve(outDir)
  });
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
}
