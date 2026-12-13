// SPDX-License-Identifier: AGPL-3.0-or-later
// One spec-correct zip writer for every port archive.
//
// The ZIP format requires forward slashes in entry names (APPNOTE 4.4.17.1: "All slashes MUST be forward
// slashes '/'"). `Compress-Archive` in Windows PowerShell 5.1 writes BACKSLASHES, and every port archive this
// repository produced on Windows used it. The result is not cosmetic: a Java zip reader — which is what the
// IntelliJ plugin installer uses — sees one entry literally named `Reckon\lib\reckon-intellij-3.82.0.jar`
// rather than a `Reckon/lib/` path, so the plugin has no recognisable layout. `jar tf` on the produced
// distribution printed exactly that one backslashed line.
//
// Windows Explorer and PowerShell's own `Expand-Archive` tolerate it, which is why it survived: the archives
// looked right to the tooling that made them.
//
// This writes entry names explicitly, so the separator is ours rather than the shell's.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/** Every file under `dir`, as paths relative to it, with `/` separators — the order is stable (sorted). */
function filesUnder(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesUnder(dir, r));
    else out.push(r);
  }
  return out;
}

/**
 * Zip the CONTENTS of `sourceDir` into `zipPath`, optionally under a single top-level `entryRoot`.
 *
 * @param sourceDir  directory whose contents are archived
 * @param zipPath    the archive to create (replaced if it exists)
 * @param entryRoot  optional prefix for every entry, e.g. "Reckon" for an IntelliJ plugin layout
 */
export function zipDirectory(sourceDir, zipPath, { entryRoot = "" } = {}) {
  const files = filesUnder(sourceDir);
  if (files.length === 0) throw new Error(`zipDirectory: nothing to archive under ${sourceDir}`);
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  fs.rmSync(zipPath, { force: true });

  const root = String(entryRoot).replace(/[\\/]+$/, "");
  const prefix = root ? `${root}/` : "";

  if (process.platform !== "win32") {
    // `zip` writes conformant names already. With no root, archive from inside so paths are relative; with a
    // root, archive the directory BY NAME from its parent, which is what the previous per-port code did.
    const [cwd, target] = entryRoot
      ? [path.dirname(sourceDir), path.basename(sourceDir)]
      : [sourceDir, "."];
    if (root && path.basename(sourceDir) !== root) {
      throw new Error(`zipDirectory: entryRoot "${root}" must match the directory name "${path.basename(sourceDir)}" on POSIX`);
    }
    const r = spawnSync("zip", ["-r", "-q", "-X", zipPath, target], { cwd });
    if (r.status !== 0) throw new Error(`zipDirectory: zip exited ${r.status}`);
    return { zipPath, entries: files.length };
  }

  // A manifest keeps the PowerShell command short regardless of how many files there are, and keeps every
  // path out of the command line (spaces, quotes and `$` in a filename are then not the shell's problem).
  const manifest = `${zipPath}.entries.txt`;
  fs.writeFileSync(manifest, files.map((f) => `${f}\t${prefix}${f}`).join("\n"), "utf8");

  const ps = [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.IO.Compression",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    `$src=${JSON.stringify(sourceDir)}`,
    `$zip=${JSON.stringify(zipPath)}`,
    `$man=${JSON.stringify(manifest)}`,
    "$a=[System.IO.Compression.ZipFile]::Open($zip,[System.IO.Compression.ZipArchiveMode]::Create)",
    "foreach ($line in [System.IO.File]::ReadAllLines($man)) {",
    "  if (-not $line) { continue }",
    "  $p=$line -split [char]9",
    "  $full=Join-Path $src ($p[0] -replace '/','\\')",
    // The entry name is passed verbatim — this is the whole point.
    "  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($a,$full,$p[1]) | Out-Null",
    "}",
    "$a.Dispose()"
  ].join("; ");

  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  fs.rmSync(manifest, { force: true });
  if (r.status !== 0) throw new Error(`zipDirectory: powershell exited ${r.status}\n${r.stderr || r.stdout || ""}`);
  return { zipPath, entries: files.length };
}
