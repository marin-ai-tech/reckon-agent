// SPDX-License-Identifier: AGPL-3.0-or-later
// ENG-10: provenance, privacy and actual result CLI; no model request and no current git diff.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildResultExport, writeResultExport, safeExecutionConfig } from "../scripts/lib/result-export.mjs";
import { writeJobFile, upsertJob, resolveJobEventsFile } from "../scripts/lib/state.mjs";
import { withTempWorkspace, childEnv, runCompanion, setEnv, withModelServer } from "./helpers.mjs";

const job = { id: "task-export-original", status: "completed", kind: "task", title: "Original" };
const storedJob = { ...job, completedAt: "2026-10-23T12:00:00Z", result: { executionSnapshot: { brief: "Original human brief", source: { task: "Проверь без правок", answers: [{ question: "Язык?", answer: "Русский" }] }, configuration: safeExecutionConfig({ model: "deepseek-v4-pro", thinking: { type: "enabled", reasoning_effort: "xhigh" }, write: false, maxIterations: 8, baseUrl: "https://u:p@provider.example/v1?token=secret" }), plan: [{ text: "original plan", status: "completed" }] }, obligations: { vector: "1/1", entries: [{ status: "met" }] }, verdict: { done: false, reasons: ["manual criterion remains unverified"] } } };
const edit = { v: 1, job: job.id, type: "file.edit", seq: 1, path: "source.js", old_text: "original before", new_text: "original after", text_truncated: false };

test("export keeps only recorded job evidence after unrelated workspace changes", () => withTempWorkspace(cwd => {
  const eventsFile = path.join(cwd, "events.jsonl");
  fs.writeFileSync(eventsFile, [edit, { ...edit, job: "other-job", new_text: "foreign" }].map(v => JSON.stringify(v)).join("\n") + "\n");
  fs.writeFileSync(path.join(cwd, "source.js"), "UNRELATED CURRENT WORKSPACE CHANGE");
  const result = buildResultExport({ job, storedJob, eventsFile, env: {} });
  assert.equal(result.brief, "Original human brief"); assert.equal(result.source.answers[0].answer, "Русский");
  assert.equal(result.configuration.provider, "https://provider.example"); assert.equal(result.configuration.thinking.reasoning_effort, "xhigh");
  assert.equal(result.plan[0].text, "original plan"); assert.equal(result.verdict.done, false); assert.deepEqual(result.obligations, storedJob.result.obligations);
  assert.equal(result.diff.length, 1); assert.equal(result.diff[0].new_text, "original after"); assert.doesNotMatch(JSON.stringify(result), /UNRELATED|foreign|u:p|token=secret/);
  assert.deepEqual(result.unavailable, []);
  const file = writeResultExport(cwd, "result.json", result); assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), result);
}));

test("legacy/missing/oversize/foreign events and truncated diffs are explicit", () => withTempWorkspace(cwd => {
  const legacy = buildResultExport({ job, storedJob: { status: "failed", result: {} }, env: {} });
  for (const key of ["brief", "source", "configuration", "plan", "obligations", "verdict", "diff"]) { assert.equal(legacy[key], null); assert.ok(legacy.unavailable.includes(key)); }
  const eventsFile = path.join(cwd, "events.jsonl");
  for (const content of ["broken-json", "x".repeat(2 * 1024 * 1024 + 1)]) { fs.writeFileSync(eventsFile, content); assert.equal(buildResultExport({ job, storedJob, eventsFile }).diff, null); }
  fs.writeFileSync(eventsFile, JSON.stringify({ ...edit, job: "other-job" }) + "\n"); assert.equal(buildResultExport({ job, storedJob, eventsFile }).diff, null);
  fs.writeFileSync(eventsFile, JSON.stringify({ ...edit, old_text: undefined, new_text: undefined, text_omitted: "binary" }) + "\n");
  assert.equal(buildResultExport({ job, storedJob, eventsFile }).diff[0].text_omitted, "binary");
  fs.writeFileSync(eventsFile, JSON.stringify({ ...edit, text_truncated: true }) + "\n"); assert.equal(buildResultExport({ job, storedJob, eventsFile }).diff[0].text_truncated, true);
}));

