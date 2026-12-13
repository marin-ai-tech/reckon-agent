// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import {
  resolveDiagnosticsEnabled,
  resolveDiagnosticsPlan,
  parseDiagnostics,
  filterDiagnosticsToChanged,
  summarizeDiagnostics,
  buildDiagnosticsFeedback,
  liveSyntaxCheck,
  resolveLiveDiagnosticsEnabled
} from "../scripts/lib/diagnostics.mjs";
import fsLive from "node:fs";
import osLive from "node:os";
import pathLive from "node:path";

test("resolveDiagnosticsEnabled: opt-in only", () => {
  assert.equal(resolveDiagnosticsEnabled({}), false);
  assert.equal(resolveDiagnosticsEnabled({ RECKON_DIAGNOSTICS: "1" }), true);
  assert.equal(resolveDiagnosticsEnabled({ RECKON_DIAGNOSTICS: "on" }), true);
  assert.equal(resolveDiagnosticsEnabled({ RECKON_DIAGNOSTICS: "0" }), false);
});

test("resolveDiagnosticsPlan: node --check per JS file, always (no config needed)", () => {
  const plan = resolveDiagnosticsPlan(["src/a.mjs", "src/b.js"]);
  assert.deepEqual(plan.map((p) => p.tool), ["node-check", "node-check"]);
  assert.equal(plan[0].command, "node --check src/a.mjs");
  assert.deepEqual(plan[0].files, ["src/a.mjs"]);
});

test("resolveDiagnosticsPlan: tsc only when a tsconfig exists", () => {
  assert.equal(resolveDiagnosticsPlan(["src/a.ts"]).find((p) => p.tool === "tsc"), undefined, "no tsconfig -> no tsc");
  const plan = resolveDiagnosticsPlan(["src/a.ts"], { hasFile: (f) => f === "tsconfig.json" });
  const tsc = plan.find((p) => p.tool === "tsc");
  assert.ok(tsc, "tsconfig present -> tsc planned");
  assert.match(tsc.command, /tsc --noEmit/);
});

test("resolveDiagnosticsPlan: ruff when configured, else pyflakes; scoped to the changed files", () => {
  const ruff = resolveDiagnosticsPlan(["pkg/x.py"], { hasFile: (f) => f === "pyproject.toml" });
  assert.equal(ruff[0].tool, "ruff");
  assert.match(ruff[0].command, /ruff check pkg\/x\.py/);
  const pf = resolveDiagnosticsPlan(["pkg/x.py"]); // no config
  assert.equal(pf[0].tool, "pyflakes");
  assert.match(pf[0].command, /python -m pyflakes pkg\/x\.py/);
});

test("resolveDiagnosticsPlan: quotes paths with spaces", () => {
  const plan = resolveDiagnosticsPlan(["src/a b.mjs"]);
  assert.equal(plan[0].command, 'node --check "src/a b.mjs"');
});

test("parseDiagnostics tsc: file(line,col): error TSxxxx", () => {
  const out = parseDiagnostics("src/foo.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.", { tool: "tsc" });
  assert.equal(out.length, 1);
  assert.deepEqual({ ...out[0] }, { file: "src/foo.ts", line: 12, col: 5, severity: "error", message: "Type 'string' is not assignable to type 'number'.", tool: "tsc" });
});

test("parseDiagnostics ruff: path:line:col: CODE message", () => {
  const out = parseDiagnostics("src/foo.py:12:5: F821 Undefined name `x`", { tool: "ruff" });
  assert.equal(out[0].severity, "error");
  assert.equal(out[0].line, 12);
  assert.match(out[0].message, /F821 Undefined name/);
});

test("parseDiagnostics pyflakes: undefined-name is an error, unused-import a warning", () => {
  const text = "src/foo.py:12:5: undefined name 'x'\nsrc/foo.py:3: 'os' imported but unused";
  const out = parseDiagnostics(text, { tool: "pyflakes" });
  assert.equal(out.length, 2);
  assert.equal(out[0].severity, "error", "undefined name -> error");
  assert.equal(out[0].col, 5);
  assert.equal(out[1].severity, "warning", "unused import -> warning");
  assert.equal(out[1].col, null, "no column in that pyflakes line");
});

