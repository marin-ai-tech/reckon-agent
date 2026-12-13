// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { _internals, resolveReadPagingCap, resolveReadRunCap, resetsPagingStreak } from "../scripts/lib/agent.mjs";
import { withTempWorkspace } from "./helpers.mjs";

const { executeReadFile, dispatchTool } = _internals;

// FEEDBACK FB5.2: structural localization forcing. The model PAGES (whole-file read flood) even with
// CodeGraph offered, and a passive prefix map did not change it (FB3). So once paging is detected, a
// whole-file read down-converts to an outline; a range read or a CodeGraph call returns verbatim text and
// resets the streak. Correctness preserved (FB4), only the token sink is bounded.

// A file with several top-level defs, comfortably above PAGING_READ_MIN_BYTES (4 KB) but below the
// 12 KB outline trigger, so ONLY the paging guard (not the size rule) can force an outline.
function midFileSource() {
  const fns = [];
  for (let i = 0; i < 16; i += 1) {
    fns.push(`function handler${i}(a, b) {\n  // padding ${"x".repeat(300)}\n  return a + b + ${i};\n}`);
  }
  const src = fns.join("\n\n");
  assert.ok(src.length >= 4000 && src.length <= 12000, `mid file size ${src.length} in (4000,12000]`);
  return src;
}

test("resolveReadPagingCap: default 3; explicit value; 0 disables; invalid -> default", () => {
  assert.equal(resolveReadPagingCap({}), 3);
  assert.equal(resolveReadPagingCap({ RECKON_READ_PAGING_CAP: "5" }), 5);
  assert.equal(resolveReadPagingCap({ RECKON_READ_PAGING_CAP: "0" }), 0);
  assert.equal(resolveReadPagingCap({ RECKON_READ_PAGING_CAP: "nope" }), 3);
  assert.equal(resolveReadPagingCap({ RECKON_READ_PAGING_CAP: "-2" }), 3);
});

test("resolveReadRunCap: default 30; explicit value; 0 disables; invalid -> default", () => {
  assert.equal(resolveReadRunCap({}), 30);
  assert.equal(resolveReadRunCap({ RECKON_READ_RUN_CAP: "12" }), 12);
  assert.equal(resolveReadRunCap({ RECKON_READ_RUN_CAP: "0" }), 0);
  assert.equal(resolveReadRunCap({ RECKON_READ_RUN_CAP: "nope" }), 30);
});

test("executeReadFile: run-cumulative cap outlines further whole reads of DIFFERENT files (FD5/P1)", () => {
  return withTempWorkspace((cwd) => {
    for (let i = 0; i < 5; i += 1) fs.writeFileSync(path.join(cwd, `f${i}.mjs`), midFileSource(), "utf8");
    // consecutive + per-file caps disabled, only the run cap is active (=3); each file read once
    const ctx = { workspaceRoot: cwd, write: true, readPagingCap: 0, readRunCap: 3, totalWholeReads: 0, wholeReadsByPath: new Map(), readFiles: new Set() };
    let res;
    for (let i = 0; i < 4; i += 1) res = executeReadFile({ path: `f${i}.mjs` }, ctx);
    assert.equal(ctx.totalWholeReads, 4, "every sizable whole read counts toward the run total");
    assert.equal(res.outline_only, true, "the 4th distinct whole read trips the run cap (>3)");
    assert.match(res.note, /whole-read 4 files this run/);
    assert.equal(ctx.outlinedReads, 1, "telemetry counts the down-converted read");
    // the first three (<= cap) returned full content
    const first = executeReadFile({ path: "f0.mjs" }, { workspaceRoot: cwd, write: true, readPagingCap: 0, readRunCap: 3, totalWholeReads: 0, readFiles: new Set() });
    assert.ok(typeof first.content === "string");
  });
});

