// SPDX-License-Identifier: AGPL-3.0-or-later
// Quote-integrity for structured reviews (hyperresearch-inspired): findings citing a file, line range,
// or "quoted code" that does not exist at the cited place get flagged — annotated, never dropped.
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

import {
  extractQuotedSnippets,
  normalizeForMatch,
  snippetWorthChecking,
  checkReviewIntegrity,
  checkReviewIntegrityFs,
  integrityNotesByIndex,
  locateSnippet,
  reanchorFindings
} from "../scripts/lib/quote-integrity.mjs";
import { renderReviewResult } from "../scripts/lib/render.mjs";
import { withTempWorkspace } from "./helpers.mjs";
import { spawnSync } from "node:child_process";

function spawnSyncGit(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function finding(overrides = {}) {
  return {
    severity: "high",
    title: "A bug",
    body: "Something is wrong.",
    file: "src/a.js",
    line_start: 1,
    line_end: 2,
    confidence: 0.9,
    recommendation: "",
    ...overrides
  };
}

function io(files) {
  return {
    fileExists: (rel) => Object.hasOwn(files, rel),
    readFile: (rel) => files[rel] ?? null
  };
}

test("extractQuotedSnippets: pulls fenced blocks and inline spans, no double-count", () => {
  const text = "Broken: `const x = 1;` and\n```js\nif (a) {\n  doIt();\n}\n```\ndone.";
  const got = extractQuotedSnippets(text);
  assert.equal(got.length, 2);
  assert.match(got[0], /doIt/);
  assert.equal(got[1], "const x = 1;");
});

test("snippetWorthChecking: skips identifiers and paths, keeps statements", () => {
  assert.equal(snippetWorthChecking("myFunction"), false);
  assert.equal(snippetWorthChecking("core/scripts/lib/agent.mjs"), false);
  assert.equal(snippetWorthChecking("x=1"), false, "too short");
  assert.equal(snippetWorthChecking("const total = a + b;"), true);
});

test("checkReviewIntegrity: clean review — quotes and anchors verify, nothing flagged", () => {
  const review = {
    findings: [
      finding({ body: "The sum is wrong: `const total = a - b;` subtracts." })
    ]
  };
  const files = { "src/a.js": "function sum(a, b) {\n  const total = a - b;\n  return total;\n}\n" };
  const res = checkReviewIntegrity(review, io(files));
  assert.equal(res.checked, 1);
  assert.deepEqual(res.flagged, []);
});

test("checkReviewIntegrity: whitespace reflow in a quote still matches", () => {
  const review = { findings: [finding({ body: "See `if (a)   {  doIt(); }`." })] };
  const files = { "src/a.js": "if (a) {\n  doIt();\n}\n" };
  assert.deepEqual(checkReviewIntegrity(review, io(files)).flagged, []);
});

test("checkReviewIntegrity: flags a missing file, an out-of-range line, and a phantom quote", () => {
  const review = {
    findings: [
      finding({ file: "src/missing.js" }),
      finding({ line_start: 99, line_end: 120 }),
      finding({ body: "Bad: `const phantom = neverThere();` breaks it." })
    ]
  };
  const files = { "src/a.js": "line1\nline2\nline3\n" };
  const res = checkReviewIntegrity(review, io(files));
  assert.equal(res.flagged.length, 3);
  assert.match(res.flagged[0].reasons[0], /not found in the reviewed tree/);
  assert.match(res.flagged[1].reasons[0], /beyond the file's 4 lines/);
  assert.match(res.flagged[2].reasons[0], /quoted code not found/);
  const notes = integrityNotesByIndex(res);
  assert.equal(notes.size, 3);
  assert.match(notes.get(2), /phantom/);
});

// FEEDBACK (QA v3.3 §2): in a diff review the critics legitimately quote the REMOVED original (the
// revert target) — 5/5 findings were false-flagged in the first live run. Both-sides verification.
test("both sides of the diff: a removed-original quote is a valid anchor, a true phantom still flags", () => {
  const wt = { "src/access.js": "const ok = used < limit;\n" };
  const old = { "src/access.js": "const ok = used <= limit;\n" };
  const both = { ...io(wt), readFileOld: (rel) => old[rel] ?? null };
  const removedQuote = { findings: [finding({ file: "src/access.js", body: "Revert to `const ok = used <= limit;` — the boundary drifted." })] };
  assert.deepEqual(checkReviewIntegrity(removedQuote, both).flagged, [], "removed original found on the OLD side");
  const phantom = { findings: [finding({ file: "src/access.js", body: "Bad: `const ok = neverExisted(used);` breaks." })] };
  assert.equal(checkReviewIntegrity(phantom, both).flagged.length, 1, "absent on BOTH sides still flags");
});

test("both sides: a file deleted by the diff is not 'not found'; line range checked vs the larger side", () => {
  const both = { ...io({}), readFileOld: (rel) => (rel === "src/gone.js" ? "a\nb\nc\nd\ne\n" : null) };
  const review = { findings: [finding({ file: "src/gone.js", line_start: 4, line_end: 5, body: "Deleted logic `const x = 1;` was load-bearing." })] };
  const res = checkReviewIntegrity(review, both);
  assert.equal(res.flagged.length, 1, "only the quote misses (not in either side)");
  assert.doesNotMatch(res.flagged[0].reasons.join(";"), /file not found/);
  assert.doesNotMatch(res.flagged[0].reasons.join(";"), /beyond the file/);
});

test("evaluation snippets (truth-table illustrations) are never integrity-checked", () => {
  assert.equal(snippetWorthChecking("!true && !false"), false);
  assert.equal(snippetWorthChecking("(true || false) === true"), false);
  assert.equal(snippetWorthChecking("used <= limit"), true, "real code with identifiers still checked");
});

test("checkReviewIntegrityFs + git: live repro of the tester's diff-review scenario", () => {
  return withTempWorkspace((cwd) => {
    const g = (...args) => {
      const r = spawnSyncGit(cwd, args);
      assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    };
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "access.mjs"), "export const can = (used, limit) => used <= limit;\n", "utf8");
    g("init", "-q");
    g("add", "-A");
    g("-c", "user.email=qa@test", "-c", "user.name=qa", "commit", "-q", "-m", "base");
    fs.writeFileSync(path.join(cwd, "src", "access.mjs"), "export const can = (used, limit) => used < limit;\n", "utf8");
    const review = {
      findings: [finding({ file: "src/access.mjs", body: "Boundary drifted — revert to `used <= limit;` (the original)." })]
    };
    assert.deepEqual(checkReviewIntegrityFs(review, cwd).flagged, [], "removed original resolves via HEAD");
    const phantom = { findings: [finding({ file: "src/access.mjs", body: "Bad: `const q = phantomCall(used);` here." })] };
    assert.equal(checkReviewIntegrityFs(phantom, cwd).flagged.length, 1, "true phantom still flags with git available");
  });
});

