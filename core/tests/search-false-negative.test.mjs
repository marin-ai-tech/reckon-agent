// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (QA BLOCK 10 §3.5 — "инструмент врёт, что кода нет"): search_text reported 0 matches for
// "crew" in a file containing it 25 times. Root cause: `path` pointing at a FILE hit readdirSync(file)
// → catch → SILENT empty result — a false negative indistinguishable from "no such code", on which the
// agent then built conclusions (localization stalls read as model stubbornness). The category is "a
// zero that is not exhaustive must say so": file paths are searched directly, oversized files are
// reported rather than silently skipped, and a zero-file scan explains itself.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { _internals } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { dispatchTool } = _internals;

function simSource() {
  const lines = [];
  for (let i = 0; i < 40; i += 1) lines.push(`function f${i}() { return crew.members.length + ${i}; }`);
  lines.push("const CREW_PROTOTYPE = { id: 'crew-proto' };");
  lines.push("export { CREW_PROTOTYPE };");
  return lines.join("\n");
}

test("search_text: `path` pointing at a FILE searches that file (the literal B10 crew case)", () => {
  return withTempWorkspace(async (cwd) => {
    fs.mkdirSync(path.join(cwd, "server"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "server", "sim.mjs"), simSource(), "utf8");
    const ctx = { workspaceRoot: cwd };
    const res = await dispatchTool("search_text", JSON.stringify({ query: "crew", path: "server/sim.mjs" }), ctx);
    assert.ok(Array.isArray(res.matches) && res.matches.length >= 30, `a file path must search the file, got ${res.matches?.length}`);
    const res2 = await dispatchTool("search_text", JSON.stringify({ query: "CREW_PROTOTYPE", path: "server/sim.mjs" }), ctx);
    assert.equal(res2.matches.length, 2, "both CREW_PROTOTYPE occurrences found");
  });
});

test("search_text: an oversized file is reported when skipped in a walk, and searched anyway as an explicit target", () => {
  return withTempWorkspace(async (cwd) => {
    // > 2 MiB so the directory-walk size cap skips it
    const big = `${"x".repeat(2 * 1024 * 1024 + 64)}\nconst NEEDLE_IN_BIG = 1;\n`;
    fs.writeFileSync(path.join(cwd, "big.mjs"), big, "utf8");
    const ctx = { workspaceRoot: cwd };
    const walk = await dispatchTool("search_text", JSON.stringify({ query: "NEEDLE_IN_BIG", path: "." }), ctx);
    assert.equal(walk.matches.length, 0, "the walk skips the oversized file");
    assert.ok(walk.skippedTooLargeFiles?.includes("big.mjs"), "the skip is visible, not silent");
    assert.match(walk.note ?? "", /false negative/i, "a zero with skips explains itself");
    const direct = await dispatchTool("search_text", JSON.stringify({ query: "NEEDLE_IN_BIG", path: "big.mjs" }), ctx);
    assert.equal(direct.matches.length, 1, "an explicit file target waives the size cap");
  });
});

test("search_text: zero files scanned (glob matches nothing) yields an explanatory note, not a bare 0", () => {
  return withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "a.mjs"), "const crew = 1;\n", "utf8");
    const ctx = { workspaceRoot: cwd };
    const res = await dispatchTool("search_text", JSON.stringify({ query: "crew", path: ".", glob: "*.xyz" }), ctx);
    assert.equal(res.matches.length, 0);
    assert.equal(res.filesScanned, 0);
    assert.match(res.note ?? "", /matched no searchable files/i);
  });
});