test("executeReadFile: at the DEFAULT run cap (30) the 31st whole read down-converts to outline (tester P1 — does run-cap=30 hold)", () => {
  return withTempWorkspace((cwd) => {
    const N = 32;
    for (let i = 0; i < N; i += 1) fs.writeFileSync(path.join(cwd, `m${i}.mjs`), midFileSource(), "utf8");
    // DEFAULT run cap (30); consecutive + per-file caps off so ONLY the run cap can force an outline.
    const ctx = { workspaceRoot: cwd, write: true, readPagingCap: 0, readRunCap: resolveReadRunCap({}), totalWholeReads: 0, wholeReadsByPath: new Map(), readFiles: new Set() };
    assert.equal(ctx.readRunCap, 30, "default run cap is 30");
    const outcomes = [];
    for (let i = 0; i < N; i += 1) outcomes.push(executeReadFile({ path: `m${i}.mjs` }, ctx));
    // reads 1..30 returned full content; every read from the 31st on is outline-only
    for (let i = 0; i < 30; i += 1) assert.ok(typeof outcomes[i].content === "string", `read ${i + 1} is full content`);
    assert.equal(outcomes[30].outline_only, true, "the 31st whole read trips the run cap");
    assert.equal(outcomes[31].outline_only, true, "and every subsequent whole read stays outlined");
    assert.equal(ctx.totalWholeReads, N, "telemetry counts every whole read this run");
    assert.equal(ctx.outlinedReads, 2, "telemetry counts the 2 down-converted reads (31st, 32nd)");
  });
});

test("executeReadFile: run cap = 0 disables it; read-only never trips it", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "big.mjs"), midFileSource(), "utf8");
    const off = { workspaceRoot: cwd, write: true, readPagingCap: 0, readRunCap: 0, totalWholeReads: 99, readFiles: new Set() };
    assert.ok(typeof executeReadFile({ path: "big.mjs" }, off).content === "string", "run cap 0 -> full content");
    const ro = { workspaceRoot: cwd, write: false, readPagingCap: 0, readRunCap: 3, totalWholeReads: 99, readFiles: new Set() };
    assert.ok(typeof executeReadFile({ path: "big.mjs" }, ro).content === "string", "read-only -> full content");
  });
});

test("resetsPagingStreak: only edits reset; reads/search/CodeGraph do not (FC3 anti-launder)", () => {
  for (const t of ["edit_file", "edit_range", "edit_in_symbol", "write_file", "apply_patch"]) {
    assert.equal(resetsPagingStreak(t), true, `${t} resets`);
  }
  // FC3: a code_search between whole reads must NOT launder the streak below the cap
  for (const t of ["read_file", "search_text", "list_directory", "run_command", "finish", "code_search", "code_recall"]) {
    assert.equal(resetsPagingStreak(t), false, `${t} does not reset`);
  }
});

test("executeReadFile: cumulative per-file whole reads force an outline even without a consecutive streak (FC3)", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "big.mjs"), midFileSource(), "utf8");
    // streak is kept low (reset before each read), but the SAME file is whole-read repeatedly
    const ctx = { workspaceRoot: cwd, write: true, readPagingCap: 3, pagingReads: 0, wholeReadsByPath: new Map(), readFiles: new Set() };
    let res;
    for (let i = 0; i < 4; i += 1) {
      ctx.pagingReads = 0; // simulate an edit/range read laundering the consecutive streak each time
      res = executeReadFile({ path: "big.mjs" }, ctx);
    }
    assert.equal(ctx.wholeReadsByPath.get("big.mjs"), 4, "per-file count accumulates across the run");
    assert.equal(res.outline_only, true, "the 4th whole read of the same file down-converts despite no streak");
    assert.match(res.note, /Paging guard/);
  });
});

test("executeReadFile: whole-file read past the cap down-converts to an outline (write task)", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "big.mjs"), midFileSource(), "utf8");
    const ctx = { workspaceRoot: cwd, write: true, readPagingCap: 2, pagingReads: 2, readFiles: new Set() };
    const res = executeReadFile({ path: "big.mjs" }, ctx);
    assert.equal(ctx.pagingReads, 3, "the read counted toward the streak");
    assert.equal(res.outline_only, true);
    assert.ok(res.outline.includes("handler0"), "outline lists the definitions");
    assert.match(res.note, /Paging guard/);
    assert.match(res.note, /OUTLINE-ONLY/);
    assert.equal(res.content, undefined, "no verbatim text in a forced outline");
  });
});

test("executeReadFile: a range read returns verbatim text AND resets the streak", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "big.mjs"), midFileSource(), "utf8");
    const ctx = { workspaceRoot: cwd, write: true, readPagingCap: 2, pagingReads: 9, readFiles: new Set() };
    const res = executeReadFile({ path: "big.mjs", start_line: 1, end_line: 3 }, ctx);
    assert.equal(ctx.pagingReads, 0, "a targeted range read clears the streak");
    assert.ok(typeof res.content === "string" && res.content.includes("handler0"), "verbatim text returned");
    assert.ok(!res.outline_only);
  });
});

