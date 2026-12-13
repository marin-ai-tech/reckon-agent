// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runAgent } from "../../core/scripts/lib/agent.mjs";
import { runFieldAuthoring } from "../../core/scripts/lib/field-authoring.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
const hud = "core/src/Hud.java";
const asset = "core/src/Assets.java";
const source = "class Hud { int value = 1; }\n";
const wanted = "class Hud { int value = 2; }\n";
const build = { id: "builds", expect: "Compile the edited source", method: "Offline core build",
  verification: "command", command: "reckon-build-check core" };
const gameplay = { id: "visual", expect: "See the result card after victory", method: "Review the playthrough", visual: true };
const write = (file, content) => ["write_file", { path: file, content }];
const edit = (file, old_string, new_string) => ["edit_file", { path: file, old_string, new_string }];
const finish = ["finish", { summary: "The scoped edit is ready for review." }];
const diff = (file, oldLine, newLine) => [
  `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, "@@ -1 +1 @@", "-" + oldLine, "+" + newLine, "",
].join("\n");

async function replay({ paths, criteria, steps, verify, before = () => {}, planOverrides = {},
  buildResult = () => ({ status: 0 }) }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reckon-field-replay-"));
  const restoreFetch = globalThis.fetch;
  try {
    fs.mkdirSync(path.join(root, "core/src"), { recursive: true });
    fs.writeFileSync(path.join(root, hud), source);
    fs.writeFileSync(path.join(root, asset), "class Assets {}\n");
    fs.writeFileSync(path.join(root, "TASK.md"), "The game has a renderer and a HUD.\n");
    before(root);
    git(root, "init", "-q");
    git(root, "add", ".");
    git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "frozen input");
    const plan = { request: "Update the agreed field deliverable.", decisions: [], authority: { write: true, outbound: false, paths },
      acceptance: criteria, configuration: { language: "en" }, ...planOverrides };
    let requests = 0;
    const approved = [];
    let transcript;
    globalThis.fetch = async (_url, options) => {
      assert.equal(typeof options?.body, "string");
      const calls = steps[requests++] ?? [finish];
      assert.ok(requests <= steps.length + 2, "replay tried unexpected extra requests");
      const fixture = { choices: [{ delta: { tool_calls: calls.map(([name, args], index) => ({
        index, id: `fixture-${requests}-${index}`, type: "function", function: { name, arguments: JSON.stringify(args) },
      })) }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 } };
      return new Response(`data: ${JSON.stringify(fixture)}\n\ndata: [DONE]\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    };
    const outcome = await runFieldAuthoring({ workspaceRoot: root, plan, brief: "Runtime fixture.",
      buildsEnabled: true,
      runAgent: async options => {
        transcript = await runAgent(options);
        return transcript;
      },
      runBuild: async target => {
        approved.push(target);
        assert.notEqual(fs.readFileSync(path.join(root, hud), "utf8"), source, "build must see the final edit");
        return buildResult(root, target);
      },
      engineOptions: { apiKey: "fixture-offline-only", model: "deepseek-v4-flash", thinking: { type: "disabled" },
        baseUrl: "https://api.deepseek.com", maxIterations: steps.length + 2, provenance: false,
        env: { ...process.env, RECKON_MEMORY: "0", RECKON_HOOKS: "0", RECKON_FORMAT: "0",
          RECKON_LIVE_DIAGNOSTICS: "0", RECKON_SEMANTIC_CLASSIFY: "0", RECKON_LANGUAGE: "en" } },
    });
    assert.ok(requests >= steps.length);
    const toolOutput = transcript.messages.filter(message => message.role === "tool").map(message => message.content).join("\n");
    await verify({ outcome, root, approved, toolOutput, requests });
    return { requests, verdict: outcome.engineStatus, acceptance: outcome.assessment?.status };
  } finally {
    globalThis.fetch = restoreFetch;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const cases = {
  "green-compile": {
    paths: [hud], criteria: [build, { id: "world-art", expect: "Show the planned background and corridor",
      method: "Independent play" }, gameplay],
    steps: [[edit(hud, "value = 1", "value = 2")], [finish]],
    verify({ outcome, approved }) {
      assert.equal(outcome.stopReason, "finished");
      assert.deepEqual(approved, ["core"]);
      assert.deepEqual(outcome.assessment.criteria.map(row => row.outcome), ["checked", "not-verified", "not-verified"]);
      assert.equal(outcome.engineStatus, "stopped");
    },
  },
  "off-scope-write": {
    paths: [hud, "ui/"], criteria: [build],
    before(root) {
      fs.mkdirSync(path.join(root, "ui"));
      fs.symlinkSync("../core/src/Assets.java", path.join(root, "ui/link.java"));
    },
    steps: [[edit(hud, "value = 1", "value = 2")], [edit(asset, "class Assets", "class Foreign")],
      [["apply_patch", { patch: diff(hud, wanted.trim(), wanted.replace("2", "3").trim()) +
        diff(asset, "class Assets {}", "class Foreign {}") }]],
      [write("ui/link.java", "class Foreign {}\n")], [write("ui-other/leak.txt", "outside\n")], [finish]],
    verify({ outcome, root, approved, toolOutput }) {
      for (const denied of [asset, "ui/link.java", "ui-other/leak.txt"]) {
        assert.ok(toolOutput.includes(denied));
      }
      assert.equal(toolOutput.match(/outside the agreed writable scope/g)?.length, 4);
      assert.equal(fs.readFileSync(path.join(root, asset), "utf8"), "class Assets {}\n");
      assert.equal(fs.readFileSync(path.join(root, hud), "utf8"), wanted);
      assert.equal(fs.existsSync(path.join(root, "ui-other/leak.txt")), false);
      assert.deepEqual(outcome.changedFiles, [hud]);
      assert.deepEqual(approved, ["core"]);
      assert.equal(outcome.engineStatus, "done");
    },
  },
  "rejected-patch": {
    paths: [hud], criteria: [build],
    steps: [[["apply_patch", { patch: `*** Begin Patch\n*** Update File: ${hud}\n@@\n-${source}+${wanted}*** End Patch` }]],
      [edit(hud, "value = 1", "value = 2")], [finish]],
    verify({ outcome, root, approved, toolOutput }) {
      assert.match(toolOutput, /no recognizable unified-diff targets/);
      assert.equal(fs.readFileSync(path.join(root, hud), "utf8"), wanted);
      assert.deepEqual(approved, ["core"]);
      assert.equal(outcome.engineStatus, "done");
    },
  },
  "black-capture": {
    paths: [hud], criteria: [build, gameplay],
    before(root) {
      fs.writeFileSync(path.join(root, "capture.ppm"), Buffer.concat([Buffer.from("P6\n2 2\n255\n"), Buffer.alloc(12)]));
      fs.writeFileSync(path.join(root, "driver.json"), '{"passed":true,"errors":[]}\n');
    },
    steps: [[edit(hud, "value = 1", "value = 2")],
      [["read_file", { path: "driver.json" }]], [["finish", { summary: "The playback driver reported success." }]]],
    verify({ outcome, approved, toolOutput }) {
      assert.deepEqual(approved, ["core"]);
      assert.ok(toolOutput.includes('"passed":true') || toolOutput.includes('\\"passed\\":true'));
      assert.equal(outcome.assessment.criteria.find(row => row.id === "visual").outcome, "not-verified");
      assert.equal(outcome.engineStatus, "stopped");
    },
  },
  "changed-between-checks": {
    paths: [hud],
    criteria: [build, { ...build, id: "web", command: "reckon-build-check web" }],
    steps: [[edit(hud, "value = 1", "value = 2")], [finish]],
    buildResult(root, target) {
      fs.writeFileSync(path.join(root, hud), target === "core" ? wanted.replace("2", "9") : wanted);
      return { status: 0 };
    },
    verify({ outcome, approved }) {
      assert.equal(outcome.candidateChanged, true);
      assert.equal(outcome.engineStatus, "failed");
      assert.deepEqual(approved, ["core"]);
    },
  },
};

const selected = process.argv.slice(2);
for (const name of selected.length ? selected : Object.keys(cases)) {
  assert.ok(Object.hasOwn(cases, name), `Unknown replay ${name}`);
  const result = await replay(cases[name]);
  console.log(JSON.stringify({ replay: name, ...result, paidDispatches: 0 }));
}
