// SPDX-License-Identifier: AGPL-3.0-or-later
// ADOPTED FROM opencode (post-edit formatters). The class it closes is one the freshness watch met from the
// other side: a formatter the GATE ran rewrote files after the model saw them. Engine-side, per-edit, opt-in.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

import { formatEnabled, resolveFormatter, formatFileAfterEdit, FORMAT_ENV } from "../scripts/lib/format.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "reckon-fmt-"));

test("formatEnabled: opt-in, like upstream's disabled-by-default", () => {
  assert.equal(formatEnabled({}), false);
  assert.equal(formatEnabled({ [FORMAT_ENV]: "1" }), true);
  assert.equal(formatEnabled({ [FORMAT_ENV]: "0" }), false);
});

test("resolveFormatter: the table picks the first AVAILABLE tool; prettier only from the project's own bin", () => {
  const ws = tmp();
  const okProbe = () => ({ status: 0 });
  const noProbe = () => ({ status: 1 });
  assert.equal(resolveFormatter("src/x.py", ws, { run: okProbe }).name, "ruff", "ruff wins when present");
  const probeCache = new Map();
  const fallback = resolveFormatter("src/x.py", ws, {
    probeCache,
    run: (cmd) => ({ status: cmd === "black" ? 0 : 1 })
  });
  assert.equal(fallback.name, "black", "black is the stated fallback when ruff is absent");
  assert.equal(resolveFormatter("src/x.unknown", ws, { run: okProbe }), null, "unknown extension formats nothing");
  // prettier: never probed on PATH, never fetched — only the project's own node_modules/.bin counts.
  assert.equal(resolveFormatter("a.ts", ws, { run: okProbe }), null, "no local prettier -> null (no npx, no network)");
  const bin = path.join(ws, "node_modules", ".bin");
  fs.mkdirSync(bin, { recursive: true });
  const exe = process.platform === "win32" ? "prettier.cmd" : "prettier";
  fs.writeFileSync(path.join(bin, exe), "", "utf8");
  const local = resolveFormatter("a.ts", ws, { run: noProbe, probeCache: new Map() });
  assert.equal(local?.name, "prettier", "the project's own prettier is used");
  assert.ok(local.bin.includes("node_modules"), "…from node_modules/.bin, not PATH");
});

test("formatFileAfterEdit: reports changed/unchanged, substitutes $FILE, and a failure is a note, never a throw", () => {
  const ws = tmp();
  fs.writeFileSync(path.join(ws, "m.py"), "x=1\n", "utf8");
  let seenArgv = null;
  const fakeRun = (cmd, argv) => {
    if (argv[0] === "--version") return { status: cmd === "ruff" ? 0 : 1 };
    seenArgv = [cmd, ...argv];
    fs.writeFileSync(path.join(ws, "m.py"), "x = 1\n", "utf8"); // the formatter reformats in place
    return { status: 0 };
  };
  const res = formatFileAfterEdit(ws, "m.py", { run: fakeRun, probeCache: new Map() });
  assert.deepEqual(res, { name: "ruff", changed: true });
  assert.ok(seenArgv.includes(path.join(ws, "m.py")), "$FILE became the absolute path");

  const noop = formatFileAfterEdit(ws, "m.py", {
    probeCache: new Map(),
    run: (cmd, argv) => (argv[0] === "--version" ? { status: cmd === "ruff" ? 0 : 1 } : { status: 0 })
  });
  assert.deepEqual(noop, { name: "ruff", changed: false }, "an already-clean file reports unchanged");

  const failing = formatFileAfterEdit(ws, "m.py", {
    probeCache: new Map(),
    run: (cmd, argv) => (argv[0] === "--version" ? { status: cmd === "ruff" ? 0 : 1 } : { status: 2 })
  });
  assert.equal(failing.changed, false);
  assert.match(failing.error, /exit 2/, "a failing formatter is reported, and the edit that already landed is untouched");
  assert.equal(formatFileAfterEdit(ws, "missing.py", { run: () => ({ status: 0 }), probeCache: new Map() }), null, "a vanished file is silence");
});

test("THE WIRING: recordEdit formats after the restamp, restamps again on change, and the footer says so", () => {
  const agent = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "agent.mjs"), "utf8");
  assert.ok(agent.includes('import { formatEnabled, formatFileAfterEdit } from "./format.mjs";'), "bindings exist by name");
  assert.ok(agent.includes("const runEnv = options.env ?? process.env;"), "the run captures its explicit environment");
  assert.ok(agent.includes("formatEnabled: formatEnabled(options.env ?? runEnv),"), "ctx arms from that run's env once");
  const at = agent.indexOf("if (ctx.formatEnabled) {");
  assert.ok(at > 0, "recordEdit carries the hook");
  const block = agent.slice(at, at + 700);
  assert.ok(block.includes("restampAfterWrite(ctx.readStamps, ctx.workspaceRoot, relPath);"), "a formatted file is re-stamped so the staleness watch never blames the engine's own formatter");
  assert.ok(agent.includes("formattedFiles: ctx.formattedFiles ?? 0,"), "the count reaches the result");
  const render = fs.readFileSync(path.join(ROOT, "core", "scripts", "lib", "render.mjs"), "utf8");
  assert.ok(render.includes("formatted: ${meta.formattedFiles} file(s) post-edit (RECKON_FORMAT)"), "the footer reports the pass");
});