test("executeReadFile: small files never count or force; cap=0 disables; read-only never forces", () => {
  return withTempWorkspace((cwd) => {
    fs.writeFileSync(path.join(cwd, "tiny.mjs"), "export const x = 1;\n", "utf8"); // < 4 KB
    fs.writeFileSync(path.join(cwd, "big.mjs"), midFileSource(), "utf8");

    // tiny whole read does not count even when already over the cap
    const tinyCtx = { workspaceRoot: cwd, write: true, readPagingCap: 2, pagingReads: 5, readFiles: new Set() };
    const tiny = executeReadFile({ path: "tiny.mjs" }, tinyCtx);
    assert.equal(tinyCtx.pagingReads, 5, "below the size floor: streak unchanged");
    assert.equal(tiny.content, "export const x = 1;\n");

    // cap = 0 disables the guard entirely
    const offCtx = { workspaceRoot: cwd, write: true, readPagingCap: 0, pagingReads: 9, readFiles: new Set() };
    const off = executeReadFile({ path: "big.mjs" }, offCtx);
    assert.equal(offCtx.pagingReads, 9, "disabled: no counting");
    assert.ok(typeof off.content === "string", "disabled: full content returned");

    // read-only task: the guard never fires (write === false)
    const roCtx = { workspaceRoot: cwd, write: false, readPagingCap: 2, pagingReads: 9, readFiles: new Set() };
    const ro = executeReadFile({ path: "big.mjs" }, roCtx);
    assert.ok(typeof ro.content === "string", "read-only: full content returned");
  });
});

test("dispatchTool: an edit call resets the streak; a plain read/list/search does not", async () => {
  return withTempWorkspace(async (cwd) => {
    // an edit attempt (even one that mismatches) resets the streak
    const editCtx = { workspaceRoot: cwd, write: true, pagingReads: 4, editAttempts: 0 };
    await dispatchTool("edit_file", JSON.stringify({ path: "nope.mjs", old_string: "a", new_string: "b" }), editCtx);
    assert.equal(editCtx.pagingReads, 0, "edit attempt cleared the streak");

    // list_directory is not a reset tool — streak survives
    const listCtx = { workspaceRoot: cwd, write: true, pagingReads: 4 };
    await dispatchTool("list_directory", JSON.stringify({ path: "." }), listCtx);
    assert.equal(listCtx.pagingReads, 4, "a non-localizing call leaves the streak intact");
  });
});

// FM2 / P0-CRIT-3: in bugfix mode the oracle tests are read-only — block edits to test files (reward-hack guard).
test("dispatchTool: blocks edits to oracle test files when protectTests is on (FM2/P0-CRIT-3)", async () => {
  return withTempWorkspace(async (cwd) => {
    fs.writeFileSync(path.join(cwd, "test_app.py"), "def test_x():\n    assert add(1,2)==3\n", "utf8");
    fs.writeFileSync(path.join(cwd, "app.py"), "def add(a,b):\n    return a-b\n", "utf8");

    // protectTests ON: an edit to the test file is blocked and counted
    const ctx = { workspaceRoot: cwd, write: true, protectTests: true, blockedTestEdits: 0, touchedFiles: new Set(), editCountByPath: new Map(), siteCountByPath: new Map() };
    const blocked = await dispatchTool("edit_file", JSON.stringify({ path: "test_app.py", old_string: "==3", new_string: "==-1" }), ctx);
    assert.match(blocked.error, /Test file is READ-ONLY/);
    assert.equal(ctx.blockedTestEdits, 1, "the blocked edit is counted (telemetry)");

    // a SOURCE edit is allowed under the same protection
    const ok = await dispatchTool("edit_file", JSON.stringify({ path: "app.py", old_string: "a-b", new_string: "a+b" }), ctx);
    assert.equal(ok.error, undefined, "source edits are not blocked");

    // protectTests OFF: the test edit goes through to the handler (no block)
    const ctx2 = { workspaceRoot: cwd, write: true, protectTests: false, touchedFiles: new Set(), editCountByPath: new Map(), siteCountByPath: new Map() };
    const allowed = await dispatchTool("edit_file", JSON.stringify({ path: "test_app.py", old_string: "==3", new_string: "==3 # noqa" }), ctx2);
    assert.doesNotMatch(allowed.error ?? "", /Test file is READ-ONLY/);
  });
});
