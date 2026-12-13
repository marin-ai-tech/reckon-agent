// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { detectSelfRecursion } from "../scripts/lib/recursion-scan.mjs";
import { detectQtVirtualMethodPatch } from "../scripts/lib/qt-vmethod-scan.mjs";

// FEEDBACK (tester BLOCK 5, v2.68 validation): the runtime-crash scanners were run over ALL 88 real station14-lite
// source files (incl. the 5019/5299-line monoliths) → 0 false positives, the precision property the occupancy-scanner
// arc kept burning on. The tester's recommendation: keep a cheap precision guard — "run the scanners over a large real
// codebase, expect 0 findings" — as a regression against future scanner loosening. We can't ship station14-lite, but
// OUR OWN scripts/ tree is a 1.2MB real codebase (90 files, incl. large monoliths) with no infinite recursion and no
// Qt monkey-patch, so it is a self-contained precision corpus. If a scanner change starts to over-fire, this trips.

const SCRIPTS_DIR = fileURLToPath(new URL("../scripts", import.meta.url));

function sourceFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

test("precision guard: the runtime-crash scanners stay SILENT on our own real codebase (0 false positives)", () => {
  const files = sourceFiles(SCRIPTS_DIR);
  assert.ok(files.length > 50, `sanity: found the source tree (${files.length} files)`);

  const recursionHits = [];
  const qtHits = [];
  let bytes = 0;
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    bytes += text.length;
    const rel = path.relative(SCRIPTS_DIR, f).split(path.sep).join("/");
    for (const r of detectSelfRecursion(text)) recursionHits.push(`${rel}:${r.line} ${r.name}`);
    for (const r of detectQtVirtualMethodPatch(text)) qtHits.push(`${rel}:${r.line} ${r.target}.${r.method}`);
  }

  assert.ok(bytes > 500 * 1024, `sanity: a substantial corpus (${Math.round(bytes / 1024)}KB)`);
  assert.deepEqual(recursionHits, [], "detectSelfRecursion must not fire on our own (recursion-free-at-base) code");
  assert.deepEqual(qtHits, [], "detectQtVirtualMethodPatch must not fire on our own (non-Qt) code");
});
