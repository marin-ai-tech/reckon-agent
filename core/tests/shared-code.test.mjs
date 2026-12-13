// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.176.0 (field, project A phase 3 — feedback §4.2): the agent added a 401→403 conversion to the shared
// `auth/guard.ts` to pass the lead's (wrong) acceptance test, and no scanner saw it — they all watch edits to TESTS.
// A shared-code edit is a finding (footer line + a question), never a hold: it needs a red in the run, and the brief
// not naming the file.
import test from "node:test";
import assert from "node:assert/strict";

import { isSharedCodePath, sharedCodeEdits, describeSharedCodeEdits, resolveSharedCodePaths } from "../scripts/lib/shared-code.mjs";
import { buildGateContinuePrompt } from "../scripts/lib/gate.mjs";
import { buildTaskFooter } from "../scripts/lib/render.mjs";

const GUARD = "packages/server/src/auth/guard.ts";
const BRIEF = "Доработать publish.ts: добавить проверку digest.";

test("the field's shape — guard.ts edited after a red, the brief names only publish.ts: flagged", () => {
  const out = sharedCodeEdits({ briefText: BRIEF, touchedFiles: ["packages/server/src/publish.ts", GUARD], wasRed: true });
  assert.deepEqual(out, [GUARD]);
  assert.match(describeSharedCodeEdits(out), /^⚠️ shared code edited without the brief naming it: packages\/server\/src\/auth\/guard\.ts — a test may have bent the product; review the diff$/);
});

test("the brief names the file → nothing is flagged (by path or by basename)", () => {
  assert.deepEqual(sharedCodeEdits({ briefText: "fix the 401 handling in auth/guard.ts", touchedFiles: [GUARD], wasRed: true }), []);
  assert.deepEqual(sharedCodeEdits({ briefText: "harden guard.ts", touchedFiles: [GUARD], wasRed: true }), []);
});

test("never red, never flagged — no test to bend the product to", () => {
  assert.deepEqual(sharedCodeEdits({ briefText: BRIEF, touchedFiles: ["src/middleware/cors.ts"], wasRed: false }), []);
});

test("the default list is structural: auth / guard / middleware / permissions / errors / status; a plain file is not", () => {
  for (const p of [GUARD, "src/middleware/cors.ts", "src/permissions.ts", "app/errors/http.ts", "lib/status/map.py", "server/error-handler.js"]) {
    assert.equal(isSharedCodePath(p), true, p);
  }
  for (const p of ["packages/server/src/publish.ts", "src/author.ts", "docs/auth.md", "src/digest.ts"]) {
    assert.equal(isSharedCodePath(p), false, p);
  }
});

test("RECKON_SHARED_CODE_PATHS extends the list with globs", () => {
  const extra = resolveSharedCodePaths({ RECKON_SHARED_CODE_PATHS: "src/core/**,billing.ts" });
  assert.deepEqual(extra, ["src/core/**", "billing.ts"]);
  assert.equal(isSharedCodePath("src/core/db/pool.ts", extra), true);
  assert.equal(isSharedCodePath("app/billing.ts", extra), true);
  assert.equal(isSharedCodePath("src/other/pool.ts", extra), false);
  assert.deepEqual(sharedCodeEdits({ briefText: BRIEF, touchedFiles: ["src/core/db/pool.ts"], wasRed: true, extra }), ["src/core/db/pool.ts"]);
});

test("the footer carries the line and only when there is something to say", () => {
  const withEdit = buildTaskFooter({ write: true, sharedCodeEdits: [GUARD] });
  assert.match(String(withEdit), /shared code edited without the brief naming it: packages\/server\/src\/auth\/guard\.ts/);
  const without = buildTaskFooter({ write: true, sharedCodeEdits: [] });
  assert.doesNotMatch(String(without), /shared code edited/);
});

test("the footer names a contested path still refused, and is silent once it is lifted", () => {
  const row = { path: "publish.ts", forbiddenBy: "НЕ менять publish.ts", targetedBy: "Доработать publish.ts", liftedBy: null };
  assert.match(String(buildTaskFooter({ write: true, pathConflicts: [row] })), /❓ 1 path\(s\) are both a target and forbidden in the brief: publish\.ts/);
  assert.doesNotMatch(String(buildTaskFooter({ write: true, pathConflicts: [{ ...row, liftedBy: "steer" }] })), /both a target and forbidden/);
});

test("the gate fix-loop prompt carries the rule: a red test that contradicts the brief is answered by CONTRADICTS:, not a product change", () => {
  const prompt = buildGateContinuePrompt("npm test", "FAIL 1 test");
  assert.match(prompt, /`CONTRADICTS: <test> — <reason>`/);
  assert.match(prompt, /do NOT change the product/);
  assert.match(prompt, /shared code such as auth, guards or middleware/);
});

// The wiring, pinned at the call site: the companion computes the finding from the gate/evidence record and hands it to the
// footer (meta) and to the result's `questions` — a finding computed and never rendered is the dead-parameter class.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const COMPANION = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "reckon-companion.mjs"), "utf8");
test("the companion wires the finding: computed from the run's red record, rendered in the footer meta, and asked as a question", () => {
  assert.match(COMPANION, /sharedCodeEdits\(\{ briefText, touchedFiles: changed, wasRed,/);
  assert.match(COMPANION, /sharedCodeEdits: sharedCodeEditFiles,/);
  assert.match(COMPANION, /shared code edited in a run that had a red, and no part of the brief names it/);
});