test("export redacts known values, nested credentials and credential-bearing URL details", () => {
  const secret = "local-secret-that-must-not-escape";
  const s = structuredClone(storedJob); s.result.executionSnapshot.brief = `value ${secret} https://user:pass@provider.example/path?key=hidden`;
  s.result.obligations = { api_key: "short", nested: { token: "short2", secret: "short3", accessToken: "short4", clientSecret: "short5", Authorization: "short6", evidence: secret } };
  const r = buildResultExport({ job, storedJob: s, env: { SERVICE_TOKEN: secret } });
  assert.doesNotMatch(JSON.stringify(r), /local-secret|short[23456]?|user:pass|key=hidden/);
  assert.equal(r.obligations.nested.evidence, "***REDACTED***");
});

test("export refuses overwrite, private/escaping/linked destinations and size overflow", () => withTempWorkspace(cwd => {
  const payload = buildResultExport({ job, storedJob, env: {} });
  fs.writeFileSync(path.join(cwd, "exists.json"), "keep me");
  for (const dest of ["exists.json", "../outside.json", ".reckon/export.json", ".git/export.json", ".env", ".reckon./export.json", ".env.local", "file.json:stream"]) assert.throws(() => writeResultExport(cwd, dest, payload), undefined, dest);
  assert.equal(fs.readFileSync(path.join(cwd, "exists.json"), "utf8"), "keep me");
  fs.mkdirSync(path.join(cwd, "real")); fs.symlinkSync(path.join(cwd, "real"), path.join(cwd, "alias"), "junction");
  assert.throws(() => writeResultExport(cwd, "alias/out.json", payload), /linked/); assert.equal(fs.existsSync(path.join(cwd, "real", "out.json")), false);
  assert.throws(() => writeResultExport(cwd, "large.json", { value: "x".repeat(2 * 1024 * 1024) }), /2 MiB/); assert.equal(fs.existsSync(path.join(cwd, "large.json")), false);
  const huge = structuredClone(storedJob); huge.result.executionSnapshot.brief = "x".repeat(2 * 1024 * 1024); assert.throws(() => buildResultExport({ job, storedJob: huge }), /2 MiB/);
}));

test("export containment refuses an escape into another fixture-owned directory", () => withTempWorkspace(cwd => {
  const scope = path.join(cwd, "workspace"), outside = path.join(cwd, "other-fixture-scope"); fs.mkdirSync(scope); fs.mkdirSync(outside);
  assert.throws(() => writeResultExport(scope, "../other-fixture-scope/escaped.json", { original: true }), /contained/);
  assert.equal(fs.existsSync(path.join(outside, "escaped.json")), false);
}));

test("actual CLI result --export makes zero provider calls and writes selected historical evidence", () => withTempWorkspace(async cwd => {
  await withModelServer(() => { throw new Error("export must not request a model"); }, async (base, seen) => {
    const env = childEnv(cwd, base), restore = setEnv("CLAUDE_PLUGIN_DATA", env.CLAUDE_PLUGIN_DATA);
    try {
      writeJobFile(cwd, job.id, { ...storedJob, workspaceRoot: cwd }); upsertJob(cwd, { ...job, workspaceRoot: cwd });
      fs.writeFileSync(resolveJobEventsFile(cwd, job.id), JSON.stringify(edit) + "\n");
      fs.writeFileSync(path.join(cwd, "source.js"), "unrelated newer change");
      const r = await runCompanion(["result", job.id, "--cwd", cwd, "--export", "historical.json"], { cwd, env });
      assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Exported result to/); assert.equal(seen.length, 0);
      const artifact = JSON.parse(fs.readFileSync(path.join(cwd, "historical.json"), "utf8")); assert.equal(artifact.brief, "Original human brief"); assert.equal(artifact.diff[0].new_text, "original after");
      const refused = await runCompanion(["result", job.id, "--cwd", cwd, "--export", "historical.json"], { cwd, env }); assert.equal(refused.status, 1); assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, "historical.json"), "utf8")), artifact); assert.equal(seen.length, 0);
    } finally { restore(); }
  });
}));