test("checkReviewIntegrityFs: reads the real tree and refuses path escapes", () => {
  return withTempWorkspace((cwd) => {
    fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "src", "a.js"), "const ok = true;\n", "utf8");
    const clean = checkReviewIntegrityFs({ findings: [finding({ body: "`const ok = true;` is fine but unused." })] }, cwd);
    assert.deepEqual(clean.flagged, []);
    const escape = checkReviewIntegrityFs({ findings: [finding({ file: "../outside.js" })] }, cwd);
    assert.equal(escape.flagged.length, 1);
    assert.match(escape.flagged[0].reasons[0], /not found in the reviewed tree/);
  });
});

test("locateSnippet: finds the tightest window and counts duplicates", () => {
  const content = "a\nconst total = a + b;\nb\nconst total = a + b;\n";
  const loc = locateSnippet(content, "const total = a + b;");
  assert.equal(loc.line_start, 2);
  assert.equal(loc.line_end, 2);
  assert.equal(loc.matches, 2, "duplicate detected");
  const multi = locateSnippet("x\nif (a) {\n  doIt();\n}\ny\n", "if (a) {\n  doIt();\n}");
  assert.equal(multi.line_start, 2);
  assert.equal(multi.line_end, 4);
  assert.equal(multi.matches, 1);
  assert.equal(locateSnippet("nothing here", "const gone = 1;").matches, 0);
});

test("reanchorFindings (gap-fetch): a unique cross-file hit patches the anchor surgically", () => {
  const review = {
    findings: [finding({ file: "src/a.js", line_start: 3, line_end: 4, body: "Bug: `const total = left + right;` overflows." })]
  };
  const files = {
    "src/a.js": "nothing relevant\n",
    "src/b.js": "function add(left, right) {\n  const total = left + right;\n  return total;\n}\n"
  };
  const res = reanchorFindings(review, io(files), ["src/a.js", "src/b.js"]);
  assert.equal(res.reanchored.length, 1);
  const f = res.review.findings[0];
  assert.equal(f.file, "src/b.js");
  assert.equal(f.line_start, 2);
  assert.match(f.body, /\[gap-fetch: re-anchored — originally cited src\/a\.js:3-4/);
  assert.deepEqual(res.integrity.flagged, [], "the patched review passes integrity");
  assert.equal(review.findings[0].file, "src/a.js", "input review not mutated");
});

test("reanchorFindings: ambiguous (duplicated quote) or absent code stays flagged, untouched", () => {
  const review = { findings: [finding({ body: "Bad: `const dupe = compute();` twice." })] };
  const dupFiles = {
    "src/a.js": "x\n",
    "src/b.js": "const dupe = compute();\n",
    "src/c.js": "const dupe = compute();\n"
  };
  const ambiguous = reanchorFindings(review, io(dupFiles), ["src/a.js", "src/b.js", "src/c.js"]);
  assert.equal(ambiguous.reanchored.length, 0);
  assert.equal(ambiguous.integrity.flagged.length, 1, "still flagged");
  const absent = reanchorFindings(review, io({ "src/a.js": "x\n" }), ["src/a.js"]);
  assert.equal(absent.reanchored.length, 0);
});

test("renderReviewResult: marks flagged findings and appends the integrity note", () => {
  const parsed = {
    parsed: {
      verdict: "needs-attention",
      summary: "One real, one phantom.",
      findings: [
        finding({ severity: "low", title: "Real", body: "ok" }),
        finding({ severity: "critical", title: "Phantom", file: "src/gone.js", body: "bad" })
      ],
      next_steps: []
    }
  };
  const integrity = { checked: 2, flagged: [{ index: 1, file: "src/gone.js", reasons: ["cited file not found in the reviewed tree: src/gone.js"] }] };
  const text = renderReviewResult(parsed, { reviewLabel: "Review", targetLabel: "t", integrity });
  // The critical (flagged) finding sorts FIRST — the ⚠ must follow it, proving the pre-sort index mapping.
  assert.match(text, /Phantom[\s\S]*⚠ Unverified anchor: cited file not found/);
  assert.doesNotMatch(text, /\[low\] Real[\s\S]*Unverified anchor/, "the clean finding (rendered after the flagged one) carries no per-finding mark");
  assert.match(text, /1 finding\(s\) cite anchors that could not be verified/);
});