test("parseDiagnostics node-check: SyntaxError with a file:line header", () => {
  const stderr = "/repo/src/foo.mjs:3\nconst x = ;\n          ^\n\nSyntaxError: Unexpected token ';'\n    at wrapSafe";
  const out = parseDiagnostics(stderr, { tool: "node-check", defaultFile: "src/foo.mjs" });
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, "error");
  assert.equal(out[0].line, 3);
  assert.match(out[0].message, /SyntaxError: Unexpected token/);
  // clean output -> no diagnostics
  assert.deepEqual(parseDiagnostics("", { tool: "node-check", defaultFile: "src/foo.mjs" }), []);
});

test("filterDiagnosticsToChanged: keeps only diagnostics on changed files (abs<->rel tolerant)", () => {
  const diags = [
    { file: "/repo/src/foo.ts", line: 1, severity: "error", message: "a" },
    { file: "src/bar.ts", line: 2, severity: "error", message: "b" } // not in changed set
  ];
  const kept = filterDiagnosticsToChanged(diags, ["src/foo.ts"]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].file, "/repo/src/foo.ts");
});

test("summarizeDiagnostics / buildDiagnosticsFeedback: quiet when clean, actionable when errors", () => {
  assert.equal(summarizeDiagnostics([{ severity: "warning", message: "w", file: "a", line: 1 }]), null);
  assert.equal(buildDiagnosticsFeedback([]), null);
  const diags = [{ file: "src/a.ts", line: 4, col: 2, severity: "error", message: "boom", tool: "tsc" }];
  assert.match(summarizeDiagnostics(diags), /1 diagnostic error\(s\).*src\/a\.ts:4 boom/);
  const fb = buildDiagnosticsFeedback(diags);
  assert.match(fb, /ground truth/);
  assert.match(fb, /src\/a\.ts:4:2 \[tsc\] boom/);
  assert.match(fb, /Do not suppress/);
});

// ADOPTED FROM opencode (LSP diagnostics loop), zero-daemon form — the granularity, not the runtime.
test("liveSyntaxCheck: a broken just-edited JS file reports line+message; a clean one is silence", () => {
  const ws = fsLive.mkdtempSync(pathLive.join(osLive.tmpdir(), "reckon-live-"));
  fsLive.writeFileSync(pathLive.join(ws, "ok.mjs"), "export const a = 1;\n", "utf8");
  assert.equal(liveSyntaxCheck(ws, "ok.mjs"), null, "clean parses to silence");
  fsLive.writeFileSync(pathLive.join(ws, "bad.mjs"), "export const a = ;\n", "utf8");
  const bad = liveSyntaxCheck(ws, "bad.mjs");
  assert.equal(bad.tool, "node --check");
  assert.ok(bad.errors.length >= 1, "the parse failure is a finding");
  assert.equal(liveSyntaxCheck(ws, "notes.md"), null, "unsupported types are not guessed at");
  assert.equal(resolveLiveDiagnosticsEnabled({}), true, "on by default — the cost is milliseconds");
  assert.equal(resolveLiveDiagnosticsEnabled({ RECKON_LIVE_DIAGNOSTICS: "0" }), false);
});

test("THE WIRING: recordEdit stashes findings, the iteration boundary reports once, the footer counts", () => {
  const agent = fsLive.readFileSync(new URL("../scripts/lib/agent.mjs", import.meta.url), "utf8");
  assert.ok(agent.includes('import { liveSyntaxCheck, resolveLiveDiagnosticsEnabled } from "./diagnostics.mjs";'), "bindings by name");
  assert.ok(agent.includes("(ctx.pendingLiveDiag ??= new Map()).set(relPath, finding);"), "an edit that does not parse is remembered");
  assert.ok(agent.includes("LIVE DIAGNOSTICS — the file(s) you just edited do not parse"), "and told to the model at the boundary");
  const render = fsLive.readFileSync(new URL("../scripts/lib/render.mjs", import.meta.url), "utf8");
  assert.ok(render.includes("live diagnostics: ${meta.liveDiagReported} just-edited file report(s)"), "the footer counts the feedback");
});
