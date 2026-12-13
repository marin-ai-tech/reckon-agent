// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.173.0 (field, project A, 2026-09-23): the field's two runs, driven through the real `runAgent` with
// the field's sentences verbatim. Run 1's brief carried a ЗАПРЕЩЕНО list that protected NOTHING (the parser read
// only backticked English), and the missing-anchor note flagged eleven paths of which eleven were on disk, asked
// to be created, or listed as forbidden. The protected set is wired the way the companion wires it —
// `resolveProtectedPatterns` / `…Detailed` over the brief — because runAgent takes the set as options.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { runAgent } from "../scripts/lib/agent.mjs";
import { resolveProtectedPatterns, resolveProtectedPatternsDetailed } from "../scripts/lib/protected-paths.mjs";
import { installFetchMock, buildSseResponse, withTempWorkspace } from "./helpers.mjs";

const gitAvailable = () => {
  const r = spawnSync("git", ["--version"], { encoding: "utf8" });
  return !r.error && r.status === 0;
};
function git(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}
/** A tracked tree: the anchor check asks git for the file names, so the fixture has to be a real repository. */
function seedTracked(cwd, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(cwd, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  git(cwd, "init", "--initial-branch=main");
  git(cwd, "config", "user.email", "t@t.local");
  git(cwd, "config", "user.name", "T");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-m", "init");
}

/** Drive a run whose model performs `calls` in order, then finishes. */
async function drive(cwd, { brief, calls = [], summary = "Done.", protect = true, env = {} }) {
  const bodies = [];
  const progress = [];
  const mock = installFetchMock((url, init, index) => {
    bodies.push(String(init?.body ?? ""));
    const step = calls[index];
    const fn = step
      ? { name: step.name, arguments: JSON.stringify(step.args) }
      : { name: "finish", arguments: JSON.stringify({ summary }) };
    return buildSseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${index}`, type: "function", function: fn }] }, finish_reason: "tool_calls" }] }
    ]);
  });
  try {
    const result = await runAgent({
      workspaceRoot: cwd,
      jobId: "brief-boundaries",
      initialMessages: [
        { role: "system", content: "s" },
        { role: "user", content: brief }
      ],
      model: "deepseek-v4-pro",
      write: true,
      maxIterations: 12,
      env: { ...process.env, RECKON_PROTECT_PATHS: "", ...env },
      ...(protect
        ? {
            protectedPaths: resolveProtectedPatterns({ env: {}, taskText: brief }),
            protectedSources: resolveProtectedPatternsDetailed({ env: {}, taskText: brief }).sources
          }
        : {}),
      onProgress: (p) => progress.push(typeof p === "string" ? p : (p?.message ?? ""))
    });
    return { result, bodies, progress };
  } finally {
    mock.restore();
  }
}

/** The tool-result message that carries `marker` — the refusal itself, never the request body around it. */
function messageWith(bodies, marker) {
  return bodies
    .flatMap((b) => {
      try {
        return JSON.parse(b).messages ?? [];
      } catch {
        return [];
      }
    })
    .map((m) => String(m?.content ?? ""))
    .find((c) => c.includes(marker));
}

// Run 1's line, verbatim.
const SF_FORBIDDEN =
  "ЗАПРЕЩЕНО tests/, docs/backlog.md, openspec/specs/, openspec/config.yaml, openspec/changes/review-assistant/{proposal,design, specs}/, .claude/, .agents/, secrets.json, _verifier/, reports/. Не коммитить.";

test("runAgent: the field's ЗАПРЕЩЕНО line protects what it lists — a write under tests/ is refused with the line quoted; the plugin file is written", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedTracked(cwd, { "README.md": "# sf\n", "tests/review-assistant.test.mjs": "test('acceptance', () => {});\n" });
    const brief = `TASK SF-026 · review-assistant: реализуй плагин plugins/review-assistant (index.js, runner.js). ${SF_FORBIDDEN}`;
    const { result, bodies } = await drive(cwd, {
      brief,
      calls: [
        { name: "write_file", args: { path: "tests/e2e/new.spec.ts", content: "test('new', () => {});\n" } },
        { name: "write_file", args: { path: "plugins/review-assistant/index.js", content: "export const api = 1;\n" } }
      ],
      summary: "Wrote the plugin."
    });
    const refusal = messageWith(bodies, "marks it OFF-LIMITS");
    assert.ok(refusal, "the refusal reached the model");
    assert.match(refusal, /the brief: «ЗАПРЕЩЕНО tests\/, docs\/backlog\.md, openspec\/specs\//, "the refusal quotes the brief's own line");
    assert.equal(fs.existsSync(path.join(cwd, "tests/e2e/new.spec.ts")), false, "the forbidden write did not land");
    assert.equal(fs.existsSync(path.join(cwd, "plugins/review-assistant/index.js")), true, "a path the brief does not forbid is written");
    assert.equal(result.finished, true);
  });
});

// Run 1's sentences, verbatim, over a tree shaped like the plan commit 62df975: the fixtures and the lead's red
// spec exist; the plugin directory does not (the brief asks to create it); secrets.json is forbidden, not read.
const SF_BRIEF =
  "TASK SF-026 · critical · review-assistant. Приёмка: tests/review-assistant.test.mjs (8, красный), tests/e2e/zz-review-assistant.spec.ts (2, красный). " +
  "Ревьюеры-имитации — tests/fixtures/review/mock-reviewer.mjs и mock-judge.mjs (не менять). " +
  "Стартовый список файлов (вероятно неполный, не граница scope): новый plugins/review-assistant/{fieldtrial-plugin.json, index.js, runner.js, judge.js, tab.js, checklist.json}, packages/server/src/plugins/context.ts, packages/web/src/pages/ Artifact.tsx, Dockerfile. " +
  "7. Отметить пункты в tasks.md. " +
  SF_FORBIDDEN;

test("runAgent: the project A brief against its tree — no path is reported absent (v3.172.1 reported eleven)", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedTracked(cwd, {
      "tests/review-assistant.test.mjs": "test('acceptance', () => {});\n",
      "tests/e2e/zz-review-assistant.spec.ts": "test('e2e', () => {});\n",
      "tests/fixtures/review/mock-reviewer.mjs": "export {};\n",
      "tests/fixtures/review/mock-judge.mjs": "export {};\n",
      "packages/server/src/plugins/context.ts": "export const ctx = 1;\n",
      "packages/web/src/pages/Artifact.tsx": "export const Artifact = () => null;\n",
      "openspec/changes/review-assistant/tasks.md": "- [ ] 1.1\n",
      "Dockerfile": "FROM node:26\n"
    });
    const { bodies, progress } = await drive(cwd, {
      brief: SF_BRIEF,
      calls: [{ name: "edit_file", args: { path: "Dockerfile", old_string: "FROM node:26", new_string: "FROM node:26\nCOPY plugins/ plugins/" } }],
      summary: "Copied the plugins into the image.",
      env: { RECKON_ALLOW_PARTIAL_BRIEF: "1" }
    });
    const note = progress.find((p) => /referenced path\(s\) are not on disk/.test(p));
    assert.equal(note, undefined, `nothing the brief names is absent, yet the run said: ${note}`);
    assert.equal(bodies.some((b) => b.includes("do NOT exist on disk in this workspace")), false, "no absent-path directive reached the model");
  });
});

test("runAgent: a path that is really absent is still reported — the note and the directive name it", { skip: !gitAvailable() }, async () => {
  await withTempWorkspace(async (cwd) => {
    seedTracked(cwd, { "app.js": "export const app = 1;\n" });
    const { bodies, progress } = await drive(cwd, {
      brief: "read the root CLAUDE.md first, then add a comment to app.js",
      calls: [{ name: "edit_file", args: { path: "app.js", old_string: "export const app = 1;", new_string: "// app\nexport const app = 1;" } }],
      summary: "Added the comment."
    });
    assert.ok(
      progress.includes("Note: 1 referenced path(s) are not on disk (CLAUDE.md) — flagged so the agent won't guess the structure."),
      `the note names exactly the absent path; progress was:\n${progress.join("\n")}`
    );
    assert.ok(bodies[0].includes("do NOT exist on disk in this workspace: `CLAUDE.md`"), "the directive reached the model's first request");
  });
});
